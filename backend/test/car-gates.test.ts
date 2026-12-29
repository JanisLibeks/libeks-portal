import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as signData, type KeyObject } from 'node:crypto';
import type { CryptoKey } from 'jose';
import { buildApp } from '../src/app.js';
import { openDb, ensureAdmins } from '../src/db.js';
import type { HaApi, HaState } from '../src/ha/client.js';
import type { AccessVerifier } from '../src/auth/access.js';
import { createDevice } from '../src/apps/car/store.js';
import { addCredential } from '../src/auth/webauthn-store.js';
import { distanceM, keyFingerprint, FIX_MAX_AGE_MS } from '../src/apps/car/gates.js';
import { makeKeys, sign, API_AUD, PORTAL_AUD } from './helpers.js';

// Gates from Android Auto (user decisions 2026-12-29): Pagalma + Ciemata near home, garage with the fingerprint key.
const HOME = { lat: 56.95, lon: 24.1 };
// As in Home Assistant: the yard and garage gates are relays (switches), the village gate is a script.
const PAGALMS = 'switch.pagalma_varti';
const CIEMATS = 'script.ciemata_varti';
const GARAZA = 'switch.garazas_varti';
const LAMP = 'switch.lamp';
const BLIND = 'cover.blind';
const HIDDEN = 'cover.not_exposed';

let privateKey: CryptoKey;
let verifier: AccessVerifier;
beforeEach(async () => {
  ({ privateKey, verifier } = await makeKeys());
});

let challengeSeq = 0;
/** Fake WebAuthn: a response is valid when it echoes the challenge. */
const fakeCrypto = {
  authenticationOptions: async () => ({ challenge: `c-${++challengeSeq}` }),
  verifyAuthentication: async (i: { response: unknown; expectedChallenge: string; credential: { counter: number } }) => ({
    verified: (i.response as { challenge?: string }).challenge === i.expectedChallenge,
    newCounter: i.credential.counter + 1,
  }),
} as never;

function setup(opts: { remoteOff?: boolean; noHome?: boolean; webauthn?: boolean } = {}) {
  const db = openDb(':memory:');
  ensureAdmins(db, ['admin@example.com']);
  const calls: { domain: string; service: string; data: Record<string, unknown> }[] = [];
  const states: Record<string, HaState> = {
    'zone.home': { entity_id: 'zone.home', state: '0', attributes: opts.noHome ? {} : { latitude: HOME.lat, longitude: HOME.lon } } as HaState,
    [PAGALMS]: { entity_id: PAGALMS, state: 'off', attributes: { friendly_name: 'Pagalma vārti' } } as HaState,
    [CIEMATS]: { entity_id: CIEMATS, state: 'off', attributes: { friendly_name: 'Ciemata vārti' } } as HaState,
    [GARAZA]: { entity_id: GARAZA, state: 'off', attributes: { friendly_name: 'Garāžas vārti' } } as HaState,
    'input_boolean.portal_remote_access': { entity_id: 'input_boolean.portal_remote_access', state: opts.remoteOff ? 'off' : 'on', attributes: {} } as HaState,
  };
  const ha: HaApi = {
    ping: async () => 'ok',
    getStates: async () => Object.values(states),
    getState: async (id: string) => states[id] ?? null,
    callService: async (domain, service, data) => {
      // portal notices go through HA too; only device calls count here
      if (domain !== 'persistent_notification' && domain !== 'notify') calls.push({ domain, service, data: data ?? {} });
      return [];
    },
    renderTemplate: async () => '[]',
  };
  const app = buildApp({
    db,
    verifier,
    ha,
    haEntities: [PAGALMS, CIEMATS, GARAZA, LAMP, BLIND],
    haSecureEntities: [PAGALMS, CIEMATS, GARAZA],
    killSwitchEntity: 'input_boolean.portal_remote_access',
    remoteSwitchTtlMs: 0,
    webauthn: opts.webauthn ? { rpId: 'libeks.eu', origin: 'https://libeks.eu', crypto: fakeCrypto } : undefined,
    version: 'test',
  });
  const { device, token } = createDevice(db, 'Pixel', 'admin@example.com', new Date());
  return { app, db, calls, token, deviceId: device.id };
}

const phone = async (token: string) => ({ 'cf-access-jwt-assertion': await sign(privateKey, { aud: API_AUD }), authorization: `Bearer ${token}` });
const admin = async () => ({
  'cf-access-jwt-assertion': await sign(privateKey, { aud: API_AUD }),
  'x-portal-user-jwt': await sign(privateKey, { aud: PORTAL_AUD, email: 'admin@example.com' }),
});

const ecKeys = () => generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const spki = (k: KeyObject) => k.export({ format: 'der', type: 'spki' }).toString('base64');

async function registeredAndApproved(s: ReturnType<typeof setup>) {
  const plain = ecKeys();
  const bio = ecKeys();
  const reg = await s.app.inject({ method: 'POST', url: '/api/car/gates/register', headers: await phone(s.token), payload: { plainKey: spki(plain.publicKey), bioKey: spki(bio.publicKey) } });
  assert.equal(reg.statusCode, 201, reg.body);
  const fingerprint = reg.json().fingerprint as string;
  const ok = await s.app.inject({
    method: 'POST',
    url: `/api/apps/car/devices/${s.deviceId}/gates`,
    headers: await admin(),
    payload: { fingerprint, grants: [{ entityId: PAGALMS, rule: 'near-home' }, { entityId: CIEMATS, rule: 'near-home' }, { entityId: GARAZA, rule: 'fingerprint' }] },
  });
  assert.equal(ok.statusCode, 200, ok.body);
  return { plain, bio, fingerprint };
}

async function act(s: ReturnType<typeof setup>, entityId: string, key: KeyObject, where?: { lat: number; lon: number; accuracy?: number; fixAt?: number }, tamper?: (p: Record<string, unknown>) => void) {
  const ch = await s.app.inject({ method: 'POST', url: '/api/car/gates/challenge', headers: await phone(s.token), payload: { entityId } });
  if (ch.statusCode !== 200) return ch;
  const { challengeId, nonce, action } = ch.json();
  const p: Record<string, unknown> = { v: 1, challengeId, nonce, entityId, action };
  if (where) Object.assign(p, { lat: where.lat, lon: where.lon, accuracy: where.accuracy ?? 12, fixAt: where.fixAt ?? Date.now() });
  tamper?.(p);
  const payload = JSON.stringify(p);
  const signature = signData('sha256', Buffer.from(payload), key).toString('base64');
  return s.app.inject({ method: 'POST', url: '/api/car/gates/action', headers: await phone(s.token), payload: { payload, signature } });
}

const near = { lat: HOME.lat + 0.001, lon: HOME.lon }; // ~110 m
const far = { lat: HOME.lat + 0.05, lon: HOME.lon }; // ~5.5 km

test('needs the Access service token and a known device token', async () => {
  const s = setup();
  assert.equal((await s.app.inject({ method: 'GET', url: '/api/car/gates', headers: { authorization: `Bearer ${s.token}` } })).statusCode, 401);
  assert.equal((await s.app.inject({ method: 'GET', url: '/api/car/gates', headers: await phone('lc_wrongwrongwrongwrongwrong') })).statusCode, 401);
  const r = await s.app.inject({ method: 'GET', url: '/api/car/gates', headers: await phone(s.token) });
  assert.equal(r.statusCode, 200);
  assert.deepEqual(r.json(), { status: 'none', gates: [] });
});

test('register → pending until an admin approves the shown fingerprint; then the phone lists its gates', async () => {
  const s = setup();
  const plain = ecKeys();
  const bio = ecKeys();
  const reg = await s.app.inject({ method: 'POST', url: '/api/car/gates/register', headers: await phone(s.token), payload: { plainKey: spki(plain.publicKey), bioKey: spki(bio.publicKey) } });
  assert.equal(reg.json().status, 'pending');
  assert.equal(reg.json().fingerprint, keyFingerprint({ plain: spki(plain.publicKey), bio: spki(bio.publicKey) }));
  assert.equal((await s.app.inject({ method: 'GET', url: '/api/car/gates', headers: await phone(s.token) })).json().status, 'pending');
  // nothing granted yet: no challenge
  assert.equal((await s.app.inject({ method: 'POST', url: '/api/car/gates/challenge', headers: await phone(s.token), payload: { entityId: PAGALMS } })).statusCode, 403);
  // wrong fingerprint = the admin is looking at other keys
  const wrong = await s.app.inject({ method: 'POST', url: `/api/apps/car/devices/${s.deviceId}/gates`, headers: await admin(), payload: { fingerprint: '0000-0000-0000-0000', grants: [{ entityId: PAGALMS, rule: 'near-home' }] } });
  assert.equal(wrong.statusCode, 409);
  // only exposed entities, known rules
  const hidden = await s.app.inject({ method: 'POST', url: `/api/apps/car/devices/${s.deviceId}/gates`, headers: await admin(), payload: { fingerprint: reg.json().fingerprint, grants: [{ entityId: HIDDEN, rule: 'near-home' }] } });
  assert.equal(hidden.statusCode, 400);
  const badRule = await s.app.inject({ method: 'POST', url: `/api/apps/car/devices/${s.deviceId}/gates`, headers: await admin(), payload: { fingerprint: reg.json().fingerprint, grants: [{ entityId: PAGALMS, rule: 'always' }] } });
  assert.equal(badRule.statusCode, 400);
  const ok = await s.app.inject({ method: 'POST', url: `/api/apps/car/devices/${s.deviceId}/gates`, headers: await admin(), payload: { fingerprint: reg.json().fingerprint, grants: [{ entityId: PAGALMS, rule: 'near-home' }, { entityId: GARAZA, rule: 'fingerprint' }] } });
  assert.equal(ok.statusCode, 200);
  const list = (await s.app.inject({ method: 'GET', url: '/api/car/gates', headers: await phone(s.token) })).json();
  assert.equal(list.status, 'approved');
  assert.deepEqual(
    list.gates.map((g: { entityId: string; name: string; rule: string; action: string }) => [g.entityId, g.name, g.rule, g.action]),
    [
      [GARAZA, 'Garāžas vārti', 'fingerprint', 'toggle'],
      [PAGALMS, 'Pagalma vārti', 'near-home', 'toggle'],
    ],
  );
});

test('the phone cannot approve itself: admin routes need an admin user', async () => {
  const s = setup();
  assert.equal((await s.app.inject({ method: 'GET', url: '/api/apps/car/gates', headers: await phone(s.token) })).statusCode, 401);
  const r = await s.app.inject({ method: 'POST', url: `/api/apps/car/devices/${s.deviceId}/gates`, headers: await phone(s.token), payload: { fingerprint: 'x', grants: [] } });
  assert.equal(r.statusCode, 401);
});

test('near home + plain key opens Pagalma and runs the Ciemata script', async () => {
  const s = setup();
  const { plain } = await registeredAndApproved(s);
  const r = await act(s, PAGALMS, plain.privateKey, near);
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().name, 'Pagalma vārti');
  assert.ok(r.json().distanceM > 50 && r.json().distanceM < 200);
  const c = await act(s, CIEMATS, plain.privateKey, near);
  assert.equal(c.statusCode, 200, c.body);
  assert.deepEqual(s.calls, [
    { domain: 'switch', service: 'toggle', data: { entity_id: PAGALMS } },
    { domain: 'script', service: 'turn_on', data: { entity_id: CIEMATS } },
  ]);
  const log = s.db.prepare("SELECT result FROM audit_log WHERE app = 'ha' ORDER BY id").all() as { result: string }[];
  assert.match(log[0]!.result, /^ok \d+ m \(auto:Pixel\)$/);
});

test('near home: far away, old fix, poor accuracy, no location or unknown home are refused — nothing is called', async () => {
  const s = setup();
  const { plain } = await registeredAndApproved(s);
  const farR = await act(s, PAGALMS, plain.privateKey, far);
  assert.equal(farR.statusCode, 403);
  assert.equal(farR.json().error, 'not_near_home');
  assert.ok(farR.json().distanceM > 5000);
  assert.equal((await act(s, PAGALMS, plain.privateKey, { ...near, fixAt: Date.now() - FIX_MAX_AGE_MS - 1000 })).json().error, 'location_stale');
  assert.equal((await act(s, PAGALMS, plain.privateKey, { ...near, fixAt: Date.now() + 60_000 })).json().error, 'location_stale');
  assert.equal((await act(s, PAGALMS, plain.privateKey, { ...near, accuracy: 400 })).json().error, 'location_inaccurate');
  assert.equal((await act(s, PAGALMS, plain.privateKey)).json().error, 'location_required');
  assert.equal(s.calls.length, 0);

  const s2 = setup({ noHome: true });
  const k2 = await registeredAndApproved(s2);
  assert.equal((await act(s2, PAGALMS, k2.plain.privateKey, near)).json().error, 'home_unknown');
  assert.equal(s2.calls.length, 0);
});

test('garage needs the fingerprint key: the plain key is refused even at home', async () => {
  const s = setup();
  const { plain, bio } = await registeredAndApproved(s);
  const r = await act(s, GARAZA, plain.privateKey, near);
  assert.equal(r.statusCode, 403);
  assert.equal(r.json().error, 'bad_signature');
  const ok = await act(s, GARAZA, bio.privateKey);
  assert.equal(ok.statusCode, 200, ok.body);
  // and the fingerprint key does not open a near-home gate (each rule has its own key)
  assert.equal((await act(s, PAGALMS, bio.privateKey, near)).json().error, 'bad_signature');
  assert.deepEqual(s.calls, [{ domain: 'switch', service: 'toggle', data: { entity_id: GARAZA } }]);
});

test('signatures and challenges: other keys, edited payloads, reuse and other entities are refused', async () => {
  const s = setup();
  const { plain } = await registeredAndApproved(s);
  const stranger = ecKeys();
  assert.equal((await act(s, PAGALMS, stranger.privateKey, near)).json().error, 'bad_signature');
  // the payload is edited after signing (moved closer to home)
  const ch = await s.app.inject({ method: 'POST', url: '/api/car/gates/challenge', headers: await phone(s.token), payload: { entityId: PAGALMS } });
  const { challengeId, nonce, action } = ch.json();
  const signed = JSON.stringify({ v: 1, challengeId, nonce, entityId: PAGALMS, action, ...far, accuracy: 10, fixAt: Date.now() });
  const sig = signData('sha256', Buffer.from(signed), plain.privateKey).toString('base64');
  const edited = signed.replace(String(far.lat), String(near.lat));
  const r1 = await s.app.inject({ method: 'POST', url: '/api/car/gates/action', headers: await phone(s.token), payload: { payload: edited, signature: sig } });
  assert.equal(r1.json().error, 'bad_signature');
  // the challenge was used by that attempt: the original signed payload cannot be replayed either
  const r2 = await s.app.inject({ method: 'POST', url: '/api/car/gates/action', headers: await phone(s.token), payload: { payload: signed, signature: sig } });
  assert.equal(r2.json().error, 'bad_challenge');
  // a challenge for Pagalma does not open Ciemata
  assert.equal((await act(s, PAGALMS, plain.privateKey, near, (p) => (p.entityId = CIEMATS))).json().error, 'bad_challenge');
  // another action than the one the challenge was made for
  assert.equal((await act(s, PAGALMS, plain.privateKey, near, (p) => (p.action = 'close'))).json().error, 'bad_challenge');
  // an entity that was not granted
  assert.equal((await s.app.inject({ method: 'POST', url: '/api/car/gates/challenge', headers: await phone(s.token), payload: { entityId: HIDDEN } })).statusCode, 403);
  assert.equal(s.calls.length, 0);
});

test('new keys or a revoke drop the approval; a revoked device token stops everything', async () => {
  const s = setup();
  const { plain } = await registeredAndApproved(s);
  // revoke the gates in the portal
  assert.equal((await s.app.inject({ method: 'POST', url: `/api/apps/car/devices/${s.deviceId}/gates/delete`, headers: await admin(), payload: {} })).statusCode, 200);
  assert.equal((await s.app.inject({ method: 'GET', url: '/api/car/gates', headers: await phone(s.token) })).json().status, 'pending');
  assert.equal((await act(s, PAGALMS, plain.privateKey, near)).statusCode, 403);

  const s2 = setup();
  await registeredAndApproved(s2);
  // re-registering other keys (e.g. a copied device token on another phone) needs a new approval
  const other = await s2.app.inject({ method: 'POST', url: '/api/car/gates/register', headers: await phone(s2.token), payload: { plainKey: spki(ecKeys().publicKey), bioKey: spki(ecKeys().publicKey) } });
  assert.equal(other.json().status, 'pending');
  assert.equal((await s2.app.inject({ method: 'POST', url: '/api/car/gates/challenge', headers: await phone(s2.token), payload: { entityId: PAGALMS } })).statusCode, 403);

  const s3 = setup();
  const k3 = await registeredAndApproved(s3);
  assert.equal((await s3.app.inject({ method: 'POST', url: `/api/apps/car/devices/${s3.deviceId}/delete`, headers: await admin(), payload: {} })).statusCode, 200);
  assert.equal((await act(s3, PAGALMS, k3.plain.privateKey, near)).statusCode, 401);
});

test('rejects keys that are not P-256 public keys', async () => {
  const s = setup();
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const p = spki(ecKeys().publicKey);
  for (const body of [{ plainKey: 'abc', bioKey: p }, { plainKey: spki(rsa.publicKey), bioKey: p }, { plainKey: p, bioKey: p }]) {
    assert.equal((await s.app.inject({ method: 'POST', url: '/api/car/gates/register', headers: await phone(s.token), payload: body })).statusCode, 400);
  }
});

test('remote access switched off: car actions are refused like every other request from outside', async () => {
  const s = setup({ remoteOff: true });
  const r = await s.app.inject({ method: 'GET', url: '/api/car/gates', headers: await phone(s.token) });
  assert.equal(r.statusCode, 503);
  assert.equal(r.json().error, 'remote_disabled');
});

test('rate limit: at most 6 attempts a minute per phone', async () => {
  const s = setup();
  const { plain } = await registeredAndApproved(s);
  const codes: number[] = [];
  for (let i = 0; i < 7; i++) codes.push((await act(s, PAGALMS, plain.privateKey, far)).statusCode);
  assert.deepEqual(codes, [403, 403, 403, 403, 403, 403, 429]);
});

test('distance helper', () => {
  assert.ok(Math.abs(distanceM(56.95, 24.1, 56.951, 24.1) - 111) < 2);
  assert.equal(distanceM(1, 2, 1, 2), 0);
});

test('with passkeys on, approving a phone needs the admin fingerprint bound to that device', async () => {
  const s = setup({ webauthn: true });
  addCredential(s.db, { id: 'admin-phone', email: 'admin@example.com', publicKey: new Uint8Array([1]), counter: 0, transports: ['internal'], deviceName: 'Pixel' });
  const reg = await s.app.inject({ method: 'POST', url: '/api/car/gates/register', headers: await phone(s.token), payload: { plainKey: spki(ecKeys().publicKey), bioKey: spki(ecKeys().publicKey) } });
  const fingerprint = reg.json().fingerprint;
  const grants = [{ entityId: GARAZA, rule: 'fingerprint' }];
  const url = `/api/apps/car/devices/${s.deviceId}/gates`;
  const options = async (entityId: string) => {
    const r = await s.app.inject({ method: 'POST', url: '/api/webauthn/stepup/options', headers: await admin(), payload: { entityId, action: 'grant_car_gates' } });
    assert.equal(r.statusCode, 200, r.body);
    return { id: 'admin-phone', challenge: r.json().options.challenge as string };
  };
  assert.equal((await s.app.inject({ method: 'POST', url, headers: await admin(), payload: { fingerprint, grants } })).json().error, 'stepup_required');
  // a fingerprint for another device does not count
  const other = await options('cardevice:999');
  assert.equal((await s.app.inject({ method: 'POST', url, headers: await admin(), payload: { fingerprint, grants, stepUp: other } })).statusCode, 403);
  const ok = await s.app.inject({ method: 'POST', url, headers: await admin(), payload: { fingerprint, grants, stepUp: await options(`cardevice:${s.deviceId}`) } });
  assert.equal(ok.statusCode, 200, ok.body);
  const audit = s.db.prepare("SELECT action, result FROM audit_log WHERE app = 'car' ORDER BY id").all() as { action: string; result: string }[];
  assert.deepEqual(audit.map((a) => a.action), ['gate_keys_registered', 'grant_car_gates']);
  assert.equal(audit[1]!.result, `${GARAZA}=fingerprint`);
});

test('gate relays only with the secure mark: a lamp (also a switch) is neither offered nor accepted', async () => {
  const s = setup();
  const keys = { plainKey: spki(ecKeys().publicKey), bioKey: spki(ecKeys().publicKey) };
  const fingerprint = (await s.app.inject({ method: 'POST', url: '/api/car/gates/register', headers: await phone(s.token), payload: keys })).json().fingerprint;
  const list = (await s.app.inject({ method: 'GET', url: '/api/apps/car/gates', headers: await admin() })).json();
  assert.deepEqual(list.candidates, [BLIND, CIEMATS, GARAZA, PAGALMS].sort());
  const lamp = await s.app.inject({ method: 'POST', url: `/api/apps/car/devices/${s.deviceId}/gates`, headers: await admin(), payload: { fingerprint, grants: [{ entityId: LAMP, rule: 'near-home' }] } });
  assert.equal(lamp.statusCode, 400);
});
