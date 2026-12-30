import { isBudgetPath, proxy, type ProxyEnv } from '../lib/apiProxy';

export interface Env extends ProxyEnv {
  ASSETS: { fetch(request: Request): Promise<Response> };
}

const CANONICAL_HOST = 'libeks.eu';

const PAGE_MANIFESTS: [prefix: string, manifest: string][] = [['/apps/ha', '/manifest-maja.webmanifest']];
const MAIN_MANIFEST = 'href="/manifest.webmanifest"';

function pageManifest(pathname: string): string | null {
  for (const [prefix, manifest] of PAGE_MANIFESTS) if (pathname === prefix || pathname.startsWith(`${prefix}/`)) return manifest;
  return null;
}

async function withManifest(res: Response, manifest: string): Promise<Response> {
  if (!(res.headers.get('content-type') ?? '').includes('text/html')) return res;
  const html = (await res.text()).replace(MAIN_MANIFEST, `href="${manifest}"`);
  const headers = new Headers(res.headers);
  headers.delete('content-length');
  headers.delete('etag');
  return new Response(html, { status: res.status, statusText: res.statusText, headers });
}

export async function handle(request: Request, env: Env, fetchImpl: typeof fetch = fetch): Promise<Response> {
  const url = new URL(request.url);
  if (url.hostname === `www.${CANONICAL_HOST}`) {
    url.hostname = CANONICAL_HOST;
    return Response.redirect(url.toString(), 301);
  }
  const { pathname } = url;
  if (pathname === '/api' || pathname.startsWith('/api/') || isBudgetPath(pathname)) return proxy(request, env, fetchImpl);
  const manifest = pageManifest(pathname);
  if (manifest && (request.method === 'GET' || request.method === 'HEAD')) return withManifest(await env.ASSETS.fetch(request), manifest);
  return env.ASSETS.fetch(request);
}

export default {
  fetch: (request: Request, env: Env) => handle(request, env),
};
