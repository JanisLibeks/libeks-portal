import type { FastifyInstance } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import { audit } from '../../db.js';
import type { DocsSync } from './sync.js';

/**
 * "Shēmas": private HTML pages (e.g. architecture diagrams made with Archify) that an admin uploads.
 * The pages live only in the portal database on the Pi — never in this (public) repo or the Worker.
 * Admins only; never on the kiosk listener.
 *
 * Pages are viewed as full pages at /api/apps/docs/view/<name>, so their relative links
 * (overview.html → request-path.html) keep working. They are untrusted HTML with inline scripts, so
 * they are served with a CSP sandbox: an opaque origin without the portal's cookies, storage or API.
 */

export const DOC_NAME = /^[a-z0-9][a-z0-9-]{0,78}\.html$/;
export const MAX_DOC_BYTES = 6 * 1024 * 1024;
export const MAX_DOCS = 50;
/** JSON-escaped HTML can grow; leave room above MAX_DOC_BYTES. */
export const DOC_UPLOAD_BODY_LIMIT = 16 * 1024 * 1024;

export const DOC_VIEW_CSP =
  "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals; " +
  "frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

export interface DocsRouteDeps {
  db: DatabaseSync;
  now: () => Date;
  /** GitHub sync (status + "Sinhronizēt tagad"); undefined = upload only */
  sync?: DocsSync;
}

interface DocRow {
  name: string;
  size: number;
  uploaded_by: string;
  updated_at: string;
  source: string;
}

export function registerDocsRoutes(app: FastifyInstance, deps: DocsRouteDeps): void {
  const { db } = deps;

  app.register(async (scope) => {
    scope.addHook('preHandler', async (req, reply) => {
      if (!req.user?.isAdmin) return reply.code(403).send({ error: 'forbidden' });
    });

    scope.get('/api/apps/docs/files', async () => {
      const rows = db.prepare('SELECT name, size, uploaded_by, updated_at, source FROM docs ORDER BY name').all() as unknown as DocRow[];
      return {
        files: rows.map((r) => ({ name: r.name, size: r.size, uploadedBy: r.uploaded_by, updatedAt: r.updated_at, source: r.source })),
        sync: deps.sync?.getStatus() ?? null,
      };
    });

    scope.get<{ Params: { name: string } }>('/api/apps/docs/view/:name', async (req, reply) => {
      const { name } = req.params;
      const row = DOC_NAME.test(name) ? (db.prepare('SELECT html FROM docs WHERE name = ?').get(name) as { html: string } | undefined) : undefined;
      if (!row) return reply.code(404).send({ error: 'not_found' });
      return reply
        .header('content-type', 'text/html; charset=utf-8')
        .header('content-security-policy', DOC_VIEW_CSP)
        .header('x-content-type-options', 'nosniff')
        .header('referrer-policy', 'no-referrer')
        .header('cache-control', 'no-store')
        .send(row.html);
    });

    scope.post<{ Body: { name?: unknown; html?: unknown } }>(
      '/api/apps/docs/files',
      { bodyLimit: DOC_UPLOAD_BODY_LIMIT },
      async (req, reply) => {
        const { name, html } = req.body ?? {};
        if (typeof name !== 'string' || !DOC_NAME.test(name)) return reply.code(400).send({ error: 'bad_name' });
        if (typeof html !== 'string' || html.length === 0) return reply.code(400).send({ error: 'no_html' });
        const size = Buffer.byteLength(html, 'utf8');
        if (size > MAX_DOC_BYTES) return reply.code(413).send({ error: 'too_large', max: MAX_DOC_BYTES });
        const exists = db.prepare('SELECT 1 FROM docs WHERE name = ?').get(name);
        if (!exists) {
          const { n } = db.prepare('SELECT COUNT(*) AS n FROM docs').get() as { n: number };
          if (n >= MAX_DOCS) return reply.code(400).send({ error: 'too_many', max: MAX_DOCS });
        }
        const email = req.user!.email;
        db.prepare(
          `INSERT INTO docs (name, html, size, uploaded_by, updated_at, source, sha) VALUES (?, ?, ?, ?, ?, 'upload', NULL)
           ON CONFLICT(name) DO UPDATE SET html = excluded.html, size = excluded.size,
             uploaded_by = excluded.uploaded_by, updated_at = excluded.updated_at, source = 'upload', sha = NULL`,
        ).run(name, html, size, email, deps.now().toISOString());
        audit(db, { email, app: 'docs', action: exists ? 'replace' : 'upload', target: name, result: 'ok' });
        return { name, size };
      },
    );

    scope.post('/api/apps/docs/sync', async (req, reply) => {
      if (!deps.sync?.configured) return reply.code(409).send({ error: 'sync_not_configured' });
      audit(db, { email: req.user!.email, app: 'docs', action: 'sync', result: 'started' });
      return { sync: await deps.sync.run() };
    });

    scope.post<{ Params: { name: string } }>('/api/apps/docs/files/:name/delete', async (req, reply) => {
      const { name } = req.params;
      const res = DOC_NAME.test(name) ? db.prepare('DELETE FROM docs WHERE name = ?').run(name) : { changes: 0 };
      if (res.changes === 0) return reply.code(404).send({ error: 'not_found' });
      audit(db, { email: req.user!.email, app: 'docs', action: 'delete', target: name, result: 'ok' });
      return { ok: true };
    });
  });
}
