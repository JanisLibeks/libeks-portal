import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface AccessSettings {
  /** e.g. https://<team>.cloudflareaccess.com */
  teamDomain: string;
  /** AUD tag of the Access application protecting libeks.eu (user logins) */
  portalAud: string;
  /** AUD tag of the Access application protecting api.libeks.eu (service token) */
  apiAud: string;
}

export interface Settings {
  port: number;
  dataDir: string;
  access: AccessSettings | null;
  adminEmails: string[];
  haUrl: string;
  haToken: string | undefined;
  haEntities: string[];
  haConfirmEntities: string[];
  /** Local development only: skip Access and act as this email. Ignored when NODE_ENV=production. */
  devIdentityEmail: string | undefined;
}

interface AddonOptions {
  access_team_domain?: string;
  access_portal_aud?: string;
  access_api_aud?: string;
  admin_emails?: string[];
  ha_entities?: string[];
  ha_confirm_entities?: string[];
}

const list = (s: string | undefined) =>
  (s ?? '').split(',').map((x) => x.trim()).filter(Boolean);

export function loadSettings(env: NodeJS.ProcessEnv = process.env): Settings {
  const dataDir = env.DATA_DIR || '/data';
  // HA Supervisor writes the add-on options here
  const optionsPath = join(dataDir, 'options.json');
  const o: AddonOptions = existsSync(optionsPath)
    ? (JSON.parse(readFileSync(optionsPath, 'utf8')) as AddonOptions)
    : {};

  const team = o.access_team_domain || env.ACCESS_TEAM_DOMAIN;
  const portalAud = o.access_portal_aud || env.ACCESS_PORTAL_AUD;
  const apiAud = o.access_api_aud || env.ACCESS_API_AUD;
  const supervisorToken = env.SUPERVISOR_TOKEN;

  return {
    port: Number(env.PORT || 8099),
    dataDir,
    access:
      team && portalAud && apiAud
        ? { teamDomain: normalizeTeamDomain(team), portalAud, apiAud }
        : null,
    adminEmails: (o.admin_emails?.length ? o.admin_emails : list(env.ADMIN_EMAILS))
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
    haUrl: supervisorToken ? 'http://supervisor/core' : env.HA_URL || 'http://homeassistant.local:8123',
    haToken: supervisorToken || env.HA_TOKEN,
    haEntities: (o.ha_entities?.length ? o.ha_entities : list(env.HA_ENTITIES)).map((s) => s.trim()).filter(Boolean),
    haConfirmEntities: (o.ha_confirm_entities?.length ? o.ha_confirm_entities : list(env.HA_CONFIRM_ENTITIES))
      .map((s) => s.trim())
      .filter(Boolean),
    devIdentityEmail: env.NODE_ENV === 'production' ? undefined : env.DEV_IDENTITY_EMAIL?.toLowerCase(),
  };
}

export function normalizeTeamDomain(team: string): string {
  const url = team.startsWith('http') ? team : `https://${team}`;
  return url.replace(/\/+$/, '');
}
