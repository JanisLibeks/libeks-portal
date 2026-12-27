/**
 * Access groups need at least one include rule. The photo app's policy is Service Auth, which refuses
 * groups with identity rules (email, email domain), so the empty-group placeholder is an IP rule for a
 * reserved documentation address (TEST-NET-1) that never reaches Cloudflare.
 */
export const NO_DEVICE_RULE = { ip: { ip: '192.0.2.1/32' } } as const;

/**
 * Cloudflare Access service tokens = the phones that may reach the photo hostname. One token per phone; the
 * phone's Immich app sends it as CF-Access-Client-Id / CF-Access-Client-Secret headers. Optionally the token
 * ids are kept as the include list of an Access group (the photo app's Service Auth policy includes that group),
 * so a new phone works without editing the policy.
 *
 * Needs an API token with "Access: Service Tokens - Edit" (+ "Access: ... Groups - Edit" for the group).
 * The API token and the client secrets are never logged or put into error messages.
 */

export interface ServiceToken {
  id: string;
  name: string;
  client_id: string;
  expires_at?: string | null;
  last_seen_at?: string | null;
}

export interface CreatedToken extends ServiceToken {
  client_secret: string;
}

export interface FotoTokenApi {
  create(name: string): Promise<CreatedToken>;
  remove(id: string): Promise<void>;
  list(): Promise<ServiceToken[]>;
  /** '' group = no group sync */
  setGroupTokens(tokenIds: string[]): Promise<void>;
  readonly groupSync: boolean;
}

export class TokenApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

interface CfResponse<T> {
  success?: boolean;
  result?: T;
  errors?: { code?: number; message?: string }[];
}

export class CloudflareServiceTokens implements FotoTokenApi {
  private readonly apiToken: string;
  private readonly accountId: string;
  private readonly groupId: string;
  private readonly fetchImpl: typeof fetch;

  constructor(cfg: { apiToken: string; accountId: string; groupId: string }, fetchImpl: typeof fetch = fetch) {
    this.apiToken = cfg.apiToken;
    this.accountId = cfg.accountId;
    this.groupId = cfg.groupId;
    this.fetchImpl = fetchImpl;
  }

  get groupSync(): boolean {
    return this.groupId !== '';
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T | undefined> {
    const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(this.accountId)}${path}`;
    const res = await this.fetchImpl(url, {
      method,
      headers: { authorization: `Bearer ${this.apiToken}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    const json = (await res.json().catch(() => ({}))) as CfResponse<T>;
    if (!res.ok || json.success === false) {
      // 403 / code 10000 = the API token lacks the permission
      throw new TokenApiError(`Cloudflare API ${method} ${path.replace(/[0-9a-f-]{32,36}/g, '<id>')} failed (${res.status})`, res.status);
    }
    return json.result;
  }

  async create(name: string): Promise<CreatedToken> {
    // 1 year; Cloudflare emails before it expires. Re-add the phone then (or extend it in the dashboard).
    const r = await this.call<CreatedToken>('POST', '/access/service_tokens', { name, duration: '8760h' });
    if (!r?.id || !r.client_id || !r.client_secret) throw new TokenApiError('Cloudflare API: token without id/secret', 502);
    return r;
  }

  async remove(id: string): Promise<void> {
    try {
      await this.call('DELETE', `/access/service_tokens/${encodeURIComponent(id)}`);
    } catch (err) {
      if (err instanceof TokenApiError && err.status === 404) return; // already gone
      throw err;
    }
  }

  async list(): Promise<ServiceToken[]> {
    return (await this.call<ServiceToken[]>('GET', '/access/service_tokens?per_page=100')) ?? [];
  }

  async setGroupTokens(tokenIds: string[]): Promise<void> {
    if (!this.groupId) return;
    const path = `/access/groups/${encodeURIComponent(this.groupId)}`;
    const current = await this.call<{ name?: string; exclude?: unknown[]; require?: unknown[] }>('GET', path);
    const unique = [...new Set(tokenIds)].sort();
    await this.call('PUT', path, {
      name: current?.name ?? 'Foto ierīces',
      include: unique.length ? unique.map((token_id) => ({ service_token: { token_id } })) : [NO_DEVICE_RULE],
      exclude: current?.exclude ?? [],
      require: current?.require ?? [],
    });
  }
}
