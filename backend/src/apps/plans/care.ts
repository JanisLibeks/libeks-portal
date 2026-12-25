import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { loadHouse } from './store.js';
import type { Idea, MaintenanceTask, PainPoint } from './types.js';

/**
 * Plāns "care" data: suggestions (Ieteikumi), the owner's pain points (Problēmas) and maintenance (Apkope).
 * Repo ideas / maintenance tasks come from the synced house; everything the owner adds, every status change,
 * AI proposals and the "done" log live only in portal.db. AI (MCP) can only PROPOSE ideas and tasks — it never
 * edits pain points, never changes statuses and never marks anything done.
 */

export const MAX_ROWS = 1000;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const CTRL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/** trimmed non-empty string ≤ max, or null */
export function text(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return s.length > 0 && s.length <= max && !CTRL.test(s) ? s : null;
}
/** optional text: undefined when missing/empty, null when invalid */
function optText(v: unknown, max: number): string | undefined | null {
  if (v === undefined || v === null || v === '') return undefined;
  return text(v, max);
}
function textList(v: unknown, maxItems: number, maxLen: number): string[] | undefined | null {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.length > maxItems) return null;
  const out: string[] = [];
  for (const x of v) {
    const t = text(x, maxLen);
    if (!t) return null;
    out.push(t);
  }
  return out;
}
function range(v: unknown, max: number): [number, number] | null {
  if (!Array.isArray(v) || v.length !== 2) return null;
  const [a, b] = v;
  if (typeof a !== 'number' || typeof b !== 'number' || !Number.isFinite(a) || !Number.isFinite(b)) return null;
  if (a < 0 || b < a || b > max) return null;
  return [a, b];
}
const oneOf = <T extends string>(v: unknown, xs: readonly T[]): T | null => (typeof v === 'string' && (xs as readonly string[]).includes(v) ? (v as T) : null);
const count = (db: DatabaseSync, table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
const newId = (prefix: string) => `${prefix}-${randomUUID().slice(0, 8)}`;

export const IDEA_CATEGORIES = ['heat', 'design', 'comfort', 'maintenance'] as const;
export const IDEA_EFFORTS = ['easy', 'medium', 'big'] as const;
export const IDEA_STATUSES = ['idea', 'planned', 'done', 'rejected'] as const;
export const DIY_LEVELS = ['easy', 'handy', 'skilled', 'pro-only'] as const;
export const AREAS = ['heating', 'water', 'roof', 'facade', 'windows', 'garage', 'garden', 'safety', 'electric', 'interior'] as const;
export const SEASONS = ['spring', 'summer', 'autumn', 'winter'] as const;

// ---------------- pain points ----------------

export type PainInput = Omit<PainPoint, 'id' | 'created' | 'status'> & { status?: PainPoint['status'] };

export function cleanPainInput(body: unknown): PainInput | null {
  if (!isObj(body)) return null;
  const title = text(body['title'], 120);
  const detail = optText(body['detail'], 2000);
  const where = textList(body['where'], 30, 120);
  const season = body['season'] === undefined ? undefined : oneOf(body['season'], ['winter', 'summer', 'all'] as const);
  const priority = body['priority'] === undefined ? 2 : body['priority'];
  const status = body['status'] === undefined ? undefined : oneOf(body['status'], ['open', 'solved'] as const);
  if (!title || detail === null || where === null || season === null || status === null) return null;
  if (priority !== 1 && priority !== 2 && priority !== 3) return null;
  return {
    title,
    priority,
    ...(detail ? { detail } : {}),
    ...(where ? { where } : {}),
    ...(season ? { season } : {}),
    ...(status ? { status } : {}),
  };
}

interface JsonRow { id: string; json: string; created: string }

export function listPainPoints(db: DatabaseSync): PainPoint[] {
  const rows = db.prepare('SELECT id, json, created FROM plans_pain_points').all() as unknown as JsonRow[];
  return rows
    .map((r) => ({ ...(JSON.parse(r.json) as Omit<PainPoint, 'id' | 'created'>), id: r.id, created: r.created }))
    .sort((a, b) => Number(a.status === 'solved') - Number(b.status === 'solved') || a.priority - b.priority || b.created.localeCompare(a.created));
}

export function createPainPoint(db: DatabaseSync, input: PainInput, email: string, at: string): PainPoint | 'too_many' {
  if (count(db, 'plans_pain_points') >= MAX_ROWS) return 'too_many';
  const id = newId('p');
  const { status, ...rest } = input;
  db.prepare('INSERT INTO plans_pain_points (id, json, created_by, created, updated) VALUES (?, ?, ?, ?, ?)').run(
    id, JSON.stringify({ ...rest, status: status ?? 'open' }), email, at, at,
  );
  return listPainPoints(db).find((p) => p.id === id)!;
}

export function updatePainPoint(db: DatabaseSync, id: string, input: PainInput, at: string): PainPoint | 'not_found' {
  const cur = listPainPoints(db).find((p) => p.id === id);
  if (!cur) return 'not_found';
  const { status, ...rest } = input;
  db.prepare('UPDATE plans_pain_points SET json = ?, updated = ? WHERE id = ?').run(JSON.stringify({ ...rest, status: status ?? cur.status }), at, id);
  return listPainPoints(db).find((p) => p.id === id)!;
}

export function deletePainPoint(db: DatabaseSync, id: string): boolean {
  return Number(db.prepare('DELETE FROM plans_pain_points WHERE id = ?').run(id).changes) > 0;
}

// ---------------- ideas ----------------

export type IdeaInput = Omit<Idea, 'id' | 'status' | 'source'>;

export function cleanIdeaInput(body: unknown): IdeaInput | null {
  if (!isObj(body)) return null;
  const title = text(body['title'], 120);
  const category = oneOf(body['category'], IDEA_CATEGORIES);
  const effort = oneOf(body['effort'], IDEA_EFFORTS);
  const costPro = range(body['costPro'], 1_000_000);
  const saving = optText(body['saving'], 300);
  const why = text(body['why'], 3000);
  const how = textList(body['how'] ?? [], 30, 500);
  const painPoints = textList(body['painPoints'], 30, 60);
  const targets = textList(body['targets'], 50, 120);
  if (!title || !category || !effort || !costPro || saving === null || !why || !how || painPoints === null || targets === null) return null;
  let diy: Idea['diy'];
  if (body['diy'] !== undefined) {
    const d = body['diy'];
    if (!isObj(d)) return null;
    const level = oneOf(d['level'], DIY_LEVELS);
    const cost = range(d['cost'], 1_000_000);
    const hours = range(d['hours'], 10_000);
    const tools = textList(d['tools'] ?? [], 30, 200);
    const steps = textList(d['steps'] ?? [], 40, 500);
    const safety = textList(d['safety'], 20, 500);
    if (!level || !cost || !hours || !tools || !steps || safety === null) return null;
    diy = { level, cost, hours, tools, steps, ...(safety ? { safety } : {}) };
  }
  return {
    title, category, effort, costPro, why, how,
    ...(saving ? { saving } : {}),
    ...(diy ? { diy } : {}),
    ...(painPoints ? { painPoints } : {}),
    ...(targets ? { targets } : {}),
  };
}

interface IdeaRow { id: string; source: 'repo' | 'user' | 'ai'; json: string | null; status: Idea['status']; created: string }

/** Repo ideas (with the owner's status), then own ideas and AI proposals (newest first). */
export function listIdeas(db: DatabaseSync): Idea[] {
  const rows = db.prepare('SELECT id, source, json, status, created FROM plans_ideas_user ORDER BY created DESC, rowid DESC').all() as unknown as IdeaRow[];
  const repoStatus = new Map(rows.filter((r) => r.source === 'repo').map((r) => [r.id, r.status]));
  const repo = (loadHouse(db)?.house.ideas ?? []).map((i): Idea => ({ ...i, status: repoStatus.get(i.id) ?? i.status ?? 'idea', source: 'repo' }));
  const own = rows
    .filter((r) => r.source !== 'repo' && r.json)
    .map((r): Idea => ({ ...(JSON.parse(r.json!) as IdeaInput), id: r.id, status: r.status, source: r.source }));
  return [...repo, ...own];
}

export function createIdea(db: DatabaseSync, input: IdeaInput, source: 'user' | 'ai', email: string, at: string): Idea | 'too_many' {
  if (count(db, 'plans_ideas_user') >= MAX_ROWS) return 'too_many';
  const id = newId(source === 'ai' ? 'ai' : 'i');
  db.prepare('INSERT INTO plans_ideas_user (id, source, json, status, created_by, created) VALUES (?, ?, ?, ?, ?, ?)').run(
    id, source, JSON.stringify(input), source === 'ai' ? 'proposed' : 'idea', email, at,
  );
  return listIdeas(db).find((i) => i.id === id)!;
}

/** Owner sets a status (also accepts an AI proposal with 'idea'/'planned' or rejects it with 'rejected'). */
export function setIdeaStatus(db: DatabaseSync, id: string, status: (typeof IDEA_STATUSES)[number], email: string, at: string): Idea | 'not_found' {
  const idea = listIdeas(db).find((i) => i.id === id);
  if (!idea) return 'not_found';
  if (idea.source === 'repo') {
    db.prepare(
      `INSERT INTO plans_ideas_user (id, source, json, status, created_by, created, decided_by, decided_at) VALUES (?, 'repo', NULL, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET status = excluded.status, decided_by = excluded.decided_by, decided_at = excluded.decided_at`,
    ).run(id, status, email, at, email, at);
  } else {
    db.prepare('UPDATE plans_ideas_user SET status = ?, decided_by = ?, decided_at = ? WHERE id = ?').run(status, email, at, id);
  }
  return listIdeas(db).find((i) => i.id === id)!;
}

// ---------------- maintenance ----------------

export type TaskInput = Omit<MaintenanceTask, 'id' | 'source' | 'lastDone'>;

export function cleanTaskInput(body: unknown): TaskInput | null {
  if (!isObj(body)) return null;
  const title = text(body['title'], 120);
  const area = oneOf(body['area'], AREAS);
  const every = body['every'];
  const season = body['season'] === undefined ? undefined : oneOf(body['season'], SEASONS);
  const who = oneOf(body['who'] ?? 'diy', ['diy', 'pro'] as const);
  const minutes = body['minutes'];
  const costPro = body['costPro'] === undefined ? undefined : range(body['costPro'], 1_000_000);
  const steps = textList(body['steps'] ?? [], 30, 500);
  const targets = textList(body['targets'], 50, 120);
  if (!title || !area || season === null || !who || costPro === null || !steps || targets === null) return null;
  if (typeof every !== 'number' || !Number.isInteger(every) || every < 1 || every > 240) return null;
  if (minutes !== undefined && (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 0 || minutes > 100_000)) return null;
  return {
    title, area, every, who, steps,
    ...(season ? { season } : {}),
    ...(minutes !== undefined ? { minutes } : {}),
    ...(costPro ? { costPro } : {}),
    ...(targets ? { targets } : {}),
  };
}

export interface DoneEntry { date: string; note?: string; by: string }
export interface TaskView extends MaintenanceTask {
  /** 'repo' = suggested in the house data (cannot be deleted); 'own' = stored in portal.db */
  origin: 'repo' | 'own';
  status: 'active' | 'proposed' | 'rejected';
  nextDue: string | null;
  /** due within 30 days, or never done */
  due: boolean;
  overdue: boolean;
  history: DoneEntry[];
}

const DAY = 86_400_000;
const isoDate = (d: Date) => d.toISOString().slice(0, 10);
export function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(d, last));
  return isoDate(t);
}

interface TaskRow { id: string; source: 'ai' | 'user'; json: string; status: TaskView['status'] }
interface LogRow { task_id: string; done_date: string; note: string | null; done_by: string }

/** Every task with its last done date, next due date and due/overdue flags (relative to `now`). */
export function listMaintenance(db: DatabaseSync, now: Date): TaskView[] {
  const logs = db.prepare('SELECT task_id, done_date, note, done_by FROM plans_maintenance_log ORDER BY done_date DESC, rowid DESC').all() as unknown as LogRow[];
  const byTask = new Map<string, DoneEntry[]>();
  for (const l of logs) {
    const list = byTask.get(l.task_id) ?? [];
    list.push({ date: l.done_date, by: l.done_by, ...(l.note ? { note: l.note } : {}) });
    byTask.set(l.task_id, list);
  }
  const today = isoDate(now);
  const soon = isoDate(new Date(now.getTime() + 30 * DAY));
  const view = (t: MaintenanceTask, origin: TaskView['origin'], status: TaskView['status']): TaskView => {
    const history = byTask.get(t.id) ?? [];
    const lastDone = history[0]?.date;
    const nextDue = lastDone ? addMonths(lastDone, t.every) : null;
    const active = status === 'active';
    return {
      ...t,
      ...(lastDone ? { lastDone } : {}),
      origin,
      status,
      nextDue,
      due: active && (nextDue === null || nextDue <= soon),
      overdue: active && nextDue !== null && nextDue < today,
      history,
    };
  };
  const repo = (loadHouse(db)?.house.maintenance ?? []).map((t) => view({ ...t, source: t.source ?? 'ai' }, 'repo', 'active'));
  const rows = db.prepare('SELECT id, source, json, status FROM plans_maintenance_user ORDER BY created DESC, rowid DESC').all() as unknown as TaskRow[];
  const own = rows.map((r) => view({ ...(JSON.parse(r.json) as TaskInput), id: r.id, source: r.source }, 'own', r.status));
  return [...repo, ...own];
}

export function createTask(db: DatabaseSync, input: TaskInput, source: 'user' | 'ai', email: string, now: Date): TaskView | 'too_many' {
  if (count(db, 'plans_maintenance_user') >= MAX_ROWS) return 'too_many';
  const id = newId(source === 'ai' ? 'ai' : 'm');
  db.prepare('INSERT INTO plans_maintenance_user (id, source, json, status, created_by, created) VALUES (?, ?, ?, ?, ?, ?)').run(
    id, source, JSON.stringify(input), source === 'ai' ? 'proposed' : 'active', email, now.toISOString(),
  );
  return listMaintenance(db, now).find((t) => t.id === id)!;
}

export function decideTask(db: DatabaseSync, id: string, status: 'active' | 'rejected', now: Date): TaskView | 'not_found' | 'already_decided' {
  const t = listMaintenance(db, now).find((x) => x.id === id);
  if (!t || t.origin !== 'own') return 'not_found';
  if (t.status !== 'proposed') return 'already_decided';
  db.prepare('UPDATE plans_maintenance_user SET status = ? WHERE id = ?').run(status, id);
  return listMaintenance(db, now).find((x) => x.id === id)!;
}

export function markDone(db: DatabaseSync, id: string, date: string, note: string | undefined, email: string, now: Date): TaskView | 'not_found' | 'not_active' {
  const t = listMaintenance(db, now).find((x) => x.id === id);
  if (!t) return 'not_found';
  if (t.status !== 'active') return 'not_active';
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM plans_maintenance_log WHERE task_id = ?').get(id) as { n: number };
  if (n >= 500) {
    db.prepare('DELETE FROM plans_maintenance_log WHERE rowid = (SELECT rowid FROM plans_maintenance_log WHERE task_id = ? ORDER BY done_date ASC, rowid ASC LIMIT 1)').run(id);
  }
  db.prepare('INSERT INTO plans_maintenance_log (task_id, done_date, note, done_by, at) VALUES (?, ?, ?, ?, ?)').run(id, date, note ?? null, email, now.toISOString());
  return listMaintenance(db, now).find((x) => x.id === id)!;
}

/** Only own tasks can be deleted (repo suggestions stay); their log goes with them. */
export function deleteTask(db: DatabaseSync, id: string): 'ok' | 'not_found' | 'repo_task' {
  if ((loadHouse(db)?.house.maintenance ?? []).some((t) => t.id === id)) return 'repo_task';
  if (Number(db.prepare('DELETE FROM plans_maintenance_user WHERE id = ?').run(id).changes) === 0) return 'not_found';
  db.prepare('DELETE FROM plans_maintenance_log WHERE task_id = ?').run(id);
  return 'ok';
}

/** "YYYY-MM-DD", a real date, not in the future */
export function cleanDoneDate(v: unknown, now: Date): string | null {
  if (v === undefined || v === null || v === '') return isoDate(now);
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(`${v}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || isoDate(d) !== v || v > isoDate(now) || v < '2000-01-01') return null;
  return v;
}
