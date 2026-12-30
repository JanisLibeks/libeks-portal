import type { DatabaseSync } from 'node:sqlite';
import { getRecord, listRecords, RECORD_KINDS, recordsOf, type RecordKind } from './store.js';
import { handleMcpMessage, type McpTool, type ToolAnnotations } from '../../mcp/server.js';
import { explainFault, faultHistory, listCars, liveRecordings, scanView } from './summary.js';
import { appLog, appSessions } from './appLogs.js';
import { costsSummary, serviceEntry, serviceHistory } from './book.js';
import { BOOK_CATEGORIES, getProposal, LIMITS, MAX_KM, pendingRows, proposeEntry } from './proposals.js';

export { MCP_PATH } from '../../mcp/server.js';

export const CAR_INSTRUCTIONS =
  'Libeks Car: diagnostics the phone app synced (BMW E38 / E91), read-only, and the service book. Nothing here can change a car. ' +
  'Start with list_cars. Fault texts are as stored by the app; label your own interpretation as such. ' +
  'For problems with the app itself (failed jobs, connection, cable): list_app_sessions, then get_app_log. ' +
  'Service book (work done, parts, km, costs, as entered by the owner plus automatic diagnostic entries): list_service_history, get_service_entry, costs_summary. ' +
  'New work goes through propose_service_entry: it creates a PENDING entry the owner accepts, edits or rejects in the Libeks Car app. ' +
  'Always say the entry is pending until they accept it, pass on its warnings, and never claim it is already in the book. ' +
  'If the mileage is unknown, leave km out: the app asks for it. You cannot change or delete entries.';

const PROPOSE: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };

const carArg = { car_id: { type: 'string', description: 'Car id from list_cars, e.g. "e38" or "e91".' } };
const s = (v: unknown) => (typeof v === 'string' ? v : '');
const n = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

export const TOOLS: McpTool[] = [
  {
    name: 'list_cars',
    title: 'List cars',
    description: 'Cars with synced diagnostics: model, number of records, last scan summary and last mileage check.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: (_a, { db }) => ({ cars: listCars(db).map((c) => ({ ...c, lastScan: c.lastScan && { ...c.lastScan, modules: undefined, faults: undefined } })) }),
  },
  {
    name: 'get_last_scan',
    title: 'Last full scan',
    description: 'The newest full scan of a car: every module (answered / faults / no response, ECU variant) and every fault with its English text, status, count and freeze-frame values.',
    inputSchema: { type: 'object', properties: carArg, required: ['car_id'], additionalProperties: false },
    run: (a, { db }) => {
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
    run: (a, { db }) => {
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
    run: (a, { db }) => {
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
    run: (a, { db }) => {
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
    run: (a, { db }) => explainFault(db, s(a['car_id']), s(a['module_id']), s(a['code'])) ?? { error: 'not_found', message: 'This fault is not in the synced scans.' },
  },
];

TOOLS.push(
  {
    name: 'list_service_history',
    title: 'Service book',
    description:
      'Service book entries of a car, newest first: date, km, category (repair, maintenance, part, inspection, tyres, coding, diagnostics, other), title, who did it, total cost (EUR), whether the app made it automatically (scan, faults-cleared, service, coding, fa, mileage), status ("pending" = proposed by Claude and not accepted yet, so not part of the book or its costs; otherwise "saved") and addedBy "claude". Use query for words in titles, notes, part numbers or shops, e.g. "coolant".',
    inputSchema: {
      type: 'object',
      properties: {
        ...carArg,
        category: { type: 'string', enum: ['repair', 'maintenance', 'part', 'inspection', 'tyres', 'coding', 'diagnostics', 'other'] },
        query: { type: 'string', description: 'Words that must all appear (title, notes, parts, part numbers, shop).' },
        automatic: { type: 'boolean', description: 'Include automatic entries (default true).' },
        include_hidden: { type: 'boolean', description: 'Include entries the owner hid (default false).' },
        limit: { type: 'number', minimum: 1, maximum: 500 },
      },
      required: ['car_id'],
      additionalProperties: false,
    },
    run: (a, { db }) => ({
      entries: serviceHistory(db, s(a['car_id']), {
        category: s(a['category']) || undefined,
        query: s(a['query']) || undefined,
        automatic: a['automatic'] !== false,
        includeHidden: a['include_hidden'] === true,
        limit: n(a['limit'], 50),
        pending: pendingRows(db, s(a['car_id'])),
      }),
    }),
  },
  {
    name: 'get_service_entry',
    title: 'Service book entry',
    description: 'One service book entry in full: parts with part numbers, brands and prices, labour, notes, faults it fixed, coding changes (before → after), attachment captions. Also shows a proposed entry (id "prop-…") with its status: pending, accepted or rejected.',
    inputSchema: { type: 'object', properties: { ...carArg, entry_id: { type: 'string', description: 'id from list_service_history.' } }, required: ['car_id', 'entry_id'], additionalProperties: false },
    run: (a, { db }) => serviceEntry(db, s(a['car_id']), s(a['entry_id'])) ?? getProposal(db, s(a['car_id']), s(a['entry_id'])) ?? { error: 'not_found' },
  },
  {
    name: 'propose_service_entry',
    title: 'Propose a service book entry',
    description:
      'Creates a PENDING service book entry. It is NOT in the book until the owner accepts it (or edits it first) in the Libeks Car app; they can also reject it. ' +
      'Say that it is pending and repeat any warnings. Costs are euros. Leave out what the owner did not tell you instead of guessing.',
    annotations: PROPOSE,
    inputSchema: {
      type: 'object',
      properties: {
        ...carArg,
        request_id: { type: 'string', pattern: '^[A-Za-z0-9_-]{8,64}$', description: 'Your own id for this entry, new for every entry. Send the same id again when retrying: no duplicate is made.' },
        date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Day the work was done, YYYY-MM-DD. Default: today in Riga. Not in the future.' },
        title: { type: 'string', minLength: 1, maxLength: LIMITS.title, description: 'Short title of the work, in the language of the other entries.' },
        category: { type: 'string', enum: [...BOOK_CATEGORIES] },
        km: { type: 'number', minimum: 0, maximum: MAX_KM, description: 'Mileage when the work was done. Leave out if unknown: the app asks the owner.' },
        notes: { type: 'string', maxLength: LIMITS.notes },
        done_by: { type: 'string', enum: ['self', 'shop'] },
        shop: { type: 'string', maxLength: LIMITS.short, description: 'Name of the shop, only when a shop did it.' },
        labour_cost: { type: 'number', minimum: 0, maximum: LIMITS.money, description: 'Euros, without parts.' },
        parts: {
          type: 'array',
          maxItems: LIMITS.parts,
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', minLength: 1, maxLength: LIMITS.short },
              part_number: { type: 'string', maxLength: LIMITS.short },
              brand: { type: 'string', maxLength: LIMITS.short },
              quantity: { type: 'number', minimum: 0.01, maximum: LIMITS.quantity, description: 'Default 1.' },
              price: { type: 'number', minimum: 0, maximum: LIMITS.money, description: 'Price per piece, euros.' },
            },
            required: ['name'],
            additionalProperties: false,
          },
        },
        fixed_faults: {
          type: 'array',
          maxItems: LIMITS.faults,
          description: 'Faults this work fixed, as listed by list_faults.',
          items: {
            type: 'object',
            properties: { module: { type: 'string', maxLength: LIMITS.short, description: 'Module id, e.g. DME.' }, code: { type: 'string', maxLength: LIMITS.short } },
            required: ['module', 'code'],
            additionalProperties: false,
          },
        },
        linked_records: { type: 'array', maxItems: LIMITS.records, items: { type: 'string' }, description: 'Ids of scans or live recordings of this car (get_history).' },
      },
      required: ['request_id', 'car_id', 'title', 'category'],
      additionalProperties: false,
    },
    run: (a, { db, user, now }) => proposeEntry(db, a, user?.email ?? 'mcp', now?.() ?? new Date()),
  },
  {
    name: 'costs_summary',
    title: 'Service costs',
    description: 'Money spent on a car from its service book (EUR): all time, this year, per year, per category, plus the highest km recorded. Hidden entries are left out.',
    inputSchema: { type: 'object', properties: carArg, required: ['car_id'], additionalProperties: false },
    run: (a, { db }) => costsSummary(db, s(a['car_id'])),
  },
  {
    name: 'list_app_sessions',
    title: 'App sessions (diagnostic logs)',
    description:
      'Recent sessions of the Libeks Car phone app, newest first: app version, car, protocol, cable, how many jobs ran / failed, and the distinct error messages. Use it to see how the app itself behaved on a test (connection, cable, failing jobs); then get_app_log for details.',
    inputSchema: {
      type: 'object',
      properties: {
        car_id: { type: 'string', description: 'Only sessions that used this car (e.g. "e38").' },
        with_errors: { type: 'boolean', description: 'Only sessions with failed jobs or errors (default false).' },
        limit: { type: 'number', minimum: 1, maximum: 50 },
      },
      additionalProperties: false,
    },
    run: (a, { db }) => ({ sessions: appSessions(db, { carId: s(a['car_id']) || undefined, withErrors: a['with_errors'] === true, limit: n(a['limit'], 10) }) }),
  },
  {
    name: 'get_app_log',
    title: 'App session log',
    description:
      'Lines of one app session (id from list_app_sessions). part "engine" (default) = engine.log: every job with its module, duration and result or error, USB / cable / interface events. part "trace" = the EdiabasLib trace (ifh.trc) blocks of the jobs that failed: telegrams and every ECU-file instruction before the error. grep (text or /regex/) with context lines; page with offset/limit.',
    inputSchema: {
      type: 'object',
      properties: {
        session_id: { type: 'string' },
        part: { type: 'string', enum: ['engine', 'trace'] },
        grep: { type: 'string' },
        context: { type: 'number', minimum: 0, maximum: 50 },
        offset: { type: 'number', minimum: 0 },
        limit: { type: 'number', minimum: 1, maximum: 2000 },
      },
      required: ['session_id'],
      additionalProperties: false,
    },
    run: (a, { db }) =>
      appLog(db, s(a['session_id']), {
        part: a['part'] === 'trace' ? 'trace' : 'engine',
        grep: s(a['grep']) || undefined,
        context: n(a['context'], 0),
        offset: n(a['offset'], 0),
        limit: n(a['limit'], 300),
      }) ?? { error: 'not_found', message: 'No such app session synced.' },
  },
);

/** Car tools only (tests); the portal serves the whole registry, see mcp/server.ts. */
export function handleMcp(msg: unknown, db: DatabaseSync): Promise<object | null> {
  return handleMcpMessage(msg, { tools: TOOLS, instructions: CAR_INSTRUCTIONS }, { db, user: null });
}
