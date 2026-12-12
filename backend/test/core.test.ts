import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { CryptoKey } from 'jose';
import { buildApp } from '../src/app.js';
import { openDb, ensureAdmins, addUser, grantApp, cleanDisplayName } from '../src/db.js';
import type { HaApi, HaState } from '../src/ha/client.js';
import type { AccessVerifier } from '../src/auth/access.js';
import { LabelResolver, labelTemplate, parseEntityList } from '../src/apps/ha/labels.js';
import { buildPolicy } from '../src/apps/ha/policy.js';
import { formatActionMessage, fromAllowed, HaNotifier, notifyTarget, NOTIFY_TITLE } from '../src/apps/ha/notify.js';
import { parseNotifyFrom, parseNotifyOn } from '../src/settings.js';
import { makeKeys, sign, API_AUD, PORTAL_AUD } from './helpers.js';

const T = '2026-11-30T10:00:00Z';
const st = (id: string, state = 'off', attributes: Record<string, unknown> = {}): HaState => ({
  entity_id: id,
  state,
  attributes: { friendly_name: id.split('.')[1], ...attributes },
  last_changed: T,
});

// ---------- labels ----------

test('labelTemplate builds a label_entities template and rejects unsafe names', () => {
  assert.equal(labelTemplate('portal-confirm'), "{{ label_entities('portal-confirm') | tojson }}");
  assert.equal(labelTemplate('Vārti 2'), "{{ label_entities('Vārti 2') | tojson }}");
  assert.throws(() => labelTemplate("x') }}{{ states"), /unsafe/);
  assert.throws(() => labelTemplate(''), /unsafe/);
});

test('parseEntityList accepts JSON arrays of entity IDs only', () => {
  assert.deepEqual(parseEntityList('["light.a","switch.b"]'), ['light.a', 'switch.b']);
  assert.deepEqual(parseEntityList('[1,"nodot","cover.c"]'), ['cover.c']);
  assert.deepEqual(parseEntityList('not json'), []);
  assert.deepEqual(parseEntityList('{"a":1}'), []);
});

test('LabelResolver caches for refreshMs, keeps last value on error, logs once', async () => {
  let now = 0;
  let calls = 0;
  let fail = false;
  const warnings: string[] = [];
  const ha = {
    renderTemplate: async (t: string) => {
      calls++;
      if (fail) throw new Error('boom');
      return t.includes("'portal'") ? '["light.a"]' : '["cover.g"]';
    },
  };
  const r = new LabelResolver(ha, ['portal', 'portal-secure', 'portal'], { warn: (_o, m) => warnings.push(m) }, 60_000, () => now);
  let m = await r.members();
  assert.deepEqual([...(m.get('portal') ?? [])], ['light.a']);
  assert.deepEqual([...(m.get('portal-secure') ?? [])], ['cover.g']);
  assert.equal(calls, 2); // duplicate label resolved once
  now = 30_000;
  await r.members();
  assert.equal(calls, 2); // cached
  now = 61_000;
  fail = true;
  m = await r.members();
  assert.deepEqual([...(m.get('portal') ?? [])], ['light.a']); // last known kept
  now = 130_000;
  await r.members();
  assert.equal(warnings.length, 2); // once per label, not per refresh
});

test('buildPolicy merges options and labels', () => {
  const labels = new Map([
    ['portal', new Set(['light.l'])],
    ['portal-confirm', new Set(['switch.c'])],
    ['portal-secure', new Set(['switch.gate'])],
  ]);
  const p = buildPolicy(
    {
      whitelist: ['light.w'],
      confirmEntities: ['light.w'],
      secureEntities: ['switch.s'],
      labels: { visible: 'portal', confirm: 'portal-confirm', secure: 'portal-secure' },
    },
    labels,
  );
  assert.deepEqual([...p.allowed].sort(), ['light.l', 'light.w', 'switch.c', 'switch.gate']);
  assert.deepEqual([...p.confirm].sort(), ['light.w', 'switch.c']);
  assert.deepEqual([...p.secure].sort(), ['switch.gate', 'switch.s']);
});

// ---------- notifications ----------

test('formatActionMessage and notifyTarget', () => {
  assert.equal(formatActionMessage('Jānis', 'Virtuve', 'turn_on'), 'Jānis: Virtuve — ieslēgt');
  assert.equal(formatActionMessage('Jānis', 'Uz ielu', 'set_position', 40), 'Jānis: Uz ielu — pozīcija 40 %');
  assert.equal(formatActionMessage('Jānis', 'Siltums', 'set_temperature', 21.5), 'Jānis: Siltums — temperatūra 21,5 °C');
  assert.equal(formatActionMessage('x', 'y', 'weird'), 'x: y — weird');
  assert.deepEqual(notifyTarget(''), { domain: 'persistent_notification', service: 'create' });
  assert.deepEqual(notifyTarget('notify.mobile_app_phone'), { domain: 'notify', service: 'mobile_app_phone' });
  assert.deepEqual(notifyTarget('mobile_app_phone'), { domain: 'notify', service: 'mobile_app_phone' });
  assert.equal(parseNotifyOn('secure'), 'secure');
  assert.equal(parseNotifyOn('bogus'), 'all');
});

test('HaNotifier respects notify_on and never throws', async () => {
  const sent: { domain: string; service: string; data: Record<string, unknown> }[] = [];
  const warns: string[] = [];
  const ha = {
    callService: async (domain: string, service: string, data: Record<string, unknown>) => {
      sent.push({ domain, service, data });
      if (service === 'broken') throw new Error('nope');
      return [];
    },
  };
  const log = { warn: (_o: object, m: string) => warns.push(m) };
  const input = { who: 'J', entityName: 'Virtuve', action: 'toggle', secure: false };
  new HaNotifier(ha, 'notify.phone', 'all', log).actionDone(input);
  new HaNotifier(ha, 'notify.phone', 'secure', log).actionDone(input); // skipped: not secure
  new HaNotifier(ha, 'notify.phone', 'secure', log).actionDone({ ...input, secure: true });
  new HaNotifier(ha, 'notify.phone', 'none', log).actionDone({ ...input, secure: true });
  new HaNotifier(ha, 'notify.broken', 'all', log).actionDone(input);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(sent.length, 3);
  assert.deepEqual(sent[0], { domain: 'notify', service: 'phone', data: { title: NOTIFY_TITLE, message: 'J: Virtuve — pārslēgt' } });
  assert.equal(warns.length, 1);
});

test('notify_from filters by who acted', async () => {
  const sent: string[] = [];
  const ha = { callService: async (_d: string, _s: string, data: Record<string, unknown>) => { sent.push(String(data.message)); return []; } };
  const log = { warn: () => {} };
  const gate = { entityName: 'Vārti', action: 'open', secure: true };
  const guestsOnly = new HaNotifier(ha, 'notify.phone', 'secure', log, 'guests');
  guestsOnly.actionDone({ ...gate, who: 'Admins', by: 'admin' });
  guestsOnly.actionDone({ ...gate, who: 'Lietotājs', by: 'user' });
  guestsOnly.actionDone({ ...gate, who: 'Siena', by: 'kiosk' });
  guestsOnly.actionDone({ ...gate, who: 'Pēteris (viesis)', by: 'guest' });
  guestsOnly.actionDone({ ...gate, who: 'Pēteris (viesis)', by: 'guest', secure: false }); // light: not a gate
  const others = new HaNotifier(ha, 'notify.phone', 'all', log, 'others');
  others.actionDone({ ...gate, who: 'Admins', by: 'admin' });
  others.actionDone({ ...gate, who: 'Lietotājs', by: 'user' });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(sent, ['Pēteris (viesis): Vārti — atvērt', 'Lietotājs: Vārti — atvērt']);
  assert.equal(parseNotifyFrom(undefined), 'guests');
  assert.equal(parseNotifyFrom('others'), 'others');
  assert.equal(fromAllowed('everyone', 'admin'), true);
});

// ---------- API: labels, kill switch, notifications, display name ----------

let privateKey: CryptoKey;
let verifier: AccessVerifier;
beforeEach(async () => {
  ({ privateKey, verifier } = await makeKeys());
});

interface Opts {
  states?: HaState[];
  labels?: Record<string, string[]>;
  killSwitch?: string;
  notifyService?: string;
  /** client IPs that count as the home network */
  homeIps?: string[];
}

function setup(opts: Opts = {}) {
  const states = opts.states ?? [st('light.a'), st('switch.gate'), st('light.hidden')];
  const calls: { domain: string; service: string; data: Record<string, unknown> }[] = [];
  const ha: HaApi = {
    ping: async () => 'ok',
    getStates: async () => states,
    getState: async (id) => states.find((s) => s.entity_id === id) ?? null,
    callService: async (domain, service, data) => {
      calls.push({ domain, service, data });
      const s = states.find((x) => x.entity_id === data['entity_id']);
      return s ? [{ ...s, state: 'on' }] : [];
    },
    renderTemplate: async (t) => {
      const label = /label_entities\('([^']+)'\)/.exec(t)?.[1] ?? '';
      return JSON.stringify(opts.labels?.[label] ?? []);
    },
  };
  const db = openDb(':memory:');
  ensureAdmins(db, ['admin@example.com']);
  addUser(db, 'user@example.com');
  grantApp(db, 'user@example.com', 'ha', 'user');
  const app = buildApp({
    db,
    verifier,
    ha,
    haEntities: [],
    labels: { visible: 'portal', confirm: 'portal-confirm', secure: 'portal-secure' },
    killSwitchEntity: opts.killSwitch,
    remoteSwitchTtlMs: 0,
    homeNetwork: { isHome: (ip) => ip !== undefined && (opts.homeIps ?? []).includes(ip) },
    notifyService: opts.notifyService ?? 'notify.phone',
    version: 't',
  });
  return { app, db, calls, states };
}

async function hdrs(email: string, ip?: string) {
  return {
    'cf-access-jwt-assertion': await sign(privateKey, { aud: API_AUD }),
    'x-portal-user-jwt': await sign(privateKey, { aud: PORTAL_AUD, email }),
    ...(ip ? { 'x-portal-client-ip': ip } : {}),
  };
}

async function act(app: ReturnType<typeof setup>['app'], email: string, body: object) {
  return app.inject({
    method: 'POST',
    url: '/api/apps/ha/actions',
    headers: { ...(await hdrs(email)), 'content-type': 'application/json' },
    payload: JSON.stringify(body),
  });
}

test('entities come from labels; secure label → requiresStepUp + requiresConfirm', async () => {
  const { app } = setup({ labels: { portal: ['light.a'], 'portal-secure': ['switch.gate'] } });
  const res = await app.inject({ url: '/api/apps/ha/entities', headers: await hdrs('user@example.com') });
  const body = res.json() as { remoteEnabled: boolean; entities: { entityId: string; requiresConfirm: boolean; requiresStepUp: boolean }[] };
  assert.equal(body.remoteEnabled, true);
  assert.deepEqual(body.entities.map((e) => e.entityId).sort(), ['light.a', 'switch.gate']);
  const gate = body.entities.find((e) => e.entityId === 'switch.gate')!;
  assert.equal(gate.requiresStepUp, true);
  assert.equal(gate.requiresConfirm, true);
  const light = body.entities.find((e) => e.entityId === 'light.a')!;
  assert.equal(light.requiresStepUp, false);

  // label member may be controlled; secure one needs confirm
  assert.equal((await act(app, 'user@example.com', { entityId: 'light.a', action: 'toggle' })).statusCode, 200);
  assert.equal((await act(app, 'user@example.com', { entityId: 'switch.gate', action: 'toggle' })).statusCode, 409);
  assert.equal((await act(app, 'user@example.com', { entityId: 'switch.gate', action: 'toggle', confirm: true })).statusCode, 200);
  // not labelled, not whitelisted
  assert.equal((await act(app, 'user@example.com', { entityId: 'light.hidden', action: 'toggle' })).statusCode, 403);
});

test('remote access off → everything from outside is 503 (audited); /api/me still answers', async () => {
  const { app, db, calls } = setup({
    states: [st('light.a'), st('input_boolean.portal_remote_access', 'off')],
    labels: { portal: ['light.a'] },
    killSwitch: 'input_boolean.portal_remote_access',
    homeIps: ['203.0.113.7'],
  });
  const res = await act(app, 'user@example.com', { entityId: 'light.a', action: 'toggle' });
  assert.equal(res.statusCode, 503);
  assert.deepEqual(res.json(), { error: 'remote_disabled' });
  assert.equal(calls.length, 0);
  const row = db.prepare('SELECT app, result FROM audit_log').get() as { app: string; result: string };
  assert.deepEqual({ ...row }, { app: 'portal', result: 'remote_disabled' });
  for (const url of ['/api/apps/ha/entities', '/api/admin/users']) {
    assert.equal((await app.inject({ url, headers: await hdrs('admin@example.com') })).statusCode, 503, url);
  }
  const me = (await app.inject({ url: '/api/me', headers: await hdrs('admin@example.com', '198.51.100.1') })).json() as { remote: Record<string, boolean> };
  assert.deepEqual(me.remote, { enabled: false, atHome: false, canTurnOff: false, canTurnOn: false, ip: '198.51.100.1' });
  assert.equal((await app.inject({ url: '/api/health' })).statusCode, 200);

  // from the home network everything keeps working
  const home = await hdrs('user@example.com', '203.0.113.7');
  const ent = (await app.inject({ url: '/api/apps/ha/entities', headers: home })).json() as { remoteEnabled: boolean; entities: { controls: string[] }[] };
  assert.equal(ent.remoteEnabled, true);
  assert.ok(ent.entities[0]!.controls.length > 0);
  const ok = await app.inject({ method: 'POST', url: '/api/apps/ha/actions', headers: { ...home, 'content-type': 'application/json' }, payload: JSON.stringify({ entityId: 'light.a', action: 'toggle' }) });
  assert.equal(ok.statusCode, 200);
});

test('remote access switch: admins turn it off anywhere, on only from home', async () => {
  const { app, db, calls, states } = setup({
    states: [st('light.a'), st('input_boolean.portal_remote_access', 'on')],
    killSwitch: 'input_boolean.portal_remote_access',
    homeIps: ['203.0.113.7'],
  });
  const post = async (email: string, enabled: boolean, ip?: string) =>
    app.inject({ method: 'POST', url: '/api/remote-access', headers: { ...(await hdrs(email, ip)), 'content-type': 'application/json' }, payload: JSON.stringify({ enabled }) });

  const me = (await app.inject({ url: '/api/me', headers: await hdrs('admin@example.com', '198.51.100.1') })).json() as { remote: Record<string, boolean> };
  assert.deepEqual(me.remote, { enabled: true, atHome: false, canTurnOff: true, canTurnOn: false, ip: '198.51.100.1' });
  assert.equal((await post('user@example.com', false)).statusCode, 403); // not an admin

  const off = await post('admin@example.com', false, '198.51.100.1');
  assert.equal(off.statusCode, 200);
  assert.deepEqual(calls.findLast((c) => c.domain === 'homeassistant'), { domain: 'homeassistant', service: 'turn_off', data: { entity_id: 'input_boolean.portal_remote_access' } });
  states.find((x) => x.entity_id === 'input_boolean.portal_remote_access')!.state = 'off';

  const away = await post('admin@example.com', true, '198.51.100.1');
  assert.deepEqual([away.statusCode, away.json()], [403, { error: 'not_at_home' }]);
  const atHome = (await app.inject({ url: '/api/me', headers: await hdrs('admin@example.com', '203.0.113.7') })).json() as { remote: Record<string, boolean> };
  assert.deepEqual(atHome.remote, { enabled: false, atHome: true, canTurnOff: false, canTurnOn: true, ip: '203.0.113.7' });
  const on = await post('admin@example.com', true, '203.0.113.7');
  assert.equal(on.statusCode, 200);
  assert.deepEqual(calls.findLast((c) => c.domain === 'homeassistant'), { domain: 'homeassistant', service: 'turn_on', data: { entity_id: 'input_boolean.portal_remote_access' } });
  const results = (db.prepare("SELECT action, result FROM audit_log WHERE app = 'portal' ORDER BY id").all() as { action: string; result: string }[]).map((r) => `${r.action}:${r.result}`);
  assert.deepEqual(results, ['remote_off:forbidden', 'remote_off:ok', 'remote_on:not_at_home', 'remote_on:ok']);
});

test('kill switch on or missing → actions allowed', async () => {
  const on = setup({ states: [st('light.a'), st('input_boolean.portal_remote_access', 'on')], labels: { portal: ['light.a'] }, killSwitch: 'input_boolean.portal_remote_access' });
  assert.equal((await act(on.app, 'user@example.com', { entityId: 'light.a', action: 'toggle' })).statusCode, 200);
  const missing = setup({ states: [st('light.a')], labels: { portal: ['light.a'] }, killSwitch: 'input_boolean.portal_remote_access' });
  assert.equal((await act(missing.app, 'user@example.com', { entityId: 'light.a', action: 'toggle' })).statusCode, 200);
});

test('successful action sends a notification with the display name', async () => {
  const { app, calls } = setup({ labels: { portal: ['light.a'] } });
  await app.inject({
    method: 'PUT',
    url: '/api/me',
    headers: { ...(await hdrs('user@example.com')), 'content-type': 'application/json' },
    payload: JSON.stringify({ displayName: 'Pēteris' }),
  });
  assert.equal((await act(app, 'user@example.com', { entityId: 'light.a', action: 'turn_on' })).statusCode, 200);
  await new Promise((r) => setTimeout(r, 10));
  const note = calls.find((c) => c.domain === 'notify');
  assert.deepEqual(note, { domain: 'notify', service: 'phone', data: { title: NOTIFY_TITLE, message: 'Pēteris: a — ieslēgt' } });
});

test('rejected action sends no notification', async () => {
  const { app, calls } = setup({ labels: { portal: ['light.a'] } });
  assert.equal((await act(app, 'user@example.com', { entityId: 'light.hidden', action: 'toggle' })).statusCode, 403);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls.length, 0);
});

test('display name: GET null, PUT trims and saves, invalid → 400', async () => {
  const { app } = setup();
  const h = { ...(await hdrs('user@example.com')), 'content-type': 'application/json' };
  const me = (await app.inject({ url: '/api/me', headers: h })).json() as { displayName: string | null };
  assert.equal(me.displayName, null);
  const put = await app.inject({ method: 'PUT', url: '/api/me', headers: h, payload: JSON.stringify({ displayName: '  Jānis   Bērziņš ' }) });
  assert.equal(put.statusCode, 200);
  assert.equal(put.json().displayName, 'Jānis Bērziņš');
  assert.equal(((await app.inject({ url: '/api/me', headers: h })).json() as { displayName: string }).displayName, 'Jānis Bērziņš');
  for (const bad of ['   ', 'x'.repeat(41)]) {
    const r = await app.inject({ method: 'PUT', url: '/api/me', headers: h, payload: JSON.stringify({ displayName: bad }) });
    assert.equal(r.statusCode, 400, JSON.stringify(bad));
    assert.deepEqual(r.json(), { error: 'invalid_name' });
  }
  const missing = await app.inject({ method: 'PUT', url: '/api/me', headers: h, payload: JSON.stringify({}) });
  assert.equal(missing.statusCode, 400);
});

test('cleanDisplayName', () => {
  assert.equal(cleanDisplayName('Jānis'), 'Jānis');
  assert.equal(cleanDisplayName(' a\tb '), 'a b');
  assert.equal(cleanDisplayName('a\u0007b'), null);
  assert.equal(cleanDisplayName(''), null);
  assert.equal(cleanDisplayName(null), null);
  assert.equal(cleanDisplayName('ā'.repeat(40)), 'ā'.repeat(40));
});
