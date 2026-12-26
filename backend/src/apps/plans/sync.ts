import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { GITHUB_API, REPO_RE } from '../docs/sync.js';
import { mergeHouse, orderFiles } from './merge.js';
import { DRAWING_ID, DRAWING_KINDS, saveDrawings, saveHouse, type Drawing } from './store.js';
import { manifestFiles, mapFiles, MAX_PANO_FILE_BYTES, MAX_PANO_FILES, PANO_DIR, PANO_MANIFEST, parseManifest, savePanoramas } from './panoramas.js';

/**
 * Keeps Plāns in step with a private GitHub repository (same model as the Shēmas sync):
 * - every `house/*.json` except drawings.json is merged into one House (see merge.ts) and stored in portal.db;
 *   downloaded again only when a file's git blob SHA changes
 * - `house/drawings.json` lists photographed drawings; their image files are cached on disk under
 *   `<cacheDir>/drawings/<blob sha>.<ext>` and downloaded only when the SHA changes
 * - `panoramas/data.json` + `panoramas/views/…` (Skati, see panoramas.ts): files cached under
 *   `<cacheDir>/panoramas/<blob sha>.<ext>`, downloaded only when the SHA changes; no panoramas folder = none
 * Runs 15 s after start, every hour and on "Sinhronizēt". On any error nothing stored is changed or deleted.
 * The token (fine-grained, one repo, Contents read-only) is only sent to api.github.com and never logged.
 */

export const PLANS_SYNC_INTERVAL_MS = 60 * 60 * 1000;
export const PLANS_SYNC_FIRST_DELAY_MS = 15 * 1000;
export const PLANS_SYNC_MIN_GAP_MS = 10 * 1000;
export const MAX_HOUSE_FILE_BYTES = 4 * 1024 * 1024;
export const MAX_HOUSE_FILES = 30;
export const MAX_DRAWINGS = 80;
export const MAX_DRAWING_BYTES = 20 * 1024 * 1024;
const TIMEOUT_MS = 60 * 1000;
const HOUSE_DIR = 'house';
const DRAWINGS_FILE = 'drawings.json';
const HOUSE_FILE = /^[a-z0-9][a-z0-9_-]{0,60}\.json$/;
export const IMAGE_PATH = /^(?!.*\.\.)(?!\/)[A-Za-z0-9 ._\/-]{1,200}\.(jpe?g|png|webp)$/i;
export const MIME: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

export interface PlansSyncConfig {
  /** "owner/name"; '' = off */
  repo: string;
  token: string;
  /** where drawing images are cached (e.g. /data/plans) */
  cacheDir: string;
}

export interface PlansSyncStatus {
  configured: boolean;
  running: boolean;
  lastAt: string | null;
  ok: boolean | null;
  error: string | null;
  /** house JSON was downloaded again on the last run */
  houseUpdated: boolean;
  drawings: number;
  /** images downloaded on the last run */
  downloaded: number;
  /** drawings whose image file is not in the repo (skipped) */
  missing: number;
  /** views with panoramas */
  panoramas: number;
}

interface Listed { name: string; path: string; sha: string; size: number; type: string }
type Log = { info: (o: object, msg: string) => void; warn: (o: object, msg: string) => void };

const extOf = (p: string) => p.slice(p.lastIndexOf('.') + 1).toLowerCase();
const encodePath = (p: string) => p.split('/').map(encodeURIComponent).join('/');

export class PlansSync {
  private status: PlansSyncStatus;
  private current: Promise<PlansSyncStatus> | null = null;
  private lastStart = 0;
  private timers: NodeJS.Timeout[] = [];
  /** blob SHAs of the house files last merged */
  private houseKey: string | null = null;

  constructor(
    private readonly db: DatabaseSync,
    private readonly config: PlansSyncConfig,
    private readonly log: Log,
    private readonly now: () => Date = () => new Date(),
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.status = {
      configured: this.configured,
      running: false,
      lastAt: null,
      ok: null,
      error: this.config.repo && !REPO_RE.test(this.config.repo) ? 'bad_repo' : null,
      houseUpdated: false,
      drawings: 0,
      downloaded: 0,
      missing: 0,
      panoramas: 0,
    };
    const row = db.prepare('SELECT files_key FROM plans_house WHERE id = 1').get() as { files_key: string } | undefined;
    this.houseKey = row?.files_key ?? null;
  }

  get configured(): boolean {
    return REPO_RE.test(this.config.repo) && this.config.token.length > 0;
  }

  get drawingsDir(): string {
    return join(this.config.cacheDir, 'drawings');
  }

  get panoramasDir(): string {
    return join(this.config.cacheDir, 'panoramas');
  }

  getStatus(): PlansSyncStatus {
    return { ...this.status, running: this.current !== null };
  }

  start(): void {
    if (!this.configured) return;
    const first = setTimeout(() => void this.run(), PLANS_SYNC_FIRST_DELAY_MS);
    const every = setInterval(() => void this.run(), PLANS_SYNC_INTERVAL_MS);
    first.unref();
    every.unref();
    this.timers.push(first, every);
  }

  stop(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }

  run(): Promise<PlansSyncStatus> {
    if (!this.configured) return Promise.resolve(this.getStatus());
    if (this.current) return this.current;
    if (Date.now() - this.lastStart < PLANS_SYNC_MIN_GAP_MS) return Promise.resolve(this.getStatus());
    this.lastStart = Date.now();
    this.current = this.sync()
      .then((r) => {
        this.status = { ...this.status, ...r, ok: true, error: null, lastAt: this.now().toISOString() };
        if (r.houseUpdated || r.downloaded) this.log.info(r, 'plans: synced from GitHub');
      })
      .catch((err: Error) => {
        this.status = { ...this.status, houseUpdated: false, downloaded: 0, ok: false, error: err.message, lastAt: this.now().toISOString() };
        this.log.warn({ reason: err.message }, 'plans: GitHub sync failed');
      })
      .then(() => {
        this.current = null;
        return this.getStatus();
      });
    return this.current;
  }

  private async github(path: string, accept: string): Promise<Response> {
    const res = await this.fetchImpl(`${GITHUB_API}/repos/${this.config.repo}${path}`, {
      headers: {
        authorization: `Bearer ${this.config.token}`,
        accept,
        'x-github-api-version': '2022-11-28',
        'user-agent': 'libeks-portal',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status === 401) throw new Error('github_bad_token');
    if (res.status === 403 || res.status === 429) throw new Error('github_forbidden_or_rate_limited');
    if (res.status === 404) throw new Error('github_not_found');
    if (!res.ok) throw new Error(`github_http_${res.status}`);
    return res;
  }

  private async list(dir: string): Promise<Listed[]> {
    const listing = (await (await this.github(`/contents/${encodePath(dir)}`, 'application/vnd.github+json')).json()) as unknown;
    if (!Array.isArray(listing)) throw new Error('github_bad_listing');
    return (listing as Listed[]).filter((f) => f && f.type === 'file' && typeof f.name === 'string' && typeof f.sha === 'string');
  }

  private async raw(path: string): Promise<Response> {
    return this.github(`/contents/${encodePath(path)}`, 'application/vnd.github.raw');
  }

  private async json(path: string): Promise<unknown> {
    const text = await (await this.raw(path)).text();
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new Error(`bad_json:${path.slice(path.lastIndexOf('/') + 1)}`);
    }
  }

  private async sync(): Promise<Omit<PlansSyncStatus, 'configured' | 'running' | 'lastAt' | 'ok' | 'error'>> {
    const listed = await this.list(HOUSE_DIR);
    const houseFiles = listed.filter((f) => HOUSE_FILE.test(f.name) && f.name !== DRAWINGS_FILE && f.size <= MAX_HOUSE_FILE_BYTES);
    if (houseFiles.length === 0) throw new Error('github_no_house');
    if (houseFiles.length > MAX_HOUSE_FILES) throw new Error('too_many_files');

    // 1) the house (all files downloaded and parsed before anything is stored)
    const ordered = orderFiles(houseFiles.map((f) => f.name));
    const key = ordered.map((n) => `${n}:${houseFiles.find((f) => f.name === n)!.sha}`).join(',');
    let houseUpdated = false;
    if (key !== this.houseKey) {
      const parts: { name: string; json: unknown }[] = [];
      for (const name of ordered) parts.push({ name, json: await this.json(`${HOUSE_DIR}/${name}`) });
      const house = mergeHouse(parts);
      saveHouse(this.db, house, key, this.now().toISOString());
      this.houseKey = key;
      houseUpdated = true;
    }

    // 2) drawings
    const listFile = listed.find((f) => f.name === DRAWINGS_FILE);
    const entries = listFile ? parseDrawings(await this.json(`${HOUSE_DIR}/${DRAWINGS_FILE}`)) : [];
    const dirs = new Map<string, Listed[]>();
    const drawings: Drawing[] = [];
    let downloaded = 0;
    let missing = 0;
    mkdirSync(this.drawingsDir, { recursive: true });
    for (const e of entries) {
      const dir = e.file.includes('/') ? e.file.slice(0, e.file.lastIndexOf('/')) : '';
      if (!dirs.has(dir)) dirs.set(dir, await this.list(dir));
      const f = dirs.get(dir)!.find((x) => x.path === e.file || (dir === '' && x.name === e.file));
      if (!f || f.size > MAX_DRAWING_BYTES) {
        missing++;
        continue;
      }
      const ext = extOf(e.file);
      const cached = join(this.drawingsDir, `${f.sha}.${ext}`);
      if (!existsSync(cached)) {
        const bytes = Buffer.from(await (await this.raw(e.file)).arrayBuffer());
        if (bytes.length === 0 || bytes.length > MAX_DRAWING_BYTES) {
          missing++;
          continue;
        }
        writeFileSync(cached, bytes);
        downloaded++;
      }
      drawings.push({ ...e, sha: f.sha, size: f.size, mime: MIME[ext]! });
    }
    saveDrawings(this.db, drawings);
    // drop cached images no drawing uses any more
    const keep = new Set(drawings.map((d) => `${d.sha}.${extOf(d.file)}`));
    for (const name of readdirSync(this.drawingsDir)) if (!keep.has(name)) rmSync(join(this.drawingsDir, name), { force: true });

    const pano = await this.syncPanoramas();
    return { houseUpdated, drawings: drawings.length, downloaded: downloaded + pano.downloaded, missing, panoramas: pano.views };
  }

  /** Skati: manifest + files. A missing panoramas folder means "no panoramas" (not an error). */
  private async syncPanoramas(): Promise<{ views: number; downloaded: number }> {
    let top: Listed[];
    try {
      top = await this.list(PANO_DIR);
    } catch (err) {
      if ((err as Error).message !== 'github_not_found') throw err;
      top = [];
    }
    const mf = top.find((f) => f.name === PANO_MANIFEST);
    mkdirSync(this.panoramasDir, { recursive: true });
    if (!mf) {
      savePanoramas(this.db, null, this.now().toISOString());
      for (const name of readdirSync(this.panoramasDir)) rmSync(join(this.panoramasDir, name), { force: true });
      return { views: 0, downloaded: 0 };
    }
    const manifest = parseManifest(await this.json(`${PANO_DIR}/${PANO_MANIFEST}`));
    const paths = manifestFiles(manifest);
    if (paths.length > MAX_PANO_FILES) throw new Error('too_many_files');
    // 1) find every file (one listing per folder), 2) download what is not cached, 3) then store the manifest
    const dirs = new Map<string, Listed[]>();
    const served = new Map<string, string>();
    let downloaded = 0;
    for (const p of paths) {
      const dir = `${PANO_DIR}/${p.slice(0, p.lastIndexOf('/'))}`;
      if (!dirs.has(dir)) {
        try {
          dirs.set(dir, await this.list(dir));
        } catch (err) {
          if ((err as Error).message !== 'github_not_found') throw err;
          dirs.set(dir, []);
        }
      }
      const f = dirs.get(dir)!.find((x) => x.path === `${PANO_DIR}/${p}`);
      if (!f || f.size > MAX_PANO_FILE_BYTES || f.size === 0) continue;
      const name = `${f.sha}.${extOf(p)}`;
      const cached = join(this.panoramasDir, name);
      if (!existsSync(cached)) {
        const bytes = Buffer.from(await (await this.raw(`${PANO_DIR}/${p}`)).arrayBuffer());
        if (bytes.length === 0 || bytes.length > MAX_PANO_FILE_BYTES) continue;
        writeFileSync(cached, bytes);
        downloaded++;
      }
      served.set(p, name);
    }
    const stored = mapFiles(manifest, (p) => served.get(p));
    savePanoramas(this.db, stored, this.now().toISOString());
    const keep = new Set(served.values());
    for (const name of readdirSync(this.panoramasDir)) if (!keep.has(name)) rmSync(join(this.panoramasDir, name), { force: true });
    return { views: stored.views.length, downloaded };
  }
}

type DrawingEntry = Omit<Drawing, 'sha' | 'size' | 'mime'>;

/** Validates drawings.json; throws `bad_drawings` on a wrong shape (so nothing is replaced). */
export function parseDrawings(v: unknown): DrawingEntry[] {
  if (!Array.isArray(v) || v.length > MAX_DRAWINGS) throw new Error('bad_drawings');
  const seen = new Set<string>();
  return v.map((d: unknown) => {
    const o = (d && typeof d === 'object' ? d : {}) as Record<string, unknown>;
    const { id, title, sheet, file, kind } = o;
    const rotate = o['rotate'] ?? 0;
    if (typeof id !== 'string' || !DRAWING_ID.test(id) || seen.has(id)) throw new Error('bad_drawings');
    if (typeof title !== 'string' || title.length === 0 || title.length > 200) throw new Error('bad_drawings');
    if (sheet !== undefined && (typeof sheet !== 'string' || sheet.length > 60)) throw new Error('bad_drawings');
    if (typeof file !== 'string' || !IMAGE_PATH.test(file)) throw new Error('bad_drawings');
    if (typeof kind !== 'string' || !(DRAWING_KINDS as readonly string[]).includes(kind)) throw new Error('bad_drawings');
    if (rotate !== 0 && rotate !== 90 && rotate !== 180 && rotate !== 270) throw new Error('bad_drawings');
    seen.add(id);
    return { id, title, sheet: typeof sheet === 'string' ? sheet : '', file, kind: kind as Drawing['kind'], rotate };
  });
}
