import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { House, Override, Variant } from './types.js';

/**
 * Plāns storage in portal.db: the merged house from the private repo (one row), the drawing list (images are
 * cached on disk, see sync.ts) and design variants. Variants are the users' own data and live only here —
 * the as-built house is never changed by a variant; a variant is a list of overrides on top of it.
 */

export const DRAWING_ID = /^[a-z0-9][a-z0-9-]{0,60}$/;
export const DRAWING_KINDS = ['plan', 'section', 'facade', 'site', 'schedule', 'buildup'] as const;

export interface Drawing {
  id: string;
  title: string;
  sheet: string;
  /** path in the repo */
  file: string;
  kind: (typeof DRAWING_KINDS)[number];
  rotate: 0 | 90 | 180 | 270;
  sha: string;
  size: number;
  mime: string;
}

export function saveHouse(db: DatabaseSync, house: House, filesKey: string, at: string): void {
  db.prepare(
    `INSERT INTO plans_house (id, json, files_key, updated_at) VALUES (1, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET json = excluded.json, files_key = excluded.files_key, updated_at = excluded.updated_at`,
  ).run(JSON.stringify(house), filesKey, at);
}

/** The as-built house from the repo, or null before the first sync. */
export function loadHouse(db: DatabaseSync): { house: House; updatedAt: string } | null {
  const row = db.prepare('SELECT json, updated_at FROM plans_house WHERE id = 1').get() as { json: string; updated_at: string } | undefined;
  return row ? { house: JSON.parse(row.json) as House, updatedAt: row.updated_at } : null;
}

export function saveDrawings(db: DatabaseSync, drawings: Drawing[]): void {
  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM plans_drawings');
    const ins = db.prepare('INSERT INTO plans_drawings (id, ord, title, sheet, file, kind, rotate, sha, size, mime) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    drawings.forEach((d, i) => ins.run(d.id, i, d.title, d.sheet, d.file, d.kind, d.rotate, d.sha, d.size, d.mime));
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function listDrawings(db: DatabaseSync): Drawing[] {
  return db.prepare('SELECT id, title, sheet, file, kind, rotate, sha, size, mime FROM plans_drawings ORDER BY ord').all() as unknown as Drawing[];
}

export function getDrawing(db: DatabaseSync, id: string): Drawing | undefined {
  if (!DRAWING_ID.test(id)) return undefined;
  return db.prepare('SELECT id, title, sheet, file, kind, rotate, sha, size, mime FROM plans_drawings WHERE id = ?').get(id) as unknown as Drawing | undefined;
}

// ---- variants ----

export const MAX_OVERRIDES = 200;
export const MAX_VARIANTS = 500;

export interface StoredVariant extends Variant {
  createdBy: string;
  decidedBy: string | null;
  decidedAt: string | null;
}

interface VariantRow {
  id: string;
  name: string;
  status: Variant['status'];
  author: Variant['author'];
  created: string;
  overrides: string;
  note: string | null;
  created_by: string;
  decided_by: string | null;
  decided_at: string | null;
}

const fromRow = (r: VariantRow): StoredVariant => ({
  id: r.id,
  name: r.name,
  status: r.status,
  author: r.author,
  created: r.created,
  overrides: JSON.parse(r.overrides) as Override[],
  ...(r.note ? { note: r.note } : {}),
  createdBy: r.created_by,
  decidedBy: r.decided_by,
  decidedAt: r.decided_at,
});

export function listVariants(db: DatabaseSync, status?: Variant['status']): StoredVariant[] {
  const rows = status
    ? db.prepare('SELECT * FROM plans_variants WHERE status = ? ORDER BY created DESC, rowid DESC').all(status)
    : db.prepare('SELECT * FROM plans_variants ORDER BY created DESC, rowid DESC').all();
  return (rows as unknown as VariantRow[]).map(fromRow);
}

export function getVariant(db: DatabaseSync, id: string): StoredVariant | undefined {
  const r = db.prepare('SELECT * FROM plans_variants WHERE id = ?').get(id) as unknown as VariantRow | undefined;
  return r ? fromRow(r) : undefined;
}

export interface VariantInput { name: string; overrides: Override[]; note?: string }

const text = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return s.length > 0 && s.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s) ? s : null;
};

/** Validates user / AI input; null = invalid. */
export function cleanVariantInput(body: unknown): VariantInput | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  const name = text(b['name'], 80);
  if (!name) return null;
  if (!Array.isArray(b['overrides']) || b['overrides'].length > MAX_OVERRIDES) return null;
  const overrides: Override[] = [];
  for (const o of b['overrides'] as unknown[]) {
    if (!o || typeof o !== 'object') return null;
    const r = o as Record<string, unknown>;
    const target = text(r['target'], 120);
    const field = text(r['field'], 80);
    const value = r['value'];
    const v = typeof value === 'number' ? (Number.isFinite(value) ? value : null) : text(value, 1000);
    if (!target || !field || v === null) return null;
    overrides.push({ target, field, value: v });
  }
  let note: string | undefined;
  if (b['note'] !== undefined && b['note'] !== '') {
    const n = text(b['note'], 2000);
    if (!n) return null;
    note = n;
  }
  return { name, overrides, ...(note ? { note } : {}) };
}

export function createVariant(db: DatabaseSync, input: VariantInput, author: Variant['author'], email: string, at: string): StoredVariant | 'too_many' {
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM plans_variants').get() as { n: number };
  if (n >= MAX_VARIANTS) return 'too_many';
  const id = `v-${randomUUID().slice(0, 8)}`;
  db.prepare(
    `INSERT INTO plans_variants (id, name, status, author, created, overrides, note, created_by) VALUES (?, ?, 'proposed', ?, ?, ?, ?, ?)`,
  ).run(id, input.name, author, at, JSON.stringify(input.overrides), input.note ?? null, email);
  return getVariant(db, id)!;
}

/**
 * Variants that come with the house repo (variants.json) and have not been decided here yet.
 * Deciding one copies it into the database under the same id; from then on the database row wins.
 */
export function repoVariants(db: DatabaseSync): Variant[] {
  const own = new Set(listVariants(db).map((v) => v.id));
  return (loadHouse(db)?.house.variants ?? []).filter((v) => !own.has(v.id));
}

/** proposed → accepted | rejected; anything else is refused ('not_found' | 'already_decided'). */
export function decideVariant(db: DatabaseSync, id: string, status: 'accepted' | 'rejected', email: string, at: string): StoredVariant | 'not_found' | 'already_decided' {
  if (!getVariant(db, id)) {
    const r = repoVariants(db).find((x) => x.id === id);
    const input = r && cleanVariantInput(r);
    if (!r || !input || r.status !== 'proposed') return r ? 'already_decided' : 'not_found';
    db.prepare(
      `INSERT INTO plans_variants (id, name, status, author, created, overrides, note, created_by) VALUES (?, ?, 'proposed', ?, ?, ?, ?, ?)`,
    ).run(id, input.name, r.author === 'user' ? 'user' : 'ai', r.created || at, JSON.stringify(input.overrides), input.note ?? null, 'repo');
  }
  const v = getVariant(db, id);
  if (!v) return 'not_found';
  if (v.status !== 'proposed') return 'already_decided';
  db.prepare('UPDATE plans_variants SET status = ?, decided_by = ?, decided_at = ? WHERE id = ?').run(status, email, at, id);
  return getVariant(db, id)!;
}

/** Variant as in the House schema (no emails). */
export const publicVariant = (v: StoredVariant): Variant => ({
  id: v.id,
  name: v.name,
  status: v.status,
  author: v.author,
  created: v.created,
  overrides: v.overrides,
  ...(v.note ? { note: v.note } : {}),
});
