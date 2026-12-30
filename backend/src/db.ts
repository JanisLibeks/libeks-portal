import { DatabaseSync } from 'node:sqlite';

const MIGRATIONS: string[] = [
  `CREATE TABLE users (
     email      TEXT PRIMARY KEY,
     is_admin   INTEGER NOT NULL DEFAULT 0,
     created_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE TABLE app_permissions (
     email TEXT NOT NULL REFERENCES users(email) ON DELETE CASCADE,
     app   TEXT NOT NULL,
     role  TEXT NOT NULL DEFAULT 'user',
     PRIMARY KEY (email, app)
   );
   CREATE TABLE audit_log (
     id      INTEGER PRIMARY KEY,
     ts      TEXT NOT NULL DEFAULT (datetime('now')),
     email   TEXT NOT NULL,
     app     TEXT NOT NULL,
     action  TEXT NOT NULL,
     target  TEXT,
     result  TEXT NOT NULL,
     ip      TEXT
   );
   CREATE INDEX audit_log_ts ON audit_log(ts);`,
  `ALTER TABLE users ADD COLUMN display_name TEXT;`,
  // WebAuthn (fingerprint step-up): registered phones + one-time enrolment codes
  `CREATE TABLE webauthn_credentials (
     id           TEXT PRIMARY KEY,
     email        TEXT NOT NULL REFERENCES users(email) ON DELETE CASCADE,
     public_key   BLOB NOT NULL,
     counter      INTEGER NOT NULL DEFAULT 0,
     transports   TEXT NOT NULL DEFAULT '[]',
     device_name  TEXT NOT NULL,
     created_at   TEXT NOT NULL DEFAULT (datetime('now')),
     last_used_at TEXT
   );
   CREATE INDEX webauthn_credentials_email ON webauthn_credentials(email);
   CREATE TABLE enrollment_codes (
     email      TEXT PRIMARY KEY REFERENCES users(email) ON DELETE CASCADE,
     code_hash  TEXT NOT NULL,
     expires_at INTEGER NOT NULL,
     attempts   INTEGER NOT NULL DEFAULT 0
   );`,
  // Guests (time-limited access) + approvals for their secure actions. IF NOT EXISTS: safe to reorder.
  `CREATE TABLE IF NOT EXISTS guests (
     id                    INTEGER PRIMARY KEY,
     email                 TEXT NOT NULL,
     name                  TEXT NOT NULL,
     created_by            TEXT NOT NULL,
     valid_from            TEXT NOT NULL,
     valid_until           TEXT NOT NULL,
     revoked_at            TEXT,
     needs_approval_secure INTEGER NOT NULL DEFAULT 1,
     created_at            TEXT NOT NULL
   );
   CREATE INDEX IF NOT EXISTS guests_email ON guests(email);
   CREATE TABLE IF NOT EXISTS guest_entities (
     guest_id  INTEGER NOT NULL REFERENCES guests(id) ON DELETE CASCADE,
     entity_id TEXT NOT NULL,
     PRIMARY KEY (guest_id, entity_id)
   );
   CREATE TABLE IF NOT EXISTS approvals (
     id          TEXT PRIMARY KEY,
     guest_email TEXT NOT NULL,
     guest_name  TEXT NOT NULL,
     entity_id   TEXT NOT NULL,
     entity_name TEXT NOT NULL,
     action      TEXT NOT NULL,
     value       REAL,
     status      TEXT NOT NULL DEFAULT 'pending',
     created_at  TEXT NOT NULL,
     decided_at  TEXT,
     decided_by  TEXT
   );
   CREATE INDEX IF NOT EXISTS approvals_status ON approvals(status, created_at);`,
  // Libeks Car: phones that may upload (token stored hashed) + the history records they sent.
  `CREATE TABLE IF NOT EXISTS car_devices (
     id           INTEGER PRIMARY KEY,
     name         TEXT NOT NULL,
     token_hash   TEXT NOT NULL UNIQUE,
     created_by   TEXT NOT NULL,
     created_at   TEXT NOT NULL,
     last_seen_at TEXT,
     revoked_at   TEXT
   );
   CREATE TABLE IF NOT EXISTS car_records (
     id          TEXT PRIMARY KEY,
     car_id      TEXT NOT NULL,
     kind        TEXT NOT NULL,
     created_at  INTEGER NOT NULL,
     title       TEXT NOT NULL,
     summary     TEXT NOT NULL,
     demo        INTEGER NOT NULL DEFAULT 0,
     body        TEXT NOT NULL,
     device_id   INTEGER,
     received_at TEXT NOT NULL
   );
   CREATE INDEX IF NOT EXISTS car_records_car ON car_records(car_id, kind, created_at);`,
  // Private pages (e.g. architecture diagrams) uploaded by an admin: stored only here, never in the repo.
  `CREATE TABLE IF NOT EXISTS docs (
     name        TEXT PRIMARY KEY,
     html        TEXT NOT NULL,
     size        INTEGER NOT NULL,
     uploaded_by TEXT NOT NULL,
     updated_at  TEXT NOT NULL,
     source      TEXT NOT NULL DEFAULT 'upload',
     sha         TEXT
   );`,
  // Plāns: merged house from the private repo, its drawing list (images cached on disk) and design variants.
  `CREATE TABLE IF NOT EXISTS plans_house (
     id         INTEGER PRIMARY KEY CHECK (id = 1),
     json       TEXT NOT NULL,
     files_key  TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );
   CREATE TABLE IF NOT EXISTS plans_drawings (
     id     TEXT PRIMARY KEY,
     ord    INTEGER NOT NULL,
     title  TEXT NOT NULL,
     sheet  TEXT NOT NULL,
     file   TEXT NOT NULL,
     kind   TEXT NOT NULL,
     rotate INTEGER NOT NULL,
     sha    TEXT NOT NULL,
     size   INTEGER NOT NULL,
     mime   TEXT NOT NULL
   );
   CREATE TABLE IF NOT EXISTS plans_variants (
     id         TEXT PRIMARY KEY,
     name       TEXT NOT NULL,
     status     TEXT NOT NULL,
     author     TEXT NOT NULL,
     created    TEXT NOT NULL,
     overrides  TEXT NOT NULL,
     note       TEXT,
     created_by TEXT NOT NULL,
     decided_by TEXT,
     decided_at TEXT
   );`,
  // Plāns: the owner's pain points, own ideas + status of repo ideas, own maintenance tasks and the done log.
  `CREATE TABLE IF NOT EXISTS plans_pain_points (
     id         TEXT PRIMARY KEY,
     json       TEXT NOT NULL,
     created_by TEXT NOT NULL,
     created    TEXT NOT NULL,
     updated    TEXT NOT NULL
   );
   CREATE TABLE IF NOT EXISTS plans_ideas_user (
     id         TEXT PRIMARY KEY,
     source     TEXT NOT NULL,
     json       TEXT,
     status     TEXT NOT NULL,
     created_by TEXT NOT NULL,
     created    TEXT NOT NULL,
     decided_by TEXT,
     decided_at TEXT
   );
   CREATE TABLE IF NOT EXISTS plans_maintenance_user (
     id         TEXT PRIMARY KEY,
     source     TEXT NOT NULL,
     json       TEXT NOT NULL,
     status     TEXT NOT NULL,
     created_by TEXT NOT NULL,
     created    TEXT NOT NULL
   );
   CREATE TABLE IF NOT EXISTS plans_maintenance_log (
     task_id   TEXT NOT NULL,
     done_date TEXT NOT NULL,
     note      TEXT,
     done_by   TEXT NOT NULL,
     at        TEXT NOT NULL
   );
   CREATE INDEX IF NOT EXISTS plans_maintenance_log_task ON plans_maintenance_log (task_id, done_date);`,
  // Libeks Foto: phones allowed to back up (one Cloudflare Access service token each; the secret is never
  // stored) and the PC state (last seen / offline since, last known numbers) so the tile survives restarts.
  `CREATE TABLE IF NOT EXISTS foto_devices (
     id         INTEGER PRIMARY KEY AUTOINCREMENT,
     name       TEXT NOT NULL,
     token_id   TEXT NOT NULL UNIQUE,
     client_id  TEXT NOT NULL,
     expires_at TEXT,
     created_by TEXT NOT NULL,
     created_at TEXT NOT NULL
   );
   CREATE TABLE IF NOT EXISTS foto_state (
     key   TEXT PRIMARY KEY,
     value TEXT NOT NULL
   );`,
  // Plāns Skati: the panorama manifest from the private repo (files cached on disk), render jobs for design
  // variants (results on disk under <cacheDir>/renders/<job id>/) and the PC render worker (token hash only).
  `CREATE TABLE IF NOT EXISTS plans_panoramas (
     id         INTEGER PRIMARY KEY CHECK (id = 1),
     json       TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );
   CREATE TABLE IF NOT EXISTS plans_render_jobs (
     id          TEXT PRIMARY KEY,
     hash        TEXT NOT NULL UNIQUE,
     view_id     TEXT NOT NULL,
     time        TEXT NOT NULL,
     variant_id  TEXT,
     overrides   TEXT NOT NULL,
     status      TEXT NOT NULL,
     error       TEXT,
     files       TEXT NOT NULL DEFAULT '{}',
     meta        TEXT,
     created_by  TEXT NOT NULL,
     created_at  TEXT NOT NULL,
     started_at  TEXT,
     finished_at TEXT
   );
   CREATE INDEX IF NOT EXISTS plans_render_jobs_status ON plans_render_jobs (status, created_at);
   CREATE TABLE IF NOT EXISTS plans_render_worker (
     id           INTEGER PRIMARY KEY CHECK (id = 1),
     token_hash   TEXT NOT NULL,
     created_by   TEXT NOT NULL,
     created_at   TEXT NOT NULL,
     last_seen_at TEXT
   );`,
  // Gates from Android Auto (apps/car/gates.ts): a car-sync phone's two Keystore keys + what an admin approved.
  `CREATE TABLE IF NOT EXISTS car_gate_keys (
     device_id     INTEGER PRIMARY KEY REFERENCES car_devices(id) ON DELETE CASCADE,
     plain_key     TEXT NOT NULL,
     bio_key       TEXT NOT NULL,
     registered_at TEXT NOT NULL,
     approved_at   TEXT,
     approved_by   TEXT
   );
   CREATE TABLE IF NOT EXISTS car_gate_grants (
     device_id  INTEGER NOT NULL REFERENCES car_devices(id) ON DELETE CASCADE,
     entity_id  TEXT NOT NULL,
     rule       TEXT NOT NULL CHECK (rule IN ('near-home', 'fingerprint')),
     granted_by TEXT NOT NULL,
     granted_at TEXT NOT NULL,
     PRIMARY KEY (device_id, entity_id)
   );`,
  `DROP TABLE IF EXISTS car_gate_grants;
   DROP TABLE IF EXISTS car_gate_keys;
   CREATE TABLE car_entry_proposals (
     id         TEXT PRIMARY KEY,
     request_id TEXT NOT NULL UNIQUE,
     car_id     TEXT NOT NULL,
     status     TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'rejected')),
     body       TEXT NOT NULL,
     created_by TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     decided_at INTEGER,
     entry_id   TEXT,
     device_id  INTEGER
   );
   CREATE INDEX car_entry_proposals_status ON car_entry_proposals (status, car_id, created_at);`,
];

export function openDb(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON;');
  migrate(db);
  return db;
}

function migrate(db: DatabaseSync): void {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  for (let v = row.user_version; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[v]!);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}

export interface User {
  email: string;
  isAdmin: boolean;
  displayName: string | null;
  /** set only for time-limited guests (see guests/store.ts) */
  guest?: {
    id: number;
    validUntil: string;
    entities: ReadonlySet<string>;
    needsApprovalSecure: boolean;
  };
  /** the wall display on the home network (local kiosk port, see kiosk.ts) */
  kiosk?: true;
}

/** Make sure every configured admin email exists and is admin. */
export function ensureAdmins(db: DatabaseSync, emails: string[]): void {
  const stmt = db.prepare(
    `INSERT INTO users (email, is_admin) VALUES (?, 1)
     ON CONFLICT(email) DO UPDATE SET is_admin = 1`,
  );
  for (const email of emails) stmt.run(email.toLowerCase());
}

export function getUser(db: DatabaseSync, email: string): User | undefined {
  const row = db.prepare('SELECT email, is_admin, display_name FROM users WHERE email = ?').get(email.toLowerCase()) as
    | { email: string; is_admin: number; display_name: string | null }
    | undefined;
  return row ? { email: row.email, isAdmin: row.is_admin === 1, displayName: row.display_name ?? null } : undefined;
}

export function setDisplayName(db: DatabaseSync, email: string, name: string | null): void {
  db.prepare('UPDATE users SET display_name = ? WHERE email = ?').run(name, email.toLowerCase());
}

/** 1–40 visible characters after trimming and collapsing whitespace; null when invalid. */
export function cleanDisplayName(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const name = input.replace(/\s+/g, ' ').trim();
  if (name.length < 1 || [...name].length > 40) return null;
  // no control characters
  if (/[\u0000-\u001f\u007f]/.test(name)) return null;
  return name;
}

export function getUserAppIds(db: DatabaseSync, email: string): string[] {
  const rows = db.prepare('SELECT app FROM app_permissions WHERE email = ?').all(email.toLowerCase()) as {
    app: string;
  }[];
  return rows.map((r) => r.app);
}

/** The user's role in an app ('user', 'viewer' …), undefined when not granted. */
export function getAppRole(db: DatabaseSync, email: string, app: string): string | undefined {
  const row = db.prepare('SELECT role FROM app_permissions WHERE email = ? AND app = ?').get(email.toLowerCase(), app) as
    | { role: string }
    | undefined;
  return row?.role;
}

export function grantApp(db: DatabaseSync, email: string, app: string, role = 'user'): void {
  db.prepare(
    `INSERT INTO app_permissions (email, app, role) VALUES (?, ?, ?)
     ON CONFLICT(email, app) DO UPDATE SET role = excluded.role`,
  ).run(email.toLowerCase(), app, role);
}

export function addUser(db: DatabaseSync, email: string, isAdmin = false): void {
  db.prepare('INSERT OR IGNORE INTO users (email, is_admin) VALUES (?, ?)').run(email.toLowerCase(), isAdmin ? 1 : 0);
}

export interface AuditEntry {
  email: string;
  app: string;
  action: string;
  target?: string;
  result: string;
  ip?: string;
}

export function audit(db: DatabaseSync, e: AuditEntry): void {
  db.prepare('INSERT INTO audit_log (email, app, action, target, result, ip) VALUES (?, ?, ?, ?, ?, ?)').run(
    e.email,
    e.app,
    e.action,
    e.target ?? null,
    e.result,
    e.ip ?? null,
  );
}
