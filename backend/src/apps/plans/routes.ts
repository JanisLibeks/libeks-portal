import { createReadStream, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import { audit, getAppRole, type User } from '../../db.js';
import type { PlansSync } from './sync.js';
import {
  cleanVariantInput,
  createVariant,
  decideVariant,
  getDrawing,
  listDrawings,
  listVariants,
  loadHouse,
  publicVariant,
  repoVariants,
} from './store.js';
import type { Variant } from './types.js';
import { registerCareRoutes } from './careRoutes.js';
import { registerSkatiRoutes, type RenderQueue } from './renders.js';

/**
 * "Plāns": the house as built (2D/3D viewer data), photographed drawings and design variants.
 * Admins, plus users an admin granted the app; never guests or the wall display (kiosk listener).
 * Role 'viewer' can look but not create or decide variants.
 */

export interface PlansRouteDeps {
  db: DatabaseSync;
  now: () => Date;
  sync?: PlansSync;
  queue?: RenderQueue;
}

const STATUSES = new Set(['proposed', 'accepted', 'rejected']);

const role = (db: DatabaseSync, u: User) => (u.isAdmin ? 'admin' : getAppRole(db, u.email, 'plans'));

export function registerPlansRoutes(app: FastifyInstance, deps: PlansRouteDeps): void {
  const { db } = deps;
  const canEdit = (req: FastifyRequest) => {
    const r = role(db, req.user!);
    return r !== undefined && r !== 'viewer';
  };

  app.register(async (scope) => {
    scope.addHook('preHandler', async (req, reply) => {
      const u = req.user;
      if (!u || u.guest || u.kiosk || role(db, u) === undefined) return reply.code(403).send({ error: 'forbidden' });
    });

    scope.get('/api/plans/house', async (_req, reply) => {
      const stored = loadHouse(db);
      if (!stored) return reply.code(404).send({ error: 'no_house' });
      const own = listVariants(db).map(publicVariant);
      return { ...stored.house, variants: [...repoVariants(db), ...own] };
    });

    scope.get('/api/plans/status', async () => ({
      updatedAt: loadHouse(db)?.updatedAt ?? null,
      sync: deps.sync?.getStatus() ?? null,
    }));

    scope.post('/api/plans/refresh', async (req, reply) => {
      if (!req.user!.isAdmin) return reply.code(403).send({ error: 'forbidden' });
      if (!deps.sync?.configured) return reply.code(409).send({ error: 'sync_not_configured' });
      audit(db, { email: req.user!.email, app: 'plans', action: 'sync', result: 'started' });
      return { sync: await deps.sync.run() };
    });

    scope.get('/api/plans/drawings', async () => ({
      drawings: listDrawings(db).map(({ id, title, sheet, kind, rotate, size, mime }) => ({ id, title, sheet, kind, rotate, size, mime })),
    }));

    scope.get<{ Params: { id: string } }>('/api/plans/drawings/:id', async (req, reply) => {
      const d = getDrawing(db, req.params.id);
      const path = d && deps.sync ? join(deps.sync.drawingsDir, `${d.sha}.${d.file.slice(d.file.lastIndexOf('.') + 1).toLowerCase()}`) : null;
      if (!d || !path || !existsSync(path)) return reply.code(404).send({ error: 'not_found' });
      const etag = `"${d.sha}"`;
      reply.header('cache-control', 'private, max-age=86400').header('etag', etag).header('x-content-type-options', 'nosniff');
      if (req.headers['if-none-match'] === etag) return reply.code(304).send();
      return reply.header('content-type', d.mime).header('content-length', String(d.size)).send(createReadStream(path));
    });

    scope.get<{ Querystring: { status?: string } }>('/api/plans/variants', async (req, reply) => {
      const s = req.query.status;
      if (s !== undefined && !STATUSES.has(s)) return reply.code(400).send({ error: 'bad_status' });
      return { variants: listVariants(db, s as Variant['status'] | undefined) };
    });

    scope.post('/api/plans/variants', { bodyLimit: 128 * 1024 }, async (req, reply) => {
      if (!canEdit(req)) return reply.code(403).send({ error: 'forbidden' });
      const input = cleanVariantInput(req.body);
      if (!input) return reply.code(400).send({ error: 'bad_variant' });
      const v = createVariant(db, input, 'user', req.user!.email, deps.now().toISOString());
      if (v === 'too_many') return reply.code(400).send({ error: 'too_many' });
      audit(db, { email: req.user!.email, app: 'plans', action: 'variant_create', target: v.id, result: 'ok' });
      return reply.code(201).send({ variant: v });
    });

    registerCareRoutes(scope, { db, now: deps.now, canEdit });
    if (deps.queue) registerSkatiRoutes(scope, { db, queue: deps.queue, panoramasDir: deps.sync?.panoramasDir ?? null, canEdit });

    for (const [action, status] of [['accept', 'accepted'], ['reject', 'rejected']] as const) {
      scope.post<{ Params: { id: string } }>(`/api/plans/variants/:id/${action}`, async (req, reply) => {
        if (!canEdit(req)) return reply.code(403).send({ error: 'forbidden' });
        const r = decideVariant(db, req.params.id, status, req.user!.email, deps.now().toISOString());
        if (r === 'not_found') return reply.code(404).send({ error: r });
        if (r === 'already_decided') return reply.code(409).send({ error: r });
        audit(db, { email: req.user!.email, app: 'plans', action: `variant_${action}`, target: r.id, result: 'ok' });
        return { variant: r };
      });
    }
  });
}
