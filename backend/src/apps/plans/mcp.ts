import type { DatabaseSync } from 'node:sqlite';
import type { McpTool, ToolAnnotations } from '../../mcp/server.js';
import { cleanVariantInput, createVariant, listVariants, loadHouse, publicVariant } from './store.js';
import type { House, Level, Pt } from './types.js';
import { cleanIdeaInput, cleanTaskInput, createIdea, createTask, listIdeas, listMaintenance, listPainPoints } from './care.js';

/**
 * MCP tools for Plāns (the house as built). Read-only, except plans_propose_variant, which only creates a
 * PROPOSED design variant the user accepts or rejects in the app. The as-built house is never changed.
 */

export const PLANS_INSTRUCTIONS =
  'Libeks Plāns (the house as built): rooms, walls, windows/doors, roofs, layer build-ups and the site, from the ' +
  'architecture drawings plus as-built notes. Units: millimetres; areas m²; z = level relative to ±0.000 (ground ' +
  'floor finish). Start with plans_list_rooms or plans_find ("what is where"), then plans_get_room / ' +
  'plans_get_element. Design ideas go through plans_propose_variant: it creates a PROPOSED variant (a list of ' +
  'overrides) that the user accepts or rejects in the Plāns app; say so and never claim the house was changed. ' +
  'Suggestions: plans_list_ideas (costs are rough EUR estimates, pro and DIY), plans_list_pain_points (the owner\'s own ' +
  'problems — read only), plans_list_maintenance (with due dates). New ideas and maintenance tasks go through ' +
  'plans_propose_idea / plans_propose_maintenance_task: PROPOSED only, the owner accepts them in the app. You cannot ' +
  'edit pain points, change statuses or mark anything done.';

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
  {
    name: 'plans_list_ideas',
    title: 'Improvement ideas',
    description:
      'Suggestions for the house (heat efficiency, design, comfort, maintenance): title, why (from the house data), how, ' +
      'costPro [min,max] EUR with a contractor, diy {level easy/handy/skilled/pro-only, cost, hours, tools, steps, safety}, ' +
      'linked painPoints, status (proposed/idea/planned/done/rejected) and source (repo/user/ai). Costs are rough estimates.',
    inputSchema: {
      type: 'object',
      properties: { status: { type: 'string', enum: ['proposed', 'idea', 'planned', 'done', 'rejected'] }, category: { type: 'string', enum: ['heat', 'design', 'comfort', 'maintenance'] } },
      additionalProperties: false,
    },
    run: (a, ctx) => ({
      ideas: listIdeas(ctx.db).filter((i) => (a['status'] === undefined || i.status === a['status']) && (a['category'] === undefined || i.category === a['category'])),
    }),
  },
  {
    name: 'plans_list_pain_points',
    title: "Owner's pain points",
    description: "The owner's own problems with the house (title, detail, where = room/element ids, season, priority 1 = most annoying, open/solved). Read only — use them to suggest ideas with plans_propose_idea.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: (_a, ctx) => ({ painPoints: listPainPoints(ctx.db) }),
  },
  {
    name: 'plans_list_maintenance',
    title: 'Maintenance list',
    description:
      'Maintenance tasks: suggested (origin repo) and own/proposed (origin own); every = months between runs, season, who diy/pro, ' +
      'steps, lastDone, nextDue, due (within 30 days or never done), overdue, history of done dates.',
    inputSchema: { type: 'object', properties: { dueOnly: { type: 'boolean' } }, additionalProperties: false },
    run: (a, ctx) => {
      const now = ctx.now?.() ?? new Date();
      const tasks = listMaintenance(ctx.db, now);
      return { today: now.toISOString().slice(0, 10), tasks: a['dueOnly'] === true ? tasks.filter((t) => t.due) : tasks };
    },
  },
  {
    name: 'plans_propose_idea',
    title: 'Propose an improvement idea',
    description:
      'Creates a PROPOSED idea (status "proposed", source "ai") the owner accepts or rejects in the Plāns app; nothing else changes. ' +
      'Fields: title, category heat/design/comfort/maintenance, effort easy/medium/big, costPro [min,max] EUR, why, how[], optional saving, ' +
      'diy {level easy/handy/skilled/pro-only, cost [min,max], hours [min,max], tools[], steps[], safety[]} (use pro-only for gas, ' +
      'refrigerant, grid connection, permits), painPoints[] (ids from plans_list_pain_points), targets[] (element ids). Give realistic Latvian prices.',
    annotations: PROPOSE,
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 120 },
        category: { type: 'string', enum: ['heat', 'design', 'comfort', 'maintenance'] },
        effort: { type: 'string', enum: ['easy', 'medium', 'big'] },
        costPro: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
        saving: { type: 'string', maxLength: 300 },
        why: { type: 'string', minLength: 1, maxLength: 3000 },
        how: { type: 'array', items: { type: 'string' }, maxItems: 30 },
        diy: {
          type: 'object',
          properties: {
            level: { type: 'string', enum: ['easy', 'handy', 'skilled', 'pro-only'] },
            cost: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
            hours: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
            tools: { type: 'array', items: { type: 'string' } },
            steps: { type: 'array', items: { type: 'string' } },
            safety: { type: 'array', items: { type: 'string' } },
          },
          required: ['level', 'cost', 'hours'],
        },
        painPoints: { type: 'array', items: { type: 'string' } },
        targets: { type: 'array', items: { type: 'string' } },
      },
      required: ['title', 'category', 'effort', 'costPro', 'why'],
      additionalProperties: false,
    },
    run: (a, ctx) => {
      if (!ctx.user) return { error: 'forbidden', message: 'admin only' };
      const input = cleanIdeaInput(a);
      if (!input) return { error: 'bad_idea', message: 'Check the fields: ranges are [min,max] with 0 ≤ min ≤ max; texts not empty.' };
      const i = createIdea(ctx.db, input, 'ai', ctx.user.email, (ctx.now?.() ?? new Date()).toISOString());
      if (i === 'too_many') return { error: 'too_many', message: 'Too many ideas stored.' };
      return { idea: i, message: 'Proposed. The owner accepts or rejects it in the Plāns app.' };
    },
  },
  {
    name: 'plans_propose_maintenance_task',
    title: 'Propose a maintenance task',
    description:
      'Creates a PROPOSED maintenance task the owner accepts or rejects in the Plāns app. Fields: title, area ' +
      '(heating/water/roof/facade/windows/garage/garden/safety/electric/interior), every (months, 1–240), optional season ' +
      'spring/summer/autumn/winter, who diy/pro, minutes, costPro [min,max] EUR, steps[], targets[]. You cannot mark tasks done.',
    annotations: PROPOSE,
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 120 },
        area: { type: 'string', enum: ['heating', 'water', 'roof', 'facade', 'windows', 'garage', 'garden', 'safety', 'electric', 'interior'] },
        every: { type: 'integer', minimum: 1, maximum: 240 },
        season: { type: 'string', enum: ['spring', 'summer', 'autumn', 'winter'] },
        who: { type: 'string', enum: ['diy', 'pro'] },
        minutes: { type: 'integer', minimum: 0 },
        costPro: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
        steps: { type: 'array', items: { type: 'string' }, maxItems: 30 },
        targets: { type: 'array', items: { type: 'string' } },
      },
      required: ['title', 'area', 'every'],
      additionalProperties: false,
    },
    run: (a, ctx) => {
      if (!ctx.user) return { error: 'forbidden', message: 'admin only' };
      const input = cleanTaskInput(a);
      if (!input) return { error: 'bad_task', message: 'Check the fields: every is whole months 1–240; texts not empty.' };
      const t = createTask(ctx.db, input, 'ai', ctx.user.email, ctx.now?.() ?? new Date());
      if (t === 'too_many') return { error: 'too_many', message: 'Too many tasks stored.' };
      return { task: t, message: 'Proposed. The owner accepts or rejects it in the Plāns app.' };
    },
  },
];
