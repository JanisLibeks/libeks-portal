import { createPublicKey, createHash, randomBytes, verify as verifySignature, type KeyObject } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import { audit, getUser } from '../../db.js';
import type { HaApi, HaState } from '../../ha/client.js';
import type { StepUpGate } from '../../auth/webauthn.js';
import type { EntityPolicy } from '../ha/policy.js';
import { ActionError, toServiceCall } from '../ha/actions.js';
import type { Notifier } from '../ha/notify.js';

/**
 * Gates from Android Auto (Libeks Car on the user's phone). User decisions 2026-12-29:
 * - the car never talks to Home Assistant: every tap comes here, with the car-sync credentials
 *   (Cloudflare Access service token + the phone's device token);
 * - each phone has two P-256 keys made in its Android Keystore: `plain` and `bio` (usable only right
 *   after a fingerprint on the phone). An admin approves the keys + a list of entities with the admin's
 *   own fingerprint; re-registering keys drops the approval;
 * - per entity rule `near-home` (signed with the plain key + a fresh GPS fix within the radius of
 *   HA's zone.home) or `fingerprint` (signed with the bio key);
 * - every action is signed over a one-time challenge (60 s), so a copied device token opens nothing.
 * The remote-access switch applies as for every other request (app.ts onRequest hook).
 */

export const CAR_GATE_PATHS = {
  register: '/api/car/gates/register',
  list: '/api/car/gates',
  challenge: '/api/car/gates/challenge',
  action: '/api/car/gates/action',
} as const;
export const CAR_GATE_PATH_SET: ReadonlySet<string> = new Set(Object.values(CAR_GATE_PATHS));

export const GATE_RULES = ['near-home', 'fingerprint'] as const;
export type GateRule = (typeof GATE_RULES)[number];

/** A GPS fix older than this is not "near home" any more. */
export const FIX_MAX_AGE_MS = 60_000;
/** Phone clock ahead of ours by at most this much. */
export const FIX_MAX_FUTURE_MS = 10_000;
/** A fix less precise than this (metres) proves nothing. */
export const FIX_MAX_ACCURACY_M = 100;
export const DEFAULT_RADIUS_M = 500;
export const CHALLENGE_TTL_MS = 60_000;
export const ACTIONS_PER_MINUTE = 6;

export interface GateKeys {
  plain: string;
  bio: string;
  registeredAt: string;
  approvedAt: string | null;
  approvedBy: string | null;
}

export interface GateGrant {
  entityId: string;
  rule: GateRule;
}

// ---------------------------------------------------------------- store

/** Base64 SubjectPublicKeyInfo (DER) of a P-256 key, as Android's PublicKey.getEncoded() gives it. */
export function parsePublicKey(b64: unknown): KeyObject | null {
  if (typeof b64 !== 'string' || b64.length < 40 || b64.length > 400 || !/^[A-Za-z0-9+/=]+$/.test(b64)) return null;
  try {
    const key = createPublicKey({ key: Buffer.from(b64, 'base64'), format: 'der', type: 'spki' });
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return null;
    return key;
  } catch {
    return null;
  }
}

/** Short fingerprint of both keys, shown to the admin and on the phone to check they match. */
export function keyFingerprint(keys: Pick<GateKeys, 'plain' | 'bio'>): string {
  const h = createHash('sha256').update(keys.plain).update('\n').update(keys.bio).digest('hex');
  return h.slice(0, 16).match(/.{4}/g)!.join('-');
}

export function getKeys(db: DatabaseSync, deviceId: number): GateKeys | null {
  const r = db
    .prepare('SELECT plain_key, bio_key, registered_at, approved_at, approved_by FROM car_gate_keys WHERE device_id = ?')
    .get(deviceId) as { plain_key: string; bio_key: string; registered_at: string; approved_at: string | null; approved_by: string | null } | undefined;
  return r ? { plain: r.plain_key, bio: r.bio_key, registeredAt: r.registered_at, approvedAt: r.approved_at, approvedBy: r.approved_by } : null;
}

/** New keys always drop the approval and the grants: the admin approves again. */
export function registerKeys(db: DatabaseSync, deviceId: number, plain: string, bio: string, now: Date): void {
  db.exec('BEGIN');
  try {
    db.prepare(
      `INSERT INTO car_gate_keys (device_id, plain_key, bio_key, registered_at, approved_at, approved_by) VALUES (?, ?, ?, ?, NULL, NULL)
       ON CONFLICT(device_id) DO UPDATE SET plain_key = excluded.plain_key, bio_key = excluded.bio_key, registered_at = excluded.registered_at, approved_at = NULL, approved_by = NULL`,
    ).run(deviceId, plain, bio, now.toISOString());
    db.prepare('DELETE FROM car_gate_grants WHERE device_id = ?').run(deviceId);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function getGrants(db: DatabaseSync, deviceId: number): GateGrant[] {
  return (db.prepare('SELECT entity_id, rule FROM car_gate_grants WHERE device_id = ? ORDER BY entity_id').all(deviceId) as { entity_id: string; rule: GateRule }[]).map((r) => ({
    entityId: r.entity_id,
    rule: r.rule,
  }));
}

export function approve(db: DatabaseSync, deviceId: number, grants: GateGrant[], by: string, now: Date): void {
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE car_gate_keys SET approved_at = ?, approved_by = ? WHERE device_id = ?').run(now.toISOString(), by, deviceId);
    db.prepare('DELETE FROM car_gate_grants WHERE device_id = ?').run(deviceId);
    const ins = db.prepare('INSERT INTO car_gate_grants (device_id, entity_id, rule, granted_by, granted_at) VALUES (?, ?, ?, ?, ?)');
    for (const g of grants) ins.run(deviceId, g.entityId, g.rule, by, now.toISOString());
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function revokeGates(db: DatabaseSync, deviceId: number): boolean {
  const had = db.prepare('DELETE FROM car_gate_grants WHERE device_id = ?').run(deviceId).changes;
  const keys = db.prepare('UPDATE car_gate_keys SET approved_at = NULL, approved_by = NULL WHERE device_id = ? AND approved_at IS NOT NULL').run(deviceId).changes;
  return Number(had) + Number(keys) > 0;
}

interface DeviceRow {
  id: number;
  name: string;
  created_by: string;
}
const deviceRow = (db: DatabaseSync, id: number) =>
  db.prepare('SELECT id, name, created_by FROM car_devices WHERE id = ? AND revoked_at IS NULL').get(id) as DeviceRow | undefined;

// ---------------------------------------------------------------- geometry

/** Great-circle distance in metres. */
export function distanceM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const r = 6_371_000;
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * r * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function homeOf(zone: HaState | null): { lat: number; lon: number } | null {
  const lat = Number(zone?.attributes?.latitude);
  const lon = Number(zone?.attributes?.longitude);
  return zone && Number.isFinite(lat) && Number.isFinite(lon) && !(lat === 0 && lon === 0) ? { lat, lon } : null;
}

// ---------------------------------------------------------------- challenges

interface Challenge {
  deviceId: number;
  entityId: string;
  action: string;
  nonce: string;
  expiresAt: number;
}

/** One-time challenges, in memory (a restart only means asking for a new one). */
export class GateChallenges {
  private readonly items = new Map<string, Challenge>();
  constructor(private readonly now: () => Date) {}

  issue(deviceId: number, entityId: string, action: string): { challengeId: string; nonce: string; expiresAt: string } {
    this.sweep();
    if (this.items.size > 1000) this.items.clear();
    const challengeId = randomBytes(12).toString('base64url');
    const nonce = randomBytes(24).toString('base64url');
    const expiresAt = this.now().getTime() + CHALLENGE_TTL_MS;
    this.items.set(challengeId, { deviceId, entityId, action, nonce, expiresAt });
    return { challengeId, nonce, expiresAt: new Date(expiresAt).toISOString() };
  }

  /** Removes and returns the challenge when it is still valid for this device. */
  take(challengeId: string, deviceId: number): Challenge | null {
    const c = this.items.get(challengeId);
    if (!c) return null;
    this.items.delete(challengeId);
    if (c.deviceId !== deviceId || c.expiresAt < this.now().getTime()) return null;
    return c;
  }

  private sweep(): void {
    const t = this.now().getTime();
    for (const [id, c] of this.items) if (c.expiresAt < t) this.items.delete(id);
  }
}

// ---------------------------------------------------------------- signed payload

/**
 * What the phone signs (SHA256withECDSA, DER signature) — the exact JSON text it sends as `payload`, so no
 * number formatting has to match between Android and here.
 */
export interface GatePayload {
  v: 1;
  challengeId: string;
  nonce: string;
  entityId: string;
  action: string;
  /** near-home only */
  lat?: number;
  lon?: number;
  /** metres */
  accuracy?: number;
  /** ms since epoch, when the GPS fix was taken */
  fixAt?: number;
}

export function verifyPayload(payload: string, signatureB64: unknown, key: KeyObject): boolean {
  if (typeof signatureB64 !== 'string' || signatureB64.length > 200 || !/^[A-Za-z0-9+/=]+$/.test(signatureB64)) return false;
  try {
    return verifySignature('sha256', Buffer.from(payload, 'utf8'), { key, dsaEncoding: 'der' }, Buffer.from(signatureB64, 'base64'));
  } catch {
    return false;
  }
}

/**
 * The single action a car tile runs: open (cover), run (script), press (button), pulse (gate relay = a switch).
 * Relays get the same `toggle` as the portal's own gate button, and only when marked secure (label portal-secure):
 * lights and plugs are switches too and never become car tiles.
 */
export function carActionFor(entityId: string, policy: Pick<EntityPolicy, 'secure'>): string | null {
  const domain = entityId.split('.')[0];
  if (domain === 'switch') return policy.secure.has(entityId) ? 'toggle' : null;
  return domain === 'cover' ? 'open' : domain === 'script' ? 'turn_on' : domain === 'button' ? 'press' : null;
}

// ---------------------------------------------------------------- routes

export interface CarGateDeps {
  db: DatabaseSync;
  ha: HaApi;
  policy: () => Promise<EntityPolicy>;
  notifier: Notifier;
  stepUp?: StepUpGate;
  now: () => Date;
  /** near-home radius around HA's zone.home (metres) */
  radiusM?: number;
}

const header = (req: FastifyRequest, name: string): string | undefined => {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
};

const nameOf = (s: HaState | null, entityId: string) => {
  const n = s?.attributes?.friendly_name;
  return typeof n === 'string' && n.trim() ? n.trim() : entityId;
};

/** Step-up binding for approving a phone's car gates (admin fingerprint, 60 s, single use). */
export const gateStepUpBinding = (deviceId: number) => ({ entityId: `cardevice:${deviceId}`, action: 'grant_car_gates' });

/**
 * Phone side. Authentication (Access service JWT + device token) happens in app.ts; `req.carDevice` is the device id.
 */
export function registerCarGateRoutes(app: FastifyInstance, deps: CarGateDeps): void {
  const challenges = new GateChallenges(deps.now);
  const recent = new Map<number, number[]>();
  const radius = deps.radiusM && deps.radiusM > 0 ? deps.radiusM : DEFAULT_RADIUS_M;
  const deviceOf = (req: FastifyRequest) => (typeof req.carDevice === 'number' ? deviceRow(deps.db, req.carDevice) : undefined);

  app.post<{ Body: { plainKey?: unknown; bioKey?: unknown } }>(CAR_GATE_PATHS.register, async (req, reply) => {
    const device = deviceOf(req);
    if (!device) return reply.code(401).send({ error: 'bad_device_token' });
    const plain = req.body?.plainKey;
    const bio = req.body?.bioKey;
    if (!parsePublicKey(plain) || !parsePublicKey(bio) || plain === bio) return reply.code(400).send({ error: 'invalid_keys' });
    const old = getKeys(deps.db, device.id);
    if (old && old.plain === plain && old.bio === bio) {
      return { status: old.approvedAt ? 'approved' : 'pending', fingerprint: keyFingerprint(old) };
    }
    registerKeys(deps.db, device.id, plain as string, bio as string, deps.now());
    const fingerprint = keyFingerprint({ plain: plain as string, bio: bio as string });
    audit(deps.db, { email: device.created_by, app: 'car', action: 'gate_keys_registered', target: `device:${device.id}`, result: fingerprint, ip: req.clientIp });
    deps.notifier.notice?.(`Telefons "${device.name}" lūdz vārtu piekļuvi no Android Auto (${fingerprint}). Apstipriniet portālā: Auto → Ierīces.`);
    return reply.code(201).send({ status: 'pending', fingerprint });
  });

  app.get(CAR_GATE_PATHS.list, async (req, reply) => {
    const device = deviceOf(req);
    if (!device) return reply.code(401).send({ error: 'bad_device_token' });
    const keys = getKeys(deps.db, device.id);
    if (!keys) return { status: 'none', gates: [] };
    if (!keys.approvedAt) return { status: 'pending', fingerprint: keyFingerprint(keys), gates: [] };
    const policy = await deps.policy();
    const gates = [];
    for (const g of getGrants(deps.db, device.id)) {
      if (!policy.allowed.has(g.entityId)) continue;
      const action = carActionFor(g.entityId, policy);
      if (!action) continue;
      gates.push({ entityId: g.entityId, name: nameOf(await deps.ha.getState(g.entityId), g.entityId), rule: g.rule, action });
    }
    return { status: 'approved', fingerprint: keyFingerprint(keys), gates };
  });

  app.post<{ Body: { entityId?: unknown } }>(CAR_GATE_PATHS.challenge, async (req, reply) => {
    const device = deviceOf(req);
    if (!device) return reply.code(401).send({ error: 'bad_device_token' });
    const entityId = typeof req.body?.entityId === 'string' ? req.body.entityId : '';
    const grant = getKeys(deps.db, device.id)?.approvedAt ? getGrants(deps.db, device.id).find((g) => g.entityId === entityId) : undefined;
    const action = carActionFor(entityId, await deps.policy());
    if (!grant || !action) return reply.code(403).send({ error: 'not_granted' });
    return { ...challenges.issue(device.id, entityId, action), rule: grant.rule, action };
  });

  app.post<{ Body: { payload?: unknown; signature?: unknown } }>(CAR_GATE_PATHS.action, async (req, reply) => {
    const device = deviceOf(req);
    if (!device) return reply.code(401).send({ error: 'bad_device_token' });
    const payloadText = typeof req.body?.payload === 'string' && req.body.payload.length <= 2000 ? req.body.payload : '';
    let p: Partial<GatePayload> = {};
    try {
      p = JSON.parse(payloadText) as Partial<GatePayload>;
    } catch {
      p = {};
    }
    const entityId = typeof p.entityId === 'string' ? p.entityId : '';
    const who = `${device.name} (Android Auto)`;
    const log = (result: string) =>
      audit(deps.db, { email: device.created_by, app: 'ha', action: typeof p.action === 'string' ? p.action : '?', target: entityId || undefined, result: `${result} (auto:${device.name})`, ip: req.clientIp });
    const fail = (status: number, code: string, extra: Record<string, unknown> = {}) => {
      log(code);
      req.log.warn({ device: device.id, entityId, code }, 'car gate action rejected');
      return reply.code(status).send({ error: code, ...extra });
    };

    if (p.v !== 1 || typeof p.challengeId !== 'string' || typeof p.nonce !== 'string' || !entityId || typeof p.action !== 'string') return fail(400, 'bad_payload');
    const t = deps.now().getTime();
    const times = (recent.get(device.id) ?? []).filter((x) => t - x < 60_000);
    if (times.length >= ACTIONS_PER_MINUTE) return fail(429, 'rate_limited');
    recent.set(device.id, [...times, t]);

    // The challenge goes first: whatever happens next, it cannot be used again.
    const c = challenges.take(p.challengeId, device.id);
    if (!c || c.nonce !== p.nonce || c.entityId !== entityId || c.action !== p.action) return fail(403, 'bad_challenge');

    const keys = getKeys(deps.db, device.id);
    const grant = keys?.approvedAt ? getGrants(deps.db, device.id).find((g) => g.entityId === entityId) : undefined;
    if (!keys || !grant) return fail(403, 'not_granted');
    const key = parsePublicKey(grant.rule === 'fingerprint' ? keys.bio : keys.plain);
    if (!key || !verifyPayload(payloadText, req.body?.signature, key)) return fail(403, 'bad_signature');

    let distance: number | undefined;
    if (grant.rule === 'near-home') {
      const { lat, lon, accuracy, fixAt } = p;
      if (![lat, lon, accuracy, fixAt].every((x) => typeof x === 'number' && Number.isFinite(x))) return fail(400, 'location_required');
      if (t - fixAt! > FIX_MAX_AGE_MS || fixAt! - t > FIX_MAX_FUTURE_MS) return fail(403, 'location_stale');
      if (accuracy! <= 0 || accuracy! > FIX_MAX_ACCURACY_M) return fail(403, 'location_inaccurate', { maxAccuracyM: FIX_MAX_ACCURACY_M });
      const home = homeOf(await deps.ha.getState('zone.home'));
      if (!home) return fail(503, 'home_unknown');
      distance = Math.round(distanceM(lat!, lon!, home.lat, home.lon));
      if (distance > radius) return fail(403, 'not_near_home', { distanceM: distance, radiusM: radius });
    }

    const policy = await deps.policy();
    // Also when the label changed after the challenge was given.
    if (!policy.allowed.has(entityId) || carActionFor(entityId, policy) !== c.action) return fail(403, 'forbidden');
    let call;
    try {
      call = toServiceCall(entityId, c.action);
    } catch (err) {
      if (err instanceof ActionError) return fail(err.status, err.code);
      throw err;
    }
    const current = await deps.ha.getState(entityId);
    if (!current) return fail(404, 'not_found');
    await deps.ha.callService(call.domain, call.service, call.data);
    log(distance === undefined ? 'ok' : `ok ${distance} m`);
    req.log.info({ device: device.id, entityId, rule: grant.rule, distance }, 'car gate action');
    const owner = getUser(deps.db, device.created_by);
    deps.notifier.actionDone({ who, entityName: nameOf(current, entityId), action: c.action, secure: true, by: owner?.isAdmin ? 'admin' : 'user' });
    return { ok: true, entityId, name: nameOf(current, entityId), ...(distance === undefined ? {} : { distanceM: distance }) };
  });
}

/** /api/apps/car/gates* — admins: see phones' gate keys, approve (fingerprint) and revoke. */
export function registerCarGateAdminRoutes(app: FastifyInstance, deps: CarGateDeps): void {
  app.register(async (scope) => {
    scope.addHook('preHandler', async (req, reply) => {
      if (!req.user?.isAdmin) return reply.code(403).send({ error: 'forbidden' });
    });

    scope.get('/api/apps/car/gates', async () => {
      const rows = deps.db.prepare('SELECT id, name FROM car_devices WHERE revoked_at IS NULL ORDER BY id').all() as { id: number; name: string }[];
      const policy = await deps.policy();
      return {
        devices: rows.map((d) => {
          const keys = getKeys(deps.db, d.id);
          return {
            id: d.id,
            name: d.name,
            status: !keys ? 'none' : keys.approvedAt ? 'approved' : 'pending',
            fingerprint: keys ? keyFingerprint(keys) : null,
            registeredAt: keys?.registeredAt ?? null,
            approvedAt: keys?.approvedAt ?? null,
            approvedBy: keys?.approvedBy ?? null,
            grants: getGrants(deps.db, d.id),
          };
        }),
        // what can be granted: exposed entities a car tile can run
        candidates: [...policy.allowed].filter((id) => carActionFor(id, policy) !== null).sort(),
        rules: GATE_RULES,
      };
    });

    scope.post<{ Params: { id: string }; Body: { grants?: unknown; fingerprint?: unknown; stepUp?: unknown } }>('/api/apps/car/devices/:id/gates', async (req, reply) => {
      const id = Number(req.params.id);
      const device = Number.isInteger(id) ? deviceRow(deps.db, id) : undefined;
      if (!device) return reply.code(404).send({ error: 'not_found' });
      const keys = getKeys(deps.db, id);
      if (!keys) return reply.code(409).send({ error: 'no_keys' });
      // The admin confirms the fingerprint the phone shows: approves exactly these keys.
      if (req.body?.fingerprint !== keyFingerprint(keys)) return reply.code(409).send({ error: 'fingerprint_mismatch' });
      const raw = req.body?.grants;
      if (!Array.isArray(raw) || raw.length === 0 || raw.length > 20) return reply.code(400).send({ error: 'invalid_grants' });
      const policy = await deps.policy();
      const grants: GateGrant[] = [];
      for (const g of raw as { entityId?: unknown; rule?: unknown }[]) {
        const entityId = typeof g?.entityId === 'string' ? g.entityId : '';
        const rule = g?.rule as GateRule;
        if (!policy.allowed.has(entityId) || !carActionFor(entityId, policy) || !GATE_RULES.includes(rule) || grants.some((x) => x.entityId === entityId)) {
          return reply.code(400).send({ error: 'invalid_grants', entityId });
        }
        grants.push({ entityId, rule });
      }
      if (deps.stepUp) {
        const gate = await deps.stepUp.check(req.user!.email, gateStepUpBinding(id), req.body?.stepUp);
        if (!gate.ok) return reply.code(gate.status).send({ error: gate.code });
      }
      approve(deps.db, id, grants, req.user!.email, deps.now());
      audit(deps.db, {
        email: req.user!.email,
        app: 'car',
        action: 'grant_car_gates',
        target: `device:${id}`,
        result: grants.map((g) => `${g.entityId}=${g.rule}`).join(', ').slice(0, 500),
        ip: header(req, 'x-portal-client-ip'),
      });
      deps.notifier.notice?.(`Telefonam "${device.name}" atļauti vārti no Android Auto: ${grants.length}.`);
      return { grants: getGrants(deps.db, id), approvedAt: getKeys(deps.db, id)?.approvedAt ?? null };
    });

    scope.post<{ Params: { id: string } }>('/api/apps/car/devices/:id/gates/delete', async (req, reply) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || !deviceRow(deps.db, id)) return reply.code(404).send({ error: 'not_found' });
      const changed = revokeGates(deps.db, id);
      audit(deps.db, { email: req.user!.email, app: 'car', action: 'revoke_car_gates', target: `device:${id}`, result: changed ? 'ok' : 'nothing', ip: header(req, 'x-portal-client-ip') });
      return { ok: true };
    });
  });
}
