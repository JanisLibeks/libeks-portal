/**
 * House data contract for the Plāns app (no house data here — the data lives in a private repo).
 * Units: millimetres. Plan x grows from axis 1 toward the last numbered axis, y from axis A toward the last
 * lettered axis. Drawn with +x right and +y UP (non-mirrored); three.js: x → x, y → −z, z (level) → y.
 * meta.northDeg = degrees clockwise from plan +y to true north. z = level relative to ±0.000. Texts shown to the user are Latvian.
 * Keep in step with the frontend copy (frontend/src/apps/plans/schema.ts).
 */

export type Mm = number;
export type Pt = [Mm, Mm];

export interface House {
  meta: { project: string; northDeg: number; notes?: string[]; location?: { lat: number; lon: number } };
  /** House-wide look (#rrggbb). Variants change these with target "style". */
  style?: { facade?: string; roof?: string; trim?: string; plinth?: string };
  grid: { x: Record<string, Mm>; y: Record<string, Mm> };
  buildups: Record<string, Buildup>;
  specs: Record<string, OpeningSpec>;
  levels: Level[];
  roofs: Roof[];
  site?: Site;
  variants?: Variant[];
  /** finishes design variants can pick (house/materials.json in the private repo) */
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
  asBuilt?: string;
}

/** One sash / leaf of a window or door. Opening: fixed, turn (side-hung), tilt (bottom-hung), tilt-turn, pivot (roof window), door leaf. */
export interface Sash { width: Mm; opens: 'fixed' | 'turn' | 'tilt' | 'tilt-turn' | 'pivot' | 'door'; hinge?: 'left' | 'right' }

export interface OpeningSpec {
  id: string;
  kind: 'window' | 'door' | 'garage-door' | 'roof-window';
  width: Mm;
  height: Mm;
  name: string;
  count?: number;
  hinge?: 'left' | 'right';
  sashes?: Sash[];                     // left → right as seen from outside; widths sum to the width
  transom?: Mm;                        // fixed top light of this height (e.g. L-9: 505)
  glazing?: 'clear' | 'obscured';
  frame?: string;                      // as built, e.g. "PVC, balts" (drawing: "koka rāmis")
  shape?: 'rect' | 'triangle';         // triangle: right angle at the bottom, high side toward the higher end of the wall top (gable windows)
  glazed?: boolean;                    // glass door / door-window (rendered as glass with a frame)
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
  /** Openings in this level's floor slab (stairwell): the ceiling of the level below is cut there. */
  voids?: { id: string; name?: string; polygon: Pt[]; note?: string }[];
}

export interface Wall {
  id: string;
  a: Pt;
  b: Pt;
  thickness: Mm;
  buildup: string;
  exterior: boolean;
  toRoof?: boolean;                    // exterior walls rise to the roof above them unless false (one-storey bays, porches)
  glazed?: boolean;                    // glass wall in frames (e.g. an enclosed porch)
  glazedFrom?: Mm;                     // glazed wall: solid panel below this height (above the wall base)
  height?: Mm;
  heightB?: Mm;
  baseZ?: Mm;
  color?: string;                      // exterior face colour #rrggbb (overrides style.facade)
}

export interface Opening {
  id: string;
  spec: string;
  wall: string;
  offset: Mm;
  sill: Mm;
  swing?: 'in-left' | 'in-right' | 'out-left' | 'out-right' | 'slide';
  /** Wall end the door hinge is at ('a' = toward wall.a, 'b' = toward wall.b), read from the drawing's swing arc. Overrides the
   *  spec's hinge for this door; the handle and the light switch go on the other (latch) side. */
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
  wallColor?: string;                  // interior paint #rrggbb (design variants)
  floorColor?: string;                 // floor tint #rrggbb (design variants)
  photos?: string[];
  notes?: string[];
}

export interface Stair { id: string; polygon: Pt[]; from: Mm; to: Mm; steps: number; note?: string;
  /** Optional explicit tread outlines, bottom to top; tread i sits at from + (to − from)·(i+1)/steps. */
  treads?: Pt[][];
  /** Balustrade lines along the open sides (handrail 900 mm above the treads under it). */
  rails?: Pt[][];
  /** Stringer lines (plan), one per straight run; the beam slopes from the tread at its start to the tread at its end. */
  stringers?: Pt[][] }
export interface Fixture { id: string; kind: string; name: string; polygon: Pt[]; z?: Mm; height?: Mm; note?: string;
  /** What it is for the interior layers: built-ins stay with the house, furniture/appliances/electronics move. */
  category?: 'built-in' | 'furniture' | 'appliance' | 'electronics';
  /** Main colour as #rrggbb (from photos). */
  color?: string;
  /** Product page (design variants: a piece the owner wants to buy). */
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
  color?: string;                      // covering colour #rrggbb (overrides style.roof)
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

/**
 * One change on top of the as-built data. Render targets (Skati renders; 2D/3D show the colour):
 *   material:<room id>/<floor|wall|ceiling>  field "material", value = materialLibrary id or #rrggbb
 *   furniture:<fixture id>                   field "asset" | "color" | "hidden" | "yaw"
 *   kitchen                                  field "worktop" | "fronts" (library id) | "handle" | "plinth" | "worktop_mm"
 *   kitchen:<fixture id>                     field "front" (library id or #rrggbb) | "finish" (matt | gloss | wood)
 */
export interface Override { target: string; field: string; value: string | number }

/** A finish design variants can pick by id. */
export interface LibraryMaterial {
  id: string;
  kind: 'floor' | 'wall' | 'tile' | 'worktop' | 'front';
  name: string;
  swatch: string;
  render?: Record<string, string | number>;
  source: string;
  license: string;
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

// ---- suggestions, pain points, maintenance ----

/** Suggestion ("Ieteikumi"). Costs are rough EUR estimates. Repo ideas are AI/author suggestions; user and AI-proposed ones live in portal.db. */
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
  /** 'proposed' = AI proposal waiting for the owner */
  status: 'proposed' | 'idea' | 'planned' | 'done' | 'rejected';
  /** where it came from (set by the API) */
  source?: 'repo' | 'user' | 'ai';
}

/** The owner's own problem ("Manas problēmas"); only in portal.db. */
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

/** Maintenance task ("Apkope"): suggested ones from the repo (source 'ai'), own ones and AI proposals in portal.db. */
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
