import type { FastifyInstance } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import { getRecord, listRecords, RECORD_KINDS, recordsOf, type RecordKind } from './store.js';
import { explainFault, faultHistory, listCars, liveRecordings, scanView } from './summary.js';

/**
 * MCP server (Streamable HTTP, JSON responses) for the synced Libeks Car history.
 *
 * READ-ONLY by design: every tool only reads what the phone uploaded. There is no tool that talks to a
 * car, clears faults, codes or runs service functions — those stay on the phone behind hold-to-confirm.
 * Authentication happens in the app's onRequest hook (Cloudflare Access JWT for the MCP hostname;
 * admins only).
 */

export const MCP_PATH = '/mcp';
const SUPPORTED_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const SERVER_INFO = { name: 'libeks-car', title: 'Libeks Car (read-only)', version: '1.0.0' };

interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run: (args: Record<string, unknown>, db: DatabaseSync) => unknown;
}

const carArg = { car_id: { type: 'string', description: 'Car id from list_cars, e.g. "e38" or "e91".' } };
const s = (v: unknown) => (typeof v === 'string' ? v : '');
const n = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

export const TOOLS: Tool[] = [
  {
    name: 'list_cars',
    title: 'List cars',
    description: 'Cars with synced diagnostics: model, number of records, last scan summary and last mileage check.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: (_a, db) => ({ cars: listCars(db).map((c) => ({ ...c, lastScan: c.lastScan && { ...c.lastScan, modules: undefined, faults: undefined } })) }),
  },
  {
    name: 'get_last_scan',
    title: 'Last full scan',
    description: 'The newest full scan of a car: every module (answered / faults / no response, ECU variant) and every fault with its English text, status, count and freeze-frame values.',
    inputSchema: { type: 'object', properties: carArg, required: ['car_id'], additionalProperties: false },
    run: (a, db) => {
      const r = recordsOf(db, s(a['car_id']), 'scan', 1)[0];
      return r ? scanView(r) : { error: 'no_scan', message: 'No scan synced for this car yet.' };
    },
  },
  {
    name: 'list_faults',
    title: 'Faults with history',
    description: 'Faults of a car across its recent scans: whether it is in the last scan, in how many scans it appeared, first/last seen. Use it to tell persistent faults from one-offs.',
    inputSchema: {
      type: 'object',
      properties: { ...carArg, only_current: { type: 'boolean', description: 'Only faults in the last scan (default false).' } },
      required: ['car_id'],
      additionalProperties: false,
    },
    run: (a, db) => {
      const list = faultHistory(db, s(a['car_id']));
      return { faults: a['only_current'] === true ? list.filter((f) => f.inLastScan) : list };
    },
  },
  {
    name: 'get_live_recordings',
    title: 'Live data recordings',
    description: 'Without recording_id: list of live-data recordings. With recording_id: the values (id, label, unit) and samples (downsampled to at most 600).',
    inputSchema: {
      type: 'object',
      properties: { ...carArg, recording_id: { type: 'string' }, limit: { type: 'number', minimum: 1, maximum: 100 } },
      required: ['car_id'],
      additionalProperties: false,
    },
    run: (a, db) => {
      const id = s(a['recording_id']) || undefined;
      const r = liveRecordings(db, s(a['car_id']), { id, limit: n(a['limit'], 20) });
      return r ?? { error: 'not_found' };
    },
  },
  {
    name: 'get_history',
    title: 'History',
    description: 'History entries of a car (scans, fault reads, live recordings, mileage checks, coding backups, notes), newest first. With record_id: that full record.',
    inputSchema: {
      type: 'object',
      properties: {
        ...carArg,
        kind: { type: 'string', enum: [...RECORD_KINDS] },
        limit: { type: 'number', minimum: 1, maximum: 200 },
        record_id: { type: 'string' },
      },
      required: ['car_id'],
      additionalProperties: false,
    },
    run: (a, db) => {
      const id = s(a['record_id']);
      if (id) {
        const r = getRecord(db, id);
        return r && r.carId === s(a['car_id']) && !r.app?.demo ? r : { error: 'not_found' };
      }
      const kind = s(a['kind']);
      return {
        entries: listRecords(db, {
          carId: s(a['car_id']),
          kind: (RECORD_KINDS as readonly string[]).includes(kind) ? (kind as RecordKind) : undefined,
          limit: n(a['limit'], 30),
        }),
      };
    },
  },
  {
    name: 'explain_fault',
    title: 'Explain a fault',
    description: 'Everything stored about one fault: English text and original module text, fault types, freeze-frame values, how often and when it was seen. Combine with your own knowledge to explain likely causes; say clearly what is stored vs. your interpretation.',
    inputSchema: {
      type: 'object',
      properties: { ...carArg, module_id: { type: 'string', description: 'Module id, e.g. DME, IHKA.' }, code: { type: 'string', description: 'Fault code as listed.' } },
      required: ['car_id', 'module_id', 'code'],
      additionalProperties: false,
    },
    run: (a, db) => explainFault(db, s(a['car_id']), s(a['module_id']), s(a['code'])) ?? { error: 'not_found', message: 'This fault is not in the synced scans.' },
  },
];

type Id = string | number | null;
const ok = (id: Id, result: unknown) => ({ jsonrpc: '2.0', id, result });
const fail = (id: Id, code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } });

/** Handles one JSON-RPC message; null = notification (no response body). */
export function handleMcp(msg: unknown, db: DatabaseSync): object | null {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return fail(null, -32600, 'Invalid Request');
  const m = msg as { jsonrpc?: unknown; id?: Id; method?: unknown; params?: Record<string, unknown> };
  if (m.jsonrpc !== '2.0' || typeof m.method !== 'string') return fail(m.id ?? null, -32600, 'Invalid Request');
  const isNotification = m.id === undefined;
  if (isNotification) return null;
  const id = m.id ?? null;
  const p = m.params ?? {};

  switch (m.method) {
    case 'initialize': {
      const asked = typeof p['protocolVersion'] === 'string' ? p['protocolVersion'] : '';
      return ok(id, {
        protocolVersion: SUPPORTED_VERSIONS.includes(asked) ? asked : SUPPORTED_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions:
          'Read-only access to diagnostics the Libeks Car phone app synced (BMW E38 / E91). Nothing here can change a car. ' +
          'Start with list_cars. Fault texts are as stored by the app; label your own interpretation as such.',
      });
    }
    case 'ping':
      return ok(id, {});
    case 'tools/list':
      return ok(id, {
        tools: TOOLS.map((t) => ({
          name: t.name,
          title: t.title,
          description: t.description,
          inputSchema: t.inputSchema,
          annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        })),
      });
    case 'tools/call': {
      const tool = TOOLS.find((t) => t.name === p['name']);
      if (!tool) return fail(id, -32602, `Unknown tool: ${String(p['name'])}`);
      const args = p['arguments'] && typeof p['arguments'] === 'object' ? (p['arguments'] as Record<string, unknown>) : {};
      try {
        const result = tool.run(args, db);
        const isError = Boolean(result && typeof result === 'object' && 'error' in result);
        return ok(id, {
          content: [{ type: 'text', text: JSON.stringify(result, null, 1) }],
          structuredContent: Array.isArray(result) ? { items: result } : result,
          isError,
        });
      } catch (e) {
        return ok(id, { content: [{ type: 'text', text: `Tool failed: ${(e as Error).message}` }], isError: true });
      }
    }
    default:
      return fail(id, -32601, `Method not found: ${m.method}`);
  }
}

export function registerMcpRoute(app: FastifyInstance, deps: { db: DatabaseSync }): void {
  app.post(MCP_PATH, { bodyLimit: 256 * 1024 }, async (req, reply) => {
    const res = handleMcp(req.body, deps.db);
    if (res === null) return reply.code(202).send();
    return reply.header('content-type', 'application/json').send(res);
  });
  // No server-initiated stream (tools only); clients fall back to plain POST.
  app.get(MCP_PATH, async (_req, reply) => reply.code(405).header('allow', 'POST').send({ error: 'method_not_allowed' }));
  app.delete(MCP_PATH, async (_req, reply) => reply.code(405).header('allow', 'POST').send({ error: 'method_not_allowed' }));
}
