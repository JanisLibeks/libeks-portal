/**
 * House data contract for the Plāns app (no house data here — the data lives in a private repo).
 * Units: millimetres. Plan x grows from axis 1 toward the last numbered axis, y from axis A toward the last
 * lettered axis; z = level relative to ±0.000. Texts shown to the user are Latvian.
 * Keep in step with the frontend copy (frontend/src/apps/plans/schema.ts).
 */

export type Mm = number;
export type Pt = [Mm, Mm];

export interface House {
  meta: { project: string; northDeg: number; notes?: string[] };
  grid: { x: Record<string, Mm>; y: Record<string, Mm> };
  buildups: Record<string, Buildup>;
  specs: Record<string, OpeningSpec>;
  levels: Level[];
  roofs: Roof[];
  site?: Site;
  variants?: Variant[];
}

export interface Layer { name: string; thickness?: Mm; material: string; note?: string }
export interface Buildup {
  id: string;
  name: string;
  kind: 'wall' | 'floor' | 'roof' | 'ceiling' | 'foundation';
  layers: Layer[];
  source?: string;
  asBuilt?: string;
}

export interface OpeningSpec {
  id: string;
  kind: 'window' | 'door' | 'garage-door' | 'roof-window';
  width: Mm;
  height: Mm;
  name: string;
  count?: number;
  hinge?: 'left' | 'right';
  note?: string;
}

export interface Level {
  id: string;
  name: string;
  z: Mm;
  height: Mm;
  walls: Wall[];
  openings: Opening[];
  rooms: Room[];
  stairs?: Stair[];
  fixtures?: Fixture[];
}

export interface Wall {
  id: string;
  a: Pt;
  b: Pt;
  thickness: Mm;
  buildup: string;
  exterior: boolean;
  height?: Mm;
  heightB?: Mm;
  baseZ?: Mm;
}

export interface Opening {
  id: string;
  spec: string;
  wall: string;
  offset: Mm;
  sill: Mm;
  swing?: 'in-left' | 'in-right' | 'out-left' | 'out-right' | 'slide';
}

export interface Room {
  id: string;
  no: string;
  name: string;
  area: number;
  polygon: Pt[];
  floor: string;
  z?: Mm;
  ceiling?: Mm;
  outdoor?: boolean;
  finishes?: { floor?: string; walls?: string; ceiling?: string };
  photos?: string[];
  notes?: string[];
}

export interface Stair { id: string; polygon: Pt[]; from: Mm; to: Mm; steps: number; note?: string }
export interface Fixture { id: string; kind: string; name: string; polygon: Pt[]; z?: Mm; height?: Mm; note?: string }

export interface Roof {
  id: string;
  name: string;
  kind: 'gable' | 'shed' | 'flat';
  footprint: Pt[];
  ridge?: [Pt, Pt];
  eaveZ: Mm;
  ridgeZ?: Mm;
  buildup: string;
  covering: string;
  openings?: { spec: string; at: Pt }[];
  chimneys?: { at: Pt; size: Pt; topZ: Mm }[];
}

export interface Site {
  boundary?: Pt[];
  ground: Mm;
  paving?: { id: string; name: string; polygon: Pt[]; material: string }[];
  decks?: { id: string; name: string; polygon: Pt[]; z: Mm; material: string; roof?: string; railing?: Pt[][] }[];
  fences?: {
    id: string;
    name: string;
    path: Pt[];
    height: Mm;
    material: string;
    gates?: { kind: 'sliding' | 'swing'; at: Pt; width: Mm }[];
  }[];
  plants?: { kind: 'tree' | 'hedge' | 'shrub'; at: Pt[]; height: Mm }[];
}

export interface Override { target: string; field: string; value: string | number }

export interface Variant {
  id: string;
  name: string;
  status: 'proposed' | 'accepted' | 'rejected';
  author: 'user' | 'ai';
  created: string;
  overrides: Override[];
  note?: string;
}
