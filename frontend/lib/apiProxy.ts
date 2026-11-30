/**
 * Pure logic of the Cloudflare Worker proxy that forwards /api/* to the backend on the Pi.
 *
 * Browser ──► libeks.eu (Cloudflare Access: user login) ──► this proxy ──► api.libeks.eu (Access: service token)
 *
 * - The user's identity is the Access JWT Cloudflare puts in `cf-access-jwt-assertion` on the incoming request.
 *   It is forwarded as `X-Portal-User-Jwt` (the backend verifies its signature).
 * - The service token (`CF-Access-Client-Id/Secret`) lets the request through Access on api.libeks.eu.
 * - Only an allowlist of client headers is forwarded; anything the client sends that could spoof identity
 *   (x-portal-user-jwt, cf-access-*, cookies, authorization …) is dropped.
 */

export interface ProxyEnv {
  API_ORIGIN?: string;
  ACCESS_CLIENT_ID?: string;
  ACCESS_CLIENT_SECRET?: string;
}

export const ALLOWED_METHODS = new Set(['GET', 'POST']);

/** Client headers that are safe to pass through. Everything else is dropped. */
export const FORWARDED_HEADERS = ['accept', 'accept-language', 'content-type', 'user-agent', 'if-none-match'];

/** Upstream response headers passed back to the browser. */
export const RETURNED_HEADERS = ['content-type', 'etag', 'retry-after'];

export const UPSTREAM_TIMEOUT_MS = 10_000;

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

/**
 * The user's Cloudflare Access JWT. Access puts it in the `cf-access-jwt-assertion` header for
 * proxied origins, but for Workers on a custom domain only the `CF_Authorization` cookie carries it.
 * Either way the backend verifies signature, issuer and audience, so a forged value is rejected there.
 */
export function userAssertion(request: Request): string | null {
  const header = request.headers.get('cf-access-jwt-assertion');
  if (header) return header;
  const cookies = request.headers.get('cookie') ?? '';
  for (const part of cookies.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === 'CF_Authorization') {
      const value = part.slice(eq + 1).trim();
      return value || null;
    }
  }
  return null;
}

/**
 * Builds the request to send upstream, or a Response to return immediately (error).
 */
export async function buildUpstreamRequest(request: Request, env: ProxyEnv): Promise<Request | Response> {
  if (!env.API_ORIGIN || !env.ACCESS_CLIENT_ID || !env.ACCESS_CLIENT_SECRET) {
    return json(500, { error: 'proxy_not_configured' });
  }
  if (!ALLOWED_METHODS.has(request.method)) {
    return json(405, { error: 'method_not_allowed' });
  }

  const assertion = userAssertion(request);
  if (!assertion) return json(401, { error: 'unauthorized' });

  const incoming = new URL(request.url);

  // CSRF protection for state-changing requests: only the portal's own pages may POST,
  // and only JSON (a cross-site HTML form can't send application/json).
  if (request.method === 'POST') {
    if (request.headers.get('origin') !== incoming.origin) return json(403, { error: 'forbidden' });
    const contentType = request.headers.get('content-type') ?? '';
    if (!contentType.toLowerCase().startsWith('application/json')) {
      return json(415, { error: 'unsupported_media_type' });
    }
  }

  const origin = new URL(env.API_ORIGIN).origin;
  if (!incoming.pathname.startsWith('/api/')) return json(404, { error: 'not_found' });
  const target = new URL(origin + incoming.pathname + incoming.search);
  if (target.origin !== origin) return json(400, { error: 'bad_request' });

  const headers = new Headers();
  for (const name of FORWARDED_HEADERS) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  headers.set('CF-Access-Client-Id', env.ACCESS_CLIENT_ID);
  headers.set('CF-Access-Client-Secret', env.ACCESS_CLIENT_SECRET);
  headers.set('X-Portal-User-Jwt', assertion);
  const clientIp = request.headers.get('cf-connecting-ip');
  if (clientIp) headers.set('X-Portal-Client-Ip', clientIp);

  const body = request.method === 'GET' ? undefined : await request.arrayBuffer();

  return new Request(target.toString(), {
    method: request.method,
    headers,
    body,
    // Never follow redirects: an Access login redirect upstream means the service token was rejected.
    redirect: 'manual',
  });
}

/** Turns the upstream response into the response for the browser. */
export function toClientResponse(upstream: Response): Response {
  if (upstream.status >= 300 && upstream.status < 400) {
    return json(502, { error: 'upstream_auth_failed' });
  }
  const headers = new Headers({ 'cache-control': 'no-store' });
  for (const name of RETURNED_HEADERS) {
    const value = upstream.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  return new Response(upstream.body, { status: upstream.status, headers });
}

/** Long-lived Server-Sent Events endpoint: the timeout must only cover the wait for response headers. */
export const STREAM_PATH = '/api/apps/ha/stream';

export function isStreamRequest(request: Request): boolean {
  return request.method === 'GET' && new URL(request.url).pathname === STREAM_PATH;
}

export async function proxy(request: Request, env: ProxyEnv, fetchImpl: typeof fetch = fetch): Promise<Response> {
  const upstream = await buildUpstreamRequest(request, env);
  if (upstream instanceof Response) return upstream;

  if (isStreamRequest(request)) {
    // Abort only if the headers don't arrive in time; once streaming, the body may stay open for hours.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
    try {
      const res = await fetchImpl(upstream, { signal: controller.signal });
      return toClientResponse(res);
    } catch {
      return json(502, { error: 'ha_unavailable' });
    } finally {
      clearTimeout(timer);
    }
  }

  try {
    const res = await fetchImpl(upstream, { signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
    return toClientResponse(res);
  } catch {
    return json(502, { error: 'ha_unavailable' });
  }
}
