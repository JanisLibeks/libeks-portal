import { describe, expect, it } from 'vitest';
import { groupOf, paintGroups, projectDot, rendersDiffer, shownSet, variantColours, type PanoView, type RenderJob } from '../src/apps/plans/panoData';
import { applyVariant } from '../src/apps/plans/variants';
import type { House } from '../src/apps/plans/schema';
import { FAKE_HOUSE } from './fixtures/fakeHouse';

const HOUSE: House = {
  ...FAKE_HOUSE,
  materialLibrary: [
    { id: 'floor-oak', kind: 'floor', name: 'Ozols', swatch: '#9c7550', source: 'x', license: 'CC0 1.0' },
    { id: 'wall-sage', kind: 'wall', name: 'Salvija', swatch: '#b9c4ab', source: 'x', license: 'CC0 1.0' },
    { id: 'tile-white', kind: 'tile', name: 'Flīzes', swatch: '#eeeeea', source: 'x', license: 'CC0 1.0' },
  ],
};
const surfaces = [
  { index: 1, slot: 'r1/wall/w-1', surface: 'wall', albedo: '#e3e4df', label: 'Ziemeļu siena' },
  { index: 2, slot: 'r1/wall/w-2', surface: 'wall', albedo: '#e3e4df', label: 'Ziemeļu siena' },
  { index: 3, slot: 'r1/wall/w-3', surface: 'wall', albedo: '#e3e4df', label: 'Rietumu siena' },
  { index: 4, slot: 'r1/ceiling', surface: 'ceiling', albedo: '#f1f1ee', label: 'Griesti' },
  { index: 5, slot: 'r2/wall/w-9', surface: 'wall', albedo: '#e3e4df', label: 'Austrumu siena' },
];
const VIEW: PanoView = {
  id: 'k-1', name: 'Istaba', short: 'Istaba', room: 'r1', at: [2000, 3000], floor: 0, eye: 1600, yaw: 0, links: [], exterior: false,
  exposure: 0.5, rgbmRange: 16, width: 4096, files: { beauty: 'a.webp', light: 'l.png', gloss: 'g.png', albedo: 'al.png', mask: 'm.png' }, surfaces,
  variants: { evening: { exposure: 2, rgbmRange: 16, width: 4096, files: { beauty: 'e.webp' }, surfaces: [] } },
};

describe('Skati helpers', () => {
  it('groups views by floor and yard', () => {
    expect(groupOf({ room: 'r1', exterior: false, floor: 0 })).toBe('ground');
    expect(groupOf({ room: 'u-1', exterior: false, floor: 3200 })).toBe('upper');
    expect(groupOf({ room: null, exterior: true, floor: -500 })).toBe('yard');
  });

  it('picks the synced set, the evening set, or a finished render', () => {
    expect(shownSet(VIEW, 'day').urls.beauty).toBe('/api/plans/pano/a.webp');
    expect(shownSet(VIEW, 'day').urls.mask).toBe('/api/plans/pano/m.png');
    expect(shownSet(VIEW, 'evening').urls.beauty).toBe('/api/plans/pano/e.webp');
    expect(shownSet(VIEW, 'evening').exposure).toBe(2);
    const job: RenderJob = {
      id: 'r-1', view: 'k-1', time: 'day', variantId: 'v', status: 'done', error: null, createdAt: '', finishedAt: '',
      files: { beauty: '/api/plans/renders/r-1/pano.webp' }, set: { exposure: 1, rgbmRange: 16, width: 4096, surfaces: [] },
    };
    expect(shownSet(VIEW, 'day', job).urls.beauty).toBe('/api/plans/renders/r-1/pano.webp');
    expect(shownSet(VIEW, 'day', { ...job, status: 'queued' }).urls.beauty).toBe('/api/plans/pano/a.webp');
  });

  it('knows which variants need a PC render', () => {
    expect(rendersDiffer([{ target: 'buildup:AS-1', field: 'addOutside', value: 100 }])).toBe(false);
    expect(rendersDiffer([{ target: 'material:r1/floor', field: 'material', value: 'floor-oak' }])).toBe(true);
    expect(rendersDiffer([{ target: 'kitchen', field: 'fronts', value: 'x' }])).toBe(true);
    expect(rendersDiffer([{ target: 'room:r1', field: 'wallColor', value: '#ffffff' }])).toBe(true);
  });

  it('applies paint colours of a variant live, not tiles or floors', () => {
    const c = variantColours(HOUSE, surfaces, [
      { target: 'room:r2', field: 'wallColor', value: '#112233' },
      { target: 'material:r1/wall', field: 'material', value: 'wall-sage' },
      { target: 'material:r1/ceiling', field: 'material', value: '#fafafa' },
      { target: 'material:r1/floor', field: 'material', value: 'floor-oak' },
    ]);
    expect(c).toEqual({ 1: '#b9c4ab', 2: '#b9c4ab', 3: '#b9c4ab', 4: '#fafafa', 5: '#112233' });
    expect(variantColours(HOUSE, surfaces, [{ target: 'material:r1/wall', field: 'material', value: 'tile-white' }])).toEqual({});
  });

  it('paint groups: all walls, per direction, ceiling', () => {
    const g = paintGroups(surfaces, { walls: 'Visas', ceiling: 'Griesti', facade: 'Fasāde' });
    expect(g.map((x) => x.label)).toEqual(['Visas', 'Ziemeļu siena', 'Rietumu siena', 'Austrumu siena', 'Griesti']);
    expect(g[1]!.items).toEqual([1, 2]);
  });

  it('projects a jump marker ahead of the camera, none behind it', () => {
    const from = { at: [0, 0] as [number, number], floor: 0, eye: 1600 };
    const ahead = projectDot(from, { at: [0, 4000], floor: 0 }, { yaw: 0, pitch: 0, fov: 80, aspect: 1 });
    expect(ahead!.x).toBeCloseTo(0.5);
    expect(ahead!.y).toBeGreaterThan(0.5); // on the floor: below the horizon
    expect(projectDot(from, { at: [0, -4000], floor: 0 }, { yaw: 0, pitch: 0, fov: 80, aspect: 1 })).toBeNull();
    const right = projectDot(from, { at: [4000, 4000], floor: 0 }, { yaw: 0, pitch: 0, fov: 100, aspect: 1 });
    expect(right!.x).toBeGreaterThan(0.5);
  });

  it('2D/3D show render-target colours of a variant', () => {
    const h = applyVariant(HOUSE, {
      overrides: [
        { target: 'material:r1/floor', field: 'material', value: 'floor-oak' },
        { target: 'material:r2/wall', field: 'material', value: '#123456' },
        { target: 'furniture:f1', field: 'color', value: '#222222' },
      ],
    });
    const rooms = h.levels[0]!.rooms;
    expect(rooms.find((r) => r.id === 'r1')!.floorColor).toBe('#9c7550');
    expect(rooms.find((r) => r.id === 'r2')!.wallColor).toBe('#123456');
    expect(h.levels[0]!.fixtures!.find((f) => f.id === 'f1')!.color).toBe('#222222');
    const gone = applyVariant(HOUSE, { overrides: [{ target: 'furniture:f1', field: 'hidden', value: 1 }] });
    expect(gone.levels[0]!.fixtures!.some((f) => f.id === 'f1')).toBe(false);
  });
});
