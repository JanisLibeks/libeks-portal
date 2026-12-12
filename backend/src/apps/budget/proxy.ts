import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { getUserAppIds } from '../../db.js';

/**
 * Reverse proxy for the separate "Libeks Budget" HA app, shown at https://libeks.eu/budget/.
 *
 * Browser ─► Worker (/budget/*) ─► api.libeks.eu ─► this route ─► http://<hash>-libeks-budget:8787/budget/*
 *
 * Authentication is the global onRequest hook (both Access JWTs, as for /api). Authorization: admins or
 * users granted app 'budget'; guests and the wall display never. The HA kill switch does not apply.
 * Upstream gets an allowlist of client headers plus X-Budget-Key (shared secret) and X-Portal-* set
 * here; anything the client sent under those names is never forwarded.
 */

export const BUDGET_APP_ID = 'budget';
export const BUDGET_PREFIX = '/budget';
export const BUDGET_BODY_LIMIT = 1024 * 1024;
export const BUDGET_CONNECT_TIMEOUT_MS = 5_000;
export const BUDGET_RESPONSE_TIMEOUT_MS = 60_000;

/** Client request headers passed to the budget app. Everything else is dropped. */
export const BUDGET_FORWARDED_HEADERS = ['accept', 'accept-language', 'content-type', 'if-none-match', 'if-modified-since'];

/** Budget app response headers passed back (its own CSP included). */
export const BUDGET_RETURNED_HEADERS = [
  'content-type',
  'content-language',
  'content-disposition',
  'cache-control',
  'expires',
  'etag',
  'last-modified',
  'vary',
  'retry-after',
  'content-security-policy',
  'x-content-type-options',
  'referrer-policy',
  'permissions-policy',
];

export interface BudgetProxyDeps {
  db: DatabaseSync;
  /** e.g. http://<hash>-libeks-budget:8787 (only the origin is used) */
  url: string;
  sharedKey: string;
  connectTimeoutMs?: number;
  responseTimeoutMs?: number;
}

/**
 * Upstream URL for a raw request URL (path + query), or null when it's not a clean /budget path.
 * Rejects dot segments (also percent-encoded), encoded slashes/backslashes, control characters and
 * empty segments, so nothing can escape the /budget prefix on the budget app.
 */
export function budgetTarget(base: string, rawUrl: string): URL | null {
  let origin: string;
  try {
    origin = new URL(base).origin;
  } catch {
    return null;
  }
  const q = rawUrl.indexOf('?');
  const path = q === -1 ? rawUrl : rawUrl.slice(0, q);
  const search = q === -1 ? '' : rawUrl.slice(q);
  if (path !== BUDGET_PREFIX && !path.startsWith(`${BUDGET_PREFIX}/`)) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\\\u0000-\u001f\u007f#]/.test(path) || /%(2f|5c|00)/i.test(path) || path.includes('//')) return null;
  for (const segment of path.split('/')) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return null;
    }
    if (decoded === '.' || decoded === '..') return null;
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f#]/.test(search)) return null;
  let target: URL;
  try {
    target = new URL(origin + path + search);
  } catch {
    return null;
  }
  if (target.origin !== origin) return null;
  if (target.pathname !== BUDGET_PREFIX && !target.pathname.startsWith(`${BUDGET_PREFIX}/`)) return null;
  return target;
}

const header = (req: FastifyRequest, name: string): string | undefined => {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
};

/** Real client IP: as forwarded by the Worker (CF-Connecting-IP → X-Portal-Client-Ip), else X-Forwarded-For's first hop. */
export function clientIp(req: FastifyRequest): string | undefined {
  const fromWorker = header(req, 'x-portal-client-ip')?.trim();
  if (fromWorker) return fromWorker;
  const first = header(req, 'x-forwarded-for')?.split(',')[0]?.trim();
  return first || undefined;
}

const MESSAGES: Record<string, string> = {
  forbidden: 'Tev nav piekļuves budžetam.',
  bad_request: 'Nederīga adrese.',
  budget_unavailable: 'Budžeta lietotne pašlaik nav pieejama. Mēģini vēlreiz pēc brīža.',
  budget_misconfigured: 'Budžeta lietotne nav pareizi savienota ar portālu.',
};

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** JSON for API calls, a small HTML page for browser navigations. */
export function budgetError(req: FastifyRequest, reply: FastifyReply, status: number, code: string) {
  reply.code(status).header('cache-control', 'no-store');
  if ((header(req, 'accept') ?? '').includes('text/html')) {
    const msg = escapeHtml(MESSAGES[code] ?? 'Kļūda.');
    return reply
      .type('text/html; charset=utf-8')
      .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'")
      .send(
        `<!doctype html><html lang="lv"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
          `<title>Budžets</title><body style="font-family:system-ui,sans-serif;margin:0;padding:24px 16px;background:#0b0f14;color:#e6edf3">` +
          `<h1 style="font-size:20px">Budžets</h1><p>${msg}</p><p><a href="/" style="color:#7cc4ff">Atpakaļ uz portālu</a></p></body></html>`,
      );
  }
  return reply.send({ error: code });
}

/** Relative or same-upstream Location → portal path; anything else unchanged. */
function rewriteLocation(location: string, upstream: URL): string {
  try {
    const u = new URL(location, upstream);
    if (u.origin === upstream.origin) return u.pathname + u.search + u.hash;
  } catch {
    /* leave it */
  }
  return location;
}

interface Upstream {
  res: IncomingMessage;
  abort: () => void;
}

function send(target: URL, method: string, headers: Record<string, string>, body: Buffer | undefined, connectMs: number, responseMs: number) {
  return new Promise<Upstream>((resolve, reject) => {
    const mod = target.protocol === 'https:' ? https : http;
    const req = mod.request(target, { method, headers });
    let connectTimer: NodeJS.Timeout | undefined = setTimeout(() => req.destroy(new Error('connect timeout')), connectMs);
    const clearConnect = () => {
      if (connectTimer) clearTimeout(connectTimer);
      connectTimer = undefined;
    };
    req.on('socket', (socket) => {
      if (!socket.connecting) clearConnect();
      else socket.once('connect', clearConnect);
    });
    // Idle timeout: waiting for the response and gaps while streaming it.
    req.setTimeout(responseMs, () => req.destroy(new Error('response timeout')));
    req.on('error', (err) => {
      clearConnect();
      reject(err);
    });
    req.on('response', (res) => {
      clearConnect();
      resolve({ res, abort: () => req.destroy() });
    });
    req.end(body);
  });
}

/** Headers the portal sets towards the budget app (shared key + who is asking); never taken from the client. */
export function portalHeaders(sharedKey: string, who: { email: string; clientIp?: string | undefined; userAgent?: string | undefined }): Record<string, string> {
  const headers: Record<string, string> = { 'x-budget-key': sharedKey, 'x-portal-user': who.email };
  if (who.clientIp) headers['x-portal-client-ip'] = who.clientIp;
  if (who.userAgent) headers['x-portal-user-agent'] = who.userAgent;
  return headers;
}

/** Thrown by budgetApi when the budget app can't be reached or answers with something that isn't JSON. */
export class BudgetUnavailable extends Error {
  constructor(
    readonly code: 'budget_unavailable' | 'budget_misconfigured' | 'budget_bad_response',
    message: string,
  ) {
    super(message);
  }
}

export const BUDGET_API_TIMEOUT_MS = 15_000;
const BUDGET_API_MAX_BYTES = 4 * 1024 * 1024;

/**
 * One JSON call to the budget app's API (`/budget/api/…`), as the portal backend itself (the MCP tools).
 * Same target checks and headers as the proxy. Returns the status and the parsed JSON body; 401 (shared key
 * mismatch), network errors, timeouts and non-JSON answers throw BudgetUnavailable.
 */
export async function budgetApi(
  deps: Pick<BudgetProxyDeps, 'url' | 'sharedKey' | 'connectTimeoutMs' | 'responseTimeoutMs'>,
  who: { email: string; clientIp?: string | undefined; userAgent?: string | undefined },
  method: 'GET' | 'POST',
  apiPath: string,
  opts: { query?: Record<string, string | number | undefined>; body?: unknown } = {},
): Promise<{ status: number; body: unknown }> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined && v !== '') qs.set(k, String(v));
  const search = qs.size > 0 ? `?${qs.toString()}` : '';
  const target = budgetTarget(deps.url, `${BUDGET_PREFIX}/api/${apiPath.replace(/^\/+/, '')}${search}`);
  if (!target) throw new BudgetUnavailable('budget_misconfigured', 'invalid budget API path');
  const headers: Record<string, string> = { accept: 'application/json', ...portalHeaders(deps.sharedKey, who) };
  let body: Buffer | undefined;
  if (method === 'POST') {
    body = Buffer.from(JSON.stringify(opts.body ?? {}), 'utf8');
    headers['content-type'] = 'application/json';
    headers['content-length'] = String(body.length);
  }
  let up: Upstream;
  try {
    up = await send(target, method, headers, body, deps.connectTimeoutMs ?? BUDGET_CONNECT_TIMEOUT_MS, deps.responseTimeoutMs ?? BUDGET_API_TIMEOUT_MS);
  } catch (err) {
    throw new BudgetUnavailable('budget_unavailable', `budget app unavailable (${(err as Error).message})`);
  }
  const { res } = up;
  if (res.statusCode === 401) {
    res.resume();
    throw new BudgetUnavailable('budget_misconfigured', 'budget app rejected the portal key (check budget_shared_key)');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const c of res) {
      size += (c as Buffer).length;
      if (size > BUDGET_API_MAX_BYTES) {
        up.abort();
        throw new BudgetUnavailable('budget_bad_response', 'budget app response too large');
      }
      chunks.push(c as Buffer);
    }
  } catch (err) {
    if (err instanceof BudgetUnavailable) throw err;
    throw new BudgetUnavailable('budget_unavailable', `budget app unavailable (${(err as Error).message})`);
  }
  try {
    return { status: res.statusCode ?? 502, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  } catch {
    throw new BudgetUnavailable('budget_bad_response', `budget app answered ${res.statusCode} without JSON`);
  }
}

export function registerBudgetProxy(app: FastifyInstance, deps: BudgetProxyDeps): void {
  const connectMs = deps.connectTimeoutMs ?? BUDGET_CONNECT_TIMEOUT_MS;
  const responseMs = deps.responseTimeoutMs ?? BUDGET_RESPONSE_TIMEOUT_MS;

  app.register(async (scope) => {
    // The budget app gets the body as-is (JSON from its SPA); up to 1 MB.
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: BUDGET_BODY_LIMIT }, (_req, body, done) => done(null, body));

    // Authorization before the body is read. Authentication already happened in the global hook.
    scope.addHook('onRequest', async (req, reply) => {
      const user = req.user;
      if (!user || user.guest || user.kiosk) return budgetError(req, reply, 403, 'forbidden');
      if (!user.isAdmin && !getUserAppIds(deps.db, user.email).includes(BUDGET_APP_ID)) {
        return budgetError(req, reply, 403, 'forbidden');
      }
    });

    const handler = async (req: FastifyRequest, reply: FastifyReply) => {
      const target = budgetTarget(deps.url, req.url);
      if (!target) return budgetError(req, reply, 400, 'bad_request');

      const headers: Record<string, string> = {};
      for (const name of BUDGET_FORWARDED_HEADERS) {
        const v = header(req, name);
        if (v !== undefined) headers[name] = v;
      }
      Object.assign(headers, portalHeaders(deps.sharedKey, { email: req.user!.email, clientIp: clientIp(req), userAgent: header(req, 'user-agent') }));

      const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (body) headers['content-length'] = String(body.length);

      let up: Upstream;
      try {
        up = await send(target, req.method, headers, body, connectMs, responseMs);
      } catch (err) {
        req.log.warn({ reason: (err as Error).message }, 'budget app unavailable');
        return budgetError(req, reply, 502, 'budget_unavailable');
      }
      const { res } = up;
      // The client went away: stop the upstream request too.
      reply.raw.once('close', () => {
        if (!res.complete) up.abort();
      });

      // 401 from the budget app = shared key mismatch; not the user's login (the SPA would treat 401 as "log in again").
      if (res.statusCode === 401) {
        res.resume();
        req.log.error('budget app rejected X-Budget-Key - check budget_shared_key');
        return budgetError(req, reply, 502, 'budget_misconfigured');
      }

      reply.code(res.statusCode ?? 502);
      for (const name of BUDGET_RETURNED_HEADERS) {
        const v = res.headers[name];
        if (v !== undefined) reply.header(name, v);
      }
      if (!res.headers['cache-control']) reply.header('cache-control', 'no-store');
      const location = res.headers.location;
      if (location) reply.header('location', rewriteLocation(location, target));
      return reply.send(res);
    };

    scope.route({ method: ['GET', 'POST'], url: BUDGET_PREFIX, bodyLimit: BUDGET_BODY_LIMIT, handler });
    scope.route({ method: ['GET', 'POST'], url: `${BUDGET_PREFIX}/*`, bodyLimit: BUDGET_BODY_LIMIT, handler });
  });
}
