import type { DatabaseSync } from 'node:sqlite';

export const ROLES = ['user', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

export interface AppGrant {
  app: string;
  role: Role;
}

export interface UserView {
  email: string;
  displayName: string | null;
  isAdmin: boolean;
  createdAt: string;
  apps: AppGrant[];
}

export function listUsers(db: DatabaseSync): UserView[] {
  const users = db.prepare('SELECT email, display_name, is_admin, created_at FROM users ORDER BY is_admin DESC, email').all() as {
    email: string;
    display_name: string | null;
    is_admin: number;
    created_at: string;
  }[];
  const perms = db.prepare('SELECT email, app, role FROM app_permissions ORDER BY app').all() as {
    email: string;
    app: string;
    role: Role;
  }[];
  return users.map((u) => ({
    email: u.email,
    displayName: u.display_name,
    isAdmin: u.is_admin === 1,
    createdAt: u.created_at,
    apps: perms.filter((p) => p.email === u.email).map((p) => ({ app: p.app, role: p.role })),
  }));
}

export function userExists(db: DatabaseSync, email: string): boolean {
  return db.prepare('SELECT 1 FROM users WHERE email = ?').get(email.toLowerCase()) !== undefined;
}

export function isAdminUser(db: DatabaseSync, email: string): boolean {
  const r = db.prepare('SELECT is_admin FROM users WHERE email = ?').get(email.toLowerCase()) as { is_admin: number } | undefined;
  return r?.is_admin === 1;
}

/** Replaces all app permissions of a user (in one transaction). */
export function setAppGrants(db: DatabaseSync, email: string, grants: AppGrant[]): void {
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM app_permissions WHERE email = ?').run(email.toLowerCase());
    const ins = db.prepare('INSERT INTO app_permissions (email, app, role) VALUES (?, ?, ?)');
    for (const g of grants) ins.run(email.toLowerCase(), g.app, g.role);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function createUser(db: DatabaseSync, email: string, grants: AppGrant[]): void {
  db.prepare('INSERT INTO users (email, is_admin) VALUES (?, 0)').run(email.toLowerCase());
  setAppGrants(db, email, grants);
}

export function deleteUser(db: DatabaseSync, email: string): boolean {
  const res = db.prepare('DELETE FROM users WHERE email = ? AND is_admin = 0').run(email.toLowerCase());
  return Number(res.changes) === 1;
}

export interface AuditRow {
  id: number;
  ts: string;
  email: string;
  app: string;
  action: string;
  target: string | null;
  result: string;
  ip: string | null;
}

export function listAudit(db: DatabaseSync, limit: number): AuditRow[] {
  return (db.prepare('SELECT id, ts, email, app, action, target, result, ip FROM audit_log ORDER BY id DESC LIMIT ?').all(limit) as unknown as AuditRow[]).map(
    (r) => ({ ...r }),
  );
}

/** Validates the `apps` array of a request against the known app IDs. */
export function parseGrants(input: unknown, knownApps: ReadonlySet<string>): AppGrant[] | null {
  if (!Array.isArray(input) || input.length > 20) return null;
  const out: AppGrant[] = [];
  const seen = new Set<string>();
  for (const g of input) {
    if (typeof g !== 'object' || g === null) return null;
    const { app, role } = g as { app?: unknown; role?: unknown };
    if (typeof app !== 'string' || !knownApps.has(app) || seen.has(app)) return null;
    if (typeof role !== 'string' || !(ROLES as readonly string[]).includes(role)) return null;
    seen.add(app);
    out.push({ app, role: role as Role });
  }
  return out;
}
