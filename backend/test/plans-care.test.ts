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
import { mergeHouse, orderFiles } from '../src/apps/plans/merge.js';
import { addMonths } from '../src/apps/plans/care.js';
import { makeKeys, sign, API_AUD, PORTAL_AUD } from './helpers.js';

// An invented test house (not a real one): only what the suggestions / maintenance need.
const ha: HaApi = { ping: async () => 'ok', getStates: async () => [], getState: async () => null, callService: async () => [], renderTemplate: async () => '[]' };
const MCP_AUD = 'mcp-aud';
const REPO = 'me/house';

const IDEA = {
  id: 'seal', title: 'Blīves', category: 'heat', effort: 'easy', costPro: [50, 150], why: 'Vecas blīves', how: ['Nomaini'],
  diy: { level: 'easy', cost: [20, 40], hours: [2, 4], tools: ['nazis'], steps: ['Izvelc', 'Ieliec'], safety: ['Uzmanīgi'] }, status: 'idea',
};
const TASK = { id: 'gutters', title: 'Notekas', area: 'roof', every: 6, season: 'autumn', who: 'diy', steps: ['Iztīri'], source: 'ai' };
const FILES: Record<string, unknown> = {
  'house/house.json': { meta: { project: 'TEST-2', northDeg: 0 }, grid: { x: {}, y: {} }, buildups: {}, specs: {} },
  'house/ideas.json': { ideas: [IDEA] },
  'house/maintenance.json': { maintenance: [TASK] },
};
const sha = (b: string) => createHash('sha1').update(b).digest('hex');

function fakeGithub() {
  const files = new Map(Object.entries(FILES).map(([k, v]) => [k, JSON.stringify(v)]));
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const path = decodeURIComponent(String(input).replace(`https://api.github.com/repos/${REPO}/contents/`, ''));
    if (new Headers(init?.headers).get('accept') === 'application/vnd.github+json') {
      const prefix = path ? `${path}/` : '';
      const list = [...files].filter(([k]) => k.startsWith(prefix) && !k.slice(prefix.length).includes('/'))
        .map(([k, v]) => ({ name: k.slice(prefix.length), path: k, sha: sha(v), size: v.length, type: 'file' }));
      return list.length ? Response.json(list) : new Response('{}', { status: 404 });
    }
    const body = files.get(path);
    return body === undefined ? new Response('{}', { status: 404 }) : new Response(body);
  }) as typeof fetch;
}

let privateKey: CryptoKey;
let verifier: AccessVerifier;
beforeEach(async () => {
  ({ privateKey, verifier } = await makeKeys());
});

let clock = new Date('2026-06-15T10:00:00Z');
function setup() {
  clock = new Date('2026-06-15T10:00:00Z');
  const db = openDb(':memory:');
  ensureAdmins(db, ['admin@example.com']);
  addUser(db, 'owner@example.com');
  grantApp(db, 'owner@example.com', 'plans');
  addUser(db, 'viewer@example.com');
  grantApp(db, 'viewer@example.com', 'plans', 'viewer');
  const app = buildApp({
    db, verifier, ha, haEntities: [], version: 'test', mcpAud: MCP_AUD, now: () => clock,
    plansGithub: { repo: REPO, token: 'ghp_test', cacheDir: mkdtempSync(join(tmpdir(), 'plans-care-')), fetchImpl: fakeGithub() },
  });
  return { app, db };
}
type App = ReturnType<typeof setup>['app'];
const headers = async (email: string) => ({
  'cf-access-jwt-assertion': await sign(privateKey, { aud: API_AUD }),
  'x-portal-user-jwt': await sign(privateKey, { aud: PORTAL_AUD, email }),
});
const get = async (app: App, url: string, email = 'owner@example.com') => app.inject({ url, headers: await headers(email) });
const post = async (app: App, url: string, payload: object = {}, email = 'owner@example.com') =>
  app.inject({ method: 'POST', url, headers: await headers(email), payload });
async function tool(app: App, name: string, args: object = {}) {
  const res = await app.inject({
    method: 'POST', url: '/mcp',
    headers: { 'cf-access-jwt-assertion': await sign(privateKey, { aud: MCP_AUD, email: 'admin@example.com' }) },
    payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
  });
  assert.equal(res.statusCode, 200);
  return res.json().result as { structuredContent: Record<string, any>; isError: boolean };
}
const ready = async (app: App) => assert.equal((await post(app, '/api/plans/refresh', {}, 'admin@example.com')).json().sync.ok, true);

test('ideas.json and maintenance.json merge into the house', () => {
  assert.deepEqual(orderFiles(['maintenance.json', 'variants.json', 'ideas.json', 'roofs.json']), ['roofs.json', 'ideas.json', 'maintenance.json', 'variants.json']);
  const h = mergeHouse([
    { name: 'ideas.json', json: { ideas: [IDEA] } },
    { name: 'more.json', json: { ideas: [{ ...IDEA, id: 'two' }] } },
    { name: 'maintenance.json', json: { maintenance: [TASK] } },
  ]);
  assert.deepEqual(h.ideas?.map((i) => i.id), ['seal', 'two']);
  assert.equal(h.maintenance?.[0]?.every, 6);
});

test('addMonths keeps the day or clamps to month end', () => {
  assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(addMonths('2026-11-15', 6), '2027-05-15');
});

test('pain points: owner CRUD, viewer read-only, guests out', async () => {
  const { app } = setup();
  await ready(app);
  assert.equal((await post(app, '/api/plans/pain-points', { title: 'Karsti augšā' }, 'viewer@example.com')).statusCode, 403);
  assert.equal((await post(app, '/api/plans/pain-points', { title: '' })).statusCode, 400);
  assert.equal((await post(app, '/api/plans/pain-points', { title: 'x', priority: 5 })).statusCode, 400);
  const a = (await post(app, '/api/plans/pain-points', { title: 'Karsti augšā vasarā', season: 'summer', priority: 1, where: ['u-6'] })).json().painPoint;
  const b = (await post(app, '/api/plans/pain-points', { title: 'Caurvējš pie durvīm', priority: 3 })).json().painPoint;
  assert.equal(a.status, 'open');
  let list = (await get(app, '/api/plans/pain-points', 'viewer@example.com')).json().painPoints;
  assert.deepEqual(list.map((p: { id: string }) => p.id), [a.id, b.id]);
  const upd = (await post(app, `/api/plans/pain-points/${a.id}`, { title: 'Karsti augšā vasarā', priority: 1, status: 'solved' })).json().painPoint;
  assert.equal(upd.status, 'solved');
  list = (await get(app, '/api/plans/pain-points')).json().painPoints;
  assert.deepEqual(list.map((p: { id: string }) => p.id), [b.id, a.id]); // solved sink to the bottom
  assert.equal((await post(app, `/api/plans/pain-points/${b.id}/delete`)).statusCode, 200);
  assert.equal((await post(app, `/api/plans/pain-points/${b.id}/delete`)).statusCode, 404);
});

test('ideas: repo ideas with owner status, own ideas, AI proposals accepted in the app', async () => {
  const { app } = setup();
  await ready(app);
  let ideas = (await get(app, '/api/plans/ideas')).json().ideas;
  assert.deepEqual(ideas.map((i: { id: string; source: string; status: string }) => [i.id, i.source, i.status]), [['seal', 'repo', 'idea']]);
  assert.equal(ideas[0].diy.safety[0], 'Uzmanīgi');

  assert.equal((await post(app, '/api/plans/ideas/seal/status', { status: 'planned' }, 'viewer@example.com')).statusCode, 403);
  assert.equal((await post(app, '/api/plans/ideas/seal/status', { status: 'proposed' })).statusCode, 400);
  assert.equal((await post(app, '/api/plans/ideas/seal/status', { status: 'planned' })).json().idea.status, 'planned');
  assert.equal((await post(app, '/api/plans/ideas/seal/status', { status: 'done' })).json().idea.status, 'done');

  const bad = await post(app, '/api/plans/ideas', { title: 'x', category: 'heat', effort: 'easy', costPro: [100, 50], why: 'y' });
  assert.equal(bad.statusCode, 400);
  const own = (await post(app, '/api/plans/ideas', { title: 'Aizkari', category: 'comfort', effort: 'easy', costPro: [100, 300], why: 'Karsti', how: [] })).json().idea;
  assert.deepEqual([own.source, own.status], ['user', 'idea']);

  // AI: read pain points, propose an idea linked to one — proposed only
  const p = (await post(app, '/api/plans/pain-points', { title: 'Karsti augšā' })).json().painPoint;
  const pains = await tool(app, 'plans_list_pain_points');
  assert.equal(pains.structuredContent.painPoints[0].id, p.id);
  const r = await tool(app, 'plans_propose_idea', { title: 'Ārējās žalūzijas', category: 'comfort', effort: 'medium', costPro: [800, 1500], why: 'Saule', how: ['Uzstādi'], painPoints: [p.id], diy: { level: 'handy', cost: [400, 700], hours: [8, 12] } });
  assert.equal(r.isError, false);
  const ai = r.structuredContent.idea;
  assert.deepEqual([ai.source, ai.status, ai.painPoints[0]], ['ai', 'proposed', p.id]);
  assert.equal((await tool(app, 'plans_propose_idea', { title: 'x', category: 'heat', effort: 'easy', costPro: [-1, 2], why: 'y' })).isError, true);
  assert.equal((await tool(app, 'plans_list_ideas', { status: 'proposed' })).structuredContent.ideas.length, 1);

  assert.equal((await post(app, `/api/plans/ideas/${ai.id}/status`, { status: 'idea' })).json().idea.status, 'idea');
  ideas = (await get(app, '/api/plans/ideas')).json().ideas;
  assert.deepEqual(ideas.map((i: { id: string }) => i.id), ['seal', ai.id, own.id]);
  assert.equal(ideas[0].status, 'done');
});

test('maintenance: due dates, done log, own tasks, AI proposals', async () => {
  const { app } = setup();
  await ready(app);
  let tasks = (await get(app, '/api/plans/maintenance')).json().tasks;
  assert.equal(tasks.length, 1);
  assert.deepEqual([tasks[0].origin, tasks[0].status, tasks[0].nextDue, tasks[0].due, tasks[0].overdue], ['repo', 'active', null, true, false]);

  assert.equal((await post(app, '/api/plans/maintenance/gutters/done', {}, 'viewer@example.com')).statusCode, 403);
  assert.equal((await post(app, '/api/plans/maintenance/gutters/done', { date: '2026-06-16' })).statusCode, 400); // future
  assert.equal((await post(app, '/api/plans/maintenance/gutters/done', { date: '2026-02-30' })).statusCode, 400);
  let t = (await post(app, '/api/plans/maintenance/gutters/done', { date: '2025-11-01', note: 'Pilnas ar lapām' })).json().task;
  assert.deepEqual([t.lastDone, t.nextDue, t.due, t.overdue], ['2025-11-01', '2026-05-01', true, true]);
  t = (await post(app, '/api/plans/maintenance/gutters/done', {})).json().task;
  assert.deepEqual([t.lastDone, t.nextDue, t.due, t.overdue, t.history.length, t.history[1].note], ['2026-06-15', '2026-12-15', false, false, 2, 'Pilnas ar lapām']);

  const own = (await post(app, '/api/plans/maintenance', { title: 'Saunas krāsns', area: 'interior', every: 12 })).json().task;
  assert.deepEqual([own.origin, own.status, own.source, own.who], ['own', 'active', 'user', 'diy']);
  assert.equal((await post(app, '/api/plans/maintenance', { title: 'x', area: 'moon', every: 12 })).statusCode, 400);

  const r = await tool(app, 'plans_propose_maintenance_task', { title: 'CO detektors', area: 'safety', every: 6, who: 'diy', steps: ['Testa poga'] });
  const ai = r.structuredContent.task;
  assert.deepEqual([ai.status, ai.source, ai.due], ['proposed', 'ai', false]);
  assert.equal((await post(app, `/api/plans/maintenance/${ai.id}/done`)).statusCode, 409);
  assert.equal((await post(app, `/api/plans/maintenance/${ai.id}/accept`)).json().task.status, 'active');
  assert.equal((await post(app, `/api/plans/maintenance/${ai.id}/accept`)).statusCode, 409);

  const due = (await tool(app, 'plans_list_maintenance', { dueOnly: true })).structuredContent.tasks;
  assert.deepEqual(due.map((x: { id: string }) => x.id).sort(), [own.id, ai.id].sort());

  assert.equal((await post(app, '/api/plans/maintenance/gutters/delete')).statusCode, 409);
  assert.equal((await post(app, `/api/plans/maintenance/${own.id}/delete`)).statusCode, 200);
  tasks = (await get(app, '/api/plans/maintenance')).json().tasks;
  assert.equal(tasks.length, 2);
});

test('AI has no tools to edit pain points or mark tasks done', async () => {
  const { app } = setup();
  const res = await app.inject({
    method: 'POST', url: '/mcp',
    headers: { 'cf-access-jwt-assertion': await sign(privateKey, { aud: MCP_AUD, email: 'admin@example.com' }) },
    payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
  });
  const names: string[] = res.json().result.tools.map((t: { name: string }) => t.name);
  for (const n of ['plans_list_ideas', 'plans_list_pain_points', 'plans_list_maintenance', 'plans_propose_idea', 'plans_propose_maintenance_task']) assert.ok(names.includes(n), n);
  assert.ok(!names.some((n) => /pain.*(create|update|delete)|done|status/.test(n)));
});
