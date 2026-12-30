import { switchAllows } from '../../remote.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import { audit, getAppRole, type User } from '../../db.js';
import type { ForecastDay, HaApi, HaState } from '../../ha/client.js';
import { ActionError, controlsFor, RateLimiter, toServiceCall, type ActionName } from './actions.js';
import { isSecure, needsConfirm, type EntityPolicy } from './policy.js';
import { SILENT, type Notifier } from './notify.js';
import type { HaEventSource } from '../../ha/ws.js';
import { registerHaStream } from './stream.js';
import type { StepUpGate } from '../../auth/webauthn.js';
import { ambiguousShortNames, NO_META_SOURCE, shortName, type EntityMeta, type MetaSource } from './meta.js';

const ALLOWED_ATTRIBUTES = [
  'brightness',
  'current_position',
  'current_temperature',
  'temperature',
  'hvac_action',
  'unit_of_measurement',
  'device_class',
  'entity_id',
  'message',
  'start_time',
  'all_day',
] as const;

const EMPTY_POLICY: EntityPolicy = { allowed: new Set(), confirm: new Set(), secure: new Set() };

export function toPublicEntity(
  s: HaState,
  view: {
    canControl: boolean;
    policy: EntityPolicy;
    secureNeedsConfirm?: boolean;
    guest?: { needsApprovalSecure: boolean };
  } = { canControl: false, policy: EMPTY_POLICY },
) {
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
    requiresConfirm: view.guest
      ? needsConfirm(s, view.policy, !view.guest.needsApprovalSecure)
      : needsConfirm(s, view.policy, view.secureNeedsConfirm ?? true),
    requiresStepUp: view.guest ? false : isSecure(s, view.policy),
    secure: isSecure(s, view.policy),
  };
}

export type PublicEntity = ReturnType<typeof toPublicEntity>;

export function withMeta(e: PublicEntity, meta: EntityMeta, keepFullName = false): PublicEntity & { area?: string; aliases?: string[] } {
  return {
    ...e,
    name: keepFullName ? e.name : shortName(e.name, meta.device),
    ...(meta.area ? { area: meta.area } : {}),
    ...(meta.aliases?.length ? { aliases: meta.aliases } : {}),
  };
}

export function missingEntities(whitelist: Iterable<string>, states: HaState[]): string[] {
  const existing = new Set(states.map((s) => s.entity_id));
  return [...whitelist].filter((id) => !existing.has(id));
}

export function remoteEnabled(killSwitch: HaState | null | undefined): boolean {
  return switchAllows(killSwitch);
}

export interface HaRouteDeps {
  ha: HaApi;
  db: DatabaseSync;
  policy: () => Promise<EntityPolicy>;
  killSwitchEntity?: string;
  isHome?: (req: FastifyRequest) => boolean;
  notifier?: Notifier;
  actionLimitPerMinute?: number;
  events?: HaEventSource;
  stepUp?: StepUpGate;
  meta?: MetaSource;
  guests?: {
    requestApproval(user: User, input: { entityId: string; entityName: string; action: string; value?: number }): {
      id: string;
      expiresAt: string;
    };
  };
}

const visibleTo = (user: User, policy: EntityPolicy, id: string) => policy.allowed.has(id) && (!user.guest || user.guest.entities.has(id));

interface ActionBody {
  entityId: string;
  action: string;
  value?: number;
  confirm?: boolean;
  stepUp?: unknown;
  source?: 'balss';
}

const header = (req: FastifyRequest, name: string): string | undefined => {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
};

export const whoIs = (user: { email: string; displayName: string | null }) => user.displayName ?? user.email.split('@')[0] ?? user.email;

export function registerHaRoutes(app: FastifyInstance, deps: HaRouteDeps) {
  const limiter = new RateLimiter(deps.actionLimitPerMinute ?? 30, 60_000);
  const notifier = deps.notifier ?? SILENT;
  const warned = new Set<string>();
  const killSwitch = deps.killSwitchEntity?.trim() || '';
  const secureNeedsConfirm = !deps.stepUp;
  const atHome = (req: FastifyRequest) => deps.isHome?.(req) ?? false;
  const meta = deps.meta ?? NO_META_SOURCE;
  let fullName = new Set<string>();
  const decorate = (e: PublicEntity) => withMeta(e, meta.get(e.entityId), fullName.has(e.entityId));

  const warnOnce = (req: FastifyRequest, key: string, obj: object, msg: string) => {
    if (warned.has(key)) return;
    warned.add(key);
    req.log.warn(obj, msg);
  };

  const guestView = (req: FastifyRequest) =>
    req.user!.guest
      ? { needsApprovalSecure: req.user!.guest.needsApprovalSecure }
      : req.user!.kiosk
        ? { needsApprovalSecure: false }
        : undefined;

  const canControl = (req: FastifyRequest) => {
    const user = req.user!;
    if (user.guest || user.kiosk) return true;
    return user.isAdmin || (getAppRole(deps.db, user.email, 'ha') ?? 'viewer') !== 'viewer';
  };

  let currentPolicy: EntityPolicy = EMPTY_POLICY;
  let lastEnabled = true;
  const refreshPolicy = () =>
    deps
      .policy()
      .then((p) => {
        currentPolicy = p;
        return p;
      });

  app.get('/api/apps/ha/entities', async (req) => {
    const [states, policy] = await Promise.all([deps.ha.getStates(), refreshPolicy()]);
    const missing = missingEntities(policy.allowed, states).filter((id) => !warned.has(`missing:${id}`));
    if (missing.length > 0) {
      missing.forEach((id) => warned.add(`missing:${id}`));
      req.log.warn({ missing }, 'whitelisted IDs not found in Home Assistant (use the Entity ID, e.g. light.kitchen)');
    }
    let enabled = true;
    if (killSwitch && !req.user!.kiosk && !atHome(req)) {
      const ks = states.find((s) => s.entity_id === killSwitch);
      if (!ks) warnOnce(req, 'ks-missing', { entity: killSwitch }, 'kill-switch entity not found in Home Assistant: remote control stays enabled');
      enabled = remoteEnabled(ks);
    }
    if (!req.user!.kiosk && !atHome(req)) lastEnabled = enabled;
    const view = { canControl: canControl(req) && enabled, policy, secureNeedsConfirm, guest: guestView(req) };
    const visible = states.filter((s) => visibleTo(req.user!, policy, s.entity_id));
    const exposed = states.filter((s) => policy.allowed.has(s.entity_id));
    await meta.load(exposed.map((s) => s.entity_id));
    fullName = ambiguousShortNames(
      exposed.map((s) => ({ id: s.entity_id, name: toPublicEntity(s).name, device: meta.get(s.entity_id).device })),
    );
    return {
      remoteEnabled: enabled,
      entities: visible.map((s) => decorate(toPublicEntity(s, view))),
    };
  });

  if (deps.events) {
    void refreshPolicy().catch(() => undefined);
    const timer = setInterval(() => void refreshPolicy().catch(() => undefined), 60_000);
    timer.unref();
    app.addHook('onClose', async () => clearInterval(timer));

    registerHaStream(app, {
      events: deps.events,
      endOn: (req, id, s) => Boolean(killSwitch) && id === killSwitch && !switchAllows(s) && !req.user!.kiosk && !atHome(req),
      isAllowed: (id, req) => visibleTo(req.user!, currentPolicy, id),
      view: (req) => {
        const control = canControl(req);
        const guest = guestView(req);
        const home = atHome(req);
        return (s) => {
          if (killSwitch && s.entity_id === killSwitch) lastEnabled = remoteEnabled(s);
          const enabled = req.user!.kiosk || home ? true : lastEnabled;
          return decorate(toPublicEntity(s, { canControl: control && enabled, policy: currentPolicy, secureNeedsConfirm, guest }));
        };
      },
    });
  }

  const forecasts = new Map<string, { at: number; days: ForecastDay[] }>();
  app.get<{ Params: { entityId: string } }>('/api/apps/ha/forecast/:entityId', async (req, reply) => {
    const { entityId } = req.params;
    const policy = await refreshPolicy();
    if (!entityId.startsWith('weather.') || !visibleTo(req.user!, policy, entityId)) return reply.code(404).send({ error: 'not_found' });
    if (!deps.ha.getForecast) return { forecast: [] };
    const cached = forecasts.get(entityId);
    if (cached && Date.now() - cached.at < 30 * 60_000) return { forecast: cached.days };
    const days = (await deps.ha.getForecast(entityId)).slice(0, 7);
    forecasts.set(entityId, { at: Date.now(), days });
    return { forecast: days };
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
            stepUp: { type: 'object' },
            source: { type: 'string', enum: ['balss'] },
          },
        },
      },
    },
    async (req, reply) => {
      const user = req.user!;
      const { entityId, action, value, confirm, stepUp, source } = req.body;
      const ip = header(req, 'x-portal-client-ip');
      const log = (result: string) =>
        audit(deps.db, { email: user.email, app: 'ha', action: value === undefined ? action : `${action}:${value}`, target: entityId, result: source ? `${result} (${source})` : result, ip });
      const fail = (status: number, code: string) => {
        log(code);
        req.log.warn({ email: user.email, entityId, action, code }, 'ha action rejected');
        return reply.code(status).send({ error: code });
      };

      if (!canControl(req)) return fail(403, 'forbidden');
      const policy = await refreshPolicy();
      if (!visibleTo(user, policy, entityId)) return fail(403, 'forbidden');
      if (!limiter.allow(user.email)) return fail(429, 'rate_limited');

      let call;
      try {
        call = toServiceCall(entityId, action, value);
      } catch (err) {
        if (err instanceof ActionError) return fail(err.status, err.code);
        throw err;
      }

      if (killSwitch && !user.kiosk && !atHome(req)) {
        const ks = await deps.ha.getState(killSwitch);
        if (!ks) warnOnce(req, 'ks-missing', { entity: killSwitch }, 'kill-switch entity not found in Home Assistant: remote control stays enabled');
        if (!remoteEnabled(ks)) return fail(503, 'remote_disabled');
      }

      const current = await deps.ha.getState(entityId);
      if (!current) return fail(404, 'not_found');
      const secure = isSecure(current, policy);
      if (user.guest || user.kiosk) {
        if (needsConfirm(current, policy, !(user.guest?.needsApprovalSecure ?? false)) && confirm !== true) {
          return fail(409, 'confirmation_required');
        }
      } else {
        if (needsConfirm(current, policy, secureNeedsConfirm) && confirm !== true) return fail(409, 'confirmation_required');
        if (deps.stepUp && secure) {
          const gate = await deps.stepUp.check(user.email, { entityId, action, value }, stepUp);
          if (!gate.ok) return fail(gate.status, gate.code);
        }
      }

      if (user.guest && user.guest.needsApprovalSecure && secure) {
        if (!deps.guests) return fail(403, 'forbidden');
        const approval = deps.guests.requestApproval(user, { entityId, entityName: decorate(toPublicEntity(current)).name, action, value });
        log('pending_approval');
        return reply.code(202).send({ approvalId: approval.id, status: 'pending', expiresAt: approval.expiresAt });
      }

      const changed = await deps.ha.callService(call.domain, call.service, call.data);
      const after = changed.find((s) => s.entity_id === entityId) ?? (await deps.ha.getState(entityId)) ?? current;
      log('ok');
      req.log.info({ email: user.email, entityId, action, value }, 'ha action');
      notifier.actionDone({
        who: user.guest ? `${whoIs(user)} (viesis)` : whoIs(user),
        entityName: decorate(toPublicEntity(current)).name,
        action,
        value,
        secure: isSecure(current, policy),
        by: user.guest ? 'guest' : user.kiosk ? 'kiosk' : user.isAdmin ? 'admin' : 'user',
      });
      return { entity: decorate(toPublicEntity(after, { canControl: true, policy, secureNeedsConfirm, guest: guestView(req) })) };
    },
  );
}
