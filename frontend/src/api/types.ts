// Mirrors docs/api.md

export interface AppManifest {
  id: string;
  name: string;
  description: string;
  icon: string;
  path: string;
}

export interface Me {
  email: string;
  isAdmin: boolean;
  apps: AppManifest[];
}

export type HaAction =
  | 'turn_on'
  | 'turn_off'
  | 'toggle'
  | 'set_brightness'
  | 'open'
  | 'close'
  | 'stop'
  | 'set_position'
  | 'set_temperature';

export interface HaEntity {
  entityId: string;
  domain: string;
  name: string;
  state: string;
  attributes: {
    brightness?: number;
    current_position?: number;
    current_temperature?: number;
    temperature?: number;
    hvac_action?: string;
    unit_of_measurement?: string;
    device_class?: string;
  };
  lastChanged: string;
  /** Actions this user may perform (empty = read-only). */
  controls: HaAction[];
  /** UI must ask for confirmation and send `confirm: true`. */
  requiresConfirm: boolean;
}

export interface HaEntitiesResponse {
  entities: HaEntity[];
}

export interface HaActionRequest {
  entityId: string;
  action: HaAction;
  value?: number;
  confirm?: boolean;
}

export interface HaActionResponse {
  entity: HaEntity;
}
