import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { CryptoKey } from 'jose';
import { buildApp } from '../src/app.js';
import { openDb, ensureAdmins, addUser, grantApp } from '../src/db.js';
import type { HaApi, HaState } from '../src/ha/client.js';
import type { AccessVerifier } from '../src/auth/access.js';
import type { Notifier } from '../src/apps/ha/notify.js';
import type { WebAuthnCrypto } from '../src/auth/webauthn.js';
import {
  addCredential,
  ChallengeStore,
  checkEnrollmentCode,
  cleanDeviceName,
  listCredentials,
  MAX_CODE_ATTEMPTS,
  newEnrollmentCode,
  stepUpKey,
  CODE_TTL_MS,
} from '../src/auth/webauthn-store.js';
import { makeKeys, sign, API_AUD, PORTAL_AUD } from './helpers.js';

const T = '2026-11-30T10:00:00Z';
const STATES: HaState[] = [
  { entity_id: 'switch.light_kitchen_ceiling', state: 'off', attributes: { friendly_name: 'Virtuve' }, last_changed: T },
  { entity_id: 'cover.garazas', state: 'closed', attributes: { friendly_name: 'Garāžas', device_class: 'garage' }, last_changed: T },
  { entity_id: 'switch.pagalma_varti', state: 'off', attributes: { friendly_name: 'Pagalma' }, last_changed: T },
];

// ---------- fakes ----------

let seq = 0;
/** Fake crypto: a response is valid when it echoes the expected challenge (and isn't marked bad). */
const fakeCrypto: WebAuthnCrypto = {
  registrationOptions: async (i) =>
    ({ challenge: `reg-${++seq}`, rp: { id: i.rpId, name: i.rpName }, excludeCredentials: i.exclude }) as never,
  verifyRegistration: async (i) => {
    const r = i.response as { id: string; challenge: string; bad?: boolean };
    if (r.bad || r.challenge !== i.expectedChallenge || i.expectedOrigin !== 'https://libeks.eu' || i.expectedRpId !== 'libeks.eu') {
      return { verified: false };
    }
    return { verified: true, credential: { id: r.id, publicKey: new Uint8Array([1, 2, 3]), counter: 0, transports: ['internal'] } };
  },
  authenticationOptions: async (i) => ({ challenge: `auth-${++seq}`, rpId: i.rpId, allowCredentials: i.allow }) as never,
  verifyAuthentication: async (i) => {
    const r = i.response as { id: string; challenge: string; bad?: boolean };
    return { verified: !r.bad && r.challenge === i.expectedChallenge, newCounter: i.credential.counter + 1 };
  },
};

function fakeHa() {
  const calls: { domain: string; service: string; data: Record<string, unknown> }[] = [];
  const ha: HaApi = {
    ping: async () => 'ok',
    getStates: async () => STATES,
    getState: async (id) => STATES.find((s) => s.entity_id === id) ?? null,
    callService: async (domain, service, data) => {
      calls.push({ domain, service, data });
      const s = STATES.find((x) => x.entity_id === data['entity_id']);
      return s ? [{ ...s, state: 'on' }] : [];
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

function setup(opts: { webauthn?: boolean } = {}) {
  const db = openDb(':memory:');
  ensureAdmins(db, ['admin@example.com']);
  addUser(db, 'user@example.com');
  grantApp(db, 'user@example.com', 'ha', 'user');
  const { ha, calls } = fakeHa();
  const notices: string[] = [];
  const notifier: Notifier = { actionDone: () => {}, notice: (m) => notices.push(m) };
  const clock = { now: Date.parse('2026-11-30T10:00:00Z') };
  const app = buildApp({
    db,
    verifier,
    ha,
    haEntities: STATES.map((s) => s.entity_id),
    haSecureEntities: ['switch.pagalma_varti'],
    notifier,
    webauthn: opts.webauthn === false ? undefined : { rpId: 'libeks.eu', origin: 'https://libeks.eu', crypto: fakeCrypto, now: () => clock.now },
    version: 't',
  });
  return { app, db, calls, notices, clock };
}

type App = ReturnType<typeof setup>['app'];

async function req(app: App, method: 'GET' | 'POST', url: string, email: string, body?: unknown) {
  return app.inject({
    method,
    url,
    headers: {
      'cf-access-jwt-assertion': await sign(privateKey, { aud: API_AUD }),
      'x-portal-user-jwt': await sign(privateKey, { aud: PORTAL_AUD, email }),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    payload: body === undefined ? undefined : JSON.stringify(body),
  });
}

const enrolled = (db: ReturnType<typeof setup>['db'], email = 'admin@example.com', id = 'cred-1') =>
  addCredential(db, { id, email, publicKey: new Uint8Array([9]), counter: 5, transports: ['internal'], deviceName: 'Pixel' });

/** stepup/options → fake authenticator response for that challenge */
async function stepUp(app: App, email: string, binding: { entityId: string; action: string; value?: number }, id = 'cred-1') {
  const res = await req(app, 'POST', '/api/webauthn/stepup/options', email, binding);
  assert.equal(res.statusCode, 200, res.body);
  return { id, challenge: res.json().options.challenge as string };
}

// ---------- unit: store ----------

test('ChallengeStore: single use, expiry, pruning', () => {
  const s = new ChallengeStore(1000);
  s.put('a', 'c1', undefined, 0);
  assert.deepEqual(s.take('a', 500), { challenge: 'c1', data: undefined });
  assert.equal(s.take('a', 600), null, 'second take fails');
  s.put('b', 'c2', undefined, 0);
  assert.equal(s.take('b', 1000), null, 'expired at ttl');
  s.put('old', 'x', undefined, 0);
  s.put('new', 'y', undefined, 5000);
  assert.equal(s.size, 1, 'expired entries are pruned on put');
});

test('stepUpKey binds user, entity, action and value', () => {
  const k = (b: { entityId: string; action: string; value?: number }) => stepUpKey('A@x.lv', b);
  assert.equal(stepUpKey('A@x.lv', { entityId: 'cover.g', action: 'open' }), stepUpKey('a@x.lv', { entityId: 'cover.g', action: 'open' }));
  assert.notEqual(k({ entityId: 'cover.g', action: 'open' }), k({ entityId: 'cover.g', action: 'close' }));
  assert.notEqual(k({ entityId: 'cover.g', action: 'open' }), k({ entityId: 'cover.h', action: 'open' }));
  assert.notEqual(k({ entityId: 'cover.g', action: 'set_position', value: 10 }), k({ entityId: 'cover.g', action: 'set_position', value: 100 }));
});

test('enrolment code: ok, wrong guesses, lockout, expiry', () => {
  const db = openDb(':memory:');
  addUser(db, 'u@x.lv');
  const code = newEnrollmentCode(db, 'u@x.lv', 0);
  assert.match(code, /^\d{6}$/);
  const raw = db.prepare('SELECT code_hash FROM enrollment_codes').get() as { code_hash: string };
  assert.notEqual(raw.code_hash, code, 'only the hash is stored');
  assert.equal(checkEnrollmentCode(db, 'u@x.lv', code, 1), 'ok');
  assert.equal(checkEnrollmentCode(db, 'u@x.lv', code, 1), 'ok', 'checking does not consume');
  const wrong = code === '000000' ? '111111' : '000000';
  for (let i = 1; i < MAX_CODE_ATTEMPTS; i++) assert.equal(checkEnrollmentCode(db, 'u@x.lv', wrong, 1), 'invalid');
  assert.equal(checkEnrollmentCode(db, 'u@x.lv', wrong, 1), 'locked', 'last allowed wrong guess locks');
  assert.equal(checkEnrollmentCode(db, 'u@x.lv', code, 1), 'expired', 'code destroyed after lockout');

  const c2 = newEnrollmentCode(db, 'u@x.lv', 0);
  assert.equal(checkEnrollmentCode(db, 'u@x.lv', c2, CODE_TTL_MS + 1), 'expired');
  assert.equal(checkEnrollmentCode(db, 'u@x.lv', 'abc', 0), 'expired', 'no code at all');
  const c3 = newEnrollmentCode(db, 'u@x.lv', 0);
  assert.equal(checkEnrollmentCode(db, 'u@x.lv', 'not-a-code', 0), 'invalid');
  assert.equal(checkEnrollmentCode(db, 'u@x.lv', ` ${c3} `, 0), 'ok', 'whitespace trimmed');
});

test('cleanDeviceName', () => {
  assert.equal(cleanDeviceName('  Pixel\u0000 8  '), 'Pixel 8');
  assert.equal(cleanDeviceName(''), 'Tālrunis');
  assert.equal(cleanDeviceName(42), 'Tālrunis');
  assert.equal([...cleanDeviceName('ā'.repeat(60))].length, 40);
});

// ---------- API: enrolment ----------

test('full enrolment: code in HA → options → verify → stored, code consumed, notice sent', async () => {
  const { app, db, calls, notices } = setup();
  const start = await req(app, 'POST', '/api/webauthn/enroll/start', 'admin@example.com', {});
  assert.equal(start.statusCode, 200);
  const notif = calls.find((c) => c.domain === 'persistent_notification' && c.service === 'create');
  assert.ok(notif, 'code shown as HA persistent notification');
  const code = String(notif!.data['message']).match(/\*\*(\d{6})\*\*/)![1]!;

  const bad = await req(app, 'POST', '/api/webauthn/register/options', 'admin@example.com', { code: code === '000000' ? '111111' : '000000' });
  assert.equal(bad.statusCode, 403);
  assert.deepEqual(bad.json(), { error: 'invalid_code' });

  const opts = await req(app, 'POST', '/api/webauthn/register/options', 'admin@example.com', { code });
  assert.equal(opts.statusCode, 200);
  const challenge = opts.json().options.challenge as string;

  const verify = await req(app, 'POST', '/api/webauthn/register/verify', 'admin@example.com', {
    response: { id: 'new-cred', challenge },
    deviceName: 'Pixel 9',
  });
  assert.equal(verify.statusCode, 200, verify.body);
  assert.equal(verify.json().credential.deviceName, 'Pixel 9');
  assert.equal(listCredentials(db, 'admin@example.com').length, 1);
  assert.equal(notices.length, 1);
  assert.match(notices[0]!, /Pixel 9/);

  // code is consumed
  const again = await req(app, 'POST', '/api/webauthn/register/options', 'admin@example.com', { code });
  assert.equal(again.statusCode, 410);

  const list = await req(app, 'GET', '/api/webauthn/credentials', 'admin@example.com');
  assert.deepEqual(
    list.json().credentials.map((c: { id: string; deviceName: string }) => [c.id, c.deviceName]),
    [['new-cred', 'Pixel 9']],
  );
});

test('registration verify needs a fresh options call and the right challenge', async () => {
  const { app, calls } = setup();
  const none = await req(app, 'POST', '/api/webauthn/register/verify', 'admin@example.com', { response: { id: 'x', challenge: 'y' } });
  assert.equal(none.statusCode, 409);
  assert.deepEqual(none.json(), { error: 'registration_expired' });

  await req(app, 'POST', '/api/webauthn/enroll/start', 'admin@example.com', {});
  const code = String(calls.at(-1)!.data['message']).match(/\*\*(\d{6})\*\*/)![1]!;
  await req(app, 'POST', '/api/webauthn/register/options', 'admin@example.com', { code });
  const wrong = await req(app, 'POST', '/api/webauthn/register/verify', 'admin@example.com', { response: { id: 'x', challenge: 'forged' } });
  assert.equal(wrong.statusCode, 400);
  assert.deepEqual(wrong.json(), { error: 'registration_failed' });
});

test('enroll/start is limited to 3 codes per hour', async () => {
  const { app } = setup();
  for (let i = 0; i < 3; i++) assert.equal((await req(app, 'POST', '/api/webauthn/enroll/start', 'admin@example.com', {})).statusCode, 200);
  const res = await req(app, 'POST', '/api/webauthn/enroll/start', 'admin@example.com', {});
  assert.equal(res.statusCode, 429);
});

test('credentials can be removed, only your own', async () => {
  const { app, db } = setup();
  enrolled(db, 'admin@example.com', 'mine');
  enrolled(db, 'user@example.com', 'theirs');
  assert.equal((await req(app, 'POST', '/api/webauthn/credentials/theirs/delete', 'admin@example.com', {})).statusCode, 404);
  const res = await req(app, 'POST', '/api/webauthn/credentials/mine/delete', 'admin@example.com', {});
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { credentials: [] });
  assert.equal(listCredentials(db, 'user@example.com').length, 1);
});

// ---------- API: step-up gate on HA actions ----------

const action = (app: App, email: string, body: Record<string, unknown>) => req(app, 'POST', '/api/apps/ha/actions', email, body);

test('with step-up, secure entities show requiresStepUp and no confirm dialog', async () => {
  const { app } = setup();
  const res = await req(app, 'GET', '/api/apps/ha/entities', 'admin@example.com');
  const byId = Object.fromEntries(
    (res.json().entities as { entityId: string; requiresConfirm: boolean; requiresStepUp: boolean }[]).map((e) => [e.entityId, e]),
  );
  assert.equal(byId['cover.garazas']!.requiresStepUp, true);
  assert.equal(byId['cover.garazas']!.requiresConfirm, false);
  assert.equal(byId['switch.pagalma_varti']!.requiresStepUp, true);
  assert.equal(byId['switch.light_kitchen_ceiling']!.requiresStepUp, false);
});

test('without webauthn configured, secure entities still need confirmation', async () => {
  const { app } = setup({ webauthn: false });
  const res = await action(app, 'admin@example.com', { entityId: 'cover.garazas', action: 'open' });
  assert.equal(res.statusCode, 409);
  assert.deepEqual(res.json(), { error: 'confirmation_required' });
});

test('secure action without a registered phone → 409 stepup_enrollment_required', async () => {
  const { app, calls } = setup();
  const res = await action(app, 'admin@example.com', { entityId: 'cover.garazas', action: 'open' });
  assert.equal(res.statusCode, 409);
  assert.deepEqual(res.json(), { error: 'stepup_enrollment_required' });
  const opts = await req(app, 'POST', '/api/webauthn/stepup/options', 'admin@example.com', { entityId: 'cover.garazas', action: 'open' });
  assert.equal(opts.statusCode, 409);
  assert.equal(calls.length, 0);
});

test('secure action without stepUp → 409 stepup_required', async () => {
  const { app, db, calls } = setup();
  enrolled(db);
  const res = await action(app, 'admin@example.com', { entityId: 'cover.garazas', action: 'open' });
  assert.equal(res.statusCode, 409);
  assert.deepEqual(res.json(), { error: 'stepup_required' });
  assert.equal(calls.length, 0);
});

test('valid fingerprint → action runs, counter + last use updated; response cannot be replayed', async () => {
  const { app, db, calls } = setup();
  enrolled(db);
  const resp = await stepUp(app, 'admin@example.com', { entityId: 'cover.garazas', action: 'open' });
  const ok = await action(app, 'admin@example.com', { entityId: 'cover.garazas', action: 'open', stepUp: resp });
  assert.equal(ok.statusCode, 200, ok.body);
  assert.deepEqual(calls, [{ domain: 'cover', service: 'open_cover', data: { entity_id: 'cover.garazas' } }]);
  const cred = listCredentials(db, 'admin@example.com')[0]!;
  assert.equal(cred.counter, 6);
  assert.ok(cred.lastUsedAt);

  const replay = await action(app, 'admin@example.com', { entityId: 'cover.garazas', action: 'open', stepUp: resp });
  assert.equal(replay.statusCode, 403);
  assert.deepEqual(replay.json(), { error: 'stepup_failed' });
  assert.equal(calls.length, 1);
});

test('fingerprint is bound to the exact action and expires after 60 s', async () => {
  const { app, db, calls, clock } = setup();
  enrolled(db);
  // approved "open", tries "close"
  const forOpen = await stepUp(app, 'admin@example.com', { entityId: 'cover.garazas', action: 'open' });
  assert.equal((await action(app, 'admin@example.com', { entityId: 'cover.garazas', action: 'close', stepUp: forOpen })).statusCode, 403);
  // approved for another entity
  const forSwitch = await stepUp(app, 'admin@example.com', { entityId: 'switch.pagalma_varti', action: 'toggle' });
  assert.equal((await action(app, 'admin@example.com', { entityId: 'cover.garazas', action: 'open', stepUp: forSwitch })).statusCode, 403);
  // expired
  const late = await stepUp(app, 'admin@example.com', { entityId: 'cover.garazas', action: 'open' });
  clock.now += 61_000;
  assert.equal((await action(app, 'admin@example.com', { entityId: 'cover.garazas', action: 'open', stepUp: late })).statusCode, 403);
  // bad signature
  const bad = await stepUp(app, 'admin@example.com', { entityId: 'cover.garazas', action: 'open' });
  assert.equal((await action(app, 'admin@example.com', { entityId: 'cover.garazas', action: 'open', stepUp: { ...bad, bad: true } })).statusCode, 403);
  // someone else's credential id
  enrolled(db, 'user@example.com', 'cred-user');
  const other = await stepUp(app, 'admin@example.com', { entityId: 'cover.garazas', action: 'open' });
  assert.equal(
    (await action(app, 'admin@example.com', { entityId: 'cover.garazas', action: 'open', stepUp: { ...other, id: 'cred-user' } })).statusCode,
    403,
  );
  assert.equal(calls.length, 0);
});

test('non-secure entities never need a fingerprint', async () => {
  const { app, db, calls } = setup();
  enrolled(db);
  const res = await action(app, 'admin@example.com', { entityId: 'switch.light_kitchen_ceiling', action: 'toggle' });
  assert.equal(res.statusCode, 200);
  assert.equal(calls.length, 1);
});
