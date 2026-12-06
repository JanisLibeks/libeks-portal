import type { HaState } from './client.js';

/**
 * Home Assistant WebSocket client (https://developers.home-assistant.io/docs/api/websocket).
 * Uses Node's global WebSocket (Node ≥ 22) — no extra dependency.
 *
 * Protocol handling lives in pure functions below (unit-tested); the class only wires sockets,
 * timers and listeners.
 */

export interface StateChange {
  entityId: string;
  /** null when the entity was removed */
  newState: HaState | null;
}

export type StateListener = (change: StateChange) => void;
export type ConnectionListener = (connected: boolean) => void;
export type EventHandler = (data: Record<string, unknown>) => void;

/** What routes need: live state changes plus the connection status. Tests use a fake. */
export interface HaEventSource {
  readonly connected: boolean;
  onState(listener: StateListener): () => void;
  onConnection(listener: ConnectionListener): () => void;
  /** One request/response command (e.g. `config/entity_registry/get_entries`); optional in fakes. */
  command?<T = unknown>(msg: Record<string, unknown>, timeoutMs?: number): Promise<T>;
}

// ---------- pure helpers ----------

/** ws://supervisor/core/websocket inside the add-on, else derived from the HTTP base URL. */
export function wsUrlFor(haUrl: string): string {
  const base = haUrl.replace(/\/+$/, '');
  if (base === 'http://supervisor/core') return 'ws://supervisor/core/websocket';
  return base.replace(/^http/, 'ws') + '/api/websocket';
}

/** 1 s, 2 s, 4 s … capped at 30 s. */
export function backoffMs(attempt: number, capMs = 30_000): number {
  return Math.min(capMs, 1000 * 2 ** Math.max(0, attempt));
}

export type Phase = 'connecting' | 'authenticating' | 'ready' | 'auth_failed';

export interface ProtocolResult {
  phase: Phase;
  /** messages to send (without ids for subscribe — the client assigns them) */
  send: Record<string, unknown>[];
  /** true right after auth_ok: (re)subscribe everything */
  resubscribe: boolean;
  /** an `event` message for subscription `id` */
  event?: { id: number; data: Record<string, unknown> };
}

/** One step of the handshake / message handling. Pure: no I/O. */
export function protocolStep(phase: Phase, msg: Record<string, unknown>, token: string): ProtocolResult {
  const none: ProtocolResult = { phase, send: [], resubscribe: false };
  switch (msg['type']) {
    case 'auth_required':
      return { phase: 'authenticating', send: [{ type: 'auth', access_token: token }], resubscribe: false };
    case 'auth_ok':
      return { phase: 'ready', send: [], resubscribe: true };
    case 'auth_invalid':
      return { phase: 'auth_failed', send: [], resubscribe: false };
    case 'event': {
      const id = msg['id'];
      const event = msg['event'];
      if (typeof id === 'number' && event && typeof event === 'object') {
        return { ...none, event: { id, data: event as Record<string, unknown> } };
      }
      return none;
    }
    default:
      return none;
  }
}

/** HA may coalesce several messages into one JSON array. */
export function parseFrame(raw: string): Record<string, unknown>[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  const list = Array.isArray(parsed) ? parsed : [parsed];
  return list.filter((m): m is Record<string, unknown> => !!m && typeof m === 'object');
}

/** Extracts a state change from a `state_changed` event's payload. */
export function toStateChange(event: Record<string, unknown>): StateChange | null {
  const data = event['data'] as Record<string, unknown> | undefined;
  const entityId = data?.['entity_id'];
  if (typeof entityId !== 'string') return null;
  const ns = data?.['new_state'];
  return { entityId, newState: ns && typeof ns === 'object' ? (ns as HaState) : null };
}

/** A `result` message (answer to a command): id + result or error text. */
export function toResult(
  msg: Record<string, unknown>,
): { id: number; ok: true; result: unknown } | { id: number; ok: false; error: string } | null {
  const id = msg['id'];
  if (msg['type'] !== 'result' || typeof id !== 'number') return null;
  if (msg['success'] === true) return { id, ok: true, result: msg['result'] };
  const err = msg['error'] as { message?: unknown } | undefined;
  return { id, ok: false, error: typeof err?.message === 'string' ? err.message : 'command failed' };
}

// ---------- client ----------

/** Minimal socket surface (the global WebSocket satisfies it; tests pass a fake). */
export interface SocketLike {
  send(data: string): void;
  close(): void;
  addEventListener(type: 'open' | 'message' | 'close' | 'error', listener: (ev: { data?: unknown }) => void): void;
}

export interface HaWsOptions {
  url: string;
  token: string;
  createSocket?: (url: string) => SocketLike;
  log?: { info(msg: string): void; warn(msg: string): void };
  /** for tests: replace setTimeout */
  schedule?: (fn: () => void, ms: number) => unknown;
}

export class HaWsClient implements HaEventSource {
  private socket: SocketLike | null = null;
  private phase: Phase = 'connecting';
  private nextId = 1;
  private attempt = 0;
  private stopped = true;
  /** event type → handlers */
  private readonly handlers = new Map<string, Set<EventHandler>>();
  /** subscription id → event type (current connection only) */
  private readonly subscriptions = new Map<number, string>();
  private readonly connectionListeners = new Set<ConnectionListener>();
  /** command id → waiting caller (current connection only) */
  private readonly pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void; timer: ReturnType<typeof setTimeout> }>();

  constructor(private readonly opts: HaWsOptions) {}

  get connected(): boolean {
    return this.phase === 'ready';
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.failPending('HA websocket stopped');
    this.socket?.close();
    this.socket = null;
    this.setPhase('connecting');
  }

  /** Subscribe to any HA event type (e.g. `mobile_app_notification_action`). Returns an unsubscribe function. */
  subscribeEvents(type: string, handler: EventHandler): () => void {
    let set = this.handlers.get(type);
    const isNew = !set;
    if (!set) {
      set = new Set();
      this.handlers.set(type, set);
    }
    set.add(handler);
    if (isNew && this.connected) this.subscribe(type);
    return () => {
      const s = this.handlers.get(type);
      if (!s) return;
      s.delete(handler);
      if (s.size === 0) {
        this.handlers.delete(type);
        for (const [id, t] of this.subscriptions) {
          if (t !== type) continue;
          this.subscriptions.delete(id);
          if (this.connected) this.sendRaw({ id: this.nextId++, type: 'unsubscribe_events', subscription: id });
        }
      }
    };
  }

  onState(listener: StateListener): () => void {
    return this.subscribeEvents('state_changed', (event) => {
      const change = toStateChange(event);
      if (change) listener(change);
    });
  }

  onConnection(listener: ConnectionListener): () => void {
    this.connectionListeners.add(listener);
    return () => this.connectionListeners.delete(listener);
  }

  /** Sends one command and waits for its `result` (rejects when not connected, on an error or timeout). */
  command<T = unknown>(msg: Record<string, unknown>, timeoutMs = 5000): Promise<T> {
    if (!this.connected) return Promise.reject(new Error('HA websocket not connected'));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('HA websocket command timed out'));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve: (v) => resolve(v as T), reject, timer });
      this.sendRaw({ ...msg, id });
    });
  }

  private failPending(reason: string): void {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error(reason));
      this.pending.delete(id);
    }
  }

  // ---- internals ----

  private setPhase(phase: Phase): void {
    const was = this.connected;
    this.phase = phase;
    if (was !== this.connected) for (const l of this.connectionListeners) l(this.connected);
  }

  private connect(): void {
    if (this.stopped) return;
    this.subscriptions.clear();
    this.setPhase('connecting');
    let socket: SocketLike;
    try {
      socket = (this.opts.createSocket ?? ((u) => new WebSocket(u) as unknown as SocketLike))(this.opts.url);
    } catch (err) {
      this.opts.log?.warn(`HA websocket: cannot connect: ${(err as Error).message}`);
      this.retry();
      return;
    }
    this.socket = socket;
    socket.addEventListener('message', (ev) => {
      if (this.socket !== socket) return;
      for (const msg of parseFrame(String(ev.data))) this.handle(msg);
    });
    socket.addEventListener('close', () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.failPending('HA websocket closed');
      this.setPhase('connecting');
      this.retry();
    });
    socket.addEventListener('error', () => {
      // 'close' follows; nothing else to do
    });
  }

  private retry(): void {
    if (this.stopped) return;
    const ms = backoffMs(this.attempt++);
    this.opts.log?.warn(`HA websocket disconnected, retrying in ${ms / 1000} s`);
    (this.opts.schedule ?? setTimeout)(() => this.connect(), ms);
  }

  private handle(msg: Record<string, unknown>): void {
    const answer = toResult(msg);
    const waiting = answer ? this.pending.get(answer.id) : undefined;
    if (answer && waiting) {
      this.pending.delete(answer.id);
      clearTimeout(waiting.timer);
      if (answer.ok) waiting.resolve(answer.result);
      else waiting.reject(new Error(answer.error));
      return;
    }
    const res = protocolStep(this.phase, msg, this.opts.token);
    for (const m of res.send) this.sendRaw(m);
    if (res.phase !== this.phase) this.setPhase(res.phase);
    if (res.phase === 'auth_failed') {
      this.opts.log?.warn('HA websocket: authentication failed');
      this.socket?.close();
      return;
    }
    if (res.resubscribe) {
      this.attempt = 0;
      this.opts.log?.info('HA websocket connected');
      for (const type of this.handlers.keys()) this.subscribe(type);
    }
    if (res.event) {
      const type = this.subscriptions.get(res.event.id);
      const set = type ? this.handlers.get(type) : undefined;
      if (set) for (const h of set) h(res.event.data);
    }
  }

  private subscribe(type: string): void {
    const id = this.nextId++;
    this.subscriptions.set(id, type);
    this.sendRaw({ id, type: 'subscribe_events', event_type: type });
  }

  private sendRaw(msg: Record<string, unknown>): void {
    try {
      this.socket?.send(JSON.stringify(msg));
    } catch {
      // socket closing; reconnect logic handles it
    }
  }
}
