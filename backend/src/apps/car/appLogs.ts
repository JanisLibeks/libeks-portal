import { runInNewContext } from 'node:vm';
import type { DatabaseSync } from 'node:sqlite';
import { APP_LOG, type PhoneRecord } from './store.js';

export interface AppLogData {
  session: string;
  startedAt?: number;
  endedAt?: number;
  running?: boolean;
  appVersion?: string;
  carId?: string;
  protocol?: string;
  cable?: string;
  phone?: string;
  jobs?: { started?: number; ok?: number; failed?: number };
  errors?: { count: number; text: string }[];
  engineLog?: string;
  engineLogTruncated?: boolean;
  trace?: string;
  traceBytes?: number;
  traceBlocks?: number;
}

export interface AppSessionView {
  id: string;
  session: string;
  carId: string | null;
  startedAt: number;
  running: boolean;
  appVersion: string | null;
  protocol: string | null;
  cable: string | null;
  jobs: { started: number; ok: number; failed: number };
  errors: { count: number; text: string }[];
  traceBlocks: number;
}

const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const str = (v: unknown) => (typeof v === 'string' && v.length ? v : null);

function view(r: PhoneRecord): AppSessionView {
  const d = (r.data ?? {}) as AppLogData;
  return {
    id: r.id,
    session: d.session ?? r.id,
    carId: [d.carId, r.carId].map(str).find((c) => c && c !== 'app') ?? null,
    startedAt: num(d.startedAt, r.createdAt),
    running: d.running === true,
    appVersion: str(d.appVersion) ?? r.app?.version ?? null,
    protocol: str(d.protocol),
    cable: str(d.cable),
    jobs: { started: num(d.jobs?.started), ok: num(d.jobs?.ok), failed: num(d.jobs?.failed) },
    errors: Array.isArray(d.errors) ? d.errors.filter((e) => e && typeof e.text === 'string').slice(0, 30) : [],
    traceBlocks: num(d.traceBlocks),
  };
}

export function appSessions(db: DatabaseSync, q: { carId?: string; withErrors?: boolean; limit?: number } = {}): AppSessionView[] {
  const limit = Math.min(Math.max(1, Math.floor(q.limit ?? 10)), 50);
  const rows = db
    .prepare(`SELECT body FROM car_records WHERE kind = '${APP_LOG}' AND demo = 0 ORDER BY created_at DESC LIMIT 200`)
    .all() as { body: string }[];
  return rows
    .map((r) => view(JSON.parse(r.body) as PhoneRecord))
    .filter((s) => !q.carId || s.carId === q.carId)
    .filter((s) => !q.withErrors || s.jobs.failed > 0 || s.errors.length > 0)
    .slice(0, limit);
}

export type LogPart = 'engine' | 'trace';

const GREP_LIMIT_MS = 500;

function matchingLines(re: RegExp, lines: string[]): number[] {
  const found = runInNewContext('lines.flatMap((line, index) => (re.test(line) ? [index] : []))', { re, lines }, { timeout: GREP_LIMIT_MS }) as number[];
  return [...found];
}

export function appLog(
  db: DatabaseSync,
  id: string,
  q: { part?: LogPart; grep?: string; context?: number; offset?: number; limit?: number } = {},
): object | null {
  const row = db.prepare(`SELECT body FROM car_records WHERE id = ? AND kind = '${APP_LOG}' AND demo = 0`).get(id) as { body: string } | undefined;
  if (!row) return null;
  const r = JSON.parse(row.body) as PhoneRecord;
  const d = (r.data ?? {}) as AppLogData;
  const part: LogPart = q.part === 'trace' ? 'trace' : 'engine';
  const all = (part === 'trace' ? (d.trace ?? '') : (d.engineLog ?? '')).split(/\r?\n/);
  let picked: { n: number; line: string }[] = all.map((line, i) => ({ n: i + 1, line }));
  if (q.grep) {
    let re: RegExp;
    const m = /^\/(.+)\/([a-z]*)$/.exec(q.grep);
    try {
      re = m ? new RegExp(m[1]!, m[2]!.includes('i') ? 'i' : '') : new RegExp(q.grep.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    } catch {
      return { error: 'bad_grep', message: 'The grep pattern is not a valid regular expression.' };
    }
    let hits: number[];
    try {
      hits = matchingLines(re, all);
    } catch {
      return { error: 'slow_grep', message: 'The grep pattern takes too long. Use a simpler one or plain text.' };
    }
    const ctx = Math.min(Math.max(0, Math.floor(q.context ?? 0)), 50);
    const keep = new Set<number>();
    hits.forEach((i) => {
      for (let k = Math.max(0, i - ctx); k <= Math.min(all.length - 1, i + ctx); k++) keep.add(k);
    });
    picked = [...keep].sort((a, b) => a - b).map((i) => ({ n: i + 1, line: all[i]! }));
  }
  const offset = Math.max(0, Math.floor(q.offset ?? 0));
  const limit = Math.min(Math.max(1, Math.floor(q.limit ?? 300)), 2000);
  const page = picked.slice(offset, offset + limit);
  return {
    session: view(r),
    part,
    totalLines: all.length,
    matchedLines: picked.length,
    offset,
    nextOffset: offset + page.length < picked.length ? offset + page.length : null,
    ...(part === 'engine' && d.engineLogTruncated ? { note: 'engine.log was longer than the upload limit: its start and end are kept.' } : {}),
    ...(part === 'trace'
      ? { note: `Only the EdiabasLib trace blocks of jobs that failed are uploaded (${num(d.traceBlocks)} blocks; whole trace on the phone: ${num(d.traceBytes)} bytes).` }
      : {}),
    lines: page.map((p) => `${p.n}: ${p.line}`),
  };
}
