import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import { audit, getAppRole } from '../../db.js';
import type { HaApi, HaState } from '../../ha/client.js';
import { ActionError, controlsFor, RateLimiter, requiresConfirm, toServiceCall, type ActionName } from './actions.js';
import type { HaEventSource } from '../../ha/ws.js';
import { registerHaStream } from './stream.js';

/** Attributes the frontend may see; everything else is dropped. */
const ALLOWED_ATTRIBUTES = [
  'brightness',
  'current_position',
  'current_temperature',
  'temperature',
  'hvac_action',
  'unit_of_measurement',
  'device_class',
] as const;

export interface EntityView {
  canControl: boolean;
  confirmEntities: ReadonlySet<string>;
}

export function toPublicEntity(s: HaState, view: EntityView = { canControl: false, confirmEntities: new Set() }) {
  const attributes: Record<string, unknown> = {};
  for (const key of ALLOWED_ATTRIBUTES) {
    if (key in s.attributes) attributes[key] = s.attributes[key];
  }
  const friendly = s.attributes['friendly_name'];
  return {
    entityId: s.entity_id,
    domain: s.entity_id.split('.')[0] ?? '',
    name: typeof friendly === 'string' ? friendly : s.entity_id,
    state: s.state,
    attributes,
    lastChanged: s.last_changed,
    controls: view.canControl ? controlsFor(s.entity_id) : ([] as ActionName[]),
    requiresConfirm: requiresConfirm(s, view.confirmEntities),
  };
}

/** Whitelisted IDs that don't exist in Home Assistant (typos, display names instead of IDs …). */
export function missingEntities(whitelist: string[], states: HaState[]): string[] {
  const existing = new Set(states.map((s) => s.entity_id));
  return whitelist.filter((id) => !existing.has(id));
}

export interface HaRouteDeps {
  ha: HaApi;
  db: DatabaseSync;
  whitelist: string[];
  confirmEntities?: string[];
  /** max actions per user per minute */
  actionLimitPerMinute?: number;
  /** live state changes; enables GET /api/apps/ha/stream */
  events?: HaEventSource;
}

interface ActionBody {
  entityId: string;
  action: string;
  value?: number;
  confirm?: boolean;
}

const header = (req: FastifyRequest, name: string): string | undefined => {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
};

export function registerHaRoutes(app: FastifyInstance, deps: HaRouteDeps) {
  const allowed = new Set(deps.whitelist);
  const confirmEntities = new Set(deps.confirmEntities ?? []);
  const limiter = new RateLimiter(deps.actionLimitPerMinute ?? 30, 60_000);
  const warned = new Set<string>();

  const canControl = (req: FastifyRequest) => {
    const user = req.user!;
    return user.isAdmin || (getAppRole(deps.db, user.email, 'ha') ?? 'viewer') !== 'viewer';
  };

  app.get('/api/apps/ha/entities', async (req) => {
    const states = await deps.ha.getStates();
    // Warn once per unknown ID so configuration mistakes are visible in the app log
    const missing = missingEntities(deps.whitelist, states).filter((id) => !warned.has(id));
    if (missing.length > 0) {
      missing.forEach((id) => warned.add(id));
      req.log.warn({ missing }, 'ha_entities contains IDs not found in Home Assistant (use the Entity ID, e.g. light.kitchen)');
    }
    const view: EntityView = { canControl: canControl(req), confirmEntities };
    return {
      entities: states.filter((s) => allowed.has(s.entity_id)).map((s) => toPublicEntity(s, view)),
    };
  });

  if (deps.events) {
    registerHaStream(app, {
      events: deps.events,
      isAllowed: (id) => allowed.has(id),
      view: (req) => {
        const view: EntityView = { canControl: canControl(req), confirmEntities };
        return (s) => toPublicEntity(s, view);
      },
    });
  }

  app.post<{ Body: ActionBody }>(
    '/api/apps/ha/actions',
    {
      schema: {
        body: {
          type: 'object',
          required: ['entityId', 'action'],
          additionalProperties: false,
          properties: {
            entityId: { type: 'string', minLength: 3, maxLength: 255 },
            action: { type: 'string', minLength: 1, maxLength: 32 },
            value: { type: 'number' },
            confirm: { type: 'boolean' },
          },
        },
      },
    },
    async (req, reply) => {
      const user = req.user!;
      const { entityId, action, value, confirm } = req.body;
      const ip = header(req, 'x-portal-client-ip');
      const log = (result: string) =>
        audit(deps.db, { email: user.email, app: 'ha', action: value === undefined ? action : `${action}:${value}`, target: entityId, result, ip });
      const fail = (status: number, code: string) => {
        log(code);
        req.log.warn({ email: user.email, entityId, action, code }, 'ha action rejected');
        return reply.code(status).send({ error: code });
      };

      if (!canControl(req)) return fail(403, 'forbidden');
      if (!allowed.has(entityId)) return fail(403, 'forbidden');
      if (!limiter.allow(user.email)) return fail(429, 'rate_limited');

      let call;
      try {
        call = toServiceCall(entityId, action, value);
      } catch (err) {
        if (err instanceof ActionError) return fail(err.status, err.code);
        throw err;
      }

      const current = await deps.ha.getState(entityId);
      if (!current) return fail(404, 'not_found');
      if (requiresConfirm(current, confirmEntities) && confirm !== true) return fail(409, 'confirmation_required');

      const changed = await deps.ha.callService(call.domain, call.service, call.data);
      const after = changed.find((s) => s.entity_id === entityId) ?? (await deps.ha.getState(entityId)) ?? current;
      log('ok');
      req.log.info({ email: user.email, entityId, action, value }, 'ha action');
      return { entity: toPublicEntity(after, { canControl: true, confirmEntities }) };
    },
  );
}
