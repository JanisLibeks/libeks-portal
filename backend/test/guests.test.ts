import { test, beforeEach } from 'node:test';
import { addCredential } from '../src/auth/webauthn-store.js';
import assert from 'node:assert/strict';
import type { CryptoKey } from 'jose';
import { buildApp } from '../src/app.js';
import { openDb, ensureAdmins, addUser, grantApp } from '../src/db.js';
import type { HaApi, HaState } from '../src/ha/client.js';
import type { AccessVerifier } from '../src/auth/access.js';
import type { Notifier } from '../src/apps/ha/notify.js';
import { notifyPayload } from '../src/apps/ha/notify.js';
import type { AccessSync } from '../src/guests/cloudflare.js';
import { CloudflareAccessSync, groupInclude, NOBODY_RULE, cloudflareConfigured } from '../src/guests/cloudflare.js';
import { parseGuestInput } from '../src/guests/validate.js';
import { guestStatus } from '../src/guests/store.js';
import type { ApprovalGuard } from '../src/guests/service.js';
import { makeKeys, sign, API_AUD, PORTAL_AUD } from './helpers.js';

const T0 = new Date('2026-12-01T10:00:00Z');
const HOUR = 3600_000;
const st = (id: string, state = 'off', attributes: Record<string, unknown> = {}): HaState => ({
  entity_id: id,
  state,
  attributes: { friendly_name: id.split('.')[1], ...attributes },
  last_changed: T0.toISOString(),
});
const STATES = [st('switch.light_a'), st('switch.light_b'), st('switch.pagalma_varti'), st('cover.garaza', 'closed', { device_class: 'garage' })];
const ADMIN = 'admin@example.com';
const GUEST = 'guest@example.com';

let privateKey: CryptoKey;
let verifier: AccessVerifier;
beforeEach(async () => {
  ({ privateKey, verifier } = await makeKeys());
});

let challengeSeq = 0;
/** Fake WebAuthn: a response is valid when it echoes the challenge. Registration is never used here. */
const adminOnlyCrypto = {
  authenticationOptions: async () => ({ challenge: `c-${++challengeSeq}` }),
  verifyAuthentication: async (i: { response: unknown; expectedChallenge: string; credential: { counter: number } }) => ({
    verified: (i.response as { challenge?: string }).challenge === i.expectedChallenge,
    newCounter: i.credential.counter + 1,
  }),
} as never;

function setup(opts: { guard?: ApprovalGuard; killSwitchOff?: boolean; webauthn?: boolean } = {}) {
  let now = T0;
  const db = openDb(':memory:');
  ensureAdmins(db, [ADMIN]);
  addUser(db, 'user@example.com');
  grantApp(db, 'user@example.com', 'ha');
  const calls: { domain: string; service: string; data: Record<string, unknown> }[] = [];
  const states = [...STATES, st('input_boolean.portal_remote_access', opts.killSwitchOff ? 'off' : 'on')];
  const ha: HaApi = {
    ping: async () => 'ok',
    getStates: async () => states,
    getState: async (id) => states.find((s) => s.entity_id === id) ?? null,
    callService: async (domain, service, data) => {
      calls.push({ domain, service, data });
      return [];
    },
    renderTemplate: async () => '[]',
  };
  const sent: { message: string; url?: string }[] = [];
  const done: { who: string; entityName: string; action: string }[] = [];
  const notifier: Notifier = { actionDone: (i) => done.push(i), send: (i) => sent.push(i) };
  const cf: { set: string[][]; revoked: string[] } = { set: [], revoked: [] };
  const accessSync: AccessSync = {
    enabled: true,
    setGroupEmails: async (e) => void cf.set.push([...e]),
    revokeUser: async (e) => void cf.revoked.push(e),
  };
  const app = buildApp({
    db,
    verifier,
    ha,
    haEntities: ['switch.light_a', 'switch.light_b', 'switch.pagalma_varti', 'cover.garaza'],
    haSecureEntities: ['switch.pagalma_varti'],
    killSwitchEntity: 'input_boolean.portal_remote_access',
    remoteSwitchTtlMs: 0,
    notifier,
    accessSync,
    approvalGuard: opts.guard,
    // only the admin's fingerprint (guest invitations) reaches this fake; guests never do
    webauthn: opts.webauthn ? { rpId: 'libeks.eu', origin: 'https://libeks.eu', crypto: adminOnlyCrypto } : undefined,
    now: () => now,
    version: 't',
  });
  return { app, db, states, calls, sent, done, cf, advance: (ms: number) => (now = new Date(now.getTime() + ms)) };
}

async function req(app: ReturnType<typeof setup>['app'], email: string, method: 'GET' | 'POST', url: string, body?: unknown) {
  const res = await app.inject({
    method,
    url,
    headers: {
      'cf-access-jwt-assertion': await sign(privateKey, { aud: API_AUD }),
      'x-portal-user-jwt': await sign(privateKey, { aud: PORTAL_AUD, email }),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    payload: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.statusCode, body: res.body ? res.json() : undefined };
}

/** The admin's phone answers the step-up for inviting `email` (registers a fake credential first). */
async function adminFingerprint(s: { app: ReturnType<typeof setup>['app']; db: ReturnType<typeof setup>['db'] }, email = GUEST) {
  if (!(s.db.prepare('SELECT 1 FROM webauthn_credentials WHERE email = ?').get(ADMIN))) {
    addCredential(s.db, { id: 'admin-phone', email: ADMIN, publicKey: new Uint8Array([1]), counter: 0, transports: ['internal'], deviceName: 'Pixel' });
  }
  const opt = await req(s.app, ADMIN, 'POST', '/api/webauthn/stepup/options', { entityId: `guest:${email}`, action: 'create_guest' });
  assert.equal(opt.status, 200);
  return { id: 'admin-phone', challenge: opt.body.options.challenge as string };
}

async function invite(app: ReturnType<typeof setup>['app'], extra: Record<string, unknown> = {}) {
  return req(app, ADMIN, 'POST', '/api/admin/guests', {
    email: GUEST,
    name: 'Pēteris',
    entities: ['switch.light_a', 'switch.pagalma_varti'],
    validUntil: new Date(T0.getTime() + 24 * HOUR).toISOString(),
    ...extra,
  });
}

// ---------------- validation

test('parseGuestInput validates email, name, devices and window', () => {
  const exposed = new Set(['switch.a', 'switch.b']);
  const base = { email: ' Guest@Example.com ', name: 'Pēteris', entities: ['switch.a'], validUntil: new Date(T0.getTime() + HOUR).toISOString() };
  const ok = parseGuestInput(base, T0, exposed);
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.value.email, 'guest@example.com');
    assert.equal(ok.value.needsApprovalSecure, true); // default on
    assert.equal(ok.value.validFrom.getTime(), T0.getTime());
  }
  const err = (b: object) => {
    const r = parseGuestInput({ ...base, ...b }, T0, exposed);
    return r.ok ? 'ok' : r.error;
  };
  assert.equal(err({ email: 'nope' }), 'invalid_email');
  assert.equal(err({ name: '' }), 'invalid_name');
  assert.equal(err({ entities: [] }), 'invalid_entities');
  assert.equal(err({ entities: ['switch.secret'] }), 'invalid_entities');
  assert.equal(err({ validUntil: 'garbage' }), 'invalid_window');
  assert.equal(err({ validUntil: new Date(T0.getTime() - 1).toISOString() }), 'invalid_window');
  assert.equal(err({ validUntil: new Date(T0.getTime() + 8 * 24 * HOUR).toISOString() }), 'window_too_long');
  assert.equal(err({ validFrom: new Date(T0.getTime() - 2 * HOUR).toISOString() }), 'invalid_window');
  assert.equal(err({ needsApprovalSecure: false }), 'ok');
});

test('guestStatus: scheduled → active → expired; revoked wins', () => {
  const r = { revoked_at: null, valid_from: '2026-12-01T10:00:00.000Z', valid_until: '2026-12-01T12:00:00.000Z' };
  assert.equal(guestStatus(r, new Date('2026-12-01T09:00:00Z')), 'scheduled');
  assert.equal(guestStatus(r, new Date('2026-12-01T11:00:00Z')), 'active');
  assert.equal(guestStatus(r, new Date('2026-12-01T12:00:00Z')), 'expired');
  assert.equal(guestStatus({ ...r, revoked_at: 'x' }, new Date('2026-12-01T11:00:00Z')), 'revoked');
});

// ---------------- guest lifecycle

test('unknown email → 403 forbidden; guest sees only their devices; window enforced on every request', async () => {
  const s = setup();
  assert.equal((await req(s.app, GUEST, 'GET', '/api/me')).status, 403);

  const created = await invite(s.app);
  assert.equal(created.status, 201);
  assert.equal(created.body.guest.status, 'active');
  assert.deepEqual(s.cf.set.at(-1), [GUEST]); // Access group synced right away
  assert.match(s.sent.at(-1)!.message, /Pievienots viesis Pēteris/);

  const me = await req(s.app, GUEST, 'GET', '/api/me');
  assert.equal(me.status, 200);
  assert.equal(me.body.isGuest, true);
  assert.equal(me.body.displayName, 'Pēteris');
  assert.deepEqual(me.body.apps.map((a: { id: string }) => a.id), ['ha']);

  const ents = await req(s.app, GUEST, 'GET', '/api/apps/ha/entities');
  assert.deepEqual(ents.body.entities.map((e: { entityId: string }) => e.entityId).sort(), ['switch.light_a', 'switch.pagalma_varti']);
  assert.ok(ents.body.entities.every((e: { controls: string[] }) => e.controls.length > 0));

  // a device outside the grant is forbidden
  assert.equal((await req(s.app, GUEST, 'POST', '/api/apps/ha/actions', { entityId: 'switch.light_b', action: 'toggle' })).status, 403);
  // guests can't rename themselves or use admin APIs
  assert.equal((await req(s.app, GUEST, 'GET', '/api/admin/users')).status, 403);

  s.advance(24 * HOUR);
  const after = await req(s.app, GUEST, 'GET', '/api/me');
  assert.equal(after.status, 403);
  assert.deepEqual(after.body, { error: 'guest_expired' });
});

test('guest toggles a normal device directly; the admin is notified', async () => {
  const s = setup();
  await invite(s.app);
  const r = await req(s.app, GUEST, 'POST', '/api/apps/ha/actions', { entityId: 'switch.light_a', action: 'toggle' });
  assert.equal(r.status, 200);
  assert.deepEqual(s.calls, [{ domain: 'switch', service: 'toggle', data: { entity_id: 'switch.light_a' } }]);
  assert.equal(s.done.at(-1)!.who, 'Pēteris (viesis)');
});

test('revoking ends access immediately and revokes the Access session', async () => {
  const s = setup();
  const g = await invite(s.app);
  const r = await req(s.app, ADMIN, 'POST', `/api/admin/guests/${g.body.guest.id}/revoke`);
  assert.equal(r.status, 200);
  assert.equal(r.body.guest.status, 'revoked');
  assert.equal((await req(s.app, GUEST, 'GET', '/api/me')).body.error, 'guest_expired');
  assert.deepEqual(s.cf.set.at(-1), []);
  assert.ok(s.cf.revoked.includes(GUEST));
  assert.equal((await req(s.app, ADMIN, 'POST', `/api/admin/guests/${g.body.guest.id}/revoke`)).status, 409);
});

test('admin guest creation rejects non-exposed devices, too long windows and existing users', async () => {
  const s = setup();
  assert.equal((await invite(s.app, { entities: ['switch.not_exposed'] })).body.error, 'invalid_entities');
  assert.equal(
    (await invite(s.app, { validUntil: new Date(T0.getTime() + 8 * 24 * HOUR).toISOString() })).body.error,
    'window_too_long',
  );
  assert.equal((await invite(s.app, { email: 'user@example.com' })).status, 409);
});

// ---------------- approvals

async function requestGate(s: ReturnType<typeof setup>) {
  await invite(s.app);
  const r = await req(s.app, GUEST, 'POST', '/api/apps/ha/actions', { entityId: 'switch.pagalma_varti', action: 'turn_on', confirm: true });
  assert.equal(r.status, 202);
  assert.equal(r.body.status, 'pending');
  return r.body.approvalId as string;
}

test('secure device: guest action becomes a pending approval with a link for the admin', async () => {
  const s = setup();
  const id = await requestGate(s);
  assert.equal(s.calls.length, 0); // nothing executed yet
  const last = s.sent.at(-1)!;
  assert.equal(last.url, `https://libeks.eu/approve/${id}`);
  assert.match(last.message, /Pēteris \(viesis\) grib: pagalma_varti — ieslēgt/);

  const poll = await req(s.app, GUEST, 'GET', `/api/apps/ha/approvals/${id}`);
  assert.equal(poll.body.approval.status, 'pending');
  // another user can't see it
  assert.equal((await req(s.app, 'user@example.com', 'GET', `/api/apps/ha/approvals/${id}`)).status, 404);
  const pending = await req(s.app, ADMIN, 'GET', '/api/admin/approvals?status=pending');
  assert.equal(pending.body.approvals.length, 1);
});

test('approve executes exactly once; a second approve is 409', async () => {
  const s = setup();
  const id = await requestGate(s);
  const a = await req(s.app, ADMIN, 'POST', `/api/admin/approvals/${id}/approve`);
  assert.equal(a.status, 200);
  assert.equal(a.body.approval.status, 'approved');
  assert.deepEqual(s.calls, [{ domain: 'switch', service: 'turn_on', data: { entity_id: 'switch.pagalma_varti' } }]);
  assert.equal((await req(s.app, ADMIN, 'POST', `/api/admin/approvals/${id}/approve`)).status, 409);
  assert.equal(s.calls.length, 1);
  assert.equal((await req(s.app, GUEST, 'GET', `/api/apps/ha/approvals/${id}`)).body.approval.status, 'approved');
  const audit = await req(s.app, ADMIN, 'GET', '/api/admin/audit');
  assert.ok(audit.body.entries.some((e: { email: string; result: string }) => e.email === GUEST && e.result === `ok (approved by ${ADMIN})`));
});

test('deny never executes', async () => {
  const s = setup();
  const id = await requestGate(s);
  const d = await req(s.app, ADMIN, 'POST', `/api/admin/approvals/${id}/deny`);
  assert.equal(d.body.approval.status, 'denied');
  assert.equal(s.calls.length, 0);
  assert.equal((await req(s.app, ADMIN, 'POST', `/api/admin/approvals/${id}/approve`)).status, 409);
});

test('approvals expire after 2 minutes', async () => {
  const s = setup();
  const id = await requestGate(s);
  s.advance(121_000);
  const a = await req(s.app, ADMIN, 'POST', `/api/admin/approvals/${id}/approve`);
  assert.equal(a.status, 409);
  assert.equal(a.body.approval.status, 'expired');
  assert.equal(s.calls.length, 0);
});

test('approval is refused when the guest expired meanwhile or the kill switch is off', async () => {
  const s = setup();
  const id = await requestGate(s);
  const g = (await req(s.app, ADMIN, 'GET', '/api/admin/guests')).body.guests[0];
  await req(s.app, ADMIN, 'POST', `/api/admin/guests/${g.id}/revoke`);
  const a = await req(s.app, ADMIN, 'POST', `/api/admin/approvals/${id}/approve`);
  assert.equal(a.body.error, 'guest_expired');
  assert.equal(a.body.approval.status, 'failed');
  assert.equal(s.calls.length, 0);

  const k = setup();
  await invite(k.app);
  k.states.find((x) => x.entity_id === 'input_boolean.portal_remote_access')!.state = 'off';
  // kill switch off → the guest's own request is already refused
  const r = await req(k.app, GUEST, 'POST', '/api/apps/ha/actions', { entityId: 'switch.pagalma_varti', action: 'turn_on', confirm: true });
  assert.equal(r.status, 503);
});

test('approvalGuard (fingerprint hook) can refuse an approval', async () => {
  const s = setup({ guard: async () => ({ ok: false, status: 403, error: 'step_up_required' }) });
  const id = await requestGate(s);
  const a = await req(s.app, ADMIN, 'POST', `/api/admin/approvals/${id}/approve`);
  assert.deepEqual([a.status, a.body.error], [403, 'step_up_required']);
  assert.equal(s.calls.length, 0);
  // still pending, deny works
  assert.equal((await req(s.app, ADMIN, 'POST', `/api/admin/approvals/${id}/deny`)).status, 200);
});

test('guest without approval requirement acts directly on secure devices (after confirm)', async () => {
  const s = setup();
  await invite(s.app, { needsApprovalSecure: false });
  const r = await req(s.app, GUEST, 'POST', '/api/apps/ha/actions', { entityId: 'switch.pagalma_varti', action: 'turn_on', confirm: true });
  assert.equal(r.status, 200);
  assert.equal(s.calls.length, 1);
});

// ---------------- admin users

test('admin API: users CRUD, non-admins get 403, admins cannot be deleted', async () => {
  const s = setup();
  assert.equal((await req(s.app, 'user@example.com', 'GET', '/api/admin/users')).status, 403);
  const list = await req(s.app, ADMIN, 'GET', '/api/admin/users');
  assert.deepEqual(list.body.users.map((u: { email: string }) => u.email), [ADMIN, 'user@example.com']);

  const add = await req(s.app, ADMIN, 'POST', '/api/admin/users', { email: 'NewUser@Example.com', apps: [{ app: 'ha', role: 'viewer' }] });
  assert.equal(add.status, 201);
  assert.ok(add.body.users.some((u: { email: string; apps: { role: string }[] }) => u.email === 'newuser@example.com' && u.apps[0]!.role === 'viewer'));
  assert.equal((await req(s.app, ADMIN, 'POST', '/api/admin/users', { email: 'newuser@example.com', apps: [] })).status, 409);
  assert.equal((await req(s.app, ADMIN, 'POST', '/api/admin/users', { email: 'x@example.com', apps: [{ app: 'nope', role: 'user' }] })).status, 400);

  const upd = await req(s.app, ADMIN, 'POST', '/api/admin/users/newuser@example.com/apps', { apps: [{ app: 'ha', role: 'user' }] });
  assert.equal(upd.body.users.find((u: { email: string }) => u.email === 'newuser@example.com').apps[0].role, 'user');

  assert.equal((await req(s.app, ADMIN, 'POST', `/api/admin/users/${ADMIN}/delete`)).body.error, 'cannot_delete_admin');
  const del = await req(s.app, ADMIN, 'POST', '/api/admin/users/newuser@example.com/delete');
  assert.equal(del.status, 200);
  assert.ok(!del.body.users.some((u: { email: string }) => u.email === 'newuser@example.com'));
});

// ---------------- Cloudflare + notifications

test('groupInclude: unique sorted emails, placeholder when empty', () => {
  assert.deepEqual(groupInclude(['B@x.lv', 'a@x.lv', 'b@x.lv']), [{ email: { email: 'a@x.lv' } }, { email: { email: 'b@x.lv' } }]);
  assert.deepEqual(groupInclude([]), [NOBODY_RULE]);
  assert.equal(cloudflareConfigured({ apiToken: 't', accountId: 'a', groupId: '' }), false);
});

test('CloudflareAccessSync: GET group then PUT include; revoke_user; errors never contain the token', async () => {
  const seen: { method: string; url: string; body?: unknown; auth?: string }[] = [];
  const fakeFetch = (async (url: string, init: RequestInit) => {
    seen.push({
      method: init.method!,
      url,
      body: init.body ? JSON.parse(init.body as string) : undefined,
      auth: (init.headers as Record<string, string>).authorization,
    });
    if (init.method === 'GET') return new Response(JSON.stringify({ success: true, result: { name: 'Viesi', exclude: [], require: [] } }));
    return new Response(JSON.stringify({ success: true }));
  }) as unknown as typeof fetch;
  const sync = new CloudflareAccessSync({ apiToken: 'SECRET-TOKEN', accountId: 'acc', groupId: 'grp' }, fakeFetch);
  await sync.setGroupEmails(['g@x.lv']);
  await sync.revokeUser('G@x.lv');
  assert.deepEqual(
    seen.map((s) => `${s.method} ${s.url}`),
    [
      'GET https://api.cloudflare.com/client/v4/accounts/acc/access/groups/grp',
      'PUT https://api.cloudflare.com/client/v4/accounts/acc/access/groups/grp',
      'POST https://api.cloudflare.com/client/v4/accounts/acc/access/organizations/revoke_user',
    ],
  );
  assert.deepEqual(seen[1]!.body, { name: 'Viesi', include: [{ email: { email: 'g@x.lv' } }], exclude: [], require: [] });
  assert.deepEqual(seen[2]!.body, { email: 'g@x.lv' });
  assert.equal(seen[0]!.auth, 'Bearer SECRET-TOKEN');

  const failing = new CloudflareAccessSync(
    { apiToken: 'SECRET-TOKEN', accountId: 'acc', groupId: 'grp' },
    (async () => new Response('{}', { status: 403 })) as unknown as typeof fetch,
  );
  await assert.rejects(failing.revokeUser('a@b.c'), (err: Error) => !err.message.includes('SECRET-TOKEN') && /403/.test(err.message));
});

test('notifyPayload: companion-app link in data, persistent notification gets the link in the text', () => {
  assert.deepEqual(notifyPayload('notify', { message: 'm', url: 'https://libeks.eu/approve/x' }), {
    title: 'Libeks portāls',
    message: 'm',
    data: { url: 'https://libeks.eu/approve/x', clickAction: 'https://libeks.eu/approve/x' },
  });
  assert.deepEqual(notifyPayload('persistent_notification', { message: 'm', url: 'https://x' }), {
    title: 'Libeks portāls',
    message: 'm\nhttps://x',
  });
});

// ---------------- guests + fingerprint step-up together (merge regression)

test('with fingerprint step-up enabled, guests get approval requests, never step-up errors', async () => {
  const s = setup({ webauthn: true });
  const { app } = s;
  assert.equal((await invite(app, { stepUp: await adminFingerprint(s) })).status, 201);
  const ents = await req(app, GUEST, 'GET', '/api/apps/ha/entities');
  const gate = (ents.body.entities as { entityId: string; requiresStepUp: boolean; requiresConfirm: boolean }[]).find(
    (e) => e.entityId === 'switch.pagalma_varti',
  )!;
  assert.equal(gate.requiresStepUp, false);
  assert.equal(gate.requiresConfirm, false);
  const res = await req(app, GUEST, 'POST', '/api/apps/ha/actions', { entityId: 'switch.pagalma_varti', action: 'toggle' });
  assert.equal(res.status, 202);
  assert.equal(res.body.status, 'pending');
});

test('with step-up enabled, a guest without approval requirement confirms secure actions instead', async () => {
  const s = setup({ webauthn: true });
  const { app, calls } = s;
  assert.equal((await invite(app, { needsApprovalSecure: false, stepUp: await adminFingerprint(s) })).status, 201);
  const no = await req(app, GUEST, 'POST', '/api/apps/ha/actions', { entityId: 'switch.pagalma_varti', action: 'toggle' });
  assert.equal(no.status, 409);
  assert.equal(no.body.error, 'confirmation_required');
  const yes = await req(app, GUEST, 'POST', '/api/apps/ha/actions', { entityId: 'switch.pagalma_varti', action: 'toggle', confirm: true });
  assert.equal(yes.status, 200);
  assert.equal(calls.filter((c) => c.data['entity_id'] === 'switch.pagalma_varti').length, 1);
});

test('with step-up enabled, inviting a guest with a secure device needs the admin fingerprint', async () => {
  const s = setup({ webauthn: true });
  const { app, db } = s;
  // no phone registered yet
  assert.deepEqual((await invite(app)).body, { error: 'stepup_enrollment_required' });
  // phone registered, but no fingerprint sent / a forged one
  await adminFingerprint(s);
  assert.equal((await invite(app)).body.error, 'stepup_required');
  assert.equal((await invite(app, { stepUp: { id: 'admin-phone', challenge: 'forged' } })).body.error, 'stepup_failed');
  // a fingerprint for another guest's email does not count
  const other = await adminFingerprint(s, 'someone@example.com');
  assert.equal((await invite(app, { stepUp: other })).status, 403);
  // garage cover (device_class garage) counts as secure too, also with approval required
  const garage = await invite(app, { entities: ['cover.garaza'], needsApprovalSecure: true });
  assert.equal(garage.body.error, 'stepup_required');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM guests').get()!['n'], 0);
  // the right fingerprint: created; it is single use
  const fp = await adminFingerprint(s);
  assert.equal((await invite(app, { stepUp: fp })).status, 201);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM guests').get()!['n'], 1);
});

test('with step-up enabled, a guest with only ordinary devices needs no fingerprint', async () => {
  const { app } = setup({ webauthn: true });
  assert.equal((await invite(app, { entities: ['switch.light_a', 'switch.light_b'] })).status, 201);
});

test('with step-up enabled, the admin still needs a fingerprint for secure actions', async () => {
  const { app } = setup({ webauthn: true });
  const res = await req(app, ADMIN, 'POST', '/api/apps/ha/actions', { entityId: 'switch.pagalma_varti', action: 'toggle' });
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'stepup_enrollment_required');
});