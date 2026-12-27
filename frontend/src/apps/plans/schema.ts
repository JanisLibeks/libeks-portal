// House data contract for the Plāns app (types only — the house data itself lives in a private repo
// and reaches the browser through GET /api/plans/house). Keep in step with the private repo's house/schema.ts.
//
// Units: millimetres. Plan coordinates: x grows from axis 1 toward axis 9,
// y grows from axis A toward axis G. Draw with +x right and +y UP (axis G at the top) — the real,
// non-mirrored view. In three.js: x → x, y → −z, z (level) → y.
// z = level in mm relative to ±0.000 (ground floor finish).
// Text shown to the user is Latvian.

export type Mm = number;
export type Pt = [Mm, Mm];

export interface House {
  meta: {
    project: string;          // drawing set reference
    northDeg: number;         // where true north points: degrees clockwise from plan +y (toward axis G) in the +y-up view
    notes?: string[];
    location?: { lat: number; lon: number }; // for the sun position (approximate is enough)
  };
  /** House-wide look (#rrggbb). Variants change these with target "style". */
  style?: { facade?: string; roof?: string; trim?: string; plinth?: string };
  grid: { x: Record<string, Mm>; y: Record<string, Mm> }; // axis label → coordinate, e.g. x["1"]=0, y["A"]=0
  buildups: Record<string, Buildup>;   // id → layers ("AS-1" exterior wall, "J-1" roof, "G-1" floor …)
  specs: Record<string, OpeningSpec>;  // window/door schedule: "L-2", "D-5", "V-1" …
  levels: Level[];
  roofs: Roof[];
  site?: Site;
  variants?: Variant[];                // design variants; as-built is the data without overrides
  materialLibrary?: LibraryMaterial[]; // finishes variants can pick (house/materials.json)
  ideas?: Idea[];                      // from house/ideas.json (statuses: use GET /api/plans/ideas)
  maintenance?: MaintenanceTask[];     // from house/maintenance.json
}

export interface Layer { name: string; thickness?: Mm; material: string; note?: string }
export interface Buildup {
  id: string;
  name: string;                        // "Ārsiena", "1. stāva grīda (lamināts)"
  kind: 'wall' | 'floor' | 'roof' | 'ceiling' | 'foundation';
  layers: Layer[];                     // outside → inside, or top → bottom
  source?: string;                     // "TP3 griezums A-A", "Grīdas sastāvs G-1"
  drawing?: string;                    // Drawing id to open from "Skatīt rasējumā"
  asBuilt?: string;                    // note if reality differs
}

/** One sash / leaf of a window or door. Opening: fixed, turn (side-hung), tilt (bottom-hung), tilt-turn, pivot (roof window), door leaf. */
export interface Sash { width: Mm; opens: 'fixed' | 'turn' | 'tilt' | 'tilt-turn' | 'pivot' | 'door'; hinge?: 'left' | 'right' }

export interface OpeningSpec {
  id: string;
  kind: 'window' | 'door' | 'garage-door' | 'roof-window';
  width: Mm; height: Mm;
  name: string;                        // "Logs koka rāmī, stikla pakete"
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
  id: string;                          // "ground", "upper"
  name: string;                        // "1. stāvs"
  z: Mm;                               // finish floor level of the main rooms
  height: Mm;                          // default wall height (floor → ceiling / top plate)
  walls: Wall[];
  openings: Opening[];
  rooms: Room[];
  stairs?: Stair[];
  fixtures?: Fixture[];                // fireplace, boiler, sauna stove, bath, kitchen … ("what is where")
  /** Openings in this level's floor slab (stairwell): the ceiling of the level below is cut there. */
  voids?: { id: string; name?: string; polygon: Pt[]; note?: string }[];
}

export interface Wall {
  id: string;                          // "g-w-1"
  a: Pt; b: Pt;                        // centreline
  thickness: Mm;
  buildup: string;                     // Buildup id
  exterior: boolean;
  toRoof?: boolean;                    // exterior walls rise to the roof above them unless false (one-storey bays, porches)
  glazed?: boolean;                    // glass wall in frames (e.g. an enclosed porch)
  glazedFrom?: Mm;                     // glazed wall: solid panel below this height (above the wall base)
  height?: Mm;                         // override (knee walls, garage …)
  heightB?: Mm;                        // height at b if sloping (gable walls handled by roofs)
  baseZ?: Mm;                          // override base level
  color?: string;                      // exterior face colour #rrggbb (overrides style.facade)
}

export interface Opening {
  id: string;                          // "g-o-1"
  spec: string;                        // OpeningSpec id
  wall: string;                        // Wall id
  offset: Mm;                          // from wall.a to the opening's centre along the wall
  sill: Mm;                            // above level z (doors 0)
  swing?: 'in-left' | 'in-right' | 'out-left' | 'out-right' | 'slide';
  /** Wall end the door hinge is at ('a' = toward wall.a, 'b' = toward wall.b), read from the drawing's swing arc. Overrides the
   *  spec's hinge for this door; the handle and the light switch go on the other (latch) side. */
  hingeEnd?: 'a' | 'b';
}

export interface Room {
  id: string;                          // "g-1"
  no: string;                          // number on the drawing: "1"
  name: string;                        // "Halle"
  area: number;                        // m² from the drawing's room table (used by the check)
  polygon: Pt[];                       // inner clear outline
  floor: string;                       // Buildup id (G-1 …)
  z?: Mm;                              // if different from level z (garage, terrace …)
  ceiling?: Mm;                        // clear height if different
  outdoor?: boolean;                   // terraces, porch, balcony
  finishes?: { floor?: string; walls?: string; ceiling?: string };
  wallColor?: string;                  // interior paint #rrggbb (design variants)
  floorColor?: string;                 // floor tint #rrggbb (design variants)
  photos?: string[];                   // file names in pictures/
  drawing?: string;                    // Drawing id of the sheet this room is on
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
  name: string;                        // "Galvenais jumts", "Garāžas jumts", "Terases jumts"
  kind: 'gable' | 'shed' | 'flat';
  footprint: Pt[];                     // outline at eaves incl. overhang, plan coords
  ridge?: [Pt, Pt];                    // gable: ridge line in plan
  eaveZ: Mm;                           // underside at eaves
  ridgeZ?: Mm;
  buildup: string;
  covering: string;                    // as built: "Brūni viļņoti betona dakstiņi"
  openings?: { spec: string; at: Pt }[]; // roof windows (Velux) centre in plan
  chimneys?: { at: Pt; size: Pt; topZ: Mm }[];
  color?: string;                      // covering colour #rrggbb (overrides style.roof)
}

export interface Site {
  boundary?: Pt[];                     // plot outline, same coordinate system
  ground: Mm;                          // finished ground level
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
  created: string;                     // ISO date
  overrides: Override[];
  note?: string;
}

/**
 * One change on top of the as-built data, e.g. {target:"roof:main", field:"covering", value:"…"}.
 * Render targets (Skati renders; 2D/3D show the colour):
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

/** A photographed drawing sheet: GET /api/plans/drawings → { drawings: Drawing[] }; image bytes from /api/plans/drawings/:id. */
export interface Drawing {
  id: string;
  title: string;
  sheet: string;                       // sheet reference on the drawing, e.g. "TP1"
  kind: 'plan' | 'section' | 'facade' | 'site' | 'schedule' | 'buildup';
  rotate: number;                      // degrees clockwise to show the photo upright (0/90/180/270)
  size: number;                        // bytes
  mime: string;
}

/** Design variant list: GET /api/plans/variants?status= → { variants: Variant[] }. */
export interface VariantList { variants: Variant[] }

// ---------------------------------------------------------------- Ieteikumi / Problēmas / Apkope

/** Suggestion. Costs are rough EUR estimates. GET /api/plans/ideas → { ideas: Idea[] }. */
export interface Idea {
  id: string;
  title: string;
  category: 'heat' | 'design' | 'comfort' | 'maintenance';
  effort: 'easy' | 'medium' | 'big';      // easy = weekend, medium = days, big = project
  costPro: [number, number];               // EUR min–max with a contractor
  saving?: string;
  why: string;
  how: string[];
  diy?: {
    level: 'easy' | 'handy' | 'skilled' | 'pro-only'; // pro-only = don't DIY (gas, refrigerant, permits)
    cost: [number, number];                // EUR materials + tool rental
    hours: [number, number];
    tools: string[];
    steps: string[];
    safety?: string[];
  };
  painPoints?: string[];                   // PainPoint ids this idea addresses
  targets?: string[];                      // element ids to highlight in 2D/3D
  status: 'proposed' | 'idea' | 'planned' | 'done' | 'rejected'; // proposed = AI proposal waiting for the owner
  source?: 'repo' | 'user' | 'ai';
}

/** The owner's own problem. GET /api/plans/pain-points → { painPoints: PainPoint[] }. */
export interface PainPoint {
  id: string;
  title: string;
  detail?: string;
  where?: string[];                        // room / element ids
  season?: 'winter' | 'summer' | 'all';
  priority: 1 | 2 | 3;                     // 1 = most annoying
  status: 'open' | 'solved';
  created: string;
}

/** Maintenance task (suggested ones from the house data have source "ai"). */
export interface MaintenanceTask {
  id: string;
  title: string;
  area: 'heating' | 'water' | 'roof' | 'facade' | 'windows' | 'garage' | 'garden' | 'safety' | 'electric' | 'interior';
  every: number;                           // months between runs
  season?: 'spring' | 'summer' | 'autumn' | 'winter';
  who: 'diy' | 'pro';
  minutes?: number;
  costPro?: [number, number];
  steps: string[];
  targets?: string[];
  source: 'ai' | 'user';
  lastDone?: string;
}

/** GET /api/plans/maintenance → { tasks: TaskView[] } */
export interface TaskView extends MaintenanceTask {
  origin: 'repo' | 'own';                  // repo = suggested in the house data (cannot be deleted)
  status: 'active' | 'proposed' | 'rejected';
  nextDue: string | null;                  // null = never done
  due: boolean;                            // never done or due within 30 days
  overdue: boolean;
  history: { date: string; note?: string; by: string }[];
}
