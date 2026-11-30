import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type {
  AuthenticationResponseJSON,
  AuthenticatorTransport,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { RateLimiter } from '../apps/ha/actions.js';
import {
  addCredential,
  ChallengeStore,
  checkEnrollmentCode,
  cleanDeviceName,
  deleteEnrollmentCode,
  getCredential,
  listCredentials,
  newEnrollmentCode,
  stepUpKey,
  touchCredential,
  type StepUpBinding,
} from './webauthn-store.js';

// ---------- crypto boundary (real: @simplewebauthn/server; tests: a fake) ----------

export interface CredentialRef {
  id: string;
  transports?: string[];
}

export interface WebAuthnCrypto {
  registrationOptions(input: {
    rpId: string;
    rpName: string;
    userId: Uint8Array;
    userName: string;
    userDisplayName: string;
    exclude: CredentialRef[];
  }): Promise<PublicKeyCredentialCreationOptionsJSON>;
  verifyRegistration(input: {
    response: unknown;
    expectedChallenge: string;
    expectedOrigin: string;
    expectedRpId: string;
  }): Promise<{ verified: false } | { verified: true; credential: { id: string; publicKey: Uint8Array; counter: number; transports: string[] } }>;
  authenticationOptions(input: { rpId: string; allow: CredentialRef[] }): Promise<PublicKeyCredentialRequestOptionsJSON>;
  verifyAuthentication(input: {
    response: unknown;
    expectedChallenge: string;
    expectedOrigin: string;
    expectedRpId: string;
    credential: { id: string; publicKey: Uint8Array; counter: number; transports: string[] };
  }): Promise<{ verified: boolean; newCounter: number }>;
}

const asTransports = (t: string[]) => t as AuthenticatorTransport[];

export const simpleWebAuthn: WebAuthnCrypto = {
  registrationOptions: (i) =>
    generateRegistrationOptions({
      rpName: i.rpName,
      rpID: i.rpId,
      userID: new Uint8Array(i.userId),
      userName: i.userName,
      userDisplayName: i.userDisplayName,
      attestationType: 'none',
      excludeCredentials: i.exclude.map((c) => ({ id: c.id, transports: c.transports })),
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        residentKey: 'preferred',
        userVerification: 'required',
      },
      timeout: 60_000,
    }),
  verifyRegistration: async (i) => {
    const res = await verifyRegistrationResponse({
      response: i.response as RegistrationResponseJSON,
      expectedChallenge: i.expectedChallenge,
      expectedOrigin: i.expectedOrigin,
      expectedRPID: i.expectedRpId,
      requireUserVerification: true,
    });
    if (!res.verified) return { verified: false };
    const c = res.registrationInfo.credential;
    return {
      verified: true,
      credential: { id: c.id, publicKey: new Uint8Array(c.publicKey), counter: c.counter, transports: c.transports ?? [] },
    };
  },
  authenticationOptions: (i) =>
    generateAuthenticationOptions({
      rpID: i.rpId,
      allowCredentials: i.allow.map((c) => ({ id: c.id, transports: c.transports })),
      userVerification: 'required',
      timeout: 60_000,
    }),
  verifyAuthentication: async (i) => {
    const res = await verifyAuthenticationResponse({
      response: i.response as AuthenticationResponseJSON,
      expectedChallenge: i.expectedChallenge,
      expectedOrigin: i.expectedOrigin,
      expectedRPID: i.expectedRpId,
      credential: {
        id: i.credential.id,
        publicKey: new Uint8Array(i.credential.publicKey),
        counter: i.credential.counter,
        transports: asTransports(i.credential.transports),
      },
      requireUserVerification: true,
    });
    return { verified: res.verified, newCounter: res.authenticationInfo.newCounter };
  },
};

// ---------- service ----------

export type Result<T> = { ok: true; value: T } | { ok: false; status: number; code: string };
const fail = (status: number, code: string): { ok: false; status: number; code: string } => ({ ok: false, status, code });

/** What the HA action endpoint calls for secure entities. */
export interface StepUpGate {
  check(email: string, binding: StepUpBinding, response: unknown): Promise<{ ok: true } | { ok: false; status: number; code: string }>;
}

export interface WebAuthnConfig {
  rpId: string;
  origin: string;
  rpName?: string;
}

export interface WebAuthnDeps {
  db: DatabaseSync;
  crypto: WebAuthnCrypto;
  config: WebAuthnConfig;
  /** Shows the enrolment code inside Home Assistant (persistent notification). */
  showCode(code: string): Promise<void>;
  /** Optional heads-up (e.g. push to the owner's phone) when a phone is registered. */
  onRegistered?(email: string, deviceName: string): void;
  /** Clock for tests. */
  now?: () => number;
}

export const REGISTRATION_TTL_MS = 5 * 60_000;
export const STEPUP_TTL_MS = 60_000;

/** Stable, non-reversible WebAuthn user handle for an email. */
export const userHandle = (email: string) => new Uint8Array(createHash('sha256').update(`libeks:${email.toLowerCase()}`).digest().subarray(0, 16));

const credentialId = (response: unknown): string | undefined => {
  const id = (response as { id?: unknown } | null)?.id;
  return typeof id === 'string' && id.length > 0 && id.length <= 1024 ? id : undefined;
};

export class WebAuthnService implements StepUpGate {
  private readonly registrations = new ChallengeStore<undefined>(REGISTRATION_TTL_MS);
  private readonly stepUps = new ChallengeStore<undefined>(STEPUP_TTL_MS);
  /** max 3 new codes per user per hour (each code allows 5 guesses) */
  private readonly codeLimiter = new RateLimiter(3, 60 * 60_000);

  constructor(private readonly deps: WebAuthnDeps) {}

  private now() {
    return this.deps.now?.() ?? Date.now();
  }

  private get rpName() {
    return this.deps.config.rpName ?? 'Libeks';
  }

  credentials(email: string) {
    return listCredentials(this.deps.db, email).map((c) => ({
      id: c.id,
      deviceName: c.deviceName,
      createdAt: c.createdAt,
      lastUsedAt: c.lastUsedAt,
    }));
  }

  hasCredentials(email: string): boolean {
    return listCredentials(this.deps.db, email).length > 0;
  }

  /** Step 1: a 6-digit code appears in Home Assistant. */
  async startEnrollment(email: string): Promise<Result<undefined>> {
    if (!this.codeLimiter.allow(email, this.now())) return fail(429, 'rate_limited');
    const code = newEnrollmentCode(this.deps.db, email, this.now());
    await this.deps.showCode(code);
    return { ok: true, value: undefined };
  }

  /** Step 2: the code proves HA access → registration options for this phone. */
  async registrationOptions(email: string, displayName: string, code: unknown): Promise<Result<PublicKeyCredentialCreationOptionsJSON>> {
    const check = checkEnrollmentCode(this.deps.db, email, code, this.now());
    if (check === 'invalid') return fail(403, 'invalid_code');
    if (check === 'locked') return fail(429, 'too_many_attempts');
    if (check === 'expired') return fail(410, 'code_expired');
    const options = await this.deps.crypto.registrationOptions({
      rpId: this.deps.config.rpId,
      rpName: this.rpName,
      userId: userHandle(email),
      userName: email,
      userDisplayName: displayName,
      exclude: listCredentials(this.deps.db, email).map((c) => ({ id: c.id, transports: c.transports })),
    });
    this.registrations.put(`reg:${email.toLowerCase()}`, options.challenge, undefined, this.now());
    return { ok: true, value: options };
  }

  /** Step 3: store the phone's public key; the code is consumed. */
  async verifyRegistration(email: string, response: unknown, deviceName: unknown): Promise<Result<{ id: string; deviceName: string }>> {
    const pending = this.registrations.take(`reg:${email.toLowerCase()}`, this.now());
    if (!pending) return fail(409, 'registration_expired');
    let result;
    try {
      result = await this.deps.crypto.verifyRegistration({
        response,
        expectedChallenge: pending.challenge,
        expectedOrigin: this.deps.config.origin,
        expectedRpId: this.deps.config.rpId,
      });
    } catch {
      return fail(400, 'registration_failed');
    }
    if (!result.verified) return fail(400, 'registration_failed');
    const name = cleanDeviceName(deviceName);
    try {
      addCredential(this.deps.db, { ...result.credential, email, deviceName: name });
    } catch {
      return fail(409, 'already_registered');
    }
    deleteEnrollmentCode(this.deps.db, email);
    this.deps.onRegistered?.(email, name);
    return { ok: true, value: { id: result.credential.id, deviceName: name } };
  }

  /** Options for a fingerprint prompt, bound to exactly this action (60 s, single use). */
  async stepUpOptions(email: string, binding: StepUpBinding): Promise<Result<PublicKeyCredentialRequestOptionsJSON>> {
    const creds = listCredentials(this.deps.db, email);
    if (creds.length === 0) return fail(409, 'stepup_enrollment_required');
    const options = await this.deps.crypto.authenticationOptions({
      rpId: this.deps.config.rpId,
      allow: creds.map((c) => ({ id: c.id, transports: c.transports })),
    });
    this.stepUps.put(stepUpKey(email, binding), options.challenge, undefined, this.now());
    return { ok: true, value: options };
  }

  async check(email: string, binding: StepUpBinding, response: unknown): Promise<{ ok: true } | { ok: false; status: number; code: string }> {
    if (!this.hasCredentials(email)) return fail(409, 'stepup_enrollment_required');
    if (response === undefined || response === null) return fail(409, 'stepup_required');
    // Single use: the challenge is consumed even if verification fails.
    const pending = this.stepUps.take(stepUpKey(email, binding), this.now());
    if (!pending) return fail(403, 'stepup_failed');
    const id = credentialId(response);
    const cred = id ? getCredential(this.deps.db, email, id) : undefined;
    if (!cred) return fail(403, 'stepup_failed');
    try {
      const res = await this.deps.crypto.verifyAuthentication({
        response,
        expectedChallenge: pending.challenge,
        expectedOrigin: this.deps.config.origin,
        expectedRpId: this.deps.config.rpId,
        credential: { id: cred.id, publicKey: cred.publicKey, counter: cred.counter, transports: cred.transports },
      });
      if (!res.verified) return fail(403, 'stepup_failed');
      touchCredential(this.deps.db, cred.id, res.newCounter);
      return { ok: true };
    } catch {
      return fail(403, 'stepup_failed');
    }
  }
}
