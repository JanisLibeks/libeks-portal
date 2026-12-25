import { centroid } from './geometry';
import type { Fixture, House, Pt, Variant } from './schema';

/**
 * Design variants: a list of overrides on top of the as-built house. The as-built data is never changed;
 * applyVariant returns a new house.
 *
 * Targets:
 *   "<kind>:<id>"  kind = room | wall | opening | fixture | stair | roof | level   (searched on every level)
 *   "spec:<id>"    an opening spec (window/door type)
 *   "buildup:<id>"
 *   "style"        house-wide look: facade, roof, trim (window frames), plinth colours
 *   "meta" | "site"
 * Field: a dotted path inside that object, e.g. "color", "finishes.floor", "covering".
 *
 * Furniture (target "fixture:<id>"), applied in order:
 *   place   "x,y" or "x,y,turn"  move the piece's centre to x,y (mm); turn = degrees counter-clockwise
 *   size    "w,d" or "w,d,h"      new width × depth (× height) in mm, same centre and direction
 *   remove  any value             take the piece out
 * New piece (target "level:<id>"):
 *   addFixture  JSON {"id","kind","name","x","y","w","d","h"?,"turn"?,"z"?,"color"?,"category"?,"link"?}
 */
export function applyVariant(house: House, variant: Pick<Variant, 'overrides'> | null | undefined): House {
  if (!variant || variant.overrides.length === 0) return house;
  const h = structuredClone(house) as House;
  for (const o of variant.overrides) {
    if (o.target.startsWith('fixture:') && (o.field === 'place' || o.field === 'size' || o.field === 'remove')) {
      fixtureOp(h, o.target.slice(8), o.field, String(o.value));
      continue;
    }
    if (o.target.startsWith('level:') && o.field === 'addFixture') {
      addFixture(h, o.target.slice(6), String(o.value));
      continue;
    }
    const target = findTarget(h, o.target);
    if (target) setPath(target, o.field, o.value);
  }
  return h;
}

const nums = (s: string) => s.split(',').map((x) => Number(x.trim()));

/** Turn a polygon by deg (counter-clockwise) around c, then move c to `to`. */
export function placePolygon(poly: Pt[], c: Pt, to: Pt, deg: number): Pt[] {
  const a = (deg * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  return poly.map(([x, y]) => {
    const dx = x - c[0];
    const dy = y - c[1];
    return [Math.round(to[0] + dx * cos - dy * sin), Math.round(to[1] + dx * sin + dy * cos)] as Pt;
  });
}

/** A w × d rectangle centred at c, its width along direction deg (0 = plan +x). */
export function rectAt(c: Pt, w: number, d: number, deg = 0): Pt[] {
  return placePolygon([[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]], [0, 0], c, deg);
}

/** Direction of a polygon's first edge in degrees (the "width" direction of a rectangle). */
export function polygonTurn(poly: Pt[]): number {
  const [a, b] = poly;
  if (!a || !b) return 0;
  return (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
}

function findFixture(h: House, id: string): { list: Fixture[]; i: number } | null {
  for (const l of h.levels) {
    const i = (l.fixtures ?? []).findIndex((f) => f.id === id);
    if (i >= 0) return { list: l.fixtures!, i };
  }
  return null;
}

function fixtureOp(h: House, id: string, op: 'place' | 'size' | 'remove', value: string) {
  const hit = findFixture(h, id);
  if (!hit) return;
  const f = hit.list[hit.i]!;
  if (op === 'remove') {
    hit.list.splice(hit.i, 1);
    return;
  }
  const v = nums(value);
  if (v.length < 2 || v.some((n) => !Number.isFinite(n))) return;
  const c = centroid(f.polygon);
  if (op === 'place') {
    f.polygon = placePolygon(f.polygon, c, [v[0]!, v[1]!], v[2] ?? 0);
  } else {
    if (v[0]! <= 0 || v[1]! <= 0) return;
    f.polygon = rectAt(c, v[0]!, v[1]!, polygonTurn(f.polygon));
    if (v[2] !== undefined && v[2] > 0) f.height = v[2];
  }
}

function addFixture(h: House, levelId: string, json: string) {
  const l = h.levels.find((x) => x.id === levelId);
  if (!l) return;
  let v: Record<string, unknown>;
  try {
    v = JSON.parse(json) as Record<string, unknown>;
  } catch {
    return;
  }
  if (!v || typeof v !== 'object') return;
  const n = (k: string) => (typeof v[k] === 'number' && Number.isFinite(v[k]) ? (v[k] as number) : undefined);
  const s = (k: string) => (typeof v[k] === 'string' ? (v[k] as string) : undefined);
  const [id, x, y, w, d] = [s('id'), n('x'), n('y'), n('w'), n('d')];
  if (!id || x === undefined || y === undefined || !w || !d || w <= 0 || d <= 0) return;
  if (findFixture(h, id)) return;
  const cat = s('category');
  const f: Fixture = {
    id,
    kind: s('kind') ?? 'furniture',
    name: s('name') ?? id,
    polygon: rectAt([x, y], w, d, n('turn') ?? 0),
    height: n('h') ?? 800,
    category: cat === 'built-in' || cat === 'appliance' || cat === 'electronics' ? cat : 'furniture',
  };
  const z = n('z');
  if (z !== undefined) f.z = z;
  const color = s('color');
  if (color) f.color = color;
  const link = s('link');
  if (link && /^https?:\/\//i.test(link)) f.link = link;
  (l.fixtures ??= []).push(f);
}

function findTarget(h: House, target: string): Record<string, unknown> | null {
  if (target === 'style') return (h.style ??= {}) as Record<string, unknown>;
  if (target === 'meta') return h.meta as unknown as Record<string, unknown>;
  if (target === 'site') return (h.site ?? null) as unknown as Record<string, unknown> | null;
  const i = target.indexOf(':');
  if (i < 0) return null;
  const kind = target.slice(0, i);
  const id = target.slice(i + 1);
  if (kind === 'spec') return (h.specs[id] ?? null) as unknown as Record<string, unknown> | null;
  if (kind === 'buildup') return (h.buildups[id] ?? null) as unknown as Record<string, unknown> | null;
  if (kind === 'roof') return (h.roofs.find((r) => r.id === id) ?? null) as unknown as Record<string, unknown> | null;
  for (const l of h.levels) {
    if (kind === 'level' && l.id === id) return l as unknown as Record<string, unknown>;
    const list =
      kind === 'room' ? l.rooms : kind === 'wall' ? l.walls : kind === 'opening' ? l.openings : kind === 'fixture' ? l.fixtures : kind === 'stair' ? l.stairs : undefined;
    const hit = (list as { id: string }[] | undefined)?.find((x) => x.id === id);
    if (hit) return hit as unknown as Record<string, unknown>;
  }
  return null;
}

const UNSAFE = new Set(['__proto__', 'prototype', 'constructor']);
/** Geometry changes only through the operations above, never by a raw field write. */
const PROTECTED = new Set(['id', 'polygon', 'a', 'b', 'footprint', 'ridge', 'walls', 'rooms', 'openings', 'fixtures', 'stairs', 'levels']);

function setPath(obj: Record<string, unknown>, path: string, value: string | number) {
  const keys = path.split('.');
  if (keys.some((k) => k === '' || UNSAFE.has(k)) || PROTECTED.has(keys[0]!)) return;
  let cur: Record<string, unknown> = obj;
  for (const k of keys.slice(0, -1)) {
    const next = cur[k];
    if (next === undefined || next === null) cur[k] = {};
    else if (typeof next !== 'object') return;
    cur = cur[k] as Record<string, unknown>;
  }
  cur[keys[keys.length - 1]!] = value;
}

/** Ids of the furniture a variant moves, resizes or adds (highlighted in 2D). */
export function changedFixtures(variant: Pick<Variant, 'overrides'> | null | undefined): string[] {
  const ids = new Set<string>();
  for (const o of variant?.overrides ?? []) {
    if (o.target.startsWith('fixture:')) ids.add(o.target.slice(8));
    if (o.field === 'addFixture') {
      try {
        const v = JSON.parse(String(o.value)) as { id?: unknown } | null;
        if (v && typeof v.id === 'string') ids.add(v.id);
      } catch {
        /* not JSON: ignored by applyVariant as well */
      }
    }
  }
  return [...ids];
}
