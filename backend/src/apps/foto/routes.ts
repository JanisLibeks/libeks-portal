import type { FastifyInstance, FastifyReply } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import { audit } from '../../db.js';
import { FotoError, type FotoService } from './service.js';

/**
 * Foto (Libeks Foto = Immich on the home PC): status, phones (Access service tokens), sorter albums,
 * experimental Wake-on-LAN. Admins only; never on the kiosk listener.
 */
export function registerFotoRoutes(app: FastifyInstance, deps: { db: DatabaseSync; foto: FotoService }): void {
  const { db, foto } = deps;
  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof FotoError) return reply.code(err.status).send({ error: err.message });
    const status = (err as { status?: number }).status;
    // Cloudflare refused (e.g. the API token lacks "Access: Service Tokens - Edit")
    if (typeof status === 'number') return reply.code(502).send({ error: status === 403 || status === 401 ? 'cloudflare_forbidden' : 'cloudflare_failed' });
    throw err;
  };

  app.register(async (scope) => {
    scope.addHook('preHandler', async (req, reply) => {
      if (!req.user?.isAdmin || req.user.guest) return reply.code(403).send({ error: 'forbidden' });
    });

    scope.get('/api/apps/foto/status', async () => foto.status());
    scope.get('/api/apps/foto/devices', async () => foto.devices());
    scope.get('/api/apps/foto/albums', async () => foto.albums());

    scope.post<{ Body: { name: string } }>(
      '/api/apps/foto/devices',
      { schema: { body: { type: 'object', required: ['name'], additionalProperties: false, properties: { name: { type: 'string', maxLength: 80 } } } } },
      async (req, reply) => {
        const email = req.user!.email;
        try {
          const r = await foto.addDevice(req.body.name, email);
          audit(db, { email, app: 'foto', action: 'device_add', target: r.device.name, result: r.warning ?? 'ok', ip: req.clientIp });
          // the secret is in this answer: never cache it anywhere
          return reply.header('cache-control', 'no-store').send(r);
        } catch (err) {
          audit(db, { email, app: 'foto', action: 'device_add', target: req.body.name.slice(0, 80), result: (err as Error).message.slice(0, 60), ip: req.clientIp });
          return fail(reply, err);
        }
      },
    );

    scope.post<{ Params: { id: string } }>('/api/apps/foto/devices/:id/delete', async (req, reply) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return reply.code(400).send({ error: 'bad_id' });
      const email = req.user!.email;
      try {
        const r = await foto.removeDevice(id);
        audit(db, { email, app: 'foto', action: 'device_revoke', target: r.name, result: 'ok', ip: req.clientIp });
        return { ok: true };
      } catch (err) {
        audit(db, { email, app: 'foto', action: 'device_revoke', target: String(id), result: (err as Error).message.slice(0, 60), ip: req.clientIp });
        return fail(reply, err);
      }
    });

    scope.post('/api/apps/foto/wake', async (req, reply) => {
      try {
        await foto.wake();
        audit(db, { email: req.user!.email, app: 'foto', action: 'pc_wake', result: 'sent', ip: req.clientIp });
        return { ok: true };
      } catch (err) {
        return fail(reply, err);
      }
    });
  });
}
