import type { House, Level, Opening, OpeningSpec, Pt, Roof, Wall } from './schema';

export function signedArea(poly: Pt[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i]!;
    const [x2, y2] = poly[(i + 1) % poly.length]!;
    s += x1 * y2 - x2 * y1;
  }
  return s / 2;
}

export const areaM2 = (poly: Pt[]) => Math.abs(signedArea(poly)) / 1e6;

export function centroid(poly: Pt[]): Pt {
  const a = signedArea(poly);
  if (Math.abs(a) < 1e-6) {
    const n = Math.max(poly.length, 1);
    return [poly.reduce((s, p) => s + p[0], 0) / n, poly.reduce((s, p) => s + p[1], 0) / n];
  }
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i]!;
    const [x2, y2] = poly[(i + 1) % poly.length]!;
    const f = x1 * y2 - x2 * y1;
    cx += (x1 + x2) * f;
    cy += (y1 + y2) * f;
  }
  return [cx / (6 * a), cy / (6 * a)];
}

export interface Bounds { minX: number; minY: number; maxX: number; maxY: number }

export function bounds(points: Pt[]): Bounds {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const [x, y] of points) {
    b.minX = Math.min(b.minX, x);
    b.minY = Math.min(b.minY, y);
    b.maxX = Math.max(b.maxX, x);
    b.maxY = Math.max(b.maxY, y);
  }
  return b;
}

export function houseBounds(house: House, level?: Level): Bounds {
  const pts: Pt[] = [];
  const levels = level ? [level] : house.levels;
  for (const l of levels) {
    for (const w of l.walls) pts.push(w.a, w.b);
    for (const r of l.rooms) pts.push(...r.polygon);
  }
  if (!level) {
    for (const r of house.roofs) pts.push(...r.footprint);
    const s = house.site;
    if (s) {
      if (s.boundary) pts.push(...s.boundary);
      for (const p of s.paving ?? []) pts.push(...p.polygon);
      for (const d of s.decks ?? []) pts.push(...d.polygon);
      for (const f of s.fences ?? []) pts.push(...f.path);
    }
  }
  return pts.length ? bounds(pts) : { minX: 0, minY: 0, maxX: 1000, maxY: 1000 };
}

export function wallFrame(w: { a: Pt; b: Pt }) {
  const dx = w.b[0] - w.a[0];
  const dy = w.b[1] - w.a[1];
  const length = Math.hypot(dx, dy);
  const ux = length ? dx / length : 1;
  const uy = length ? dy / length : 0;
  return { length, dir: [ux, uy] as Pt, normal: [-uy, ux] as Pt };
}

export function wallPoint(w: { a: Pt; b: Pt }, u: number, v = 0): Pt {
  const f = wallFrame(w);
  return [w.a[0] + f.dir[0] * u + f.normal[0] * v, w.a[1] + f.dir[1] * u + f.normal[1] * v];
}

export function wallOutline(w: Wall): Pt[] {
  const { length } = wallFrame(w);
  const e = w.thickness / 2;
  return [wallPoint(w, -e, -e), wallPoint(w, length + e, -e), wallPoint(w, length + e, e), wallPoint(w, -e, e)];
}

export interface OpeningSpan { opening: Opening; spec: OpeningSpec; u0: number; u1: number; z0: number; z1: number }

export function hingeAtB(o: Opening, spec: OpeningSpec): boolean {
  return o.hingeEnd ? o.hingeEnd === 'b' : spec.hinge === 'right';
}

export function openingSpans(wall: Wall, openings: Opening[], specs: Record<string, OpeningSpec>): OpeningSpan[] {
  const spans: OpeningSpan[] = [];
  for (const o of openings) {
    if (o.wall !== wall.id) continue;
    const spec = specs[o.spec];
    if (!spec) continue;
    spans.push({ opening: o, spec, u0: o.offset - spec.width / 2, u1: o.offset + spec.width / 2, z0: o.sill, z1: o.sill + spec.height });
  }
  return spans.sort((a, b) => a.u0 - b.u0);
}

export interface WallPiece { u0: number; u1: number; z0: number; z1: number }

export function cutWall(length: number, height: number, holes: { u0: number; u1: number; z0: number; z1: number }[]): WallPiece[] {
  const clamped = holes
    .map((h) => ({ u0: Math.max(0, h.u0), u1: Math.min(length, h.u1), z0: Math.max(0, h.z0), z1: Math.min(height, h.z1) }))
    .filter((h) => h.u1 > h.u0 && h.z1 > h.z0)
    .sort((a, b) => a.u0 - b.u0);
  const merged: typeof clamped = [];
  for (const h of clamped) {
    const last = merged[merged.length - 1];
    if (last && h.u0 < last.u1) {
      last.u1 = Math.max(last.u1, h.u1);
      last.z0 = Math.min(last.z0, h.z0);
      last.z1 = Math.max(last.z1, h.z1);
    } else merged.push({ ...h });
  }
  const pieces: WallPiece[] = [];
  let u = 0;
  for (const h of merged) {
    if (h.u0 > u) pieces.push({ u0: u, u1: h.u0, z0: 0, z1: height });
    if (h.z0 > 0) pieces.push({ u0: h.u0, u1: h.u1, z0: 0, z1: h.z0 });
    if (h.z1 < height) pieces.push({ u0: h.u0, u1: h.u1, z0: h.z1, z1: height });
    u = h.u1;
  }
  if (u < length) pieces.push({ u0: u, u1: length, z0: 0, z1: height });
  return pieces;
}

export function wallPieces(wall: Wall, level: Level, specs: Record<string, OpeningSpec>): WallPiece[] {
  const { length } = wallFrame(wall);
  const height = wall.height ?? level.height;
  const pieces = cutWall(length, height, openingSpans(wall, level.openings, specs));
  const e = wall.thickness / 2;
  return pieces.map((p) => ({ ...p, u0: p.u0 <= 0 ? -e : p.u0, u1: p.u1 >= length ? length + e : p.u1 }));
}

const distToLine = (p: Pt, a: Pt, b: Pt) => {
  const f = wallFrame({ a, b });
  return Math.abs((p[0] - a[0]) * f.normal[0] + (p[1] - a[1]) * f.normal[1]);
};
const sideOfLine = (p: Pt, a: Pt, b: Pt) => {
  const f = wallFrame({ a, b });
  return (p[0] - a[0]) * f.normal[0] + (p[1] - a[1]) * f.normal[1];
};

export function roofHeightAt(roof: Roof, p: Pt): number {
  if (roof.kind === 'flat' || !roof.ridge || roof.ridgeZ === undefined) return roof.eaveZ;
  const [a, b] = roof.ridge;
  const maxD = Math.max(...roof.footprint.map((q) => distToLine(q, a, b)), 1);
  return roof.ridgeZ - ((roof.ridgeZ - roof.eaveZ) * distToLine(p, a, b)) / maxD;
}

export function roofPitch(roof: Roof): number {
  if (roof.kind === 'flat' || !roof.ridge || roof.ridgeZ === undefined) return 0;
  const [a, b] = roof.ridge;
  const maxD = Math.max(...roof.footprint.map((q) => distToLine(q, a, b)), 1);
  return (Math.atan2(roof.ridgeZ - roof.eaveZ, maxD) * 180) / Math.PI;
}

export function clipHalfPlane(poly: Pt[], a: Pt, b: Pt, sign: 1 | -1): Pt[] {
  const out: Pt[] = [];
  const s = (p: Pt) => sign * sideOfLine(p, a, b);
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!;
    const q = poly[(i + 1) % poly.length]!;
    const sp = s(p);
    const sq = s(q);
    if (sp >= 0) out.push(p);
    if ((sp > 0 && sq < 0) || (sp < 0 && sq > 0)) {
      const t = sp / (sp - sq);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
  }
  return out;
}

export function roofPlanes(roof: Roof): { pts: Pt[]; z: number[] }[] {
  const withZ = (pts: Pt[]) => ({ pts, z: pts.map((p) => roofHeightAt(roof, p)) });
  if (roof.kind === 'flat' || !roof.ridge) return [withZ(roof.footprint)];
  const [a, b] = roof.ridge;
  return [clipHalfPlane(roof.footprint, a, b, 1), clipHalfPlane(roof.footprint, a, b, -1)].filter((p) => p.length >= 3).map(withZ);
}

export function gableProfile(wall: Wall, topZ: number, roof: Roof): [number, number][] {
  if (!roof.ridge) return [];
  const { length } = wallFrame(wall);
  const [ra, rb] = roof.ridge;
  const sa = sideOfLine(wall.a, ra, rb);
  const sb = sideOfLine(wall.b, ra, rb);
  const us: number[] = [0];
  if ((sa > 0 && sb < 0) || (sa < 0 && sb > 0)) us.push((length * sa) / (sa - sb));
  us.push(length);
  const prof = us.map((u) => [u, roofHeightAt(roof, wallPoint(wall, u))] as [number, number]);
  if (!prof.some(([, z]) => z > topZ + 50)) return [];
  if (!insidePolygon(wallPoint(wall, length / 2), roof.footprint)) return [];
  return [[0, topZ], [length, topZ], ...prof.reverse().map(([u, z]) => [u, Math.max(z, topZ)] as [number, number])];
}

export function insidePolygon(p: Pt, poly: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!;
    const [xj, yj] = poly[j]!;
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function bearingVector(northDeg: number, bearing: number): Pt {
  const r = ((northDeg + bearing) * Math.PI) / 180;
  return [Math.sin(r), Math.cos(r)];
}

export function planToWorld(p: Pt, z: number): [number, number, number] {
  return [p[0] / 1000, z / 1000, -p[1] / 1000];
}
export const PLAN_TO_WORLD_SCALE: [number, number, number] = [1, 1, -1];

export function flippedRect(minX: number, minY: number, maxX: number, maxY: number): [number, number, number, number] {
  return [minX, -maxY, maxX, -minY];
}
export const planToScreen = (p: Pt, view: { x: number; y: number; s: number }): Pt => [view.x + view.s * p[0], view.y - view.s * p[1]];

export function sortedAxes(axes: Record<string, number>): [string, number][] {
  return Object.entries(axes).sort((a, b) => a[1] - b[1]);
}

export const mm = (v: number) => Math.round(v).toString();
export const m2 = (v: number) => v.toLocaleString('lv-LV', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export function roofAbove(roofs: Roof[], p: Pt): number | null {
  let z: number | null = null;
  for (const r of roofs) {
    if (!insidePolygon(p, r.footprint)) continue;
    const h = roofHeightAt(r, p);
    if (z === null || h < z) z = h;
  }
  return z;
}

export function wallTopLine(wall: Wall, wallTop: number, roofs: Roof[], covered: boolean, base = -Infinity, step = 200, under = 15): [number, number][] {
  const { length } = wallFrame(wall);
  const e = wall.thickness / 2;
  const us = new Set<number>([-e, length + e]);
  for (let u = 0; u < length; u += step) us.add(u);
  for (const r of roofs) {
    if (!r.ridge) continue;
    const sa = sideOfLine(wall.a, r.ridge[0], r.ridge[1]);
    const sb = sideOfLine(wall.b, r.ridge[0], r.ridge[1]);
    if ((sa > 0 && sb < 0) || (sa < 0 && sb > 0)) us.add((length * sa) / (sa - sb));
  }
  const glassy = wall.thickness < 150;
  return [...us].sort((a, b) => a - b).map((u) => {
    if (covered) return [u, wallTop];
    const uc = u;
    const above = roofs.filter((r) => Math.max(roofHeightAt(r, wallPoint(wall, uc)), r.eaveZ) > base + 300);
    const hs = [0, -e, e].map((v) => roofAbove(above, wallPoint(wall, uc, v))).filter((h): h is number => h !== null && h > base + 300);
    if (!hs.length) return [u, wallTop];
    const r = Math.min(...hs) - under;
    return [u, wall.exterior && !glassy && wall.toRoof !== false ? r : Math.min(wallTop, r)];
  });
}

export function topAt(line: [number, number][], u: number): number {
  for (let i = 1; i < line.length; i++) {
    const [u0, z0] = line[i - 1]!;
    const [u1, z1] = line[i]!;
    if (u <= u1) return u1 === u0 ? z1 : z0 + ((z1 - z0) * (u - u0)) / (u1 - u0);
  }
  return line[line.length - 1]![1];
}
