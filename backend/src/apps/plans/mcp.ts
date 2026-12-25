import type { DatabaseSync } from 'node:sqlite';
import type { McpTool, ToolAnnotations } from '../../mcp/server.js';
import { cleanVariantInput, createVariant, listVariants, loadHouse, publicVariant } from './store.js';
import type { House, Level, Pt } from './types.js';

/**
 * MCP tools for Plāns (the house as built). Read-only, except plans_propose_variant, which only creates a
 * PROPOSED design variant the user accepts or rejects in the app. The as-built house is never changed.
 */

export const PLANS_INSTRUCTIONS =
  'Libeks Plāns (the house as built): rooms, walls, windows/doors, roofs, layer build-ups and the site, from the ' +
  'architecture drawings plus as-built notes. Units: millimetres; areas m²; z = level relative to ±0.000 (ground ' +
  'floor finish). Start with plans_list_rooms or plans_find ("what is where"), then plans_get_room / ' +
  'plans_get_element. Design ideas go through plans_propose_variant: it creates a PROPOSED variant (a list of ' +
  'overrides) that the user accepts or rejects in the Plāns app; say so and never claim the house was changed.';

const PROPOSE: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const NO_HOUSE = { error: 'no_house', message: 'No house data synced yet.' };
const MAX_HITS = 40;

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

function inside(p: Pt, poly: Pt[]): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!;
    const [xj, yj] = poly[j]!;
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}
const centre = (poly: Pt[]): Pt => [poly.reduce((s, p) => s + p[0], 0) / poly.length, poly.reduce((s, p) => s + p[1], 0) / poly.length];

function house(db: DatabaseSync): House | null {
  return loadHouse(db)?.house ?? null;
}

const levelRef = (l: Level) => ({ id: l.id, name: l.name, z: l.z });

/** Finds any element by id, with the things it refers to resolved. */
export function findElement(h: House, id: string): Record<string, unknown> | null {
  if (h.buildups[id]) return { type: 'buildup', buildup: h.buildups[id] };
  if (h.specs[id]) return { type: 'spec', spec: h.specs[id] };
  for (const l of h.levels) {
    const room = l.rooms.find((r) => r.id === id);
    if (room) return { type: 'room', level: levelRef(l), room, floorBuildup: h.buildups[room.floor] ?? null };
    const wall = l.walls.find((w) => w.id === id);
    if (wall)
      return {
        type: 'wall',
        level: levelRef(l),
        wall,
        buildup: h.buildups[wall.buildup] ?? null,
        openings: l.openings.filter((o) => o.wall === id).map((o) => ({ ...o, spec: h.specs[o.spec] ?? o.spec })),
      };
    const op = l.openings.find((o) => o.id === id);
    if (op) return { type: 'opening', level: levelRef(l), opening: op, spec: h.specs[op.spec] ?? null, wall: l.walls.find((w) => w.id === op.wall) ?? null };
    const stair = l.stairs?.find((s) => s.id === id);
    if (stair) return { type: 'stair', level: levelRef(l), stair };
    const fx = l.fixtures?.find((f) => f.id === id);
    if (fx) return { type: 'fixture', level: levelRef(l), fixture: fx };
  }
  const roof = h.roofs.find((r) => r.id === id);
  if (roof) return { type: 'roof', roof, buildup: h.buildups[roof.buildup] ?? null };
  for (const k of ['paving', 'decks', 'fences'] as const) {
    const item = (h.site?.[k] as { id: string }[] | undefined)?.find((x) => x.id === id);
    if (item) return { type: k, item };
  }
  return null;
}

/** Plain text search over names, notes, materials and ids. */
export function search(h: House, query: string): { type: string; id: string; name: string; level?: string }[] {
  const q = fold(query.trim());
  if (!q) return [];
  const hits: { type: string; id: string; name: string; level?: string }[] = [];
  const add = (type: string, id: string, name: string, texts: (string | undefined)[], level?: string) => {
    if (hits.length < MAX_HITS && texts.some((t) => t && fold(t).includes(q))) hits.push({ type, id, name, ...(level ? { level } : {}) });
  };
  for (const l of h.levels) {
    for (const r of l.rooms) add('room', r.id, r.name, [r.id, r.name, r.no, ...(r.notes ?? []), r.finishes?.floor, r.finishes?.walls, r.finishes?.ceiling], l.id);
    for (const f of l.fixtures ?? []) add('fixture', f.id, f.name, [f.id, f.name, f.kind, f.note], l.id);
    for (const s of l.stairs ?? []) add('stair', s.id, 'Kāpnes', [s.id, 'kāpnes stairs', s.note], l.id);
    for (const o of l.openings) {
      const spec = h.specs[o.spec];
      add('opening', o.id, spec ? `${spec.id} ${spec.name}` : o.spec, [o.id, o.spec, spec?.name, spec?.note], l.id);
    }
  }
  for (const b of Object.values(h.buildups)) add('buildup', b.id, b.name, [b.id, b.name, b.asBuilt, ...b.layers.flatMap((x) => [x.name, x.material, x.note])]);
  for (const s of Object.values(h.specs)) add('spec', s.id, s.name, [s.id, s.name, s.note]);
  for (const r of h.roofs) add('roof', r.id, r.name, [r.id, r.name, r.covering]);
  for (const k of ['paving', 'decks', 'fences'] as const) {
    for (const x of (h.site?.[k] ?? []) as { id: string; name: string; material: string }[]) add(k, x.id, x.name, [x.id, x.name, x.material]);
  }
  return hits;
}

const ID = { type: 'string', minLength: 1, maxLength: 120 };

export const PLANS_TOOLS: McpTool[] = [
  {
    name: 'plans_list_rooms',
    title: 'House rooms',
    description: 'All rooms per level (as built): id, number on the drawing, name, area m², floor build-up id, outdoor flag. Also the level heights.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: (_a, ctx) => {
      const h = house(ctx.db);
      if (!h) return NO_HOUSE;
      return {
        project: h.meta.project,
        levels: h.levels.map((l) => ({
          ...levelRef(l),
          height: l.height,
          rooms: l.rooms.map((r) => ({ id: r.id, no: r.no, name: r.name, area: r.area, floor: r.floor, ...(r.outdoor ? { outdoor: true } : {}) })),
        })),
      };
    },
  },
  {
    name: 'plans_get_room',
    title: 'Room details',
    description: 'One room by id (from plans_list_rooms): outline, finishes, notes, photos, its floor build-up (layers), and the fixtures and stairs inside it.',
    inputSchema: { type: 'object', properties: { id: ID }, required: ['id'], additionalProperties: false },
    run: (a, ctx) => {
      const h = house(ctx.db);
      if (!h) return NO_HOUSE;
      for (const l of h.levels) {
        const room = l.rooms.find((r) => r.id === a['id']);
        if (!room) continue;
        const within = <T extends { polygon: Pt[] }>(xs: T[] | undefined) => (xs ?? []).filter((x) => x.polygon.length > 0 && inside(centre(x.polygon), room.polygon));
        return { level: levelRef(l), room, floorBuildup: h.buildups[room.floor] ?? null, fixtures: within(l.fixtures), stairs: within(l.stairs) };
      }
      return { error: 'not_found', message: `No room "${String(a['id'])}". Use plans_list_rooms.` };
    },
  },
  {
    name: 'plans_get_element',
    title: 'Element details',
    description: 'Any element by id — wall (with its layer build-up and openings), window/door opening (with its schedule entry), roof, build-up, schedule spec (L-1, D-5 …), stair, fixture, room, paving, deck or fence.',
    inputSchema: { type: 'object', properties: { id: ID }, required: ['id'], additionalProperties: false },
    run: (a, ctx) => {
      const h = house(ctx.db);
      if (!h) return NO_HOUSE;
      return findElement(h, String(a['id'])) ?? { error: 'not_found', message: `No element "${String(a['id'])}". Try plans_find.` };
    },
  },
  {
    name: 'plans_find',
    title: 'What is where',
    description: 'Text search (case and diacritics ignored) over rooms, fixtures (boiler, fireplace, sauna …), windows/doors, build-up layers and materials, roofs and the site. Returns ids for plans_get_element / plans_get_room.',
    inputSchema: { type: 'object', properties: { query: { type: 'string', minLength: 1, maxLength: 100 } }, required: ['query'], additionalProperties: false },
    run: (a, ctx) => {
      const h = house(ctx.db);
      if (!h) return NO_HOUSE;
      return { hits: search(h, typeof a['query'] === 'string' ? a['query'] : '') };
    },
  },
  {
    name: 'plans_list_variants',
    title: 'Design variants',
    description: 'Design variants (newest first): name, status proposed/accepted/rejected, author user/ai, overrides on top of the as-built house.',
    inputSchema: { type: 'object', properties: { status: { type: 'string', enum: ['proposed', 'accepted', 'rejected'] } }, additionalProperties: false },
    run: (a, ctx) => {
      const s = a['status'];
      const status = s === 'proposed' || s === 'accepted' || s === 'rejected' ? s : undefined;
      return { variants: listVariants(ctx.db, status).map(publicVariant) };
    },
  },
  {
    name: 'plans_propose_variant',
    title: 'Propose a design variant',
    description:
      'Creates a PROPOSED design variant: a name, optional note and a list of overrides {target, field, value}, ' +
      'e.g. {target:"roof:main", field:"covering", value:"…"} or {target:"room:g-3", field:"finishes.floor", value:"…"}. ' +
      'It changes NOTHING in the house: the user accepts or rejects it in the Plāns app, and the as-built model is never changed.',
    annotations: PROPOSE,
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 80 },
        note: { type: 'string', maxLength: 2000 },
        overrides: {
          type: 'array',
          maxItems: 200,
          items: {
            type: 'object',
            properties: { target: { type: 'string' }, field: { type: 'string' }, value: { type: ['string', 'number'] } },
            required: ['target', 'field', 'value'],
            additionalProperties: false,
          },
        },
      },
      required: ['name', 'overrides'],
      additionalProperties: false,
    },
    run: (a, ctx) => {
      if (!ctx.user) return { error: 'forbidden', message: 'admin only' };
      const input = cleanVariantInput(a);
      if (!input) return { error: 'bad_variant', message: 'name 1–80 chars; overrides ≤ 200 of {target ≤120, field ≤80, value string ≤1000 or number}; note ≤ 2000.' };
      const v = createVariant(ctx.db, input, 'ai', ctx.user.email, new Date().toISOString());
      if (v === 'too_many') return { error: 'too_many', message: 'Too many variants stored.' };
      return { variant: publicVariant(v), message: 'Proposed. The user accepts or rejects it in the Plāns app; nothing has changed yet.' };
    },
  },
];
