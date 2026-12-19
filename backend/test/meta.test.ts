import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ambiguousShortNames, MetaResolver, metaTemplate, parseAliases, parseMeta, registryAliases, shortName } from '../src/apps/ha/meta.js';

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

test('parseAliases keeps non-empty string aliases only', () => {
  const m = parseAliases({
    'light.a': { aliases: ['Griesti', '', null, '  Lustra '] },
    'light.b': { aliases: [] },
    'light.c': null,
    'light.d': { other: 1 },
  });
  assert.deepEqual([...m], [['light.a', ['Griesti', 'Lustra']]]);
  assert.equal(parseAliases('junk').size, 0);
});

test('MetaResolver adds aliases when a source is given; alias errors keep names working', async () => {
  let fail = false;
  let t = 0;
  const ha = { renderTemplate: async () => JSON.stringify([['light.a', 'Virtuve', '']]) };
  const r = new MetaResolver(ha, undefined, 1000, () => t, async () => {
    if (fail) throw new Error('ws down');
    return new Map([['light.a', ['Griesti']]]);
  });
  await r.load(['light.a', 'light.b']);
  assert.deepEqual(r.get('light.a'), { area: 'Virtuve', device: '', aliases: ['Griesti'] });
  assert.deepEqual(r.get('light.b'), { area: '', device: '' });
  fail = true;
  t = 5000;
  await r.load(['light.a']);
  assert.deepEqual(r.get('light.a').aliases, ['Griesti']); // last known kept
});

test('registryAliases asks the entity registry once for all safe IDs', async () => {
  const sent: Record<string, unknown>[] = [];
  const src = registryAliases({
    command: async <T>(msg: Record<string, unknown>) => {
      sent.push(msg);
      return { 'light.a': { aliases: ['Griesti'] } } as T;
    },
  });
  const m = await src(['light.a', "x.y') evil"]);
  assert.deepEqual(sent, [{ type: 'config/entity_registry/get_entries', entity_ids: ['light.a'] }]);
  assert.deepEqual(m.get('light.a'), ['Griesti']);
});

test('ambiguousShortNames keeps full names when short names would clash', () => {
  const set = ambiguousShortNames([
    { id: 'switch.pagalma_varti', name: 'Pagalma vārti Home', device: 'Pagalma vārti' },
    { id: 'switch.garazas_varti', name: 'Garāžas vārti Home', device: 'Garāžas vārti' },
    { id: 'switch.a', name: 'Output 1 Virtuve', device: 'Output 1' },
    { id: 'light.b', name: 'Fasādes gaisma', device: 'Fasādes gaisma' },
  ]);
  assert.deepEqual([...set].sort(), ['switch.garazas_varti', 'switch.pagalma_varti']);
});

test('ambiguousShortNames: an unshortened name that clashes stays as is, the shortened one gets its full name', () => {
  const set = ambiguousShortNames([
    { id: 'switch.a', name: 'Output 1 Virtuve', device: 'Output 1' },
    { id: 'light.virtuve', name: 'Virtuve', device: '' },
  ]);
  assert.deepEqual([...set], ['switch.a']);
});
