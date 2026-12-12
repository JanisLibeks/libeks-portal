import { isIP } from 'node:net';
import type { HaApi } from './ha/client.js';

/**
 * Remote access switch (`kill_switch_entity`, default input_boolean.portal_remote_access).
 *
 * Off = nothing from outside the home network: every portal API call (HA, budget, car, MCP …) answers
 * 503 remote_disabled, except /api/health, /api/me and the switch itself. Requests from the home
 * network (and the wall display's local port) keep working. Admins may switch it off from anywhere,
 * but on again only from the home network (or in Home Assistant).
 */

/** Paths that stay open while remote access is off (the portal must still be able to say so). */
export const OPEN_WHEN_OFF = new Set(['/api/health', '/api/me', '/api/remote-access']);

/** Switch state → remote access allowed? Missing entity = no switch (allowed); otherwise only 'on'. */
export function switchAllows(s: { state: string } | null | undefined): boolean {
  return s === null || s === undefined || s.state === 'on';
}

export interface RemoteState {
  /** the switch is on (or there is no switch) */
  enabled: boolean;
  /** this request comes from the home network */
  atHome: boolean;
}

/** Cached switch state: read from HA at most every `ttlMs`; the last known value survives HA errors. */
export class RemoteSwitch {
  private known: boolean | null = null;
  private at = 0;
  private pending: Promise<boolean> | null = null;

  constructor(
    private readonly ha: Pick<HaApi, 'getState' | 'callService'>,
    readonly entity: string,
    private readonly ttlMs = 3_000,
    private readonly clock: () => number = Date.now,
  ) {}

  get configured(): boolean {
    return this.entity !== '';
  }

  /**
   * true = remote access allowed. No switch configured, or the entity doesn't exist in HA = allowed.
   * Fails closed otherwise: only 'on' allows; 'off', 'unavailable', 'unknown' and "HA never answered
   * since start" block (budget, car and MCP don't need HA, so a down HA must not open them).
   */
  async enabled(): Promise<boolean> {
    if (!this.configured) return true;
    if (this.known !== null && this.clock() - this.at < this.ttlMs) return this.known;
    this.pending ??= this.ha
      .getState(this.entity)
      .then((s) => {
        this.known = switchAllows(s);
        this.at = this.clock();
        return this.known;
      })
      .catch(() => this.known ?? false)
      .finally(() => {
        this.pending = null;
      });
    return this.pending;
  }

  /** Turns the switch on/off in Home Assistant and remembers the new value at once. */
  async set(on: boolean): Promise<void> {
    if (!this.configured) throw new Error('no remote access switch configured');
    await this.ha.callService('homeassistant', on ? 'turn_on' : 'turn_off', { entity_id: this.entity });
    this.known = on;
    this.at = this.clock();
  }
}

// ---- home network ----------------------------------------------------------------------------

/** Parses "1.2.3.4", "1.2.3.0/24", "2001:db8::/56" (IPv6 without a prefix = its /64). */
export function parseNetwork(s: string): { v: 4 | 6; bits: bigint; prefix: number } | null {
  const [addr = '', p] = s.trim().split('/');
  const v = isIP(addr);
  if (v !== 4 && v !== 6) return null;
  const max = v === 4 ? 32 : 128;
  const prefix = p === undefined ? (v === 4 ? 32 : 64) : Number(p);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > max) return null;
  return { v, bits: toBits(addr, v), prefix };
}

function toBits(addr: string, v: 4 | 6): bigint {
  if (v === 4) return addr.split('.').reduce((acc, o) => (acc << 8n) | BigInt(Number(o)), 0n);
  // expand "::" and a trailing dotted IPv4 part
  let a = addr.toLowerCase();
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  if (dotted) {
    const n = toBits(dotted[1]!, 4);
    a = a.slice(0, -dotted[1]!.length) + `${(n >> 16n).toString(16)}:${(n & 0xffffn).toString(16)}`;
  }
  const [head = '', tail] = a.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const groups = tail === undefined ? h : [...h, ...Array<string>(8 - h.length - t.length).fill('0'), ...t];
  return groups.reduce((acc, g) => (acc << 16n) | BigInt(parseInt(g || '0', 16)), 0n);
}

export function inNetwork(ip: string, net: { v: 4 | 6; bits: bigint; prefix: number }): boolean {
  const v = isIP(ip);
  if (v !== net.v) return false;
  const max = v === 4 ? 32 : 128;
  const shift = BigInt(max - net.prefix);
  return toBits(ip, v) >> shift === net.bits >> shift;
}

/** `ip=` line of a Cloudflare /cdn-cgi/trace answer. */
export function traceIp(body: string): string | null {
  const ip = /^ip=(.+)$/m.exec(body)?.[1]?.trim() ?? '';
  return isIP(ip) ? ip : null;
}

/**
 * Home IPv6 networks from Home Assistant's network adapters (WebSocket command `network`). HA Core runs on
 * the host network, so it sees the Pi's real global IPv6 addresses; this app's container is IPv4-only, so
 * the Cloudflare IPv6 trace below never works from here. Global unicast only (2000::/3), as /64 (or the
 * adapter's prefix when shorter).
 */
export function homeIpv6Networks(resp: unknown): string[] {
  const adapters = (resp as { adapters?: { enabled?: boolean; ipv6?: { address?: string; network_prefix?: number }[] }[] } | null)?.adapters;
  if (!Array.isArray(adapters)) return [];
  const out = new Set<string>();
  for (const a of adapters) {
    if (a.enabled === false) continue;
    for (const v6 of a.ipv6 ?? []) {
      const addr = v6.address ?? '';
      if (isIP(addr) !== 6) continue;
      const first = parseInt(addr.split(':')[0] || '0', 16);
      if (first < 0x2000 || first > 0x3fff) continue; // link-local, ULA, …
      const prefix = typeof v6.network_prefix === 'number' && v6.network_prefix >= 32 && v6.network_prefix < 64 ? v6.network_prefix : 64;
      out.add(`${addr}/${prefix}`);
    }
  }
  return [...out];
}

/** Where the Pi itself appears on the internet (IPv4 and IPv6), asked from Cloudflare's resolver. */
export const TRACE_URLS = ['https://1.1.1.1/cdn-cgi/trace', 'https://[2606:4700:4700::1111]/cdn-cgi/trace'];

/**
 * "Is this client at home?": its public IP equals the home's public IPv4, or shares the home's IPv6 /64.
 * The home addresses are detected by the Pi itself (every 10 min) plus the optional `home_networks` option.
 */
export class HomeNetwork {
  private detected: string[] = [];
  private timer: NodeJS.Timeout | null = null;
  private readonly fixed: NonNullable<ReturnType<typeof parseNetwork>>[];

  constructor(
    fixed: string[] = [],
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly log?: { warn(obj: object, msg: string): void; info?(obj: object, msg: string): void },
    /** more home networks, e.g. HA's IPv6 adapters (homeIpv6Networks) */
    private readonly lanSource?: () => Promise<string[]>,
  ) {
    this.fixed = fixed.map(parseNetwork).filter((n): n is NonNullable<typeof n> => n !== null);
  }

  isHome(ip: string | undefined): boolean {
    if (!ip || !isIP(ip)) return false;
    const nets = [...this.fixed, ...this.detected.map(parseNetwork).filter((n): n is NonNullable<typeof n> => n !== null)];
    return nets.some((n) => inNetwork(ip, n));
  }

  /** Current detected addresses (for logs / tests). */
  get addresses(): readonly string[] {
    return this.detected;
  }

  async refresh(): Promise<void> {
    const found = await Promise.all(
      TRACE_URLS.map(async (url) => {
        try {
          const res = await this.fetchImpl(url, { signal: AbortSignal.timeout(5_000) });
          return res.ok ? traceIp(await res.text()) : null;
        } catch {
          return null; // e.g. no IPv6 at home
        }
      }),
    );
    let lan: string[] | null = null;
    try {
      lan = this.lanSource ? await this.lanSource() : [];
    } catch {
      lan = null; // HA not reachable yet: keep what we had
    }
    const ips = found.filter((x): x is string => x !== null);
    const next = [...(ips.length > 0 ? ips : this.detected.filter((x) => !x.includes('/'))), ...(lan ?? this.detected.filter((x) => x.includes('/')))];
    if (ips.length === 0) this.log?.warn({}, 'home network: public IP not detected (keeping the last known)');
    if (next.join() !== this.detected.join()) this.log?.info?.({ home: next }, 'home network');
    this.detected = next;
  }

  start(intervalMs = 10 * 60_000): void {
    void this.refresh();
    // once more shortly after start: the HA WebSocket (IPv6 adapters) is usually not connected yet
    setTimeout(() => void this.refresh(), 30_000).unref();
    this.timer = setInterval(() => void this.refresh(), intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

/** Stand-in when nothing is configured (tests, local dev): nobody is at home. */
export const NOBODY_HOME = { isHome: (_ip: string | undefined) => false };
