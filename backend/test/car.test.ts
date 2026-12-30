import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { CryptoKey } from 'jose';
import { buildApp } from '../src/app.js';
import { openDb, ensureAdmins, addUser, grantApp } from '../src/db.js';
import type { HaApi } from '../src/ha/client.js';
import type { AccessVerifier } from '../src/auth/access.js';
import { handleMcp, TOOLS } from '../src/apps/car/mcp.js';
import { makeKeys, sign, API_AUD, PORTAL_AUD } from './helpers.js';

const MCP_AUD = 'mcp-aud';

const ha: HaApi = {
  ping: async () => 'ok',
  getStates: async () => [],
  getState: async () => null,
  callService: async () => [],
  renderTemplate: async () => '[]',
};

let privateKey: CryptoKey;
let verifier: AccessVerifier;
beforeEach(async () => {
  ({ privateKey, verifier } = await makeKeys());
});

function setup() {
  const db = openDb(':memory:');
  ensureAdmins(db, ['admin@example.com']);
  addUser(db, 'user@example.com');
  grantApp(db, 'user@example.com', 'ha');
  const app = buildApp({ db, verifier, ha, haEntities: [], mcpAud: MCP_AUD, version: 'test' });
  return { app, db };
}

const userHeaders = async (email: string) => ({
  'cf-access-jwt-assertion': await sign(privateKey, { aud: API_AUD }),
  'x-portal-user-jwt': await sign(privateKey, { aud: PORTAL_AUD, email }),
});

const scan = (id: string, at: number, faults: { code: string; title: string; status?: string }[], extra: Record<string, unknown> = {}) => ({
  schema: 1,
  id,
  kind: 'scan',
  carId: 'e38',
  createdAt: at,
  title: 'Scan',
  summary: `${faults.length} faults`,
  app: { version: '0.10.0', demo: false, car: { chassis: 'E38', model: '740i', year: 1999 } },
  data: {
    report: {
      id,
      carId: 'e38',
      startedAt: at,
      finishedAt: at + 1000,
      results: [
        {
          module: { id: 'IHKA', name: 'Climate' },
          state: faults.length ? 'faults' : 'ok',
          faultCount: faults.length,
          activeCount: 0,
          variant: 'IHKA38_3',
          faults: faults.map((f) => ({ moduleId: 'IHKA', code: f.code, title: f.title, status: f.status ?? 'stored', count: 1, environment: [] })),
        },
        { module: { id: 'EDC', name: 'Damper control' }, state: 'no-response', faultCount: 0, activeCount: 0 },
      ],
    },
  },
  ...extra,
});

async function newDevice(app: ReturnType<typeof setup>['app']) {
  const res = await app.inject({ method: 'POST', url: '/api/apps/car/devices', headers: await userHeaders('admin@example.com'), payload: { name: 'Phone' } });
  assert.equal(res.statusCode, 201);
  return res.json().token as string;
}

const syncHeaders = async (token?: string) => ({
  'cf-access-jwt-assertion': await sign(privateKey, { aud: API_AUD }),
  ...(token ? { authorization: `Bearer ${token}` } : {}),
});

test('device token is shown once and stored only hashed', async () => {
  const { app, db } = setup();
  const token = await newDevice(app);
  assert.match(token, /^lc_/);
  const row = db.prepare('SELECT token_hash FROM car_devices').get() as { token_hash: string };
  assert.notEqual(row.token_hash, token);
  assert.equal(row.token_hash.length, 64);
  const list = (await app.inject({ url: '/api/apps/car/devices', headers: await userHeaders('admin@example.com') })).json();
  assert.equal(JSON.stringify(list).includes(token), false);
});

test('sync needs the Access service JWT and a valid device token', async () => {
  const { app } = setup();
  const token = await newDevice(app);
  const payload = { records: [scan('s1', 1000, [])] };
  assert.equal((await app.inject({ method: 'POST', url: '/api/car/sync', payload })).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: '/api/car/sync', headers: await syncHeaders(), payload })).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: '/api/car/sync', headers: await syncHeaders('lc_wrongwrongwrongwrongwrong'), payload })).statusCode, 401);
  const noAccess = await app.inject({ method: 'POST', url: '/api/car/sync', headers: { authorization: `Bearer ${token}` }, payload });
  assert.equal(noAccess.statusCode, 401);
  const ok = await app.inject({ method: 'POST', url: '/api/car/sync', headers: await syncHeaders(token), payload });
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(ok.json(), { accepted: ['s1'], rejected: [] });
});

test('percent-encoded sync path still needs a device token (portal user JWT is not enough)', async () => {
  const { app, db } = setup();
  const token = await newDevice(app);
  const payload = { records: [scan('evil', 1000, [])] };
  for (const url of ['/api/car/%73ync', '/api/c%61r/sync', '/api/car/sync?x=1', '/%61pi/car/sync']) {
    for (const email of ['user@example.com', 'admin@example.com']) {
      const res = await app.inject({ method: 'POST', url, headers: await userHeaders(email), payload });
      assert.equal(res.statusCode, 401, `${url} as ${email}`);
    }
    const ok = await app.inject({ method: 'POST', url, headers: await syncHeaders(token), payload: { records: [scan(`ok-${url}`, 1000, [])] } });
    assert.equal(ok.statusCode, 200, `${url} with device token`);
  }
  const ids = (db.prepare('SELECT id FROM car_records').all() as { id: string }[]).map((r) => r.id);
  assert.equal(ids.includes('evil'), false);
});

test('revoked device can no longer sync', async () => {
  const { app } = setup();
  const token = await newDevice(app);
  const h = await userHeaders('admin@example.com');
  const id = (await app.inject({ url: '/api/apps/car/devices', headers: h })).json().devices[0].id;
  assert.equal((await app.inject({ method: 'POST', url: `/api/apps/car/devices/${id}/delete`, headers: h })).statusCode, 200);
  const res = await app.inject({ method: 'POST', url: '/api/car/sync', headers: await syncHeaders(token), payload: { records: [scan('s1', 1, [])] } });
  assert.equal(res.statusCode, 401);
});

test('sync validates records, upserts by id and accepts large bodies', async () => {
  const { app, db } = setup();
  const token = await newDevice(app);
  const bad = { ...scan('x', 1, []), kind: 'flash' };
  const big = scan('big', 2, Array.from({ length: 300 }, (_, i) => ({ code: `0x${i}`, title: `Fault ${i} `.repeat(10) })));
  const res = await app.inject({ method: 'POST', url: '/api/car/sync', headers: await syncHeaders(token), payload: { records: [bad, big] } });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json().rejected, [{ id: 'x', error: 'bad_kind' }]);
  await app.inject({ method: 'POST', url: '/api/car/sync', headers: await syncHeaders(token), payload: { records: [{ ...big, summary: 'changed' }] } });
  const rows = db.prepare('SELECT id, summary FROM car_records').all() as { id: string; summary: string }[];
  assert.deepEqual(rows.map((r) => ({ ...r })), [{ id: 'big', summary: 'changed' }]);
});

test('Auto tile API is admin-only and summarises the last scan', async () => {
  const { app } = setup();
  const token = await newDevice(app);
  await app.inject({
    method: 'POST',
    url: '/api/car/sync',
    headers: await syncHeaders(token),
    payload: {
      records: [
        scan('s1', 1000, [{ code: '0x10', title: 'Water valve' }]),
        scan('s2', 2000, [{ code: '0x10', title: 'Water valve' }, { code: '0x20', title: 'Blower', status: 'active' }]),
        { ...scan('demo', 3000, [{ code: '0x99', title: 'Demo' }]), app: { version: '0.10.0', demo: true } },
      ],
    },
  });
  assert.equal((await app.inject({ url: '/api/apps/car/summary', headers: await userHeaders('user@example.com') })).statusCode, 403);
  const me = (await app.inject({ url: '/api/me', headers: await userHeaders('user@example.com') })).json();
  assert.equal(me.apps.some((a: { id: string }) => a.id === 'car'), false);

  const sum = (await app.inject({ url: '/api/apps/car/summary', headers: await userHeaders('admin@example.com') })).json();
  assert.equal(sum.cars.length, 1);
  const car = sum.cars[0];
  assert.equal(car.carId, 'e38');
  assert.equal(car.model, '740i');
  assert.equal(car.lastScan.recordId, 's2');
  assert.equal(car.lastScan.modulesAnswered, 1);
  assert.equal(car.lastScan.activeCount, 1);
  assert.deepEqual(car.openFaults.map((f: { code: string }) => f.code), ['0x10', '0x20']);

  const faults = (await app.inject({ url: '/api/apps/car/cars/e38/faults', headers: await userHeaders('admin@example.com') })).json().faults;
  assert.equal(faults.find((f: { code: string }) => f.code === '0x10').seenInScans, 2);
});

test('admins cannot grant the Auto app to other users', async () => {
  const { app } = setup();
  const res = await app.inject({ method: 'POST', url: '/api/admin/users/user@example.com/apps', headers: await userHeaders('admin@example.com'), payload: { apps: [{ app: 'car' }] } });
  assert.equal(res.statusCode, 400);
});

// ---------------------------------------------------------------- MCP

const mcpHeaders = async (email: string, aud = MCP_AUD) => ({ 'cf-access-jwt-assertion': await sign(privateKey, { aud, email }) });

test('MCP: needs the MCP Access JWT of an admin', async () => {
  const { app } = setup();
  const body = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
  assert.equal((await app.inject({ method: 'POST', url: '/mcp', payload: body })).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: '/mcp', headers: await mcpHeaders('admin@example.com', PORTAL_AUD), payload: body })).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: '/mcp', headers: await mcpHeaders('user@example.com'), payload: body })).statusCode, 403);
  const ok = await app.inject({ method: 'POST', url: '/mcp', headers: await mcpHeaders('admin@example.com'), payload: body });
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(
    ok.json().result.tools.map((t: { name: string }) => t.name),
    ['list_cars', 'get_last_scan', 'list_faults', 'get_live_recordings', 'get_history', 'explain_fault', 'list_service_history', 'get_service_entry', 'propose_service_entry', 'costs_summary', 'list_app_sessions', 'get_app_log'],
  );
});

test('MCP: off without access_mcp_aud', async () => {
  const db = openDb(':memory:');
  ensureAdmins(db, ['admin@example.com']);
  const app = buildApp({ db, verifier, ha, haEntities: [], version: 'test' });
  const res = await app.inject({ method: 'POST', url: '/mcp', headers: await mcpHeaders('admin@example.com'), payload: { jsonrpc: '2.0', id: 1, method: 'ping' } });
  assert.equal(res.statusCode, 401); // not a public path: falls through to the normal portal auth
});

test('MCP: only the proposal tool writes and none can reach a car', async () => {
  const names = TOOLS.map((t) => t.name).join(' ');
  assert.doesNotMatch(names, /clear|delete|write|code|run|reset|set|send|flash/i);
  const { db } = setup();
  const list = (await handleMcp({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, db)) as { result: { tools: { name: string; annotations: { readOnlyHint: boolean; destructiveHint: boolean } }[] } };
  assert.deepEqual(list.result.tools.filter((t) => !t.annotations.readOnlyHint).map((t) => t.name), ['propose_service_entry']);
  assert.ok(list.result.tools.every((t) => !t.annotations.destructiveHint));
});

test('MCP: initialize, notifications and tool calls', async () => {
  const { app, db } = setup();
  const token = await newDevice(app);
  await app.inject({ method: 'POST', url: '/api/car/sync', headers: await syncHeaders(token), payload: { records: [scan('s1', 1000, [{ code: '0x10', title: 'Water valve' }])] } });

  const init = (await handleMcp({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } } }, db)) as {
    result: { protocolVersion: string; capabilities: unknown };
  };
  assert.equal(init.result.protocolVersion, '2025-03-26');
  assert.equal(await handleMcp({ jsonrpc: '2.0', method: 'notifications/initialized' }, db), null);

  const note = await app.inject({ method: 'POST', url: '/mcp', headers: await mcpHeaders('admin@example.com'), payload: { jsonrpc: '2.0', method: 'notifications/initialized' } });
  assert.equal(note.statusCode, 202);

  const call = async (name: string, args: Record<string, unknown>) =>
    ((await handleMcp({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } }, db)) as { result: { structuredContent: Record<string, unknown>; isError: boolean } }).result;
  assert.equal(((await call('list_cars', {})).structuredContent['cars'] as unknown[]).length, 1);
  assert.equal((await call('get_last_scan', { car_id: 'e38' })).structuredContent['faultCount'], 1);
  assert.equal((await call('explain_fault', { car_id: 'e38', module_id: 'ihka', code: '0x10' })).structuredContent['title'], 'Water valve');
  assert.equal((await call('explain_fault', { car_id: 'e38', module_id: 'DME', code: '1' })).isError, true);
  assert.equal(((await call('get_history', { car_id: 'e38' })).structuredContent['entries'] as unknown[]).length, 1);

  const unknown = (await handleMcp({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'clear_faults', arguments: {} } }, db)) as { error: { code: number } };
  assert.equal(unknown.error.code, -32602);
  assert.equal((await app.inject({ method: 'GET', url: '/mcp', headers: await mcpHeaders('admin@example.com') })).statusCode, 405);
});

const appLogRecord = (id: string, at: number, carId: string, failed: number) => ({
  schema: 1,
  id,
  kind: 'app-log',
  carId,
  createdAt: at,
  title: `App session ${id}`,
  summary: `${failed} failed`,
  app: { version: '0.22.0', demo: false },
  data: {
    session: id.replace('log-', ''),
    startedAt: at,
    running: false,
    appVersion: '0.22.0',
    carId,
    protocol: 'D-CAN',
    jobs: { started: 3, ok: 3 - failed, failed },
    errors: failed ? [{ count: failed, text: 'C_C_LESEN on D_KBM: ERROR_BIN_BUFFER' }] : [],
    engineLog: ['10:00:00.000 I [1] App start.', '10:00:01.000 I [5] Job #1 start: C_C_LESEN on D_KBM', '10:00:01.200 I [5] Job #1 failed in 200 ms: C_C_LESEN on D_KBM: ERROR_BIN_BUFFER', '10:00:02.000 I [5] Job #2 ok in 50 ms'].join('\n'),
    trace: "executeJob('d_kbm.grp'): 'C_C_LESEN'\nerror: ERROR_BIN_BUFFER",
    traceBytes: 25_000_000,
    traceBlocks: 1,
  },
});

test('app logs: kept out of car lists, served by list_app_sessions / get_app_log', async () => {
  const { app, db } = setup();
  const token = await newDevice(app);
  const res = await app.inject({
    method: 'POST',
    url: '/api/car/sync',
    headers: await syncHeaders(token),
    payload: { records: [scan('s1', 1000, []), appLogRecord('log-a', 2000, 'e91', 1), appLogRecord('log-b', 3000, 'app', 0)] },
  });
  assert.deepEqual(res.json().rejected, []);
  const call = async (name: string, args: Record<string, unknown>) =>
    ((await handleMcp({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } }, db)) as { result: { structuredContent: Record<string, unknown>; isError: boolean } }).result;

  // no phantom car "app", logs not in the history list or the record count
  const cars = (await call('list_cars', {})).structuredContent['cars'] as { carId: string; records: number }[];
  assert.deepEqual(cars.map((c) => [c.carId, c.records]), [['e38', 1]]);
  assert.equal(((await call('get_history', { car_id: 'e91' })).structuredContent['entries'] as unknown[]).length, 0);
  assert.equal(((await call('get_history', { car_id: 'e91', kind: 'app-log' })).structuredContent['entries'] as unknown[]).length, 1);

  const all = (await call('list_app_sessions', {})).structuredContent['sessions'] as { id: string; carId: string | null; jobs: { failed: number } }[];
  assert.deepEqual(all.map((s) => [s.id, s.carId]), [['log-b', null], ['log-a', 'e91']]);
  assert.deepEqual(((await call('list_app_sessions', { with_errors: true })).structuredContent['sessions'] as { id: string }[]).map((s) => s.id), ['log-a']);
  assert.deepEqual(((await call('list_app_sessions', { car_id: 'e91' })).structuredContent['sessions'] as { id: string }[]).map((s) => s.id), ['log-a']);

  const failed = (await call('get_app_log', { session_id: 'log-a', grep: 'failed', context: 1 })).structuredContent as { lines: string[]; matchedLines: number };
  assert.equal(failed.matchedLines, 3);
  assert.match(failed.lines[1]!, /^3: .*ERROR_BIN_BUFFER/);
  const paged = (await call('get_app_log', { session_id: 'log-a', limit: 2 })).structuredContent as { lines: string[]; nextOffset: number | null; totalLines: number };
  assert.deepEqual([paged.lines.length, paged.nextOffset, paged.totalLines], [2, 2, 4]);
  const trace = (await call('get_app_log', { session_id: 'log-a', part: 'trace', grep: '/error: \\w+/' })).structuredContent as { lines: string[]; note: string };
  assert.deepEqual(trace.lines, ['2: error: ERROR_BIN_BUFFER']);
  assert.match(trace.note, /failed/);
  assert.equal((await call('get_app_log', { session_id: 'log-a', grep: '/(/' })).structuredContent['error'], 'bad_grep');
  assert.equal((await call('get_app_log', { session_id: 's1' })).isError, true); // a scan is not an app log
});

const bookEntry = (id: string, at: number, x: Record<string, unknown> = {}) => ({
  schema: 1,
  id: `book-${id}`,
  kind: 'book-entry',
  carId: 'e38',
  createdAt: at,
  updatedAt: at,
  title: String(x['title'] ?? id),
  summary: '',
  app: { version: '0.28.0', demo: false },
  data: { entry: { id, carId: 'e38', date: at, createdAt: at, category: 'maintenance', title: id, parts: [], attachments: [], ...x }, total: x['total'] ?? 0 },
});

test('service book: synced entries, MCP history / entry / costs, kept out of the diagnostics lists', async () => {
  const { app, db } = setup();
  const token = await newDevice(app);
  const y = new Date().getFullYear();
  const jan = new Date(y, 0, 15).getTime();
  const lastYear = new Date(y - 1, 5, 1).getTime();
  const res = await app.inject({
    method: 'POST',
    url: '/api/car/sync',
    headers: await syncHeaders(token),
    payload: {
      records: [
        scan('s1', 1000, []),
        bookEntry('coolant', lastYear, { title: 'Coolant flush', km: 228000, notes: 'BMW blue 50/50', parts: [{ name: 'Coolant', number: '83192211191', qty: 2, price: 15 }], total: 30 }),
        bookEntry('oil', jan, { title: 'Oil + filter', km: 231000, total: 80.5 }),
        bookEntry('scan-auto', jan + 1, { title: 'Scan · No faults', category: 'diagnostics', auto: { kind: 'scan' } }),
        bookEntry('hidden', jan + 2, { title: 'Hidden', hidden: true, total: 999 }),
      ],
    },
  });
  assert.deepEqual(res.json().rejected, []);

  const call = async (name: string, args: Record<string, unknown>) =>
    ((await handleMcp({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } }, db)) as { result: { structuredContent: Record<string, unknown>; isError: boolean } }).result;
  const list = (await call('list_service_history', { car_id: 'e38' })).structuredContent['entries'] as { id: string; automatic: string | null }[];
  assert.deepEqual(list.map((e) => e.id), ['book-scan-auto', 'book-oil', 'book-coolant']);
  const manual = (await call('list_service_history', { car_id: 'e38', automatic: false })).structuredContent['entries'] as unknown[];
  assert.equal(manual.length, 2);
  const found = (await call('list_service_history', { car_id: 'e38', query: '83192211191' })).structuredContent['entries'] as { id: string; km: number }[];
  assert.deepEqual(found.map((e) => [e.id, e.km]), [['book-coolant', 228000]]);
  assert.equal((await call('get_service_entry', { car_id: 'e38', entry_id: 'coolant' })).structuredContent['notes'], 'BMW blue 50/50');
  assert.equal((await call('get_service_entry', { car_id: 'e91', entry_id: 'coolant' })).isError, true);
  const costs = (await call('costs_summary', { car_id: 'e38' })).structuredContent;
  assert.equal(costs['allTime'], 110.5);
  assert.equal(costs['thisYear'], 80.5);
  assert.equal(costs['lastKm'], 231000);

  // The diagnostics history and the car list keep showing diagnostics only.
  const hist = (await call('get_history', { car_id: 'e38' })).structuredContent['entries'] as { kind: string }[];
  assert.deepEqual(hist.map((e) => e.kind), ['scan']);
  const cars = (await call('list_cars', {})).structuredContent['cars'] as { records: number; chassis?: string }[];
  assert.equal(cars[0]!.records, 1);
  assert.equal(cars[0]!.chassis, 'E38');
});

test('Auto page: service book view, photo previews, km line and the history feed', async () => {
  const { app } = setup();
  const token = await newDevice(app);
  const y = new Date().getFullYear();
  const jan = new Date(y, 0, 15).getTime();
  const lastYear = new Date(y - 1, 5, 1).getTime();
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString('base64');
  const mileage = (id: string, at: number, km: number) => ({
    schema: 1,
    id,
    kind: 'mileage',
    carId: 'e38',
    createdAt: at,
    title: 'Mileage check',
    summary: `consistent · ${km} km`,
    app: { version: '0.30.0', demo: false },
    data: { analysis: { verdict: 'consistent', clusterKm: km, highestKm: km, reasons: [] }, readings: [] },
  });
  const res = await app.inject({
    method: 'POST',
    url: '/api/car/sync',
    headers: await syncHeaders(token),
    payload: {
      records: [
        { ...scan('s1', lastYear - 10, []), note: 'Before the coolant job' },
        mileage('m1', jan - 5, 230990),
        bookEntry('coolant', lastYear, {
          title: 'Coolant flush',
          km: 228000,
          doneBy: 'shop',
          shop: 'Garage',
          notes: 'BMW blue 50/50',
          parts: [{ name: 'Coolant', number: '83192211191', qty: 2, price: 15 }],
          labour: 40,
          total: 70,
          fixesFaults: [{ key: 'IHKA|0x10', title: 'Water valve', moduleId: 'IHKA' }],
          attachments: [
            { id: 'a1', file: 'p.jpg', kind: 'receipt', mime: 'image/jpeg', bytes: 100, addedAt: lastYear, caption: 'Bill', preview: `data:image/jpeg;base64,${jpeg}` },
            { id: 'a2', file: 'q.jpg', kind: 'photo', mime: 'image/jpeg', bytes: 100, addedAt: lastYear, preview: 'data:text/html;base64,PGI+' },
          ],
        }),
        bookEntry('oil', jan, { title: 'Oil + filter', km: 231000, total: 80.5 }),
        bookEntry('cbs', jan + 1, { title: 'Service indicator reset', auto: { kind: 'service', ok: true, details: ['Choice: Oil service', 'Done'] } }),
        bookEntry('code', jan + 2, { title: 'Coding · Light module', category: 'coding', auto: { kind: 'coding', ok: true, details: ['Written'], changes: [{ moduleId: 'LCM', keyword: 'TFL', from: 'nicht_aktiv', to: 'aktiv' }] } }),
        bookEntry('scan-auto', jan + 3, { title: 'Scan · No faults', category: 'diagnostics', auto: { kind: 'scan' } }),
        bookEntry('hidden', jan + 4, { title: 'Hidden', hidden: true, total: 999, auto: { kind: 'service' } }),
      ],
    },
  });
  assert.deepEqual(res.json().rejected, []);
  const admin = await userHeaders('admin@example.com');
  for (const url of ['/api/apps/car/cars/e38/book', '/api/apps/car/cars/e38/feed', '/api/apps/car/cars/e38/book/book-coolant/attachments/a1'])
    assert.equal((await app.inject({ url, headers: await userHeaders('user@example.com') })).statusCode, 403, url);

  const page = (await app.inject({ url: '/api/apps/car/cars/e38/book', headers: admin })).json();
  assert.deepEqual(
    page.entries.map((e: { id: string }) => e.id),
    ['book-scan-auto', 'book-code', 'book-cbs', 'book-oil', 'book-coolant'],
  );
  const coolant = page.entries.find((e: { id: string }) => e.id === 'book-coolant');
  assert.equal(coolant.total, 70);
  assert.equal(coolant.partsCost, 30);
  assert.equal(coolant.doneBy, 'shop');
  assert.deepEqual(coolant.parts[0], { name: 'Coolant', number: '83192211191', qty: 2, price: 15 });
  assert.deepEqual(coolant.fixesFaults, [{ title: 'Water valve', moduleId: 'IHKA' }]);
  assert.deepEqual(
    coolant.attachments.map((a: { id: string; kind: string; preview: boolean }) => [a.id, a.kind, a.preview]),
    [['a1', 'receipt', true], ['a2', 'photo', false]],
  );
  assert.equal(JSON.stringify(page).includes('base64'), false); // previews are served one by one
  assert.deepEqual(page.entries.find((e: { id: string }) => e.id === 'book-code').auto.changes, [{ moduleId: 'LCM', keyword: 'TFL', from: 'nicht_aktiv', to: 'aktiv' }]);
  assert.equal(page.costs.allTime, 150.5);
  assert.equal(page.costs.thisYear, 80.5);
  assert.deepEqual([page.costs.parts, page.costs.labour, page.costs.other], [30, 40, 80.5]);
  assert.deepEqual(
    page.km.map((p: { km: number; source: string }) => [p.km, p.source]),
    [[228000, 'book'], [230990, 'mileage'], [231000, 'book']],
  );

  const img = await app.inject({ url: '/api/apps/car/cars/e38/book/book-coolant/attachments/a1', headers: admin });
  assert.equal(img.statusCode, 200);
  assert.equal(img.headers['content-type'], 'image/jpeg');
  assert.deepEqual(img.rawPayload, Buffer.from(jpeg, 'base64'));
  // Not a plain image (or another car) → nothing.
  assert.equal((await app.inject({ url: '/api/apps/car/cars/e38/book/book-coolant/attachments/a2', headers: admin })).statusCode, 404);
  assert.equal((await app.inject({ url: '/api/apps/car/cars/e91/book/book-coolant/attachments/a1', headers: admin })).statusCode, 404);

  // Feed: history records + the book's service / coding entries (not its scan copies or hidden entries).
  const feed = (await app.inject({ url: '/api/apps/car/cars/e38/feed', headers: admin })).json();
  assert.deepEqual(
    feed.items.map((i: { id: string; kind: string }) => [i.id, i.kind]),
    [['book-code', 'coding'], ['book-cbs', 'service'], ['m1', 'mileage'], ['s1', 'scan']],
  );
  assert.equal(feed.items[0].details[0], 'LCM TFL: nicht_aktiv → aktiv');
  assert.equal(feed.items[1].summary, 'Choice: Oil service');
  assert.equal(feed.items[3].note, 'Before the coolant job');
  assert.equal(feed.more, false);
  const only = async (kind: string) => (await app.inject({ url: `/api/apps/car/cars/e38/feed?kind=${kind}`, headers: admin })).json().items.map((i: { id: string }) => i.id);
  assert.deepEqual(await only('service'), ['book-cbs']);
  assert.deepEqual(await only('coding'), ['book-code']);
  assert.deepEqual(await only('scan'), ['s1']);
  const paged = (await app.inject({ url: '/api/apps/car/cars/e38/feed?limit=2&offset=1', headers: admin })).json();
  assert.deepEqual([paged.items.map((i: { id: string }) => i.id), paged.more], [['book-cbs', 'm1'], true]);
  assert.equal((await app.inject({ url: '/api/apps/car/cars/e38/feed?kind=app-log', headers: admin })).statusCode, 400);

  const sum = (await app.inject({ url: '/api/apps/car/summary', headers: admin })).json();
  assert.equal(sum.cars[0].bookEntries, 6);
});

test('a car with only service book entries is listed', async () => {
  const { app } = setup();
  const token = await newDevice(app);
  await app.inject({ method: 'POST', url: '/api/car/sync', headers: await syncHeaders(token), payload: { records: [{ ...bookEntry('oil', 5000), carId: 'e91', app: { version: '0.30.0', demo: false, car: { chassis: 'E91' } } }] } });
  const cars = (await app.inject({ url: '/api/apps/car/summary', headers: await userHeaders('admin@example.com') })).json().cars;
  assert.deepEqual(
    cars.map((c: { carId: string; records: number; bookEntries: number; lastSyncAt: number; chassis: string }) => [c.carId, c.records, c.bookEntries, c.lastSyncAt, c.chassis]),
    [['e91', 0, 1, 5000, 'E91']],
  );
});
