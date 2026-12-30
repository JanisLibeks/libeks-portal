export interface AppManifest {
  id: string;
  name: string;
  description: string;
  icon: string;
  path: string;
}

export interface Me {
  email: string;
  displayName: string | null;
  isAdmin: boolean;
  isGuest?: boolean;
  isKiosk?: boolean;
  validUntil?: string;
  apps: AppManifest[];
  remote?: RemoteAccess;
}

export interface RemoteAccess {
  enabled: boolean;
  atHome: boolean;
  canTurnOff: boolean;
  canTurnOn: boolean;
  ip?: string;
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
  | 'set_temperature'
  | 'press';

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
    entity_id?: string[];
    message?: string;
    start_time?: string;
    all_day?: boolean;
  };
  lastChanged: string;
  controls: HaAction[];
  requiresConfirm: boolean;
  requiresStepUp: boolean;
  secure?: boolean;
  area?: string;
  aliases?: string[];
}

export interface HaEntitiesResponse {
  remoteEnabled?: boolean;
  entities: HaEntity[];
}

export interface HaActionRequest {
  entityId: string;
  action: HaAction;
  value?: number;
  confirm?: boolean;
  stepUp?: unknown;
  source?: 'balss';
}

export interface HaActionResponse {
  entity: HaEntity;
}

export interface FingerprintDevice {
  id: string;
  deviceName: string;
  createdAt: string;
  lastUsedAt: string | null;
}
export interface HaActionPending {
  approvalId: string;
  status: 'pending';
  expiresAt: string;
}

export type HaActionResult = HaActionResponse | HaActionPending;

export const isPending = (r: HaActionResult): r is HaActionPending => 'approvalId' in r;

export type ApprovalStatus = 'pending' | 'approved' | 'denied' | 'expired' | 'failed';
