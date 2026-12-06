import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backoffMs, HaWsClient, parseFrame, protocolStep, toResult, toStateChange, wsUrlFor, type SocketLike } from '../src/ha/ws.js';

test('wsUrlFor: supervisor and plain HA URLs', () => {
  assert.equal(wsUrlFor('http://supervisor/core'), 'ws://supervisor/core/websocket');
  assert.equal(wsUrlFor('http://homeassistant.local:8123'), 'ws://homeassistant.local:8123/api/websocket');
  assert.equal(wsUrlFor('https://ha.example.test/'), 'wss://ha.example.test/api/websocket');
});

test('backoffMs doubles and caps at 30 s', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 10].map((a) => backoffMs(a)), [1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
});

test('protocolStep: handshake and events', () => {
  assert.deepEqual(protocolStep('connecting', { type: 'auth_required' }, 'tok'), {
    phase: 'authenticating',
    send: [{ type: 'auth', access_token: 'tok' }],
    resubscribe: false,
  });
  assert.equal(protocolStep('authenticating', { type: 'auth_ok' }, 'tok').resubscribe, true);
  assert.equal(protocolStep('authenticating', { type: 'auth_invalid' }, 'tok').phase, 'auth_failed');
  const ev = protocolStep('ready', { type: 'event', id: 3, event: { event_type: 'x', data: {} } }, 'tok');
  assert.deepEqual(ev.event, { id: 3, data: { event_type: 'x', data: {} } });
  assert.equal(protocolStep('ready', { type: 'result', id: 3, success: true }, 'tok').event, undefined);
});

test('parseFrame handles single, coalesced and invalid frames', () => {
  assert.deepEqual(parseFrame('{"type":"a"}'), [{ type: 'a' }]);
  assert.deepEqual(parseFrame('[{"type":"a"},{"type":"b"}]'), [{ type: 'a' }, { type: 'b' }]);
  assert.deepEqual(parseFrame('not json'), []);
});

test('toStateChange extracts entity and new state', () => {
  const s = { entity_id: 'light.a', state: 'on', attributes: {}, last_changed: 't' };
  assert.deepEqual(toStateChange({ data: { entity_id: 'light.a', new_state: s } }), { entityId: 'light.a', newState: s });
  assert.deepEqual(toStateChange({ data: { entity_id: 'light.a', new_state: null } }), { entityId: 'light.a', newState: null });
  assert.equal(toStateChange({}), null);
});

class FakeSocket implements SocketLike {
  sent: Record<string, unknown>[] = [];
  private listeners: Record<string, ((ev: { data?: unknown }) => void)[]> = {};
  addEventListener(type: string, l: (ev: { data?: unknown }) => void) {
    (this.listeners[type] ??= []).push(l);
  }
  emit(type: string, data?: unknown) {
    for (const l of this.listeners[type] ?? []) l({ data: data === undefined ? undefined : JSON.stringify(data) });
  }
  send(d: string) {
    this.sent.push(JSON.parse(d));
  }
  close() {
    this.emit('close');
  }
}

function makeClient() {
  const sockets: FakeSocket[] = [];
  const scheduled: { fn: () => void; ms: number }[] = [];
  const client = new HaWsClient({
    url: 'ws://x',
    token: 'tok',
    createSocket: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    schedule: (fn, ms) => scheduled.push({ fn, ms }),
  });
  return { client, sockets, scheduled };
}

test('client: authenticates, subscribes, delivers state changes, reports connection', () => {
  const { client, sockets } = makeClient();
  const changes: unknown[] = [];
  const conn: boolean[] = [];
  client.onState((c) => changes.push(c));
  client.onConnection((c) => conn.push(c));
  client.start();
  const s = sockets[0]!;
  s.emit('message', { type: 'auth_required' });
  assert.deepEqual(s.sent[0], { type: 'auth', access_token: 'tok' });
  assert.equal(client.connected, false);
  s.emit('message', { type: 'auth_ok' });
  assert.equal(client.connected, true);
  assert.deepEqual(conn, [true]);
  const sub = s.sent[1]!;
  assert.equal(sub['type'], 'subscribe_events');
  assert.equal(sub['event_type'], 'state_changed');
  const newState = { entity_id: 'switch.k', state: 'on', attributes: {}, last_changed: 't' };
  s.emit('message', { type: 'event', id: sub['id'], event: { event_type: 'state_changed', data: { entity_id: 'switch.k', new_state: newState } } });
  assert.deepEqual(changes, [{ entityId: 'switch.k', newState }]);
});

test('client: generic subscribeEvents, unsubscribe sends unsubscribe_events', () => {
  const { client, sockets } = makeClient();
  client.start();
  const s = sockets[0]!;
  s.emit('message', { type: 'auth_required' });
  s.emit('message', { type: 'auth_ok' });
  const got: unknown[] = [];
  const off = client.subscribeEvents('mobile_app_notification_action', (d) => got.push(d));
  const sub = s.sent.at(-1)!;
  assert.equal(sub['event_type'], 'mobile_app_notification_action');
  s.emit('message', { type: 'event', id: sub['id'], event: { data: { action: 'ALLOW' } } });
  assert.deepEqual(got, [{ data: { action: 'ALLOW' } }]);
  off();
  assert.deepEqual({ type: s.sent.at(-1)!['type'], subscription: s.sent.at(-1)!['subscription'] }, {
    type: 'unsubscribe_events',
    subscription: sub['id'],
  });
});

test('client: reconnects with backoff and resubscribes after reconnect', () => {
  const { client, sockets, scheduled } = makeClient();
  const conn: boolean[] = [];
  client.onConnection((c) => conn.push(c));
  client.onState(() => {});
  client.start();
  sockets[0]!.emit('message', { type: 'auth_required' });
  sockets[0]!.emit('message', { type: 'auth_ok' });
  sockets[0]!.emit('close');
  assert.equal(client.connected, false);
  assert.deepEqual(conn, [true, false]);
  assert.equal(scheduled[0]!.ms, 1000);
  scheduled[0]!.fn();
  const s2 = sockets[1]!;
  s2.emit('message', { type: 'auth_required' });
  s2.emit('message', { type: 'auth_ok' });
  assert.equal(s2.sent.filter((m) => m['type'] === 'subscribe_events').length, 1);
  assert.equal(client.connected, true);
});

test('client: auth_invalid closes and backs off; stop() prevents reconnects', () => {
  const { client, sockets, scheduled } = makeClient();
  client.start();
  sockets[0]!.emit('message', { type: 'auth_required' });
  sockets[0]!.emit('message', { type: 'auth_invalid' });
  assert.equal(client.connected, false);
  assert.equal(scheduled.length, 1);
  client.stop();
  scheduled[0]!.fn();
  assert.equal(sockets.length, 1);
});

test('toResult reads success and error answers', () => {
  assert.deepEqual(toResult({ type: 'result', id: 4, success: true, result: { a: 1 } }), { id: 4, ok: true, result: { a: 1 } });
  assert.deepEqual(toResult({ type: 'result', id: 5, success: false, error: { code: 'unauthorized', message: 'Unauthorized' } }), {
    id: 5,
    ok: false,
    error: 'Unauthorized',
  });
  assert.equal(toResult({ type: 'event', id: 4 }), null);
});

test('client: command resolves with its result, rejects on error, close and when offline', async () => {
  const { client, sockets } = makeClient();
  await assert.rejects(client.command({ type: 'x' }), /not connected/);
  client.start();
  const s = sockets[0]!;
  s.emit('message', { type: 'auth_required' });
  s.emit('message', { type: 'auth_ok' });
  const ok = client.command<{ n: number }>({ type: 'config/entity_registry/get_entries', entity_ids: ['light.a'] });
  const sent = s.sent.at(-1)!;
  assert.equal(sent['type'], 'config/entity_registry/get_entries');
  s.emit('message', { type: 'result', id: sent['id'], success: true, result: { n: 1 } });
  assert.deepEqual(await ok, { n: 1 });

  const bad = client.command({ type: 'y' });
  s.emit('message', { type: 'result', id: s.sent.at(-1)!['id'], success: false, error: { message: 'nope' } });
  await assert.rejects(bad, /nope/);

  const lost = client.command({ type: 'z' });
  s.emit('close');
  await assert.rejects(lost, /closed/);
  client.stop();
});
