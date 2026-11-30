import { cleanDisplayName } from '../db.js';
import { MAX_GUEST_WINDOW_MS } from './store.js';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function cleanEmail(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const e = input.trim().toLowerCase();
  return e.length <= 254 && EMAIL.test(e) ? e : null;
}

export interface GuestInputBody {
  email?: unknown;
  name?: unknown;
  entities?: unknown;
  validFrom?: unknown;
  validUntil?: unknown;
  needsApprovalSecure?: unknown;
}

export interface GuestInput {
  email: string;
  name: string;
  entities: string[];
  validFrom: Date;
  validUntil: Date;
  needsApprovalSecure: boolean;
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

/** Clock skew tolerance for validFrom slightly in the past (form filled in a minute ago). */
const PAST_TOLERANCE_MS = 10 * 60 * 1000;

const parseDate = (v: unknown): Date | null => {
  if (typeof v !== 'string' || v.length > 40) return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t);
};

/**
 * Validates a guest invitation. `exposed` = entity IDs the portal currently exposes;
 * guests can only get devices from that set.
 */
export function parseGuestInput(body: GuestInputBody, now: Date, exposed: ReadonlySet<string>): Parsed<GuestInput> {
  const email = cleanEmail(body.email);
  if (!email) return { ok: false, error: 'invalid_email' };
  const name = cleanDisplayName(body.name);
  if (!name) return { ok: false, error: 'invalid_name' };

  if (!Array.isArray(body.entities) || body.entities.length === 0 || body.entities.length > 100) {
    return { ok: false, error: 'invalid_entities' };
  }
  const entities = [...new Set(body.entities)];
  if (!entities.every((e): e is string => typeof e === 'string' && exposed.has(e))) {
    return { ok: false, error: 'invalid_entities' };
  }

  const validFrom = body.validFrom === undefined || body.validFrom === null ? now : parseDate(body.validFrom);
  const validUntil = parseDate(body.validUntil);
  if (!validFrom || !validUntil) return { ok: false, error: 'invalid_window' };
  if (validFrom.getTime() < now.getTime() - PAST_TOLERANCE_MS) return { ok: false, error: 'invalid_window' };
  if (validUntil.getTime() <= Math.max(now.getTime(), validFrom.getTime())) return { ok: false, error: 'invalid_window' };
  if (validUntil.getTime() - validFrom.getTime() > MAX_GUEST_WINDOW_MS) return { ok: false, error: 'window_too_long' };

  const needsApprovalSecure = body.needsApprovalSecure === undefined ? true : body.needsApprovalSecure === true;
  return { ok: true, value: { email, name, entities: entities as string[], validFrom, validUntil, needsApprovalSecure } };
}
