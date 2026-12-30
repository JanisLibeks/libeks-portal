export interface ProxyEnv {
  API_ORIGIN?: string;
  ACCESS_CLIENT_ID?: string;
  ACCESS_CLIENT_SECRET?: string;
}

export const ALLOWED_METHODS = new Set(['GET', 'POST']);

export const FORWARDED_HEADERS = ['accept', 'accept-language', 'content-type', 'user-agent', 'if-none-match', 'if-modified-since'];

export const RETURNED_HEADERS = ['content-type', 'etag', 'retry-after'];

export const UPSTREAM_TIMEOUT_MS = 10_000;

export const BUDGET_PREFIX = '/budget';
export const BUDGET_TIMEOUT_MS = 65_000;

export function isBudgetPath(pathname: string): boolean {
  return pathname === BUDGET_PREFIX || pathname.startsWith(`${BUDGET_PREFIX}/`);
}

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
];

export const BUDGET_SECURITY_HEADERS: Record<string, string> = {
  'strict-transport-security': 'max-age=31536000',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'same-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
};
export const BUDGET_FALLBACK_CSP = "frame-ancestors 'none'; object-src 'none'; base-uri 'self'";

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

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

  if (request.method === 'POST') {
    if (request.headers.get('origin') !== incoming.origin) return json(403, { error: 'forbidden' });
    const contentType = request.headers.get('content-type') ?? '';
    if (!contentType.toLowerCase().startsWith('application/json')) {
      return json(415, { error: 'unsupported_media_type' });
    }
  }

  const origin = new URL(env.API_ORIGIN).origin;
  if (!incoming.pathname.startsWith('/api/') && !isBudgetPath(incoming.pathname)) return json(404, { error: 'not_found' });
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
    redirect: 'manual',
  });
}

export const DOCS_VIEW_PREFIX = '/api/apps/docs/view/';
export const DOCS_VIEW_CSP =
  "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals; " +
  "frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

export const PLANS_DRAWING_PREFIX = '/api/plans/drawings/';

const PLANS_PANO = /^\/api\/plans\/(pano\/[0-9a-f]{40}\.(webp|png|jpe?g)|renders\/r-[0-9a-f]{12}\/[a-z]+\.(webp|png))$/;

export function isPlansDrawingImage(pathname: string): boolean {
  return (pathname.startsWith(PLANS_DRAWING_PREFIX) && pathname.length > PLANS_DRAWING_PREFIX.length) || PLANS_PANO.test(pathname);
}

export function toClientResponse(upstream: Response, pathname = ''): Response {
  const drawing = isPlansDrawingImage(pathname);
  const notModified = upstream.status === 304 && drawing;
  if (upstream.status >= 300 && upstream.status < 400 && !notModified) {
    return json(502, { error: 'upstream_auth_failed' });
  }
  const headers = new Headers({ 'cache-control': 'no-store' });
  for (const name of RETURNED_HEADERS) {
    const value = upstream.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  if (pathname.startsWith(DOCS_VIEW_PREFIX)) {
    headers.set('content-security-policy', DOCS_VIEW_CSP);
    headers.set('x-content-type-options', 'nosniff');
    headers.set('referrer-policy', 'no-referrer');
  }
  if (drawing) {
    const cache = upstream.headers.get('cache-control');
    if (cache && !/\b(public|s-maxage)\b/i.test(cache)) headers.set('cache-control', cache);
    headers.set('x-content-type-options', 'nosniff');
  }
  return new Response(notModified ? null : upstream.body, { status: upstream.status, headers });
}

export const STREAM_PATH = '/api/apps/ha/stream';

export function isStreamRequest(request: Request): boolean {
  return request.method === 'GET' && new URL(request.url).pathname === STREAM_PATH;
}

const wantsHtml = (request: Request) => (request.headers.get('accept') ?? '').includes('text/html');

function withSecurityHeaders(res: Response): Response {
  for (const [k, v] of Object.entries(BUDGET_SECURITY_HEADERS)) res.headers.set(k, v);
  if (!res.headers.has('content-security-policy')) res.headers.set('content-security-policy', BUDGET_FALLBACK_CSP);
  return res;
}

export function budgetUnavailable(request: Request): Response {
  if (!wantsHtml(request)) return withSecurityHeaders(json(502, { error: 'budget_unavailable' }));
  const html =
    '<!doctype html><html lang="lv"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Budžets</title><body style="font-family:system-ui,sans-serif;margin:0;padding:24px 16px;background:#0b0f14;color:#e6edf3">' +
    '<h1 style="font-size:20px">Budžets</h1><p>Budžeta lietotne pašlaik nav pieejama. Mēģini vēlreiz pēc brīža.</p>' +
    '<p><a href="/" style="color:#7cc4ff">Atpakaļ uz portālu</a></p></body></html>';
  const res = new Response(html, { status: 502, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
  res.headers.set('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
  return withSecurityHeaders(res);
}

export function toBudgetResponse(upstream: Response, request: Request): Response {
  const headers = new Headers();
  if (upstream.status >= 300 && upstream.status < 400) {
    const here = new URL(request.url);
    let target: URL | null = null;
    try {
      target = new URL(upstream.headers.get('location') ?? '', here);
    } catch {
      target = null;
    }
    if (!target || target.origin !== here.origin || !isBudgetPath(target.pathname) || !upstream.headers.get('location')) {
      return withSecurityHeaders(json(502, { error: 'upstream_auth_failed' }));
    }
    headers.set('location', target.pathname + target.search + target.hash);
  }
  for (const name of BUDGET_RETURNED_HEADERS) {
    const value = upstream.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  if (!headers.has('cache-control')) headers.set('cache-control', 'no-store');
  return withSecurityHeaders(new Response(upstream.body, { status: upstream.status, headers }));
}

export async function proxy(request: Request, env: ProxyEnv, fetchImpl: typeof fetch = fetch): Promise<Response> {
  const upstream = await buildUpstreamRequest(request, env);
  if (upstream instanceof Response) return isBudgetPath(new URL(request.url).pathname) ? withSecurityHeaders(upstream) : upstream;

  if (isBudgetPath(new URL(upstream.url).pathname)) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), BUDGET_TIMEOUT_MS);
    try {
      const res = await fetchImpl(upstream, { signal: controller.signal });
      return toBudgetResponse(res, request);
    } catch {
      return budgetUnavailable(request);
    } finally {
      clearTimeout(timer);
    }
  }

  if (isStreamRequest(request)) {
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
    return toClientResponse(res, new URL(request.url).pathname);
  } catch {
    return json(502, { error: 'ha_unavailable' });
  }
}
