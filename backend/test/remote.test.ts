import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HomeNetwork, homeIpv6Networks, inNetwork, parseNetwork, RemoteSwitch, switchAllows, traceIp, TRACE_URLS } from '../src/remote.js';
import type { HaState } from '../src/ha/client.js';

test('parseNetwork / inNetwork: IPv4 exact + CIDR, IPv6 /64 by default', () => {
  const v4 = parseNetwork('203.0.113.7')!;
  assert.equal(inNetwork('203.0.113.7', v4), true);
  assert.equal(inNetwork('203.0.113.8', v4), false);
  assert.equal(inNetwork('203.0.113.200', parseNetwork('203.0.113.0/24')!), true);
  assert.equal(inNetwork('203.0.114.1', parseNetwork('203.0.113.0/24')!), false);

  const v6 = parseNetwork('2001:db8:1:2:aaaa::1')!; // the Pi's address → its /64
  assert.equal(inNetwork('2001:db8:1:2:ffff:1:2:3', v6), true);
  assert.equal(inNetwork('2001:db8:1:3::1', v6), false);
  assert.equal(inNetwork('2001:db8:1:3::1', parseNetwork('2001:db8:1::/56')!), true);
  assert.equal(inNetwork('203.0.113.7', v6), false); // families never mix
  assert.equal(inNetwork('::ffff:203.0.113.7', parseNetwork('::ffff:203.0.113.0/120')!), true);

  assert.equal(parseNetwork('nonsense'), null);
  assert.equal(parseNetwork('10.0.0.0/33'), null);
});

test('traceIp reads the ip= line', () => {
  assert.equal(traceIp('fl=1\nh=1.1.1.1\nip=203.0.113.7\nts=1\n'), '203.0.113.7');
  assert.equal(traceIp('ip=2001:db8::1\n'), '2001:db8::1');
  assert.equal(traceIp('ip=<script>\n'), null);
});

test('HomeNetwork: detected IPs + fixed networks; failed detection keeps the last known', async () => {
  let answer: Record<string, string> | null = { [TRACE_URLS[0]!]: 'ip=203.0.113.7\n' };
  const fetchImpl = (async (url: string) => {
    if (!answer) throw new Error('offline');
    const body = answer[url];
    return body ? new Response(body) : new Response('', { status: 502 });
  }) as unknown as typeof fetch;
  const net = new HomeNetwork(['198.51.100.0/24'], fetchImpl);
  assert.equal(net.isHome('203.0.113.7'), false); // nothing detected yet
  await net.refresh();
  assert.deepEqual(net.addresses, ['203.0.113.7']);
  assert.equal(net.isHome('203.0.113.7'), true);
  assert.equal(net.isHome('198.51.100.9'), true); // fixed option
  assert.equal(net.isHome('192.0.2.1'), false);
  assert.equal(net.isHome(undefined), false);
  assert.equal(net.isHome('not-an-ip'), false);
  answer = null;
  await net.refresh();
  assert.equal(net.isHome('203.0.113.7'), true); // kept
});

test('RemoteSwitch caches, survives HA errors, missing entity = enabled', async () => {
  let state: HaState | null = { entity_id: 'input_boolean.x', state: 'off', attributes: {}, last_changed: '' };
  let fail = false;
  let reads = 0;
  let t = 0;
  const ha = {
    getState: async () => {
      reads++;
      if (fail) throw new Error('down');
      return state;
    },
    callService: async () => [],
  };
  const sw = new RemoteSwitch(ha, 'input_boolean.x', 1_000, () => t);
  assert.equal(await sw.enabled(), false);
  t = 500;
  assert.equal(await sw.enabled(), false);
  assert.equal(reads, 1); // cached
  t = 2_000;
  fail = true;
  assert.equal(await sw.enabled(), false); // last known kept while HA is down
  fail = false;
  state = null;
  t = 4_000;
  assert.equal(await sw.enabled(), true); // entity gone = no switch
  await sw.set(false);
  assert.equal(await sw.enabled(), false); // remembered at once
  assert.equal(await new RemoteSwitch(ha, '').enabled(), true);
});

test('RemoteSwitch fails closed: unavailable/unknown state or HA down since start = off', async () => {
  let state: HaState | null = { entity_id: 'input_boolean.x', state: 'unavailable', attributes: {}, last_changed: '' };
  let fail = true;
  const ha = {
    getState: async () => {
      if (fail) throw new Error('down');
      return state;
    },
    callService: async () => [],
  };
  const sw = new RemoteSwitch(ha, 'input_boolean.x', 0);
  assert.equal(await sw.enabled(), false); // HA never answered
  fail = false;
  assert.equal(await sw.enabled(), false); // unavailable
  state = { ...state!, state: 'unknown' };
  assert.equal(await sw.enabled(), false);
  state = { ...state, state: 'on' };
  assert.equal(await sw.enabled(), true);
  fail = true;
  assert.equal(await sw.enabled(), true); // last known kept
  assert.equal(switchAllows(null), true); // no such entity = no switch
  assert.equal(switchAllows({ state: 'off' }), false);
});

test('homeIpv6Networks: global IPv6 of enabled adapters as /64; link-local, ULA and IPv4 ignored', () => {
  const resp = {
    adapters: [
      {
        enabled: true,
        ipv4: [{ address: '192.0.2.10', network_prefix: 24 }],
        ipv6: [
          { address: '2001:db8:1:2:aaaa:bbbb:cccc:dddd', network_prefix: 64 },
          { address: 'fe80::1', network_prefix: 64 },
          { address: 'fd00::5', network_prefix: 64 },
          { address: '2001:db8:9::1', network_prefix: 128 },
        ],
      },
      { enabled: false, ipv6: [{ address: '2001:db8:7::1', network_prefix: 64 }] },
    ],
  };
  assert.deepEqual(homeIpv6Networks(resp), ['2001:db8:1:2:aaaa:bbbb:cccc:dddd/64', '2001:db8:9::1/64']);
  assert.deepEqual(homeIpv6Networks(null), []);
  assert.deepEqual(homeIpv6Networks({ adapters: 'x' }), []);
});

test('HomeNetwork: a phone on the home Wi-Fi over IPv6 counts as home via HA adapters (container has no IPv6)', async () => {
  const fetchImpl = (async (url: string) =>
    url === TRACE_URLS[0] ? new Response('ip=203.0.113.7\n') : Promise.reject(new Error('no IPv6 in the container'))) as unknown as typeof fetch;
  let lanUp = false;
  const net = new HomeNetwork([], fetchImpl, undefined, async () => {
    if (!lanUp) throw new Error('HA WebSocket not connected yet');
    return ['2001:db8:1:2::abcd/64'];
  });
  await net.refresh();
  assert.equal(net.isHome('203.0.113.7'), true);
  assert.equal(net.isHome('2001:db8:1:2:1111:2222:3333:4444'), false); // HA not reachable yet
  lanUp = true;
  await net.refresh();
  assert.equal(net.isHome('2001:db8:1:2:1111:2222:3333:4444'), true);
  assert.equal(net.isHome('2001:db8:1:3::1'), false);
  lanUp = false;
  await net.refresh();
  assert.equal(net.isHome('2001:db8:1:2:1111:2222:3333:4444'), true); // last known kept while HA is down
  assert.equal(net.isHome('203.0.113.7'), true);
});
