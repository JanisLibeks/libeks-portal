import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { audit } from '../../db.js';
import { kmPoints, type BookPart, type BookRow } from './book.js';
import { recordsOf, type RecordKind } from './store.js';
import { listCars } from './summary.js';

export const BOOK_CATEGORIES = ['repair', 'maintenance', 'part', 'inspection', 'tyres', 'coding', 'diagnostics', 'other'] as const;
export const LINKABLE_KINDS = ['scan', 'live'] as const satisfies readonly RecordKind[];
export const MAX_KM = 2_000_000;
export const MAX_PENDING = 50;
export const MAX_DECISIONS = 100;
export const LIMITS = { title: 200, notes: 4000, short: 120, parts: 30, faults: 30, records: 20, money: 1_000_000, quantity: 10_000 } as const;

const TIME_ZONE = 'Europe/Riga';
const REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const FAULT_READS = 50;

export type ProposalStatus = 'pending' | 'accepted' | 'rejected';

export interface FaultLink {
  key: string;
  moduleId: string;
  title: string;
}

export interface RecordLink {
  id: string;
  kind: (typeof LINKABLE_KINDS)[number];
  title: string;
}

export interface ProposedEntry {
  day: string;
  title: string;
  category: (typeof BOOK_CATEGORIES)[number];
  km?: number;
  notes?: string;
  doneBy?: 'self' | 'shop';
  shop?: string;
  labour?: number;
  parts: BookPart[];
  fixesFaults: FaultLink[];
  linkedRecords: RecordLink[];
  warnings: string[];
}

export interface Proposal extends ProposedEntry {
  id: string;
  carId: string;
  createdAt: number;
  status: ProposalStatus;
  entryId: string | null;
}

interface Row {
  id: string;
  car_id: string;
  status: ProposalStatus;
  body: string;
  created_at: number;
  entry_id: string | null;
}

export const today = (now: Date): string => new Intl.DateTimeFormat('sv-SE', { timeZone: TIME_ZONE }).format(now);

function realDay(value: unknown): value is string {
  const match = typeof value === 'string' ? DAY.exec(value) : null;
  if (!match) return false;
  const date = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value as string);
}

export function noonInRiga(day: string): number {
  const utcNoon = Date.parse(`${day}T12:00:00Z`);
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, hour: '2-digit', hourCycle: 'h23' }).format(utcNoon));
  return utcNoon - (hour - 12) * 3_600_000;
}

const toProposal = (row: Row): Proposal => ({
  ...(JSON.parse(row.body) as ProposedEntry),
  id: row.id,
  carId: row.car_id,
  createdAt: row.created_at,
  status: row.status,
  entryId: row.entry_id,
});

const COLUMNS = 'id, car_id, status, body, created_at, entry_id';

export function pendingProposals(db: DatabaseSync, carId?: string): Proposal[] {
  const rows = carId
    ? db.prepare(`SELECT ${COLUMNS} FROM car_entry_proposals WHERE status = 'pending' AND car_id = ? ORDER BY created_at DESC, id`).all(carId)
    : db.prepare(`SELECT ${COLUMNS} FROM car_entry_proposals WHERE status = 'pending' ORDER BY created_at DESC, id`).all();
  return (rows as unknown as Row[]).map(toProposal);
}

export function getProposal(db: DatabaseSync, carId: string, id: string): Proposal | null {
  const row = db.prepare(`SELECT ${COLUMNS} FROM car_entry_proposals WHERE id = ? AND car_id = ?`).get(id, carId) as unknown as Row | undefined;
  return row ? toProposal(row) : null;
}

export function pendingRows(db: DatabaseSync, carId: string): BookRow[] {
  return pendingProposals(db, carId).map((proposal) => ({
    pending: true,
    rec: { id: proposal.id, kind: 'book-entry', carId, createdAt: proposal.createdAt, title: proposal.title, summary: '' },
    e: { ...proposal, date: noonInRiga(proposal.day), addedBy: 'claude' },
  }));
}

class Reader {
  readonly problems: string[] = [];

  constructor(
    private readonly source: Record<string, unknown>,
    allowed: readonly string[],
    private readonly prefix = '',
  ) {
    for (const key of Object.keys(source)) if (!allowed.includes(key)) this.fail(key, 'is not a known field');
  }

  fail(key: string, why: string): void {
    this.problems.push(`${this.prefix}${key} ${why}`);
  }

  private given(key: string): boolean {
    return this.source[key] !== undefined && this.source[key] !== null;
  }

  text(key: string, max: number, required = false): string | undefined {
    const value = this.source[key];
    if (this.given(key) && typeof value !== 'string') this.fail(key, 'must be text');
    const text = typeof value === 'string' ? value.trim() : '';
    if (text.length > max) this.fail(key, `is longer than ${max} characters`);
    if (required && !text && (!this.given(key) || typeof value === 'string')) this.fail(key, 'is required');
    return text || undefined;
  }

  number(key: string, max: number, min = 0): number | undefined {
    if (!this.given(key)) return undefined;
    const value = this.source[key];
    if (typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max) return value;
    this.fail(key, `must be a number from ${min} to ${max}`);
    return undefined;
  }

  choice<T extends string>(key: string, options: readonly T[], required = false): T | undefined {
    if (!this.given(key) && !required) return undefined;
    const value = this.source[key];
    if ((options as readonly unknown[]).includes(value)) return value as T;
    this.fail(key, `must be one of: ${options.join(', ')}`);
    return undefined;
  }

  list(key: string, max: number): unknown[] {
    if (!this.given(key)) return [];
    const value = this.source[key];
    if (Array.isArray(value) && value.length <= max) return value;
    this.fail(key, `must be a list of at most ${max} items`);
    return [];
  }

  objects(key: string, max: number, fields: readonly string[], read: (item: Reader) => void): void {
    this.list(key, max).forEach((item, index) => {
      const name = `${key}[${index}]`;
      if (!item || typeof item !== 'object' || Array.isArray(item)) return this.fail(name, 'must be an object');
      const reader = new Reader(item as Record<string, unknown>, fields, `${name}.`);
      read(reader);
      this.problems.push(...reader.problems);
    });
  }
}

interface KnownFault {
  link: FaultLink;
  code: string;
}

function knownFaults(db: DatabaseSync, carId: string): KnownFault[] {
  const found: KnownFault[] = [];
  const add = (fault: Record<string, unknown>, moduleId: unknown) => {
    const module = String(fault['moduleId'] ?? moduleId ?? '');
    const code = String(fault['code'] ?? '');
    found.push({ code, link: { key: `${module}|${String(fault['id'] ?? code)}`, moduleId: module, title: String(fault['title'] ?? code) } });
  };
  for (const record of recordsOf(db, carId, 'scan', FAULT_READS)) {
    const report = (record.data as { report?: { results?: { module?: { id?: string }; faults?: Record<string, unknown>[] }[] } } | undefined)?.report;
    for (const result of report?.results ?? []) for (const fault of result.faults ?? []) add(fault, result.module?.id);
  }
  for (const record of recordsOf(db, carId, 'faults', FAULT_READS)) {
    const data = record.data as { faults?: Record<string, unknown>[]; moduleId?: string } | undefined;
    for (const fault of data?.faults ?? []) add(fault, data?.moduleId);
  }
  return found;
}

const plainCode = (code: string) => code.trim().toUpperCase().replace(/^0X/, '');

function linkFault(known: KnownFault[], module: string, code: string): { link: FaultLink; seen: boolean } {
  const hit = known.find((fault) => fault.link.moduleId.toUpperCase() === module.toUpperCase() && plainCode(fault.code) === plainCode(code));
  return hit ? { link: hit.link, seen: true } : { link: { key: `${module}|${code}`, moduleId: module, title: code }, seen: false };
}

function kmWarning(db: DatabaseSync, carId: string, day: string, km: number): string | null {
  const endOfDay = noonInRiga(day) + 12 * 3_600_000;
  const before = kmPoints(db, carId).filter((point) => point.date < endOfDay);
  if (before.length === 0) return null;
  const highest = before.reduce((a, b) => (b.km > a.km ? b : a));
  return km < highest.km ? `km ${km} is lower than the last known mileage for that date: ${highest.km} km on ${today(new Date(highest.date))}.` : null;
}

const FIELDS = [
  'request_id', 'car_id', 'date', 'title', 'category', 'km', 'notes', 'done_by', 'shop', 'labour_cost', 'parts', 'fixed_faults', 'linked_records',
] as const;

function readEntry(db: DatabaseSync, args: Record<string, unknown>, carId: string, now: Date): { entry: ProposedEntry; problems: string[] } {
  const input = new Reader(args, FIELDS);
  const warnings: string[] = [];

  const asked = args['date'] ?? today(now);
  const day = realDay(asked) ? asked : null;
  if (!day) input.fail('date', 'must be a real date, YYYY-MM-DD');
  else if (day > today(now)) input.fail('date', 'is in the future');

  const parts: BookPart[] = [];
  input.objects('parts', LIMITS.parts, ['name', 'part_number', 'brand', 'quantity', 'price'], (part) => {
    const name = part.text('name', LIMITS.short, true);
    const number = part.text('part_number', LIMITS.short);
    const brand = part.text('brand', LIMITS.short);
    const qty = part.number('quantity', LIMITS.quantity, 0.01) ?? 1;
    const price = part.number('price', LIMITS.money);
    parts.push({ name: name ?? '', ...(number ? { number } : {}), ...(brand ? { brand } : {}), qty, ...(price !== undefined ? { price } : {}) });
  });

  const fixesFaults: FaultLink[] = [];
  const known = args['fixed_faults'] ? knownFaults(db, carId) : [];
  input.objects('fixed_faults', LIMITS.faults, ['module', 'code'], (fault) => {
    const module = fault.text('module', LIMITS.short, true);
    const code = fault.text('code', LIMITS.short, true);
    if (!module || !code) return;
    const { link, seen } = linkFault(known, module, code);
    if (!seen) warnings.push(`Fault ${module} ${code} is not in the synced scans of this car.`);
    if (!fixesFaults.some((other) => other.key === link.key)) fixesFaults.push(link);
  });

  const linkedRecords: RecordLink[] = [];
  for (const id of new Set(input.list('linked_records', LIMITS.records))) {
    const row = db.prepare('SELECT id, kind, title FROM car_records WHERE id = ? AND car_id = ? AND demo = 0').get(String(id), carId) as unknown as RecordLink | undefined;
    if (row && (LINKABLE_KINDS as readonly string[]).includes(row.kind)) linkedRecords.push({ id: row.id, kind: row.kind, title: row.title });
    else input.fail('linked_records', `has no scan or live recording "${String(id).slice(0, 100)}" for this car`);
  }

  const title = input.text('title', LIMITS.title, true) ?? '';
  const category = input.choice('category', BOOK_CATEGORIES, true) ?? 'other';
  const rawKm = input.number('km', MAX_KM);
  const km = rawKm === undefined ? undefined : Math.round(rawKm);
  const notes = input.text('notes', LIMITS.notes);
  const shop = input.text('shop', LIMITS.short);
  const doneBy = input.choice('done_by', ['self', 'shop'] as const) ?? (shop ? 'shop' : undefined);
  if (shop && doneBy === 'self') input.fail('shop', 'cannot be combined with done_by "self"');
  const labour = input.number('labour_cost', LIMITS.money);

  if (day && km !== undefined) {
    const warning = kmWarning(db, carId, day, km);
    if (warning) warnings.push(warning);
  }
  return {
    problems: input.problems,
    entry: {
      day: day ?? '',
      title,
      category,
      ...(km !== undefined ? { km } : {}),
      ...(notes ? { notes } : {}),
      ...(doneBy ? { doneBy } : {}),
      ...(shop ? { shop } : {}),
      ...(labour !== undefined ? { labour } : {}),
      parts,
      fixesFaults,
      linkedRecords,
      warnings,
    },
  };
}

const NEXT_STEP: Record<ProposalStatus, string> = {
  pending: 'Pending: it is not in the service book until the owner accepts it in the Libeks Car app.',
  accepted: 'The owner accepted this entry.',
  rejected: 'The owner rejected this entry. Do not propose it again unless they ask.',
};

const answer = (proposal: Proposal, duplicate: boolean) => ({ proposal, duplicate, message: NEXT_STEP[proposal.status] });

export function proposeEntry(db: DatabaseSync, args: Record<string, unknown>, by: string, now: Date) {
  const requestId = args['request_id'];
  if (typeof requestId !== 'string' || !REQUEST_ID.test(requestId)) {
    return { error: 'invalid_request_id', message: 'request_id must be 8-64 letters, digits, "-" or "_". Use a new one per entry and the same one when retrying.' };
  }
  const carId = typeof args['car_id'] === 'string' ? args['car_id'] : '';
  const earlier = db.prepare(`SELECT ${COLUMNS} FROM car_entry_proposals WHERE request_id = ?`).get(requestId) as unknown as Row | undefined;
  if (earlier) {
    const proposal = toProposal(earlier);
    const same = proposal.carId === carId && proposal.title === String(args['title'] ?? '').trim();
    return same ? answer(proposal, true) : { error: 'request_id_reused', message: 'This request_id already belongs to another entry. Use a new one.' };
  }
  const cars = listCars(db).map((car) => car.carId);
  if (!cars.includes(carId)) return { error: 'unknown_car', message: `Unknown car id. Known cars: ${cars.join(', ') || 'none'}.` };

  const { entry, problems } = readEntry(db, args, carId, now);
  if (problems.length > 0) return { error: 'invalid_entry', message: 'Nothing was created.', problems };

  const waiting = pendingProposals(db);
  if (waiting.length >= MAX_PENDING) return { error: 'too_many_pending', message: `${MAX_PENDING} entries already wait for the owner.` };
  if (waiting.some((other) => other.carId === carId && other.day === entry.day && other.title.toLowerCase() === entry.title.toLowerCase())) {
    entry.warnings.push('An entry with the same date and title is already pending.');
  }

  const id = `prop-${randomBytes(9).toString('base64url')}`;
  db.prepare('INSERT INTO car_entry_proposals (id, request_id, car_id, status, body, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    id,
    requestId,
    carId,
    'pending',
    JSON.stringify(entry),
    by,
    now.getTime(),
  );
  audit(db, { email: by, app: 'car', action: 'propose_service_entry', target: `${carId}/${id}`, result: 'pending' });
  return answer(getProposal(db, carId, id)!, false);
}

export function applyDecisions(db: DatabaseSync, input: unknown, deviceId: number, now: Date): string[] {
  const done: string[] = [];
  for (const item of Array.isArray(input) ? input.slice(0, MAX_DECISIONS) : []) {
    const { id, status, entryId } = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    if (typeof id !== 'string' || (status !== 'accepted' && status !== 'rejected')) continue;
    const from = status === 'accepted' ? "('pending', 'rejected')" : "('pending')";
    const changed = db
      .prepare(`UPDATE car_entry_proposals SET status = ?, entry_id = ?, decided_at = ?, device_id = ? WHERE id = ? AND status IN ${from}`)
      .run(status, status === 'accepted' && typeof entryId === 'string' ? entryId.slice(0, 100) : null, now.getTime(), deviceId, id).changes;
    if (changed) audit(db, { email: `car-device:${deviceId}`, app: 'car', action: 'decide_service_entry', target: id, result: status });
    done.push(id);
  }
  return done;
}
