import type { House, Level } from './types.js';

/**
 * The private repo splits the house into several JSON files under `house/` (e.g. house.json with meta/grid/
 * buildups/specs, ground.json and upper.json with one level each, roofs.json, site.json, variants.json).
 * Each file is a partial House, a single Level (has `walls`), or an array of variants. They are merged in
 * FILE_ORDER, then the rest alphabetically:
 * - meta, grid.x, grid.y, buildups, specs: keys merged (later file wins)
 * - levels: by id — arrays (walls, openings, rooms, stairs, fixtures) appended, other fields replaced
 * - roofs, variants, ideas, maintenance: appended; site: arrays appended, other fields replaced
 */

export const FILE_ORDER = ['house.json', 'site.json', 'ground.json', 'upper.json', 'roofs.json', 'ideas.json', 'maintenance.json', 'variants.json'];

export function orderFiles(names: string[]): string[] {
  const rank = (n: string) => {
    const i = FILE_ORDER.indexOf(n);
    return i === -1 ? FILE_ORDER.length : i;
  };
  return [...names].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const LEVEL_ARRAYS = ['walls', 'openings', 'rooms', 'stairs', 'fixtures'] as const;

export function emptyHouse(): House {
  return { meta: { project: '', northDeg: 0 }, grid: { x: {}, y: {} }, buildups: {}, specs: {}, levels: [], roofs: [] };
}

function mergeLevel(levels: Level[], part: Obj, file: string): void {
  if (typeof part['id'] !== 'string') throw new Error(`bad_level:${file}`);
  const old = levels.find((l) => l.id === part['id']) as unknown as Obj | undefined;
  if (!old) {
    const fresh: Obj = { walls: [], openings: [], rooms: [], ...part };
    for (const k of LEVEL_ARRAYS) if (fresh[k] !== undefined && !Array.isArray(fresh[k])) throw new Error(`bad_level:${file}`);
    levels.push(fresh as unknown as Level);
    return;
  }
  for (const [k, v] of Object.entries(part)) {
    if ((LEVEL_ARRAYS as readonly string[]).includes(k)) {
      if (!Array.isArray(v)) throw new Error(`bad_level:${file}`);
      old[k] = [...((old[k] as unknown[]) ?? []), ...v];
    } else old[k] = v;
  }
}

/** Merges one parsed file into `acc` (mutates). Throws `bad_file:<name>` / `bad_level:<name>` on a wrong shape. */
export function mergePart(acc: House, part: unknown, file: string): void {
  if (Array.isArray(part)) {
    acc.variants = [...(acc.variants ?? []), ...(part as House['variants'] & unknown[])];
    return;
  }
  if (!isObj(part)) throw new Error(`bad_file:${file}`);
  if (Array.isArray(part['walls']) && !('levels' in part)) {
    mergeLevel(acc.levels, part, file);
    return;
  }
  const a = acc as unknown as Obj;
  for (const [k, v] of Object.entries(part)) {
    switch (k) {
      case 'meta':
      case 'buildups':
      case 'specs':
        if (!isObj(v)) throw new Error(`bad_file:${file}`);
        a[k] = { ...(a[k] as Obj), ...v };
        break;
      case 'grid':
        if (!isObj(v)) throw new Error(`bad_file:${file}`);
        acc.grid = {
          x: { ...acc.grid.x, ...(isObj(v['x']) ? (v['x'] as Record<string, number>) : {}) },
          y: { ...acc.grid.y, ...(isObj(v['y']) ? (v['y'] as Record<string, number>) : {}) },
        };
        break;
      case 'levels':
        if (!Array.isArray(v)) throw new Error(`bad_file:${file}`);
        for (const l of v) {
          if (!isObj(l)) throw new Error(`bad_level:${file}`);
          mergeLevel(acc.levels, l, file);
        }
        break;
      case 'roofs':
      case 'variants':
      case 'ideas':
      case 'maintenance':
        if (!Array.isArray(v)) throw new Error(`bad_file:${file}`);
        a[k] = [...((a[k] as unknown[]) ?? []), ...v];
        break;
      case 'site': {
        if (!isObj(v)) throw new Error(`bad_file:${file}`);
        const site = { ...((a['site'] as Obj) ?? {}) };
        for (const [sk, sv] of Object.entries(v)) {
          site[sk] = Array.isArray(sv) && Array.isArray(site[sk]) && sk !== 'boundary' ? [...(site[sk] as unknown[]), ...sv] : sv;
        }
        a['site'] = site;
        break;
      }
      default:
        a[k] = v;
    }
  }
}

export function mergeHouse(files: { name: string; json: unknown }[]): House {
  const acc = emptyHouse();
  for (const f of files) mergePart(acc, f.json, f.name);
  return acc;
}
