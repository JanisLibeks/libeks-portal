import type { DatabaseSync } from 'node:sqlite';

/**
 * Skati (360° panoramas of the house) synced from the private repo, next to the house data:
 *   panoramas/data.json            the manifest written by the repo's render tool (views, links, surfaces, files)
 *   panoramas/views/<id>/…         beauty WebP + recolour passes (PNG) per view, evening set in views/<id>/evening/
 * Files are cached on disk by git blob SHA (`<cacheDir>/panoramas/<sha>.<ext>`) and served from
 * /api/plans/pano/<sha>.<ext>; the manifest is stored in portal.db with every file path replaced by that name.
 * Nothing of this is in the portal repo.
 */

export const PANO_DIR = 'panoramas';
export const PANO_MANIFEST = 'data.json';
export const MAX_PANO_VIEWS = 80;
export const MAX_PANO_FILES = 800;
export const MAX_PANO_FILE_BYTES = 30 * 1024 * 1024;
/** a file in the manifest: views/<id>/<name> or views/<id>/<variant>/<name> */
export const PANO_FILE = /^views\/[a-z0-9][a-z0-9-]{0,40}(\/[a-z]{1,20})?\/[a-z0-9][a-z0-9.-]{0,40}\.(webp|png|jpe?g)$/;
/** a cached file as served */
export const PANO_NAME = /^[0-9a-f]{40}\.(webp|png|jpe?g)$/;
export const VIEW_ID = /^[a-z0-9][a-z0-9-]{0,40}$/;
const FILE_KEYS = ['beauty', 'beauty8k', 'light', 'gloss', 'albedo', 'mask'] as const;
export const TIMES = ['day', 'evening'] as const;
export type TimeOfDay = (typeof TIMES)[number];

export interface PanoSurface {
  index: number;
  slot: string;
  surface: string;
  albedo: string;
  label: string;
}
export interface PanoSet {
  exposure: number;
  rgbmRange: number;
  width: number;
  /** key (beauty, light, …) → served name (<sha>.<ext>); in the repo manifest: a path under panoramas/ */
  files: Partial<Record<(typeof FILE_KEYS)[number], string>>;
  surfaces: PanoSurface[];
}
export interface PanoView extends PanoSet {
  id: string;
  name: string;
  short: string;
  room: string | null;
  at: [number, number];
  floor: number;
  eye: number;
  yaw: number;
  links: string[];
  exterior: boolean;
  variants: Partial<Record<Exclude<TimeOfDay, 'day'>, PanoSet>>;
}
export interface PanoManifest {
  start: string | null;
  /** hash of the render inputs (house + render settings); part of the render-queue cache key */
  renderVersion: string;
  views: PanoView[];
  swatches: { name: string; hex: string }[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length <= max ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const HEX = /^#[0-9a-fA-F]{6}$/;

function parseSet(o: Obj): PanoSet {
  const files: PanoSet['files'] = {};
  const f = isObj(o['files']) ? o['files'] : {};
  for (const k of FILE_KEYS) {
    const p = f[k];
    if (p === undefined) continue;
    if (typeof p !== 'string' || !PANO_FILE.test(p)) throw new Error('bad_panoramas');
    files[k] = p;
  }
  if (!files.beauty) throw new Error('bad_panoramas');
  const surfaces = Array.isArray(o['surfaces']) ? o['surfaces'] : [];
  if (surfaces.length > 255) throw new Error('bad_panoramas');
  return {
    exposure: num(o['exposure']) ?? 0,
    rgbmRange: num(o['rgbmRange']) ?? 16,
    width: num(o['width']) ?? 0,
    files,
    surfaces: surfaces.map((s: unknown) => {
      const x = isObj(s) ? s : {};
      const index = num(x['index']);
      if (index === null || index < 1 || index > 255) throw new Error('bad_panoramas');
      return {
        index,
        slot: str(x['slot'], 120) ?? '',
        surface: str(x['surface'], 30) ?? '',
        albedo: typeof x['albedo'] === 'string' && HEX.test(x['albedo']) ? x['albedo'] : '#e3e4df',
        label: str(x['label'], 80) ?? '',
      };
    }),
  };
}

/** Validates panoramas/data.json; throws `bad_panoramas` on a wrong shape (so nothing is replaced). */
export function parseManifest(v: unknown): PanoManifest {
  if (!isObj(v) || !Array.isArray(v['views']) || v['views'].length > MAX_PANO_VIEWS) throw new Error('bad_panoramas');
  const seen = new Set<string>();
  const views: PanoView[] = (v['views'] as unknown[]).map((raw) => {
    if (!isObj(raw)) throw new Error('bad_panoramas');
    const id = raw['id'];
    if (typeof id !== 'string' || !VIEW_ID.test(id) || seen.has(id)) throw new Error('bad_panoramas');
    seen.add(id);
    const at = raw['at'];
    if (!Array.isArray(at) || at.length !== 2 || num(at[0]) === null || num(at[1]) === null) throw new Error('bad_panoramas');
    const variants: PanoView['variants'] = {};
    if (isObj(raw['variants']) && isObj(raw['variants']['evening'])) variants.evening = parseSet(raw['variants']['evening']);
    return {
      id,
      name: str(raw['name'], 100) ?? id,
      short: str(raw['short'], 60) ?? str(raw['name'], 60) ?? id,
      room: str(raw['room'], 40),
      at: [at[0] as number, at[1] as number],
      floor: num(raw['floor']) ?? 0,
      eye: num(raw['eye']) ?? 1600,
      yaw: num(raw['yaw']) ?? 0,
      links: Array.isArray(raw['links']) ? (raw['links'] as unknown[]).filter((l): l is string => typeof l === 'string' && VIEW_ID.test(l)) : [],
      exterior: raw['exterior'] === true,
      ...parseSet(raw),
      variants,
    };
  });
  for (const view of views) view.links = view.links.filter((l) => seen.has(l) && l !== view.id);
  const swatches = Array.isArray(v['swatches'])
    ? (v['swatches'] as unknown[]).flatMap((s) => (isObj(s) && typeof s['hex'] === 'string' && HEX.test(s['hex']) ? [{ name: str(s['name'], 40) ?? s['hex'], hex: s['hex'] }] : [])).slice(0, 24)
    : [];
  const start = typeof v['start'] === 'string' && seen.has(v['start']) ? v['start'] : (views[0]?.id ?? null);
  return { start, renderVersion: str(v['renderVersion'], 64) ?? '', views, swatches };
}

/** Every file path the manifest refers to. */
export function manifestFiles(m: PanoManifest): string[] {
  const out = new Set<string>();
  for (const v of m.views) for (const s of [v, ...Object.values(v.variants)]) for (const p of Object.values(s.files)) out.add(p);
  return [...out];
}

/** Same manifest with every file path replaced via `map` (to the served <sha>.<ext> name). */
export function mapFiles(m: PanoManifest, map: (path: string) => string | undefined): PanoManifest {
  const set = <T extends PanoSet>(s: T): T => {
    const files: PanoSet['files'] = {};
    for (const [k, p] of Object.entries(s.files) as [keyof PanoSet['files'], string][]) {
      const n = map(p);
      if (n) files[k] = n;
    }
    return { ...s, files };
  };
  return {
    ...m,
    views: m.views
      .map((v) => {
        const variants: PanoView['variants'] = {};
        if (v.variants.evening) {
          const e = set(v.variants.evening);
          if (e.files.beauty) variants.evening = e;
        }
        return { ...set(v), variants };
      })
      .filter((v) => v.files.beauty),
  };
}

export function savePanoramas(db: DatabaseSync, m: PanoManifest | null, at: string): void {
  if (!m) {
    db.prepare('DELETE FROM plans_panoramas').run();
    return;
  }
  db.prepare(
    `INSERT INTO plans_panoramas (id, json, updated_at) VALUES (1, ?, ?)
     ON CONFLICT(id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at`,
  ).run(JSON.stringify(m), at);
}

export function loadPanoramas(db: DatabaseSync): { manifest: PanoManifest; updatedAt: string } | null {
  const row = db.prepare('SELECT json, updated_at FROM plans_panoramas WHERE id = 1').get() as { json: string; updated_at: string } | undefined;
  return row ? { manifest: JSON.parse(row.json) as PanoManifest, updatedAt: row.updated_at } : null;
}

/** Served names of every cached file the stored manifest uses. */
export function panoramaNames(db: DatabaseSync): Set<string> {
  const p = loadPanoramas(db);
  return new Set(p ? manifestFiles(p.manifest) : []);
}
