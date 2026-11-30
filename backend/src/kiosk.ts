import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { User } from './db.js';

/**
 * Local kiosk (wall display): a second listener on the home network that serves the portal frontend
 * and the HA API without Cloudflare Access. The wall pairs once by opening /kiosk?key=<kiosk_key>,
 * which stores a cookie; every API request then needs that cookie and a private source address.
 */

export const KIOSK_USER: User = { email: 'siena@kiosk.local', isAdmin: false, displayName: 'Siena', kiosk: true };
export const KIOSK_COOKIE = 'libeks_kiosk';
export const MIN_KIOSK_KEY = 16;

/** The cookie holds a hash of the key, not the key itself. */
export const kioskToken = (key: string) => createHash('sha256').update(`libeks-kiosk:${key}`).digest('base64url');

export function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

/** Home network / Docker addresses only (RFC 1918, loopback, link-local, IPv6 ULA). */
export function isPrivateAddress(ip: string): boolean {
  const v4 = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(v4);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  const l = ip.toLowerCase();
  return l === '::1' || l.startsWith('fc') || l.startsWith('fd') || l.startsWith('fe80:');
}

/** Is this request from the paired wall display? */
export function kioskAllowed(req: FastifyRequest, key: string): boolean {
  if (!isPrivateAddress(req.ip)) return false;
  const cookie = readCookie(req.headers.cookie, KIOSK_COOKIE);
  return cookie !== undefined && sameSecret(cookie, kioskToken(key));
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
  '.json': 'application/json',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

async function sendFile(reply: FastifyReply, path: string, immutable: boolean) {
  const body = await readFile(path);
  return reply
    .header('content-type', TYPES[extname(path)] ?? 'application/octet-stream')
    .header('cache-control', immutable ? 'public, max-age=31536000, immutable' : 'no-cache')
    .send(body);
}

/** Pairing page + the built frontend (SPA: unknown paths serve index.html). */
export function registerKioskRoutes(app: FastifyInstance, opts: { key: string; staticDir: string }) {
  const root = normalize(opts.staticDir);

  app.get<{ Querystring: { key?: string } }>('/kiosk', async (req, reply) => {
    if (!isPrivateAddress(req.ip) || !opts.key || !sameSecret(req.query.key ?? '', opts.key)) {
      req.log.warn({ ip: req.ip }, 'kiosk pairing rejected');
      return reply.code(403).type('text/plain; charset=utf-8').send('Nepareiza atslēga (kiosk_key).');
    }
    const tenYears = 10 * 365 * 24 * 3600;
    return reply
      .header('set-cookie', `${KIOSK_COOKIE}=${kioskToken(opts.key)}; Path=/; Max-Age=${tenYears}; HttpOnly; SameSite=Strict`)
      .redirect('/apps/ha');
  });

  app.get('/*', async (req, reply) => {
    let path: string;
    try {
      path = decodeURIComponent((req.url.split('?')[0] ?? '/').replace(/^\/+/, ''));
    } catch {
      return reply.code(400).send({ error: 'bad_request' });
    }
    if (path === 'api' || path.startsWith('api/')) return reply.code(404).send({ error: 'not_found' });
    const file = normalize(join(root, path));
    if (path && file.startsWith(root + sep)) {
      const s = await stat(file).catch(() => null);
      if (s?.isFile()) return sendFile(reply, file, path.startsWith('assets/'));
    }
    if (path.startsWith('assets/')) return reply.code(404).send({ error: 'not_found' });
    return sendFile(reply, join(root, 'index.html'), false);
  });
}
