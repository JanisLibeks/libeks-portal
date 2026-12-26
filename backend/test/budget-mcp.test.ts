import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { CryptoKey } from 'jose';
import { buildApp } from '../src/app.js';
import { openDb, ensureAdmins, addUser, grantApp } from '../src/db.js';
import type { HaApi } from '../src/ha/client.js';
import type { AccessVerifier } from '../src/auth/access.js';
import { budgetTools } from '../src/apps/budget/mcp.js';
import { makeKeys, sign } from './helpers.js';

const KEY = 'budget-shared-secret-0123456789';
const MCP_AUD = 'mcp-aud';
const CAR_TOOLS = ['list_cars', 'get_last_scan', 'list_faults', 'get_live_recordings', 'get_history', 'explain_fault', 'list_service_history', 'get_service_entry', 'costs_summary', 'list_app_sessions', 'get_app_log'];
const BUDGET_TOOLS = [
  'budget_periods',
  'budget_status',
  'budget_plan_lines',
  'budget_transactions',
  'budget_goals',
  'budget_wishlist',
  'budget_proposals',
  'budget_weekly_review',
  'propose_plan_change',
];

const ha: HaApi = {
  ping: async () => 'ok',
  getStates: async () => [],
  getState: async () => null,
  callService: async () => [],
  renderTemplate: async () => '[]',
};

interface Seen {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

let privateKey: CryptoKey;
let verifier: AccessVerifier;
let upstream: http.Server;
let upstreamUrl: string;
let seen: Seen[];
/** fake budget app: path (without query) → [status, JSON body] */
let routes: Record<string, [number, unknown]>;

beforeEach(async () => {
  ({ privateKey, verifier } = await makeKeys());
  seen = [];
  routes = {};
  upstream = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      seen.push({ method: req.method!, url: req.url!, headers: req.headers, body: Buffer.concat(chunks).toString() });
      const [status, body] = routes[`${req.method} ${req.url!.split('?')[0]}`] ?? [404, { error: 'not_found', message: 'no route' }];
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    });
  });
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
  upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
});

afterEach(async () => {
  upstream.closeAllConnections();
  await new Promise<void>((r) => upstream.close(() => r()));
});

function setup(opts: { budget?: boolean; url?: string } = {}) {
  const db = openDb(':memory:');
  ensureAdmins(db, ['admin@example.com']);
  addUser(db, 'user@example.com');
  grantApp(db, 'user@example.com', 'budget');
  const budget = opts.budget === false ? undefined : { url: opts.url ?? upstreamUrl, sharedKey: KEY, connectTimeoutMs: 1000, responseTimeoutMs: 2000 };
  return buildApp({ db, verifier, ha, haEntities: [], mcpAud: MCP_AUD, version: 'test', ...(budget ? { budget } : {}) });
}

const mcpHeaders = async (email: string) => ({ 'cf-access-jwt-assertion': await sign(privateKey, { aud: MCP_AUD, email }), 'user-agent': 'claude-test' });

async function rpc(app: ReturnType<typeof setup>, method: string, params?: object, email = 'admin@example.com') {
  const res = await app.inject({ method: 'POST', url: '/mcp', headers: await mcpHeaders(email), payload: { jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) } });
  return { status: res.statusCode, body: res.json() };
}

async function call(app: ReturnType<typeof setup>, name: string, args: object = {}) {
  const r = await rpc(app, 'tools/call', { name, arguments: args });
  assert.equal(r.status, 200);
  return r.body.result as { structuredContent: Record<string, unknown>; isError: boolean; content: { text: string }[] };
}

test('MCP registry: server "libeks"; budget tools only when the budget proxy is configured', async () => {
  const withBudget = setup();
  const init = await rpc(withBudget, 'initialize', { protocolVersion: '2025-06-18' });
  assert.deepEqual(init.body.result.serverInfo.name, 'libeks');
  assert.equal(init.body.result.serverInfo.title, 'Libeks (read-only + proposals)');
  assert.match(init.body.result.instructions, /PENDING/);
  const list = (await rpc(withBudget, 'tools/list')).body.result.tools as { name: string; annotations: { readOnlyHint: boolean; destructiveHint: boolean } }[];
  assert.deepEqual(list.map((t) => t.name), [...CAR_TOOLS, ...BUDGET_TOOLS]);
  // only propose_plan_change writes, and it is not destructive
  assert.deepEqual(list.filter((t) => !t.annotations.readOnlyHint).map((t) => t.name), ['propose_plan_change']);
  assert.ok(list.every((t) => !t.annotations.destructiveHint));
  const propose = list.find((t) => t.name === 'propose_plan_change') as unknown as { description: string };
  assert.match(propose.description, /PENDING/);
  assert.match(propose.description, /changes NOTHING/);

  const without = setup({ budget: false });
  const names = ((await rpc(without, 'tools/list')).body.result.tools as { name: string }[]).map((t) => t.name);
  assert.deepEqual(names, CAR_TOOLS);
  // unknown tool there → JSON-RPC error
  assert.equal((await rpc(without, 'tools/call', { name: 'budget_status', arguments: {} })).body.error.code, -32602);
  assert.equal(seen.length, 0);
});

test('MCP budget tools: non-admins are refused before anything reaches the budget app', async () => {
  const app = setup();
  const r = await rpc(app, 'tools/call', { name: 'budget_status', arguments: {} }, 'user@example.com');
  assert.equal(r.status, 403);
  const anon = await app.inject({ method: 'POST', url: '/mcp', payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
  assert.equal(anon.statusCode, 401);
  assert.equal(seen.length, 0);
});

test('MCP budget read tools: right upstream path + query, shared key and admin identity, JSON passed through', async () => {
  const app = setup();
  routes = {
    'GET /budget/api/coach/periods': [200, { current: '2026-11', periods: [{ key: '2026-11', start: '2026-11-10', end: '2026-12-09', current: true }] }],
    'GET /budget/api/coach/status': [200, { units: 'EUR', period: { key: '2026-10' }, left: { today: 12.5 } }],
    'GET /budget/api/coach/plan-lines': [200, { lines: [{ id: 'food', name: 'Pārtika', planned: 400 }], topOverruns: [] }],
    'GET /budget/api/coach/transactions': [200, { matched: 1, items: [{ date: '2026-11-12', amount: -3.9, text: 'SHOP' }] }],
    'GET /budget/api/coach/goals': [200, { goals: [{ name: 'Buferis', target: 1000, saved: 320 }] }],
    'GET /budget/api/coach/wishlist': [200, { wishes: [{ name: 'Durvis', availableFrom: '2028-06' }] }],
    'GET /budget/api/coach/proposals': [200, { proposals: [] }],
    'GET /budget/api/coach/weekly-reviews': [200, { units: 'euros', reviews: [{ id: 1, week: '2026-W50', source: 'template', headline: 'Labi' }] }],
  };

  assert.equal((await call(app, 'budget_periods')).structuredContent['current'], '2026-11');
  const s = await call(app, 'budget_status', { period: '2026-10' });
  assert.equal(s.isError, false);
  assert.deepEqual(s.structuredContent['left'], { today: 12.5 });
  assert.match(s.content[0]!.text, /"today": 12.5/);
  assert.equal(((await call(app, 'budget_plan_lines')).structuredContent['lines'] as { name: string }[])[0]!.name, 'Pārtika');
  assert.equal((await call(app, 'budget_transactions', { line: 'Pārtika', search: 'shop', limit: 999 })).structuredContent['matched'], 1);
  await call(app, 'budget_transactions', { limit: 0 });
  assert.equal(((await call(app, 'budget_goals')).structuredContent['goals'] as unknown[]).length, 1);
  assert.equal(((await call(app, 'budget_wishlist')).structuredContent['wishes'] as { availableFrom: string }[])[0]!.availableFrom, '2028-06');
  await call(app, 'budget_proposals', { status: 'pending' });
  assert.equal(((await call(app, 'budget_weekly_review')).structuredContent['reviews'] as { week: string }[])[0]!.week, '2026-W50');
  await call(app, 'budget_weekly_review', { limit: 99 });

  const urls = seen.map((x) => `${x.method} ${x.url}`);
  assert.deepEqual(urls, [
    'GET /budget/api/coach/periods',
    'GET /budget/api/coach/status?period=2026-10',
    'GET /budget/api/coach/plan-lines',
    `GET /budget/api/coach/transactions?line=${encodeURIComponent('Pārtika')}&limit=200&search=shop`,
    'GET /budget/api/coach/transactions?limit=1',
    'GET /budget/api/coach/goals',
    'GET /budget/api/coach/wishlist',
    'GET /budget/api/coach/proposals?status=pending',
    'GET /budget/api/coach/weekly-reviews?limit=1',
    'GET /budget/api/coach/weekly-reviews?limit=10',
  ].map((u) => u.replace(/%20/g, '+')));
  for (const x of seen) {
    assert.equal(x.headers['x-budget-key'], KEY);
    assert.equal(x.headers['x-portal-user'], 'admin@example.com');
    assert.equal(x.headers['x-portal-user-agent'], 'claude-test');
    assert.equal(x.headers['cf-access-jwt-assertion'], undefined); // the Access JWT never goes to the budget app
  }
});

test('MCP propose_plan_change: forwards only the proposal fields as a POST; budget errors become isError', async () => {
  const app = setup();
  routes = { 'POST /budget/api/coach/proposals': [201, { id: 7, status: 'pending', source: 'coach', via: 'mcp' }] };
  const ok = await call(app, 'propose_plan_change', {
    title: 'Elektrum reālāk',
    reason: 'Rēķini virs plāna',
    scope: 'once',
    period: '2026-12',
    changes: [{ line: 'Elektrum', to: 490, from: 450, extra: 'x' }],
    sneaky: true,
  });
  assert.equal(ok.isError, false);
  assert.equal(ok.structuredContent['status'], 'pending');
  assert.equal(seen[0]!.method, 'POST');
  assert.equal(seen[0]!.headers['content-type'], 'application/json');
  assert.deepEqual(JSON.parse(seen[0]!.body), {
    title: 'Elektrum reālāk',
    reason: 'Rēķini virs plāna',
    scope: 'once',
    period: '2026-12',
    changes: [{ line: 'Elektrum', to: 490, from: 450 }],
  });

  routes = { 'POST /budget/api/coach/proposals': [400, { error: 'unknown_line', message: 'unknown line(s) for 2026-12: Nav. Valid lines: A, B' }] };
  const bad = await call(app, 'propose_plan_change', { title: 'X', scope: 'current', changes: [{ line: 'Nav', to: 1 }] });
  assert.equal(bad.isError, true);
  assert.deepEqual(bad.structuredContent, { error: 'unknown_line', message: 'unknown line(s) for 2026-12: Nav. Valid lines: A, B' });
});

test('MCP budget tools: upstream failures are tool errors, never protocol errors', async () => {
  const app = setup();
  routes = { 'GET /budget/api/coach/status': [500, { error: 'internal_error', message: 'internal error' }] };
  const e500 = await call(app, 'budget_status');
  assert.equal(e500.isError, true);
  assert.equal(e500.structuredContent['error'], 'internal_error');

  routes = { 'GET /budget/api/coach/status': [401, { error: 'unauthorized' }] };
  const e401 = await call(app, 'budget_status');
  assert.equal(e401.isError, true);
  assert.equal(e401.structuredContent['error'], 'budget_misconfigured');

  routes = { 'GET /budget/api/coach/status': [200, 'not json'] };
  assert.equal((await call(app, 'budget_status')).structuredContent['error'], 'budget_bad_response');

  const down = setup({ url: 'http://127.0.0.1:1' });
  const e = await call(down, 'budget_goals');
  assert.equal(e.isError, true);
  assert.equal(e.structuredContent['error'], 'budget_unavailable');
});

test('MCP budget tools: no tool runs without a calling user', async () => {
  const tools = budgetTools({ url: upstreamUrl, sharedKey: KEY });
  const status = tools.find((t) => t.name === 'budget_status')!;
  assert.deepEqual(await status.run({}, { db: openDb(':memory:'), user: null }), { error: 'forbidden', message: 'admin only' });
  assert.equal(seen.length, 0);
});
