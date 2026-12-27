import { describe, expect, it } from 'vitest';
import {
  areaM2,
  bearingVector,
  centroid,
  clipHalfPlane,
  cutWall,
  gableProfile,
  hingeAtB,
  insidePolygon,
  roofHeightAt,
  roofPitch,
  roofPlanes,
  signedArea,
  wallOutline,
  wallPieces,
} from '../src/apps/plans/geometry';
import { describe as describeSel, layerColor } from '../src/apps/plans/selection';
import { groupDrawings } from '../src/apps/plans/Drawings';
import type { Pt } from '../src/apps/plans/schema';
import { FAKE_DRAWINGS, FAKE_HOUSE } from './fixtures/fakeHouse';

const square: Pt[] = [[0, 0], [2000, 0], [2000, 1000], [0, 1000]];

describe('polygon helpers', () => {
  it('computes area in m² regardless of winding', () => {
    expect(areaM2(square)).toBeCloseTo(2);
    expect(areaM2([...square].reverse())).toBeCloseTo(2);
    expect(Math.sign(signedArea(square))).toBe(-Math.sign(signedArea([...square].reverse())));
  });

  it('computes an L-shape area and centroid', () => {
    const L: Pt[] = [[0, 0], [2000, 0], [2000, 1000], [1000, 1000], [1000, 2000], [0, 2000]];
    expect(areaM2(L)).toBeCloseTo(3);
    const [cx, cy] = centroid(L);
    expect(cx).toBeCloseTo(833.33, 1);
    expect(cy).toBeCloseTo(833.33, 1);
  });

  it('tests points inside polygons', () => {
    expect(insidePolygon([500, 500], square)).toBe(true);
    expect(insidePolygon([2500, 500], square)).toBe(false);
  });

  it('fake fixture room areas match their polygons within 2 %', () => {
    for (const r of FAKE_HOUSE.levels[0]!.rooms) expect(Math.abs(areaM2(r.polygon) - r.area) / r.area).toBeLessThan(0.02);
  });
});

describe('cutting openings out of walls', () => {
  it('returns the whole wall when there are no openings', () => {
    expect(cutWall(4000, 2700, [])).toEqual([{ u0: 0, u1: 4000, z0: 0, z1: 2700 }]);
  });

  it('leaves piers, a parapet below and a lintel above a window', () => {
    const p = cutWall(4000, 2700, [{ u0: 1000, u1: 2200, z0: 800, z1: 2200 }]);
    expect(p).toEqual([
      { u0: 0, u1: 1000, z0: 0, z1: 2700 },
      { u0: 1000, u1: 2200, z0: 0, z1: 800 },
      { u0: 1000, u1: 2200, z0: 2200, z1: 2700 },
      { u0: 2200, u1: 4000, z0: 0, z1: 2700 },
    ]);
    // solid area = wall − hole
    const solid = p.reduce((s, x) => s + (x.u1 - x.u0) * (x.z1 - x.z0), 0);
    expect(solid).toBe(4000 * 2700 - 1200 * 1400);
  });

  it('has no parapet under a door and clamps openings to the wall', () => {
    const p = cutWall(3000, 2700, [{ u0: -200, u1: 800, z0: 0, z1: 2100 }]);
    expect(p).toEqual([
      { u0: 0, u1: 800, z0: 2100, z1: 2700 },
      { u0: 800, u1: 3000, z0: 0, z1: 2700 },
    ]);
  });

  it('merges overlapping openings and handles a full-height opening', () => {
    const p = cutWall(5000, 2700, [
      { u0: 1000, u1: 2000, z0: 800, z1: 2000 },
      { u0: 1800, u1: 2600, z0: 600, z1: 2200 },
      { u0: 4000, u1: 5000, z0: 0, z1: 2700 },
    ]);
    expect(p).toEqual([
      { u0: 0, u1: 1000, z0: 0, z1: 2700 },
      { u0: 1000, u1: 2600, z0: 0, z1: 600 },
      { u0: 1000, u1: 2600, z0: 2200, z1: 2700 },
      { u0: 2600, u1: 4000, z0: 0, z1: 2700 },
    ]);
  });

  it('cuts the fixture wall at its opening spec sizes and extends ends for corners', () => {
    const level = FAKE_HOUSE.levels[0]!;
    const w1 = level.walls[0]!; // 8000 long, two 1200×1400 windows at 2200 / 6200, sill 800
    const pieces = wallPieces(w1, level, FAKE_HOUSE.specs);
    expect(pieces[0]).toEqual({ u0: -100, u1: 1600, z0: 0, z1: 2700 });
    expect(pieces[pieces.length - 1]).toEqual({ u0: 6800, u1: 8100, z0: 0, z1: 2700 });
    expect(pieces.filter((p) => p.z0 === 0 && p.z1 === 800)).toHaveLength(2);
    expect(wallOutline(w1)).toEqual([[-100, -100], [8100, -100], [8100, 100], [-100, 100]]);
  });
});

describe('roofs', () => {
  const roof = FAKE_HOUSE.roofs[0]!;

  it('is highest at the ridge and lowest at the eaves', () => {
    expect(roofHeightAt(roof, [4000, 3000])).toBeCloseTo(5600);
    expect(roofHeightAt(roof, [4000, -500])).toBeCloseTo(2500);
    expect(roofHeightAt(roof, [4000, 6500])).toBeCloseTo(2500);
    expect(roofHeightAt(roof, [4000, 1250])).toBeCloseTo(4050);
  });

  it('splits a gable into two planes along the ridge', () => {
    const planes = roofPlanes(roof);
    expect(planes).toHaveLength(2);
    for (const p of planes) expect(areaM2(p.pts)).toBeCloseTo(9 * 3.5);
    expect(roofPitch(roof)).toBeCloseTo((Math.atan2(3100, 3500) * 180) / Math.PI);
  });

  it('clips a polygon by a half plane', () => {
    const half = clipHalfPlane(square, [1000, -10], [1000, 2000], 1);
    expect(areaM2(half)).toBeCloseTo(1);
  });

  it('fills the gable triangle above an end wall and only closes the gap to the roof above an eaves wall', () => {
    const level = FAKE_HOUSE.levels[0]!;
    const gableWall = level.walls[1]!; // x = 8000, runs across the ridge
    const prof = gableProfile(gableWall, 2700, roof);
    expect(prof.length).toBe(5);
    expect(Math.max(...prof.map(([, z]) => z))).toBeCloseTo(5600);
    const eavesWall = level.walls[0]!; // y = 0, parallel to the ridge
    const strip = gableProfile(eavesWall, 2700, roof);
    expect(strip).toHaveLength(4);
    expect(Math.max(...strip.map(([, z]) => z))).toBeCloseTo(roofHeightAt(roof, [0, 0]));
    // a wall top above the roof gets nothing
    expect(gableProfile(eavesWall, 4000, roof)).toEqual([]);
  });
});

describe('orientation', () => {
  it('points north to plan +y (drawn up) when northDeg is 0 and turns clockwise', () => {
    const n = bearingVector(0, 0);
    expect(n[0]).toBeCloseTo(0);
    expect(n[1]).toBeCloseTo(1);
    const e = bearingVector(0, 90);
    expect(e[0]).toBeCloseTo(1);
    expect(e[1]).toBeCloseTo(0);
    const r = bearingVector(90, 0);
    expect(r[0]).toBeCloseTo(1);
    // northDeg 17: north is 17° clockwise from plan +y, i.e. slightly toward +x
    const n17 = bearingVector(17, 0);
    expect(n17[0]).toBeCloseTo(Math.sin((17 * Math.PI) / 180));
    expect(n17[1]).toBeCloseTo(Math.cos((17 * Math.PI) / 180));
  });
});

describe('info sheet details', () => {
  it('describes a room with its floor build-up and drawing link', () => {
    const d = describeSel(FAKE_HOUSE, { kind: 'room', id: 'r1' })!;
    expect(d.title).toBe('Istaba');
    expect(d.buildups[0]!.id).toBe('F-1');
    expect(d.drawing).toBe('d-plan');
  });

  it('describes a wall, an opening, the roof and the fence', () => {
    const w = describeSel(FAKE_HOUSE, { kind: 'wall', id: 'w1' })!;
    expect(w.buildups[0]!.layers).toHaveLength(4);
    expect(w.drawing).toBe('d-section');
    expect(w.rows.find(([k]) => k === 'Garums')![1]).toBe('8000 mm');
    const o = describeSel(FAKE_HOUSE, { kind: 'opening', id: 'o1' })!;
    expect(o.rows.find(([k]) => k === 'Izmērs')![1]).toBe('1200 × 1400 mm');
    expect(describeSel(FAKE_HOUSE, { kind: 'roof', id: 'main' })!.rows[0]![1]).toBe('Testa dakstiņi');
    expect(describeSel(FAKE_HOUSE, { kind: 'fence', id: 'z1' })!.rows[0]![1]).toBe('20.0 m');
    expect(describeSel(FAKE_HOUSE, { kind: 'room', id: 'nope' })).toBeNull();
  });

  it('colours layers by material', () => {
    expect(layerColor('insulation')).toBe(layerColor('', 'Paroc IL siltumizolācija'));
    expect(layerColor('concrete')).not.toBe(layerColor('insulation'));
  });
});

describe('drawings', () => {
  it('groups sheets by kind in a fixed order', () => {
    expect(groupDrawings(FAKE_DRAWINGS).map(([k]) => k)).toEqual(['plan', 'section', 'facade']);
  });
});

describe('door hinge side', () => {
  const spec = { id: 'D-1', kind: 'door', width: 900, height: 2100, hinge: 'right' } as never;
  const o = { id: 'o', spec: 'D-1', wall: 'w', offset: 0, sill: 0, swing: 'in-left' } as const;
  it('uses the opening hingeEnd (from the drawing) over the spec hinge', () => {
    expect(hingeAtB(o, spec)).toBe(true);
    expect(hingeAtB({ ...o, hingeEnd: 'a' }, spec)).toBe(false);
    expect(hingeAtB({ ...o, hingeEnd: 'b' }, { ...(spec as object), hinge: 'left' } as never)).toBe(true);
  });
});
