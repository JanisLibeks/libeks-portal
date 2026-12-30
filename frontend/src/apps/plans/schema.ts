export type Mm = number;
export type Pt = [Mm, Mm];

export interface House {
  meta: {
    project: string;
    northDeg: number;
    notes?: string[];
    location?: { lat: number; lon: number };
  };
  style?: { facade?: string; roof?: string; trim?: string; plinth?: string };
  grid: { x: Record<string, Mm>; y: Record<string, Mm> };
  buildups: Record<string, Buildup>;
  specs: Record<string, OpeningSpec>;
  levels: Level[];
  roofs: Roof[];
  site?: Site;
  variants?: Variant[];
  materialLibrary?: LibraryMaterial[];
  ideas?: Idea[];
  maintenance?: MaintenanceTask[];
}

export interface Layer { name: string; thickness?: Mm; material: string; note?: string }
export interface Buildup {
  id: string;
  name: string;
  kind: 'wall' | 'floor' | 'roof' | 'ceiling' | 'foundation';
  layers: Layer[];
  source?: string;
  drawing?: string;
  asBuilt?: string;
}

export interface Sash { width: Mm; opens: 'fixed' | 'turn' | 'tilt' | 'tilt-turn' | 'pivot' | 'door'; hinge?: 'left' | 'right' }

export interface OpeningSpec {
  id: string;
  kind: 'window' | 'door' | 'garage-door' | 'roof-window';
  width: Mm; height: Mm;
  name: string;
  count?: number;
  hinge?: 'left' | 'right';
  sashes?: Sash[];
  transom?: Mm;
  glazing?: 'clear' | 'obscured';
  frame?: string;
  shape?: 'rect' | 'triangle';
  glazed?: boolean;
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
  voids?: { id: string; name?: string; polygon: Pt[]; note?: string }[];
}

export interface Wall {
  id: string;
  a: Pt; b: Pt;
  thickness: Mm;
  buildup: string;
  exterior: boolean;
  toRoof?: boolean;
  glazed?: boolean;
  glazedFrom?: Mm;
  height?: Mm;
  heightB?: Mm;
  baseZ?: Mm;
  color?: string;
}

export interface Opening {
  id: string;
  spec: string;
  wall: string;
  offset: Mm;
  sill: Mm;
  swing?: 'in-left' | 'in-right' | 'out-left' | 'out-right' | 'slide';
  hingeEnd?: 'a' | 'b';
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
  wallColor?: string;
  floorColor?: string;
  photos?: string[];
  drawing?: string;
  notes?: string[];
}

export interface Stair { id: string; polygon: Pt[]; from: Mm; to: Mm; steps: number; note?: string;
  treads?: Pt[][];
  rails?: Pt[][];
  stringers?: Pt[][] }
export interface Fixture { id: string; kind: string; name: string; polygon: Pt[]; z?: Mm; height?: Mm; note?: string;
  category?: 'built-in' | 'furniture' | 'appliance' | 'electronics';
  color?: string;
  link?: string }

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
  color?: string;
}

export interface Site {
  boundary?: Pt[];
  ground: Mm;
  paving?: { id: string; name: string; polygon: Pt[]; material: string }[];
  decks?: { id: string; name: string; polygon: Pt[]; z: Mm; material: string; roof?: string; railing?: Pt[][] }[];
  fences?: { id: string; name: string; path: Pt[]; height: Mm; material: string;
             gates?: { kind: 'sliding' | 'swing'; at: Pt; width: Mm }[] }[];
  plants?: { kind: 'tree' | 'hedge' | 'shrub'; at: Pt[]; height: Mm }[];
}

export interface Variant {
  id: string;
  name: string;
  status: 'proposed' | 'accepted' | 'rejected';
  author: 'user' | 'ai';
  created: string;
  overrides: Override[];
  note?: string;
}

export interface Override { target: string; field: string; value: string | number }

export interface LibraryMaterial {
  id: string;
  kind: 'floor' | 'wall' | 'tile' | 'worktop' | 'front';
  name: string;
  swatch: string;
  render?: Record<string, string | number>;
  source: string;
  license: string;
}

export interface Drawing {
  id: string;
  title: string;
  sheet: string;
  kind: 'plan' | 'section' | 'facade' | 'site' | 'schedule' | 'buildup';
  rotate: number;
  size: number;
  mime: string;
}

export interface VariantList { variants: Variant[] }

export interface Idea {
  id: string;
  title: string;
  category: 'heat' | 'design' | 'comfort' | 'maintenance';
  effort: 'easy' | 'medium' | 'big';
  costPro: [number, number];
  saving?: string;
  why: string;
  how: string[];
  diy?: {
    level: 'easy' | 'handy' | 'skilled' | 'pro-only';
    cost: [number, number];
    hours: [number, number];
    tools: string[];
    steps: string[];
    safety?: string[];
  };
  painPoints?: string[];
  targets?: string[];
  status: 'proposed' | 'idea' | 'planned' | 'done' | 'rejected';
  source?: 'repo' | 'user' | 'ai';
}

export interface PainPoint {
  id: string;
  title: string;
  detail?: string;
  where?: string[];
  season?: 'winter' | 'summer' | 'all';
  priority: 1 | 2 | 3;
  status: 'open' | 'solved';
  created: string;
}

export interface MaintenanceTask {
  id: string;
  title: string;
  area: 'heating' | 'water' | 'roof' | 'facade' | 'windows' | 'garage' | 'garden' | 'safety' | 'electric' | 'interior';
  every: number;
  season?: 'spring' | 'summer' | 'autumn' | 'winter';
  who: 'diy' | 'pro';
  minutes?: number;
  costPro?: [number, number];
  steps: string[];
  targets?: string[];
  source: 'ai' | 'user';
  lastDone?: string;
}

export interface TaskView extends MaintenanceTask {
  origin: 'repo' | 'own';
  status: 'active' | 'proposed' | 'rejected';
  nextDue: string | null;
  due: boolean;
  overdue: boolean;
  history: { date: string; note?: string; by: string }[];
}
