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
  /** null when the entity does not exist */
  getState(entityId: string): Promise<HaState | null>;
  /** Returns the states that changed during the call (as Home Assistant reports them). */
  callService(domain: string, service: string, data: Record<string, unknown>): Promise<HaState[]>;
  /** Renders a Jinja template in Home Assistant (POST /api/template) and returns the text. */
  renderTemplate(template: string): Promise<string>;
  /** Daily forecast of a weather entity (weather.get_forecasts); optional in fakes. */
  getForecast?(entityId: string): Promise<ForecastDay[]>;
}

export interface ForecastDay {
  datetime: string;
  condition?: string;
  temperature?: number;
  templow?: number;
}

export class HaUnavailableError extends Error {}

/** Minimal Home Assistant REST client. Inside the add-on it talks to http://supervisor/core. */
export class HaClient implements HaApi {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string | undefined,
  ) {}

  private async raw(path: string, init: RequestInit = {}): Promise<Response> {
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
    return res;
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    return (await (await this.raw(path, init)).json()) as T;
  }

  async renderTemplate(template: string): Promise<string> {
    const res = await this.raw('/api/template', { method: 'POST', body: JSON.stringify({ template }) });
    return res.text();
  }

  async getForecast(entityId: string): Promise<ForecastDay[]> {
    const res = await this.request<{ service_response?: Record<string, { forecast?: unknown[] }> }>(
      '/api/services/weather/get_forecasts?return_response',
      { method: 'POST', body: JSON.stringify({ entity_id: entityId, type: 'daily' }) },
    );
    const list = res.service_response?.[entityId]?.forecast ?? [];
    return list
      .filter((d): d is Record<string, unknown> => typeof d === 'object' && d !== null)
      .map((d) => ({
        datetime: String(d['datetime'] ?? ''),
        condition: typeof d['condition'] === 'string' ? d['condition'] : undefined,
        temperature: typeof d['temperature'] === 'number' ? d['temperature'] : undefined,
        templow: typeof d['templow'] === 'number' ? d['templow'] : undefined,
      }));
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

  async getState(entityId: string): Promise<HaState | null> {
    try {
      return await this.request<HaState>(`/api/states/${encodeURIComponent(entityId)}`);
    } catch (err) {
      if (err instanceof HaUnavailableError && err.message === 'HA responded 404') return null;
      throw err;
    }
  }

  callService(domain: string, service: string, data: Record<string, unknown>): Promise<HaState[]> {
    return this.request<HaState[]>(`/api/services/${encodeURIComponent(domain)}/${encodeURIComponent(service)}`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }
}
