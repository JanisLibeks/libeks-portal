import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { User } from '../db.js';

/** A guest window may be at most 7 days long. */
export const MAX_GUEST_WINDOW_MS = 7 * 24 * 3600 * 1000;
/** A pending approval expires after 2 minutes. */
export const APPROVAL_TTL_MS = 2 * 60 * 1000;

export type GuestStatus = 'active' | 'scheduled' | 'expired' | 'revoked';

interface GuestRow {
  id: number;
  email: string;
  name: string;
  created_by: string;
  valid_from: string;
  valid_until: string;
  revoked_at: string | null;
  needs_approval_secure: number;
  created_at: string;
}

export interface GuestView {
  id: number;
  email: string;
  name: string;
  createdBy: string;
  validFrom: string;
  validUntil: string;
  revokedAt: string | null;
  needsApprovalSecure: boolean;
  createdAt: string;
  entities: string[];
  status: GuestStatus;
}

export function guestStatus(r: Pick<GuestRow, 'revoked_at' | 'valid_from' | 'valid_until'>, now: Date): GuestStatus {
  if (r.revoked_at) return 'revoked';
  const t = now.getTime();
  if (Date.parse(r.valid_until) <= t) return 'expired';
  if (Date.parse(r.valid_from) > t) return 'scheduled';
  return 'active';
}

const guestEntities = (db: DatabaseSync, id: number): string[] =>
  (db.prepare('SELECT entity_id FROM guest_entities WHERE guest_id = ? ORDER BY entity_id').all(id) as { entity_id: string }[]).map(
    (r) => r.entity_id,
  );

function toView(db: DatabaseSync, r: GuestRow, now: Date): GuestView {
  return {
    id: r.id,
    email: r.email,
    name: r.name,
    createdBy: r.created_by,
    validFrom: r.valid_from,
    validUntil: r.valid_until,
    revokedAt: r.revoked_at,
    needsApprovalSecure: r.needs_approval_secure === 1,
    createdAt: r.created_at,
    entities: guestEntities(db, r.id),
    status: guestStatus(r, now),
  };
}

export interface NewGuest {
  email: string;
  name: string;
  createdBy: string;
  validFrom: Date;
  validUntil: Date;
  needsApprovalSecure: boolean;
  entities: string[];
}

export function createGuest(db: DatabaseSync, g: NewGuest, now: Date): GuestView {
  db.exec('BEGIN');
  try {
    const res = db
      .prepare(
        `INSERT INTO guests (email, name, created_by, valid_from, valid_until, needs_approval_secure, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        g.email.toLowerCase(),
        g.name,
        g.createdBy.toLowerCase(),
        g.validFrom.toISOString(),
        g.validUntil.toISOString(),
        g.needsApprovalSecure ? 1 : 0,
        now.toISOString(),
      );
    const id = Number(res.lastInsertRowid);
    const ins = db.prepare('INSERT OR IGNORE INTO guest_entities (guest_id, entity_id) VALUES (?, ?)');
    for (const e of g.entities) ins.run(id, e);
    db.exec('COMMIT');
    return getGuest(db, id, now)!;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function getGuest(db: DatabaseSync, id: number, now: Date): GuestView | undefined {
  const r = db.prepare('SELECT * FROM guests WHERE id = ?').get(id) as GuestRow | undefined;
  return r ? toView(db, r, now) : undefined;
}

export function listGuests(db: DatabaseSync, now: Date, limit = 200): GuestView[] {
  const rows = db.prepare('SELECT * FROM guests ORDER BY created_at DESC, id DESC LIMIT ?').all(limit) as unknown as GuestRow[];
  return rows.map((r) => toView(db, r, now));
}

/** true when the guest existed and was not revoked yet */
export function revokeGuest(db: DatabaseSync, id: number, now: Date): boolean {
  const res = db.prepare('UPDATE guests SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(now.toISOString(), id);
  return Number(res.changes) === 1;
}

/** Distinct emails of guests whose window is open right now. */
export function activeGuestEmails(db: DatabaseSync, now: Date): string[] {
  const iso = now.toISOString();
  const rows = db
    .prepare(
      `SELECT DISTINCT email FROM guests
       WHERE revoked_at IS NULL AND valid_from <= ? AND valid_until > ? ORDER BY email`,
    )
    .all(iso, iso) as { email: string }[];
  return rows.map((r) => r.email);
}

export type GuestResolution =
  | { kind: 'active'; user: User }
  | { kind: 'inactive' }
  | { kind: 'none' };

/**
 * Looks up guest grants for an email. Several active grants are merged (union of devices,
 * latest end; approval required if ANY grant requires it — the stricter wins).
 */
export function resolveGuest(db: DatabaseSync, email: string, now: Date): GuestResolution {
  const rows = db.prepare('SELECT * FROM guests WHERE email = ?').all(email.toLowerCase()) as unknown as GuestRow[];
  if (rows.length === 0) return { kind: 'none' };
  const active = rows.filter((r) => guestStatus(r, now) === 'active');
  if (active.length === 0) return { kind: 'inactive' };
  const entities = new Set<string>();
  for (const r of active) for (const e of guestEntities(db, r.id)) entities.add(e);
  const latest = active.reduce((a, b) => (Date.parse(b.valid_until) > Date.parse(a.valid_until) ? b : a));
  return {
    kind: 'active',
    user: {
      email: latest.email,
      isAdmin: false,
      displayName: latest.name,
      guest: {
        id: latest.id,
        validUntil: latest.valid_until,
        entities,
        needsApprovalSecure: active.some((r) => r.needs_approval_secure === 1),
      },
    },
  };
}

// ---------------------------------------------------------------- approvals

export type ApprovalStatus = 'pending' | 'approved' | 'denied' | 'expired' | 'failed';

interface ApprovalRow {
  id: string;
  guest_email: string;
  guest_name: string;
  entity_id: string;
  entity_name: string;
  action: string;
  value: number | null;
  status: ApprovalStatus;
  created_at: string;
  decided_at: string | null;
  decided_by: string | null;
}

export interface Approval {
  id: string;
  guestEmail: string;
  guestName: string;
  entityId: string;
  entityName: string;
  action: string;
  value: number | null;
  status: ApprovalStatus;
  createdAt: string;
  expiresAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
}

const toApproval = (r: ApprovalRow): Approval => ({
  id: r.id,
  guestEmail: r.guest_email,
  guestName: r.guest_name,
  entityId: r.entity_id,
  entityName: r.entity_name,
  action: r.action,
  value: r.value,
  status: r.status,
  createdAt: r.created_at,
  expiresAt: new Date(Date.parse(r.created_at) + APPROVAL_TTL_MS).toISOString(),
  decidedAt: r.decided_at,
  decidedBy: r.decided_by,
});

export interface NewApproval {
  guestEmail: string;
  guestName: string;
  entityId: string;
  entityName: string;
  action: string;
  value?: number;
}

export function createApproval(db: DatabaseSync, a: NewApproval, now: Date): Approval {
  const id = randomBytes(16).toString('base64url');
  db.prepare(
    `INSERT INTO approvals (id, guest_email, guest_name, entity_id, entity_name, action, value, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, a.guestEmail.toLowerCase(), a.guestName, a.entityId, a.entityName, a.action, a.value ?? null, now.toISOString());
  return getApproval(db, id, now)!;
}

/** Marks pending approvals older than the TTL as expired; returns how many. */
export function expireApprovals(db: DatabaseSync, now: Date): number {
  const cutoff = new Date(now.getTime() - APPROVAL_TTL_MS).toISOString();
  const res = db
    .prepare(`UPDATE approvals SET status = 'expired', decided_at = ? WHERE status = 'pending' AND created_at <= ?`)
    .run(now.toISOString(), cutoff);
  return Number(res.changes);
}

/** Reads one approval; a pending one past its TTL is expired on the spot. */
export function getApproval(db: DatabaseSync, id: string, now: Date): Approval | undefined {
  expireApprovals(db, now);
  const r = db.prepare('SELECT * FROM approvals WHERE id = ?').get(id) as ApprovalRow | undefined;
  return r ? toApproval(r) : undefined;
}

export function listApprovals(db: DatabaseSync, now: Date, status?: ApprovalStatus, limit = 100): Approval[] {
  expireApprovals(db, now);
  const rows = (
    status
      ? db.prepare('SELECT * FROM approvals WHERE status = ? ORDER BY created_at DESC LIMIT ?').all(status, limit)
      : db.prepare('SELECT * FROM approvals ORDER BY created_at DESC LIMIT ?').all(limit)
  ) as unknown as ApprovalRow[];
  return rows.map(toApproval);
}

/**
 * Atomically moves a still-pending, not-yet-expired approval to `status`.
 * Returns false when someone else decided first or it expired — so an action runs at most once.
 */
export function decideApproval(
  db: DatabaseSync,
  id: string,
  status: 'approved' | 'denied',
  by: string,
  now: Date,
): boolean {
  const cutoff = new Date(now.getTime() - APPROVAL_TTL_MS).toISOString();
  const res = db
    .prepare(
      `UPDATE approvals SET status = ?, decided_at = ?, decided_by = ?
       WHERE id = ? AND status = 'pending' AND created_at > ?`,
    )
    .run(status, now.toISOString(), by.toLowerCase(), id, cutoff);
  return Number(res.changes) === 1;
}

export function markApprovalFailed(db: DatabaseSync, id: string): void {
  db.prepare(`UPDATE approvals SET status = 'failed' WHERE id = ?`).run(id);
}
