import { readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadSettings } from './settings.js';
import { openDb, ensureAdmins } from './db.js';
import { AccessVerifier } from './auth/access.js';
import { HaClient } from './ha/client.js';
import { buildApp } from './app.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
const settings = loadSettings();

mkdirSync(settings.dataDir, { recursive: true });
const db = openDb(join(settings.dataDir, 'portal.db'));
ensureAdmins(db, settings.adminEmails);

const verifier = settings.access ? AccessVerifier.remote(settings.access) : null;

const app = buildApp({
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
  version: pkg.version,
  logger: true,
});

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
  },
  'Home Assistant settings',
);

const shutdown = async () => {
  await app.close();
  db.close();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

await app.listen({ host: '0.0.0.0', port: settings.port });
