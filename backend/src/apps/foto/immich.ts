/**
 * The few Immich calls the portal makes (Libeks Foto on the home PC, reached on the LAN). Read-only: the
 * portal never changes photos or albums. Header x-api-key; the key should only have asset.read,
 * asset.statistics, album.read and session.read. Short timeouts: the PC is often off.
 */

export interface ImmichSession {
  id: string;
  deviceType: string | null;
  deviceOS: string | null;
  appVersion?: string | null;
  createdAt: string;
  updatedAt: string;
  current?: boolean;
}

export interface ImmichAlbum {
  id: string;
  albumName: string;
  assetCount: number;
}

interface SearchAsset {
  id: string;
  originalFileName: string;
  createdAt?: string;
  fileCreatedAt?: string;
  localDateTime?: string;
  libraryId?: string | null;
  type?: string;
  exifInfo?: { city?: string | null; country?: string | null } | null;
}

interface SearchPage {
  assets: { items: SearchAsset[] };
}

/** Albums the Libeks Foto sorter makes start with this (see libeks-foto/sorter). */
export const SORTED_ALBUM_PREFIX = 'Šķirots: ';

export class ImmichClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;

  constructor(baseUrl: string, apiKey: string, fetchImpl: typeof fetch = fetch) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.apiKey = apiKey;
    this.fetchImpl = fetchImpl;
  }

  get hasKey(): boolean {
    return this.apiKey !== '';
  }

  private async call<T>(method: 'GET' | 'POST', path: string, body?: unknown, timeoutMs = 5000): Promise<T> {
    const res = await this.fetchImpl(`${this.baseUrl}/api${path}`, {
      method,
      headers: {
        accept: 'application/json',
        ...(this.apiKey ? { 'x-api-key': this.apiKey } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`immich ${path}: ${res.status}`);
    return (await res.json()) as T;
  }

  /** true = Immich answers (no key needed). */
  async ping(timeoutMs = 3000): Promise<boolean> {
    try {
      const r = await this.call<{ res?: string }>('GET', '/server/ping', undefined, timeoutMs);
      return r.res === 'pong';
    } catch {
      return false;
    }
  }

  async version(): Promise<string | null> {
    try {
      const v = await this.call<{ major: number; minor: number; patch: number }>('GET', '/server/version');
      return `${v.major}.${v.minor}.${v.patch}`;
    } catch {
      return null;
    }
  }

  stats() {
    return this.call<{ images: number; videos: number; total: number }>('GET', '/assets/statistics');
  }

  sessions() {
    return this.call<ImmichSession[]>('GET', '/sessions');
  }

  albums() {
    return this.call<ImmichAlbum[]>('GET', '/albums');
  }

  /**
   * Newest upload from a phone (createdAt = upload time; external-library files are skipped). Immich cannot sort
   * by upload time, so it looks in growing windows: last day, week, month, year.
   */
  async lastUpload(now: Date): Promise<{ at: string; file: string } | null> {
    for (const days of [1, 7, 31, 366]) {
      const createdAfter = new Date(now.getTime() - days * 86_400_000).toISOString();
      const r = await this.call<SearchPage>('POST', '/search/metadata', { createdAfter, size: 1000, withExif: false });
      const uploads = r.assets.items.filter((a) => !a.libraryId && a.createdAt);
      if (uploads.length) {
        const best = uploads.reduce((a, b) => (b.createdAt! > a.createdAt! ? b : a));
        return { at: best.createdAt!, file: best.originalFileName };
      }
    }
    return null;
  }

  /** CLIP smart search (MCP foto_search): file name, date taken, place. */
  async search(query: string, size: number) {
    const r = await this.call<SearchPage>('POST', '/search/smart', { query, size, withExif: true }, 15_000);
    return r.assets.items.map((a) => ({
      id: a.id,
      file: a.originalFileName,
      takenAt: a.localDateTime ?? a.fileCreatedAt ?? null,
      type: a.type ?? null,
      place: [a.exifInfo?.city, a.exifInfo?.country].filter(Boolean).join(', ') || null,
    }));
  }
}
