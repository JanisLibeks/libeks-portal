// Cloudflare Worker entry for libeks.eu.
// - /api/*  → proxy to the backend on the Pi (logic in lib/apiProxy.ts, unit-tested)
// - else    → static frontend from ./dist (SPA fallback configured in wrangler.jsonc)
import { proxy, type ProxyEnv } from '../lib/apiProxy';

export interface Env extends ProxyEnv {
  ASSETS: { fetch(request: Request): Promise<Response> };
}

export async function handle(request: Request, env: Env, fetchImpl: typeof fetch = fetch): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname === '/api' || pathname.startsWith('/api/')) return proxy(request, env, fetchImpl);
  return env.ASSETS.fetch(request);
}

export default {
  fetch: (request: Request, env: Env) => handle(request, env),
};
