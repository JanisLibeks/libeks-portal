import { describe, expect, it, vi } from 'vitest';
import { buildUpstreamRequest, proxy, toClientResponse, type ProxyEnv } from '../lib/apiProxy';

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

describe('buildUpstreamRequest', () => {
  it('returns 401 when the Access assertion is missing', async () => {
    const res = await buildUpstreamRequest(new Request('https://libeks.eu/api/me'), env);
    expect(res).toBeInstanceOf(Response);
    expect((res as Response).status).toBe(401);
    expect(await (res as Response).json()).toEqual({ error: 'unauthorized' });
  });

  it('falls back to the CF_Authorization cookie when the header is absent (Workers custom domain)', async () => {
    const r = new Request('https://libeks.eu/api/me', { headers: { cookie: 'foo=1; CF_Authorization=cookie-jwt; bar=2' } });
    const up = (await buildUpstreamRequest(r, env)) as Request;
    expect(up.headers.get('x-portal-user-jwt')).toBe('cookie-jwt');
    // the cookie itself is still never forwarded upstream
    expect(up.headers.get('cookie')).toBeNull();
  });

  it('prefers the header over the cookie', async () => {
    const r = new Request('https://libeks.eu/api/me', {
      headers: { 'cf-access-jwt-assertion': 'header-jwt', cookie: 'CF_Authorization=cookie-jwt' },
    });
    const up = (await buildUpstreamRequest(r, env)) as Request;
    expect(up.headers.get('x-portal-user-jwt')).toBe('header-jwt');
  });

  it('returns 401 for an empty CF_Authorization cookie', async () => {
    const r = new Request('https://libeks.eu/api/me', { headers: { cookie: 'CF_Authorization=' } });
    expect(((await buildUpstreamRequest(r, env)) as Response).status).toBe(401);
  });

  it('returns 500 when the proxy is not configured', async () => {
    const res = (await buildUpstreamRequest(req('/api/me'), { API_ORIGIN: 'https://api.libeks.eu' })) as Response;
    expect(res.status).toBe(500);
  });

  it('rejects methods other than GET/POST', async () => {
    const res = (await buildUpstreamRequest(req('/api/me', { method: 'DELETE' }), env)) as Response;
    expect(res.status).toBe(405);
  });

  it('preserves path and query and targets API_ORIGIN', async () => {
    const up = (await buildUpstreamRequest(req('/api/apps/ha/entities?x=1&y=%C4%81'), env)) as Request;
    expect(up).toBeInstanceOf(Request);
    expect(up.url).toBe('https://api.libeks.eu/api/apps/ha/entities?x=1&y=%C4%81');
    expect(up.method).toBe('GET');
  });

  it('ignores a path on API_ORIGIN and cannot be redirected to another host', async () => {
    const up = (await buildUpstreamRequest(req('/api//evil.com/x'), { ...env, API_ORIGIN: 'https://api.libeks.eu/base/' })) as Request;
    expect(new URL(up.url).origin).toBe('https://api.libeks.eu');
  });

  it('sets service token and forwards the user JWT as X-Portal-User-Jwt', async () => {
    const up = (await buildUpstreamRequest(req('/api/me', { headers: { 'cf-connecting-ip': '1.2.3.4' } }), env)) as Request;
    expect(up.headers.get('cf-access-client-id')).toBe('client-id.access');
    expect(up.headers.get('cf-access-client-secret')).toBe('client-secret');
    expect(up.headers.get('x-portal-user-jwt')).toBe('user-jwt');
    expect(up.headers.get('x-portal-client-ip')).toBe('1.2.3.4');
  });

  it('strips spoofed identity headers, cookies and authorization sent by the client', async () => {
    const up = (await buildUpstreamRequest(
      req('/api/me', {
        headers: {
          'x-portal-user-jwt': 'forged',
          'cf-access-client-id': 'forged-id',
          'cf-access-client-secret': 'forged-secret',
          cookie: 'CF_Authorization=abc; other=1',
          authorization: 'Bearer forged',
          'x-custom': 'nope',
          accept: 'application/json',
        },
      }),
      env,
    )) as Request;
    expect(up.headers.get('x-portal-user-jwt')).toBe('user-jwt');
    expect(up.headers.get('cf-access-client-id')).toBe('client-id.access');
    expect(up.headers.get('cf-access-client-secret')).toBe('client-secret');
    expect(up.headers.get('cookie')).toBeNull();
    expect(up.headers.get('authorization')).toBeNull();
    expect(up.headers.get('x-custom')).toBeNull();
    // the incoming assertion itself is not forwarded under its own name
    expect(up.headers.get('cf-access-jwt-assertion')).toBeNull();
    expect(up.headers.get('accept')).toBe('application/json');
  });

  it('forwards POST bodies', async () => {
    const up = (await buildUpstreamRequest(
      req('/api/apps/ha/actions', {
        method: 'POST',
        body: JSON.stringify({ entityId: 'light.virtuve', action: 'toggle' }),
        headers: { 'content-type': 'application/json', origin: 'https://libeks.eu' },
      }),
      env,
    )) as Request;
    expect(up.method).toBe('POST');
    expect(await up.json()).toEqual({ entityId: 'light.virtuve', action: 'toggle' });
  });

  describe('POST CSRF protection', () => {
    const post = (headers: Record<string, string>, host = 'libeks.eu') =>
      new Request(`https://${host}/api/apps/ha/actions`, {
        method: 'POST',
        body: '{"entityId":"light.virtuve","action":"toggle"}',
        headers: { 'cf-access-jwt-assertion': 'user-jwt', ...headers },
      });

    it('rejects POST without Origin', async () => {
      const res = (await buildUpstreamRequest(post({ 'content-type': 'application/json' }), env)) as Response;
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: 'forbidden' });
    });

    it('rejects POST from another site', async () => {
      const res = (await buildUpstreamRequest(
        post({ 'content-type': 'application/json', origin: 'https://evil.example' }),
        env,
      )) as Response;
      expect(res.status).toBe(403);
    });

    it('rejects www origin on the apex host (origins must match exactly)', async () => {
      const res = (await buildUpstreamRequest(
        post({ 'content-type': 'application/json', origin: 'https://www.libeks.eu' }),
        env,
      )) as Response;
      expect(res.status).toBe(403);
    });

    it('accepts each host with its own origin', async () => {
      for (const host of ['libeks.eu', 'www.libeks.eu']) {
        const up = await buildUpstreamRequest(
          post({ 'content-type': 'application/json; charset=utf-8', origin: `https://${host}` }, host),
          env,
        );
        expect(up).toBeInstanceOf(Request);
      }
    });

    it('rejects non-JSON POST with 415', async () => {
      for (const ct of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x']) {
        const res = (await buildUpstreamRequest(post({ 'content-type': ct, origin: 'https://libeks.eu' }), env)) as Response;
        expect(res.status).toBe(415);
        expect(await res.json()).toEqual({ error: 'unsupported_media_type' });
      }
    });

    it('does not apply origin checks to GET', async () => {
      const up = await buildUpstreamRequest(req('/api/me'), env);
      expect(up).toBeInstanceOf(Request);
    });
  });
});

describe('toClientResponse / proxy', () => {
  it('maps upstream redirects (Access login) to 502 upstream_auth_failed', async () => {
    const res = toClientResponse(new Response(null, { status: 302, headers: { location: 'https://x.cloudflareaccess.com' } }));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'upstream_auth_failed' });
  });

  it('drops upstream set-cookie headers and disables caching', async () => {
    const res = toClientResponse(
      new Response('{"ok":true}', {
        status: 200,
        headers: { 'content-type': 'application/json', 'set-cookie': 'CF_Authorization=secret' },
      }),
    );
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-type')).toBe('application/json');
  });

  it('always sandboxes Shēmas pages, even if the backend sent no CSP', async () => {
    const html = vi.fn().mockResolvedValue(new Response('<script>1</script>', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }));
    const res = await proxy(req('/api/apps/docs/view/overview.html'), env, html);
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp.startsWith('sandbox ')).toBe(true);
    expect(csp).not.toContain('allow-same-origin');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-type')).toContain('text/html');

    const other = vi.fn().mockResolvedValue(new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }));
    expect((await proxy(req('/api/apps/docs/files'), env, other)).headers.get('content-security-policy')).toBeNull();
  });

  it('lets the browser cache Plāns drawing images (only those), never in shared caches', async () => {
    const img = (cache: string, status = 200) =>
      vi.fn().mockResolvedValue(new Response(status === 304 ? null : 'jpeg', { status, headers: { 'content-type': 'image/jpeg', etag: '"abc"', 'cache-control': cache } }));
    const res = await proxy(req('/api/plans/drawings/tp1'), env, img('private, max-age=86400'));
    expect(res.headers.get('cache-control')).toBe('private, max-age=86400');
    expect(res.headers.get('etag')).toBe('"abc"');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    // ETag revalidation passes through instead of being taken for an Access redirect
    const nm = await proxy(req('/api/plans/drawings/tp1', { headers: { 'if-none-match': '"abc"' } }), env, img('private, max-age=86400', 304));
    expect(nm.status).toBe(304);
    // a shared-cache directive is not passed on
    expect((await proxy(req('/api/plans/drawings/tp1'), env, img('public, max-age=60'))).headers.get('cache-control')).toBe('no-store');
    // the list, the house and every other path stay no-store, and a 304 elsewhere is still an error
    expect((await proxy(req('/api/plans/drawings'), env, img('private, max-age=60'))).headers.get('cache-control')).toBe('no-store');
    expect((await proxy(req('/api/plans/house'), env, img('private, max-age=60'))).headers.get('cache-control')).toBe('no-store');
    expect((await proxy(req('/api/plans/house'), env, img('private, max-age=60', 304))).status).toBe(502);
    // Skati panorama files and render results (content-addressed) are cached too; their lists are not
    const long = 'private, max-age=31536000, immutable';
    expect((await proxy(req(`/api/plans/pano/${'a'.repeat(40)}.webp`), env, img(long))).headers.get('cache-control')).toBe(long);
    expect((await proxy(req('/api/plans/renders/r-0123456789ab/pano.webp'), env, img(long))).headers.get('cache-control')).toBe(long);
    expect((await proxy(req('/api/plans/renders'), env, img(long))).headers.get('cache-control')).toBe('no-store');
    expect((await proxy(req('/api/plans/panoramas'), env, img(long))).headers.get('cache-control')).toBe('no-store');
  });

  it('returns 502 ha_unavailable when upstream is unreachable', async () => {
    const failingFetch = vi.fn().mockRejectedValue(new TypeError('connect failed'));
    const res = await proxy(req('/api/me'), env, failingFetch);
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'ha_unavailable' });
  });

  it('passes upstream status and body through', async () => {
    const okFetch = vi.fn().mockResolvedValue(
      new Response('{"error":"forbidden"}', { status: 403, headers: { 'content-type': 'application/json' } }),
    );
    const res = await proxy(req('/api/me'), env, okFetch);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'forbidden' });
    const sent = okFetch.mock.calls[0]![0] as Request;
    expect(sent.headers.get('x-portal-user-jwt')).toBe('user-jwt');
  });
});
