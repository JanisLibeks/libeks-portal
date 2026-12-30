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
  status: 'saved' | 'pending';
  addedBy?: 'claude';
  parts: number;
  photos: number;
}

type Entry = Record<string, unknown>;

export interface BookRow {
  rec: PhoneRecord;
  e: Entry;
  pending?: boolean;
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

const addedBy = (e: Entry) => (e['addedBy'] === 'claude' ? { addedBy: 'claude' as const } : {});

function entries(db: DatabaseSync, carId: string): BookRow[] {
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

function view({ rec, e, pending }: BookRow): BookEntryView {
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
    status: pending ? 'pending' : 'saved',
    ...addedBy(e),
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
  pending?: BookRow[];
}

/** Service book entries of a car, newest first. */
export function serviceHistory(db: DatabaseSync, carId: string, q: BookQuery = {}): BookEntryView[] {
  const words = (q.query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const limit = Math.min(Math.max(1, Math.floor(q.limit ?? 50)), 500);
  return [...(q.pending ?? []), ...entries(db, carId)]
    .filter(({ e }) => q.includeHidden || e['hidden'] !== true)
    .filter(({ e }) => q.automatic !== false || !e['auto'])
    .filter(({ e }) => !q.category || e['category'] === q.category)
    .filter(({ e }) => words.length === 0 || words.every((w) => text(e).includes(w)))
    .map(view)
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

// ---------------------------------------------------------------- the Auto page (web UI)

/** One book entry as the Auto page shows it: everything except the photo previews (served one by one). */
export interface BookEntryFull {
  id: string;
  date: number;
  km: number | null;
  category: string;
  title: string;
  notes?: string;
  /** 'self' | 'shop' as the phone stores it. */
  doneBy?: string;
  shop?: string;
  parts: BookPart[];
  labour?: number;
  partsCost: number;
  total: number;
  fixesFaults: { title: string; moduleId: string }[];
  auto: { kind: string; ok?: boolean; details: string[]; changes: { moduleId: string; keyword: string; from: string; to: string }[] } | null;
  attachments: { id: string; kind: 'photo' | 'receipt'; caption?: string; w?: number; h?: number; preview: boolean }[];
  appVersion?: string;
  addedBy?: 'claude';
}

const PREVIEW_RE = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/;
const r2 = (x: number) => Math.round(x * 100) / 100;

function partsOf(e: Entry): BookPart[] {
  return arr(e['parts'])
    .map(obj)
    .map((p) => ({
      name: str(p['name']) ?? '',
      ...(str(p['number']) ? { number: str(p['number']) } : {}),
      ...(str(p['brand']) ? { brand: str(p['brand']) } : {}),
      qty: num(p['qty']) ?? 1,
      ...(num(p['price']) != null ? { price: num(p['price']) } : {}),
      ...(str(p['shop']) ? { shop: str(p['shop']) } : {}),
    }))
    .filter((p) => p.name || p.number);
}

function fullView(rec: PhoneRecord, e: Entry): BookEntryFull {
  const parts = partsOf(e);
  const auto = obj(e['auto']);
  const kind = str(auto['kind']);
  return {
    id: rec.id,
    date: num(e['date']) ?? rec.createdAt,
    km: num(e['km']) ?? null,
    category: str(e['category']) ?? 'other',
    title: str(e['title']) || rec.title,
    ...(str(e['notes']) ? { notes: str(e['notes']) } : {}),
    ...(str(e['doneBy']) ? { doneBy: str(e['doneBy']) } : {}),
    ...(str(e['shop']) ? { shop: str(e['shop']) } : {}),
    parts,
    ...(num(e['labour']) != null ? { labour: num(e['labour']) } : {}),
    partsCost: r2(parts.reduce((s, p) => s + (p.price ?? 0) * p.qty, 0)),
    total: total(rec, e),
    fixesFaults: arr(e['fixesFaults'])
      .map(obj)
      .map((f) => ({ title: str(f['title']) ?? '', moduleId: str(f['moduleId']) ?? '' }))
      .filter((f) => f.title || f.moduleId),
    auto: kind
      ? {
          kind,
          ...(typeof auto['ok'] === 'boolean' ? { ok: auto['ok'] } : {}),
          details: arr(auto['details']).filter((d): d is string => typeof d === 'string'),
          changes: arr(auto['changes'])
            .map(obj)
            .map((c) => ({ moduleId: str(c['moduleId']) ?? '', keyword: str(c['keyword']) ?? '', from: str(c['from']) ?? '', to: str(c['to']) ?? '' })),
        }
      : null,
    attachments: arr(e['attachments'])
      .map(obj)
      .filter((a) => str(a['id']))
      .map((a) => ({
        id: str(a['id'])!,
        kind: a['kind'] === 'receipt' ? ('receipt' as const) : ('photo' as const),
        ...(str(a['caption']) ? { caption: str(a['caption']) } : {}),
        ...(num(a['w']) != null ? { w: num(a['w']) } : {}),
        ...(num(a['h']) != null ? { h: num(a['h']) } : {}),
        preview: PREVIEW_RE.test(str(a['preview']) ?? ''),
      })),
    ...(rec.app?.version ? { appVersion: rec.app.version } : {}),
    ...addedBy(e),
  };
}

export interface KmPoint {
  date: number;
  km: number;
  /** 'book' = a book entry's km, 'mileage' = a mileage check read from the car. */
  source: 'book' | 'mileage';
  title: string;
}

export interface BookPage {
  entries: BookEntryFull[];
  costs: CostsSummary & { parts: number; labour: number; other: number };
  /** km over time, oldest first (book entries + mileage checks). */
  km: KmPoint[];
}

export function kmPoints(db: DatabaseSync, carId: string): KmPoint[] {
  const kmBook: KmPoint[] = entries(db, carId)
    .filter(({ e }) => e['hidden'] !== true)
    .map(({ rec, e }) => fullView(rec, e))
    .filter((v) => v.km != null && v.km > 0 && v.auto?.kind !== 'mileage')
    .map((v) => ({ date: v.date, km: v.km!, source: 'book' as const, title: v.title }));
  const kmCar: KmPoint[] = (
    db.prepare(`SELECT created_at, json_extract(body, '$.data.analysis.clusterKm') AS km FROM car_records WHERE car_id = ? AND kind = 'mileage' AND demo = 0 ORDER BY created_at DESC LIMIT 500`).all(carId) as {
      created_at: number;
      km: unknown;
    }[]
  )
    .filter((r) => typeof r.km === 'number' && r.km > 0)
    .map((r) => ({ date: r.created_at, km: r.km as number, source: 'mileage' as const, title: 'Mileage check' }));
  return [...kmBook, ...kmCar].sort((a, b) => a.date - b.date || a.km - b.km);
}

/**
 * Everything the Auto page's "Servisa grāmata" shows for one car: the visible entries (newest first),
 * costs (incl. parts vs labour, split like the phone app does) and the km line.
 * Reminders and CBS data are not synced by the phone, so they are not here.
 */
export function bookPage(db: DatabaseSync, carId: string, now = new Date()): BookPage {
  const list = entries(db, carId)
    .filter(({ e }) => e['hidden'] !== true)
    .map(({ rec, e }) => fullView(rec, e))
    .sort((a, b) => b.date - a.date);
  let parts = 0;
  let labour = 0;
  let all = 0;
  for (const v of list) {
    if (v.total <= 0) continue;
    all += v.total;
    parts += Math.min(v.partsCost, v.total);
    labour += Math.min(v.labour ?? 0, Math.max(0, v.total - v.partsCost));
  }
  return {
    entries: list,
    costs: { ...costsSummary(db, carId, now), parts: r2(parts), labour: r2(labour), other: r2(all - parts - labour) },
    km: kmPoints(db, carId),
  };
}

/** One attachment's small preview as image bytes (null when there is none or it is not a plain image). */
export function bookPreview(db: DatabaseSync, carId: string, entryId: string, attachmentId: string): { mime: string; bytes: Buffer } | null {
  const row = db
    .prepare(`SELECT body FROM car_records WHERE id = ? AND car_id = ? AND kind = '${BOOK_ENTRY}' AND demo = 0`)
    .get(entryId.startsWith('book-') ? entryId : `book-${entryId}`, carId) as { body: string } | undefined;
  if (!row) return null;
  const rec = JSON.parse(row.body) as PhoneRecord;
  const att = arr(obj(obj(rec.data)['entry'])['attachments']).map(obj).find((a) => a['id'] === attachmentId);
  const m = PREVIEW_RE.exec(str(att?.['preview']) ?? '');
  return m ? { mime: m[1]!, bytes: Buffer.from(m[2]!, 'base64') } : null;
}

/** Book entries per car (for the car list). */
export function bookCounts(db: DatabaseSync): Map<string, { n: number; last: number | null }> {
  const rows = db
    .prepare(`SELECT car_id, COUNT(*) AS n, MAX(created_at) AS last FROM car_records WHERE kind = '${BOOK_ENTRY}' AND demo = 0 GROUP BY car_id`)
    .all() as { car_id: string; n: number; last: number | null }[];
  return new Map(rows.map((r) => [r.car_id, { n: r.n, last: r.last }]));
}
