import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CryptoKey } from 'jose';
import { buildApp } from '../src/app.js';
import { openDb, ensureAdmins, addUser, grantApp } from '../src/db.js';
import type { HaApi } from '../src/ha/client.js';
import type { AccessVerifier } from '../src/auth/access.js';
import { mergeHouse } from '../src/apps/plans/merge.js';
import { fixturePlacement } from '../src/apps/plans/mcp.js';
import { parseDrawings } from '../src/apps/plans/sync.js';
import { makeKeys, sign, API_AUD, PORTAL_AUD } from './helpers.js';

// An invented test house (not a real one).
const ha: HaApi = {
  ping: async () => 'ok',
  getStates: async () => [],
  getState: async () => null,
  callService: async () => [],
  renderTemplate: async () => '[]',
};
const MCP_AUD = 'mcp-aud';
const REPO = 'me/house';

const FILES: Record<string, unknown> = {
  'house/house.json': {
    meta: { project: 'TEST-1', northDeg: 30 },
    grid: { x: { '1': 0, '2': 6000 }, y: { A: 0, B: 4000 } },
    buildups: {
      'AS-1': { id: 'AS-1', name: 'Ārsiena', kind: 'wall', layers: [{ name: 'Apšuvums', thickness: 20, material: 'koks' }, { name: 'Siltumizolācija', thickness: 150, material: 'akmens vate' }] },
      'G-1': { id: 'G-1', name: 'Grīda', kind: 'floor', layers: [{ name: 'Flīzes', thickness: 8, material: 'keramika' }] },
      'J-1': { id: 'J-1', name: 'Jumts', kind: 'roof', layers: [{ name: 'Dakstiņi', material: 'betons' }] },
    },
    specs: {
      'L-1': { id: 'L-1', kind: 'window', width: 900, height: 1200, name: 'Logs koka rāmī' },
      'D-1': { id: 'D-1', kind: 'door', width: 900, height: 2100, name: 'Ārdurvis' },
    },
  },
  'house/ground.json': {
    id: 'ground', name: '1. stāvs', z: 0, height: 2700,
    walls: [
      { id: 'w-1', a: [0, 0], b: [6000, 0], thickness: 200, buildup: 'AS-1', exterior: true },
      { id: 'w-2', a: [6000, 0], b: [6000, 4000], thickness: 200, buildup: 'AS-1', exterior: true },
    ],
    openings: [{ id: 'o-1', spec: 'L-1', wall: 'w-1', offset: 2000, sill: 800 }],
    rooms: [
      { id: 'r-1', no: '1', name: 'Virtuve', area: 12.5, polygon: [[100, 100], [3000, 100], [3000, 3900], [100, 3900]], floor: 'G-1' },
      { id: 'r-2', no: '2', name: 'Pirts priekštelpa', area: 6, polygon: [[3000, 100], [5900, 100], [5900, 3900], [3000, 3900]], floor: 'G-1' },
    ],
    fixtures: [{ id: 'f-1', kind: 'boiler', name: 'Gāzes katls', polygon: [[200, 200], [600, 200], [600, 500], [200, 500]] }],
  },
  // same level split across two files: arrays are appended
  'house/stairs.json': { id: 'ground', walls: [], stairs: [{ id: 's-1', polygon: [[4000, 1000], [5000, 1000], [5000, 3000], [4000, 3000]], from: 0, to: 3000, steps: 16 }] },
  'house/roofs.json': { roofs: [{ id: 'roof-main', name: 'Galvenais jumts', kind: 'gable', footprint: [[-500, -500], [6500, -500], [6500, 4500], [-500, 4500]], ridge: [[3000, -500], [3000, 4500]], eaveZ: 2700, ridgeZ: 6000, buildup: 'J-1', covering: 'Brūni betona dakstiņi' }] },
  'house/site.json': { site: { ground: -500, fences: [{ id: 'fence-1', name: 'Žogs', path: [[-3000, -3000], [9000, -3000]], height: 1600, material: 'metāls' }] } },
  'house/variants.json': [{ id: 'v-repo', name: 'No repo', status: 'accepted', author: 'user', created: '2026-01-01', overrides: [] }],
  'house/drawings.json': [
    { id: 'plan-1', title: '1. stāva plāns', sheet: 'TP1', file: 'pics/plan 1.jpg', kind: 'plan', rotate: 90 },
    { id: 'gone', title: 'Nav failā', file: 'pics/none.png', kind: 'facade' },
  ],
  'house/README.md': '# not json',
};
const IMAGE = Buffer.from('fake-jpeg-bytes');

const sha = (b: string | Buffer) => createHash('sha1').update(b).digest('hex');

function fakeGithub() {
  const files = new Map<string, string | Buffer>(Object.entries(FILES).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  files.set('pics/plan 1.jpg', IMAGE);
  const calls: { url: string; auth: string | null }[] = [];
  let status = 200;
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, auth: new Headers(init?.headers).get('authorization') });
    if (status !== 200) return new Response('{}', { status });
    const path = decodeURIComponent(url.replace(`https://api.github.com/repos/${REPO}/contents/`, ''));
    const accept = new Headers(init?.headers).get('accept');
    if (accept === 'application/vnd.github+json') {
      const prefix = path ? `${path}/` : '';
      const list = [...files]
        .filter(([k]) => k.startsWith(prefix) && !k.slice(prefix.length).includes('/'))
        .map(([k, v]) => ({ name: k.slice(prefix.length), path: k, sha: sha(v), size: v.length, type: 'file' }));
      if (list.length === 0) return new Response('{}', { status: 404 });
      return Response.json(list);
    }
    const body = files.get(path);
    if (body === undefined) return new Response('{}', { status: 404 });
    return new Response(body, { status: 200 });
  }) as typeof fetch;
  return { files, calls, fetchImpl, setStatus: (s: number) => (status = s) };
}

let privateKey: CryptoKey;
let verifier: AccessVerifier;
beforeEach(async () => {
  ({ privateKey, verifier } = await makeKeys());
});

function setup(opts: { configured?: boolean } = {}) {
  const gh = fakeGithub();
  const cacheDir = mkdtempSync(join(tmpdir(), 'plans-test-'));
  const db = openDb(':memory:');
  ensureAdmins(db, ['admin@example.com']);
  addUser(db, 'owner@example.com');
  grantApp(db, 'owner@example.com', 'plans');
  addUser(db, 'viewer@example.com');
  grantApp(db, 'viewer@example.com', 'plans', 'viewer');
  addUser(db, 'other@example.com');
  grantApp(db, 'other@example.com', 'ha');
  const app = buildApp({
    db,
    verifier,
    ha,
    haEntities: [],
    version: 'test',
    mcpAud: MCP_AUD,
    ...(opts.configured === false ? {} : { plansGithub: { repo: REPO, token: 'ghp_test', cacheDir, fetchImpl: gh.fetchImpl } }),
  });
  return { app, db, gh, cacheDir };
}

const headers = async (email: string) => ({
  'cf-access-jwt-assertion': await sign(privateKey, { aud: API_AUD }),
  'x-portal-user-jwt': await sign(privateKey, { aud: PORTAL_AUD, email }),
});
type App = ReturnType<typeof setup>['app'];
const get = async (app: App, url: string, email = 'admin@example.com', extra: Record<string, string> = {}) =>
  app.inject({ url, headers: { ...(await headers(email)), ...extra } });
const post = async (app: App, url: string, payload: object = {}, email = 'admin@example.com') =>
  app.inject({ method: 'POST', url, headers: await headers(email), payload });
const refresh = (app: App) => post(app, '/api/plans/refresh');

async function rpc(app: App, method: string, params?: object, email = 'admin@example.com') {
  const res = await app.inject({
    method: 'POST',
    url: '/mcp',
    headers: { 'cf-access-jwt-assertion': await sign(privateKey, { aud: MCP_AUD, email }) },
    payload: { jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) },
  });
  return { status: res.statusCode, body: res.json() };
}
async function tool(app: App, name: string, args: object = {}) {
  const r = await rpc(app, 'tools/call', { name, arguments: args });
  assert.equal(r.status, 200);
  return r.body.result as { structuredContent: Record<string, any>; isError: boolean };
}

test('app shows up only when configured; admins and granted users only', async () => {
  const off = setup({ configured: false });
  const meOff = (await get(off.app, '/api/me')).json();
  assert.ok(!meOff.apps.some((a: { id: string }) => a.id === 'plans'));
  assert.equal((await get(off.app, '/api/plans/house')).statusCode, 404);

  const { app } = setup();
  const me = (await get(app, '/api/me', 'owner@example.com')).json();
  assert.deepEqual(me.apps.map((a: { id: string }) => a.id), ['plans']);
  assert.equal((await get(app, '/api/plans/house', 'other@example.com')).statusCode, 403);
  assert.equal((await get(app, '/api/plans/house', 'owner@example.com')).json().error, 'no_house');
  // refresh is admin only
  assert.equal((await post(app, '/api/plans/refresh', {}, 'owner@example.com')).statusCode, 403);
});

test('sync merges house/*.json into one house; drawings cached and served', async () => {
  const { app, gh, cacheDir } = setup();
  const s = (await refresh(app)).json().sync;
  assert.equal(s.ok, true, s.error);
  assert.deepEqual([s.houseUpdated, s.drawings, s.downloaded, s.missing], [true, 1, 1, 1]);
  assert.ok(gh.calls.every((c) => c.auth === 'Bearer ghp_test' && c.url.startsWith(`https://api.github.com/repos/${REPO}/contents/`)));

  const house = (await get(app, '/api/plans/house', 'owner@example.com')).json();
  assert.equal(house.meta.project, 'TEST-1');
  assert.deepEqual(Object.keys(house.buildups), ['AS-1', 'G-1', 'J-1']);
  assert.equal(house.levels.length, 1);
  assert.equal(house.levels[0].walls.length, 2);
  assert.equal(house.levels[0].stairs.length, 1);
  assert.equal(house.roofs[0].covering, 'Brūni betona dakstiņi');
  assert.equal(house.site.fences[0].height, 1600);
  assert.deepEqual(house.variants.map((v: { id: string }) => v.id), ['v-repo']);
  assert.equal(house.drawings, undefined);

  const list = (await get(app, '/api/plans/drawings', 'owner@example.com')).json();
  assert.deepEqual(list.drawings, [{ id: 'plan-1', title: '1. stāva plāns', sheet: 'TP1', kind: 'plan', rotate: 90, size: IMAGE.length, mime: 'image/jpeg' }]);
  const img = await get(app, '/api/plans/drawings/plan-1', 'owner@example.com');
  assert.equal(img.statusCode, 200);
  assert.equal(img.headers['content-type'], 'image/jpeg');
  assert.equal(img.headers['cache-control'], 'private, max-age=86400');
  assert.deepEqual(img.rawPayload, IMAGE);
  const again = await get(app, '/api/plans/drawings/plan-1', 'owner@example.com', { 'if-none-match': String(img.headers['etag']) });
  assert.equal(again.statusCode, 304);
  assert.equal((await get(app, '/api/plans/drawings/gone', 'owner@example.com')).statusCode, 404);
  assert.equal((await get(app, '/api/plans/drawings/plan-1', 'other@example.com')).statusCode, 403);
  assert.equal(readdirSync(join(cacheDir, 'drawings')).length, 1);
});

test('second sync downloads nothing unchanged; a new image replaces the cached one; bad JSON keeps the house', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { app, gh, cacheDir } = setup();
  await refresh(app);
  t.mock.timers.tick(60_000);
  const before = gh.calls.length;
  const s2 = (await refresh(app)).json().sync;
  assert.deepEqual([s2.houseUpdated, s2.downloaded], [false, 0]);
  // only listings (house/ + pics/) and the small drawings.json
  assert.ok(gh.calls.slice(before).every((c) => !c.url.includes('plan%201.jpg') && !c.url.includes('ground.json')));

  gh.files.set('pics/plan 1.jpg', Buffer.from('new-bytes'));
  t.mock.timers.tick(60_000);
  const s3 = (await refresh(app)).json().sync;
  assert.equal(s3.downloaded, 1);
  assert.equal(readdirSync(join(cacheDir, 'drawings')).length, 1);
  assert.equal((await get(app, '/api/plans/drawings/plan-1')).body, 'new-bytes');

  gh.files.set('house/ground.json', '{ broken');
  t.mock.timers.tick(60_000);
  const s4 = (await refresh(app)).json().sync;
  assert.equal(s4.ok, false);
  assert.equal(s4.error, 'bad_json:ground.json');
  assert.equal((await get(app, '/api/plans/house')).json().levels[0].walls.length, 2);

  gh.setStatus(401);
  t.mock.timers.tick(60_000);
  assert.equal((await refresh(app)).json().sync.error, 'github_bad_token');
});

test('variants: owners create and decide; viewers only look; decided ones stay decided', async () => {
  const { app } = setup();
  await refresh(app);
  const bad = await post(app, '/api/plans/variants', { name: '', overrides: [] }, 'owner@example.com');
  assert.equal(bad.statusCode, 400);
  assert.equal((await post(app, '/api/plans/variants', { name: 'x', overrides: [{ target: 'a', field: 'b', value: {} }] }, 'owner@example.com')).statusCode, 400);
  assert.equal((await post(app, '/api/plans/variants', { name: 'x', overrides: [] }, 'viewer@example.com')).statusCode, 403);

  const created = await post(app, '/api/plans/variants', { name: 'Pelēka fasāde', overrides: [{ target: 'wall:w-1', field: 'color', value: '#888' }], note: 'tests' }, 'owner@example.com');
  assert.equal(created.statusCode, 201);
  const v = created.json().variant;
  assert.equal(v.status, 'proposed');
  assert.equal(v.author, 'user');
  assert.equal(v.createdBy, 'owner@example.com');

  assert.equal((await post(app, `/api/plans/variants/${v.id}/accept`, {}, 'viewer@example.com')).statusCode, 403);
  const ok = await post(app, `/api/plans/variants/${v.id}/accept`, {}, 'owner@example.com');
  assert.equal(ok.json().variant.status, 'accepted');
  assert.equal((await post(app, `/api/plans/variants/${v.id}/reject`, {}, 'owner@example.com')).statusCode, 409);
  assert.equal((await post(app, '/api/plans/variants/v-nope/reject', {}, 'owner@example.com')).statusCode, 404);

  const list = (await get(app, '/api/plans/variants?status=accepted', 'viewer@example.com')).json();
  assert.deepEqual(list.variants.map((x: { id: string }) => x.id), [v.id]);
  assert.equal((await get(app, '/api/plans/variants?status=nope')).statusCode, 400);
  // the house includes repo variants first, then stored ones, without emails
  const house = (await get(app, '/api/plans/house')).json();
  assert.deepEqual(house.variants.map((x: { id: string }) => x.id), ['v-repo', v.id]);
  assert.equal(house.variants[1].createdBy, undefined);
});

test('MCP plans tools: listed only when configured; find, room, element, propose', async () => {
  const off = setup({ configured: false });
  const offNames = ((await rpc(off.app, 'tools/list')).body.result.tools as { name: string }[]).map((t) => t.name);
  assert.ok(!offNames.some((n) => n.startsWith('plans_')));

  const { app } = setup();
  const list = (await rpc(app, 'tools/list')).body.result.tools as { name: string; annotations: { readOnlyHint: boolean; destructiveHint: boolean } }[];
  const plans = list.filter((t) => t.name.startsWith('plans_'));
  assert.deepEqual(plans.map((t) => t.name), ['plans_list_rooms', 'plans_get_room', 'plans_get_element', 'plans_find', 'plans_list_variants', 'plans_list_materials', 'plans_propose_variant', 'plans_list_ideas', 'plans_list_pain_points', 'plans_list_maintenance', 'plans_propose_idea', 'plans_propose_maintenance_task']);
  assert.deepEqual(plans.filter((t) => !t.annotations.readOnlyHint).map((t) => t.name), ['plans_propose_variant', 'plans_propose_idea', 'plans_propose_maintenance_task']);
  assert.ok(plans.every((t) => !t.annotations.destructiveHint));
  assert.match((await rpc(app, 'initialize', {})).body.result.instructions, /PROPOSED/);

  // before the first sync
  assert.equal((await tool(app, 'plans_list_rooms')).structuredContent.error, 'no_house');
  await refresh(app);

  const rooms = (await tool(app, 'plans_list_rooms')).structuredContent;
  assert.deepEqual(rooms.levels[0].rooms.map((r: { id: string }) => r.id), ['r-1', 'r-2']);

  const found = (await tool(app, 'plans_find', { query: 'PRIEKSTELPA' })).structuredContent;
  assert.deepEqual(found.hits, [{ type: 'room', id: 'r-2', name: 'Pirts priekštelpa', level: 'ground' }]);
  const boiler = (await tool(app, 'plans_find', { query: 'katls' })).structuredContent;
  assert.deepEqual(boiler.hits.map((h: { id: string }) => h.id), ['f-1']);
  assert.deepEqual((await tool(app, 'plans_find', { query: 'akmens vate' })).structuredContent.hits.map((h: { id: string }) => h.id), ['AS-1']);

  const room = (await tool(app, 'plans_get_room', { id: 'r-1' })).structuredContent;
  assert.equal(room.floorBuildup.id, 'G-1');
  assert.deepEqual(room.fixtures.map((f: { id: string }) => f.id), ['f-1']);
  const room2 = (await tool(app, 'plans_get_room', { id: 'r-2' })).structuredContent;
  assert.deepEqual(room2.stairs.map((s: { id: string }) => s.id), ['s-1']);
  assert.equal((await tool(app, 'plans_get_room', { id: 'nope' })).isError, true);

  const wall = (await tool(app, 'plans_get_element', { id: 'w-1' })).structuredContent;
  assert.equal(wall.type, 'wall');
  assert.equal(wall.buildup.layers.length, 2);
  assert.equal(wall.openings[0].spec.id, 'L-1');
  assert.equal((await tool(app, 'plans_get_element', { id: 'roof-main' })).structuredContent.buildup.id, 'J-1');
  assert.equal((await tool(app, 'plans_get_element', { id: 'fence-1' })).structuredContent.type, 'fences');

  const proposed = await tool(app, 'plans_propose_variant', { name: 'Zaļš jumts', overrides: [{ target: 'roof:roof-main', field: 'covering', value: 'zaļš' }] });
  assert.equal(proposed.isError, false);
  assert.equal(proposed.structuredContent.variant.status, 'proposed');
  assert.equal(proposed.structuredContent.variant.author, 'ai');
  assert.equal((await tool(app, 'plans_propose_variant', { name: 'x', overrides: 'nope' })).isError, true);
  // the as-built house is unchanged
  assert.equal((await tool(app, 'plans_get_element', { id: 'roof-main' })).structuredContent.roof.covering, 'Brūni betona dakstiņi');
  const vs = (await tool(app, 'plans_list_variants', { status: 'proposed' })).structuredContent.variants;
  assert.deepEqual(vs.map((v: { name: string }) => v.name), ['Zaļš jumts']);

  // non-admins never reach the tools
  assert.equal((await rpc(app, 'tools/list', undefined, 'owner@example.com')).status, 403);
});

test('merge and drawings.json validation', () => {
  const h = mergeHouse([
    { name: 'house.json', json: { grid: { x: { '1': 0 }, y: {} }, levels: [{ id: 'l', name: 'L', z: 0, height: 1, walls: [{ id: 'a' }], openings: [], rooms: [] }] } },
    { name: 'more.json', json: { grid: { x: { '2': 5 } }, levels: [{ id: 'l', walls: [{ id: 'b' }] }] } },
  ]);
  assert.deepEqual(h.grid.x, { '1': 0, '2': 5 });
  assert.deepEqual(h.levels[0]!.walls.map((w) => w.id), ['a', 'b']);
  assert.throws(() => mergeHouse([{ name: 'x.json', json: 5 }]), /bad_file:x.json/);
  assert.throws(() => mergeHouse([{ name: 'x.json', json: { levels: [{ walls: [] }] } }]), /bad_level/);

  assert.throws(() => parseDrawings([{ id: 'a', title: 't', file: '../secret.jpg', kind: 'plan' }]), /bad_drawings/);
  assert.throws(() => parseDrawings([{ id: 'a', title: 't', file: 'x.exe', kind: 'plan' }]), /bad_drawings/);
  assert.throws(() => parseDrawings([{ id: 'a', title: 't', file: 'a.jpg', kind: 'plan', rotate: 45 }]), /bad_drawings/);
  assert.throws(() => parseDrawings([{ id: 'a', title: 't', file: 'a.jpg', kind: 'plan' }, { id: 'a', title: 't', file: 'b.jpg', kind: 'plan' }]), /bad_drawings/);
  assert.deepEqual(parseDrawings([{ id: 'a', title: 't', file: 'a.JPG', kind: 'site' }]), [{ id: 'a', title: 't', sheet: '', file: 'a.JPG', kind: 'site', rotate: 0 }]);
});

test('fixturePlacement gives centre, size and direction of a furniture outline', () => {
  assert.deepEqual(fixturePlacement([[1000, 1000], [3000, 1000], [3000, 1900], [1000, 1900]]), { centre: [2000, 1450], width: 2000, depth: 900, turn: 0 });
  const turned = fixturePlacement([[0, 0], [0, 2000], [-900, 2000], [-900, 0]]);
  assert.equal(turned.width, 2000);
  assert.equal(turned.depth, 900);
  assert.equal(turned.turn, 90);
});
