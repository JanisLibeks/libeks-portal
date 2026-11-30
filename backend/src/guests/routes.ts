import type { FastifyInstance } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import { getApproval } from './store.js';

/**
 * GET /api/apps/ha/approvals/:id — the guest polls the status of their pending request.
 * Must be registered inside the scope that checks the `ha` app permission.
 * Only the requesting guest (or an admin) sees it; anyone else gets 404.
 */
export function registerGuestApprovalRoute(app: FastifyInstance, deps: { db: DatabaseSync; now: () => Date }): void {
  app.get<{ Params: { id: string } }>('/api/apps/ha/approvals/:id', async (req, reply) => {
    const a = getApproval(deps.db, req.params.id, deps.now());
    const user = req.user!;
    if (!a || (a.guestEmail !== user.email && !user.isAdmin)) return reply.code(404).send({ error: 'not_found' });
    return {
      approval: {
        id: a.id,
        status: a.status,
        entityId: a.entityId,
        entityName: a.entityName,
        action: a.action,
        value: a.value,
        expiresAt: a.expiresAt,
      },
    };
  });
}
