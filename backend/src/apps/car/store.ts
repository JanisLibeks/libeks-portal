import { createHash, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export const RECORD_KINDS = ['scan', 'faults', 'live', 'mileage', 'coding-backup', 'note', 'app-log', 'book-entry'] as const;
export const APP_LOG = 'app-log';
export type RecordKind = (typeof RECORD_KINDS)[number];
export const BOOK_ENTRY = 'book-entry';
export const NOT_HISTORY = `kind NOT IN ('${APP_LOG}', '${BOOK_ENTRY}')`;

export const MAX_RECORD_BYTES = 1024 * 1024;
export const MAX_RECORDS_PER_SYNC = 50;

export interface CarRecordRow {
  id: string;
  carId: string;
  kind: RecordKind;
  createdAt: number;
  title: string;
  summary: string;
  demo: boolean;
}

export interface PhoneRecord {
  schema?: number;
  id: string;
  kind: RecordKind;
  carId: string;
  createdAt: number;
  title: string;
  summary: string;
  app?: { version?: string; demo?: boolean; car?: { chassis?: string; model?: string; year?: number } };
  note?: string;
  data?: unknown;
}

export const hashToken = (token: string) => createHash('sha256').update(token, 'utf8').digest('hex');

export interface CarDevice {
  id: number;
  name: string;
  createdBy: string;
  createdAt: string;
  lastSeenAt: string | null;
}

export function createDevice(db: DatabaseSync, name: string, createdBy: string, now: Date): { device: CarDevice; token: string } {
  const token = `lc_${randomBytes(24).toString('base64url')}`;
  const r = db
    .prepare('INSERT INTO car_devices (name, token_hash, created_by, created_at) VALUES (?, ?, ?, ?)')
    .run(name, hashToken(token), createdBy, now.toISOString());
  return { device: { id: Number(r.lastInsertRowid), name, createdBy, createdAt: now.toISOString(), lastSeenAt: null }, token };
}

export function listDevices(db: DatabaseSync): CarDevice[] {
  const rows = db
    .prepare('SELECT id, name, created_by, created_at, last_seen_at FROM car_devices WHERE revoked_at IS NULL ORDER BY id')
    .all() as { id: number; name: string; created_by: string; created_at: string; last_seen_at: string | null }[];
  return rows.map((r) => ({ id: r.id, name: r.name, createdBy: r.created_by, createdAt: r.created_at, lastSeenAt: r.last_seen_at }));
}

export function revokeDevice(db: DatabaseSync, id: number, now: Date): boolean {
  return db.prepare('UPDATE car_devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(now.toISOString(), id).changes > 0;
}

export function deviceForToken(db: DatabaseSync, token: string | undefined, now: Date): number | null {
  if (!token || token.length < 20 || token.length > 200) return null;
  const row = db.prepare('SELECT id FROM car_devices WHERE token_hash = ? AND revoked_at IS NULL').get(hashToken(token)) as { id: number } | undefined;
  if (!row) return null;
  db.prepare('UPDATE car_devices SET last_seen_at = ? WHERE id = ?').run(now.toISOString(), row.id);
  return row.id;
}

const ID_RE = /^[A-Za-z0-9_.:-]{1,100}$/;
const CAR_RE = /^[a-z0-9_-]{1,32}$/;

export function recordProblem(r: unknown): string | null {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return 'not_object';
  const x = r as Record<string, unknown>;
  if (typeof x['id'] !== 'string' || !ID_RE.test(x['id'])) return 'bad_id';
  if (typeof x['carId'] !== 'string' || !CAR_RE.test(x['carId'])) return 'bad_car';
  if (typeof x['kind'] !== 'string' || !(RECORD_KINDS as readonly string[]).includes(x['kind'])) return 'bad_kind';
  if (typeof x['createdAt'] !== 'number' || !Number.isFinite(x['createdAt']) || x['createdAt'] <= 0) return 'bad_time';
  if (typeof x['title'] !== 'string' || x['title'].length > 300) return 'bad_title';
  if (typeof x['summary'] !== 'string' || x['summary'].length > 2000) return 'bad_summary';
  if (Buffer.byteLength(JSON.stringify(r), 'utf8') > MAX_RECORD_BYTES) return 'too_large';
  return null;
}

export function saveRecord(db: DatabaseSync, r: PhoneRecord, deviceId: number | null, now: Date): void {
  db.prepare(
    `INSERT INTO car_records (id, car_id, kind, created_at, title, summary, demo, body, device_id, received_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET car_id = excluded.car_id, kind = excluded.kind, created_at = excluded.created_at,
       title = excluded.title, summary = excluded.summary, demo = excluded.demo, body = excluded.body,
       device_id = excluded.device_id, received_at = excluded.received_at`,
  ).run(r.id, r.carId, r.kind, Math.round(r.createdAt), r.title, r.summary, r.app?.demo ? 1 : 0, JSON.stringify(r), deviceId, now.toISOString());
}

interface RowDb {
  id: string;
  car_id: string;
  kind: RecordKind;
  created_at: number;
  title: string;
  summary: string;
  demo: number;
}
const toRow = (r: RowDb): CarRecordRow => ({
  id: r.id,
  carId: r.car_id,
  kind: r.kind,
  createdAt: r.created_at,
  title: r.title,
  summary: r.summary,
  demo: r.demo === 1,
});

export interface ListQuery {
  carId?: string;
  kind?: RecordKind;
  limit?: number;
  demo?: boolean;
}

export function listRecords(db: DatabaseSync, q: ListQuery = {}): CarRecordRow[] {
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (q.carId) (where.push('car_id = ?'), args.push(q.carId));
  if (q.kind) (where.push('kind = ?'), args.push(q.kind));
  else where.push(NOT_HISTORY);
  if (!q.demo) where.push('demo = 0');
  const limit = Math.min(Math.max(1, Math.floor(q.limit ?? 50)), 500);
  const sql = `SELECT id, car_id, kind, created_at, title, summary, demo FROM car_records ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC LIMIT ${limit}`;
  return (db.prepare(sql).all(...args) as unknown as RowDb[]).map(toRow);
}

export function getRecord(db: DatabaseSync, id: string): PhoneRecord | null {
  const row = db.prepare('SELECT body FROM car_records WHERE id = ?').get(id) as { body: string } | undefined;
  return row ? (JSON.parse(row.body) as PhoneRecord) : null;
}

export function recordsOf(db: DatabaseSync, carId: string, kind: RecordKind, limit = 50): PhoneRecord[] {
  const rows = db
    .prepare('SELECT body FROM car_records WHERE car_id = ? AND kind = ? AND demo = 0 ORDER BY created_at DESC LIMIT ?')
    .all(carId, kind, limit) as { body: string }[];
  return rows.map((r) => JSON.parse(r.body) as PhoneRecord);
}
