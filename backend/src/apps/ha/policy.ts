import type { HaState } from '../../ha/client.js';
import { domainOf } from './actions.js';
import type { LabelMembers, LabelSource } from './labels.js';

const SECURE_DEVICE_CLASSES = new Set(['gate', 'garage', 'door']);

export interface EntityPolicy {
  allowed: ReadonlySet<string>;
  confirm: ReadonlySet<string>;
  secure: ReadonlySet<string>;
}

export interface PolicyConfig {
  whitelist: string[];
  confirmEntities?: string[];
  secureEntities?: string[];
  labels?: { visible?: string; confirm?: string; secure?: string };
}

const members = (m: LabelMembers, label: string | undefined) => (label ? [...(m.get(label) ?? [])] : []);

export function buildPolicy(cfg: PolicyConfig, labels: LabelMembers): EntityPolicy {
  const visible = members(labels, cfg.labels?.visible);
  const confirmL = members(labels, cfg.labels?.confirm);
  const secureL = members(labels, cfg.labels?.secure);
  return {
    allowed: new Set([...cfg.whitelist, ...visible, ...confirmL, ...secureL]),
    confirm: new Set([...(cfg.confirmEntities ?? []), ...confirmL]),
    secure: new Set([...(cfg.secureEntities ?? []), ...secureL]),
  };
}

export function isSecure(state: HaState, policy: EntityPolicy): boolean {
  if (policy.secure.has(state.entity_id)) return true;
  const deviceClass = state.attributes['device_class'];
  return domainOf(state.entity_id) === 'cover' && typeof deviceClass === 'string' && SECURE_DEVICE_CLASSES.has(deviceClass);
}

export function needsConfirm(state: HaState, policy: EntityPolicy, secureNeedsConfirm = true): boolean {
  return policy.confirm.has(state.entity_id) || (secureNeedsConfirm && isSecure(state, policy));
}

export function policyProvider(cfg: PolicyConfig, labels: LabelSource): () => Promise<EntityPolicy> {
  return async () => buildPolicy(cfg, await labels.members());
}
