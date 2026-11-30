/**
 * Optional Cloudflare Access sync: keeps an Access group's include list equal to the active guest
 * emails, and revokes Access sessions of guests whose access ended. No-op when not configured.
 * The API token is never logged or put into error messages.
 */
export interface AccessSync {
  readonly enabled: boolean;
  setGroupEmails(emails: string[]): Promise<void>;
  revokeUser(email: string): Promise<void>;
}

export const NO_SYNC: AccessSync = {
  enabled: false,
  setGroupEmails: async () => {},
  revokeUser: async () => {},
};

/** Access groups need at least one include rule; this one matches nobody. */
export const NOBODY_RULE = { email_domain: { domain: 'nobody.invalid' } } as const;

export function groupInclude(emails: string[]): unknown[] {
  const unique = [...new Set(emails.map((e) => e.toLowerCase()))].sort();
  return unique.length > 0 ? unique.map((email) => ({ email: { email } })) : [NOBODY_RULE];
}

export interface CloudflareConfig {
  apiToken: string;
  accountId: string;
  groupId: string;
}

export const cloudflareConfigured = (c: Partial<CloudflareConfig>): c is CloudflareConfig =>
  Boolean(c.apiToken && c.accountId && c.groupId);

interface CfResponse {
  success?: boolean;
  result?: { name?: string; exclude?: unknown[]; require?: unknown[] };
}

export class CloudflareAccessSync implements AccessSync {
  readonly enabled = true;

  constructor(
    private readonly cfg: CloudflareConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async call(method: string, path: string, body?: unknown): Promise<CfResponse> {
    const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(this.cfg.accountId)}${path}`;
    const res = await this.fetchImpl(url, {
      method,
      headers: { authorization: `Bearer ${this.cfg.apiToken}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    const json = (await res.json().catch(() => ({}))) as CfResponse;
    if (!res.ok || json.success === false) throw new Error(`Cloudflare API ${method} ${path} failed (${res.status})`);
    return json;
  }

  async setGroupEmails(emails: string[]): Promise<void> {
    const path = `/access/groups/${encodeURIComponent(this.cfg.groupId)}`;
    const current = await this.call('GET', path);
    await this.call('PUT', path, {
      name: current.result?.name ?? 'Viesi',
      include: groupInclude(emails),
      exclude: current.result?.exclude ?? [],
      require: current.result?.require ?? [],
    });
  }

  async revokeUser(email: string): Promise<void> {
    await this.call('POST', '/access/organizations/revoke_user', { email: email.toLowerCase() });
  }
}
