import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { CryptoKey } from 'jose';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { openDb, ensureAdmins, addUser, grantApp } from '../src/db.js';
import type { HaApi, HaState } from '../src/ha/client.js';
import type { ConnectionListener, HaEventSource, StateListener } from '../src/ha/ws.js';
import type { AccessVerifier } from '../src/auth/access.js';
import { makeKeys, sign, API_AUD, PORTAL_AUD } from './helpers.js';

class FakeEvents implements HaEventSource {
  connected = true;
  states = new Set<StateListener>();
  conns = new Set<ConnectionListener>();
  onState(l: StateListener) {
    this.states.add(l);
    return () => void this.states.delete(l);
  }
  onConnection(l: ConnectionListener) {
    this.conns.add(l);
    return () => void this.conns.delete(l);
  }
  emit(entityId: string, state: string) {
    const s: HaState = { entity_id: entityId, state, attributes: { friendly_name: entityId }, last_changed: 't' };
    for (const l of this.states) l({ entityId, newState: s });
  }
}

const ha: HaApi = {
  ping: async () => 'ok',
  getStates: async () => [],
  getState: async () => null,
  callService: async () => [],
};

let privateKey: CryptoKey;
let verifier: AccessVerifier;
let app: FastifyInstance;
let base: string;
let events: FakeEvents;
const controllers: AbortController[] = [];

beforeEach(async () => {
  ({ privateKey, verifier } = await makeKeys());
  const db = openDb(':memory:');
  ensureAdmins(db, ['admin@example.com']);
  addUser(db, 'guest@example.com');
  addUser(db, 'viewer@example.com');
  grantApp(db, 'viewer@example.com', 'ha', 'viewer');
  events = new FakeEvents();
  app = buildApp({ db, verifier, ha, haEntities: ['switch.kitchen'], haEvents: events, version: 't' });
  base = await app.listen({ host: '127.0.0.1', port: 0 });
});

afterEach(async () => {
  for (const c of controllers.splice(0)) c.abort();
  await app.close();
});

async function headers(email: string) {
  return {
    'cf-access-jwt-assertion': await sign(privateKey, { aud: API_AUD }),
    'x-portal-user-jwt': await sign(privateKey, { aud: PORTAL_AUD, email }),
  };
}

async function open(email: string) {
  const c = new AbortController();
  controllers.push(c);
  const res = await fetch(`${base}/api/apps/ha/stream`, { headers: await headers(email), signal: c.signal });
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  const readUntil = async (needle: string, ms = 2000) => {
    const deadline = Date.now() + ms;
    while (!buf.includes(needle)) {
      if (Date.now() > deadline) throw new Error(`timeout waiting for ${needle}; got: ${buf}`);
      const { value, done } = await reader.read();
      if (done) throw new Error(`stream ended; got: ${buf}`);
      buf += decoder.decode(value, { stream: true });
    }
    return buf;
  };
  return { res, readUntil, abort: () => c.abort(), text: () => buf };
}

const tick = () => new Promise((r) => setTimeout(r, 30));

test('stream: hello first, then only whitelisted state changes', async () => {
  const s = await open('admin@example.com');
  assert.equal(s.res.status, 200);
  assert.match(s.res.headers.get('content-type') ?? '', /text\/event-stream/);
  assert.equal(s.res.headers.get('cache-control'), 'no-store');
  await s.readUntil('event: hello');
  assert.match(s.text(), /data: {"connected":true}/);
  events.emit('switch.secret', 'on');
  events.emit('switch.kitchen', 'on');
  const text = await s.readUntil('switch.kitchen');
  assert.ok(!text.includes('switch.secret'), 'non-whitelisted entity must not be streamed');
  const data = JSON.parse(text.split('event: state\ndata: ')[1]!.split('\n')[0]!);
  assert.equal(data.entityId, 'switch.kitchen');
  assert.equal(data.state, 'on');
  assert.deepEqual(data.controls, ['turn_on', 'turn_off', 'toggle']);
});

test('stream: viewer gets entities without controls', async () => {
  const s = await open('viewer@example.com');
  await s.readUntil('event: hello');
  events.emit('switch.kitchen', 'off');
  const text = await s.readUntil('switch.kitchen');
  const data = JSON.parse(text.split('event: state\ndata: ')[1]!.split('\n')[0]!);
  assert.deepEqual(data.controls, []);
});

test('stream: connection changes are announced', async () => {
  const s = await open('admin@example.com');
  await s.readUntil('event: hello');
  events.connected = false;
  for (const l of events.conns) l(false);
  await s.readUntil('{"connected":false}');
});

test('stream: app.close() ends open streams promptly', async () => {
  const s = await open('admin@example.com');
  await s.readUntil('event: hello');
  const started = Date.now();
  await app.close();
  assert.ok(Date.now() - started < 2000, 'close should not wait for the stream');
  assert.equal(events.states.size, 0);
  // afterEach calls close again — make it a no-op-safe re-listen
  app = buildApp({ db: openDb(':memory:'), verifier, ha, haEntities: [], version: 't' });
});

test('stream: user without the ha app → 403, unauthenticated → 401', async () => {
  const r = await fetch(`${base}/api/apps/ha/stream`, { headers: await headers('guest@example.com') });
  assert.equal(r.status, 403);
  const u = await fetch(`${base}/api/apps/ha/stream`);
  assert.equal(u.status, 401);
});

test('stream: max 5 per user, slot freed when a stream closes; listeners cleaned up', async () => {
  const streams = [];
  for (let i = 0; i < 5; i++) {
    const s = await open('admin@example.com');
    await s.readUntil('event: hello');
    streams.push(s);
  }
  assert.equal(events.states.size, 5);
  const sixth = await fetch(`${base}/api/apps/ha/stream`, { headers: await headers('admin@example.com') });
  assert.equal(sixth.status, 429);
  streams[0]!.abort();
  for (let i = 0; i < 50 && events.states.size > 4; i++) await tick();
  assert.equal(events.states.size, 4);
  const again = await open('admin@example.com');
  assert.equal(again.res.status, 200);
});
