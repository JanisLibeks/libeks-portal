// Cloudflare Worker entry for libeks.eu.
// - /api/*  → proxy to the backend on the Pi (logic in lib/apiProxy.ts, unit-tested)
// - /budget, /budget/* → same proxy; the backend forwards it to the separate budget app (full page, not the SPA)
// - else    → static frontend from ./dist (SPA fallback configured in wrangler.jsonc)
import { isBudgetPath, proxy, type ProxyEnv } from '../lib/apiProxy';

export interface Env extends ProxyEnv {
  ASSETS: { fetch(request: Request): Promise<Response> };
}

/** Canonical host: passkeys (WebAuthn) are bound to one origin, so www redirects to the apex. */
export const CANONICAL_HOST = 'libeks.eu';

export async function handle(request: Request, env: Env, fetchImpl: typeof fetch = fetch): Promise<Response> {
  const url = new URL(request.url);
  if (url.hostname === `www.${CANONICAL_HOST}`) {
    url.hostname = CANONICAL_HOST;
    return Response.redirect(url.toString(), 301);
  }
  const { pathname } = url;
  if (pathname === '/api' || pathname.startsWith('/api/') || isBudgetPath(pathname)) return proxy(request, env, fetchImpl);
  return env.ASSETS.fetch(request);
}

export default {
  fetch: (request: Request, env: Env) => handle(request, env),
};
