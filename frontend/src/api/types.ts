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
}

export interface HaEntitiesResponse {
  entities: HaEntity[];
}
