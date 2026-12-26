import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CryptoKey } from 'jose';
import { buildApp } from '../src/app.js';
import { openDb, ensureAdmins, addUser, grantApp } from '../src/db.js';
import type { HaApi } from '../src/ha/client.js';
import type { AccessVerifier } from '../src/auth/access.js';
import { parseManifest } from '../src/apps/plans/panoramas.js';
import { renderHash, renderOverrides } from '../src/apps/plans/renders.js';
import { makeKeys, sign, API_AUD, PORTAL_AUD } from './helpers.js';

// An invented test house and invented panoramas (not a real one).
const ha: HaApi = {
  ping: async () => 'ok',
  getStates: async () => [],
  getState: async () => null,
  callService: async () => [],
  renderTemplate: async () => '[]',
};
const REPO = 'me/house';
const set = (dir: string) => ({
  exposure: 0.5,
  rgbmRange: 16,
  width: 4096,
  files: { beauty: `${dir}/pano-4k.webp`, light: `${dir}/light-2k.png`, mask: `${dir}/mask-2k.png` },
  surfaces: [{ index: 1, slot: 'r-1/wall/w-1', surface: 'wall', albedo: '#e3e4df', label: 'Ziemeļu siena' }],
});
const MANIFEST = {
  start: 'k-1',
  renderVersion: 'abc123',
  swatches: [{ name: 'Balta', hex: '#f4f3ee' }, { name: 'bad', hex: 'red' }],
  views: [
    { id: 'k-1', name: 'Virtuve', short: 'Virtuve', room: 'r-1', at: [1500, 2000], floor: 0, eye: 1600, yaw: 0, links: ['k-2', 'nope'], ...set('views/k-1'), variants: { evening: set('views/k-1/evening') } },
    { id: 'k-2', name: 'Priekštelpa', room: 'r-2', at: [4500, 2000], links: ['k-1'], ...set('views/k-2'), variants: {} },
  ],
};
const FILES: Record<string, string | Buffer> = {
  'house/house.json': JSON.stringify({ meta: { project: 'TEST-1', northDeg: 0 }, grid: { x: {}, y: {} }, buildups: {}, specs: {} }),
  'house/ground.json': JSON.stringify({ id: 'ground', name: '1. stāvs', z: 0, height: 2700, walls: [], openings: [], rooms: [] }),
  'house/materials.json': JSON.stringify({ materialLibrary: [{ id: 'floor-oak', kind: 'floor', name: 'Ozols', swatch: '#9c7550', source: 'x', license: 'CC0 1.0' }] }),
  'house/variants.json': JSON.stringify([
    { id: 'v-oak', name: 'Ozola grīda', status: 'proposed', author: 'ai', created: '2026-12-01', overrides: [{ target: 'material:r-1/floor', field: 'material', value: 'floor-oak' }] },
    { id: 'v-warm', name: 'Siltāk', status: 'proposed', author: 'ai', created: '2026-12-01', overrides: [{ target: 'buildup:AS-1', field: 'addOutside', value: 100 }] },
  ]),
  'panoramas/data.json': JSON.stringify(MANIFEST),
  'panoramas/views/k-1/pano-4k.webp': Buffer.from('webp-k1'),
  'panoramas/views/k-1/light-2k.png': Buffer.from('png-light'),
  'panoramas/views/k-1/mask-2k.png': Buffer.from('png-mask'),
  'panoramas/views/k-1/evening/pano-4k.webp': Buffer.from('webp-k1-evening'),
  'panoramas/views/k-2/pano-4k.webp': Buffer.from('webp-k2'),
  // k-2 light/mask missing: those keys are dropped, the view stays
};
const sha = (b: string | Buffer) => createHash('sha1').update(b).digest('hex');

function fakeGithub() {
  const files = new Map(Object.entries(FILES));
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const path = decodeURIComponent(url.replace(`https://api.github.com/repos/${REPO}/contents/`, ''));
    if (new Headers(init?.headers).get('accept') === 'application/vnd.github+json') {
      const prefix = path ? `${path}/` : '';
      const list = [...files]
        .filter(([k]) => k.startsWith(prefix) && !k.slice(prefix.length).includes('/'))
        .map(([k, v]) => ({ name: k.slice(prefix.length), path: k, sha: sha(v), size: v.length, type: 'file' }));
      return list.length ? Response.json(list) : new Response('{}', { status: 404 });
    }
    const body = files.get(path);
    return body === undefined ? new Response('{}', { status: 404 }) : new Response(body, { status: 200 });
  }) as typeof fetch;
  return { files, fetchImpl };
}

let privateKey: CryptoKey;
let verifier: AccessVerifier;
beforeEach(async () => {
  ({ privateKey, verifier } = await makeKeys());
});

function setup() {
  const gh = fakeGithub();
  const cacheDir = mkdtempSync(join(tmpdir(), 'skati-test-'));
  const db = openDb(':memory:');
  ensureAdmins(db, ['admin@example.com']);
  addUser(db, 'viewer@example.com');
  grantApp(db, 'viewer@example.com', 'plans', 'viewer');
  let t = Date.parse('2026-12-27T10:00:00Z');
  const clock = { advance: (ms: number) => (t += ms) };
  const app = buildApp({
    db,
    verifier,
    ha,
    haEntities: [],
    version: 'test',
    now: () => new Date(t),
    plansGithub: { repo: REPO, token: 'ghp_test', cacheDir, fetchImpl: gh.fetchImpl },
  });
  return { app, db, gh, clock };
}
type App = ReturnType<typeof setup>['app'];
const userHeaders = async (email: string) => ({
  'cf-access-jwt-assertion': await sign(privateKey, { aud: API_AUD }),
  'x-portal-user-jwt': await sign(privateKey, { aud: PORTAL_AUD, email }),
});
const get = async (app: App, url: string, email = 'admin@example.com') => app.inject({ url, headers: await userHeaders(email) });
const post = async (app: App, url: string, payload: object = {}, email = 'admin@example.com') =>
  app.inject({ method: 'POST', url, headers: await userHeaders(email), payload });
const worker = async (app: App, token: string | null, url: string, payload?: object | Buffer, service = true) =>
  app.inject({
    method: 'POST',
    url,
    headers: {
      ...(service ? { 'cf-access-jwt-assertion': await sign(privateKey, { aud: API_AUD }) } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(Buffer.isBuffer(payload) ? { 'content-type': 'application/octet-stream' } : {}),
    },
    ...(payload ? { payload } : {}),
  });

test('panoramas sync from the repo; manifest paths become cached names; files served', async () => {
  const { app } = setup();
  const r = await post(app, '/api/plans/refresh');
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().sync.ok, true, JSON.stringify(r.json()));
  assert.equal(r.json().sync.panoramas, 2);

  const p = (await get(app, '/api/plans/panoramas', 'viewer@example.com')).json();
  const k1 = p.manifest.views.find((v: { id: string }) => v.id === 'k-1');
  const k2 = p.manifest.views.find((v: { id: string }) => v.id === 'k-2');
  assert.deepEqual(k1.links, ['k-2']);
  assert.equal(k1.files.beauty, `${sha(FILES['panoramas/views/k-1/pano-4k.webp']!)}.webp`);
  assert.ok(k1.variants.evening.files.beauty);
  assert.deepEqual(Object.keys(k2.files), ['beauty']);
  assert.deepEqual(p.manifest.swatches, [{ name: 'Balta', hex: '#f4f3ee' }]);
  assert.equal(p.worker.online, false);

  const img = await get(app, `/api/plans/pano/${k1.files.beauty}`, 'viewer@example.com');
  assert.equal(img.statusCode, 200);
  assert.equal(img.headers['content-type'], 'image/webp');
  assert.match(String(img.headers['cache-control']), /private.*immutable/);
  assert.equal(img.body, 'webp-k1');
  assert.equal((await get(app, '/api/plans/pano/..%2Fsecret.webp')).statusCode, 404);
  assert.equal((await get(app, `/api/plans/pano/${'0'.repeat(40)}.webp`)).statusCode, 404);

  // the material library arrives with the house
  const h = (await get(app, '/api/plans/house')).json();
  assert.equal(h.materialLibrary[0].id, 'floor-oak');
});

test('render queue: cache by hash, roles, worker auth, upload and done', async () => {
  const { app, clock } = setup();
  await post(app, '/api/plans/refresh');

  // viewers may look, not queue; nothing to render for a build-up-only variant
  assert.equal((await post(app, '/api/plans/renders', { view: 'k-1', time: 'day', variant: 'v-oak' }, 'viewer@example.com')).statusCode, 403);
  assert.equal((await post(app, '/api/plans/renders', { view: 'k-1', time: 'day', variant: 'v-warm' })).json().error, 'nothing_to_render');
  assert.equal((await post(app, '/api/plans/renders', { view: 'x-9', time: 'day', variant: 'v-oak' })).json().error, 'bad_view');
  assert.equal((await post(app, '/api/plans/renders', { view: 'k-1', time: 'noon', variant: 'v-oak' })).json().error, 'bad_time');

  const a = await post(app, '/api/plans/renders', { view: 'k-1', time: 'day', variant: 'v-oak' });
  assert.equal(a.statusCode, 201);
  const job = a.json().job;
  assert.equal(job.status, 'queued');
  assert.equal(a.json().worker.online, false);
  const again = await post(app, '/api/plans/renders', { view: 'k-1', time: 'day', variant: 'v-oak' });
  assert.equal(again.statusCode, 200);
  assert.equal(again.json().job.id, job.id);

  // worker: no service JWT / no token / wrong token
  assert.equal((await worker(app, 'rw_x'.padEnd(30, 'x'), '/api/plans/worker/poll', {}, false)).statusCode, 401);
  assert.equal((await worker(app, null, '/api/plans/worker/poll', {})).statusCode, 401);
  assert.equal((await post(app, '/api/plans/render-worker/token', {}, 'viewer@example.com')).statusCode, 403);
  const token = (await post(app, '/api/plans/render-worker/token')).json().token as string;
  assert.match(token, /^rw_/);
  assert.equal((await worker(app, token + 'x', '/api/plans/worker/poll', {})).statusCode, 401);

  const polled = await worker(app, token, '/api/plans/worker/poll', {});
  assert.equal(polled.statusCode, 200);
  const wj = polled.json().job;
  assert.equal(wj.id, job.id);
  assert.equal(wj.view, 'k-1');
  assert.deepEqual(wj.overrides, [{ target: 'material:r-1/floor', field: 'material', value: 'floor-oak' }]);
  assert.equal((await worker(app, token, '/api/plans/worker/poll', {})).json().job, null);
  assert.equal((await get(app, '/api/plans/renders?variant=v-oak')).json().worker.online, true);

  // done without the beauty file is refused; bad names refused
  assert.equal((await worker(app, token, `/api/plans/worker/jobs/${job.id}/done`, { ok: true })).json().error, 'missing_files');
  assert.equal((await worker(app, token, `/api/plans/worker/jobs/${job.id}/files/evil.html`, Buffer.from('x'))).statusCode, 409);
  assert.equal((await worker(app, token, `/api/plans/worker/jobs/${job.id}/files/pano.webp`, Buffer.from('rendered'))).statusCode, 200);
  assert.equal((await worker(app, token, `/api/plans/worker/jobs/${job.id}/files/mask.png`, Buffer.from('m'))).statusCode, 200);
  const done = await worker(app, token, `/api/plans/worker/jobs/${job.id}/done`, {
    ok: true,
    set: { exposure: 1, rgbmRange: 16, width: 4096, surfaces: [{ index: 1, slot: 's', surface: 'wall', albedo: '#ffffff', label: 'Siena' }, { index: 999 }] },
  });
  assert.equal(done.statusCode, 200);
  assert.equal(done.json().job.status, 'done');
  assert.equal(done.json().job.set.surfaces.length, 1);

  const list = (await get(app, '/api/plans/renders?variant=v-oak', 'viewer@example.com')).json();
  assert.equal(list.jobs.length, 1);
  assert.equal(list.jobs[0].files.beauty, `/api/plans/renders/${job.id}/pano.webp`);
  const img = await get(app, list.jobs[0].files.beauty, 'viewer@example.com');
  assert.equal(img.statusCode, 200);
  assert.equal(img.body, 'rendered');

  // the cache: same inputs give the done job back
  assert.equal((await post(app, '/api/plans/renders', { view: 'k-1', time: 'day', variant: 'v-oak' })).json().job.status, 'done');

  // PC silent for longer than the online window
  clock.advance(5 * 60_000);
  assert.equal((await get(app, '/api/plans/renders')).json().worker.online, false);
});

test('a failed job is queued again on the next request; stale running jobs go back to the queue', async () => {
  const { app, clock } = setup();
  await post(app, '/api/plans/refresh');
  const token = (await post(app, '/api/plans/render-worker/token')).json().token as string;
  const job = (await post(app, '/api/plans/renders', { view: 'k-2', time: 'day', variant: 'v-oak' })).json().job;
  await worker(app, token, '/api/plans/worker/poll', {});
  const failed = await worker(app, token, `/api/plans/worker/jobs/${job.id}/done`, { ok: false, error: 'blender crashed' });
  assert.equal(failed.json().job.status, 'failed');
  assert.equal(failed.json().job.error, 'blender crashed');
  const again = await post(app, '/api/plans/renders', { view: 'k-2', time: 'day', variant: 'v-oak' });
  assert.equal(again.statusCode, 201);
  assert.equal(again.json().job.id, job.id);
  assert.equal(again.json().job.status, 'queued');
  assert.equal((await worker(app, token, '/api/plans/worker/poll', {})).json().job.id, job.id);
  clock.advance(4 * 60 * 60_000);
  assert.equal((await worker(app, token, '/api/plans/worker/poll', {})).json().job.id, job.id);
});

test('renderOverrides keeps render targets and maps room/fixture colours; hash depends on inputs', () => {
  const out = renderOverrides([
    { target: 'buildup:AS-1', field: 'addOutside', value: 100 },
    { target: 'material:r-1/wall', field: 'material', value: 'tile-white' },
    { target: 'room:r-2', field: 'wallColor', value: '#b9c4ab' },
    { target: 'room:r-2', field: 'wallColor', value: 'blue' },
    { target: 'fixture:f-1', field: 'color', value: '#333333' },
    { target: 'fixture:f-2', field: 'remove', value: 1 },
    { target: 'kitchen', field: 'worktop', value: 'worktop-oak' },
    { target: 'kitchen:i-1', field: 'front', value: '#ffffff' },
  ]);
  assert.deepEqual(out, [
    { target: 'material:r-1/wall', field: 'material', value: 'tile-white' },
    { target: 'material:r-2/wall', field: 'material', value: '#b9c4ab' },
    { target: 'furniture:f-1', field: 'color', value: '#333333' },
    { target: 'furniture:f-2', field: 'hidden', value: 1 },
    { target: 'kitchen', field: 'worktop', value: 'worktop-oak' },
    { target: 'kitchen:i-1', field: 'front', value: '#ffffff' },
  ]);
  assert.notEqual(renderHash('a', 'day', out, 'v1'), renderHash('a', 'evening', out, 'v1'));
  assert.notEqual(renderHash('a', 'day', out, 'v1'), renderHash('a', 'day', out, 'v2'));
  assert.throws(() => parseManifest({ views: [{ id: 'Bad Id', at: [0, 0], files: { beauty: 'views/x/a.webp' } }] }), /bad_panoramas/);
  assert.throws(() => parseManifest({ views: [{ id: 'a', at: [0, 0], files: { beauty: '../../etc/passwd.webp' } }] }), /bad_panoramas/);
});
