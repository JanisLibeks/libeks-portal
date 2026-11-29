export interface HaState {
  entity_id: string;
  state: string;
  attributes: Record<string, unknown>;
  last_changed: string;
}

export type HaStatus = 'ok' | 'unreachable' | 'not_configured';

export interface HaApi {
  ping(): Promise<HaStatus>;
  getStates(): Promise<HaState[]>;
}

export class HaUnavailableError extends Error {}

/** Minimal Home Assistant REST client. Inside the add-on it talks to http://supervisor/core. */
export class HaClient implements HaApi {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string | undefined,
  ) {}

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    if (!this.token) throw new HaUnavailableError('HA token not configured');
    let res: Response;
    try {
      res = await fetch(this.baseUrl + path, {
        ...init,
        headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(5000),
      });
    } catch (err) {
      throw new HaUnavailableError(`HA request failed: ${(err as Error).message}`);
    }
    if (!res.ok) throw new HaUnavailableError(`HA responded ${res.status}`);
    return (await res.json()) as T;
  }

  async ping(): Promise<HaStatus> {
    if (!this.token) return 'not_configured';
    try {
      await this.request('/api/');
      return 'ok';
    } catch {
      return 'unreachable';
    }
  }

  getStates(): Promise<HaState[]> {
    return this.request<HaState[]>('/api/states');
  }
}
