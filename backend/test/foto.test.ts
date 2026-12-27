import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { CryptoKey } from 'jose';
import { buildApp, type AppDeps } from '../src/app.js';
import { openDb, ensureAdmins, addUser, grantApp } from '../src/db.js';
import type { HaApi } from '../src/ha/client.js';
import type { AccessVerifier } from '../src/auth/access.js';
import { CloudflareServiceTokens, TokenApiError, type CreatedToken, type FotoTokenApi, type ServiceToken } from '../src/apps/foto/cloudflare.js';
import { fotoTools } from '../src/apps/foto/mcp.js';
import { makeKeys, sign, API_AUD, PORTAL_AUD } from './helpers.js';

let privateKey: CryptoKey;
let verifier: AccessVerifier;
beforeEach(async () => {
  ({ privateKey, verifier } = await makeKeys());
});

const IMMICH = 'http://immich.lan:2283';

/** fake Immich on the LAN; `up` = the PC is on */
function fakeImmich(state: { up: boolean; calls: string[] }) {
  const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } });
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (!url.origin.startsWith('http://immich.lan')) throw new Error(`unexpected fetch ${url}`);
    state.calls.push(`${init?.method ?? 'GET'} ${url.pathname}`);
    if (!state.up) throw new Error('connect ECONNREFUSED');
    const key = new Headers(init?.headers).get('x-api-key');
    if (url.pathname === '/api/server/ping') return json({ res: 'pong' });
    if (key !== 'portal-key') return new Response('{}', { status: 401 });
    switch (url.pathname) {
      case '/api/server/version':
        return json({ major: 4, minor: 0, patch: 1 });
      case '/api/assets/statistics':
        return json({ images: 900, videos: 65, total: 965 });
      case '/api/sessions':
        return json([
          { id: 's1', deviceType: 'Android', deviceOS: 'Android 16', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-27T09:00:00Z', current: false },
          { id: 's2', deviceType: null, deviceOS: null, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-27T09:00:00Z', current: true },
        ]);
      case '/api/search/metadata':
        return json({ assets: { items: [
          { id: 'x', originalFileName: 'old.jpg', createdAt: '2026-12-27T08:00:00Z', libraryId: 'lib' },
          { id: 'y', originalFileName: 'IMG_1.jpg', createdAt: '2026-12-27T07:00:00Z', libraryId: null },
          { id: 'z', originalFileName: 'IMG_2.jpg', createdAt: '2026-12-27T07:30:00Z', libraryId: null },
        ] } });
      case '/api/albums':
        return json([
          { id: 'a1', albumName: 'Šķirots: Auto', assetCount: 50 },
          { id: 'a2', albumName: 'Vasara', assetCount: 10 },
          { id: 'a3', albumName: 'Šķirots: Cilvēki', assetCount: 120 },
        ]);
      case '/api/search/smart':
        return json({ assets: { items: [{ id: 'p', originalFileName: 'e38.jpg', localDateTime: '2025-10-12T12:00:00', type: 'IMAGE', exifInfo: { city: 'Rīga', country: 'Latvia' } }] } });
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
}

class FakeTokens implements FotoTokenApi {
  tokens = new Map<string, ServiceToken>();
  group: string[] | null = null;
  failCreate: number | null = null;
  groupSync = true;
  private n = 0;
  async create(name: string): Promise<CreatedToken> {
    if (this.failCreate) throw new TokenApiError('nope', this.failCreate);
    const id = `tok-${++this.n}`;
    const t = { id, name, client_id: `${id}.access`, client_secret: `secret-${id}`, expires_at: '2027-12-27T00:00:00Z' };
    this.tokens.set(id, { id, name, client_id: t.client_id, expires_at: t.expires_at, last_seen_at: null });
    return t;
  }
  async remove(id: string) {
    // like Cloudflare: a token still referenced by the Access group cannot be deleted
    if (this.group?.includes(id)) throw new TokenApiError('Cloudflare API DELETE failed (400)', 400);
    this.tokens.delete(id);
  }
  async list() {
    return [...this.tokens.values()];
  }
  async setGroupTokens(ids: string[]) {
    this.group = ids;
  }
}

let clock = new Date('2026-12-27T10:00:00Z');

function setup(opts: { foto?: Partial<NonNullable<AppDeps['foto']>> | null; ha?: Partial<HaApi>; up?: boolean } = {}) {
  const db = openDb(':memory:');
  ensureAdmins(db, ['admin@example.com']);
  addUser(db, 'user@example.com');
  grantApp(db, 'user@example.com', 'foto'); // even a grant must not open it (admin only)
  const state = { up: opts.up ?? true, calls: [] as string[] };
  const tokens = new FakeTokens();
  const haCalls: unknown[] = [];
  const ha: HaApi = {
    ping: async () => 'ok',
    getStates: async () => [],
    getState: async () => null,
    callService: async (...a) => {
      haCalls.push(a);
      return [];
    },
    renderTemplate: async () => '[]',
    ...opts.ha,
  };
  clock = new Date('2026-12-27T10:00:00Z');
  const foto =
    opts.foto === null
      ? undefined
      : { immichUrl: IMMICH, apiKey: 'portal-key', publicUrl: 'https://photos.example.test', accessGroupId: 'g1', pcMac: '', tokens, fetchImpl: fakeImmich(state), ...opts.foto };
  const app = buildApp({ db, verifier, ha, haEntities: [], version: 'test', now: () => clock, foto });
  return { app, db, state, tokens, haCalls };
}

const headers = async (email: string) => ({
  'cf-access-jwt-assertion': await sign(privateKey, { aud: API_AUD }),
  'x-portal-user-jwt': await sign(privateKey, { aud: PORTAL_AUD, email }),
});

test('not set up: tile data says so, nothing is fetched, phones cannot be added', async () => {
  const { app } = setup({ foto: null });
  const h = await headers('admin@example.com');
  const s = (await app.inject({ url: '/api/apps/foto/status', headers: h })).json();
  assert.deepEqual(s.configured, { immich: false, apiKey: false, devices: false, groupSync: false, wake: false });
  assert.equal(s.pc.online, null);
  const add = await app.inject({ method: 'POST', url: '/api/apps/foto/devices', headers: h, payload: { name: 'Telefons' } });
  assert.equal(add.statusCode, 409);
  assert.equal(add.json().error, 'not_configured');
  assert.equal((await app.inject({ method: 'POST', url: '/api/apps/foto/wake', headers: h, payload: {} })).statusCode, 409);
});

test('admins only (a grant does not open it)', async () => {
  const { app } = setup();
  const h = await headers('user@example.com');
  for (const url of ['/api/apps/foto/status', '/api/apps/foto/devices', '/api/apps/foto/albums']) {
    assert.equal((await app.inject({ url, headers: h })).statusCode, 403);
  }
  assert.equal((await app.inject({ method: 'POST', url: '/api/apps/foto/devices', headers: h, payload: { name: 'x' } })).statusCode, 403);
  const me = (await app.inject({ url: '/api/me', headers: h })).json();
  assert.equal(me.apps.some((a: { id: string }) => a.id === 'foto'), false);
  assert.equal((await app.inject({ url: '/api/apps/foto/status' })).statusCode, 401);
});

test('PC on: status with numbers; PC off: "since" + last known numbers kept', async () => {
  const { app, state } = setup();
  const h = await headers('admin@example.com');
  const on = (await app.inject({ url: '/api/apps/foto/status', headers: h })).json();
  assert.equal(on.pc.online, true);
  assert.equal(on.pc.lastSeenAt, '2026-12-27T10:00:00.000Z');
  assert.equal(on.known.photos, 900);
  assert.equal(on.known.videos, 65);
  assert.equal(on.known.version, '4.0.1');
  assert.deepEqual(on.known.lastUpload, { at: '2026-12-27T07:30:00Z', file: 'IMG_2.jpg' }, 'newest PHONE upload (external library skipped)');
  assert.deepEqual(on.known.sessions, [{ deviceType: 'Android', deviceOS: 'Android 16', lastActiveAt: '2026-12-27T09:00:00Z' }]);

  // cached for 20 s: no new ping
  const pings = state.calls.filter((c) => c.endsWith('/ping')).length;
  clock = new Date('2026-12-27T10:00:10Z');
  await app.inject({ url: '/api/apps/foto/status', headers: h });
  assert.equal(state.calls.filter((c) => c.endsWith('/ping')).length, pings);

  state.up = false;
  clock = new Date('2026-12-27T11:00:00Z');
  const off = (await app.inject({ url: '/api/apps/foto/status', headers: h })).json();
  assert.equal(off.pc.online, false);
  assert.equal(off.pc.offlineSince, '2026-12-27T11:00:00.000Z');
  assert.equal(off.pc.lastSeenAt, '2026-12-27T10:00:00.000Z');
  assert.equal(off.known.photos, 900, 'last known numbers stay');

  clock = new Date('2026-12-27T12:00:00Z');
  const still = (await app.inject({ url: '/api/apps/foto/status', headers: h })).json();
  assert.equal(still.pc.offlineSince, '2026-12-27T11:00:00.000Z', 'offline since the FIRST failed check');

  state.up = true;
  clock = new Date('2026-12-27T13:00:00Z');
  const back = (await app.inject({ url: '/api/apps/foto/status', headers: h })).json();
  assert.equal(back.pc.online, true);
  assert.equal(back.pc.offlineSince, null);
});

test('Immich URL without a key: only on/off, no numbers', async () => {
  const { app, state } = setup({ foto: { apiKey: '' } });
  const s = (await app.inject({ url: '/api/apps/foto/status', headers: await headers('admin@example.com') })).json();
  assert.equal(s.pc.online, true);
  assert.equal(s.known, null);
  assert.deepEqual(state.calls, ['GET /api/server/ping']);
});

test('add a phone: one-time setup values, no secret stored, group = tokens; revoke removes token + group entry', async () => {
  const { app, db, tokens } = setup();
  const h = await headers('admin@example.com');
  const add = await app.inject({ method: 'POST', url: '/api/apps/foto/devices', headers: h, payload: { name: '  Mans  Pixel ' } });
  assert.equal(add.statusCode, 200);
  assert.equal(add.headers['cache-control'], 'no-store');
  const r = add.json();
  assert.equal(r.device.name, 'Mans Pixel');
  assert.equal(r.setup.serverUrl, 'https://photos.example.test');
  assert.equal(r.setup.localUrl, IMMICH);
  assert.deepEqual(r.setup.headers, [
    { name: 'CF-Access-Client-Id', value: 'tok-1.access' },
    { name: 'CF-Access-Client-Secret', value: 'secret-tok-1' },
  ]);
  assert.equal([...tokens.tokens.values()][0]!.name, 'Libeks Foto: Mans Pixel');
  assert.deepEqual(tokens.group, ['tok-1']);
  const dump = JSON.stringify(db.prepare('SELECT * FROM foto_devices').all()) + JSON.stringify(db.prepare('SELECT * FROM audit_log').all());
  assert.equal(dump.includes('secret-tok-1'), false, 'the client secret is never stored');

  const list = (await app.inject({ url: '/api/apps/foto/devices', headers: h })).json();
  assert.equal(list.devices.length, 1);
  assert.equal(list.devices[0].clientId, 'tok-1.access');
  assert.equal(JSON.stringify(list).includes('secret'), false);

  assert.equal((await app.inject({ method: 'POST', url: '/api/apps/foto/devices', headers: h, payload: { name: 'mans pixel' } })).statusCode, 409);
  assert.equal((await app.inject({ method: 'POST', url: '/api/apps/foto/devices', headers: h, payload: { name: '<script>' } })).statusCode, 400);

  const del = await app.inject({ method: 'POST', url: `/api/apps/foto/devices/${list.devices[0].id}/delete`, headers: h, payload: {} });
  assert.equal(del.statusCode, 200);
  assert.equal(tokens.tokens.size, 0);
  assert.deepEqual(tokens.group, []);
  assert.equal((await app.inject({ method: 'POST', url: '/api/apps/foto/devices/99/delete', headers: h, payload: {} })).statusCode, 404);
  const actions = (db.prepare("SELECT action, result FROM audit_log WHERE app = 'foto' ORDER BY id").all() as { action: string; result: string }[]).map((a) => `${a.action}:${a.result}`);
  assert.deepEqual(actions, ['device_add:ok', 'device_add:name_taken', 'device_add:bad_name', 'device_revoke:ok', 'device_revoke:not_found']);
});

test('Cloudflare refuses (missing permission) -> clear error, nothing stored', async () => {
  const { app, db, tokens } = setup();
  tokens.failCreate = 403;
  const add = await app.inject({ method: 'POST', url: '/api/apps/foto/devices', headers: await headers('admin@example.com'), payload: { name: 'Telefons' } });
  assert.equal(add.statusCode, 502);
  assert.equal(add.json().error, 'cloudflare_forbidden');
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM foto_devices').get() as { n: number }).n, 0);
});

test('sorter albums: only "Šķirots: " albums, with Immich links; cached while the PC is off', async () => {
  const { app, state } = setup();
  const h = await headers('admin@example.com');
  const r = (await app.inject({ url: '/api/apps/foto/albums', headers: h })).json();
  assert.deepEqual(r.albums.map((a: { name: string }) => a.name), ['Cilvēki', 'Auto']);
  assert.equal(r.albums[1].url, 'https://photos.example.test/albums/a1');
  state.up = false;
  clock = new Date('2026-12-27T12:00:00Z');
  const off = (await app.inject({ url: '/api/apps/foto/albums', headers: h })).json();
  assert.equal(off.online, false);
  assert.equal(off.albums.length, 2);
});

test('experimental Wake-on-LAN goes through HA wake_on_lan', async () => {
  const { app, haCalls } = setup({ foto: { pcMac: 'AA:BB:CC:DD:EE:FF' } });
  const h = await headers('admin@example.com');
  assert.equal((await app.inject({ url: '/api/apps/foto/status', headers: h })).json().configured.wake, true);
  assert.equal((await app.inject({ method: 'POST', url: '/api/apps/foto/wake', headers: h, payload: {} })).statusCode, 200);
  assert.deepEqual(haCalls.at(-1), ['wake_on_lan', 'send_magic_packet', { mac: 'AA:BB:CC:DD:EE:FF' }]);
});

test('MCP foto tools: status + search (read-only), clear error while the PC is off', async () => {
  const { db } = setup();
  void db;
  const { FotoService } = await import('../src/apps/foto/service.js');
  const { ImmichClient } = await import('../src/apps/foto/immich.js');
  const state = { up: true, calls: [] as string[] };
  const svc = new FotoService({
    db: openDb(':memory:'),
    immich: new ImmichClient(IMMICH, 'portal-key', fakeImmich(state)),
    tokens: null,
    publicUrl: 'https://photos.example.test',
    localUrl: IMMICH,
    wake: null,
    log: { warn: () => {} },
    now: () => clock,
  });
  const [status, search] = fotoTools(svc);
  const ctx = { db: openDb(':memory:'), user: null };
  assert.equal(((await status!.run({}, ctx)) as { pc: { online: boolean } }).pc.online, true);
  const hits = (await search!.run({ query: 'BMW engine bay', limit: 5 }, ctx)) as { results: { file: string; place: string }[] };
  assert.deepEqual(hits.results[0], { id: 'p', file: 'e38.jpg', takenAt: '2025-10-12T12:00:00', type: 'IMAGE', place: 'Rīga, Latvia' });
  assert.ok(state.calls.every((c) => c.startsWith('GET') || c.includes('/search/')), 'tools never change anything');
  state.up = false;
  clock = new Date(clock.getTime() + 60_000);
  assert.equal(((await search!.run({ query: 'x' }, ctx)) as { error: string }).error, 'pc_offline');
  assert.equal(((await search!.run({ query: ' ' }, ctx)) as { error: string }).error, 'bad_query');
});

test('Cloudflare client: token create, group include list, 404 on delete is fine', async () => {
  const seen: { method: string; url: string; body: unknown }[] = [];
  const responses: Record<string, [number, unknown]> = {
    'POST /access/service_tokens': [200, { success: true, result: { id: 'T1', name: 'n', client_id: 'cid', client_secret: 'sec', expires_at: 'e' } }],
    'GET /access/groups/G': [200, { success: true, result: { name: 'Foto ierīces', exclude: [], require: [] } }],
    'PUT /access/groups/G': [200, { success: true, result: {} }],
    'DELETE /access/service_tokens/T1': [404, { success: false }],
  };
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(input));
    const path = u.pathname.replace('/client/v4/accounts/ACC', '');
    const method = init?.method ?? 'GET';
    seen.push({ method, url: path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer CFTOKEN');
    const [status, body] = responses[`${method} ${path}`] ?? [500, { success: false }];
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  const cf = new CloudflareServiceTokens({ apiToken: 'CFTOKEN', accountId: 'ACC', groupId: 'G' }, fetchImpl);
  const t = await cf.create('Libeks Foto: X');
  assert.equal(t.client_secret, 'sec');
  assert.deepEqual(seen[0]!.body, { name: 'Libeks Foto: X', duration: '8760h' });
  await cf.setGroupTokens(['T2', 'T1', 'T1']);
  assert.deepEqual((seen.at(-1)!.body as { include: unknown[] }).include, [{ service_token: { token_id: 'T1' } }, { service_token: { token_id: 'T2' } }]);
  await cf.setGroupTokens([]);
  assert.deepEqual((seen.at(-1)!.body as { include: unknown[] }).include, [{ ip: { ip: '192.0.2.1/32' } }]); // Service Auth refuses identity rules
  await cf.remove('T1'); // 404 = already gone
  const err = await cf.list().catch((e: Error) => e);
  assert.ok(err instanceof TokenApiError);
  assert.equal(String(err.message).includes('CFTOKEN'), false);
});
