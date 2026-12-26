import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import { audit } from '../../db.js';
import { hashToken } from '../car/store.js';
import { loadPanoramas, PANO_NAME, TIMES, VIEW_ID, type PanoSurface, type TimeOfDay } from './panoramas.js';
import { listVariants, repoVariants } from './store.js';
import type { Override } from './types.js';

/**
 * Skati render queue: a design variant's look rendered on the home PC.
 * - A user asks for (view, day|evening, variant). The variant's render overrides (material:…, furniture:…,
 *   kitchen…, plus room wall/floor colours and fixture colour/remove) and the panorama set's renderVersion are
 *   hashed; an existing job with that hash is reused (the cache), otherwise a job is queued.
 * - The PC worker (outbound only: polls api.libeks.eu with an Access service token + its own worker token)
 *   takes the next job, renders it with Blender and uploads the files, then reports done/failed.
 * - The PC counts as on while it polled in the last WORKER_ONLINE_MS; otherwise the app says the render waits.
 * Results live on disk under <cacheDir>/renders/<job id>/; only the newest MAX_JOBS jobs are kept.
 */

export const RENDER_WORKER_PREFIX = '/api/plans/worker/';
export const WORKER_ONLINE_MS = 90_000;
export const STALE_RUNNING_MS = 3 * 60 * 60_000;
export const MAX_QUEUED = 30;
export const MAX_JOBS = 200;
export const MAX_RESULT_BYTES = 30 * 1024 * 1024;
export const RESULT_FILES: Record<string, { key: string; mime: string }> = {
  'pano.webp': { key: 'beauty', mime: 'image/webp' },
  'light.png': { key: 'light', mime: 'image/png' },
  'gloss.png': { key: 'gloss', mime: 'image/png' },
  'albedo.png': { key: 'albedo', mime: 'image/png' },
  'mask.png': { key: 'mask', mime: 'image/png' },
};
const JOB_ID = /^r-[0-9a-f]{12}$/;
const HEX = /^#[0-9a-fA-F]{6}$/;

export type JobStatus = 'queued' | 'running' | 'done' | 'failed';

interface JobRow {
  id: string;
  hash: string;
  view_id: string;
  time: string;
  variant_id: string | null;
  overrides: string;
  status: JobStatus;
  error: string | null;
  files: string;
  meta: string | null;
  created_by: string;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface RenderSet {
  exposure: number;
  rgbmRange: number;
  width: number;
  surfaces: PanoSurface[];
}

export interface PublicJob {
  id: string;
  view: string;
  time: TimeOfDay;
  variantId: string | null;
  status: JobStatus;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
  /** key (beauty, light, gloss, albedo, mask) → URL */
  files: Record<string, string>;
  set: RenderSet | null;
}

/** The overrides that change a render, in render-tool terms; other overrides (build-ups, specs…) are dropped. */
export function renderOverrides(overrides: Override[]): Override[] {
  const out: Override[] = [];
  for (const o of overrides) {
    const t = o.target;
    if (t.startsWith('material:') || t.startsWith('furniture:') || t === 'kitchen' || t.startsWith('kitchen:')) out.push(o);
    else if (t.startsWith('room:') && (o.field === 'wallColor' || o.field === 'floorColor') && typeof o.value === 'string' && HEX.test(o.value))
      out.push({ target: `material:${t.slice(5)}/${o.field === 'wallColor' ? 'wall' : 'floor'}`, field: 'material', value: o.value });
    else if (t.startsWith('fixture:') && o.field === 'color' && typeof o.value === 'string' && HEX.test(o.value))
      out.push({ target: `furniture:${t.slice(8)}`, field: 'color', value: o.value });
    else if (t.startsWith('fixture:') && o.field === 'remove') out.push({ target: `furniture:${t.slice(8)}`, field: 'hidden', value: 1 });
  }
  return out;
}

export function renderHash(view: string, time: TimeOfDay, overrides: Override[], renderVersion: string): string {
  return createHash('sha256').update(JSON.stringify({ view, time, overrides, renderVersion })).digest('hex');
}

const fromRow = (r: JobRow): PublicJob => {
  const files: Record<string, string> = {};
  for (const name of JSON.parse(r.files) as string[]) {
    const f = RESULT_FILES[name];
    if (f) files[f.key] = `/api/plans/renders/${r.id}/${name}`;
  }
  return {
    id: r.id,
    view: r.view_id,
    time: r.time as TimeOfDay,
    variantId: r.variant_id,
    status: r.status,
    error: r.error,
    createdAt: r.created_at,
    finishedAt: r.finished_at,
    files,
    set: r.meta ? (JSON.parse(r.meta) as RenderSet) : null,
  };
};

/** Cleans the worker's description of a finished set (exposure, surfaces for recolouring). */
export function cleanSet(v: unknown): RenderSet | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const n = (x: unknown, d: number) => (typeof x === 'number' && Number.isFinite(x) ? x : d);
  const surfaces = Array.isArray(o['surfaces']) ? (o['surfaces'] as unknown[]).slice(0, 255) : [];
  return {
    exposure: n(o['exposure'], 0),
    rgbmRange: n(o['rgbmRange'], 16),
    width: n(o['width'], 0),
    surfaces: surfaces.flatMap((s) => {
      const x = (s && typeof s === 'object' ? s : {}) as Record<string, unknown>;
      const index = n(x['index'], 0);
      if (index < 1 || index > 255) return [];
      const t = (k: string, max: number) => (typeof x[k] === 'string' ? (x[k] as string).slice(0, max) : '');
      return [{ index, slot: t('slot', 120), surface: t('surface', 30), albedo: HEX.test(t('albedo', 7)) ? t('albedo', 7) : '#e3e4df', label: t('label', 80) }];
    }),
  };
}

export class RenderQueue {
  constructor(
    private readonly db: DatabaseSync,
    private readonly dir: string,
    private readonly now: () => Date,
  ) {}

  jobDir(id: string): string {
    return join(this.dir, id);
  }

  get(id: string): JobRow | undefined {
    if (!JOB_ID.test(id)) return undefined;
    return this.db.prepare('SELECT * FROM plans_render_jobs WHERE id = ?').get(id) as unknown as JobRow | undefined;
  }

  list(variantId?: string): PublicJob[] {
    const rows = variantId
      ? this.db.prepare('SELECT * FROM plans_render_jobs WHERE variant_id = ? ORDER BY created_at DESC LIMIT 200').all(variantId)
      : this.db.prepare('SELECT * FROM plans_render_jobs ORDER BY created_at DESC LIMIT 200').all();
    return (rows as unknown as JobRow[]).map(fromRow);
  }

  /** Reuses a job with the same inputs (requeues a failed one), else queues a new one. */
  request(input: { view: string; time: TimeOfDay; variantId: string; overrides: Override[]; renderVersion: string }, email: string):
    | { job: PublicJob; created: boolean }
    | 'queue_full' {
    const hash = renderHash(input.view, input.time, input.overrides, input.renderVersion);
    const at = this.now().toISOString();
    const old = this.db.prepare('SELECT * FROM plans_render_jobs WHERE hash = ?').get(hash) as unknown as JobRow | undefined;
    if (old && old.status !== 'failed') return { job: fromRow(old), created: false };
    const { n } = this.db.prepare(`SELECT COUNT(*) AS n FROM plans_render_jobs WHERE status IN ('queued', 'running')`).get() as { n: number };
    if (n >= MAX_QUEUED) return 'queue_full';
    if (old) {
      this.db
        .prepare(`UPDATE plans_render_jobs SET status = 'queued', error = NULL, files = '[]', meta = NULL, started_at = NULL, finished_at = NULL, created_at = ?, created_by = ? WHERE id = ?`)
        .run(at, email, old.id);
      return { job: fromRow(this.get(old.id)!), created: true };
    }
    const id = `r-${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    this.db
      .prepare(
        `INSERT INTO plans_render_jobs (id, hash, view_id, time, variant_id, overrides, status, files, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, 'queued', '[]', ?, ?)`,
      )
      .run(id, hash, input.view, input.time, input.variantId, JSON.stringify(input.overrides), email, at);
    this.prune();
    return { job: fromRow(this.get(id)!), created: true };
  }

  /** Worker: the oldest queued job, now running (stale running jobs go back to the queue first). */
  take(): { id: string; hash: string; view: string; time: TimeOfDay; overrides: Override[] } | null {
    const now = this.now();
    this.db
      .prepare(`UPDATE plans_render_jobs SET status = 'queued', started_at = NULL WHERE status = 'running' AND started_at < ?`)
      .run(new Date(now.getTime() - STALE_RUNNING_MS).toISOString());
    const r = this.db.prepare(`SELECT * FROM plans_render_jobs WHERE status = 'queued' ORDER BY created_at, rowid LIMIT 1`).get() as unknown as JobRow | undefined;
    if (!r) return null;
    this.db.prepare(`UPDATE plans_render_jobs SET status = 'running', started_at = ?, files = '[]' WHERE id = ?`).run(now.toISOString(), r.id);
    rmSync(this.jobDir(r.id), { recursive: true, force: true });
    return { id: r.id, hash: r.hash, view: r.view_id, time: r.time as TimeOfDay, overrides: JSON.parse(r.overrides) as Override[] };
  }

  saveFile(id: string, name: string, bytes: Buffer): 'ok' | 'not_found' | 'bad_name' | 'not_running' {
    const r = this.get(id);
    if (!r) return 'not_found';
    if (!RESULT_FILES[name]) return 'bad_name';
    if (r.status !== 'running') return 'not_running';
    mkdirSync(this.jobDir(id), { recursive: true });
    writeFileSync(join(this.jobDir(id), name), bytes);
    const files = new Set(JSON.parse(r.files) as string[]);
    files.add(name);
    this.db.prepare('UPDATE plans_render_jobs SET files = ? WHERE id = ?').run(JSON.stringify([...files]), id);
    return 'ok';
  }

  finish(id: string, ok: boolean, error: string | null, set: RenderSet | null): PublicJob | 'not_found' | 'not_running' | 'missing_files' {
    const r = this.get(id);
    if (!r) return 'not_found';
    if (r.status !== 'running') return 'not_running';
    const files = JSON.parse(r.files) as string[];
    if (ok && !files.includes('pano.webp')) return 'missing_files';
    this.db
      .prepare('UPDATE plans_render_jobs SET status = ?, error = ?, meta = ?, finished_at = ? WHERE id = ?')
      .run(ok ? 'done' : 'failed', ok ? null : (error ?? 'failed').slice(0, 300), ok && set ? JSON.stringify(set) : null, this.now().toISOString(), id);
    if (!ok) rmSync(this.jobDir(id), { recursive: true, force: true });
    return fromRow(this.get(id)!);
  }

  private prune(): void {
    const old = this.db
      .prepare(`SELECT id FROM plans_render_jobs WHERE status IN ('done', 'failed') ORDER BY created_at DESC LIMIT -1 OFFSET ?`)
      .all(MAX_JOBS) as { id: string }[];
    for (const { id } of old) {
      this.db.prepare('DELETE FROM plans_render_jobs WHERE id = ?').run(id);
      rmSync(this.jobDir(id), { recursive: true, force: true });
    }
  }

  // ---- worker identity

  createWorkerToken(email: string): string {
    const token = `rw_${randomBytes(24).toString('base64url')}`;
    this.db
      .prepare(
        `INSERT INTO plans_render_worker (id, token_hash, created_by, created_at, last_seen_at) VALUES (1, ?, ?, ?, NULL)
         ON CONFLICT(id) DO UPDATE SET token_hash = excluded.token_hash, created_by = excluded.created_by, created_at = excluded.created_at, last_seen_at = NULL`,
      )
      .run(hashToken(token), email, this.now().toISOString());
    return token;
  }

  deleteWorker(): void {
    this.db.prepare('DELETE FROM plans_render_worker').run();
  }

  /** True (and marks the PC seen) when the token is the worker's. */
  checkWorker(token: string | undefined): boolean {
    if (!token || token.length < 20 || token.length > 200) return false;
    const row = this.db.prepare('SELECT token_hash FROM plans_render_worker WHERE id = 1').get() as { token_hash: string } | undefined;
    if (!row || row.token_hash !== hashToken(token)) return false;
    this.db.prepare('UPDATE plans_render_worker SET last_seen_at = ? WHERE id = 1').run(this.now().toISOString());
    return true;
  }

  worker(): { configured: boolean; online: boolean; lastSeenAt: string | null; queued: number } {
    const row = this.db.prepare('SELECT last_seen_at FROM plans_render_worker WHERE id = 1').get() as { last_seen_at: string | null } | undefined;
    const { n } = this.db.prepare(`SELECT COUNT(*) AS n FROM plans_render_jobs WHERE status IN ('queued', 'running')`).get() as { n: number };
    const seen = row?.last_seen_at ?? null;
    return { configured: Boolean(row), online: Boolean(seen && this.now().getTime() - Date.parse(seen) < WORKER_ONLINE_MS), lastSeenAt: seen, queued: n };
  }
}

function sendFile(reply: FastifyReply, path: string, mime: string, immutable: boolean) {
  reply
    .header('cache-control', immutable ? 'private, max-age=31536000, immutable' : 'private, max-age=86400')
    .header('x-content-type-options', 'nosniff')
    .header('content-type', mime)
    .header('content-length', String(statSync(path).size));
  return reply.send(createReadStream(path));
}

const MIME: Record<string, string> = { webp: 'image/webp', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg' };

/** Variant overrides by id (database first, then the repo's variants.json). */
function variantOverrides(db: DatabaseSync, id: string): Override[] | null {
  const v = listVariants(db).find((x) => x.id === id) ?? repoVariants(db).find((x) => x.id === id);
  return v ? v.overrides : null;
}

/** User routes, registered inside the Plāns scope (its preHandler already checked the user may use Plāns). */
export function registerSkatiRoutes(
  scope: FastifyInstance,
  deps: { db: DatabaseSync; queue: RenderQueue; panoramasDir: string | null; canEdit: (req: FastifyRequest) => boolean },
): void {
  const { db, queue } = deps;

  scope.get('/api/plans/panoramas', async () => {
    const p = loadPanoramas(db);
    return { manifest: p?.manifest ?? null, updatedAt: p?.updatedAt ?? null, worker: queue.worker() };
  });

  scope.get<{ Params: { name: string } }>('/api/plans/pano/:name', async (req, reply) => {
    const name = req.params.name;
    const path = deps.panoramasDir && PANO_NAME.test(name) ? join(deps.panoramasDir, name) : null;
    if (!path || !existsSync(path)) return reply.code(404).send({ error: 'not_found' });
    return sendFile(reply, path, MIME[name.slice(name.lastIndexOf('.') + 1)]!, true);
  });

  scope.get<{ Querystring: { variant?: string } }>('/api/plans/renders', async (req) => ({
    jobs: queue.list(typeof req.query.variant === 'string' ? req.query.variant.slice(0, 80) : undefined),
    worker: queue.worker(),
  }));

  scope.post<{ Body: { view?: unknown; time?: unknown; variant?: unknown } }>('/api/plans/renders', async (req, reply) => {
    if (!deps.canEdit(req)) return reply.code(403).send({ error: 'forbidden' });
    const { view, time, variant } = req.body ?? {};
    const p = loadPanoramas(db);
    if (typeof view !== 'string' || !VIEW_ID.test(view) || !p?.manifest.views.some((v) => v.id === view)) return reply.code(400).send({ error: 'bad_view' });
    if (typeof time !== 'string' || !(TIMES as readonly string[]).includes(time)) return reply.code(400).send({ error: 'bad_time' });
    if (typeof variant !== 'string' || variant.length > 80) return reply.code(400).send({ error: 'bad_variant' });
    const ov = variantOverrides(db, variant);
    if (!ov) return reply.code(404).send({ error: 'variant_not_found' });
    const overrides = renderOverrides(ov);
    if (overrides.length === 0) return reply.code(400).send({ error: 'nothing_to_render' });
    const r = queue.request({ view, time: time as TimeOfDay, variantId: variant, overrides, renderVersion: p.manifest.renderVersion }, req.user!.email);
    if (r === 'queue_full') return reply.code(429).send({ error: 'queue_full' });
    if (r.created) audit(db, { email: req.user!.email, app: 'plans', action: 'render_request', target: r.job.id, result: 'queued' });
    return reply.code(r.created ? 201 : 200).send({ job: r.job, worker: queue.worker() });
  });

  scope.get<{ Params: { id: string; name: string } }>('/api/plans/renders/:id/:name', async (req, reply) => {
    const r = queue.get(req.params.id);
    const f = RESULT_FILES[req.params.name];
    const path = r && f && r.status === 'done' ? join(queue.jobDir(r.id), req.params.name) : null;
    if (!path || !f || !existsSync(path)) return reply.code(404).send({ error: 'not_found' });
    return sendFile(reply, path, f.mime, true);
  });

  scope.post('/api/plans/render-worker/token', async (req, reply) => {
    if (!req.user!.isAdmin) return reply.code(403).send({ error: 'forbidden' });
    const token = queue.createWorkerToken(req.user!.email);
    audit(db, { email: req.user!.email, app: 'plans', action: 'render_worker_token', result: 'created' });
    return reply.code(201).send({ token });
  });

  scope.post('/api/plans/render-worker/delete', async (req, reply) => {
    if (!req.user!.isAdmin) return reply.code(403).send({ error: 'forbidden' });
    queue.deleteWorker();
    audit(db, { email: req.user!.email, app: 'plans', action: 'render_worker_delete', result: 'ok' });
    return { ok: true };
  });
}

/**
 * PC worker routes. Authentication happens in the app's onRequest hook (Access service JWT + worker token);
 * `req.renderWorker` is true here.
 */
export function registerRenderWorkerRoutes(app: FastifyInstance, deps: { queue: RenderQueue }): void {
  const { queue } = deps;
  app.register(async (scope) => {
    scope.addHook('preHandler', async (req, reply) => {
      if (!req.renderWorker) return reply.code(401).send({ error: 'unauthorized' });
    });
    scope.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: MAX_RESULT_BYTES }, (_req, body, done) => done(null, body));

    scope.post(`${RENDER_WORKER_PREFIX}poll`, async () => ({ job: queue.take() }));

    scope.post<{ Params: { id: string; name: string }; Body: Buffer }>(
      `${RENDER_WORKER_PREFIX}jobs/:id/files/:name`,
      { bodyLimit: MAX_RESULT_BYTES },
      async (req, reply) => {
        if (!Buffer.isBuffer(req.body) || req.body.length === 0) return reply.code(400).send({ error: 'empty' });
        const r = queue.saveFile(req.params.id, req.params.name, req.body);
        if (r === 'not_found') return reply.code(404).send({ error: r });
        if (r !== 'ok') return reply.code(409).send({ error: r });
        return { ok: true };
      },
    );

    scope.post<{ Params: { id: string }; Body: { ok?: unknown; error?: unknown; set?: unknown } }>(
      `${RENDER_WORKER_PREFIX}jobs/:id/done`,
      { bodyLimit: 256 * 1024 },
      async (req, reply) => {
        const b = req.body ?? {};
        const r = queue.finish(req.params.id, b.ok === true, typeof b.error === 'string' ? b.error : null, cleanSet(b.set));
        if (r === 'not_found') return reply.code(404).send({ error: r });
        if (typeof r === 'string') return reply.code(409).send({ error: r });
        return { job: r };
      },
    );
  });
}
