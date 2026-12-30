import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import { createDevice, getRecord, listDevices, listRecords, MAX_RECORDS_PER_SYNC, RECORD_KINDS, recordProblem, revokeDevice, saveRecord, type PhoneRecord, type RecordKind } from './store.js';
import { faultHistory, FEED_FILTERS, historyFeed, listCars, scanView } from './summary.js';
import { bookPage, bookPreview } from './book.js';
import { applyDecisions, pendingProposals } from './proposals.js';

export const CAR_SYNC_PATH = '/api/car/sync';
/** One sync request: up to MAX_RECORDS_PER_SYNC records (each ≤ 1 MiB, normally a few KiB). */
export const CAR_SYNC_BODY_LIMIT = 8 * 1024 * 1024;

export interface CarRouteDeps {
  db: DatabaseSync;
  now: () => Date;
}

const header = (req: FastifyRequest, name: string): string | undefined => {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
};

/** "Bearer lc_…" → token. */
export function bearer(req: FastifyRequest): string | undefined {
  const m = /^Bearer\s+(\S+)$/i.exec(header(req, 'authorization') ?? '');
  return m?.[1];
}

/**
 * Phone upload. Authentication happens in the app's onRequest hook (Access service JWT + device token);
 * `req.carDevice` is the device id.
 */
export function registerCarSyncRoute(app: FastifyInstance, deps: CarRouteDeps): void {
  app.post<{ Body: { records?: unknown; proposals?: { decisions?: unknown } } }>(CAR_SYNC_PATH, { bodyLimit: CAR_SYNC_BODY_LIMIT }, async (req, reply) => {
    // Only a phone that passed the device-token check may upload (defence in depth for the auth hook).
    if (req.carDevice === null) return reply.code(401).send({ error: 'bad_device_token' });
    const records = req.body?.records;
    const proposals = req.body?.proposals;
    const wantsProposals = Boolean(proposals) && typeof proposals === 'object';
    if (!Array.isArray(records) || (records.length === 0 && !wantsProposals)) return reply.code(400).send({ error: 'no_records' });
    if (records.length > MAX_RECORDS_PER_SYNC) return reply.code(400).send({ error: 'too_many_records', max: MAX_RECORDS_PER_SYNC });
    const accepted: string[] = [];
    const rejected: { id: string | null; error: string }[] = [];
    const now = deps.now();
    for (const r of records) {
      const problem = recordProblem(r);
      const id = typeof (r as { id?: unknown })?.id === 'string' ? (r as { id: string }).id : null;
      if (problem) rejected.push({ id, error: problem });
      else {
        saveRecord(deps.db, r as PhoneRecord, req.carDevice ?? null, now);
        accepted.push(id!);
      }
    }
    if (!wantsProposals) return { accepted, rejected };
    const decided = applyDecisions(deps.db, proposals!.decisions, req.carDevice, now);
    return { accepted, rejected, decided, proposals: pendingProposals(deps.db) };
  });
}

/** /api/apps/car/* — the Auto tile. Admins only. */
export function registerCarRoutes(app: FastifyInstance, deps: CarRouteDeps): void {
  app.register(async (scope) => {
    scope.addHook('preHandler', async (req, reply) => {
      if (!req.user?.isAdmin) return reply.code(403).send({ error: 'forbidden' });
    });

    scope.get('/api/apps/car/summary', async () => ({
      cars: listCars(deps.db).map((c) => ({ ...c, openFaults: c.lastScan?.faults ?? [], lastScan: c.lastScan && { ...c.lastScan, modules: undefined, faults: undefined } })),
      devices: listDevices(deps.db).length,
    }));

    scope.get<{ Querystring: { car?: string; kind?: string; limit?: string } }>('/api/apps/car/records', async (req, reply) => {
      const kind = req.query.kind;
      if (kind && !(RECORD_KINDS as readonly string[]).includes(kind)) return reply.code(400).send({ error: 'bad_kind' });
      return { records: listRecords(deps.db, { carId: req.query.car, kind: kind as RecordKind | undefined, limit: Number(req.query.limit) || 50 }) };
    });

    scope.get<{ Params: { id: string } }>('/api/apps/car/records/:id', async (req, reply) => {
      const r = getRecord(deps.db, req.params.id);
      if (!r) return reply.code(404).send({ error: 'not_found' });
      return { record: r, ...(r.kind === 'scan' ? { scan: scanView(r) } : {}) };
    });

    scope.get<{ Params: { car: string } }>('/api/apps/car/cars/:car/faults', async (req) => ({ faults: faultHistory(deps.db, req.params.car) }));

    // History feed: diagnostics records + the book's automatic service / coding / cleared-fault entries.
    scope.get<{ Params: { car: string }; Querystring: { kind?: string; limit?: string; offset?: string } }>('/api/apps/car/cars/:car/feed', async (req, reply) => {
      const kind = req.query.kind;
      if (kind && !(FEED_FILTERS as readonly string[]).includes(kind)) return reply.code(400).send({ error: 'bad_kind' });
      return historyFeed(deps.db, req.params.car, { kind, limit: Number(req.query.limit) || 30, offset: Number(req.query.offset) || 0 });
    });

    // ---- service book (read-only; reminders are not synced by the phone)
    scope.get<{ Params: { car: string } }>('/api/apps/car/cars/:car/book', async (req) => bookPage(deps.db, req.params.car, deps.now()));

    scope.get<{ Params: { car: string; id: string; att: string } }>('/api/apps/car/cars/:car/book/:id/attachments/:att', async (req, reply) => {
      const img = bookPreview(deps.db, req.params.car, req.params.id, req.params.att);
      if (!img) return reply.code(404).send({ error: 'not_found' });
      return reply
        .header('content-type', img.mime)
        .header('cache-control', 'private, max-age=86400')
        .header('x-content-type-options', 'nosniff')
        .send(img.bytes);
    });

    // ---- devices (phones allowed to upload)
    scope.get('/api/apps/car/devices', async () => ({ devices: listDevices(deps.db) }));

    scope.post<{ Body: { name?: unknown } }>('/api/apps/car/devices', async (req, reply) => {
      const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 60) : '';
      if (!name) return reply.code(400).send({ error: 'invalid_name' });
      const { device, token } = createDevice(deps.db, name, req.user!.email, deps.now());
      // The token is shown once; only its hash is stored.
      return reply.code(201).send({ device, token });
    });

    scope.post<{ Params: { id: string } }>('/api/apps/car/devices/:id/delete', async (req, reply) => {
      const ok = revokeDevice(deps.db, Number(req.params.id), deps.now());
      if (!ok) return reply.code(404).send({ error: 'not_found' });
      return { devices: listDevices(deps.db) };
    });
  });
}
