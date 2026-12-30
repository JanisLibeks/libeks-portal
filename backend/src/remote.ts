import { isIP } from 'node:net';
import type { HaApi } from './ha/client.js';

export const OPEN_WHEN_OFF = new Set(['/api/health', '/api/me', '/api/remote-access']);

export function switchAllows(s: { state: string } | null | undefined): boolean {
  return s === null || s === undefined || s.state === 'on';
}

export interface RemoteState {
  enabled: boolean;
  atHome: boolean;
}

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

  async set(on: boolean): Promise<void> {
    if (!this.configured) throw new Error('no remote access switch configured');
    await this.ha.callService('homeassistant', on ? 'turn_on' : 'turn_off', { entity_id: this.entity });
    this.known = on;
    this.at = this.clock();
  }
}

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

export function traceIp(body: string): string | null {
  const ip = /^ip=(.+)$/m.exec(body)?.[1]?.trim() ?? '';
  return isIP(ip) ? ip : null;
}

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
      if (first < 0x2000 || first > 0x3fff) continue;
      const prefix = typeof v6.network_prefix === 'number' && v6.network_prefix >= 32 && v6.network_prefix < 64 ? v6.network_prefix : 64;
      out.add(`${addr}/${prefix}`);
    }
  }
  return [...out];
}

export const TRACE_URLS = ['https://1.1.1.1/cdn-cgi/trace', 'https://[2606:4700:4700::1111]/cdn-cgi/trace'];

export class HomeNetwork {
  private detected: string[] = [];
  private timer: NodeJS.Timeout | null = null;
  private readonly fixed: NonNullable<ReturnType<typeof parseNetwork>>[];

  constructor(
    fixed: string[] = [],
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly log?: { warn(obj: object, msg: string): void; info?(obj: object, msg: string): void },
    private readonly lanSource?: () => Promise<string[]>,
  ) {
    this.fixed = fixed.map(parseNetwork).filter((n): n is NonNullable<typeof n> => n !== null);
  }

  isHome(ip: string | undefined): boolean {
    if (!ip || !isIP(ip)) return false;
    const nets = [...this.fixed, ...this.detected.map(parseNetwork).filter((n): n is NonNullable<typeof n> => n !== null)];
    return nets.some((n) => inNetwork(ip, n));
  }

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
          return null;
        }
      }),
    );
    let lan: string[] | null = null;
    try {
      lan = this.lanSource ? await this.lanSource() : [];
    } catch {
      lan = null;
    }
    const ips = found.filter((x): x is string => x !== null);
    const next = [...(ips.length > 0 ? ips : this.detected.filter((x) => !x.includes('/'))), ...(lan ?? this.detected.filter((x) => x.includes('/')))];
    if (ips.length === 0) this.log?.warn({}, 'home network: public IP not detected (keeping the last known)');
    if (next.join() !== this.detected.join()) this.log?.info?.({ home: next }, 'home network');
    this.detected = next;
  }

  start(intervalMs = 10 * 60_000): void {
    void this.refresh();
    setTimeout(() => void this.refresh(), 30_000).unref();
    this.timer = setInterval(() => void this.refresh(), intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

export const NOBODY_HOME = { isHome: (_ip: string | undefined) => false };
