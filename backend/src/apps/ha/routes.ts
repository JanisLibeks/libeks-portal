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

export function registerHaRoutes(app: FastifyInstance, deps: { ha: HaApi; whitelist: string[] }) {
  const allowed = new Set(deps.whitelist);

  app.get('/api/apps/ha/entities', async () => {
    const states = await deps.ha.getStates();
    return {
      entities: states.filter((s) => allowed.has(s.entity_id)).map(toPublicEntity),
    };
  });
}
