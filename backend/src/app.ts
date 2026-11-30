import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import type { AccessVerifier, Identity } from './auth/access.js';
import { getUser, getUserAppIds, type User } from './db.js';
import { HaUnavailableError, type HaApi } from './ha/client.js';
import { appsForUser } from './apps/registry.js';
import { registerHaRoutes } from './apps/ha/routes.js';
import type { HaEventSource } from './ha/ws.js';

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
  /** entities that need an explicit "are you sure?" (in addition to gates/garage doors/doors) */
  haConfirmEntities?: string[];
  /** live state changes (HA WebSocket); without it /api/apps/ha/stream is not registered */
  haEvents?: HaEventSource;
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

  app.get('/api/me', async (req) => {
    const user = req.user!;
    return {
      email: user.email,
      isAdmin: user.isAdmin,
      apps: appsForUser(user.isAdmin, getUserAppIds(deps.db, user.email)),
    };
  });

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
      whitelist: deps.haEntities,
      confirmEntities: deps.haConfirmEntities,
      events: deps.haEvents,
    });
  });

  return app;
}
