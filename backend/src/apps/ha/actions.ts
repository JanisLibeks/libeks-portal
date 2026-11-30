export type ActionName =
  | 'turn_on'
  | 'turn_off'
  | 'toggle'
  | 'set_brightness'
  | 'open'
  | 'close'
  | 'stop'
  | 'set_position'
  | 'set_temperature'
  | 'press';

const ON_OFF: ActionName[] = ['turn_on', 'turn_off', 'toggle'];

/** What the portal allows per Home Assistant domain. Anything else is read-only. */
const DOMAIN_ACTIONS: Record<string, ActionName[]> = {
  light: [...ON_OFF, 'set_brightness'],
  switch: ON_OFF,
  input_boolean: ON_OFF,
  fan: ON_OFF,
  cover: ['open', 'close', 'stop', 'set_position'],
  climate: ['set_temperature'],
  // e.g. a script that calls rest_command.open_village_gate (Ciemata gate)
  script: ['turn_on'],
  button: ['press'],
};

export const domainOf = (entityId: string) => entityId.split('.')[0] ?? '';

export function controlsFor(entityId: string): ActionName[] {
  return DOMAIN_ACTIONS[domainOf(entityId)] ?? [];
}

export class ActionError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

export interface ServiceCall {
  domain: string;
  service: string;
  data: Record<string, unknown>;
}

function intInRange(value: number | undefined, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new ActionError(400, 'invalid_action');
  }
  return value;
}

/** Validates an action and translates it into a Home Assistant service call. Throws ActionError(400). */
export function toServiceCall(entityId: string, action: string, value?: number): ServiceCall {
  const domain = domainOf(entityId);
  if (!(controlsFor(entityId) as string[]).includes(action)) throw new ActionError(400, 'invalid_action');
  const target = { entity_id: entityId };

  switch (action as ActionName) {
    case 'turn_on':
    case 'turn_off':
    case 'toggle':
      return { domain, service: action, data: target };
    case 'press':
      return { domain: 'button', service: 'press', data: target };
    case 'set_brightness':
      return { domain: 'light', service: 'turn_on', data: { ...target, brightness_pct: intInRange(value, 1, 100) } };
    case 'open':
      return { domain: 'cover', service: 'open_cover', data: target };
    case 'close':
      return { domain: 'cover', service: 'close_cover', data: target };
    case 'stop':
      return { domain: 'cover', service: 'stop_cover', data: target };
    case 'set_position':
      return { domain: 'cover', service: 'set_cover_position', data: { ...target, position: intInRange(value, 0, 100) } };
    case 'set_temperature': {
      if (typeof value !== 'number' || value < 5 || value > 30 || Math.round(value * 2) !== value * 2) {
        throw new ActionError(400, 'invalid_action');
      }
      return { domain: 'climate', service: 'set_temperature', data: { ...target, temperature: value } };
    }
  }
}

/** Simple sliding-window limiter: max `limit` events per `windowMs` per key. */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  allow(key: string, now = Date.now()): boolean {
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (recent.length >= this.limit) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(key, recent);
    return true;
  }
}
