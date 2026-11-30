import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MetaResolver, metaTemplate, parseMeta, shortName } from '../src/apps/ha/meta.js';

test('shortName drops the device-name prefix', () => {
  assert.equal(shortName('Output 1 Virtuve', 'Output 1'), 'Virtuve');
  assert.equal(shortName('output 1 Virtuve', 'Output 1'), 'Virtuve');
});

test('shortName keeps the main entity (name = device name) and unrelated names', () => {
  assert.equal(shortName('Fasādes gaisma', 'Fasādes gaisma'), 'Fasādes gaisma');
  assert.equal(shortName('Ēdamzona kreisā', 'Shelly 2PM'), 'Ēdamzona kreisā');
  assert.equal(shortName('Virtuve', ''), 'Virtuve');
});

test('metaTemplate only templates plain entity IDs', () => {
  const tpl = metaTemplate(['switch.light_kitchen', "x.y') }}{{ evil", 'cover.0xa4c1']);
  assert.ok(tpl.includes('"switch.light_kitchen"'));
  assert.ok(tpl.includes('"cover.0xa4c1"'));
  assert.ok(!tpl.includes('evil'));
});

test('parseMeta reads rows and skips junk', () => {
  const m = parseMeta(JSON.stringify([['switch.a', 'Virtuve', 'Output 1'], ['switch.b', '', ''], 'junk', [1, 2]]));
  assert.deepEqual(m.get('switch.a'), { area: 'Virtuve', device: 'Output 1' });
  assert.deepEqual(m.get('switch.b'), { area: '', device: '' });
  assert.equal(m.size, 2);
  assert.equal(parseMeta('not json').size, 0);
});

test('MetaResolver caches, refreshes for new IDs, and survives HA errors', async () => {
  let calls = 0;
  let fail = false;
  let t = 0;
  const ha = {
    renderTemplate: async () => {
      calls++;
      if (fail) throw new Error('down');
      return JSON.stringify([['switch.a', 'Virtuve', 'Output 1']]);
    },
  };
  const r = new MetaResolver(ha, undefined, 1000, () => t);
  await r.load(['switch.a']);
  await r.load(['switch.a']);
  assert.equal(calls, 1);
  assert.equal(r.get('switch.a').area, 'Virtuve');

  await r.load(['switch.a', 'switch.new']); // new ID → refresh
  assert.equal(calls, 2);
  assert.deepEqual(r.get('switch.new'), { area: '', device: '' });

  fail = true;
  t = 5000;
  await r.load(['switch.a']);
  assert.equal(r.get('switch.a').area, 'Virtuve'); // last known kept
  assert.deepEqual(r.get('missing.x'), { area: '', device: '' });
});
