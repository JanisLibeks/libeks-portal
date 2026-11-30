import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import type { HaApi, HaState } from '../src/ha/client.js';
import { isPrivateAddress, KIOSK_COOKIE, kioskToken, readCookie } from '../src/kiosk.js';

const KEY = 'wall-key-0123456789';
const STATES: HaState[] = [
  { entity_id: 'switch.pagalma', state: 'off', attributes: { friendly_name: 'Pagalma vārti' }, last_changed: '' },
  { entity_id: 'light.virtuve', state: 'off', attributes: { friendly_name: 'Virtuve' }, last_changed: '' },
  { entity_id: 'input_boolean.portal_remote_access', state: 'off', attributes: {}, last_changed: '' },
];

function setup() {
  const calls: string[] = [];
  const ha: HaApi = {
    ping: async () => 'ok',
    getStates: async () => STATES,
    getState: async (id) => STATES.find((s) => s.entity_id === id) ?? null,
    callService: async (domain, service, data) => {
      calls.push(`${domain}.${service}:${String(data['entity_id'])}`);
      return [];
    },
    renderTemplate: async () => '[]',
  };
  const www = mkdtempSync(join(tmpdir(), 'kiosk-'));
  mkdirSync(join(www, 'assets'));
  writeFileSync(join(www, 'index.html'), '<html>portal</html>');
  writeFileSync(join(www, 'assets', 'app.js'), 'console.log(1)');
  const app = buildApp({
    db: openDb(':memory:'),
    verifier: null,
    ha,
    haEntities: ['switch.pagalma', 'light.virtuve'],
    haSecureEntities: ['switch.pagalma'],
    killSwitchEntity: 'input_boolean.portal_remote_access',
    webauthn: { rpId: 'example.com', origin: 'https://example.com' },
    kiosk: { key: KEY, staticDir: www },
    version: 'test',
  });
  const cookie = `${KIOSK_COOKIE}=${kioskToken(KEY)}`;
  return { app, calls, cookie };
}

test('kiosk: API needs the pairing cookie', async () => {
  const { app } = setup();
  assert.equal((await app.inject({ url: '/api/me' })).statusCode, 401);
  assert.equal((await app.inject({ url: '/api/me', headers: { cookie: `${KIOSK_COOKIE}=wrong` } })).statusCode, 401);
});

test('kiosk: pairing with the right key sets the cookie; wrong key is rejected', async () => {
  const { app, cookie } = setup();
  assert.equal((await app.inject({ url: '/kiosk?key=nope' })).statusCode, 403);
  const res = await app.inject({ url: `/kiosk?key=${KEY}` });
  assert.equal(res.statusCode, 302);
  assert.equal(res.headers.location, '/apps/ha');
  const set = String(res.headers['set-cookie']);
  assert.ok(set.startsWith(cookie) && set.includes('HttpOnly'));
  assert.ok(!set.includes(KEY), 'cookie must not contain the key itself');
});

test('kiosk: only from the home network', async () => {
  const { app, cookie } = setup();
  assert.equal((await app.inject({ url: '/api/me', headers: { cookie }, remoteAddress: '8.8.8.8' })).statusCode, 401);
  assert.equal((await app.inject({ url: `/kiosk?key=${KEY}`, remoteAddress: '8.8.8.8' })).statusCode, 403);
  assert.equal((await app.inject({ url: '/api/me', headers: { cookie }, remoteAddress: '192.168.0.50' })).statusCode, 200);
});

test('kiosk: wall user; gates need confirmation (no fingerprint); kill switch does not apply', async () => {
  const { app, calls, cookie } = setup();
  const me = (await app.inject({ url: '/api/me', headers: { cookie } })).json();
  assert.equal(me.isKiosk, true);
  assert.equal(me.displayName, 'Siena');

  const list = (await app.inject({ url: '/api/apps/ha/entities', headers: { cookie } })).json();
  assert.equal(list.remoteEnabled, true);
  const gate = list.entities.find((e: { entityId: string }) => e.entityId === 'switch.pagalma');
  assert.equal(gate.requiresStepUp, false);
  assert.equal(gate.requiresConfirm, true);
  assert.equal(gate.secure, true);

  const post = (body: object) =>
    app.inject({ method: 'POST', url: '/api/apps/ha/actions', headers: { cookie }, payload: body });
  assert.equal((await post({ entityId: 'switch.pagalma', action: 'toggle' })).statusCode, 409);
  const ok = await post({ entityId: 'switch.pagalma', action: 'toggle', confirm: true });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().entity.requiresStepUp, false);
  assert.equal(calls[0], 'switch.toggle:switch.pagalma');
  // every wall action is reported (here: HA persistent notification, no notify_service configured)
  assert.ok(calls.some((c) => c.startsWith('persistent_notification.create')));
});

test('kiosk: no admin, name or fingerprint endpoints', async () => {
  const { app, cookie } = setup();
  assert.equal((await app.inject({ url: '/api/admin/users', headers: { cookie } })).statusCode, 404);
  assert.equal((await app.inject({ method: 'POST', url: '/api/me', headers: { cookie }, payload: { displayName: 'x' } })).statusCode, 403);
  assert.equal((await app.inject({ url: '/api/webauthn/credentials', headers: { cookie } })).statusCode, 404);
});

test('kiosk: serves the frontend (SPA fallback, no path escape)', async () => {
  const { app } = setup();
  const index = await app.inject({ url: '/apps/ha' });
  assert.equal(index.statusCode, 200);
  assert.equal(index.body, '<html>portal</html>');
  assert.equal(index.headers['cache-control'], 'no-cache');
  const js = await app.inject({ url: '/assets/app.js' });
  assert.equal(js.body, 'console.log(1)');
  assert.match(String(js.headers['cache-control']), /immutable/);
  assert.equal((await app.inject({ url: '/assets/missing.js' })).statusCode, 404);
  const escape = await app.inject({ url: '/..%2f..%2fpackage.json' });
  assert.equal(escape.body, '<html>portal</html>');
});

test('kiosk helpers', () => {
  assert.equal(readCookie('a=1; libeks_kiosk=xyz; b=2', 'libeks_kiosk'), 'xyz');
  assert.equal(readCookie(undefined, 'x'), undefined);
  for (const ip of ['192.168.0.5', '10.1.2.3', '172.30.32.1', '127.0.0.1', '::ffff:192.168.1.9', 'fd00::1', '::1']) assert.ok(isPrivateAddress(ip), ip);
  for (const ip of ['8.8.8.8', '172.32.0.1', '104.21.57.208', '2a00::1']) assert.ok(!isPrivateAddress(ip), ip);
});
