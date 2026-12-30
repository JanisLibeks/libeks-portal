import type { FastifyInstance } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import { getApproval } from './store.js';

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
