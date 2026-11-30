import type { HaState } from '../../ha/client.js';
import { domainOf } from './actions.js';
import type { LabelMembers, LabelSource } from './labels.js';

/** Covers of these device classes are always "secure" (gates, garage doors, doors). */
const SECURE_DEVICE_CLASSES = new Set(['gate', 'garage', 'door']);

export interface EntityPolicy {
  /** Entities the portal shows at all. */
  allowed: ReadonlySet<string>;
  /** Entities that need an explicit "are you sure?". */
  confirm: ReadonlySet<string>;
  /** Entities that need a step-up (fingerprint); until that exists they need confirmation. */
  secure: ReadonlySet<string>;
}

export interface PolicyConfig {
  whitelist: string[];
  confirmEntities?: string[];
  secureEntities?: string[];
  labels?: { visible?: string; confirm?: string; secure?: string };
}

const members = (m: LabelMembers, label: string | undefined) => (label ? [...(m.get(label) ?? [])] : []);

/**
 * allowed = whitelist ∪ visible-label ∪ confirm-label ∪ secure-label
 * confirm = confirmEntities ∪ confirm-label
 * secure  = secureEntities ∪ secure-label   (gate/garage/door covers are added per state, see isSecure)
 */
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

/**
 * "Are you sure?" dialog. Secure entities need it too only when no fingerprint step-up is
 * available (`secureNeedsConfirm`); with step-up the fingerprint replaces the dialog.
 */
export function needsConfirm(state: HaState, policy: EntityPolicy, secureNeedsConfirm = true): boolean {
  return policy.confirm.has(state.entity_id) || (secureNeedsConfirm && isSecure(state, policy));
}

export function policyProvider(cfg: PolicyConfig, labels: LabelSource): () => Promise<EntityPolicy> {
  return async () => buildPolicy(cfg, await labels.members());
}
