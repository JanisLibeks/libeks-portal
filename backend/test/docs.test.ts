import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { CryptoKey } from 'jose';
import { buildApp } from '../src/app.js';
import { openDb, ensureAdmins, addUser, grantApp } from '../src/db.js';
import type { HaApi } from '../src/ha/client.js';
import type { AccessVerifier } from '../src/auth/access.js';
import { DOC_VIEW_CSP, MAX_DOCS } from '../src/apps/docs/routes.js';
import { makeKeys, sign, API_AUD, PORTAL_AUD } from './helpers.js';

const ha: HaApi = {
  ping: async () => 'ok',
  getStates: async () => [],
  getState: async () => null,
  callService: async () => [],
  renderTemplate: async () => '[]',
};

let privateKey: CryptoKey;
let verifier: AccessVerifier;
beforeEach(async () => {
  ({ privateKey, verifier } = await makeKeys());
});

function setup(kiosk = false) {
  const db = openDb(':memory:');
  ensureAdmins(db, ['admin@example.com']);
  addUser(db, 'user@example.com');
  grantApp(db, 'user@example.com', 'ha');
  const app = buildApp({
    db,
    verifier,
    ha,
    haEntities: [],
    version: 'test',
    ...(kiosk ? { kiosk: { key: 'k'.repeat(24), staticDir: '.' } } : {}),
  });
  return { app, db };
}

const headers = async (email: string) => ({
  'cf-access-jwt-assertion': await sign(privateKey, { aud: API_AUD }),
  'x-portal-user-jwt': await sign(privateKey, { aud: PORTAL_AUD, email }),
});

const PAGE = '<!DOCTYPE html><html><body><a href="request-path.html">x</a><script>1</script></body></html>';

test('admin uploads, lists, views (sandboxed) and deletes a page', async () => {
  const { app } = setup();
  const h = await headers('admin@example.com');

  const up = await app.inject({ method: 'POST', url: '/api/apps/docs/files', headers: h, payload: { name: 'overview.html', html: PAGE } });
  assert.equal(up.statusCode, 200);
  assert.deepEqual(up.json(), { name: 'overview.html', size: PAGE.length });

  const list = (await app.inject({ url: '/api/apps/docs/files', headers: h })).json();
  assert.equal(list.files.length, 1);
  assert.equal(list.files[0].name, 'overview.html');
  assert.equal(list.files[0].uploadedBy, 'admin@example.com');

  const view = await app.inject({ url: '/api/apps/docs/view/overview.html', headers: h });
  assert.equal(view.statusCode, 200);
  assert.equal(view.body, PAGE);
  assert.match(view.headers['content-type'] as string, /^text\/html/);
  assert.equal(view.headers['content-security-policy'], DOC_VIEW_CSP);
  assert.match(DOC_VIEW_CSP, /^sandbox /);
  assert.doesNotMatch(DOC_VIEW_CSP, /allow-same-origin/);
  assert.equal(view.headers['x-content-type-options'], 'nosniff');

  // Same name replaces
  const again = await app.inject({ method: 'POST', url: '/api/apps/docs/files', headers: h, payload: { name: 'overview.html', html: '<p>v2</p>' } });
  assert.equal(again.statusCode, 200);
  assert.equal((await app.inject({ url: '/api/apps/docs/view/overview.html', headers: h })).body, '<p>v2</p>');

  const del = await app.inject({ method: 'POST', url: '/api/apps/docs/files/overview.html/delete', headers: h, payload: {} });
  assert.equal(del.statusCode, 200);
  assert.equal((await app.inject({ url: '/api/apps/docs/view/overview.html', headers: h })).statusCode, 404);
});

test('non-admins and unauthenticated requests get nothing', async () => {
  const { app } = setup();
  const admin = await headers('admin@example.com');
  await app.inject({ method: 'POST', url: '/api/apps/docs/files', headers: admin, payload: { name: 'overview.html', html: PAGE } });

  const user = await headers('user@example.com');
  for (const req of [
    { url: '/api/apps/docs/files' },
    { url: '/api/apps/docs/view/overview.html' },
    { method: 'POST' as const, url: '/api/apps/docs/files', payload: { name: 'x.html', html: PAGE } },
    { method: 'POST' as const, url: '/api/apps/docs/files/overview.html/delete', payload: {} },
  ]) {
    assert.equal((await app.inject({ ...req, headers: user })).statusCode, 403, req.url);
    assert.equal((await app.inject({ ...req })).statusCode, 401, req.url);
  }
  const me = (await app.inject({ url: '/api/me', headers: user })).json();
  assert.equal(me.apps.some((a: { id: string }) => a.id === 'docs'), false);
  const adminMe = (await app.inject({ url: '/api/me', headers: admin })).json();
  assert.equal(adminMe.apps.some((a: { id: string }) => a.id === 'docs'), true);
});

test('admins cannot grant Shēmas to other users', async () => {
  const { app } = setup();
  const res = await app.inject({
    method: 'POST',
    url: '/api/admin/users/user@example.com/apps',
    headers: await headers('admin@example.com'),
    payload: { apps: [{ app: 'docs' }] },
  });
  assert.equal(res.statusCode, 400);
});

test('rejects bad names, empty or too many pages', async () => {
  const { app } = setup();
  const h = await headers('admin@example.com');
  for (const name of ['../x.html', 'Overview.html', 'a b.html', 'x.htm', '.html', 'x/y.html', 'x.html.js']) {
    const res = await app.inject({ method: 'POST', url: '/api/apps/docs/files', headers: h, payload: { name, html: PAGE } });
    assert.equal(res.statusCode, 400, name);
  }
  assert.equal((await app.inject({ method: 'POST', url: '/api/apps/docs/files', headers: h, payload: { name: 'a.html', html: '' } })).statusCode, 400);
  assert.equal((await app.inject({ url: '/api/apps/docs/view/..%2Fportal.db', headers: h })).statusCode, 404);

  for (let i = 0; i < MAX_DOCS; i++) {
    const res = await app.inject({ method: 'POST', url: '/api/apps/docs/files', headers: h, payload: { name: `p${i}.html`, html: 'x' } });
    assert.equal(res.statusCode, 200);
  }
  const over = await app.inject({ method: 'POST', url: '/api/apps/docs/files', headers: h, payload: { name: 'one-more.html', html: 'x' } });
  assert.equal(over.statusCode, 400);
  // replacing an existing one is still fine at the limit
  assert.equal((await app.inject({ method: 'POST', url: '/api/apps/docs/files', headers: h, payload: { name: 'p0.html', html: 'y' } })).statusCode, 200);
});

test('accepts a page of about 1 MB (Archify output size)', async () => {
  const { app } = setup();
  const html = `<!DOCTYPE html><script>${'"x\\n"'.repeat(250_000)}</script>`;
  const res = await app.inject({ method: 'POST', url: '/api/apps/docs/files', headers: await headers('admin@example.com'), payload: { name: 'big.html', html } });
  assert.equal(res.statusCode, 200);
});

test('not served on the kiosk listener', async () => {
  const { app } = setup(true);
  const res = await app.inject({ url: '/api/apps/docs/files' });
  assert.notEqual(res.statusCode, 200);
});

// ---------------------------------------------------------------- GitHub sync

function fakeGithub(initial: Record<string, string>) {
  const files = new Map(Object.entries(initial));
  const calls: { url: string; auth: string | null }[] = [];
  let status = 200;
  const sha = (s: string) => `sha-${s.length}-${s.slice(-8)}`;
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    calls.push({ url, auth: headers.get('authorization') });
    if (status !== 200) return new Response('{}', { status });
    const path = url.replace('https://api.github.com/repos/me/diagrams', '');
    if (path === '/contents/') {
      const list = [...files].map(([name, body]) => ({ name, sha: sha(body), size: body.length, type: 'file' }));
      list.push({ name: 'src', sha: 'x', size: 0, type: 'dir' });
      return Response.json(list);
    }
    const name = decodeURIComponent(path.replace('/contents/', ''));
    if (!files.has(name)) return new Response('{}', { status: 404 });
    return new Response(files.get(name)!, { status: 200 });
  }) as typeof fetch;
  return { files, calls, fetchImpl, setStatus: (s: number) => (status = s) };
}

function setupSync(gh: ReturnType<typeof fakeGithub>, repo = 'me/diagrams') {
  const db = openDb(':memory:');
  ensureAdmins(db, ['admin@example.com']);
  addUser(db, 'user@example.com');
  const app = buildApp({ db, verifier, ha, haEntities: [], version: 'test', docsGithub: { repo, token: 'ghp_test', fetchImpl: gh.fetchImpl } });
  return { app, db };
}

const sync = async (app: ReturnType<typeof buildApp>, email = 'admin@example.com') =>
  app.inject({ method: 'POST', url: '/api/apps/docs/sync', headers: await headers(email), payload: {} });

test('sync: adds, updates and removes pages from the repo; keeps uploads; skips non-pages', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const gh = fakeGithub({ 'overview.html': '<p>1</p>', 'wall-kiosk.html': '<p>w</p>', 'README.md': '# x', 'Bad Name.html': 'x' });
  const { app } = setupSync(gh);
  const h = await headers('admin@example.com');
  await app.inject({ method: 'POST', url: '/api/apps/docs/files', headers: h, payload: { name: 'manual.html', html: '<p>m</p>' } });

  const first = (await sync(app)).json().sync;
  assert.equal(first.ok, true);
  assert.deepEqual([first.added, first.updated, first.removed], [2, 0, 0]);
  assert.ok(gh.calls.every((c) => c.auth === 'Bearer ghp_test' && c.url.startsWith('https://api.github.com/repos/me/diagrams/')));

  let list = (await app.inject({ url: '/api/apps/docs/files', headers: h })).json();
  assert.deepEqual(list.files.map((f: { name: string; source: string }) => `${f.name}:${f.source}`), ['manual.html:upload', 'overview.html:github', 'wall-kiosk.html:github']);
  assert.equal(list.sync.configured, true);

  // nothing changed → no downloads
  t.mock.timers.tick(60_000);
  const before = gh.calls.length;
  assert.deepEqual(((await sync(app)).json().sync as { added: number; updated: number }).added, 0);
  assert.equal(gh.calls.length, before + 1);

  // change one, delete one
  gh.files.set('overview.html', '<p>version 2</p>');
  gh.files.delete('wall-kiosk.html');
  t.mock.timers.tick(60_000);
  const third = (await sync(app)).json().sync;
  assert.deepEqual([third.added, third.updated, third.removed], [0, 1, 1]);
  assert.equal((await app.inject({ url: '/api/apps/docs/view/overview.html', headers: h })).body, '<p>version 2</p>');
  list = (await app.inject({ url: '/api/apps/docs/files', headers: h })).json();
  assert.deepEqual(list.files.map((f: { name: string }) => f.name), ['manual.html', 'overview.html']);
});

test('sync: a failing or empty repo never deletes pages and reports the error (no token in it)', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const gh = fakeGithub({ 'overview.html': '<p>1</p>' });
  const { app } = setupSync(gh);
  await sync(app);

  gh.setStatus(401);
  t.mock.timers.tick(60_000);
  const bad = (await sync(app)).json().sync;
  assert.equal(bad.ok, false);
  assert.equal(bad.error, 'github_bad_token');
  assert.doesNotMatch(JSON.stringify(bad), /ghp_test/);

  gh.setStatus(200);
  gh.files.clear();
  t.mock.timers.tick(60_000);
  const empty = (await sync(app)).json().sync;
  assert.equal(empty.error, 'github_no_pages');
  const list = (await app.inject({ url: '/api/apps/docs/files', headers: await headers('admin@example.com') })).json();
  assert.deepEqual(list.files.map((f: { name: string }) => f.name), ['overview.html']);
});

test('sync: admins only; 409 when not configured; bad repo name is never fetched', async () => {
  const gh = fakeGithub({ 'overview.html': '<p>1</p>' });
  const { app } = setupSync(gh);
  assert.equal((await sync(app, 'user@example.com')).statusCode, 403);

  const plain = setup().app;
  assert.equal((await sync(plain)).statusCode, 409);
  assert.equal((await plain.inject({ url: '/api/apps/docs/files', headers: await headers('admin@example.com') })).json().sync, null);

  const gh2 = fakeGithub({ 'overview.html': '<p>1</p>' });
  const { app: badRepo } = setupSync(gh2, '../../evil');
  assert.equal((await sync(badRepo)).statusCode, 409);
  assert.equal(gh2.calls.length, 0);
});

test('sync: an upload with the same name as a repo page is replaced by the repo on the next sync', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const gh = fakeGithub({ 'overview.html': '<p>repo</p>' });
  const { app } = setupSync(gh);
  const h = await headers('admin@example.com');
  await sync(app);
  await app.inject({ method: 'POST', url: '/api/apps/docs/files', headers: h, payload: { name: 'overview.html', html: '<p>hand</p>' } });
  t.mock.timers.tick(60_000);
  await sync(app);
  assert.equal((await app.inject({ url: '/api/apps/docs/view/overview.html', headers: h })).body, '<p>repo</p>');
});
