import { describe, expect, it, vi } from 'vitest';
import { handle, type Env } from '../worker/index';

function env(): Env & { assetCalls: string[] } {
  const assetCalls: string[] = [];
  return {
    API_ORIGIN: 'https://api.example.test',
    ACCESS_CLIENT_ID: 'id',
    ACCESS_CLIENT_SECRET: 'secret',
    assetCalls,
    ASSETS: {
      fetch: async (r: Request) => {
        assetCalls.push(new URL(r.url).pathname);
        return new Response('asset');
      },
    },
  };
}

describe('worker routing', () => {
  it('serves static assets for non-API paths', async () => {
    const e = env();
    const upstream = vi.fn();
    const res = await handle(new Request('https://libeks.eu/apps/ha'), e, upstream as unknown as typeof fetch);
    expect(await res.text()).toBe('asset');
    expect(e.assetCalls).toEqual(['/apps/ha']);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('does not treat /apiary as API', async () => {
    const e = env();
    await handle(new Request('https://libeks.eu/apiary'), e);
    expect(e.assetCalls).toEqual(['/apiary']);
  });

  it('proxies /api/* to the backend and never to assets', async () => {
    const e = env();
    const upstream = vi.fn(async (r: Request) => new Response(JSON.stringify({ url: r.url }), { status: 200 }));
    const res = await handle(
      new Request('https://libeks.eu/api/me?x=1', { headers: { 'cf-access-jwt-assertion': 'user-jwt' } }),
      e,
      upstream as unknown as typeof fetch,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: 'https://api.example.test/api/me?x=1' });
    expect(e.assetCalls).toEqual([]);
  });

  it('redirects www to the apex, keeping path and query', async () => {
    const e = env();
    const res = await handle(new Request('https://www.libeks.eu/apps/ha?x=1'), e);
    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toBe('https://libeks.eu/apps/ha?x=1');
    expect(e.assetCalls).toEqual([]);
  });

  it('rejects /api/* without an Access assertion', async () => {
    const e = env();
    const res = await handle(new Request('https://libeks.eu/api/me'), e);
    expect(res.status).toBe(401);
  });
});
