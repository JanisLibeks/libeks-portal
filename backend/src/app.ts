import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import type { AccessVerifier, Identity } from './auth/access.js';
import { cleanDisplayName, getUser, getUserAppIds, setDisplayName, type User } from './db.js';
import { HaUnavailableError, type HaApi } from './ha/client.js';
import { appsForUser } from './apps/registry.js';
import { registerHaRoutes } from './apps/ha/routes.js';
import { LabelResolver, NO_LABELS, type LabelSource } from './apps/ha/labels.js';
import { policyProvider } from './apps/ha/policy.js';
import { HaNotifier, type Notifier } from './apps/ha/notify.js';
import type { NotifyOn } from './settings.js';
import type { HaEventSource } from './ha/ws.js';
import { simpleWebAuthn, WebAuthnService, type WebAuthnCrypto } from './auth/webauthn.js';
import { registerWebAuthnRoutes } from './auth/webauthn-routes.js';

declare module 'fastify' {
  interface FastifyRequest {
    user: User | null;
  }
}

export interface AppDeps {
  db: DatabaseSync;
  /** null = Access not configured; only devIdentityEmail (local dev) can then authenticate */
  verifier: AccessVerifier | null;
  devIdentityEmail?: string;
  ha: HaApi;
  haEntities: string[];
  /** entities that need an explicit "are you sure?" */
  haConfirmEntities?: string[];
  /** entities that need a step-up (in addition to gate/garage/door covers) */
  haSecureEntities?: string[];
  /** HA label names (members are resolved through the HA template API) */
  labels?: { visible?: string; confirm?: string; secure?: string };
  /** override the label resolver (tests) */
  labelSource?: LabelSource;
  /** '' / undefined = no kill switch */
  killSwitchEntity?: string;
  notifyService?: string;
  notifyOn?: NotifyOn;
  /** override the notifier (tests) */
  notifier?: Notifier;
  /** live state changes (HA WebSocket); without it /api/apps/ha/stream is not registered */
  haEvents?: HaEventSource;
  /** fingerprint step-up; without it secure entities only need the confirmation dialog */
  webauthn?: { rpId: string; origin: string; crypto?: WebAuthnCrypto; now?: () => number };
  version: string;
  logger?: boolean;
}

const PUBLIC_PATHS = new Set(['/api/health']);

const header = (req: FastifyRequest, name: string): string | undefined => {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
};

export function buildApp(deps: AppDeps): FastifyInstance {
  const app = Fastify({ logger: deps.logger ?? false, bodyLimit: 16 * 1024 });

  app.decorateRequest('user', null);

  // Authentication: every request except PUBLIC_PATHS must carry valid Cloudflare Access JWTs.
  app.addHook('onRequest', async (req, reply) => {
    const path = req.url.split('?')[0] ?? '';
    if (PUBLIC_PATHS.has(path)) return;

    let identity: Identity;
    try {
      if (deps.verifier) {
        await deps.verifier.verifyService(header(req, 'cf-access-jwt-assertion'));
        identity = await deps.verifier.verifyUser(header(req, 'x-portal-user-jwt'));
      } else if (deps.devIdentityEmail) {
        identity = { email: deps.devIdentityEmail };
      } else {
        throw new Error('Cloudflare Access is not configured');
      }
    } catch (err) {
      req.log.warn({ reason: (err as Error).message }, 'authentication failed');
      return reply.code(401).send({ error: 'unauthorized' });
    }

    const user = getUser(deps.db, identity.email);
    if (!user) {
      req.log.warn({ email: identity.email }, 'authenticated but unknown user');
      return reply.code(403).send({ error: 'forbidden' });
    }
    req.user = user;
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HaUnavailableError) {
      req.log.warn({ reason: err.message }, 'home assistant unavailable');
      return reply.code(502).send({ error: 'ha_unavailable' });
    }
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) req.log.error(err);
    return reply.code(status).send({ error: status >= 500 ? 'internal_error' : 'bad_request' });
  });

  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: 'not_found' }));

  app.get('/api/health', async () => ({
    status: 'ok',
    version: deps.version,
    access: deps.verifier !== null,
    ha: await deps.ha.ping(),
  }));

  const meView = (user: User) => ({
    email: user.email,
    displayName: user.displayName,
    isAdmin: user.isAdmin,
    apps: appsForUser(user.isAdmin, getUserAppIds(deps.db, user.email)),
  });

  app.get('/api/me', async (req) => meView(req.user!));

  app.put<{ Body: { displayName: string } }>(
    '/api/me',
    {
      schema: {
        body: {
          type: 'object',
          required: ['displayName'],
          additionalProperties: false,
          properties: { displayName: { type: 'string', maxLength: 200 } },
        },
      },
    },
    async (req, reply) => {
      const name = cleanDisplayName(req.body.displayName);
      if (!name) return reply.code(400).send({ error: 'invalid_name' });
      setDisplayName(deps.db, req.user!.email, name);
      return meView(getUser(deps.db, req.user!.email)!);
    },
  );

  const labelNames = deps.labels ?? {};
  const labelSource =
    deps.labelSource ??
    (Object.values(labelNames).some(Boolean)
      ? new LabelResolver(deps.ha, Object.values(labelNames).filter((l): l is string => Boolean(l)), app.log)
      : NO_LABELS);
  const policy = policyProvider(
    {
      whitelist: deps.haEntities,
      confirmEntities: deps.haConfirmEntities,
      secureEntities: deps.haSecureEntities,
      labels: labelNames,
    },
    labelSource,
  );
  const notifier = deps.notifier ?? new HaNotifier(deps.ha, deps.notifyService ?? '', deps.notifyOn ?? 'all', app.log);

  const webauthn = deps.webauthn
    ? new WebAuthnService({
        db: deps.db,
        crypto: deps.webauthn.crypto ?? simpleWebAuthn,
        config: { rpId: deps.webauthn.rpId, origin: deps.webauthn.origin, rpName: 'Libeks' },
        now: deps.webauthn.now,
        // Shown INSIDE Home Assistant on purpose: entering it proves access to HA, not just to a Google session.
        showCode: async (code) => {
          await deps.ha.callService('persistent_notification', 'create', {
            notification_id: 'libeks_enroll',
            title: 'Libeks: tālruņa reģistrācija',
            message: `Kods tālruņa reģistrācijai portālā: **${code}** (derīgs 10 minūtes). Ja tu to nepieprasīji, neievadi to nekur.`,
          });
        },
        onRegistered: (email, deviceName) => {
          const who = getUser(deps.db, email);
          notifier.notice?.(`Jauna ierīce reģistrēta pirksta nospiedumam: ${deviceName} (${who?.displayName ?? email.split('@')[0]})`);
        },
      })
    : undefined;
  if (webauthn) registerWebAuthnRoutes(app, { service: webauthn, db: deps.db });

  // Each app gets its own scope with an authorization check.
  app.register(async (scope) => {
    scope.addHook('preHandler', async (req, reply) => {
      const user = req.user!;
      if (!user.isAdmin && !getUserAppIds(deps.db, user.email).includes('ha')) {
        return reply.code(403).send({ error: 'forbidden' });
      }
    });
    registerHaRoutes(scope, {
      ha: deps.ha,
      db: deps.db,
      policy,
      killSwitchEntity: deps.killSwitchEntity,
      notifier,
      events: deps.haEvents,
      stepUp: webauthn,
    });
  });

  return app;
}
