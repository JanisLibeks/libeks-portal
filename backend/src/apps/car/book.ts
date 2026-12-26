import type { DatabaseSync } from 'node:sqlite';
import { BOOK_ENTRY, type PhoneRecord } from './store.js';

/**
 * The Libeks Car service book as the phone syncs it: one record per book entry (kind 'book-entry',
 * id "book-<entry id>"), `data.entry` = the entry (work, km, parts, costs, notes, attachments with small
 * previews; full-size photos stay on the phone), `data.total` = its cost in EUR. Read-only here.
 * The phone sends the newest version of an entry; an entry deleted on the phone stays here.
 */

export interface BookPart {
  name: string;
  number?: string;
  brand?: string;
  qty: number;
  price?: number;
  shop?: string;
}

export interface BookEntryView {
  id: string;
  date: number;
  km: number | null;
  category: string;
  title: string;
  doneBy?: string;
  shop?: string;
  total: number;
  automatic: string | null;
  hidden: boolean;
  parts: number;
  photos: number;
}

type Entry = Record<string, unknown>;

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

function entries(db: DatabaseSync, carId: string): { rec: PhoneRecord; e: Entry }[] {
  const rows = db
    .prepare(`SELECT body FROM car_records WHERE car_id = ? AND kind = '${BOOK_ENTRY}' AND demo = 0 ORDER BY created_at DESC LIMIT 2000`)
    .all(carId) as { body: string }[];
  return rows.map((r) => {
    const rec = JSON.parse(r.body) as PhoneRecord;
    return { rec, e: obj(obj(rec.data)['entry']) };
  });
}

function total(rec: PhoneRecord, e: Entry): number {
  const t = num(obj(rec.data)['total']);
  if (t != null) return t;
  const typed = num(e['total']);
  if (typed != null) return typed;
  const parts = arr(e['parts']).reduce<number>((s, p) => s + (num(obj(p)['price']) ?? 0) * (num(obj(p)['qty']) ?? 1), 0);
  return Math.round((parts + (num(e['labour']) ?? 0)) * 100) / 100;
}

function view(rec: PhoneRecord, e: Entry): BookEntryView {
  const atts = arr(e['attachments']);
  return {
    id: rec.id,
    date: num(e['date']) ?? rec.createdAt,
    km: num(e['km']) ?? null,
    category: str(e['category']) ?? 'other',
    title: str(e['title']) ?? rec.title,
    ...(str(e['doneBy']) ? { doneBy: str(e['doneBy']) } : {}),
    ...(str(e['shop']) ? { shop: str(e['shop']) } : {}),
    total: total(rec, e),
    automatic: str(obj(e['auto'])['kind']) ?? null,
    hidden: e['hidden'] === true,
    parts: arr(e['parts']).length,
    photos: atts.length,
  };
}

function text(e: Entry): string {
  const parts = arr(e['parts']).map(obj);
  return [
    str(e['title']),
    str(e['notes']),
    str(e['shop']),
    ...parts.flatMap((p) => [str(p['name']), str(p['number']), str(p['brand']), str(p['shop'])]),
    ...arr(obj(e['auto'])['details']).map(str),
    ...arr(e['fixesFaults']).map((f) => str(obj(f)['title'])),
  ]
    .filter(Boolean)
    .join('\n')
    .toLowerCase();
}

export interface BookQuery {
  category?: string;
  query?: string;
  /** Include the app's automatic entries (scans, cleared faults, coding…). Default true. */
  automatic?: boolean;
  includeHidden?: boolean;
  limit?: number;
}

/** Service book entries of a car, newest first. */
export function serviceHistory(db: DatabaseSync, carId: string, q: BookQuery = {}): BookEntryView[] {
  const words = (q.query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const limit = Math.min(Math.max(1, Math.floor(q.limit ?? 50)), 500);
  return entries(db, carId)
    .filter(({ e }) => q.includeHidden || e['hidden'] !== true)
    .filter(({ e }) => q.automatic !== false || !e['auto'])
    .filter(({ e }) => !q.category || e['category'] === q.category)
    .filter(({ e }) => words.length === 0 || words.every((w) => text(e).includes(w)))
    .map(({ rec, e }) => view(rec, e))
    .sort((a, b) => b.date - a.date)
    .slice(0, limit);
}

/** One entry in full (parts, notes, coding changes, attachment captions + previews). */
export function serviceEntry(db: DatabaseSync, carId: string, id: string): Record<string, unknown> | null {
  const key = id.startsWith('book-') ? id : `book-${id}`;
  const row = db.prepare(`SELECT body FROM car_records WHERE id = ? AND car_id = ? AND kind = '${BOOK_ENTRY}' AND demo = 0`).get(key, carId) as { body: string } | undefined;
  if (!row) return null;
  const rec = JSON.parse(row.body) as PhoneRecord;
  const e = obj(obj(rec.data)['entry']);
  return { ...e, id: rec.id, total: total(rec, e) };
}

export interface CostsSummary {
  currency: 'EUR';
  allTime: number;
  thisYear: number;
  perYear: { year: number; total: number }[];
  perCategory: { category: string; total: number }[];
  entriesWithCost: number;
  lastKm: number | null;
}

export function costsSummary(db: DatabaseSync, carId: string, now = new Date()): CostsSummary {
  const list = serviceHistory(db, carId, { limit: 500 });
  const year = now.getFullYear();
  const perYear = new Map<number, number>();
  const perCat = new Map<string, number>();
  let all = 0;
  let thisYear = 0;
  let withCost = 0;
  for (const v of list) {
    if (v.total <= 0) continue;
    withCost++;
    const y = new Date(v.date).getFullYear();
    all += v.total;
    if (y === year) thisYear += v.total;
    perYear.set(y, (perYear.get(y) ?? 0) + v.total);
    perCat.set(v.category, (perCat.get(v.category) ?? 0) + v.total);
  }
  const r2 = (x: number) => Math.round(x * 100) / 100;
  const kms = list.map((v) => v.km).filter((k): k is number => k != null);
  return {
    currency: 'EUR',
    allTime: r2(all),
    thisYear: r2(thisYear),
    perYear: [...perYear].map(([y, t]) => ({ year: y, total: r2(t) })).sort((a, b) => a.year - b.year),
    perCategory: [...perCat].map(([category, t]) => ({ category, total: r2(t) })).sort((a, b) => b.total - a.total),
    entriesWithCost: withCost,
    lastKm: kms.length ? Math.max(...kms) : null,
  };
}
