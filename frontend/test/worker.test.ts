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

describe('page manifests (Māja installs as its own app)', () => {
  const html = '<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials" />';
  const htmlEnv = (body: string, type: string) =>
    ({ ...env(), ASSETS: { fetch: async () => new Response(body, { headers: { 'content-type': type, etag: '"x"' } }) } }) as Env;

  it('links the Māja manifest on /apps/ha and below', async () => {
    for (const path of ['/apps/ha', '/apps/ha/x']) {
      const res = await handle(new Request(`https://libeks.eu${path}`), htmlEnv(html, 'text/html; charset=utf-8'));
      expect(await res.text()).toContain('href="/manifest-maja.webmanifest"');
      expect(res.headers.get('etag')).toBeNull();
    }
  });

  it('keeps the main manifest elsewhere and leaves non-HTML alone', async () => {
    let res = await handle(new Request('https://libeks.eu/'), htmlEnv(html, 'text/html'));
    expect(await res.text()).toContain('href="/manifest.webmanifest"');
    res = await handle(new Request('https://libeks.eu/apps/hall'), htmlEnv(html, 'text/html'));
    expect(await res.text()).toContain('href="/manifest.webmanifest"');
    res = await handle(new Request('https://libeks.eu/apps/ha/icon.png'), htmlEnv('png', 'image/png'));
    expect(await res.text()).toBe('png');
  });
});
