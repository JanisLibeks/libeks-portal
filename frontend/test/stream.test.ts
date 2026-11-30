import { afterEach, describe, expect, it, vi } from 'vitest';
import { isStreamRequest, proxy, UPSTREAM_TIMEOUT_MS, type ProxyEnv } from '../lib/apiProxy';
import { applyStateEvent, streamRetryMs } from '../src/apps/ha/stream';
import type { HaEntity } from '../src/api/types';

const env: ProxyEnv = { API_ORIGIN: 'https://api.libeks.eu', ACCESS_CLIENT_ID: 'id.access', ACCESS_CLIENT_SECRET: 's' };
const streamReq = () =>
  new Request('https://libeks.eu/api/apps/ha/stream', { headers: { 'cf-access-jwt-assertion': 'jwt', accept: 'text/event-stream' } });

afterEach(() => vi.useRealTimers());

describe('proxy: SSE stream', () => {
  it('recognises only GET /api/apps/ha/stream as a stream', () => {
    expect(isStreamRequest(streamReq())).toBe(true);
    expect(isStreamRequest(new Request('https://libeks.eu/api/apps/ha/entities'))).toBe(false);
    expect(isStreamRequest(new Request('https://libeks.eu/api/apps/ha/stream', { method: 'POST' }))).toBe(false);
  });

  it('does not abort the stream body after the header timeout', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const upstream = vi.fn(async (_r: Request, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode('event: hello\ndata: {"connected":true}\n\n'));
        },
      });
      return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
    });
    const res = await proxy(streamReq(), env, upstream as unknown as typeof fetch);
    vi.advanceTimersByTime(UPSTREAM_TIMEOUT_MS * 3);
    expect(signal?.aborted).toBe(false);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('no-store');
    const reader = res.body!.getReader();
    const { value } = await reader.read();
    expect(new TextDecoder().decode(value)).toContain('event: hello');
  });

  it('aborts if the stream headers do not arrive in time → 502', async () => {
    vi.useFakeTimers();
    const upstream = vi.fn(
      (_r: Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const p = proxy(streamReq(), env, upstream as unknown as typeof fetch);
    await vi.advanceTimersByTimeAsync(UPSTREAM_TIMEOUT_MS + 1);
    const res = await p;
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'ha_unavailable' });
  });

  it('still requires the Access assertion for the stream', async () => {
    const res = await proxy(new Request('https://libeks.eu/api/apps/ha/stream'), env, vi.fn() as unknown as typeof fetch);
    expect(res.status).toBe(401);
  });
});

const ent = (entityId: string, state: string): HaEntity => ({
  entityId,
  domain: entityId.split('.')[0]!,
  name: entityId,
  state,
  attributes: {},
  lastChanged: '',
  controls: [],
  requiresConfirm: false,
  requiresStepUp: false,
});

describe('applyStateEvent', () => {
  it('replaces the matching entity, keeping order', () => {
    const data = { entities: [ent('a.1', 'off'), ent('b.2', 'off')] };
    expect(applyStateEvent(data, ent('a.1', 'on'))).toEqual({ entities: [ent('a.1', 'on'), ent('b.2', 'off')] });
  });

  it('appends a newly visible entity', () => {
    const data = { entities: [ent('a.1', 'off')] };
    expect(applyStateEvent(data, ent('c.3', 'on'))!.entities.map((e) => e.entityId)).toEqual(['a.1', 'c.3']);
  });

  it('keeps undefined when nothing is cached yet', () => {
    expect(applyStateEvent(undefined, ent('a.1', 'on'))).toBeUndefined();
  });

  it('returns the same object when nothing changed (no re-render)', () => {
    const data = { entities: [ent('a.1', 'on')] };
    expect(applyStateEvent(data, ent('a.1', 'on'))).toBe(data);
  });
});

describe('streamRetryMs', () => {
  it('backs off 2 s → 60 s cap', () => {
    expect([0, 1, 2, 3, 4, 5, 10].map(streamRetryMs)).toEqual([2000, 4000, 8000, 16000, 32000, 60000, 60000]);
  });
});
