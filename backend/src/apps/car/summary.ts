import type { DatabaseSync } from 'node:sqlite';
import { APP_LOG, recordsOf, type PhoneRecord } from './store.js';

/**
 * Read-only views over synced Libeks Car records, shared by the Auto tile API and the MCP tools.
 * The phone's record shapes are read defensively (older app versions may lack fields).
 */

export interface FaultView {
  moduleId: string;
  code: string;
  title: string;
  original?: string;
  types?: string[];
  status: string;
  count: number;
  environment?: { label: string; value: string; unit?: string }[];
}

export interface ModuleView {
  moduleId: string;
  name: string;
  state: string;
  variant?: string;
  faultCount: number;
  note?: string;
}

export interface ScanView {
  recordId: string;
  carId: string;
  at: number;
  modulesAnswered: number;
  modulesTotal: number;
  faultCount: number;
  activeCount: number;
  modules: ModuleView[];
  faults: FaultView[];
}

export interface MileageView {
  recordId: string;
  at: number;
  verdict: string;
  clusterKm: number | null;
  highestKm: number | null;
  reasons: string[];
}

export interface CarView {
  carId: string;
  chassis?: string;
  model?: string;
  year?: number;
  records: number;
  lastSyncAt: number | null;
  lastScan: ScanView | null;
  mileage: MileageView | null;
  appVersion?: string;
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

export function faultView(f: unknown, fallbackModule = ''): FaultView {
  const x = obj(f);
  const env = arr(x['environment'])
    .map(obj)
    .map((e) => ({ label: str(e['label']) ?? '', value: str(e['value']) ?? '', ...(str(e['unit']) ? { unit: str(e['unit'])! } : {}) }))
    .filter((e) => e.label);
  return {
    moduleId: str(x['moduleId']) ?? fallbackModule,
    code: str(x['code']) ?? '',
    title: str(x['title']) ?? '',
    ...(str(x['original']) ? { original: str(x['original'])! } : {}),
    ...(Array.isArray(x['types']) ? { types: arr(x['types']).filter((t): t is string => typeof t === 'string') } : {}),
    status: str(x['status']) ?? 'stored',
    count: num(x['count']) ?? 1,
    ...(env.length ? { environment: env } : {}),
  };
}

export function scanView(rec: PhoneRecord): ScanView {
  const report = obj(obj(rec.data)['report']);
  const results = arr(report['results']).map(obj);
  const modules: ModuleView[] = results.map((r) => {
    const m = obj(r['module']);
    return {
      moduleId: str(m['id']) ?? '',
      name: str(m['name']) ?? str(m['id']) ?? '',
      state: str(r['state']) ?? 'unknown',
      ...(str(r['variant']) ? { variant: str(r['variant'])! } : {}),
      faultCount: num(r['faultCount']) ?? 0,
      ...(str(r['note']) ? { note: str(r['note'])! } : {}),
    };
  });
  const faults = results.flatMap((r) => arr(r['faults']).map((f) => faultView(f, str(obj(r['module'])['id']))));
  const answered = modules.filter((m) => m.state !== 'no-response' && m.state !== 'not-fitted' && m.state !== 'unknown').length;
  return {
    recordId: rec.id,
    carId: rec.carId,
    at: rec.createdAt,
    modulesAnswered: answered,
    modulesTotal: modules.length,
    faultCount: faults.length,
    activeCount: faults.filter((f) => f.status === 'active').length,
    modules,
    faults,
  };
}

export function mileageView(rec: PhoneRecord): MileageView {
  const a = obj(obj(rec.data)['analysis']);
  return {
    recordId: rec.id,
    at: rec.createdAt,
    verdict: str(a['verdict']) ?? 'unknown',
    clusterKm: num(a['clusterKm']) ?? null,
    highestKm: num(a['highestKm']) ?? null,
    reasons: arr(a['reasons']).filter((t): t is string => typeof t === 'string'),
  };
}

/** Every car that has synced (non-demo) records, with its last scan and mileage check. */
export function listCars(db: DatabaseSync): CarView[] {
  const rows = db
    .prepare(`SELECT car_id, COUNT(*) AS n, MAX(created_at) AS last FROM car_records WHERE demo = 0 AND kind != '${APP_LOG}' GROUP BY car_id ORDER BY car_id`)
    .all() as { car_id: string; n: number; last: number | null }[];
  return rows.map((r) => {
    const latest = db
      .prepare(`SELECT body FROM car_records WHERE car_id = ? AND demo = 0 AND kind != '${APP_LOG}' ORDER BY created_at DESC LIMIT 1`)
      .get(r.car_id) as { body: string } | undefined;
    const app = latest ? (JSON.parse(latest.body) as PhoneRecord).app : undefined;
    const scan = recordsOf(db, r.car_id, 'scan', 1)[0];
    const mileage = recordsOf(db, r.car_id, 'mileage', 1)[0];
    return {
      carId: r.car_id,
      ...(app?.car?.chassis ? { chassis: app.car.chassis } : {}),
      ...(app?.car?.model ? { model: app.car.model } : {}),
      ...(app?.car?.year ? { year: app.car.year } : {}),
      ...(app?.version ? { appVersion: app.version } : {}),
      records: r.n,
      lastSyncAt: r.last,
      lastScan: scan ? scanView(scan) : null,
      mileage: mileage ? mileageView(mileage) : null,
    };
  });
}

export interface FaultHistory extends FaultView {
  /** In how many of the compared scans it appeared. */
  seenInScans: number;
  scansCompared: number;
  firstSeen: number;
  lastSeen: number;
  inLastScan: boolean;
}

const faultKey = (f: Pick<FaultView, 'moduleId' | 'code' | 'title'>) => `${f.moduleId}|${f.code || f.title}`;

/** Faults across the last `scans` scans of a car; the newest scan's copy of each fault wins. */
export function faultHistory(db: DatabaseSync, carId: string, scans = 20): FaultHistory[] {
  const list = recordsOf(db, carId, 'scan', scans).map(scanView);
  const out = new Map<string, FaultHistory>();
  list.forEach((s, i) => {
    for (const f of s.faults) {
      const k = faultKey(f);
      const prev = out.get(k);
      if (prev) {
        prev.seenInScans++;
        prev.firstSeen = Math.min(prev.firstSeen, s.at);
      } else {
        out.set(k, { ...f, seenInScans: 1, scansCompared: list.length, firstSeen: s.at, lastSeen: s.at, inLastScan: i === 0 });
      }
    }
  });
  return [...out.values()].sort((a, b) => Number(b.inLastScan) - Number(a.inLastScan) || b.lastSeen - a.lastSeen);
}

/** Everything stored about one fault (English text from the phone's translation pack), without guessing. */
export function explainFault(db: DatabaseSync, carId: string, moduleId: string, code: string) {
  const all = faultHistory(db, carId, 50);
  const hit = all.find((f) => f.moduleId.toUpperCase() === moduleId.toUpperCase() && (f.code === code || f.code.replace(/^0x/i, '') === code.replace(/^0x/i, '')));
  if (!hit) return null;
  return {
    ...hit,
    note:
      'Text, types and freeze-frame values exactly as the phone app stored them (translated from the module where a translation was available). ' +
      'seenInScans/scansCompared show how persistent the fault is.',
  };
}

/** Live recordings: list, or one recording's samples (capped). */
export function liveRecordings(db: DatabaseSync, carId: string, opts: { id?: string; limit?: number; maxSamples?: number } = {}) {
  const recs = recordsOf(db, carId, 'live', opts.id ? 200 : Math.min(opts.limit ?? 20, 100));
  if (opts.id) {
    const r = recs.find((x) => x.id === opts.id);
    if (!r) return null;
    const d = obj(r.data);
    const samples = arr(d['samples']);
    const max = opts.maxSamples ?? 600;
    const step = Math.max(1, Math.ceil(samples.length / max));
    return {
      id: r.id,
      at: r.createdAt,
      group: str(d['groupLabel']) ?? str(d['groupId']) ?? '',
      moduleId: str(d['moduleId']) ?? '',
      values: arr(d['defs']).map(obj).map((v) => ({ id: str(v['id']) ?? '', label: str(v['label']) ?? '', unit: str(v['unit']) ?? '' })),
      sampleCount: samples.length,
      everyNth: step,
      samples: samples.filter((_, i) => i % step === 0),
    };
  }
  return recs.map((r) => {
    const d = obj(r.data);
    return { id: r.id, at: r.createdAt, title: r.title, summary: r.summary, group: str(d['groupLabel']) ?? '', samples: arr(d['samples']).length };
  });
}
