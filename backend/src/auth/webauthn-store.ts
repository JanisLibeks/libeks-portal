import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

// ---------- registered phones ----------

export interface StoredCredential {
  id: string;
  email: string;
  publicKey: Uint8Array;
  counter: number;
  transports: string[];
  deviceName: string;
  createdAt: string;
  lastUsedAt: string | null;
}

interface CredentialRow {
  id: string;
  email: string;
  public_key: Uint8Array;
  counter: number;
  transports: string;
  device_name: string;
  created_at: string;
  last_used_at: string | null;
}

const toCredential = (r: CredentialRow): StoredCredential => {
  let transports: string[] = [];
  try {
    const parsed = JSON.parse(r.transports) as unknown;
    if (Array.isArray(parsed)) transports = parsed.filter((t): t is string => typeof t === 'string');
  } catch {
    // ignore malformed transports
  }
  return {
    id: r.id,
    email: r.email,
    publicKey: new Uint8Array(r.public_key),
    counter: Number(r.counter),
    transports,
    deviceName: r.device_name,
    createdAt: r.created_at,
    lastUsedAt: r.last_used_at,
  };
};

export function listCredentials(db: DatabaseSync, email: string): StoredCredential[] {
  const rows = db
    .prepare('SELECT * FROM webauthn_credentials WHERE email = ? ORDER BY created_at, id')
    .all(email.toLowerCase()) as unknown as CredentialRow[];
  return rows.map(toCredential);
}

export function getCredential(db: DatabaseSync, email: string, id: string): StoredCredential | undefined {
  const row = db.prepare('SELECT * FROM webauthn_credentials WHERE email = ? AND id = ?').get(email.toLowerCase(), id) as
    | CredentialRow
    | undefined;
  return row ? toCredential(row) : undefined;
}

export function addCredential(
  db: DatabaseSync,
  c: { id: string; email: string; publicKey: Uint8Array; counter: number; transports: string[]; deviceName: string },
): void {
  db.prepare(
    'INSERT INTO webauthn_credentials (id, email, public_key, counter, transports, device_name) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(c.id, c.email.toLowerCase(), c.publicKey, c.counter, JSON.stringify(c.transports), c.deviceName);
}

export function deleteCredential(db: DatabaseSync, email: string, id: string): boolean {
  const res = db.prepare('DELETE FROM webauthn_credentials WHERE email = ? AND id = ?').run(email.toLowerCase(), id);
  return Number(res.changes) > 0;
}

export function touchCredential(db: DatabaseSync, id: string, counter: number): void {
  db.prepare("UPDATE webauthn_credentials SET counter = ?, last_used_at = datetime('now') WHERE id = ?").run(counter, id);
}

/** 1–40 visible characters; falls back to "Tālrunis". */
export function cleanDeviceName(input: unknown): string {
  if (typeof input !== 'string') return 'Tālrunis';
  const name = input.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  if (!name) return 'Tālrunis';
  return [...name].slice(0, 40).join('');
}

// ---------- enrolment codes (proof of access to Home Assistant) ----------

export const CODE_TTL_MS = 10 * 60_000;
export const MAX_CODE_ATTEMPTS = 5;

const hashCode = (code: string) => createHash('sha256').update(code).digest('hex');

/** Creates (or replaces) the user's 6-digit code; only its hash is stored. */
export function newEnrollmentCode(db: DatabaseSync, email: string, now = Date.now()): string {
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  db.prepare(
    `INSERT INTO enrollment_codes (email, code_hash, expires_at, attempts) VALUES (?, ?, ?, 0)
     ON CONFLICT(email) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0`,
  ).run(email.toLowerCase(), hashCode(code), now + CODE_TTL_MS);
  return code;
}

export function deleteEnrollmentCode(db: DatabaseSync, email: string): void {
  db.prepare('DELETE FROM enrollment_codes WHERE email = ?').run(email.toLowerCase());
}

export type CodeCheck = 'ok' | 'invalid' | 'expired' | 'locked';

/**
 * Checks a code without consuming it (it is deleted once a phone is registered).
 * Constant-time comparison; after MAX_CODE_ATTEMPTS wrong tries the code is destroyed.
 */
export function checkEnrollmentCode(db: DatabaseSync, email: string, code: unknown, now = Date.now()): CodeCheck {
  const row = db
    .prepare('SELECT code_hash, expires_at, attempts FROM enrollment_codes WHERE email = ?')
    .get(email.toLowerCase()) as { code_hash: string; expires_at: number; attempts: number } | undefined;
  if (!row) return 'expired';
  if (Number(row.expires_at) < now) {
    deleteEnrollmentCode(db, email);
    return 'expired';
  }
  if (Number(row.attempts) >= MAX_CODE_ATTEMPTS) {
    deleteEnrollmentCode(db, email);
    return 'locked';
  }
  const given = typeof code === 'string' && /^\d{6}$/.test(code.trim()) ? hashCode(code.trim()) : hashCode('invalid');
  const ok = timingSafeEqual(Buffer.from(given, 'hex'), Buffer.from(row.code_hash, 'hex'));
  if (ok) return 'ok';
  const attempts = Number(row.attempts) + 1;
  if (attempts >= MAX_CODE_ATTEMPTS) {
    deleteEnrollmentCode(db, email);
    return 'locked';
  }
  db.prepare('UPDATE enrollment_codes SET attempts = ? WHERE email = ?').run(attempts, email.toLowerCase());
  return 'invalid';
}

// ---------- short-lived challenges (in memory) ----------

/** Single-use challenges with a TTL, stored under a key that encodes what they are bound to. */
export class ChallengeStore<T = undefined> {
  private readonly entries = new Map<string, { challenge: string; data: T; expires: number }>();

  constructor(private readonly ttlMs: number) {}

  put(key: string, challenge: string, data: T, now = Date.now()): void {
    for (const [k, v] of this.entries) if (v.expires <= now) this.entries.delete(k);
    this.entries.set(key, { challenge, data, expires: now + this.ttlMs });
  }

  /** Returns and removes the entry (single use); null when missing or expired. */
  take(key: string, now = Date.now()): { challenge: string; data: T } | null {
    const e = this.entries.get(key);
    if (!e) return null;
    this.entries.delete(key);
    if (e.expires <= now) return null;
    return { challenge: e.challenge, data: e.data };
  }

  get size(): number {
    return this.entries.size;
  }
}

export interface StepUpBinding {
  entityId: string;
  action: string;
  value?: number;
}

/** The key a step-up challenge is bound to: user + entity + action + value. */
export const stepUpKey = (email: string, b: StepUpBinding) =>
  `step:${email.toLowerCase()}|${b.entityId}|${b.action}|${b.value === undefined ? '' : String(b.value)}`;
