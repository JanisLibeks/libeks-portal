import { describe, expect, it, vi } from 'vitest';
import { buildUpstreamRequest, isBudgetPath, proxy, type ProxyEnv } from '../lib/apiProxy';
import { handle, type Env } from '../worker/index';

const env: ProxyEnv = {
  API_ORIGIN: 'https://api.libeks.eu',
  ACCESS_CLIENT_ID: 'client-id.access',
  ACCESS_CLIENT_SECRET: 'client-secret',
};

function req(path: string, init: RequestInit & { headers?: Record<string, string> } = {}) {
  return new Request(`https://libeks.eu${path}`, {
    ...init,
    headers: { 'cf-access-jwt-assertion': 'user-jwt', ...init.headers },
  });
}

function workerEnv(): Env & { assetCalls: string[] } {
  const assetCalls: string[] = [];
  return {
    ...env,
    assetCalls,
    ASSETS: {
      fetch: async (r: Request) => {
        assetCalls.push(new URL(r.url).pathname);
        return new Response('spa index.html');
      },
    },
  };
}

describe('isBudgetPath', () => {
  it('matches /budget and /budget/* only', () => {
    expect(isBudgetPath('/budget')).toBe(true);
    expect(isBudgetPath('/budget/')).toBe(true);
    expect(isBudgetPath('/budget/callback')).toBe(true);
    expect(isBudgetPath('/budgets')).toBe(false);
    expect(isBudgetPath('/apps/budget')).toBe(false);
  });
});

describe('budget proxy request', () => {
  it('targets API_ORIGIN with path + query, service token, user JWT, client IP and UA', async () => {
    const up = (await buildUpstreamRequest(
      req('/budget/callback?code=a&state=b', { headers: { 'cf-connecting-ip': '203.0.113.9', 'user-agent': 'UA/1', accept: 'text/html' } }),
      env,
    )) as Request;
    expect(up.url).toBe('https://api.libeks.eu/budget/callback?code=a&state=b');
    expect(up.headers.get('cf-access-client-id')).toBe('client-id.access');
    expect(up.headers.get('cf-access-client-secret')).toBe('client-secret');
    expect(up.headers.get('x-portal-user-jwt')).toBe('user-jwt');
    expect(up.headers.get('x-portal-client-ip')).toBe('203.0.113.9');
    expect(up.headers.get('user-agent')).toBe('UA/1');
  });

  it('never forwards client-supplied budget/portal headers or cookies', async () => {
    const up = (await buildUpstreamRequest(
      req('/budget/api/x', {
        headers: { 'x-budget-key': 'forged', 'x-portal-user': 'forged', 'x-portal-client-ip': '1.1.1.1', cookie: 'a=b', 'x-portal-user-agent': 'x' },
      }),
      env,
    )) as Request;
    expect(up.headers.get('x-budget-key')).toBeNull();
    expect(up.headers.get('x-portal-user')).toBeNull();
    expect(up.headers.get('x-portal-user-agent')).toBeNull();
    expect(up.headers.get('x-portal-client-ip')).toBeNull();
    expect(up.headers.get('cookie')).toBeNull();
  });

  it('keeps the same-origin + JSON checks for POST', async () => {
    const post = (headers: Record<string, string>) => req('/budget/api/items', { method: 'POST', body: '{}', headers });
    expect(((await buildUpstreamRequest(post({ 'content-type': 'application/json' }), env)) as Response).status).toBe(403);
    expect(((await buildUpstreamRequest(post({ 'content-type': 'application/json', origin: 'https://evil.example' }), env)) as Response).status).toBe(403);
    expect(((await buildUpstreamRequest(post({ 'content-type': 'text/plain', origin: 'https://libeks.eu' }), env)) as Response).status).toBe(415);
    const ok = (await buildUpstreamRequest(post({ 'content-type': 'application/json', origin: 'https://libeks.eu' }), env)) as Request;
    expect(ok.method).toBe('POST');
    expect(await ok.text()).toBe('{}');
  });

  it('rejects other methods', async () => {
    expect(((await buildUpstreamRequest(req('/budget/api/x', { method: 'DELETE' }), env)) as Response).status).toBe(405);
  });

  it('dot segments are resolved by URL parsing before routing: /budget/../api goes to /api, never outside', async () => {
    const up = (await buildUpstreamRequest(req('/budget/%2e%2e/api/me'), env)) as Request;
    expect(up.url).toBe('https://api.libeks.eu/api/me');
  });
});

describe('budget proxy response', () => {
  const upstreamHtml = () =>
    new Response('<!doctype html>budget', {
      status: 200,
      headers: {
        'content-type': 'text/html',
        'content-security-policy': "default-src 'self'; script-src 'self'",
        'cache-control': 'public, max-age=60',
        'set-cookie': 'x=1',
        'x-powered-by': 'secret',
      },
    });

  it("passes the budget app's CSP and cache headers; adds the portal security headers", async () => {
    const fetchImpl = vi.fn(async () => upstreamHtml());
    const res = await proxy(req('/budget/'), env, fetchImpl as unknown as typeof fetch);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('<!doctype html>budget');
    expect(res.headers.get('content-security-policy')).toBe("default-src 'self'; script-src 'self'");
    expect(res.headers.get('cache-control')).toBe('public, max-age=60');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('strict-transport-security')).toBe('max-age=31536000');
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(res.headers.get('x-powered-by')).toBeNull();
  });

  it('sets a framing-only CSP and no-store when the budget app sent none', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { headers: { 'content-type': 'application/json' } }));
    const res = await proxy(req('/budget/api/x'), env, fetchImpl as unknown as typeof fetch);
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('passes redirects within /budget, blocks others (Access login = service token rejected)', async () => {
    const inside = vi.fn(async () => new Response(null, { status: 301, headers: { location: '/budget/' } }));
    const r1 = await proxy(req('/budget'), env, inside as unknown as typeof fetch);
    expect(r1.status).toBe(301);
    expect(r1.headers.get('location')).toBe('/budget/');

    const access = vi.fn(async () => new Response(null, { status: 302, headers: { location: 'https://team.cloudflareaccess.com/cdn-cgi/access/login' } }));
    const r2 = await proxy(req('/budget/'), env, access as unknown as typeof fetch);
    expect(r2.status).toBe(502);
    expect(await r2.json()).toEqual({ error: 'upstream_auth_failed' });
  });

  it('502 when the backend is unreachable: HTML for navigations, JSON for API calls', async () => {
    const down = vi.fn(async () => {
      throw new Error('down');
    });
    const nav = await proxy(req('/budget/', { headers: { accept: 'text/html' } }), env, down as unknown as typeof fetch);
    expect(nav.status).toBe(502);
    expect(nav.headers.get('content-type')).toContain('text/html');
    expect(await nav.text()).toContain('nav pieejama');
    const api = await proxy(req('/budget/api/x'), env, down as unknown as typeof fetch);
    expect(api.status).toBe(502);
    expect(await api.json()).toEqual({ error: 'budget_unavailable' });
  });

  it('passes backend status codes through (e.g. 403 for users without the budget app)', async () => {
    const fetchImpl = vi.fn(async () => new Response('{"error":"forbidden"}', { status: 403, headers: { 'content-type': 'application/json' } }));
    const res = await proxy(req('/budget/api/x'), env, fetchImpl as unknown as typeof fetch);
    expect(res.status).toBe(403);
  });
});

describe('worker routing for /budget', () => {
  it('proxies /budget, /budget/ and deep links to the backend, never the SPA fallback', async () => {
    for (const path of ['/budget', '/budget/', '/budget/callback?code=1', '/budget/assets/app.js']) {
      const e = workerEnv();
      const upstream = vi.fn(async (r: Request) => new Response(JSON.stringify({ url: r.url })));
      const res = await handle(req(path), e, upstream as unknown as typeof fetch);
      expect(await res.json()).toEqual({ url: `https://api.libeks.eu${path}` });
      expect(e.assetCalls).toEqual([]);
    }
  });

  it('/budgets and /apps/budget stay with the SPA', async () => {
    for (const path of ['/budgets', '/apps/budget']) {
      const e = workerEnv();
      const upstream = vi.fn();
      await handle(req(path), e, upstream as unknown as typeof fetch);
      expect(e.assetCalls).toEqual([path]);
      expect(upstream).not.toHaveBeenCalled();
    }
  });

  it('401 without an Access assertion', async () => {
    const e = workerEnv();
    const res = await handle(new Request('https://libeks.eu/budget/'), e);
    expect(res.status).toBe(401);
    expect(res.headers.get('x-frame-options')).toBe('DENY');
  });
});
