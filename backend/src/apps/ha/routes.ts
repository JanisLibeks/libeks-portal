import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import { audit, getAppRole } from '../../db.js';
import type { HaApi, HaState } from '../../ha/client.js';
import { ActionError, controlsFor, RateLimiter, toServiceCall, type ActionName } from './actions.js';
import { isSecure, needsConfirm, type EntityPolicy } from './policy.js';
import { SILENT, type Notifier } from './notify.js';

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

const EMPTY_POLICY: EntityPolicy = { allowed: new Set(), confirm: new Set(), secure: new Set() };

export function toPublicEntity(s: HaState, view: { canControl: boolean; policy: EntityPolicy } = { canControl: false, policy: EMPTY_POLICY }) {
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
    requiresConfirm: needsConfirm(s, view.policy),
    requiresStepUp: isSecure(s, view.policy),
  };
}

/** Whitelisted IDs that don't exist in Home Assistant (typos, display names instead of IDs …). */
export function missingEntities(whitelist: Iterable<string>, states: HaState[]): string[] {
  const existing = new Set(states.map((s) => s.entity_id));
  return [...whitelist].filter((id) => !existing.has(id));
}

/** Remote control is on unless the kill-switch entity exists and is 'off'. */
export function remoteEnabled(killSwitch: HaState | null | undefined): boolean {
  return killSwitch?.state !== 'off';
}

export interface HaRouteDeps {
  ha: HaApi;
  db: DatabaseSync;
  /** Current whitelist / confirm / secure sets (static options ∪ HA labels). */
  policy: () => Promise<EntityPolicy>;
  /** Entity that switches remote control on/off; '' or undefined = none. */
  killSwitchEntity?: string;
  notifier?: Notifier;
  /** max actions per user per minute */
  actionLimitPerMinute?: number;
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

/** "Jānis" (display name) or the part of the email before @. */
export const whoIs = (user: { email: string; displayName: string | null }) => user.displayName ?? user.email.split('@')[0] ?? user.email;

export function registerHaRoutes(app: FastifyInstance, deps: HaRouteDeps) {
  const limiter = new RateLimiter(deps.actionLimitPerMinute ?? 30, 60_000);
  const notifier = deps.notifier ?? SILENT;
  const warned = new Set<string>();
  const killSwitch = deps.killSwitchEntity?.trim() || '';

  const warnOnce = (req: FastifyRequest, key: string, obj: object, msg: string) => {
    if (warned.has(key)) return;
    warned.add(key);
    req.log.warn(obj, msg);
  };

  const canControl = (req: FastifyRequest) => {
    const user = req.user!;
    return user.isAdmin || (getAppRole(deps.db, user.email, 'ha') ?? 'viewer') !== 'viewer';
  };

  app.get('/api/apps/ha/entities', async (req) => {
    const [states, policy] = await Promise.all([deps.ha.getStates(), deps.policy()]);
    // Warn once per unknown ID so configuration mistakes are visible in the app log
    const missing = missingEntities(policy.allowed, states).filter((id) => !warned.has(`missing:${id}`));
    if (missing.length > 0) {
      missing.forEach((id) => warned.add(`missing:${id}`));
      req.log.warn({ missing }, 'whitelisted IDs not found in Home Assistant (use the Entity ID, e.g. light.kitchen)');
    }
    let enabled = true;
    if (killSwitch) {
      const ks = states.find((s) => s.entity_id === killSwitch);
      if (!ks) warnOnce(req, 'ks-missing', { entity: killSwitch }, 'kill-switch entity not found in Home Assistant: remote control stays enabled');
      enabled = remoteEnabled(ks);
    }
    const view = { canControl: canControl(req) && enabled, policy };
    return {
      remoteEnabled: enabled,
      entities: states.filter((s) => policy.allowed.has(s.entity_id)).map((s) => toPublicEntity(s, view)),
    };
  });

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
      const policy = await deps.policy();
      if (!policy.allowed.has(entityId)) return fail(403, 'forbidden');
      if (!limiter.allow(user.email)) return fail(429, 'rate_limited');

      let call;
      try {
        call = toServiceCall(entityId, action, value);
      } catch (err) {
        if (err instanceof ActionError) return fail(err.status, err.code);
        throw err;
      }

      if (killSwitch) {
        const ks = await deps.ha.getState(killSwitch);
        if (!ks) warnOnce(req, 'ks-missing', { entity: killSwitch }, 'kill-switch entity not found in Home Assistant: remote control stays enabled');
        if (!remoteEnabled(ks)) return fail(503, 'remote_disabled');
      }

      const current = await deps.ha.getState(entityId);
      if (!current) return fail(404, 'not_found');
      if (needsConfirm(current, policy) && confirm !== true) return fail(409, 'confirmation_required');

      const changed = await deps.ha.callService(call.domain, call.service, call.data);
      const after = changed.find((s) => s.entity_id === entityId) ?? (await deps.ha.getState(entityId)) ?? current;
      log('ok');
      req.log.info({ email: user.email, entityId, action, value }, 'ha action');
      notifier.actionDone({
        who: whoIs(user),
        entityName: toPublicEntity(current).name,
        action,
        value,
        secure: isSecure(current, policy),
      });
      return { entity: toPublicEntity(after, { canControl: true, policy }) };
    },
  );
}
