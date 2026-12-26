import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { CryptoKey } from 'jose';
import { buildApp } from '../src/app.js';
import { openDb, ensureAdmins, addUser, grantApp } from '../src/db.js';
import { HaUnavailableError, type HaApi, type HaState } from '../src/ha/client.js';
import type { AccessVerifier } from '../src/auth/access.js';
import { makeKeys, sign, API_AUD, PORTAL_AUD } from './helpers.js';
import { missingEntities } from '../src/apps/ha/routes.js';

const STATES: HaState[] = [
  {
    entity_id: 'light.virtuve',
    state: 'on',
    attributes: { friendly_name: 'Virtuve', brightness: 200, secret_internal: 'x' },
    last_changed: '2026-11-29T20:00:00Z',
  },
  { entity_id: 'lock.front_door', state: 'locked', attributes: { friendly_name: 'Door' }, last_changed: '2026-11-29T20:00:00Z' },
];

type FakeHa = HaApi & { calls: { domain: string; service: string; data: Record<string, unknown> }[] };

const fakeHa = (opts: { down?: boolean; states?: HaState[] } = {}): FakeHa => {
  const states = opts.states ?? STATES;
  const calls: FakeHa['calls'] = [];
  return {
    calls,
    ping: async () => (opts.down ? 'unreachable' : 'ok'),
    getStates: async () => {
      if (opts.down) throw new HaUnavailableError('down');
      return states;
    },
    getState: async (id) => {
      if (opts.down) throw new HaUnavailableError('down');
      return states.find((s) => s.entity_id === id) ?? null;
    },
    callService: async (domain, service, data) => {
      if (opts.down) throw new HaUnavailableError('down');
      calls.push({ domain, service, data });
      const s = states.find((x) => x.entity_id === data['entity_id']);
      return s ? [{ ...s, state: service === 'turn_off' ? 'off' : 'on' }] : [];
    },
    renderTemplate: async () => '[]',
  };
};

let privateKey: CryptoKey;
let verifier: AccessVerifier;

beforeEach(async () => {
  ({ privateKey, verifier } = await makeKeys());
});

function setup(ha: HaApi = fakeHa()) {
  const db = openDb(':memory:');
  ensureAdmins(db, ['admin@example.com']);
  addUser(db, 'user@example.com');
  addUser(db, 'guest@example.com');
  grantApp(db, 'user@example.com', 'ha');
  const app = buildApp({ db, verifier, ha, haEntities: ['light.virtuve'], version: 'test' });
  return { app, db };
}

async function headers(email: string) {
  return {
    'cf-access-jwt-assertion': await sign(privateKey, { aud: API_AUD }),
    'x-portal-user-jwt': await sign(privateKey, { aud: PORTAL_AUD, email }),
  };
}

test('health is public', async () => {
  const { app } = setup();
  const res = await app.inject({ url: '/api/health' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { status: 'ok', version: 'test', access: true, ha: 'ok' });
});

test('401 without any tokens', async () => {
  const { app } = setup();
  const res = await app.inject({ url: '/api/me' });
  assert.equal(res.statusCode, 401);
});

test('401 with user token but no service token (bypassing Access)', async () => {
  const { app } = setup();
  const h = await headers('admin@example.com');
  const res = await app.inject({ url: '/api/me', headers: { 'x-portal-user-jwt': h['x-portal-user-jwt'] } });
  assert.equal(res.statusCode, 401);
});

test('401 for unknown paths when unauthenticated (does not reveal routes)', async () => {
  const { app } = setup();
  const res = await app.inject({ url: '/api/admin/secret' });
  assert.equal(res.statusCode, 401);
});

test('403 for an authenticated email that is not a portal user', async () => {
  const { app } = setup();
  const res = await app.inject({ url: '/api/me', headers: await headers('stranger@example.com') });
  assert.equal(res.statusCode, 403);
});

test('/api/me: admin sees all apps', async () => {
  const { app } = setup();
  const res = await app.inject({ url: '/api/me', headers: await headers('Admin@Example.com') });
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.email, 'admin@example.com');
  assert.equal(body.isAdmin, true);
  assert.deepEqual(body.apps.map((a: { id: string }) => a.id), ['ha', 'car', 'docs', 'foto']);
});

test('/api/me: user without permissions sees no apps', async () => {
  const { app } = setup();
  const res = await app.inject({ url: '/api/me', headers: await headers('guest@example.com') });
  assert.deepEqual(res.json().apps, []);
});

test('HA entities: only whitelisted entities and allowed attributes', async () => {
  const { app } = setup();
  const res = await app.inject({ url: '/api/apps/ha/entities', headers: await headers('user@example.com') });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), {
    remoteEnabled: true,
    entities: [
      {
        entityId: 'light.virtuve',
        domain: 'light',
        name: 'Virtuve',
        state: 'on',
        attributes: { brightness: 200 },
        lastChanged: '2026-11-29T20:00:00Z',
        controls: ['turn_on', 'turn_off', 'toggle', 'set_brightness'],
        requiresConfirm: false,
        requiresStepUp: false,
        secure: false,
      },
    ],
  });
});

test('HA entities: area from HA and device-name prefix dropped', async () => {
  const db = openDb(':memory:');
  ensureAdmins(db, ['admin@example.com']);
  const states: HaState[] = [
    { entity_id: 'switch.kitchen', state: 'off', attributes: { friendly_name: 'Output 1 Virtuve' }, last_changed: '2026-11-29T20:00:00Z' },
  ];
  const ha: FakeHa = { ...fakeHa({ states }), renderTemplate: async () => JSON.stringify([['switch.kitchen', 'Virtuve', 'Output 1']]) };
  const app = buildApp({ db, verifier, ha, haEntities: ['switch.kitchen'], version: 'test' });
  const res = await app.inject({ url: '/api/apps/ha/entities', headers: await headers('admin@example.com') });
  const [e] = res.json().entities;
  assert.equal(e.name, 'Virtuve');
  assert.equal(e.area, 'Virtuve');
});

test('missingEntities lists whitelisted IDs that HA does not know', () => {
  assert.deepEqual(missingEntities(['light.virtuve', 'Virtuve', 'light.typo'], STATES), ['Virtuve', 'light.typo']);
  assert.deepEqual(missingEntities(['light.virtuve'], STATES), []);
});

test('HA entities: 403 for user without the ha app', async () => {
  const { app } = setup();
  const res = await app.inject({ url: '/api/apps/ha/entities', headers: await headers('guest@example.com') });
  assert.equal(res.statusCode, 403);
});

test('HA entities: 502 when Home Assistant is down', async () => {
  const { app } = setup(fakeHa({ down: true }));
  const res = await app.inject({ url: '/api/apps/ha/entities', headers: await headers('admin@example.com') });
  assert.equal(res.statusCode, 502);
  assert.deepEqual(res.json(), { error: 'ha_unavailable' });
});
