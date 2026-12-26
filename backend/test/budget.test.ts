import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { CryptoKey } from 'jose';
import { buildApp } from '../src/app.js';
import { openDb, ensureAdmins, addUser, grantApp } from '../src/db.js';
import { createGuest } from '../src/guests/store.js';
import type { HaApi } from '../src/ha/client.js';
import type { AccessVerifier } from '../src/auth/access.js';
import { budgetTarget } from '../src/apps/budget/proxy.js';
import { defaultBudgetUrl, DEFAULT_BUDGET_URL } from '../src/settings.js';
import { makeKeys, sign, API_AUD, PORTAL_AUD } from './helpers.js';

const KEY = 'budget-shared-secret-0123456789';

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
let respond: (req: http.IncomingMessage, res: http.ServerResponse) => void;

beforeEach(async () => {
  ({ privateKey, verifier } = await makeKeys());
  seen = [];
  respond = (_req, res) => {
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': "default-src 'self'",
      'cache-control': 'no-cache',
      'set-cookie': 'leak=1',
      'x-internal': 'secret',
    });
    res.end('<!doctype html><p>budget</p>');
  };
  upstream = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      seen.push({ method: req.method!, url: req.url!, headers: req.headers, body: Buffer.concat(chunks).toString() });
      respond(req, res);
    });
  });
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
  upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
});

afterEach(async () => {
  upstream.closeAllConnections();
  await new Promise<void>((r) => upstream.close(() => r()));
});

function setup(opts: { url?: string; key?: string; kiosk?: boolean } = {}) {
  const db = openDb(':memory:');
  ensureAdmins(db, ['admin@example.com']);
  addUser(db, 'user@example.com');
  grantApp(db, 'user@example.com', 'budget');
  addUser(db, 'haonly@example.com');
  grantApp(db, 'haonly@example.com', 'ha');
  const now = new Date();
  createGuest(
    db,
    {
      email: 'guest@example.com',
      name: 'Viesis',
      createdBy: 'admin@example.com',
      validFrom: new Date(now.getTime() - 60_000),
      validUntil: new Date(now.getTime() + 3600_000),
      needsApprovalSecure: true,
      entities: [],
    },
    now,
  );
  const app = buildApp({
    db,
    verifier,
    ha,
    haEntities: [],
    version: 'test',
    budget: { url: opts.url ?? upstreamUrl, sharedKey: opts.key ?? KEY, connectTimeoutMs: 1000, responseTimeoutMs: 1000 },
  });
  return { app, db };
}

async function auth(email: string) {
  return {
    'cf-access-jwt-assertion': await sign(privateKey, { aud: API_AUD }),
    'x-portal-user-jwt': await sign(privateKey, { aud: PORTAL_AUD, email }),
  };
}

test('401 without Access tokens; upstream never called', async () => {
  const { app } = setup();
  const res = await app.inject({ url: '/budget/' });
  assert.equal(res.statusCode, 401);
  const res2 = await app.inject({ url: '/budget/', headers: { 'x-portal-user-jwt': await sign(privateKey, { aud: PORTAL_AUD, email: 'admin@example.com' }) } });
  assert.equal(res2.statusCode, 401, 'service token is required too');
  assert.equal(seen.length, 0);
});

test('guests are blocked', async () => {
  const { app } = setup();
  const res = await app.inject({ url: '/budget/', headers: await auth('guest@example.com') });
  assert.equal(res.statusCode, 403);
  assert.equal(seen.length, 0);
});

test('users without the budget permission are blocked (HTML page for navigations)', async () => {
  const { app } = setup();
  const res = await app.inject({ url: '/budget/api/summary', headers: await auth('haonly@example.com') });
  assert.equal(res.statusCode, 403);
  assert.deepEqual(res.json(), { error: 'forbidden' });
  const nav = await app.inject({ url: '/budget/', headers: { ...(await auth('haonly@example.com')), accept: 'text/html,*/*' } });
  assert.equal(nav.statusCode, 403);
  assert.match(nav.headers['content-type'] as string, /text\/html/);
  assert.equal(seen.length, 0);
});

test('permitted user: response streamed back with the budget CSP and cache headers, nothing else', async () => {
  const { app } = setup();
  const res = await app.inject({ url: '/budget/', headers: await auth('user@example.com') });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body, '<!doctype html><p>budget</p>');
  assert.equal(res.headers['content-security-policy'], "default-src 'self'");
  assert.equal(res.headers['cache-control'], 'no-cache');
  assert.match(res.headers['content-type'] as string, /text\/html/);
  assert.equal(res.headers['set-cookie'], undefined);
  assert.equal(res.headers['x-internal'], undefined);
});

test('admins are allowed without an explicit grant; the kill switch does not apply', async () => {
  const db = openDb(':memory:');
  ensureAdmins(db, ['admin@example.com']);
  const app = buildApp({
    db,
    verifier,
    ha,
    haEntities: [],
    killSwitchEntity: 'input_boolean.portal_remote_access',
    version: 'test',
    budget: { url: upstreamUrl, sharedKey: KEY },
  });
  const res = await app.inject({ url: '/budget/', headers: await auth('admin@example.com') });
  assert.equal(res.statusCode, 200);
});

test('injects X-Budget-Key and X-Portal-* headers; client-supplied ones are dropped', async () => {
  const { app } = setup();
  const res = await app.inject({
    url: '/budget/api/items?month=2026-12&q=%C4%81',
    headers: {
      ...(await auth('user@example.com')),
      'x-budget-key': 'forged',
      'x-portal-user': 'admin@example.com',
      'x-portal-user-agent': 'forged-ua',
      'user-agent': 'Mozilla/5.0 Test',
      'x-portal-client-ip': '203.0.113.7',
      'x-forwarded-for': '198.51.100.1, 10.0.0.1',
      cookie: 'CF_Authorization=abc',
      authorization: 'Bearer forged',
      accept: 'application/json',
    },
  });
  assert.equal(res.statusCode, 200);
  const h = seen[0]!.headers;
  assert.equal(seen[0]!.url, '/budget/api/items?month=2026-12&q=%C4%81');
  assert.equal(h['x-budget-key'], KEY);
  assert.equal(h['x-portal-user'], 'user@example.com');
  assert.equal(h['x-portal-user-agent'], 'Mozilla/5.0 Test');
  assert.equal(h['x-portal-client-ip'], '203.0.113.7');
  assert.equal(h['accept'], 'application/json');
  for (const name of ['cookie', 'authorization', 'x-portal-user-jwt', 'cf-access-jwt-assertion', 'x-forwarded-for']) {
    assert.equal(h[name], undefined, `${name} must not be forwarded`);
  }
});

test('client IP falls back to the first X-Forwarded-For hop', async () => {
  const { app } = setup();
  await app.inject({ url: '/budget/', headers: { ...(await auth('user@example.com')), 'x-forwarded-for': '198.51.100.1, 10.0.0.1' } });
  assert.equal(seen[0]!.headers['x-portal-client-ip'], '198.51.100.1');
});

test('POST JSON body is forwarded as-is; > 1 MB is rejected', async () => {
  const { app } = setup();
  respond = (_req, res) => {
    res.writeHead(201, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
  };
  const res = await app.inject({
    method: 'POST',
    url: '/budget/api/items',
    headers: { ...(await auth('user@example.com')), 'content-type': 'application/json' },
    payload: '{"amount":12.5,"note":"x"}',
  });
  assert.equal(res.statusCode, 201);
  assert.deepEqual(res.json(), { ok: true });
  assert.equal(seen[0]!.method, 'POST');
  assert.equal(seen[0]!.body, '{"amount":12.5,"note":"x"}');
  assert.equal(seen[0]!.headers['content-type'], 'application/json');

  const big = await app.inject({
    method: 'POST',
    url: '/budget/api/items',
    headers: { ...(await auth('user@example.com')), 'content-type': 'application/json' },
    payload: JSON.stringify({ x: 'a'.repeat(1024 * 1024) }),
  });
  assert.equal(big.statusCode, 413);
  assert.equal(seen.length, 1);
});

test('other methods are not routed', async () => {
  const { app } = setup();
  const res = await app.inject({ method: 'DELETE', url: '/budget/api/items/1', headers: await auth('user@example.com') });
  assert.equal(res.statusCode, 404);
  assert.equal(seen.length, 0);
});

test('/budget (no slash) and /budget/callback reach the budget app; relative redirects stay relative', async () => {
  const { app } = setup();
  respond = (req, res) => {
    if (req.url === '/budget') {
      res.writeHead(301, { location: `${upstreamUrl}/budget/` });
      return res.end();
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('spa');
  };
  const r1 = await app.inject({ url: '/budget', headers: await auth('user@example.com') });
  assert.equal(r1.statusCode, 301);
  assert.equal(r1.headers['location'], '/budget/');
  const r2 = await app.inject({ url: '/budget/callback?code=abc&state=xyz', headers: await auth('user@example.com') });
  assert.equal(r2.statusCode, 200);
  assert.equal(seen[1]!.url, '/budget/callback?code=abc&state=xyz');
});

test('no open proxy: traversal and encoded tricks never leave /budget', async () => {
  const { app } = setup();
  const h = await auth('user@example.com');
  for (const url of [
    '/budget/../api/me',
    '/budget/%2e%2e/api/me',
    '/budget/.%2E/x',
    '/budget/x/%2E%2E/%2E%2E/api',
    '/budget/%2fetc',
    '/budget/a%5c..%5cb',
    '/budget//evil.example/x',
    '/budget/./../api/me',
  ]) {
    // (the inject client may normalise "..", landing on the portal's own routes - never the budget app)
    const res = await app.inject({ url, headers: h });
    assert.notEqual(res.body, '<!doctype html><p>budget</p>', url);
    // the raw path as it could arrive over the wire is refused by the proxy itself
    assert.equal(budgetTarget(upstreamUrl, url), null, url);
  }
  assert.equal(seen.length, 0);
  // /budgetX is not the budget app
  const other = await app.inject({ url: '/budgetx', headers: h });
  assert.equal(other.statusCode, 404);
  assert.equal(seen.length, 0);
});

test('budgetTarget keeps the upstream origin and ignores any path on budget_url', () => {
  assert.equal(budgetTarget('http://h-libeks-budget:8787/ignored/', '/budget/a?b=1')!.toString(), 'http://h-libeks-budget:8787/budget/a?b=1');
  assert.equal(budgetTarget('http://h:8787', '/budget@evil.example/x'), null);
  assert.equal(budgetTarget('http://h:8787', '/api/me'), null);
  assert.equal(budgetTarget('http://h:8787', '/budget/a/../b'), null);
  assert.equal(budgetTarget('http://h:8787', '/budget/./x'), null);
});

test('502 with a friendly message when the budget app is down', async () => {
  const { app } = setup({ url: 'http://127.0.0.1:1' });
  const res = await app.inject({ url: '/budget/api/x', headers: await auth('user@example.com') });
  assert.equal(res.statusCode, 502);
  assert.deepEqual(res.json(), { error: 'budget_unavailable' });
  const nav = await app.inject({ url: '/budget/', headers: { ...(await auth('user@example.com')), accept: 'text/html' } });
  assert.equal(nav.statusCode, 502);
  assert.match(nav.body, /nav pieejama/);
});

test('502 on upstream response timeout', async () => {
  const { app } = setup();
  respond = () => {
    /* never answers */
  };
  const res = await app.inject({ url: '/budget/slow', headers: await auth('user@example.com') });
  assert.equal(res.statusCode, 502);
});

test('upstream 401 (wrong shared key) becomes 502 budget_misconfigured, not a logout', async () => {
  const { app } = setup();
  respond = (_req, res) => {
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end('{"error":"unauthorized"}');
  };
  const res = await app.inject({ url: '/budget/api/x', headers: await auth('user@example.com') });
  assert.equal(res.statusCode, 502);
  assert.deepEqual(res.json(), { error: 'budget_misconfigured' });
});

test('disabled without a shared key: no route and no app tile', async () => {
  const { app } = setup({ key: '' });
  const h = await auth('admin@example.com');
  assert.equal((await app.inject({ url: '/budget/', headers: h })).statusCode, 404);
  const me = await app.inject({ url: '/api/me', headers: h });
  assert.deepEqual(
    me.json().apps.map((a: { id: string }) => a.id),
    ['ha', 'car', 'docs', 'foto'],
  );
  assert.equal(seen.length, 0);
});

test('/api/me lists the budget app for admins and permitted users only', async () => {
  const { app } = setup();
  const ids = async (email: string) => (await app.inject({ url: '/api/me', headers: await auth(email) })).json().apps.map((a: { id: string }) => a.id);
  assert.deepEqual(await ids('admin@example.com'), ['ha', 'budget', 'car', 'docs', 'foto']);
  assert.deepEqual(await ids('user@example.com'), ['budget']);
  assert.deepEqual(await ids('haonly@example.com'), ['ha']);
  assert.deepEqual(await ids('guest@example.com'), ['ha']);
});

test('admins can grant the budget app', async () => {
  const { app } = setup();
  const res = await app.inject({
    method: 'POST',
    url: '/api/admin/users/haonly@example.com/apps',
    headers: { ...(await auth('admin@example.com')), 'content-type': 'application/json' },
    payload: { apps: [{ app: 'ha', role: 'user' }, { app: 'budget', role: 'user' }] },
  });
  assert.equal(res.statusCode, 200);
  const r = await app.inject({ url: '/budget/', headers: await auth('haonly@example.com') });
  assert.equal(r.statusCode, 200);
});

test('default budget_url derives from this app\'s hostname', () => {
  assert.equal(defaultBudgetUrl('0a1b2c3d-libeks-portal'), 'http://0a1b2c3d-libeks-budget:8787');
  assert.equal(defaultBudgetUrl('somehost'), DEFAULT_BUDGET_URL);
  assert.equal(defaultBudgetUrl(undefined), DEFAULT_BUDGET_URL);
});
