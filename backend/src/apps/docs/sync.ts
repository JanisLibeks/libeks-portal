import type { DatabaseSync } from 'node:sqlite';
import { DOC_NAME, MAX_DOC_BYTES, MAX_DOCS } from './routes.js';

/**
 * Keeps Shēmas in step with a private GitHub repository: every `*.html` in the repo's root becomes a page.
 * Runs at start, every hour and on "Sinhronizēt tagad".
 *
 * - The token should be a fine-grained token for that one repository with Contents: read-only.
 *   It is only sent to api.github.com and never logged.
 * - The repository wins for pages it provides (source 'github'); pages an admin uploaded by hand
 *   (source 'upload') are left alone unless the repo has a page with the same name.
 * - A page removed from the repo is removed here. If the listing fails or has no pages at all, nothing
 *   is deleted (a wrong repo or token must not wipe the pages).
 */

export const GITHUB_API = 'https://api.github.com';
export const DOCS_SYNC_INTERVAL_MS = 60 * 60 * 1000;
export const DOCS_SYNC_FIRST_DELAY_MS = 15 * 1000;
/** "Sinhronizēt tagad" can't hammer GitHub. */
export const DOCS_SYNC_MIN_GAP_MS = 10 * 1000;
const TIMEOUT_MS = 30 * 1000;

export const REPO_RE = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;

export interface DocsSyncConfig {
  /** "owner/name"; '' = off */
  repo: string;
  token: string;
}

export interface DocsSyncStatus {
  configured: boolean;
  running: boolean;
  lastAt: string | null;
  ok: boolean | null;
  error: string | null;
  added: number;
  updated: number;
  removed: number;
}

interface ListedFile {
  name: string;
  sha: string;
  size: number;
  type: string;
}

type Log = { info: (o: object, msg: string) => void; warn: (o: object, msg: string) => void };

export class DocsSync {
  private status: DocsSyncStatus;
  private current: Promise<DocsSyncStatus> | null = null;
  private lastStart = 0;
  private timers: NodeJS.Timeout[] = [];

  constructor(
    private readonly db: DatabaseSync,
    private readonly config: DocsSyncConfig,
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
      added: 0,
      updated: 0,
      removed: 0,
    };
  }

  get configured(): boolean {
    return REPO_RE.test(this.config.repo) && this.config.token.length > 0;
  }

  getStatus(): DocsSyncStatus {
    return { ...this.status, running: this.current !== null };
  }

  start(): void {
    if (!this.configured) return;
    const first = setTimeout(() => void this.run(), DOCS_SYNC_FIRST_DELAY_MS);
    const every = setInterval(() => void this.run(), DOCS_SYNC_INTERVAL_MS);
    first.unref();
    every.unref();
    this.timers.push(first, every);
  }

  stop(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }

  /** Runs a sync (joins one that is already running; at most one start per DOCS_SYNC_MIN_GAP_MS). */
  run(): Promise<DocsSyncStatus> {
    if (!this.configured) return Promise.resolve(this.getStatus());
    if (this.current) return this.current;
    if (Date.now() - this.lastStart < DOCS_SYNC_MIN_GAP_MS) return Promise.resolve(this.getStatus());
    this.lastStart = Date.now();
    this.current = this.sync()
      .then((counts) => {
        this.status = { ...this.status, ...counts, ok: true, error: null, lastAt: this.now().toISOString() };
        if (counts.added || counts.updated || counts.removed) this.log.info(counts, 'docs: synced from GitHub');
      })
      .catch((err: Error) => {
        this.status = { ...this.status, added: 0, updated: 0, removed: 0, ok: false, error: err.message, lastAt: this.now().toISOString() };
        this.log.warn({ reason: err.message }, 'docs: GitHub sync failed');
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
    if (res.status === 404) throw new Error('github_repo_not_found');
    if (!res.ok) throw new Error(`github_http_${res.status}`);
    return res;
  }

  private async sync(): Promise<{ added: number; updated: number; removed: number }> {
    const listing = (await (await this.github('/contents/', 'application/vnd.github+json')).json()) as unknown;
    if (!Array.isArray(listing)) throw new Error('github_bad_listing');
    const pages = (listing as ListedFile[]).filter(
      (f) => f && f.type === 'file' && typeof f.name === 'string' && DOC_NAME.test(f.name) && typeof f.sha === 'string' && f.size <= MAX_DOC_BYTES,
    );
    if (pages.length === 0) throw new Error('github_no_pages');

    const rows = this.db.prepare('SELECT name, source, sha FROM docs').all() as unknown as { name: string; source: string; sha: string | null }[];
    const have = new Map(rows.map((r) => [r.name, r]));
    let count = rows.length;
    let added = 0;
    let updated = 0;
    const upsert = this.db.prepare(
      `INSERT INTO docs (name, html, size, uploaded_by, updated_at, source, sha) VALUES (?, ?, ?, 'github', ?, 'github', ?)
       ON CONFLICT(name) DO UPDATE SET html = excluded.html, size = excluded.size, uploaded_by = excluded.uploaded_by,
         updated_at = excluded.updated_at, source = excluded.source, sha = excluded.sha`,
    );

    for (const f of pages) {
      const old = have.get(f.name);
      if (old && old.source === 'github' && old.sha === f.sha) continue;
      if (!old && count >= MAX_DOCS) throw new Error('too_many');
      const html = await (await this.github(`/contents/${encodeURIComponent(f.name)}`, 'application/vnd.github.raw')).text();
      const size = Buffer.byteLength(html, 'utf8');
      if (size === 0 || size > MAX_DOC_BYTES) continue;
      upsert.run(f.name, html, size, this.now().toISOString(), f.sha);
      if (old) updated++;
      else {
        added++;
        count++;
      }
    }

    const inRepo = new Set(pages.map((f) => f.name));
    let removed = 0;
    const del = this.db.prepare("DELETE FROM docs WHERE name = ? AND source = 'github'");
    for (const r of rows) {
      if (r.source === 'github' && !inRepo.has(r.name)) removed += Number(del.run(r.name).changes);
    }
    return { added, updated, removed };
  }
}
