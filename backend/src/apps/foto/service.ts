import type { DatabaseSync } from 'node:sqlite';
import type { FotoTokenApi } from './cloudflare.js';
import { SORTED_ALBUM_PREFIX, type ImmichClient, type ImmichSession } from './immich.js';

/**
 * Libeks Foto (Immich on the home PC): PC on/off watch, last known numbers, phones (= Access service tokens).
 * The PC is off a lot, so everything shown is "last known" with a timestamp; nothing here fails when it's off.
 */

export interface PcState {
  /** null = never checked */
  online: boolean | null;
  checkedAt: string | null;
  lastSeenAt: string | null;
  /** first failed check after the PC was last seen */
  offlineSince: string | null;
}

export interface KnownNumbers {
  at: string;
  version: string | null;
  photos: number | null;
  videos: number | null;
  lastUpload: { at: string; file: string } | null;
  sessions: { deviceType: string | null; deviceOS: string | null; lastActiveAt: string }[];
}

export interface FotoDeviceRow {
  id: number;
  name: string;
  tokenId: string;
  clientId: string;
  expiresAt: string | null;
  createdBy: string;
  createdAt: string;
}

export interface FotoServiceDeps {
  db: DatabaseSync;
  /** null = foto_immich_url not set */
  immich: ImmichClient | null;
  /** null = Cloudflare token / account not set (phones cannot be added from the portal) */
  tokens: FotoTokenApi | null;
  publicUrl: string;
  /** LAN address the phone uses on the home Wi-Fi (= foto_immich_url) */
  localUrl: string;
  /** experimental Wake-on-LAN through HA; null = off */
  wake: (() => Promise<void>) | null;
  log: { warn: (o: object, m: string) => void };
  now: () => Date;
  /** how often the PC is pinged in the background (default 60 s) */
  intervalMs?: number;
}

export const DEVICE_NAME = /^[\p{L}\p{N} ._'-]{1,40}$/u;
const FRESH_MS = 20_000;
const KNOWN_TTL_MS = 60_000;
const CF_TTL_MS = 60_000;

export class FotoService {
  private timer: NodeJS.Timeout | undefined;
  private inflight: Promise<PcState> | undefined;
  private knownRefreshing: Promise<void> | undefined;
  private cfSeen: { at: number; byId: Map<string, string | null> } | undefined;
  private readonly d: FotoServiceDeps;

  constructor(deps: FotoServiceDeps) {
    this.d = deps;
  }

  get configured() {
    return { immich: this.d.immich !== null, apiKey: Boolean(this.d.immich?.hasKey), devices: this.d.tokens !== null, groupSync: Boolean(this.d.tokens?.groupSync), wake: this.d.wake !== null };
  }

  start(): void {
    if (!this.d.immich || this.timer) return;
    void this.check();
    this.timer = setInterval(() => void this.check(), this.d.intervalMs ?? 60_000);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  private get<T>(key: string): T | null {
    const row = this.d.db.prepare('SELECT value FROM foto_state WHERE key = ?').get(key) as { value: string } | undefined;
    return row ? (JSON.parse(row.value) as T) : null;
  }

  private put(key: string, value: unknown): void {
    this.d.db.prepare('INSERT INTO foto_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
  }

  pcState(): PcState {
    return this.get<PcState>('pc') ?? { online: null, checkedAt: null, lastSeenAt: null, offlineSince: null };
  }

  known(): KnownNumbers | null {
    return this.get<KnownNumbers>('known');
  }

  /** One ping (deduplicated); records on/off transitions. */
  check(): Promise<PcState> {
    if (!this.d.immich) return Promise.resolve(this.pcState());
    this.inflight ??= (async () => {
      try {
        const ok = await this.d.immich!.ping();
        const now = this.d.now().toISOString();
        const prev = this.pcState();
        const next: PcState = ok
          ? { online: true, checkedAt: now, lastSeenAt: now, offlineSince: null }
          : { online: false, checkedAt: now, lastSeenAt: prev.lastSeenAt, offlineSince: prev.online === false && prev.offlineSince ? prev.offlineSince : now };
        this.put('pc', next);
        return next;
      } finally {
        this.inflight = undefined;
      }
    })();
    return this.inflight;
  }

  /** Version, counts, newest upload, app sessions (only while the PC is on and a key is set). */
  private async refreshKnown(): Promise<void> {
    const im = this.d.immich;
    if (!im?.hasKey) return;
    const cur = this.known();
    if (cur && this.d.now().getTime() - Date.parse(cur.at) < KNOWN_TTL_MS) return;
    this.knownRefreshing ??= (async () => {
      try {
        const [version, stats, lastUpload, sessions] = await Promise.all([
          im.version(),
          im.stats().catch(() => null),
          im.lastUpload(this.d.now()).catch(() => cur?.lastUpload ?? null),
          im.sessions().catch(() => null as ImmichSession[] | null),
        ]);
        this.put('known', {
          at: this.d.now().toISOString(),
          version,
          photos: stats?.images ?? cur?.photos ?? null,
          videos: stats?.videos ?? cur?.videos ?? null,
          lastUpload,
          sessions: (sessions ?? []).filter((s) => !s.current).map((s) => ({ deviceType: s.deviceType, deviceOS: s.deviceOS, lastActiveAt: s.updatedAt })),
        } satisfies KnownNumbers);
      } catch (err) {
        this.d.log.warn({ reason: (err as Error).message }, 'foto: immich refresh failed');
      } finally {
        this.knownRefreshing = undefined;
      }
    })();
    await this.knownRefreshing;
  }

  async status() {
    let pc = this.pcState();
    if (this.d.immich && (!pc.checkedAt || this.d.now().getTime() - Date.parse(pc.checkedAt) > FRESH_MS)) pc = await this.check();
    if (pc.online) await this.refreshKnown();
    const known = this.known();
    return {
      configured: this.configured,
      pc,
      known,
      devices: this.listRows().length,
      publicUrl: this.d.publicUrl,
    };
  }

  listRows(): FotoDeviceRow[] {
    return (this.d.db.prepare('SELECT id, name, token_id, client_id, expires_at, created_by, created_at FROM foto_devices ORDER BY created_at').all() as {
      id: number; name: string; token_id: string; client_id: string; expires_at: string | null; created_by: string; created_at: string;
    }[]).map((r) => ({ id: r.id, name: r.name, tokenId: r.token_id, clientId: r.client_id, expiresAt: r.expires_at, createdBy: r.created_by, createdAt: r.created_at }));
  }

  /** Last time Cloudflare saw each token (= the phone came in over the internet); cached 1 min, best effort. */
  private async cfLastSeen(): Promise<Map<string, string | null>> {
    if (!this.d.tokens) return new Map();
    const now = this.d.now().getTime();
    if (this.cfSeen && now - this.cfSeen.at < CF_TTL_MS) return this.cfSeen.byId;
    try {
      const list = await this.d.tokens.list();
      this.cfSeen = { at: now, byId: new Map(list.map((t) => [t.id, t.last_seen_at ?? null])) };
    } catch (err) {
      this.d.log.warn({ reason: (err as Error).message }, 'foto: service token list failed');
      return this.cfSeen?.byId ?? new Map();
    }
    return this.cfSeen.byId;
  }

  async devices() {
    const seen = await this.cfLastSeen();
    const known = this.known();
    return {
      configured: this.configured,
      devices: this.listRows().map((r) => ({
        id: r.id,
        name: r.name,
        clientId: r.clientId,
        createdAt: r.createdAt,
        createdBy: r.createdBy,
        expiresAt: r.expiresAt,
        lastSeenRemoteAt: seen.get(r.tokenId) ?? null,
      })),
      // Immich app logins (Immich does not say which phone uploaded what; one phone for now)
      sessions: known?.sessions ?? [],
      lastUpload: known?.lastUpload ?? null,
      knownAt: known?.at ?? null,
    };
  }

  /** Creates the phone's service token. The secret is returned ONCE and never stored. */
  async addDevice(name: string, by: string) {
    if (!this.d.tokens) throw new FotoError(409, 'not_configured');
    const clean = name.trim().replace(/\s+/g, ' ');
    if (!DEVICE_NAME.test(clean)) throw new FotoError(400, 'bad_name');
    if (this.listRows().some((r) => r.name.toLowerCase() === clean.toLowerCase())) throw new FotoError(409, 'name_taken');
    const token = await this.d.tokens.create(`Libeks Foto: ${clean}`);
    const at = this.d.now().toISOString();
    const res = this.d.db
      .prepare('INSERT INTO foto_devices (name, token_id, client_id, expires_at, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(clean, token.id, token.client_id, token.expires_at ?? null, by, at);
    let warning: string | undefined;
    try {
      await this.syncGroup();
    } catch (err) {
      this.d.log.warn({ reason: (err as Error).message }, 'foto: access group sync failed');
      warning = 'group_sync_failed';
    }
    this.cfSeen = undefined;
    return {
      device: { id: Number(res.lastInsertRowid), name: clean, createdAt: at, expiresAt: token.expires_at ?? null },
      setup: {
        serverUrl: this.d.publicUrl,
        localUrl: this.d.localUrl || null,
        headers: [
          { name: 'CF-Access-Client-Id', value: token.client_id },
          { name: 'CF-Access-Client-Secret', value: token.client_secret },
        ],
      },
      ...(warning ? { warning } : {}),
    };
  }

  async removeDevice(id: number): Promise<{ name: string }> {
    if (!this.d.tokens) throw new FotoError(409, 'not_configured');
    const row = this.listRows().find((r) => r.id === id);
    if (!row) throw new FotoError(404, 'not_found');
    // Cloudflare refuses to delete a service token that an Access group still includes, so take it out of
    // the group first (that alone already locks the phone out), then delete the token itself.
    await this.syncGroup(id);
    await this.d.tokens.remove(row.tokenId);
    this.d.db.prepare('DELETE FROM foto_devices WHERE id = ?').run(id);
    this.cfSeen = undefined;
    return { name: row.name };
  }

  private async syncGroup(withoutId?: number): Promise<void> {
    if (!this.d.tokens?.groupSync) return;
    await this.d.tokens.setGroupTokens(this.listRows().filter((r) => r.id !== withoutId).map((r) => r.tokenId));
  }

  /** Albums made by the sorter (read-only list with links into Immich). */
  async albums() {
    const pc = (await this.status()).pc;
    const cached = this.get<{ at: string; albums: { id: string; name: string; count: number }[] }>('albums');
    if (!pc.online || !this.d.immich?.hasKey) return { online: Boolean(pc.online), at: cached?.at ?? null, albums: this.withUrls(cached?.albums ?? []) };
    try {
      const list = (await this.d.immich.albums())
        .filter((a) => a.albumName.startsWith(SORTED_ALBUM_PREFIX))
        .map((a) => ({ id: a.id, name: a.albumName.slice(SORTED_ALBUM_PREFIX.length), count: a.assetCount }))
        .sort((a, b) => b.count - a.count);
      const at = this.d.now().toISOString();
      this.put('albums', { at, albums: list });
      return { online: true, at, albums: this.withUrls(list) };
    } catch {
      return { online: true, at: cached?.at ?? null, albums: this.withUrls(cached?.albums ?? []) };
    }
  }

  private withUrls(list: { id: string; name: string; count: number }[]) {
    return list.map((a) => ({ ...a, url: `${this.d.publicUrl}/albums/${encodeURIComponent(a.id)}` }));
  }

  async wake(): Promise<void> {
    if (!this.d.wake) throw new FotoError(409, 'not_configured');
    await this.d.wake();
  }

  async search(query: string, size: number) {
    const pc = (await this.status()).pc;
    if (!this.d.immich?.hasKey) throw new FotoError(409, 'not_configured');
    if (!pc.online) throw new FotoError(503, 'pc_offline');
    return this.d.immich.search(query, size);
  }
}

export class FotoError extends Error {
  readonly status: number;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
  }
}
