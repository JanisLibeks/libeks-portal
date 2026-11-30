import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Result, WebAuthnService } from './webauthn.js';
import { deleteCredential } from './webauthn-store.js';
import type { DatabaseSync } from 'node:sqlite';

const send = <T>(reply: FastifyReply, r: Result<T>, ok: (v: T) => unknown) =>
  r.ok ? ok(r.value) : reply.code(r.status).send({ error: r.code });

/** Fingerprint (WebAuthn) endpoints. All of them sit behind the normal Access authentication. */
export function registerWebAuthnRoutes(app: FastifyInstance, deps: { service: WebAuthnService; db: DatabaseSync }) {
  const { service } = deps;

  app.get('/api/webauthn/credentials', async (req) => ({ credentials: service.credentials(req.user!.email) }));

  app.post<{ Params: { id: string } }>('/api/webauthn/credentials/:id/delete', async (req, reply) => {
    const removed = deleteCredential(deps.db, req.user!.email, req.params.id);
    if (!removed) return reply.code(404).send({ error: 'not_found' });
    req.log.info({ email: req.user!.email }, 'webauthn credential removed');
    return { credentials: service.credentials(req.user!.email) };
  });

  app.post('/api/webauthn/enroll/start', async (req, reply) => {
    const r = await service.startEnrollment(req.user!.email);
    if (r.ok) req.log.info({ email: req.user!.email }, 'webauthn enrolment code shown in Home Assistant');
    return send(reply, r, () => ({ ok: true }));
  });

  app.post<{ Body: { code: string } }>(
    '/api/webauthn/register/options',
    {
      schema: {
        body: {
          type: 'object',
          required: ['code'],
          additionalProperties: false,
          properties: { code: { type: 'string', maxLength: 12 } },
        },
      },
    },
    async (req, reply) => {
      const user = req.user!;
      const r = await service.registrationOptions(user.email, user.displayName ?? user.email, req.body.code);
      if (!r.ok) req.log.warn({ email: user.email, code: r.code }, 'webauthn registration options rejected');
      return send(reply, r, (options) => ({ options }));
    },
  );

  app.post<{ Body: { response: unknown; deviceName?: string } }>(
    '/api/webauthn/register/verify',
    {
      bodyLimit: 64 * 1024,
      schema: {
        body: {
          type: 'object',
          required: ['response'],
          properties: { response: { type: 'object' }, deviceName: { type: 'string', maxLength: 200 } },
        },
      },
    },
    async (req, reply) => {
      const r = await service.verifyRegistration(req.user!.email, req.body.response, req.body.deviceName);
      if (r.ok) req.log.info({ email: req.user!.email, device: r.value.deviceName }, 'webauthn credential registered');
      else req.log.warn({ email: req.user!.email, code: r.code }, 'webauthn registration rejected');
      return send(reply, r, (v) => ({ credential: v, credentials: service.credentials(req.user!.email) }));
    },
  );

  app.post<{ Body: { entityId: string; action: string; value?: number } }>(
    '/api/webauthn/stepup/options',
    {
      schema: {
        body: {
          type: 'object',
          required: ['entityId', 'action'],
          additionalProperties: false,
          properties: {
            entityId: { type: 'string', minLength: 3, maxLength: 255 },
            action: { type: 'string', minLength: 1, maxLength: 32 },
            value: { type: 'number' },
          },
        },
      },
    },
    async (req, reply) => {
      const { entityId, action, value } = req.body;
      const r = await service.stepUpOptions(req.user!.email, { entityId, action, value });
      return send(reply, r, (options) => ({ options }));
    },
  );
}
