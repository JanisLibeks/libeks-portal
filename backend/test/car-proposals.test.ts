import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { CAR_INSTRUCTIONS, TOOLS } from '../src/apps/car/mcp.js';
import { MAX_PENDING, noonInRiga, today } from '../src/apps/car/proposals.js';
import { createDevice, saveRecord, type PhoneRecord } from '../src/apps/car/store.js';
import { ensureAdmins, openDb } from '../src/db.js';
import type { HaApi } from '../src/ha/client.js';
import { handleMcpMessage } from '../src/mcp/server.js';
import { API_AUD, makeKeys, sign } from './helpers.js';

const NOW = new Date('2026-12-29T22:30:00Z');
const noon = (day: string) => noonInRiga(day);
const ha: HaApi = { ping: async () => 'ok', getStates: async () => [], getState: async () => null, callService: async () => [], renderTemplate: async () => '[]' };

let db: DatabaseSync;
let app: FastifyInstance;
let headers: Record<string, string>;

const record = (id: string, kind: PhoneRecord['kind'], at: number, data: unknown, carId = 'e91'): PhoneRecord => ({
  schema: 1, id, kind, carId, createdAt: at, title: `Title ${id}`, summary: '', app: { version: '0.33.0', demo: false }, data,
});
const bookRecord = (id: string, day: string, entry: Record<string, unknown> = {}) =>
  record(`book-${id}`, 'book-entry', noon(day), { entry: { id, carId: 'e91', date: noon(day), category: 'maintenance', title: id, parts: [], attachments: [], ...entry }, total: 0 });

beforeEach(async () => {
  const { privateKey, verifier } = await makeKeys();
  db = openDb(':memory:');
  ensureAdmins(db, ['admin@example.com']);
  app = buildApp({ db, verifier, ha, haEntities: [], version: 'test', now: () => NOW });
  const { token } = createDevice(db, 'Phone', 'admin@example.com', NOW);
  headers = { 'cf-access-jwt-assertion': await sign(privateKey, { aud: API_AUD }), authorization: `Bearer ${token}` };
  const scan = { report: { results: [{ module: { id: 'DME' }, faults: [{ id: '2A87#1', moduleId: 'DME', code: '0x2A87', title: 'VANOS exhaust' }] }] } };
  for (const item of [
    record('scan-1', 'scan', noon('2026-12-20'), scan),
    record('live-1', 'live', noon('2026-12-20'), {}),
    record('note-1', 'note', noon('2026-12-20'), {}),
    record('scan-e38', 'scan', noon('2026-12-20'), {}, 'e38'),
    record('mileage-1', 'mileage', noon('2026-12-20'), { analysis: { clusterKm: 223_510 } }),
    bookRecord('oil', '2026-06-01', { km: 215_000 }),
  ]) saveRecord(db, item, null, NOW);
});

interface Result {
  isError: boolean;
  structuredContent: {
    error?: string;
    problems?: string[];
    duplicate?: boolean;
    message?: string;
    proposal?: { id: string; day: string; status: string; warnings: string[]; [key: string]: unknown };
    entries?: { id: string; status: string; addedBy?: string; title: string; total: number; date: number }[];
    allTime?: number;
    [key: string]: unknown;
  };
}

async function call(name: string, args: Record<string, unknown>): Promise<Result> {
  const context = { db, user: { email: 'admin@example.com', isAdmin: true, displayName: null }, now: () => NOW };
  const reply = await handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { tools: TOOLS, instructions: CAR_INSTRUCTIONS }, context);
  return (reply as { result: Result }).result;
}

let counter = 0;
const propose = (args: Record<string, unknown> = {}) =>
  call('propose_service_entry', { request_id: `request-${(counter += 1)}`, car_id: 'e91', title: 'VANOS solenoids', category: 'repair', ...args });
const sync = async (payload: Record<string, unknown>) => app.inject({ method: 'POST', url: '/api/car/sync', headers, payload });

test('a full proposal is stored as pending with the service book fields', async () => {
  const { isError, structuredContent } = await propose({
    date: '2026-12-28', km: 223_600, notes: ' Cleaned the seats ', done_by: 'shop', shop: 'Garage', labour_cost: 60,
    parts: [{ name: 'Solenoid', part_number: '11367585425', brand: 'BMW', quantity: 2, price: 95.5 }, { name: 'Seal' }],
    fixed_faults: [{ module: 'dme', code: '2a87' }], linked_records: ['scan-1', 'live-1', 'scan-1'],
  });
  assert.equal(isError, false);
  assert.match(structuredContent.message!, /Pending/);
  const { id, createdAt, ...proposal } = structuredContent.proposal!;
  assert.match(id, /^prop-/);
  assert.equal(createdAt, NOW.getTime());
  assert.deepEqual(proposal, {
    carId: 'e91', status: 'pending', entryId: null, day: '2026-12-28', title: 'VANOS solenoids', category: 'repair', km: 223_600,
    notes: 'Cleaned the seats', doneBy: 'shop', shop: 'Garage', labour: 60,
    parts: [{ name: 'Solenoid', number: '11367585425', brand: 'BMW', qty: 2, price: 95.5 }, { name: 'Seal', qty: 1 }],
    fixesFaults: [{ key: 'DME|2A87#1', moduleId: 'DME', title: 'VANOS exhaust' }],
    linkedRecords: [{ id: 'scan-1', kind: 'scan', title: 'Title scan-1' }, { id: 'live-1', kind: 'live', title: 'Title live-1' }],
    warnings: [],
  });
});

test('the date defaults to today in Riga and a future date is refused', async () => {
  assert.equal(today(NOW), '2026-12-30');
  assert.equal((await propose()).structuredContent.proposal!.day, '2026-12-30');
  assert.equal((await propose({ date: '2026-12-30', title: 'Same day' })).isError, false);
  const future = await propose({ date: '2026-12-31' });
  assert.deepEqual([future.isError, future.structuredContent.problems], [true, ['date is in the future']]);
  assert.equal(new Date(noon('2026-07-01')).toISOString(), '2026-07-01T09:00:00.000Z');
  assert.equal(new Date(noon('2026-12-01')).toISOString(), '2026-12-01T10:00:00.000Z');
});

test('bad input is refused and nothing is stored', async () => {
  const cases: [Record<string, unknown>, RegExp][] = [
    [{ car_id: 'e46' }, /Known cars: e38, e91/],
    [{ request_id: 'short' }, /request_id must be/],
    [{ title: '  ' }, /title is required/],
    [{ category: 'magic' }, /category must be one of/],
    [{ date: '2026-02-30' }, /real date/],
    [{ date: '29.12.2026' }, /real date/],
    [{ km: -1 }, /km must be a number/],
    [{ km: '223000' }, /km must be a number/],
    [{ labour_cost: -5 }, /labour_cost must be/],
    [{ done_by: 'neighbour' }, /done_by must be one of/],
    [{ done_by: 'self', shop: 'Garage' }, /shop cannot be combined/],
    [{ parts: [{ part_number: '1' }] }, /parts\[0\]\.name is required/],
    [{ parts: [{ name: 'Oil', quantity: 0 }] }, /parts\[0\]\.quantity must be/],
    [{ parts: ['Oil'] }, /parts\[0\] must be an object/],
    [{ parts: 'Oil' }, /parts must be a list/],
    [{ fixed_faults: [{ module: 'DME' }] }, /fixed_faults\[0\]\.code is required/],
    [{ linked_records: ['scan-e38'] }, /no scan or live recording "scan-e38"/],
    [{ linked_records: ['note-1'] }, /no scan or live recording "note-1"/],
    [{ notes: 'x'.repeat(4001) }, /notes is longer/],
    [{ hidden: true }, /hidden is not a known field/],
  ];
  for (const [args, expected] of cases) {
    const result = await propose(args);
    assert.equal(result.isError, true, JSON.stringify(args).slice(0, 80));
    assert.match(JSON.stringify(result.structuredContent), new RegExp(expected.source.replace(/"/g, '\\\\?"')));
  }
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM car_entry_proposals').get() as { n: number }).n, 0);
});

test('a mileage below the last known one for that date only warns', async () => {
  const warnings = async (args: Record<string, unknown>) => (await propose(args)).structuredContent.proposal!.warnings;
  assert.match((await warnings({ km: 223_000 }))[0]!, /lower than the last known mileage for that date: 223510 km on 2026-12-20/);
  assert.deepEqual(await warnings({ km: 216_000, date: '2026-07-01' }), []);
  assert.match((await warnings({ km: 214_000, date: '2026-06-01' }))[0]!, /215000 km on 2026-06-01/);
  assert.deepEqual(await warnings({ km: 100, date: '2020-01-01' }), []);
});

test('an unknown fault and a look-alike entry only warn', async () => {
  const first = (await propose({ fixed_faults: [{ module: 'EGS', code: '4F85' }] })).structuredContent.proposal!;
  assert.match(first.warnings[0]!, /EGS 4F85 is not in the synced scans/);
  assert.match((await propose({ title: 'vanos SOLENOIDS' })).structuredContent.proposal!.warnings[0]!, /already pending/);
});

test('a retry with the same request id never makes a duplicate', async () => {
  const first = await propose({ request_id: 'same-request' });
  const again = await propose({ request_id: 'same-request' });
  assert.deepEqual([first.structuredContent.duplicate, again.structuredContent.duplicate], [false, true]);
  assert.equal(again.structuredContent.proposal!.id, first.structuredContent.proposal!.id);
  assert.equal((await propose({ request_id: 'same-request', title: 'Brakes' })).structuredContent.error, 'request_id_reused');
  await sync({ records: [], proposals: { decisions: [{ id: first.structuredContent.proposal!.id, status: 'rejected' }] } });
  const late = await propose({ request_id: 'same-request' });
  assert.equal(late.structuredContent.proposal!.status, 'rejected');
  assert.equal((await call('list_service_history', { car_id: 'e91' })).structuredContent.entries!.length, 1);
});

test('the number of waiting entries is limited', async () => {
  for (let index = 0; index < MAX_PENDING; index += 1) assert.equal((await propose({ title: `Job ${index}` })).isError, false);
  assert.equal((await propose({ title: 'One more' })).structuredContent.error, 'too_many_pending');
});

test('the service history shows pending entries, costs do not count them', async () => {
  const { id } = (await propose({ labour_cost: 100, date: '2026-12-28' })).structuredContent.proposal!;
  const { entries } = (await call('list_service_history', { car_id: 'e91' })).structuredContent;
  assert.deepEqual(entries!.map((entry) => [entry.id, entry.status, entry.addedBy, entry.total, entry.date]), [
    [id, 'pending', 'claude', 100, noon('2026-12-28')],
    ['book-oil', 'saved', undefined, 0, noon('2026-06-01')],
  ]);
  assert.equal((await call('list_service_history', { car_id: 'e91', query: 'brake' })).structuredContent.entries!.length, 0);
  assert.equal((await call('list_service_history', { car_id: 'e38' })).structuredContent.entries!.length, 0);
  assert.equal((await call('get_service_entry', { car_id: 'e91', entry_id: id })).structuredContent['status'], 'pending');
  assert.equal((await call('costs_summary', { car_id: 'e91' })).structuredContent.allTime, 0);
});

test('the phone fetches pending entries and sends back its decisions', async () => {
  const ids: string[] = [];
  for (const title of ['Keep', 'Drop', 'Wait']) ids.push((await propose({ title })).structuredContent.proposal!.id);
  const [keep, drop, wait] = ids as [string, string, string];
  const fetched = (await sync({ records: [], proposals: { decisions: [] } })).json();
  assert.deepEqual(fetched.proposals.map((item: { id: string }) => item.id).sort(), [...ids].sort());

  const decisions = [{ id: keep, status: 'accepted', entryId: `claude-${keep}` }, { id: drop, status: 'rejected' }, { id: 'prop-unknown', status: 'rejected' }, { id: wait, status: 'maybe' }, null];
  const accepted = bookRecord(`claude-${keep}`, '2026-12-28', { title: 'Keep', addedBy: 'claude' });
  const answered = (await sync({ records: [accepted], proposals: { decisions } })).json();
  assert.deepEqual(answered.decided, [keep, drop, 'prop-unknown']);
  assert.deepEqual(answered.proposals.map((item: { id: string }) => item.id), [wait]);

  await sync({ records: [], proposals: { decisions: [{ id: keep, status: 'rejected' }] } });
  assert.equal((await call('get_service_entry', { car_id: 'e91', entry_id: keep })).structuredContent['status'], 'accepted');
  const saved = (await call('list_service_history', { car_id: 'e91', query: 'keep' })).structuredContent.entries!;
  assert.deepEqual(saved.map((entry) => [entry.id, entry.status, entry.addedBy]), [[`book-claude-${keep}`, 'saved', 'claude']]);
});

test('older phones keep the old sync answer', async () => {
  await propose();
  assert.deepEqual((await sync({ records: [bookRecord('tyres', '2026-12-01')] })).json(), { accepted: ['book-tyres'], rejected: [] });
  assert.equal((await sync({ records: [] })).statusCode, 400);
});

test('proposals need the phone token and the instructions explain pending', async () => {
  const response = await app.inject({ method: 'POST', url: '/api/car/sync', headers: { ...headers, authorization: 'Bearer wrong' }, payload: { records: [], proposals: {} } });
  assert.equal(response.statusCode, 401);
  assert.match(CAR_INSTRUCTIONS, /pending until they accept it/);
  assert.equal(TOOLS.some((tool) => /delete|update|edit|accept/.test(tool.name)), false);
});
