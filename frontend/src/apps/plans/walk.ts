import { insidePolygon, openingSpans, wallFrame } from './geometry';
import type { House, Pt } from './schema';

/**
 * Walk-through: where the floor is under a point and whether a step would go through a wall.
 * Pure functions on the house data (mm), so they can be tested without three.js.
 */

export const EYE = 1600;
/** Highest step up or down in one move (a stair tread is 200, the ground → porch step ~470). */
export const STEP = 600;
/** Body radius for wall collisions. */
export const RADIUS = 220;

/** All floor heights under p: rooms of every level, stair treads, decks, paving and the ground. */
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
    // the floor slab between rooms (under walls, door thresholds) counts as the level's floor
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

/** Feet are not a point: floors this close around p count too (bridges small gaps between a stair and a floor). */
export const FOOT = 120;
const FOOT_SAMPLES: Pt[] = [[0, 0], [FOOT, 0], [-FOOT, 0], [0, FOOT], [0, -FOOT]];

/** The floor to stand on at p when coming from height z: the highest one that is not more than a step above. */
export function floorAt(house: House, p: Pt, z: number): number | null {
  let best: number | null = null;
  for (const [dx, dy] of FOOT_SAMPLES)
    for (const f of floorsAt(house, [p[0] + dx, p[1] + dy])) if (f <= z + STEP && (best === null || f > best)) best = f;
  return best;
}

/** True when standing at p (feet at z) would be inside a wall, except where a door lets you through. */
export function blocked(house: House, p: Pt, z: number): boolean {
  for (const l of house.levels) {
    for (const w of l.walls) {
      const base = w.baseZ ?? l.z;
      const top = base + (w.height ?? l.height);
      // only walls that stand between the feet and the head
      if (top <= z + 150 || base >= z + EYE) continue;
      const { dir, length } = wallFrame(w);
      const dx = p[0] - w.a[0];
      const dy = p[1] - w.a[1];
      const u = dx * dir[0] + dy * dir[1];
      const v = -dx * dir[1] + dy * dir[0];
      const reach = w.thickness / 2 + RADIUS;
      if (u < -RADIUS || u > length + RADIUS || Math.abs(v) > reach) continue;
      // past the wall's end: round cap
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

/**
 * One move from (p, z) toward q. Slides along walls (tries x and y separately) and refuses
 * drops or climbs higher than a step. Returns the new position and floor height.
 */
export function move(house: House, p: Pt, z: number, q: Pt): { p: Pt; z: number } {
  for (const cand of [q, [q[0], p[1]] as Pt, [p[0], q[1]] as Pt]) {
    const f = floorAt(house, cand, z);
    if (f === null || f < z - STEP) continue;
    if (blocked(house, cand, f)) continue;
    return { p: cand, z: f };
  }
  return { p, z };
}

/** A starting point in front of the house (south of its bounding box), looking at it. */
export function startPoint(house: House): { p: Pt; heading: number } {
  const pts = house.levels.flatMap((l) => l.walls.flatMap((w) => [w.a, w.b]));
  const xs = pts.map((q) => q[0]);
  const ys = pts.map((q) => q[1]);
  return { p: [(Math.min(...xs) + Math.max(...xs)) / 2, Math.min(...ys) - 5000], heading: 0 };
}
