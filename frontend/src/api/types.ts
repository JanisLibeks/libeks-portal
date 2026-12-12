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
  /** null until the user sets it (POST /api/me) */
  displayName: string | null;
  isAdmin: boolean;
  /** time-limited guest (see /admin → Viesi) */
  isGuest?: boolean;
  /** the wall display on the home network (no account, admin or logout) */
  isKiosk?: boolean;
  /** guests only: ISO end of access */
  validUntil?: string;
  apps: AppManifest[];
  /** remote access switch (absent on the wall display) */
  remote?: RemoteAccess;
}

/** Remote access switch: off = nothing works from outside the home network. */
export interface RemoteAccess {
  enabled: boolean;
  /** this device is on the home network (there everything keeps working) */
  atHome: boolean;
  /** admins: off from anywhere */
  canTurnOff: boolean;
  /** admins: on again only from the home network */
  canTurnOn: boolean;
  /** admins: the address the portal sees for this device (why a phone may not count as home) */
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
    /** cover groups: member entity IDs */
    entity_id?: string[];
    /** calendars: the next event */
    message?: string;
    start_time?: string;
    all_day?: boolean;
  };
  lastChanged: string;
  /** Actions this user may perform (empty = read-only). */
  controls: HaAction[];
  /** UI must ask for confirmation and send `confirm: true`. */
  requiresConfirm: boolean;
  /** Secure device (gate, garage …): every action needs a fingerprint step-up (`stepUp`). */
  requiresStepUp: boolean;
  /** Gate / garage / door (also for guests, who get approvals instead of a fingerprint). */
  secure?: boolean;
  /** Home Assistant area (room), if set. */
  area?: string;
  /** Home Assistant aliases (voice commands match them too), if any. */
  aliases?: string[];
}

export interface HaEntitiesResponse {
  /** false when the HA kill switch is off: everything is read-only. Missing = true. */
  remoteEnabled?: boolean;
  entities: HaEntity[];
}

export interface HaActionRequest {
  entityId: string;
  action: HaAction;
  value?: number;
  confirm?: boolean;
  /** WebAuthn authentication response (fingerprint), required for `requiresStepUp` entities */
  stepUp?: unknown;
  /** audit only: the action came from a voice command */
  source?: 'balss';
}

export interface HaActionResponse {
  entity: HaEntity;
}

/** A phone registered for fingerprint step-up (GET /api/webauthn/credentials). */
export interface FingerprintDevice {
  id: string;
  deviceName: string;
  createdAt: string;
  lastUsedAt: string | null;
}
/** 202 for guests on secure devices: the admin must approve first. */
export interface HaActionPending {
  approvalId: string;
  status: 'pending';
  expiresAt: string;
}

export type HaActionResult = HaActionResponse | HaActionPending;

export const isPending = (r: HaActionResult): r is HaActionPending => 'approvalId' in r;

export type ApprovalStatus = 'pending' | 'approved' | 'denied' | 'expired' | 'failed';
