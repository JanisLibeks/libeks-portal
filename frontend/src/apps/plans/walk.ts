import { insidePolygon, openingSpans, wallFrame } from './geometry';
import type { House, Pt } from './schema';

export const EYE = 1600;
export const STEP = 600;
export const RADIUS = 220;

export function floorsAt(house: House, p: Pt): number[] {
  const zs: number[] = [];
  for (const l of house.levels) {
    for (const r of l.rooms) if (insidePolygon(p, r.polygon)) zs.push(r.z ?? l.z);
    for (const s of l.stairs ?? []) {
      if (s.treads?.length) {
        s.treads.forEach((t, i) => {
          if (insidePolygon(p, t)) zs.push(s.from + ((s.to - s.from) * (i + 1)) / s.steps);
        });
      }
    }
    if (insideAnyWallStrip(l, p)) zs.push(l.z);
  }
  const site = house.site;
  if (site) {
    for (const d of site.decks ?? []) if (insidePolygon(p, d.polygon)) zs.push(d.z);
    for (const pv of site.paving ?? []) if (insidePolygon(p, pv.polygon)) zs.push(site.ground + 20);
    zs.push(site.ground);
  }
  return zs;
}

function insideAnyWallStrip(l: House['levels'][number], p: Pt) {
  for (const w of l.walls) {
    const { dir, length } = wallFrame(w);
    const dx = p[0] - w.a[0];
    const dy = p[1] - w.a[1];
    const u = dx * dir[0] + dy * dir[1];
    const v = -dx * dir[1] + dy * dir[0];
    if (u >= 0 && u <= length && Math.abs(v) <= w.thickness / 2 + 1) return true;
  }
  return false;
}

export const FOOT = 120;
const FOOT_SAMPLES: Pt[] = [[0, 0], [FOOT, 0], [-FOOT, 0], [0, FOOT], [0, -FOOT]];

export function floorAt(house: House, p: Pt, z: number): number | null {
  let best: number | null = null;
  for (const [dx, dy] of FOOT_SAMPLES)
    for (const f of floorsAt(house, [p[0] + dx, p[1] + dy])) if (f <= z + STEP && (best === null || f > best)) best = f;
  return best;
}

export function blocked(house: House, p: Pt, z: number): boolean {
  for (const l of house.levels) {
    for (const w of l.walls) {
      const base = w.baseZ ?? l.z;
      const top = base + (w.height ?? l.height);
      if (top <= z + 150 || base >= z + EYE) continue;
      const { dir, length } = wallFrame(w);
      const dx = p[0] - w.a[0];
      const dy = p[1] - w.a[1];
      const u = dx * dir[0] + dy * dir[1];
      const v = -dx * dir[1] + dy * dir[0];
      const reach = w.thickness / 2 + RADIUS;
      if (u < -RADIUS || u > length + RADIUS || Math.abs(v) > reach) continue;
      if (u < 0 || u > length) {
        const e = u < 0 ? u : u - length;
        if (Math.hypot(e, Math.max(0, Math.abs(v) - w.thickness / 2)) > RADIUS) continue;
      }
      const door = openingSpans(w, l.openings, house.specs).some((s) => {
        const walkable = s.spec.kind === 'door' || s.spec.kind === 'garage-door' || (s.z0 <= 150 && s.z1 >= 1900);
        return walkable && base + s.z0 <= z + STEP && u >= s.u0 + RADIUS * 0.6 && u <= s.u1 - RADIUS * 0.6;
      });
      if (!door) return true;
    }
  }
  return false;
}

export function move(house: House, p: Pt, z: number, q: Pt): { p: Pt; z: number } {
  for (const cand of [q, [q[0], p[1]] as Pt, [p[0], q[1]] as Pt]) {
    const f = floorAt(house, cand, z);
    if (f === null || f < z - STEP) continue;
    if (blocked(house, cand, f)) continue;
    return { p: cand, z: f };
  }
  return { p, z };
}

export function startPoint(house: House): { p: Pt; heading: number } {
  const pts = house.levels.flatMap((l) => l.walls.flatMap((w) => [w.a, w.b]));
  const xs = pts.map((q) => q[0]);
  const ys = pts.map((q) => q[1]);
  return { p: [(Math.min(...xs) + Math.max(...xs)) / 2, Math.min(...ys) - 5000], heading: 0 };
}
