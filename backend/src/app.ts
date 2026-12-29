import { join } from 'node:path';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import type { AccessVerifier, Identity } from './auth/access.js';
import { audit, cleanDisplayName, getUser, getUserAppIds, setDisplayName, type User } from './db.js';
import { HaUnavailableError, type HaApi } from './ha/client.js';
import { appsForUser, enabledApps } from './apps/registry.js';
import { registerBudgetProxy } from './apps/budget/proxy.js';
import { registerHaRoutes } from './apps/ha/routes.js';
import { LabelResolver, NO_LABELS, type LabelSource } from './apps/ha/labels.js';
import { policyProvider } from './apps/ha/policy.js';
import { MetaResolver, registryAliases, type MetaSource } from './apps/ha/meta.js';
import { HaNotifier, type Notifier } from './apps/ha/notify.js';
import type { NotifyFrom, NotifyOn } from './settings.js';
import type { HaEventSource } from './ha/ws.js';
import { simpleWebAuthn, WebAuthnService, type WebAuthnCrypto } from './auth/webauthn.js';
import { registerWebAuthnRoutes } from './auth/webauthn-routes.js';
import { APPS } from './apps/registry.js';
import { resolveGuest } from './guests/store.js';
import { GuestService, type ApprovalGuard } from './guests/service.js';
import { NO_SYNC, type AccessSync } from './guests/cloudflare.js';
import { registerGuestApprovalRoute } from './guests/routes.js';
import { registerAdminRoutes } from './admin/routes.js';
import { KIOSK_USER, kioskAllowed, registerKioskRoutes } from './kiosk.js';
import { registerDocsRoutes } from './apps/docs/routes.js';
import { DocsSync, type DocsSyncConfig } from './apps/docs/sync.js';
import { bearer, CAR_SYNC_PATH, registerCarRoutes, registerCarSyncRoute } from './apps/car/routes.js';
import { CAR_GATE_PATH_SET, registerCarGateAdminRoutes, registerCarGateRoutes } from './apps/car/gates.js';
import { deviceForToken } from './apps/car/store.js';
import { CAR_INSTRUCTIONS, TOOLS as CAR_TOOLS } from './apps/car/mcp.js';
import { BUDGET_INSTRUCTIONS, budgetTools } from './apps/budget/mcp.js';
import { MCP_PATH, registerMcpRoute, type McpTool } from './mcp/server.js';
import { PlansSync, type PlansSyncConfig } from './apps/plans/sync.js';
import { registerPlansRoutes } from './apps/plans/routes.js';
import { registerRenderWorkerRoutes, RENDER_WORKER_PREFIX, RenderQueue } from './apps/plans/renders.js';
import { PLANS_INSTRUCTIONS, PLANS_TOOLS } from './apps/plans/mcp.js';
import { NOBODY_HOME, OPEN_WHEN_OFF, RemoteSwitch } from './remote.js';
import { ImmichClient } from './apps/foto/immich.js';
import { CloudflareServiceTokens, type FotoTokenApi } from './apps/foto/cloudflare.js';
import { FotoService } from './apps/foto/service.js';
import { registerFotoRoutes } from './apps/foto/routes.js';
import { FOTO_INSTRUCTIONS, fotoTools } from './apps/foto/mcp.js';

declare module 'fastify' {
  interface FastifyRequest {
    user: User | null;
    /** Libeks Car phone that authenticated a sync upload (device id). */
    carDevice: number | null;
    /** Plāns PC render worker (Access service JWT + worker token checked) */
    renderWorker: boolean;
    /** the client's public IP as Cloudflare saw it (Worker header or cf-connecting-ip), if known */
    clientIp: string | undefined;
  }
}

export interface AppDeps {
  db: DatabaseSync;
  /** null = Access not configured; only devIdentityEmail (local dev) can then authenticate */
  verifier: AccessVerifier | null;
  devIdentityEmail?: string;
  ha: HaApi;
  haEntities: string[];
  /** entities that need an explicit "are you sure?" */
  haConfirmEntities?: string[];
  /** entities that need a step-up (in addition to gate/garage/door covers) */
  haSecureEntities?: string[];
  /** HA label names (members are resolved through the HA template API) */
  labels?: { visible?: string; confirm?: string; secure?: string };
  /** override the label resolver (tests) */
  labelSource?: LabelSource;
  /** override the area/device resolver (tests) */
  metaSource?: MetaSource;
  /** '' / undefined = no kill switch */
  killSwitchEntity?: string;
  notifyService?: string;
  notifyOn?: NotifyOn;
  notifyFrom?: NotifyFrom;
  /** override the notifier (tests) */
  notifier?: Notifier;
  /** live state changes (HA WebSocket); without it /api/apps/ha/stream is not registered */
  haEvents?: HaEventSource;
  /** fingerprint step-up; without it secure entities only need the confirmation dialog */
  webauthn?: { rpId: string; origin: string; crypto?: WebAuthnCrypto; now?: () => number };
  /** Cloudflare Access group sync for guests (default: off) */
  accessSync?: AccessSync;
  /** base URL for links in notifications (default https://libeks.eu) */
  portalUrl?: string;
  /** extra check before an admin approval executes (fingerprint step-up hook; default allow) */
  approvalGuard?: ApprovalGuard;
  /** run the 60 s guest/approval sweep (default false; index.ts turns it on) */
  guestSweep?: boolean;
  /** clock (tests) */
  now?: () => Date;
  /**
   * Local kiosk listener (wall display on the home network): no Cloudflare Access; requests are
   * the KIOSK_USER after pairing (cookie). Serves the frontend from `staticDir`; only /api/me and
   * the HA app are available (no admin, accounts or fingerprints).
   */
  kiosk?: { key: string; staticDir: string };
  /**
   * Libeks Budget app proxied at /budget/* (off when sharedKey is empty; never on the kiosk listener).
   * Timeouts are for tests (defaults 5 s connect, 60 s response).
   */
  budget?: { url: string; sharedKey: string; connectTimeoutMs?: number; responseTimeoutMs?: number };
  /**
   * AUD of the Cloudflare Access application on the MCP hostname ('' / undefined = MCP off). Access is
   * the OAuth server for MCP clients there and forwards its JWT in Cf-Access-Jwt-Assertion.
   */
  mcpAud?: string;
  /** Shēmas pages from a private GitHub repo (repo '' = upload only). fetchImpl is for tests. */
  docsGithub?: DocsSyncConfig & { fetchImpl?: typeof fetch };
  /** Plāns: house data + drawings from a private GitHub repo (app off while repo is empty) */
  plansGithub?: PlansSyncConfig & { fetchImpl?: typeof fetch };
  /**
   * Libeks Foto (Immich on the home PC). immichUrl '' = not set up; phones need cloudflare token + account.
   * watch = ping the PC every minute (index.ts); tokens / fetchImpl / intervalMs are for tests.
   */
  foto?: {
    immichUrl: string;
    apiKey: string;
    publicUrl: string;
    accessGroupId: string;
    pcMac: string;
    cloudflare?: { apiToken: string; accountId: string };
    watch?: boolean;
    tokens?: FotoTokenApi;
    fetchImpl?: typeof fetch;
    intervalMs?: number;
  };
  /** "is this client on the home network?" (remote.ts HomeNetwork; default: never) */
  homeNetwork?: { isHome(ip: string | undefined): boolean };
  /** Android Auto gates: near-home radius around HA's zone.home, metres (default 500) */
  carGateRadiusM?: number;
  /** how long the remote switch state is cached (default 3 s; tests 0) */
  remoteSwitchTtlMs?: number;
  version: string;
  logger?: boolean;
}

/** Libeks Foto service from the app options (everything optional: unset parts degrade to "Nav iestatīts"). */
function fotoService(deps: AppDeps, log: FastifyInstance['log'], now: () => Date): FotoService {
  const f = deps.foto;
  const cf = f?.cloudflare;
  const tokens = f?.tokens ?? (cf?.apiToken && cf.accountId ? new CloudflareServiceTokens({ apiToken: cf.apiToken, accountId: cf.accountId, groupId: f?.accessGroupId ?? '' }, f?.fetchImpl) : null);
  const mac = f?.pcMac ?? '';
  return new FotoService({
    db: deps.db,
    immich: f?.immichUrl ? new ImmichClient(f.immichUrl, f.apiKey, f.fetchImpl) : null,
    tokens,
    publicUrl: f?.publicUrl || 'https://photos.libeks.eu',
    localUrl: f?.immichUrl ?? '',
    wake: mac ? async () => void (await deps.ha.callService('wake_on_lan', 'send_magic_packet', { mac })) : null,
    log: { warn: (o, m) => log.warn(o, m) },
    now,
    intervalMs: f?.intervalMs,
  });
}

/** HA entity aliases through the WebSocket API, when the live connection supports commands. */
function aliasSource(events: HaEventSource | undefined) {
  const ws = events;
  if (!ws?.command) return undefined;
  return registryAliases({ command: <T>(msg: Record<string, unknown>) => ws.command!<T>(msg) });
}

const PUBLIC_PATHS = new Set(['/api/health']);

/**
 * The route Fastify matched (e.g. '/api/car/sync', '/budget/*'); '' when nothing matched (404).
 * Decide which authentication applies with this, not with req.url.
 */
export const matchedPath = (req: FastifyRequest): string => req.routeOptions.url ?? '';

const header = (req: FastifyRequest, name: string): string | undefined => {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
};

export function buildApp(deps: AppDeps): FastifyInstance {
  const app = Fastify({ logger: deps.logger ?? false, bodyLimit: 16 * 1024 });
  const now = deps.now ?? (() => new Date());
  const budgetEnabled = Boolean(deps.budget?.sharedKey && deps.budget.url) && !deps.kiosk;
  const plansEnabled = Boolean(deps.plansGithub?.repo) && !deps.kiosk;
  const renderQueue = plansEnabled ? new RenderQueue(deps.db, join(deps.plansGithub!.cacheDir, 'renders'), now) : null;
  const apps = enabledApps({ budget: budgetEnabled, plans: plansEnabled });

  app.decorateRequest('user', null);
  app.decorateRequest('carDevice', null);
  app.decorateRequest('renderWorker', false);
  app.decorateRequest('clientIp', undefined);
  const home = deps.homeNetwork ?? NOBODY_HOME;
  const remote = new RemoteSwitch(deps.ha, deps.kiosk ? '' : (deps.killSwitchEntity ?? ''), deps.remoteSwitchTtlMs);
  const mcpEnabled = Boolean(deps.mcpAud) && !deps.kiosk;

  // Authentication: every request except PUBLIC_PATHS must carry valid Cloudflare Access JWTs.
  // Special cases are picked by the MATCHED route, never the raw URL: Fastify routes on the decoded
  // path, so a raw-URL check is fooled by percent-encoding (/api/car/%73ync).
  app.addHook('onRequest', async (req, reply) => {
    const path = matchedPath(req);
    if (PUBLIC_PATHS.has(path)) return;

    // Libeks Car phone upload: Access service token (api hostname) + the device's own token.
    // Same credentials for the phone's Android Auto gate tiles (apps/car/gates.ts adds signed one-time challenges).
    if ((path === CAR_SYNC_PATH || CAR_GATE_PATH_SET.has(path)) && !deps.kiosk) {
      req.clientIp = header(req, 'cf-connecting-ip');
      try {
        if (deps.verifier) await deps.verifier.verifyService(header(req, 'cf-access-jwt-assertion'));
        else if (!deps.devIdentityEmail) throw new Error('Cloudflare Access is not configured');
      } catch (err) {
        req.log.warn({ reason: (err as Error).message, path }, 'car sync: access check failed');
        return reply.code(401).send({ error: 'unauthorized' });
      }
      const device = deviceForToken(deps.db, bearer(req), now());
      if (device === null) return reply.code(401).send({ error: 'bad_device_token' });
      req.carDevice = device;
      return;
    }

    // Plāns PC render worker: Access service token (api hostname) + the worker's own token.
    if (renderQueue && path.startsWith(RENDER_WORKER_PREFIX)) {
      req.clientIp = header(req, 'cf-connecting-ip');
      try {
        if (deps.verifier) await deps.verifier.verifyService(header(req, 'cf-access-jwt-assertion'));
        else if (!deps.devIdentityEmail) throw new Error('Cloudflare Access is not configured');
      } catch (err) {
        req.log.warn({ reason: (err as Error).message }, 'render worker: access check failed');
        return reply.code(401).send({ error: 'unauthorized' });
      }
      if (!renderQueue.checkWorker(bearer(req))) return reply.code(401).send({ error: 'bad_worker_token' });
      req.renderWorker = true;
      return;
    }

    // MCP (car history + budget coach tools): Access JWT of the MCP application; admins only.
    if (path === MCP_PATH && mcpEnabled) {
      req.clientIp = header(req, 'cf-connecting-ip');
      let email: string;
      try {
        if (deps.verifier) email = (await deps.verifier.verifyUserFor(header(req, 'cf-access-jwt-assertion'), deps.mcpAud!)).email;
        else if (deps.devIdentityEmail) email = deps.devIdentityEmail;
        else throw new Error('Cloudflare Access is not configured');
      } catch (err) {
        req.log.warn({ reason: (err as Error).message }, 'mcp: authentication failed');
        return reply.code(401).send({ error: 'unauthorized' });
      }
      const u = getUser(deps.db, email);
      if (!u?.isAdmin) return reply.code(403).send({ error: 'forbidden' });
      req.user = u;
      return;
    }

    if (deps.kiosk) {
      // Frontend files and the pairing page are public; the API needs the paired wall display.
      if (!path.startsWith('/api/')) return;
      if (!kioskAllowed(req, deps.kiosk.key)) return reply.code(401).send({ error: 'unauthorized' });
      req.user = KIOSK_USER;
      return;
    }

    let identity: Identity;
    try {
      if (deps.verifier) {
        await deps.verifier.verifyService(header(req, 'cf-access-jwt-assertion'));
        identity = await deps.verifier.verifyUser(header(req, 'x-portal-user-jwt'));
      } else if (deps.devIdentityEmail) {
        identity = { email: deps.devIdentityEmail };
      } else {
        throw new Error('Cloudflare Access is not configured');
      }
    } catch (err) {
      req.log.warn({ reason: (err as Error).message }, 'authentication failed');
      return reply.code(401).send({ error: 'unauthorized' });
    }

    let user = getUser(deps.db, identity.email);
    if (!user) {
      // Not a regular user: maybe a guest. The time window is checked on EVERY request.
      const guest = resolveGuest(deps.db, identity.email, now());
      if (guest.kind === 'inactive') return reply.code(403).send({ error: 'guest_expired' });
      if (guest.kind === 'none') {
        req.log.warn({ email: identity.email }, 'authenticated but unknown user');
        return reply.code(403).send({ error: 'forbidden' });
      }
      user = guest.user;
    }
    req.user = user;
    // Set by the Worker from cf-connecting-ip (clients cannot send it: the proxy drops other headers).
    req.clientIp = header(req, 'x-portal-client-ip');
  });

  // Remote access switch off: nothing from outside the home network (see remote.ts).
  if (!deps.kiosk) {
    app.addHook('onRequest', async (req, reply) => {
      const path = matchedPath(req);
      if (OPEN_WHEN_OFF.has(path) || !remote.configured) return;
      if (await remote.enabled()) return;
      if (home.isHome(req.clientIp)) return;
      if (req.method !== 'GET' && req.user) {
        audit(deps.db, { email: req.user.email, app: 'portal', action: `${req.method} ${path}`.slice(0, 200), result: 'remote_disabled', ip: req.clientIp });
      }
      return reply.code(503).send({ error: 'remote_disabled' });
    });
  }

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HaUnavailableError) {
      req.log.warn({ reason: err.message }, 'home assistant unavailable');
      return reply.code(502).send({ error: 'ha_unavailable' });
    }
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) req.log.error(err);
    return reply.code(status).send({ error: status >= 500 ? 'internal_error' : 'bad_request' });
  });

  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: 'not_found' }));

  app.get('/api/health', async () => ({
    status: 'ok',
    version: deps.version,
    access: deps.verifier !== null,
    ha: await deps.ha.ping(),
  }));

  const meView = (user: User) =>
    user.kiosk
      ? {
          email: user.email,
          displayName: user.displayName,
          isAdmin: false,
          isGuest: false,
          isKiosk: true,
          apps: APPS.filter((a) => a.id === 'ha'),
        }
      : user.guest
      ? {
          email: user.email,
          displayName: user.displayName,
          isAdmin: false,
          isGuest: true,
          validUntil: user.guest.validUntil,
          apps: APPS.filter((a) => a.id === 'ha'),
        }
      : {
          email: user.email,
          displayName: user.displayName,
          isAdmin: user.isAdmin,
          isGuest: false,
          apps: appsForUser(user.isAdmin, getUserAppIds(deps.db, user.email), apps),
        };

  /** Remote access state for this request (not for the wall display, which is at home anyway). */
  const remoteView = async (req: FastifyRequest) => {
    const user = req.user!;
    const enabled = await remote.enabled();
    const atHome = home.isHome(req.clientIp);
    return {
      enabled,
      atHome,
      // admins: off from anywhere, on only from home
      canTurnOff: Boolean(user.isAdmin && !user.guest && remote.configured && enabled),
      canTurnOn: Boolean(user.isAdmin && !user.guest && remote.configured && !enabled && atHome),
      // admins: the address the portal sees (to find out why a phone does not count as home)
      ...(user.isAdmin && !user.guest && req.clientIp ? { ip: req.clientIp } : {}),
    };
  };
  const meWithRemote = async (req: FastifyRequest, user: User) =>
    user.kiosk ? meView(user) : { ...meView(user), remote: await remoteView(req) };

  app.get('/api/me', async (req) => meWithRemote(req, req.user!));

  if (!deps.kiosk) {
    app.get('/api/remote-access', async (req) => remoteView(req));
    app.post<{ Body: { enabled: boolean } }>(
      '/api/remote-access',
      {
        schema: {
          body: { type: 'object', required: ['enabled'], additionalProperties: false, properties: { enabled: { type: 'boolean' } } },
        },
      },
      async (req, reply) => {
        const user = req.user!;
        const fail = (status: number, code: string) => {
          audit(deps.db, { email: user.email, app: 'portal', action: req.body.enabled ? 'remote_on' : 'remote_off', result: code, ip: req.clientIp });
          return reply.code(status).send({ error: code });
        };
        if (!user.isAdmin || user.guest) return fail(403, 'forbidden');
        if (!remote.configured) return fail(404, 'no_switch');
        if (req.body.enabled && !home.isHome(req.clientIp)) return fail(403, 'not_at_home');
        await remote.set(req.body.enabled);
        audit(deps.db, { email: user.email, app: 'portal', action: req.body.enabled ? 'remote_on' : 'remote_off', result: 'ok', ip: req.clientIp });
        const who = user.displayName ?? user.email.split('@')[0];
        notifier.notice?.(req.body.enabled ? `Attālā piekļuve ieslēgta (${who}, no mājas tīkla)` : `Attālā piekļuve IZSLĒGTA (${who})`);
        return remoteView(req);
      },
    );
  }

  // POST is what the portal uses (the Worker proxy only forwards GET/POST); PUT kept for API clients.
  app.route<{ Body: { displayName: string } }>({
    method: ['POST', 'PUT'],
    url: '/api/me',
    schema: {
      body: {
        type: 'object',
        required: ['displayName'],
        additionalProperties: false,
        properties: { displayName: { type: 'string', maxLength: 200 } },
      },
    },
    handler: async (req, reply) => {
      if (req.user!.guest || req.user!.kiosk) return reply.code(403).send({ error: 'forbidden' }); // the admin names guests
      const name = cleanDisplayName(req.body.displayName);
      if (!name) return reply.code(400).send({ error: 'invalid_name' });
      setDisplayName(deps.db, req.user!.email, name);
      return meWithRemote(req, getUser(deps.db, req.user!.email)!);
    },
  });

  const labelNames = deps.labels ?? {};
  const labelSource =
    deps.labelSource ??
    (Object.values(labelNames).some(Boolean)
      ? new LabelResolver(deps.ha, Object.values(labelNames).filter((l): l is string => Boolean(l)), app.log)
      : NO_LABELS);
  const policy = policyProvider(
    {
      whitelist: deps.haEntities,
      confirmEntities: deps.haConfirmEntities,
      secureEntities: deps.haSecureEntities,
      labels: labelNames,
    },
    labelSource,
  );
  const notifier = deps.notifier ?? new HaNotifier(deps.ha, deps.notifyService ?? '', deps.notifyOn ?? 'all', app.log, deps.notifyFrom ?? 'everyone');

  const webauthn = deps.webauthn && !deps.kiosk
    ? new WebAuthnService({
        db: deps.db,
        crypto: deps.webauthn.crypto ?? simpleWebAuthn,
        config: { rpId: deps.webauthn.rpId, origin: deps.webauthn.origin, rpName: 'Libeks' },
        now: deps.webauthn.now,
        // Shown INSIDE Home Assistant on purpose: entering it proves access to HA, not just to a Google session.
        showCode: async (code) => {
          await deps.ha.callService('persistent_notification', 'create', {
            notification_id: 'libeks_enroll',
            title: 'Libeks: tālruņa reģistrācija',
            message: `Kods tālruņa reģistrācijai portālā: **${code}** (derīgs 10 minūtes). Ja tu to nepieprasīji, neievadi to nekur.`,
          });
        },
        onRegistered: (email, deviceName) => {
          const who = getUser(deps.db, email);
          notifier.notice?.(`Jauna ierīce reģistrēta pirksta nospiedumam: ${deviceName} (${who?.displayName ?? email.split('@')[0]})`);
        },
      })
    : undefined;
  if (webauthn) registerWebAuthnRoutes(app, { service: webauthn, db: deps.db });
  const guests = new GuestService({
    db: deps.db,
    ha: deps.ha,
    policy,
    notifier,
    accessSync: deps.accessSync ?? NO_SYNC,
    killSwitchEntity: deps.killSwitchEntity,
    portalUrl: deps.portalUrl ?? 'https://libeks.eu',
    log: app.log,
    now,
  });
  if (deps.guestSweep) {
    app.addHook('onReady', async () => guests.start());
    app.addHook('onClose', async () => guests.stop());
  }

  if (deps.kiosk) registerKioskRoutes(app, deps.kiosk);
  else registerAdminRoutes(app, { db: deps.db, guests, policy, approvalGuard: deps.approvalGuard, now, stepUp: webauthn, ha: deps.ha });

  // Each app gets its own scope with an authorization check.
  app.register(async (scope) => {
    scope.addHook('preHandler', async (req, reply) => {
      const user = req.user!;
      if (!user.isAdmin && !user.guest && !user.kiosk && !getUserAppIds(deps.db, user.email).includes('ha')) {
        return reply.code(403).send({ error: 'forbidden' });
      }
    });
    registerHaRoutes(scope, {
      ha: deps.ha,
      db: deps.db,
      policy,
      killSwitchEntity: deps.killSwitchEntity,
      isHome: (req) => home.isHome(req.clientIp),
      notifier,
      events: deps.haEvents,
      stepUp: webauthn,
      meta: deps.metaSource ?? new MetaResolver(deps.ha, app.log, undefined, undefined, aliasSource(deps.haEvents)),
      guests: { requestApproval: (user, input) => guests.requestApproval(user, input) },
    });
    if (!deps.kiosk) registerGuestApprovalRoute(scope, { db: deps.db, now });
  });

  // Libeks Car history (read-only views + phone upload + MCP) and private pages (Shēmas). Never on the kiosk listener.
  if (!deps.kiosk) {
    registerCarSyncRoute(app, { db: deps.db, now });
    registerCarRoutes(app, { db: deps.db, now });
    const gateDeps = { db: deps.db, ha: deps.ha, policy, notifier, stepUp: webauthn, now, radiusM: deps.carGateRadiusM };
    registerCarGateRoutes(app, gateDeps);
    registerCarGateAdminRoutes(app, gateDeps);
    const foto = fotoService(deps, app.log, now);
    if (deps.foto?.watch) {
      app.addHook('onReady', async () => foto.start());
      app.addHook('onClose', async () => foto.stop());
    }
    registerFotoRoutes(app, { db: deps.db, foto });
    if (mcpEnabled) {
      // budget tools only while the budget proxy is configured (same switch as the /budget route)
      // plans tools only while the Plāns repo is configured
      const tools: McpTool[] = [...CAR_TOOLS];
      const instructions = [CAR_INSTRUCTIONS];
      if (budgetEnabled) {
        tools.push(...budgetTools(deps.budget!));
        instructions.push(BUDGET_INSTRUCTIONS);
      }
      if (plansEnabled) {
        tools.push(...PLANS_TOOLS);
        instructions.push(PLANS_INSTRUCTIONS);
      }
      // foto tools only once Immich is set up (URL + key)
      if (foto.configured.apiKey) {
        tools.push(...fotoTools(foto));
        instructions.push(FOTO_INSTRUCTIONS);
      }
      const server = { tools, instructions: instructions.join('\n\n') };
      registerMcpRoute(app, { db: deps.db, server, now });
    }
    const docsSync = deps.docsGithub?.repo
      ? new DocsSync(deps.db, deps.docsGithub, app.log, now, deps.docsGithub.fetchImpl)
      : undefined;
    if (docsSync) {
      app.addHook('onReady', async () => docsSync.start());
      app.addHook('onClose', async () => docsSync.stop());
    }
    registerDocsRoutes(app, { db: deps.db, now, sync: docsSync });
    if (plansEnabled) {
      const plansSync = new PlansSync(deps.db, deps.plansGithub!, app.log, now, deps.plansGithub!.fetchImpl);
      app.addHook('onReady', async () => plansSync.start());
      app.addHook('onClose', async () => plansSync.stop());
      registerPlansRoutes(app, { db: deps.db, now, sync: plansSync, queue: renderQueue! });
      registerRenderWorkerRoutes(app, { queue: renderQueue! });
    }
  }

  // Separate app behind the portal; the kill switch doesn't apply (it only blocks HA actions).
  if (budgetEnabled) registerBudgetProxy(app, { db: deps.db, ...deps.budget! });

  return app;
}
