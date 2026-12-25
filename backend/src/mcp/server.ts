import type { FastifyInstance } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import type { User } from '../db.js';

/**
 * The portal's MCP server (Streamable HTTP, JSON responses) with a small tool registry: each app contributes
 * tools (Libeks Car history, Libeks Budget, Plāns). Authentication happens in the app's onRequest hook (Cloudflare
 * Access JWT for the MCP hostname; admins only) — this module never sees a non-admin.
 *
 * Every tool is read-only, except budget's `propose_plan_change`, which only creates a PENDING proposal that
 * the user accepts or rejects in the budget app.
 */

export const MCP_PATH = '/mcp';
export const SUPPORTED_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
export const SERVER_INFO = { name: 'libeks', title: 'Libeks (read-only + proposals)', version: '1.1.0' };

export interface McpContext {
  db: DatabaseSync;
  /** the admin calling (set by the auth hook); null only in unit tests */
  user: User | null;
  clientIp?: string | undefined;
  userAgent?: string | undefined;
  /** clock (tests); default the real time */
  now?: () => Date;
}

export interface ToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export const READ_ONLY: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

export interface McpTool {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** default READ_ONLY */
  annotations?: ToolAnnotations;
  /** a result with an `error` key is reported as a tool error (isError: true) */
  run: (args: Record<string, unknown>, ctx: McpContext) => unknown;
}

export interface McpServer {
  tools: readonly McpTool[];
  /** shown to the client on initialize */
  instructions: string;
}

type Id = string | number | null;
const ok = (id: Id, result: unknown) => ({ jsonrpc: '2.0', id, result });
const fail = (id: Id, code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } });

/** Handles one JSON-RPC message; null = notification (no response body). */
export async function handleMcpMessage(msg: unknown, server: McpServer, ctx: McpContext): Promise<object | null> {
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
        instructions: server.instructions,
      });
    }
    case 'ping':
      return ok(id, {});
    case 'tools/list':
      return ok(id, {
        tools: server.tools.map((t) => ({
          name: t.name,
          title: t.title,
          description: t.description,
          inputSchema: t.inputSchema,
          annotations: t.annotations ?? READ_ONLY,
        })),
      });
    case 'tools/call': {
      const tool = server.tools.find((t) => t.name === p['name']);
      if (!tool) return fail(id, -32602, `Unknown tool: ${String(p['name'])}`);
      const args = p['arguments'] && typeof p['arguments'] === 'object' ? (p['arguments'] as Record<string, unknown>) : {};
      try {
        const result = await tool.run(args, ctx);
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

const header = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export function registerMcpRoute(app: FastifyInstance, deps: { db: DatabaseSync; server: McpServer; now?: () => Date }): void {
  app.post(MCP_PATH, { bodyLimit: 256 * 1024 }, async (req, reply) => {
    const ctx: McpContext = {
      db: deps.db,
      user: req.user,
      // set by the auth hook from cf-connecting-ip (Cloudflare); client-sent IP headers are not trusted
      clientIp: req.clientIp,
      userAgent: header(req.headers['user-agent']),
      ...(deps.now ? { now: deps.now } : {}),
    };
    const res = await handleMcpMessage(req.body, deps.server, ctx);
    if (res === null) return reply.code(202).send();
    return reply.header('content-type', 'application/json').send(res);
  });
  // No server-initiated stream (tools only); clients fall back to plain POST.
  app.get(MCP_PATH, async (_req, reply) => reply.code(405).header('allow', 'POST').send({ error: 'method_not_allowed' }));
  app.delete(MCP_PATH, async (_req, reply) => reply.code(405).header('allow', 'POST').send({ error: 'method_not_allowed' }));
}
