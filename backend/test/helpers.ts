import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey } from 'jose';
import { AccessVerifier } from '../src/auth/access.js';

export const TEAM = 'https://libeks-test.cloudflareaccess.com';
export const PORTAL_AUD = 'portal-aud';
export const API_AUD = 'api-aud';

export async function makeKeys() {
  const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
  const jwk = { ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'RS256' };
  const verifier = new AccessVerifier(createLocalJWKSet({ keys: [jwk] }), TEAM, PORTAL_AUD, API_AUD);
  return { privateKey, verifier };
}

export function sign(
  key: CryptoKey,
  opts: { aud: string; email?: string; iss?: string; exp?: string | number },
): Promise<string> {
  const payload: Record<string, unknown> = {};
  if (opts.email) payload['email'] = opts.email;
  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
    .setIssuer(opts.iss ?? TEAM)
    .setAudience(opts.aud)
    .setIssuedAt()
    .setExpirationTime(opts.exp ?? '5m')
    .sign(key);
}
