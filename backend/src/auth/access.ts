import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import type { AccessSettings } from '../settings.js';

export interface Identity {
  email: string;
}

export class AccessVerifier {
  constructor(
    private readonly keys: JWTVerifyGetKey,
    private readonly issuer: string,
    private readonly portalAud: string,
    private readonly apiAud: string,
  ) {}

  static remote(s: AccessSettings): AccessVerifier {
    const jwks = createRemoteJWKSet(new URL(`${s.teamDomain}/cdn-cgi/access/certs`));
    return new AccessVerifier(jwks, s.teamDomain, s.portalAud, s.apiAud);
  }

  async verifyService(token: string | undefined): Promise<void> {
    if (!token) throw new Error('missing service token');
    await jwtVerify(token, this.keys, { issuer: this.issuer, audience: this.apiAud, algorithms: ['RS256'] });
  }

  async verifyUserFor(token: string | undefined, audience: string): Promise<Identity> {
    if (!token) throw new Error('missing token');
    if (!audience) throw new Error('audience not configured');
    const { payload } = await jwtVerify(token, this.keys, { issuer: this.issuer, audience, algorithms: ['RS256'] });
    const email = payload['email'];
    if (typeof email !== 'string' || !email.includes('@')) throw new Error('token has no email');
    return { email: email.toLowerCase() };
  }

  async verifyUser(token: string | undefined): Promise<Identity> {
    if (!token) throw new Error('missing user token');
    const { payload } = await jwtVerify(token, this.keys, {
      issuer: this.issuer,
      audience: this.portalAud,
      algorithms: ['RS256'],
    });
    const email = payload['email'];
    if (typeof email !== 'string' || !email.includes('@')) throw new Error('token has no email');
    return { email: email.toLowerCase() };
  }
}
