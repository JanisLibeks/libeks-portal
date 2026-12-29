import { readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadSettings } from './settings.js';
import { openDb, ensureAdmins } from './db.js';
import { AccessVerifier } from './auth/access.js';
import { HaClient } from './ha/client.js';
import { HaWsClient, wsUrlFor } from './ha/ws.js';
import { buildApp } from './app.js';
import { HomeNetwork, homeIpv6Networks } from './remote.js';
import { MIN_KIOSK_KEY } from './kiosk.js';
import { CloudflareAccessSync, cloudflareConfigured } from './guests/cloudflare.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
const settings = loadSettings();

mkdirSync(settings.dataDir, { recursive: true });
const db = openDb(join(settings.dataDir, 'portal.db'));
ensureAdmins(db, settings.adminEmails);

const verifier = settings.access ? AccessVerifier.remote(settings.access) : null;

// Live state changes over HA's WebSocket API (started after the app exists so it can log)
const haWs = settings.haToken
  ? new HaWsClient({
      url: wsUrlFor(settings.haUrl),
      token: settings.haToken,
      log: { info: (m) => app.log.info(m), warn: (m) => app.log.warn(m) },
    })
  : undefined;

const deps = {
  db,
  verifier,
  devIdentityEmail: settings.devIdentityEmail,
  ha: new HaClient(settings.haUrl, settings.haToken),
  haEntities: settings.haEntities,
  haConfirmEntities: settings.haConfirmEntities,
  haSecureEntities: settings.haSecureEntities,
  labels: settings.labels,
  killSwitchEntity: settings.killSwitchEntity,
  notifyService: settings.notifyService,
  notifyOn: settings.notifyOn,
  notifyFrom: settings.notifyFrom,
  carGateRadiusM: settings.carGateRadiusM,
  haEvents: haWs,
  webauthn: settings.webauthn,
  accessSync: cloudflareConfigured({
    apiToken: settings.cloudflare.apiToken,
    accountId: settings.cloudflare.accountId,
    groupId: settings.cloudflare.guestGroupId,
  })
    ? new CloudflareAccessSync({
        apiToken: settings.cloudflare.apiToken,
        accountId: settings.cloudflare.accountId,
        groupId: settings.cloudflare.guestGroupId,
      })
    : undefined,
  portalUrl: settings.portalUrl,
  budget: settings.budget,
  mcpAud: settings.mcpAud,
  docsGithub: settings.docsGithub,
  plansGithub: settings.plansGithub,
  foto: { ...settings.foto, cloudflare: { apiToken: settings.cloudflare.apiToken, accountId: settings.cloudflare.accountId }, watch: true },
  version: pkg.version,
  logger: true,
};
// Home network = the public IP the Pi itself has (+ home_networks): there remote access can be switched on again.
const homeNetwork = new HomeNetwork(settings.homeNetworks, fetch, { warn: (o, m) => app.log.warn(o, m), info: (o, m) => app.log.info(o, m) }, async () =>
  haWs?.command ? homeIpv6Networks(await haWs.command({ type: 'network' })) : [],
);
const app = buildApp({ ...deps, homeNetwork, guestSweep: true });

// Wall display on the home network: same frontend + HA API on a second port, without Cloudflare Access.
const kioskEnabled = settings.kiosk.key.length >= MIN_KIOSK_KEY;
const kioskApp = kioskEnabled
  ? buildApp({ ...deps, kiosk: { key: settings.kiosk.key, staticDir: settings.kiosk.staticDir } })
  : null;
if (settings.kiosk.key && !kioskEnabled) app.log.warn(`kiosk_key is shorter than ${MIN_KIOSK_KEY} characters - wall display port disabled`);

if (!verifier) {
  app.log.warn(
    settings.devIdentityEmail
      ? `DEV MODE: Access disabled, every request is ${settings.devIdentityEmail}`
      : 'Cloudflare Access not configured (access_* options) - all requests will be rejected',
  );
}
if (settings.adminEmails.length === 0) app.log.warn('No admin_emails configured - nobody can use the portal yet');
app.log.info(
  {
    haEntities: settings.haEntities.length,
    labels: settings.labels,
    killSwitch: settings.killSwitchEntity || null,
    notify: settings.notifyService || 'persistent_notification',
    notifyOn: settings.notifyOn,
    notifyFrom: settings.notifyFrom,
    budget: settings.budget.sharedKey ? settings.budget.url : 'off (no budget_shared_key)',
    mcp: settings.mcpAud ? (settings.budget.sharedKey ? 'on (car + budget tools)' : 'on (car tools)') : 'off (no access_mcp_aud)',
    docsSync: settings.docsGithub.repo && settings.docsGithub.token ? `GitHub ${settings.docsGithub.repo}` : 'off (upload only)',
    plans: settings.plansGithub.repo && settings.plansGithub.token ? `GitHub ${settings.plansGithub.repo}` : 'off (no plans_github_repo)',
    guestAccessSync: Boolean(settings.cloudflare.apiToken && settings.cloudflare.accountId && settings.cloudflare.guestGroupId),
  },
  'Home Assistant settings',
);

haWs?.start();
homeNetwork.start();

const shutdown = async () => {
  haWs?.stop();
  homeNetwork.stop();
  await app.close();
  await kioskApp?.close();
  db.close();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

await app.listen({ host: '0.0.0.0', port: settings.port });
if (kioskApp) await kioskApp.listen({ host: '0.0.0.0', port: settings.kiosk.port });
