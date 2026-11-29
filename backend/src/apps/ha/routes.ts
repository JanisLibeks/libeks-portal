import type { FastifyInstance } from 'fastify';
import type { HaApi, HaState } from '../../ha/client.js';

/** Attributes the frontend may see; everything else is dropped. */
const ALLOWED_ATTRIBUTES = [
  'brightness',
  'current_position',
  'current_temperature',
  'temperature',
  'hvac_action',
  'unit_of_measurement',
  'device_class',
] as const;

export function toPublicEntity(s: HaState) {
  const attributes: Record<string, unknown> = {};
  for (const key of ALLOWED_ATTRIBUTES) {
    if (key in s.attributes) attributes[key] = s.attributes[key];
  }
  const friendly = s.attributes['friendly_name'];
  return {
    entityId: s.entity_id,
    domain: s.entity_id.split('.')[0] ?? '',
    name: typeof friendly === 'string' ? friendly : s.entity_id,
    state: s.state,
    attributes,
    lastChanged: s.last_changed,
  };
}

/** Whitelisted IDs that don't exist in Home Assistant (typos, display names instead of IDs …). */
export function missingEntities(whitelist: string[], states: HaState[]): string[] {
  const existing = new Set(states.map((s) => s.entity_id));
  return whitelist.filter((id) => !existing.has(id));
}

export function registerHaRoutes(app: FastifyInstance, deps: { ha: HaApi; whitelist: string[] }) {
  const allowed = new Set(deps.whitelist);
  const warned = new Set<string>();

  app.get('/api/apps/ha/entities', async (req) => {
    const states = await deps.ha.getStates();
    // Warn once per unknown ID so configuration mistakes are visible in the app log
    const missing = missingEntities(deps.whitelist, states).filter((id) => !warned.has(id));
    if (missing.length > 0) {
      missing.forEach((id) => warned.add(id));
      req.log.warn({ missing }, 'ha_entities contains IDs not found in Home Assistant (use the Entity ID, e.g. light.kitchen)');
    }
    return {
      entities: states.filter((s) => allowed.has(s.entity_id)).map(toPublicEntity),
    };
  });
}
