import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import { audit } from '../../db.js';
import {
  IDEA_STATUSES,
  cleanDoneDate,
  cleanIdeaInput,
  cleanPainInput,
  cleanTaskInput,
  createIdea,
  createPainPoint,
  createTask,
  decideTask,
  deletePainPoint,
  deleteTask,
  listIdeas,
  listMaintenance,
  listPainPoints,
  markDone,
  setIdeaStatus,
  text,
  updatePainPoint,
} from './care.js';

/**
 * Ieteikumi / Problēmas / Apkope endpoints. Registered inside the Plāns route scope (same access check:
 * admins + granted users, never guests or the kiosk); `canEdit` = not role 'viewer'.
 */
export function registerCareRoutes(
  scope: FastifyInstance,
  deps: { db: DatabaseSync; now: () => Date; canEdit: (req: FastifyRequest) => boolean },
): void {
  const { db } = deps;
  const log = (req: FastifyRequest, action: string, target: string) =>
    audit(db, { email: req.user!.email, app: 'plans', action, target, result: 'ok' });
  const denied = (req: FastifyRequest, reply: FastifyReply) => {
    if (deps.canEdit(req)) return false;
    void reply.code(403).send({ error: 'forbidden' });
    return true;
  };
  const opts = { bodyLimit: 64 * 1024 };

  // ---- pain points ----
  scope.get('/api/plans/pain-points', async () => ({ painPoints: listPainPoints(db) }));

  scope.post('/api/plans/pain-points', opts, async (req, reply) => {
    if (denied(req, reply)) return reply;
    const input = cleanPainInput(req.body);
    if (!input) return reply.code(400).send({ error: 'bad_pain_point' });
    const p = createPainPoint(db, input, req.user!.email, deps.now().toISOString());
    if (p === 'too_many') return reply.code(400).send({ error: 'too_many' });
    log(req, 'pain_create', p.id);
    return reply.code(201).send({ painPoint: p });
  });

  scope.post<{ Params: { id: string } }>('/api/plans/pain-points/:id', opts, async (req, reply) => {
    if (denied(req, reply)) return reply;
    const input = cleanPainInput(req.body);
    if (!input) return reply.code(400).send({ error: 'bad_pain_point' });
    const p = updatePainPoint(db, req.params.id, input, deps.now().toISOString());
    if (p === 'not_found') return reply.code(404).send({ error: p });
    log(req, 'pain_update', p.id);
    return { painPoint: p };
  });

  scope.post<{ Params: { id: string } }>('/api/plans/pain-points/:id/delete', async (req, reply) => {
    if (denied(req, reply)) return reply;
    if (!deletePainPoint(db, req.params.id)) return reply.code(404).send({ error: 'not_found' });
    log(req, 'pain_delete', req.params.id);
    return { ok: true };
  });

  // ---- ideas ----
  scope.get('/api/plans/ideas', async () => ({ ideas: listIdeas(db) }));

  scope.post('/api/plans/ideas', opts, async (req, reply) => {
    if (denied(req, reply)) return reply;
    const input = cleanIdeaInput(req.body);
    if (!input) return reply.code(400).send({ error: 'bad_idea' });
    const i = createIdea(db, input, 'user', req.user!.email, deps.now().toISOString());
    if (i === 'too_many') return reply.code(400).send({ error: 'too_many' });
    log(req, 'idea_create', i.id);
    return reply.code(201).send({ idea: i });
  });

  scope.post<{ Params: { id: string } }>('/api/plans/ideas/:id/status', async (req, reply) => {
    if (denied(req, reply)) return reply;
    const status = (req.body as { status?: unknown } | undefined)?.status;
    if (typeof status !== 'string' || !(IDEA_STATUSES as readonly string[]).includes(status)) return reply.code(400).send({ error: 'bad_status' });
    const i = setIdeaStatus(db, req.params.id, status as (typeof IDEA_STATUSES)[number], req.user!.email, deps.now().toISOString());
    if (i === 'not_found') return reply.code(404).send({ error: i });
    log(req, `idea_${status}`, i.id);
    return { idea: i };
  });

  // ---- maintenance ----
  scope.get('/api/plans/maintenance', async () => ({ tasks: listMaintenance(db, deps.now()) }));

  scope.post('/api/plans/maintenance', opts, async (req, reply) => {
    if (denied(req, reply)) return reply;
    const input = cleanTaskInput(req.body);
    if (!input) return reply.code(400).send({ error: 'bad_task' });
    const t = createTask(db, input, 'user', req.user!.email, deps.now());
    if (t === 'too_many') return reply.code(400).send({ error: 'too_many' });
    log(req, 'task_create', t.id);
    return reply.code(201).send({ task: t });
  });

  scope.post<{ Params: { id: string } }>('/api/plans/maintenance/:id/done', opts, async (req, reply) => {
    if (denied(req, reply)) return reply;
    const body = (req.body ?? {}) as { date?: unknown; note?: unknown };
    const date = cleanDoneDate(body.date, deps.now());
    const note = body.note === undefined || body.note === '' ? undefined : text(body.note, 500);
    if (!date || note === null) return reply.code(400).send({ error: 'bad_done' });
    const t = markDone(db, req.params.id, date, note, req.user!.email, deps.now());
    if (t === 'not_found') return reply.code(404).send({ error: t });
    if (t === 'not_active') return reply.code(409).send({ error: t });
    log(req, 'task_done', t.id);
    return { task: t };
  });

  for (const [action, status] of [['accept', 'active'], ['reject', 'rejected']] as const) {
    scope.post<{ Params: { id: string } }>(`/api/plans/maintenance/:id/${action}`, async (req, reply) => {
      if (denied(req, reply)) return reply;
      const t = decideTask(db, req.params.id, status, deps.now());
      if (t === 'not_found') return reply.code(404).send({ error: t });
      if (t === 'already_decided') return reply.code(409).send({ error: t });
      log(req, `task_${action}`, t.id);
      return { task: t };
    });
  }

  scope.post<{ Params: { id: string } }>('/api/plans/maintenance/:id/delete', async (req, reply) => {
    if (denied(req, reply)) return reply;
    const r = deleteTask(db, req.params.id);
    if (r === 'not_found') return reply.code(404).send({ error: r });
    if (r === 'repo_task') return reply.code(409).send({ error: r });
    log(req, 'task_delete', req.params.id);
    return { ok: true };
  });
}
