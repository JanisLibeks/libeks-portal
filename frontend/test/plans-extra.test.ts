import { describe, expect, it } from 'vitest';
import { sunPosition } from '../src/apps/plans/sun';
import { applyVariant, changedFixtures, placePolygon, polygonTurn, rectAt } from '../src/apps/plans/variants';
import { blocked, floorAt, move } from '../src/apps/plans/walk';
import { centroid } from '../src/apps/plans/geometry';
import type { House } from '../src/apps/plans/schema';
import { FAKE_HOUSE } from './fixtures/fakeHouse';

describe('sun position', () => {
  it('is due south and high at a June solar noon in Riga', () => {
    // Riga 24.1°E: solar noon ≈ 12:00 − 24.1/15 h UTC ≈ 10:24 UTC (+ equation of time ≈ −2 min)
    const s = sunPosition(new Date(Date.UTC(2026, 5, 21, 10, 22)), 56.95, 24.1);
    expect(s.azimuth).toBeGreaterThan(175);
    expect(s.azimuth).toBeLessThan(185);
    expect(s.elevation).toBeCloseTo(90 - 56.95 + 23.44, 0);
  });
  it('is below the horizon at midnight in December', () => {
    expect(sunPosition(new Date(Date.UTC(2026, 11, 25, 22, 0)), 56.95, 24.1).elevation).toBeLessThan(-30);
  });
  it('rises in the east-ish in the morning', () => {
    const s = sunPosition(new Date(Date.UTC(2026, 2, 20, 6, 0)), 56.95, 24.1);
    expect(s.azimuth).toBeGreaterThan(80);
    expect(s.azimuth).toBeLessThan(130);
  });
});

const tiny: House = {
  meta: { project: 't', northDeg: 0 },
  grid: { x: {}, y: {} },
  buildups: {},
  specs: { D: { id: 'D', kind: 'door', width: 900, height: 2100, name: 'Durvis' } },
  roofs: [],
  levels: [
    {
      id: 'g', name: '1', z: 0, height: 2700,
      // one room 4 × 4 m, closed walls, a door in the south wall
      rooms: [{ id: 'r', no: '1', name: 'Istaba', area: 16, polygon: [[0, 0], [4000, 0], [4000, 4000], [0, 4000]], floor: 'G' }],
      walls: [
        { id: 's', a: [0, 0], b: [4000, 0], thickness: 200, buildup: 'W', exterior: true },
        { id: 'e', a: [4000, 0], b: [4000, 4000], thickness: 200, buildup: 'W', exterior: true },
        { id: 'n', a: [4000, 4000], b: [0, 4000], thickness: 200, buildup: 'W', exterior: true },
        { id: 'w', a: [0, 4000], b: [0, 0], thickness: 200, buildup: 'W', exterior: true },
      ],
      openings: [{ id: 'o', spec: 'D', wall: 's', offset: 2000, sill: 0 }],
      fixtures: [
        { id: 'sofa', kind: 'sofa', name: 'Dīvāns', polygon: [[500, 500], [2500, 500], [2500, 1400], [500, 1400]], category: 'furniture' },
        { id: 'fire', kind: 'fireplace', name: 'Kamīns', polygon: [[3000, 3000], [3800, 3000], [3800, 3800], [3000, 3800]], category: 'built-in' },
      ],
    },
  ],
  site: { ground: -300 },
};

describe('walk-through', () => {
  it('stands on the room floor inside and on the ground outside', () => {
    expect(floorAt(tiny, [2000, 2000], 0)).toBe(0);
    expect(floorAt(tiny, [2000, -2000], -300)).toBe(-300);
  });
  it('is blocked by a wall but passes through the door', () => {
    expect(blocked(tiny, [1000, 0], -300)).toBe(true);
    expect(blocked(tiny, [2000, 0], -300)).toBe(false);
    expect(blocked(tiny, [2000, 2000], 0)).toBe(false);
  });
  it('slides along a wall instead of stopping', () => {
    const r = move(tiny, [1000, 500], 0, [1100, 50]);
    expect(r.p).toEqual([1100, 500]);
  });
  it('walks in through the door and steps up onto the floor', () => {
    let s = { p: [2000, -1000] as [number, number], z: -300 };
    for (let i = 0; i < 30; i++) s = move(tiny, s.p, s.z, [s.p[0], s.p[1] + 100]);
    expect(s.p[1]).toBeGreaterThan(1500);
    expect(s.z).toBe(0);
  });
});

describe('design variants', () => {
  it('leaves the as-built house untouched', () => {
    const before = JSON.stringify(tiny);
    const v = applyVariant(tiny, { overrides: [{ target: 'style', field: 'facade', value: '#334455' }] });
    expect(v.style?.facade).toBe('#334455');
    expect(JSON.stringify(tiny)).toBe(before);
  });
  it('moves and turns furniture around its centre', () => {
    const v = applyVariant(tiny, { overrides: [{ target: 'fixture:sofa', field: 'place', value: '2000,3000,90' }] });
    const f = v.levels[0]!.fixtures!.find((x) => x.id === 'sofa')!;
    const [cx, cy] = centroid(f.polygon);
    expect(cx).toBeCloseTo(2000, 0);
    expect(cy).toBeCloseTo(3000, 0);
    const xs = f.polygon.map((q) => q[0]);
    expect(Math.max(...xs) - Math.min(...xs)).toBe(900); // 2000 × 900 turned: now 900 wide
  });
  it('resizes, adds and removes furniture', () => {
    const v = applyVariant(tiny, {
      overrides: [
        { target: 'fixture:sofa', field: 'size', value: '2400,1000,850' },
        { target: 'level:g', field: 'addFixture', value: JSON.stringify({ id: 'chair', name: 'Krēsls', x: 3000, y: 1000, w: 700, d: 800, h: 1000, link: 'https://example.com/chair' }) },
        { target: 'fixture:fire', field: 'remove', value: 1 },
      ],
    });
    const fx = v.levels[0]!.fixtures!;
    const sofa = fx.find((x) => x.id === 'sofa')!;
    const xs = sofa.polygon.map((q) => q[0]);
    expect(Math.max(...xs) - Math.min(...xs)).toBe(2400);
    expect(sofa.height).toBe(850);
    expect(fx.find((x) => x.id === 'chair')?.link).toBe('https://example.com/chair');
    expect(fx.find((x) => x.id === 'fire')).toBeUndefined();
  });
  it('refuses raw geometry writes and prototype keys', () => {
    const v = applyVariant(tiny, {
      overrides: [
        { target: 'fixture:sofa', field: 'polygon', value: '[]' },
        { target: 'style', field: '__proto__.x', value: 1 },
        { target: 'level:g', field: 'addFixture', value: JSON.stringify({ id: 'bad', x: 0, y: 0, w: 100, d: 100, link: 'javascript:alert(1)' }) },
      ],
    });
    expect(v.levels[0]!.fixtures!.find((x) => x.id === 'sofa')!.polygon).toHaveLength(4);
    expect(({} as Record<string, unknown>)['x']).toBeUndefined();
    expect(v.levels[0]!.fixtures!.find((x) => x.id === 'bad')!.link).toBeUndefined();
  });
  it('lists the furniture a variant touches', () => {
    expect(changedFixtures({ overrides: [{ target: 'fixture:a', field: 'place', value: '0,0' }, { target: 'level:g', field: 'addFixture', value: '{"id":"b"}' }] })).toEqual(['a', 'b']);
  });
  it('has helpers that keep rectangles rectangular', () => {
    const r = rectAt([0, 0], 2000, 1000, 30);
    expect(polygonTurn(r)).toBeCloseTo(30);
    expect(placePolygon(r, [0, 0], [0, 0], 0)).toEqual(r);
  });
  it('applies to the demo house without errors', () => {
    expect(applyVariant(FAKE_HOUSE, FAKE_HOUSE.variants?.[0]).levels.length).toBe(FAKE_HOUSE.levels.length);
  });
});

describe('addOutside', () => {
  it('grows exterior walls outward only and keeps windows in place along the wall', async () => {
    const { applyVariant } = await import('../src/apps/plans/variants');
    const house = {
      meta: {}, specs: {}, roofs: [],
      buildups: { 'AS-1': { id: 'AS-1', name: 'w', kind: 'wall', layers: [{ name: 'Apšuvums', thickness: 18, material: 'Koks' }] } },
      levels: [{ id: 'ground', name: 'g', z: 0, height: 3000,
        rooms: [{ id: 'r', name: 'r', polygon: [[0, 0], [4000, 0], [4000, 3000], [0, 3000]] }],
        walls: [{ id: 'w', a: [0, -110], b: [4000, -110], thickness: 220, buildup: 'AS-1', exterior: true }],
        openings: [{ id: 'o', spec: 'L', wall: 'w', offset: 2000, sill: 900 }] }],
    } as never;
    const h = applyVariant(house, { overrides: [{ target: 'buildup:AS-1', field: 'addOutside', value: '{"mm":150,"at":1,"layers":[{"name":"Vate","thickness":150,"material":"Akmens vate"}]}' }] }) as never as {
      levels: { walls: { a: number[]; b: number[]; thickness: number }[]; openings: { offset: number }[] }[]; buildups: Record<string, { layers: { name: string }[] }>;
    };
    const w = h.levels[0]!.walls[0]!;
    expect(w.thickness).toBe(370);
    expect(w.a).toEqual([-75, -185]);          // centre 75 further out (south), inside face stays at y = 0
    expect(w.a[1]! + w.thickness / 2).toBe(0);
    expect(w.b).toEqual([4075, -185]);
    expect(h.levels[0]!.openings[0]!.offset).toBe(2075); // same place along the wall
    expect(h.buildups['AS-1']!.layers.map((l) => l.name)).toEqual(['Apšuvums', 'Vate']);
    expect((house as { levels: { walls: { thickness: number }[] }[] }).levels[0]!.walls[0]!.thickness).toBe(220); // as built untouched
  });
});
