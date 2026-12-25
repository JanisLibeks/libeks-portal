import type { Drawing, House } from '../../src/apps/plans/schema';

/**
 * An INVENTED two-room box house for tests and local development (`npm run dev`, open /apps/plans?demo).
 * It is deliberately not the real house: the real data stays in a private repo.
 */
export const FAKE_HOUSE: House = {
  meta: { project: 'Testa māja', northDeg: 20, notes: ['Izdomāta testa māja'] },
  grid: { x: { '1': 0, '2': 4500, '3': 8000 }, y: { A: 0, B: 6000 } },
  buildups: {
    'S-1': {
      id: 'S-1',
      name: 'Ārsiena',
      kind: 'wall',
      layers: [
        { name: 'Apšuvums', thickness: 20, material: 'wood' },
        { name: 'Vēja izolācija', material: 'membrane' },
        { name: 'Siltumizolācija', thickness: 150, material: 'insulation' },
        { name: 'Ģipškartons', thickness: 13, material: 'gypsum' },
      ],
      source: 'Testa griezums',
      drawing: 'd-section',
    },
    'S-2': { id: 'S-2', name: 'Starpsiena', kind: 'wall', layers: [{ name: 'Ģipškartons', thickness: 13, material: 'gypsum' }, { name: 'Karkass', thickness: 70, material: 'timber' }, { name: 'Ģipškartons', thickness: 13, material: 'gypsum' }] },
    'F-1': { id: 'F-1', name: 'Grīda', kind: 'floor', layers: [{ name: 'Flīzes', thickness: 8, material: 'tile' }, { name: 'Betons', thickness: 100, material: 'concrete' }] },
    'R-1': { id: 'R-1', name: 'Jumts', kind: 'roof', layers: [{ name: 'Dakstiņi', thickness: 30, material: 'tile' }, { name: 'Siltumizolācija', thickness: 200, material: 'insulation' }] },
  },
  specs: {
    'W-1': { id: 'W-1', kind: 'window', width: 1200, height: 1400, name: 'Logs', count: 2 },
    'D-1': { id: 'D-1', kind: 'door', width: 1000, height: 2100, name: 'Ārdurvis', hinge: 'left', count: 1 },
    'D-2': { id: 'D-2', kind: 'door', width: 800, height: 2100, name: 'Iekšdurvis', hinge: 'right', count: 1 },
  },
  levels: [
    {
      id: 'ground',
      name: '1. stāvs',
      z: 0,
      height: 2700,
      walls: [
        { id: 'w1', a: [0, 0], b: [8000, 0], thickness: 200, buildup: 'S-1', exterior: true },
        { id: 'w2', a: [8000, 0], b: [8000, 6000], thickness: 200, buildup: 'S-1', exterior: true },
        { id: 'w3', a: [8000, 6000], b: [0, 6000], thickness: 200, buildup: 'S-1', exterior: true },
        { id: 'w4', a: [0, 6000], b: [0, 0], thickness: 200, buildup: 'S-1', exterior: true },
        { id: 'w5', a: [4500, 0], b: [4500, 6000], thickness: 100, buildup: 'S-2', exterior: false },
      ],
      openings: [
        { id: 'o1', spec: 'W-1', wall: 'w1', offset: 2200, sill: 800 },
        { id: 'o2', spec: 'W-1', wall: 'w1', offset: 6200, sill: 800 },
        { id: 'o3', spec: 'D-1', wall: 'w3', offset: 2000, sill: 0, swing: 'in-left' },
        { id: 'o4', spec: 'D-2', wall: 'w5', offset: 3000, sill: 0, swing: 'in-right' },
      ],
      rooms: [
        { id: 'r1', no: '1', name: 'Istaba', area: 25.2, polygon: [[100, 100], [4450, 100], [4450, 5900], [100, 5900]], floor: 'F-1', drawing: 'd-plan', notes: ['Testa piezīme'] },
        { id: 'r2', no: '2', name: 'Virtuve', area: 19.4, polygon: [[4550, 100], [7900, 100], [7900, 5900], [4550, 5900]], floor: 'F-1' },
      ],
      fixtures: [{ id: 'f1', kind: 'stove', name: 'Plīts', polygon: [[7300, 300], [7800, 300], [7800, 900], [7300, 900]], height: 900 }],
    },
  ],
  roofs: [
    {
      id: 'main',
      name: 'Jumts',
      kind: 'gable',
      footprint: [[-500, -500], [8500, -500], [8500, 6500], [-500, 6500]],
      ridge: [[-500, 3000], [8500, 3000]],
      eaveZ: 2500,
      ridgeZ: 5600,
      buildup: 'R-1',
      covering: 'Testa dakstiņi',
      openings: [{ spec: 'W-1', at: [2000, 1800] }],
      chimneys: [{ at: [6000, 3400], size: [500, 500], topZ: 6200 }],
    },
  ],
  site: {
    ground: -300,
    boundary: [[-6000, -8000], [14000, -8000], [14000, 12000], [-6000, 12000]],
    paving: [{ id: 'p1', name: 'Celiņš', polygon: [[1500, 6100], [2500, 6100], [2500, 12000], [1500, 12000]], material: 'pavers' }],
    decks: [{ id: 'k1', name: 'Terase', polygon: [[8100, 1000], [11000, 1000], [11000, 5000], [8100, 5000]], z: -150, material: 'wood', railing: [[[11000, 1000], [11000, 5000]]] }],
    fences: [{ id: 'z1', name: 'Žogs', path: [[-6000, 12000], [14000, 12000]], height: 1500, material: 'metal', gates: [{ kind: 'swing', at: [2000, 12000], width: 1000 }] }],
    plants: [{ kind: 'tree', at: [[11000, 9000]], height: 5000 }],
  },
};

export const FAKE_DRAWINGS: Drawing[] = [
  { id: 'd-plan', title: 'Plāns', sheet: 'T1', kind: 'plan', rotate: 0, size: 1000, mime: 'image/jpeg' },
  { id: 'd-section', title: 'Griezums', sheet: 'T2', kind: 'section', rotate: 90, size: 1000, mime: 'image/jpeg' },
  { id: 'd-facade', title: 'Fasāde', sheet: 'T3', kind: 'facade', rotate: 0, size: 1000, mime: 'image/jpeg' },
];
