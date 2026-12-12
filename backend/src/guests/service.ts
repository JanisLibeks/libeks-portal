import { switchAllows } from '../remote.js';
import type { FastifyRequest } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import { audit, type User } from '../db.js';
import type { HaApi } from '../ha/client.js';
import { toServiceCall, ActionError } from '../apps/ha/actions.js';
import { actionLabel, type Notifier } from '../apps/ha/notify.js';
import type { EntityPolicy } from '../apps/ha/policy.js';
import type { AccessSync } from './cloudflare.js';
import {
  activeGuestEmails,
  createApproval,
  decideApproval,
  expireApprovals,
  markApprovalFailed,
  resolveGuest,
  type Approval,
} from './store.js';

/**
 * Hook for the fingerprint step-up: may refuse an admin's approval (e.g. "needs a fresh passkey
 * assertion"). Default: allow. Wired by the coordinator when the WebAuthn track lands.
 */
export type ApprovalGuard = (
  req: FastifyRequest,
  approval: Approval,
) => Promise<{ ok: true } | { ok: false; status: number; error: string }>;

export const ALLOW_ALL: ApprovalGuard = async () => ({ ok: true });

export interface GuestServiceDeps {
  db: DatabaseSync;
  ha: HaApi;
  policy: () => Promise<EntityPolicy>;
  notifier: Notifier;
  accessSync: AccessSync;
  /** '' = no kill switch */
  killSwitchEntity?: string;
  /** e.g. https://libeks.eu (links in notifications) */
  portalUrl: string;
  log: { info(obj: object, msg: string): void; warn(obj: object, msg: string): void };
  now: () => Date;
}

/** "Pēteris (viesis)" */
export const guestLabel = (name: string) => `${name} (viesis)`;

export type ExecuteResult = { ok: true } | { ok: false; error: string };

export class GuestService {
  private synced: Set<string> | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly deps: GuestServiceDeps) {}

  approvalUrl(id: string): string {
    return `${this.deps.portalUrl.replace(/\/+$/, '')}/approve/${encodeURIComponent(id)}`;
  }

  start(intervalMs = 60_000): void {
    void this.sweep();
    this.timer = setInterval(() => void this.sweep(), intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Expires old approvals and keeps the Cloudflare Access group in sync with active guests. */
  async sweep(): Promise<void> {
    try {
      expireApprovals(this.deps.db, this.deps.now());
      await this.syncAccess();
    } catch (err) {
      this.deps.log.warn({ reason: (err as Error).message }, 'guest sweep failed');
    }
  }

  async syncAccess(): Promise<void> {
    const active = new Set(activeGuestEmails(this.deps.db, this.deps.now()));
    if (!this.deps.accessSync.enabled) {
      this.synced = active;
      return;
    }
    const before = this.synced;
    const same = before && before.size === active.size && [...active].every((e) => before.has(e));
    if (same) return;
    await this.deps.accessSync.setGroupEmails([...active]);
    // Sessions of guests whose access ended must not outlive it.
    for (const email of before ?? []) {
      if (!active.has(email)) await this.deps.accessSync.revokeUser(email);
    }
    this.synced = active;
  }

  /** Revokes the Access session of one guest right away (revoke button). Errors are logged. */
  async revokeAccessSession(email: string): Promise<void> {
    if (!this.deps.accessSync.enabled) return;
    try {
      await this.syncAccess();
      await this.deps.accessSync.revokeUser(email);
    } catch (err) {
      this.deps.log.warn({ reason: (err as Error).message }, 'cloudflare access revoke failed');
    }
  }

  notify(message: string, url?: string): void {
    this.deps.notifier.send?.({ message, url });
  }

  /** Creates a pending approval for a guest's secure action and asks the admin. */
  requestApproval(user: User, input: { entityId: string; entityName: string; action: string; value?: number }): Approval {
    const approval = createApproval(
      this.deps.db,
      {
        guestEmail: user.email,
        guestName: user.displayName ?? user.email,
        entityId: input.entityId,
        entityName: input.entityName,
        action: input.action,
        value: input.value,
      },
      this.deps.now(),
    );
    this.notify(
      `${guestLabel(approval.guestName)} grib: ${input.entityName} — ${actionLabel(input.action, input.value)}. Apstiprini 2 minūšu laikā.`,
      this.approvalUrl(approval.id),
    );
    return approval;
  }

  /**
   * Admin decision. Claims the approval atomically (so the action runs at most once), re-checks
   * that the guest is still active and may use the device, then executes it.
   */
  async decide(approval: Approval, decision: 'approved' | 'denied', admin: User, ip?: string): Promise<ExecuteResult> {
    const { db } = this.deps;
    const now = this.deps.now();
    if (!decideApproval(db, approval.id, decision, admin.email, now)) return { ok: false, error: 'not_pending' };

    const record = (result: string) =>
      audit(db, {
        email: approval.guestEmail,
        app: 'ha',
        action: approval.value === null ? approval.action : `${approval.action}:${approval.value}`,
        target: approval.entityId,
        result,
        ip,
      });

    if (decision === 'denied') {
      record(`denied by ${admin.email}`);
      return { ok: true };
    }

    const fail = (error: string): ExecuteResult => {
      markApprovalFailed(db, approval.id);
      record(`${error} (approved by ${admin.email})`);
      return { ok: false, error };
    };

    const guest = resolveGuest(db, approval.guestEmail, now);
    if (guest.kind !== 'active' || !guest.user.guest?.entities.has(approval.entityId)) return fail('guest_expired');
    const policy = await this.deps.policy();
    if (!policy.allowed.has(approval.entityId)) return fail('forbidden');

    const ks = this.deps.killSwitchEntity?.trim();
    if (ks) {
      const state = await this.deps.ha.getState(ks);
      if (!switchAllows(state)) return fail('remote_disabled');
    }

    let call;
    try {
      call = toServiceCall(approval.entityId, approval.action, approval.value ?? undefined);
    } catch (err) {
      if (err instanceof ActionError) return fail(err.code);
      throw err;
    }
    try {
      await this.deps.ha.callService(call.domain, call.service, call.data);
    } catch (err) {
      fail('ha_unavailable');
      throw err;
    }
    record(`ok (approved by ${admin.email})`);
    this.deps.log.info({ guest: approval.guestEmail, entityId: approval.entityId, by: admin.email }, 'guest action approved');
    this.deps.notifier.actionDone({
      who: guestLabel(approval.guestName),
      entityName: approval.entityName,
      action: approval.action,
      value: approval.value ?? undefined,
      secure: true,
    });
    return { ok: true };
  }
}
