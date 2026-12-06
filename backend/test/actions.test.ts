import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { CryptoKey } from 'jose';
import { buildApp } from '../src/app.js';
import { openDb, ensureAdmins, addUser, grantApp } from '../src/db.js';
import { HaUnavailableError, type HaApi, type HaState } from '../src/ha/client.js';
import type { AccessVerifier } from '../src/auth/access.js';
import { RateLimiter, toServiceCall, controlsFor } from '../src/apps/ha/actions.js';
import { buildPolicy, needsConfirm, isSecure } from '../src/apps/ha/policy.js';
import { SILENT } from '../src/apps/ha/notify.js';
import { makeKeys, sign, API_AUD, PORTAL_AUD } from './helpers.js';

const T = '2026-11-30T10:00:00Z';
const STATES: HaState[] = [
  { entity_id: 'light.virtuve', state: 'off', attributes: { friendly_name: 'Virtuve' }, last_changed: T },
  { entity_id: 'switch.light_kitchen_ceiling', state: 'off', attributes: { friendly_name: 'Kitchen' }, last_changed: T },
  { entity_id: 'cover.uz_ielu', state: 'closed', attributes: { friendly_name: 'Uz ielu', current_position: 0 }, last_changed: T },
  { entity_id: 'cover.garazas', state: 'closed', attributes: { friendly_name: 'Garāžas', device_class: 'garage' }, last_changed: T },
  { entity_id: 'climate.siltums', state: 'heat', attributes: { friendly_name: 'Siltums', temperature: 21 }, last_changed: T },
  { entity_id: 'lock.durvis', state: 'locked', attributes: { friendly_name: 'Durvis' }, last_changed: T },
];
const WHITELIST = ['light.virtuve', 'switch.light_kitchen_ceiling', 'cover.uz_ielu', 'cover.garazas', 'climate.siltums', 'lock.durvis', 'light.missing'];

function fakeHa(down = false) {
  const calls: { domain: string; service: string; data: Record<string, unknown> }[] = [];
  const ha: HaApi = {
    ping: async () => 'ok',
    getStates: async () => STATES,
    getState: async (id) => {
      if (down) throw new HaUnavailableError('down');
      return STATES.find((s) => s.entity_id === id) ?? null;
    },
    callService: async (domain, service, data) => {
      calls.push({ domain, service, data });
      const s = STATES.find((x) => x.entity_id === data['entity_id'])!;
      return [{ ...s, state: 'on' }];
    },
    renderTemplate: async () => '[]',
  };
  return { ha, calls };
}

let privateKey: CryptoKey;
let verifier: AccessVerifier;
beforeEach(async () => {
  ({ privateKey, verifier } = await makeKeys());
});

function setup(opts: { down?: boolean; confirm?: string[] } = {}) {
  const db = openDb(':memory:');
  ensureAdmins(db, ['admin@example.com']);
  addUser(db, 'user@example.com');
  addUser(db, 'viewer@example.com');
  grantApp(db, 'user@example.com', 'ha', 'user');
  grantApp(db, 'viewer@example.com', 'ha', 'viewer');
  const { ha, calls } = fakeHa(opts.down);
  const app = buildApp({ db, verifier, ha, haEntities: WHITELIST, haConfirmEntities: opts.confirm, notifier: SILENT, version: 't' });
  return { app, db, calls };
}

async function post(app: ReturnType<typeof setup>['app'], email: string, body: unknown, extra: Record<string, string> = {}) {
  return app.inject({
    method: 'POST',
    url: '/api/apps/ha/actions',
    headers: {
      'cf-access-jwt-assertion': await sign(privateKey, { aud: API_AUD }),
      'x-portal-user-jwt': await sign(privateKey, { aud: PORTAL_AUD, email }),
      'x-portal-client-ip': '203.0.113.7',
      'content-type': 'application/json',
      ...extra,
    },
    payload: JSON.stringify(body),
  });
}

const auditRows = (db: ReturnType<typeof setup>['db']) =>
  // node:sqlite rows have a null prototype; spread into plain objects for deepEqual
  (db.prepare('SELECT email, action, target, result, ip FROM audit_log ORDER BY id').all() as Record<string, string>[]).map((r) => ({ ...r }));

// ---- unit: action mapping ----

test('toServiceCall maps actions to HA services', () => {
  assert.deepEqual(toServiceCall('switch.a', 'toggle'), { domain: 'switch', service: 'toggle', data: { entity_id: 'switch.a' } });
  assert.deepEqual(toServiceCall('light.a', 'set_brightness', 40), {
    domain: 'light',
    service: 'turn_on',
    data: { entity_id: 'light.a', brightness_pct: 40 },
  });
  assert.deepEqual(toServiceCall('cover.a', 'set_position', 0).data, { entity_id: 'cover.a', position: 0 });
  assert.equal(toServiceCall('cover.a', 'stop').service, 'stop_cover');
  assert.deepEqual(toServiceCall('climate.a', 'set_temperature', 21.5).data, { entity_id: 'climate.a', temperature: 21.5 });
});

test('toServiceCall rejects unsupported actions and bad values', () => {
  for (const [id, action, value] of [
    ['light.a', 'open', undefined],
    ['lock.a', 'toggle', undefined], // locks are read-only
    ['light.a', 'set_brightness', 0],
    ['light.a', 'set_brightness', 101],
    ['light.a', 'set_brightness', 50.5],
    ['cover.a', 'set_position', undefined],
    ['climate.a', 'set_temperature', 21.3],
    ['climate.a', 'set_temperature', 31],
    ['switch.a', 'delete', undefined],
  ] as [string, string, number | undefined][]) {
    assert.throws(() => toServiceCall(id, action, value), /invalid_action/, `${id} ${action} ${value}`);
  }
});

test('needsConfirm / isSecure: gate/garage/door covers, configured and secure entities', () => {
  const s = (id: string, device_class?: string): HaState => ({ entity_id: id, state: 'closed', attributes: device_class ? { device_class } : {}, last_changed: T });
  const empty = buildPolicy({ whitelist: [] }, new Map());
  assert.equal(needsConfirm(s('cover.g', 'garage'), empty), true);
  assert.equal(isSecure(s('cover.g', 'garage'), empty), true);
  assert.equal(needsConfirm(s('cover.g', 'gate'), empty), true);
  assert.equal(needsConfirm(s('cover.b', 'blind'), empty), false);
  const configured = buildPolicy({ whitelist: [], confirmEntities: ['switch.vartu_motors'], secureEntities: ['switch.pagalma'] }, new Map());
  assert.equal(needsConfirm(s('switch.vartu_motors'), configured), true);
  assert.equal(isSecure(s('switch.vartu_motors'), configured), false);
  // secure implies confirmation until the fingerprint step-up exists
  assert.equal(needsConfirm(s('switch.pagalma'), configured), true);
  assert.equal(isSecure(s('switch.pagalma'), configured), true);
  assert.deepEqual(controlsFor('lock.x'), []);
});

test('RateLimiter allows `limit` per window', () => {
  const r = new RateLimiter(2, 1000);
  assert.equal(r.allow('a', 0), true);
  assert.equal(r.allow('a', 10), true);
  assert.equal(r.allow('a', 20), false);
  assert.equal(r.allow('b', 20), true);
  assert.equal(r.allow('a', 1500), true);
});

// ---- API ----

test('user toggles a whitelisted switch → HA service call + audit', async () => {
  const { app, db, calls } = setup();
  const res = await post(app, 'user@example.com', { entityId: 'switch.light_kitchen_ceiling', action: 'toggle' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().entity.entityId, 'switch.light_kitchen_ceiling');
  assert.equal(res.json().entity.state, 'on');
  assert.deepEqual(calls, [{ domain: 'switch', service: 'toggle', data: { entity_id: 'switch.light_kitchen_ceiling' } }]);
  assert.deepEqual(auditRows(db), [
    { email: 'user@example.com', action: 'toggle', target: 'switch.light_kitchen_ceiling', result: 'ok', ip: '203.0.113.7' },
  ]);
});

test('entities expose controls for users, none for viewers', async () => {
  const { app } = setup();
  const get = async (email: string) =>
    (
      await app.inject({
        url: '/api/apps/ha/entities',
        headers: {
          'cf-access-jwt-assertion': await sign(privateKey, { aud: API_AUD }),
          'x-portal-user-jwt': await sign(privateKey, { aud: PORTAL_AUD, email }),
        },
      })
    ).json().entities as { entityId: string; controls: string[]; requiresConfirm: boolean }[];
  const byId = (list: Awaited<ReturnType<typeof get>>, id: string) => list.find((e) => e.entityId === id)!;
  const user = await get('user@example.com');
  assert.deepEqual(byId(user, 'cover.uz_ielu').controls, ['open', 'close', 'stop', 'set_position']);
  assert.equal(byId(user, 'cover.garazas').requiresConfirm, true);
  assert.deepEqual(byId(user, 'lock.durvis').controls, []);
  const viewer = await get('viewer@example.com');
  assert.deepEqual(byId(viewer, 'switch.light_kitchen_ceiling').controls, []);
});

test('viewer cannot act (403, audited)', async () => {
  const { app, db, calls } = setup();
  const res = await post(app, 'viewer@example.com', { entityId: 'switch.light_kitchen_ceiling', action: 'toggle' });
  assert.equal(res.statusCode, 403);
  assert.equal(calls.length, 0);
  assert.equal(auditRows(db)[0]!.result, 'forbidden');
});

test('entity not on the whitelist → 403, HA never called', async () => {
  const { app, calls } = setup();
  const res = await post(app, 'admin@example.com', { entityId: 'switch.secret_heater', action: 'turn_on' });
  assert.equal(res.statusCode, 403);
  assert.deepEqual(res.json(), { error: 'forbidden' });
  assert.equal(calls.length, 0);
});

test('unsupported action / bad value → 400 invalid_action', async () => {
  const { app, calls } = setup();
  assert.equal((await post(app, 'admin@example.com', { entityId: 'lock.durvis', action: 'toggle' })).json().error, 'invalid_action');
  const r = await post(app, 'admin@example.com', { entityId: 'light.virtuve', action: 'set_brightness', value: 500 });
  assert.equal(r.statusCode, 400);
  assert.equal(calls.length, 0);
});

test('garage door needs confirm: 409 without, 200 with', async () => {
  const { app, calls } = setup();
  const no = await post(app, 'admin@example.com', { entityId: 'cover.garazas', action: 'open' });
  assert.equal(no.statusCode, 409);
  assert.deepEqual(no.json(), { error: 'confirmation_required' });
  assert.equal(calls.length, 0);
  const yes = await post(app, 'admin@example.com', { entityId: 'cover.garazas', action: 'open', confirm: true });
  assert.equal(yes.statusCode, 200);
  assert.deepEqual(calls[0], { domain: 'cover', service: 'open_cover', data: { entity_id: 'cover.garazas' } });
});

test('ha_confirm_entities option forces confirmation on any entity', async () => {
  const { app } = setup({ confirm: ['switch.light_kitchen_ceiling'] });
  const res = await post(app, 'admin@example.com', { entityId: 'switch.light_kitchen_ceiling', action: 'toggle' });
  assert.equal(res.statusCode, 409);
});

test('whitelisted but missing in HA → 404', async () => {
  const { app } = setup();
  const res = await post(app, 'admin@example.com', { entityId: 'light.missing', action: 'toggle' });
  assert.equal(res.statusCode, 404);
});

test('HA down → 502', async () => {
  const { app } = setup({ down: true });
  const res = await post(app, 'admin@example.com', { entityId: 'switch.light_kitchen_ceiling', action: 'toggle' });
  assert.equal(res.statusCode, 502);
  assert.deepEqual(res.json(), { error: 'ha_unavailable' });
});

test('rate limit: 31st action within a minute → 429', async () => {
  const { app } = setup();
  for (let i = 0; i < 30; i++) {
    assert.equal((await post(app, 'user@example.com', { entityId: 'switch.light_kitchen_ceiling', action: 'toggle' })).statusCode, 200);
  }
  const res = await post(app, 'user@example.com', { entityId: 'switch.light_kitchen_ceiling', action: 'toggle' });
  assert.equal(res.statusCode, 429);
  assert.deepEqual(res.json(), { error: 'rate_limited' });
});

test('non-JSON body is rejected (415), invalid shape is 400', async () => {
  const { app } = setup();
  const form = await post(app, 'admin@example.com', 'entityId=x', { 'content-type': 'application/x-www-form-urlencoded' });
  assert.equal(form.statusCode, 415);
  const bad = await post(app, 'admin@example.com', { action: 'toggle' });
  assert.equal(bad.statusCode, 400);
});

test('POST without auth → 401', async () => {
  const { app } = setup();
  const res = await app.inject({ method: 'POST', url: '/api/apps/ha/actions', payload: { entityId: 'x.y', action: 'toggle' } });
  assert.equal(res.statusCode, 401);
});

test('voice commands are marked in the audit log; unknown sources are rejected', async () => {
  const { app, db } = setup();
  const res = await post(app, 'user@example.com', { entityId: 'switch.light_kitchen_ceiling', action: 'turn_off', source: 'balss' });
  assert.equal(res.statusCode, 200);
  const viewer = await post(app, 'viewer@example.com', { entityId: 'switch.light_kitchen_ceiling', action: 'turn_off', source: 'balss' });
  assert.equal(viewer.statusCode, 403);
  assert.deepEqual(
    auditRows(db).map((r) => r.result),
    ['ok (balss)', 'forbidden (balss)'],
  );
  const bad = await post(app, 'user@example.com', { entityId: 'switch.light_kitchen_ceiling', action: 'turn_off', source: 'evil' });
  assert.equal(bad.statusCode, 400);
});

test('entities carry HA aliases from the meta source', async () => {
  const db = openDb(':memory:');
  ensureAdmins(db, ['admin@example.com']);
  const { ha } = fakeHa();
  const app = buildApp({
    db,
    verifier,
    ha,
    haEntities: WHITELIST,
    notifier: SILENT,
    version: 't',
    metaSource: { load: async () => {}, get: (id) => (id === 'light.virtuve' ? { area: 'Virtuve', device: '', aliases: ['Griesti'] } : { area: '', device: '' }) },
  });
  const res = await app.inject({
    url: '/api/apps/ha/entities',
    headers: {
      'cf-access-jwt-assertion': await sign(privateKey, { aud: API_AUD }),
      'x-portal-user-jwt': await sign(privateKey, { aud: PORTAL_AUD, email: 'admin@example.com' }),
    },
  });
  const list = res.json().entities as { entityId: string; aliases?: string[]; area?: string }[];
  assert.deepEqual(list.find((e) => e.entityId === 'light.virtuve')?.aliases, ['Griesti']);
  assert.equal(list.find((e) => e.entityId === 'cover.uz_ielu')?.aliases, undefined);
});
