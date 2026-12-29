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
  /** Entities that need a step-up (fingerprint once that lands; confirmation until then). */
  haSecureEntities: string[];
  /** HA label names; their members are added to the whitelist / confirm / secure sets. */
  labels: { visible: string; confirm: string; secure: string };
  /** HA entity that switches remote control on/off ('' = no kill switch). */
  killSwitchEntity: string;
  /** extra home networks (IPs / CIDRs) besides the auto-detected public IP */
  homeNetworks: string[];
  /** e.g. 'notify.mobile_app_phone'; '' = HA persistent notification */
  notifyService: string;
  notifyOn: NotifyOn;
  /** Whose actions notify: guests only (default), everyone except admins, or everyone. */
  notifyFrom: NotifyFrom;
  /** Android Auto gates (apps/car/gates.ts): near-home radius around HA's zone.home, metres. */
  carGateRadiusM: number;
  /** WebAuthn relying party (passkeys are bound to this domain) and the page origin. */
  webauthn: { rpId: string; origin: string };
  /** Optional Cloudflare Access sync for guests ('' = off). */
  cloudflare: { apiToken: string; accountId: string; guestGroupId: string };
  /** Base URL for links in notifications. */
  portalUrl: string;
  /** Libeks Budget app proxied under /budget/ (HA internal network); key '' = off. */
  budget: { url: string; sharedKey: string };
  /** MCP server (car + budget tools): AUD of the Access app on the MCP hostname ('' = MCP off). */
  mcpAud: string;
  /** Shēmas pages from a private GitHub repo ("owner/name" + read-only token); repo "" = upload only. */
  docsGithub: { repo: string; token: string };
  /** Plāns house data + drawings from a private GitHub repo; repo "" = app off. Images cached in cacheDir. */
  plansGithub: { repo: string; token: string; cacheDir: string };
  /**
   * Libeks Foto (Immich on the home PC). immichUrl '' = not set up (the tile says so). Phones are Access service
   * tokens made with the cloudflare API token; accessGroupId '' = no group sync; pcMac '' = no Wake-on-LAN button.
   */
  foto: { immichUrl: string; apiKey: string; publicUrl: string; accessGroupId: string; pcMac: string };
  /** Local wall-display listener (home network only); key '' = off. */
  kiosk: { key: string; port: number; staticDir: string };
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
  ha_secure_entities?: string[];
  label_visible?: string;
  label_confirm?: string;
  label_secure?: string;
  kill_switch_entity?: string;
  home_networks?: string[];
  notify_service?: string;
  notify_on?: string;
  notify_from?: string;
  car_gate_radius_m?: number;
  webauthn_rp_id?: string;
  webauthn_origin?: string;
  cloudflare_api_token?: string;
  cloudflare_account_id?: string;
  access_guest_group_id?: string;
  portal_url?: string;
  kiosk_key?: string;
  budget_url?: string;
  budget_shared_key?: string;
  access_mcp_aud?: string;
  docs_github_repo?: string;
  docs_github_token?: string;
  plans_github_repo?: string;
  plans_github_token?: string;
  foto_immich_url?: string;
  foto_immich_api_key?: string;
  foto_public_url?: string;
  foto_access_group_id?: string;
  foto_pc_mac?: string;
}

export type NotifyOn = 'all' | 'secure' | 'none';
export type NotifyFrom = 'guests' | 'others' | 'everyone';

const cleanList = (xs: string[]) => xs.map((s) => s.trim()).filter(Boolean);

function pick(option: string | undefined, envValue: string | undefined, fallback: string): string {
  if (option !== undefined) return option.trim();
  if (envValue !== undefined) return envValue.trim();
  return fallback;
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
    haEntities: cleanList(o.ha_entities?.length ? o.ha_entities : list(env.HA_ENTITIES)),
    haConfirmEntities: cleanList(o.ha_confirm_entities?.length ? o.ha_confirm_entities : list(env.HA_CONFIRM_ENTITIES)),
    haSecureEntities: cleanList(o.ha_secure_entities?.length ? o.ha_secure_entities : list(env.HA_SECURE_ENTITIES)),
    labels: {
      visible: pick(o.label_visible, env.LABEL_VISIBLE, 'portal'),
      confirm: pick(o.label_confirm, env.LABEL_CONFIRM, 'portal-confirm'),
      secure: pick(o.label_secure, env.LABEL_SECURE, 'portal-secure'),
    },
    killSwitchEntity: pick(o.kill_switch_entity, env.KILL_SWITCH_ENTITY, 'input_boolean.portal_remote_access'),
    homeNetworks: cleanList(o.home_networks?.length ? o.home_networks : list(env.HOME_NETWORKS)),
    notifyService: pick(o.notify_service, env.NOTIFY_SERVICE, ''),
    notifyOn: parseNotifyOn(o.notify_on ?? env.NOTIFY_ON),
    notifyFrom: parseNotifyFrom(o.notify_from ?? env.NOTIFY_FROM),
    carGateRadiusM: radiusM(o.car_gate_radius_m ?? env.CAR_GATE_RADIUS_M),
    webauthn: {
      rpId: pick(o.webauthn_rp_id || undefined, env.WEBAUTHN_RP_ID, 'libeks.eu'),
      origin: pick(o.webauthn_origin || undefined, env.WEBAUTHN_ORIGIN, 'https://libeks.eu').replace(/\/+$/, ''),
    },
    cloudflare: {
      apiToken: pick(o.cloudflare_api_token, env.CLOUDFLARE_API_TOKEN, ''),
      accountId: pick(o.cloudflare_account_id, env.CLOUDFLARE_ACCOUNT_ID, ''),
      guestGroupId: pick(o.access_guest_group_id, env.ACCESS_GUEST_GROUP_ID, ''),
    },
    portalUrl: pick(o.portal_url, env.PORTAL_URL, 'https://libeks.eu') || 'https://libeks.eu',
    budget: {
      url: (pick(o.budget_url, env.BUDGET_URL, '') || defaultBudgetUrl(env.HOSTNAME)).replace(/\/+$/, ''),
      sharedKey: pick(o.budget_shared_key, env.BUDGET_SHARED_KEY, ''),
    },
    mcpAud: pick(o.access_mcp_aud, env.ACCESS_MCP_AUD, ''),
    docsGithub: {
      repo: pick(o.docs_github_repo, env.DOCS_GITHUB_REPO, '').trim(),
      token: pick(o.docs_github_token, env.DOCS_GITHUB_TOKEN, '').trim(),
    },
    plansGithub: {
      repo: pick(o.plans_github_repo, env.PLANS_GITHUB_REPO, '').trim(),
      token: pick(o.plans_github_token, env.PLANS_GITHUB_TOKEN, '').trim(),
      cacheDir: join(dataDir, 'plans'),
    },
    foto: {
      immichUrl: pick(o.foto_immich_url, env.FOTO_IMMICH_URL, '').replace(/\/+$/, ''),
      apiKey: pick(o.foto_immich_api_key, env.FOTO_IMMICH_API_KEY, ''),
      publicUrl: (pick(o.foto_public_url, env.FOTO_PUBLIC_URL, '') || 'https://photos.libeks.eu').replace(/\/+$/, ''),
      accessGroupId: pick(o.foto_access_group_id, env.FOTO_ACCESS_GROUP_ID, ''),
      pcMac: pick(o.foto_pc_mac, env.FOTO_PC_MAC, ''),
    },
    kiosk: {
      key: pick(o.kiosk_key, env.KIOSK_KEY, ''),
      port: Number(env.KIOSK_PORT || 8100),
      staticDir: env.STATIC_DIR || '/app/www',
    },
    devIdentityEmail: env.NODE_ENV === 'production' ? undefined : env.DEV_IDENTITY_EMAIL?.toLowerCase(),
  };
}

export const DEFAULT_BUDGET_URL = 'http://libeks-budget:8787';

/**
 * Apps from the same HA repository share the hostname prefix `<repo hash>-`: this app runs as
 * `<hash>-libeks-portal`, so the budget app is `<hash>-libeks-budget`. Otherwise the default.
 */
export function defaultBudgetUrl(hostname: string | undefined): string {
  const m = /^([0-9a-f]{8})-libeks-portal$/.exec(hostname ?? '');
  return m ? `http://${m[1]}-libeks-budget:8787` : DEFAULT_BUDGET_URL;
}

export function parseNotifyOn(v: string | undefined): NotifyOn {
  return v === 'secure' || v === 'none' ? v : 'all';
}

export function parseNotifyFrom(v: string | undefined): NotifyFrom {
  return v === 'others' || v === 'everyone' ? v : 'guests';
}

export function normalizeTeamDomain(team: string): string {
  const url = team.startsWith('http') ? team : `https://${team}`;
  return url.replace(/\/+$/, '');
}

/** 50–5000 m; anything else (or empty) = 500 m. */
function radiusM(v: unknown): number {
  const n = Number(v);
  return Number.isInteger(n) && n >= 50 && n <= 5000 ? n : 500;
}
