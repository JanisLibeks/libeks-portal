import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { HaState } from '../../ha/client.js';
import type { HaEventSource } from '../../ha/ws.js';

export interface HaStreamDeps {
  events: HaEventSource;
  /** whitelist check (entity may be shown to this user at all) */
  isAllowed(entityId: string, req: FastifyRequest): boolean;
  /** builds the per-request public view (same shape as /entities items) */
  view(req: FastifyRequest): (state: HaState) => unknown;
  /** max concurrent streams per user (default 5) */
  maxPerUser?: number;
  /** heartbeat interval (default 25 s; Cloudflare closes idle connections after ~100 s) */
  heartbeatMs?: number;
  /** ends the stream when this returns true for a state change (remote access switched off) */
  endOn?: StreamEnd;
}

export const sseEvent = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

/**
 * GET /api/apps/ha/stream — Server-Sent Events with live state changes of allowed entities.
 * Must be registered inside the scope that already checks the `ha` app permission.
 */
/** see HaStreamDeps.endOn */
export type StreamEnd = (req: FastifyRequest, entityId: string, newState: HaState) => boolean;

export function registerHaStream(app: FastifyInstance, deps: HaStreamDeps): void {
  const open = new Map<string, number>();
  const max = deps.maxPerUser ?? 5;
  const heartbeatMs = deps.heartbeatMs ?? 25_000;
  const active = new Set<() => void>();
  // End open streams BEFORE the server waits for connections to finish (onClose would deadlock)
  app.addHook('preClose', async () => {
    for (const close of [...active]) close();
  });

  app.get('/api/apps/ha/stream', async (req, reply) => {
    const email = req.user!.email;
    const count = open.get(email) ?? 0;
    if (count >= max) return reply.code(429).send({ error: 'rate_limited' });
    open.set(email, count + 1);

    const toView = deps.view(req);
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    const write = (chunk: string) => {
      if (!res.writableEnded) res.write(chunk);
    };

    write(sseEvent('hello', { connected: deps.events.connected }));
    const offState = deps.events.onState(({ entityId, newState }) => {
      if (newState && deps.endOn?.(req, entityId, newState)) return cleanup();
      if (!newState || !deps.isAllowed(entityId, req)) return;
      write(sseEvent('state', toView(newState)));
    });
    const offConn = deps.events.onConnection((connected) => write(sseEvent('hello', { connected })));
    const heartbeat = setInterval(() => write(': ping\n\n'), heartbeatMs);

    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      active.delete(cleanup);
      clearInterval(heartbeat);
      offState();
      offConn();
      const n = (open.get(email) ?? 1) - 1;
      if (n <= 0) open.delete(email);
      else open.set(email, n);
      if (!res.writableEnded) res.end();
    };
    active.add(cleanup);
    req.raw.on('close', cleanup);
    res.on('close', cleanup);
  });
}
