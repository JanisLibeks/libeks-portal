import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import { ADMIN_ONLY_APPS, APPS } from '../apps/registry.js';
import { isSecure, type EntityPolicy } from '../apps/ha/policy.js';
import type { HaApi } from '../ha/client.js';
import type { StepUpGate } from '../auth/webauthn.js';
import { ALLOW_ALL, type ApprovalGuard, type GuestService } from '../guests/service.js';
import { createGuest, getApproval, getGuest, listApprovals, listGuests, revokeGuest, type ApprovalStatus } from '../guests/store.js';
import { cleanEmail, parseGuestInput, type GuestInputBody } from '../guests/validate.js';
import { createUser, deleteUser, isAdminUser, listAudit, listUsers, parseGrants, setAppGrants, userExists } from './users.js';

export interface AdminRouteDeps {
  db: DatabaseSync;
  guests: GuestService;
  policy: () => Promise<EntityPolicy>;
  approvalGuard?: ApprovalGuard;
  now: () => Date;
  /** fingerprint step-up; with it, a guest grant that includes a secure device needs the admin's fingerprint */
  stepUp?: StepUpGate;
  /** current HA states (to tell gate/garage/door covers apart); required together with stepUp */
  ha?: Pick<HaApi, 'getStates'>;
}

/** Step-up binding for creating a guest: bound to the guest's email (60 s, single use). */
export const guestStepUpBinding = (email: string) => ({ entityId: `guest:${email}`, action: 'create_guest' });

const STATUSES: ApprovalStatus[] = ['pending', 'approved', 'denied', 'expired', 'failed'];
const KNOWN_APPS = new Set(APPS.filter((a) => !ADMIN_ONLY_APPS.has(a.id)).map((a) => a.id));

const header = (req: FastifyRequest, name: string): string | undefined => {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
};

const fmtLv = (iso: string) =>
  new Date(iso).toLocaleString('lv-LV', { timeZone: 'Europe/Riga', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });

/** /api/admin/* — admins only (403 for everyone else, guests included). */
export function registerAdminRoutes(app: FastifyInstance, deps: AdminRouteDeps): void {
  const guard = deps.approvalGuard ?? ALLOW_ALL;

  app.register(async (scope) => {
    scope.addHook('preHandler', async (req, reply) => {
      if (!req.user?.isAdmin) return reply.code(403).send({ error: 'forbidden' });
    });

    // ---------------- users
    scope.get('/api/admin/users', async () => ({ users: listUsers(deps.db) }));

    scope.post<{ Body: { email?: unknown; apps?: unknown } }>('/api/admin/users', async (req, reply) => {
      const email = cleanEmail(req.body?.email);
      if (!email) return reply.code(400).send({ error: 'invalid_email' });
      const grants = parseGrants(req.body?.apps ?? [], KNOWN_APPS);
      if (!grants) return reply.code(400).send({ error: 'invalid_apps' });
      if (userExists(deps.db, email)) return reply.code(409).send({ error: 'already_exists' });
      createUser(deps.db, email, grants);
      return reply.code(201).send({ users: listUsers(deps.db) });
    });

    scope.post<{ Params: { email: string }; Body: { apps?: unknown } }>('/api/admin/users/:email/apps', async (req, reply) => {
      const email = cleanEmail(req.params.email);
      if (!email || !userExists(deps.db, email)) return reply.code(404).send({ error: 'not_found' });
      if (isAdminUser(deps.db, email)) return reply.code(400).send({ error: 'admin_has_all_apps' });
      const grants = parseGrants(req.body?.apps, KNOWN_APPS);
      if (!grants) return reply.code(400).send({ error: 'invalid_apps' });
      setAppGrants(deps.db, email, grants);
      return { users: listUsers(deps.db) };
    });

    scope.post<{ Params: { email: string } }>('/api/admin/users/:email/delete', async (req, reply) => {
      const email = cleanEmail(req.params.email);
      if (!email || !userExists(deps.db, email)) return reply.code(404).send({ error: 'not_found' });
      // Admins come from the add-on option admin_emails and can't be deleted here (incl. yourself).
      if (email === req.user!.email || isAdminUser(deps.db, email)) return reply.code(400).send({ error: 'cannot_delete_admin' });
      deleteUser(deps.db, email);
      return { users: listUsers(deps.db) };
    });

    // ---------------- guests
    scope.get('/api/admin/guests', async () => ({ guests: listGuests(deps.db, deps.now()) }));

    scope.post<{ Body: GuestInputBody & { stepUp?: unknown } }>('/api/admin/guests', async (req, reply) => {
      const now = deps.now();
      const policy = await deps.policy();
      const parsed = parseGuestInput(req.body ?? {}, now, policy.allowed);
      if (!parsed.ok) return reply.code(400).send({ error: parsed.error });
      const g = parsed.value;
      if (userExists(deps.db, g.email)) return reply.code(409).send({ error: 'already_user' });
      // A guest with a gate/garage/door (or any secure device) needs the admin's fingerprint: otherwise a stolen
      // admin login could invite itself as a guest and open the gates without one.
      if (deps.stepUp && deps.ha) {
        const granted = new Set(g.entities);
        const states = (await deps.ha.getStates()).filter((s) => granted.has(s.entity_id));
        const secure = g.entities.some((id) => policy.secure.has(id)) || states.some((s) => isSecure(s, policy));
        if (secure) {
          const gate = await deps.stepUp.check(req.user!.email, guestStepUpBinding(g.email), req.body?.stepUp);
          if (!gate.ok) return reply.code(gate.status).send({ error: gate.code });
        }
      }
      const guest = createGuest(deps.db, { ...g, createdBy: req.user!.email }, now);
      await deps.guests.sweep(); // add to the Cloudflare Access group right away
      deps.guests.notify(`Pievienots viesis ${guest.name} (${guest.email}) līdz ${fmtLv(guest.validUntil)}.`);
      return reply.code(201).send({ guest });
    });

    scope.post<{ Params: { id: string } }>('/api/admin/guests/:id/revoke', async (req, reply) => {
      const id = Number(req.params.id);
      const now = deps.now();
      const guest = Number.isInteger(id) ? getGuest(deps.db, id, now) : undefined;
      if (!guest) return reply.code(404).send({ error: 'not_found' });
      if (!revokeGuest(deps.db, id, now)) return reply.code(409).send({ error: 'already_revoked' });
      await deps.guests.revokeAccessSession(guest.email);
      deps.guests.notify(`Viesa ${guest.name} piekļuve atsaukta.`);
      return { guest: getGuest(deps.db, id, now) };
    });

    // ---------------- approvals
    scope.get<{ Querystring: { status?: string } }>('/api/admin/approvals', async (req, reply) => {
      const status = req.query.status;
      if (status !== undefined && !STATUSES.includes(status as ApprovalStatus)) return reply.code(400).send({ error: 'bad_request' });
      return { approvals: listApprovals(deps.db, deps.now(), status as ApprovalStatus | undefined) };
    });

    scope.get<{ Params: { id: string } }>('/api/admin/approvals/:id', async (req, reply) => {
      const approval = getApproval(deps.db, req.params.id, deps.now());
      if (!approval) return reply.code(404).send({ error: 'not_found' });
      return { approval };
    });

    for (const decision of ['approve', 'deny'] as const) {
      scope.post<{ Params: { id: string } }>(`/api/admin/approvals/:id/${decision}`, async (req, reply) => {
        const approval = getApproval(deps.db, req.params.id, deps.now());
        if (!approval) return reply.code(404).send({ error: 'not_found' });
        if (approval.status !== 'pending') return reply.code(409).send({ error: 'not_pending', approval });
        if (decision === 'approve') {
          const allowed = await guard(req, approval);
          if (!allowed.ok) return reply.code(allowed.status).send({ error: allowed.error });
        }
        const result = await deps.guests.decide(
          approval,
          decision === 'approve' ? 'approved' : 'denied',
          req.user!,
          header(req, 'x-portal-client-ip'),
        );
        const after = getApproval(deps.db, approval.id, deps.now());
        if (!result.ok) {
          const status = result.error === 'not_pending' ? 409 : result.error === 'remote_disabled' ? 503 : 400;
          return reply.code(status).send({ error: result.error, approval: after });
        }
        return { approval: after };
      });
    }

    // ---------------- audit log
    scope.get<{ Querystring: { limit?: string } }>('/api/admin/audit', async (req) => {
      const n = Number(req.query.limit ?? 100);
      const limit = Number.isInteger(n) && n > 0 ? Math.min(n, 500) : 100;
      return { entries: listAudit(deps.db, limit) };
    });
  });
}
