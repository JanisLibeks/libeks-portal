# Code notes

Reasons, limits and decisions that used to be comments in the code (moved here 2026-12-30). Each note names the file and
the line of code it was written for. The code itself has no comments; put new reasons here or in the commit message.

## backend/src/admin/routes.ts

- `stepUp?: StepUpGate;`: fingerprint step-up; with it, a guest grant that includes a secure device needs the admin's fingerprint
- `if (email === req.user!.email || isAdminUser(deps.db, email)) return reply.code(400).send(`: Admins come from the add-on option admin_emails and can't be deleted here (incl. yourself).
- `if (deps.stepUp && deps.ha)`: A guest with a gate/garage/door (or any secure device) needs the admin's fingerprint: otherwise a stolen admin login could invite itself as a guest and open the gates without one.

## backend/src/app.ts

- `kiosk?: { key: string; staticDir: string };`: Local kiosk listener (wall display on the home network): no Cloudflare Access; requests are the KIOSK_USER after pairing (cookie). Serves the frontend from `staticDir`; only /api/me and the HA app are available (no admin, accounts or fingerprints).
- `budget?: { url: string; sharedKey: string; connectTimeoutMs?: number; responseTimeoutMs?: `: Libeks Budget app proxied at /budget/* (off when sharedKey is empty; never on the kiosk listener). Timeouts are for tests (defaults 5 s connect, 60 s response).
- `mcpAud?: string;`: AUD of the Cloudflare Access application on the MCP hostname ('' / undefined = MCP off). Access is the OAuth server for MCP clients there and forwards its JWT in Cf-Access-Jwt-Assertion.
- `foto?:`: Libeks Foto (Immich on the home PC). immichUrl '' = not set up; phones need cloudflare token + account. watch = ping the PC every minute (index.ts); tokens / fetchImpl / intervalMs are for tests.
- `function fotoService(deps: AppDeps, log: FastifyInstance['log'], now: () => Date): FotoSer`: Libeks Foto service from the app options (everything optional: unset parts degrade to "Nav iestatīts").
- `export const matchedPath = (req: FastifyRequest): string => req.routeOptions.url ?? '';`: The route Fastify matched (e.g. '/api/car/sync', '/budget/*'); '' when nothing matched (404). Decide which authentication applies with this, not with req.url.
- `app.addHook('onRequest', async (req, reply) =>`: Authentication: every request except PUBLIC_PATHS must carry valid Cloudflare Access JWTs. Special cases are picked by the MATCHED route, never the raw URL: Fastify routes on the decoded path, so a raw-URL check is fooled by percent-encoding (/api/car/%73ync).
- `req.clientIp = header(req, 'x-portal-client-ip');`: Set by the Worker from cf-connecting-ip (clients cannot send it: the proxy drops other headers).
- `app.route<{ Body: { displayName: string } }>`: POST is what the portal uses (the Worker proxy only forwards GET/POST); PUT kept for API clients.
- `showCode: async (code) =>`: Shown INSIDE Home Assistant on purpose: entering it proves access to HA, not just to a Google session.
- `if (!deps.kiosk)`: Libeks Car history (read-only views + phone upload + MCP) and private pages (Shēmas). Never on the kiosk listener.
- `const tools: McpTool[] = [...CAR_TOOLS];`: budget tools only while the budget proxy is configured (same switch as the /budget route) plans tools only while the Plāns repo is configured
- `if (budgetEnabled) registerBudgetProxy(app, { db: deps.db, ...deps.budget! });`: Separate app behind the portal; the kill switch doesn't apply (it only blocks HA actions).

## backend/src/apps/budget/mcp.ts

- `export type BudgetMcpDeps = Pick<BudgetProxyDeps, 'url' | 'sharedKey' | 'connectTimeoutMs'`: MCP tools for the Libeks Budget app (the money coach in a Claude chat). Registered only when the budget proxy is configured. Every call goes to the budget app's coach endpoints (`/budget/api/coach/…`) over the internal URL with the shared key and the calling admin's identity, exactly as the /budget proxy does. Money in every result is EUROS (numbers, 2 decimals; the budget app converts from its cents). Names of plan lines, goals and wishes are the user's own, unchanged. Transactions carry no IBANs or bank references. All tools are read-only except `propose_plan_change`, which creates a PENDING proposal — the plan changes only when the user accepts it in the budget app.
- `function caller(deps: BudgetMcpDeps): Call`: Budget app answer → tool result: JSON as-is; a 4xx/5xx `{ error, message }` → `{ error, message }` (isError).

## backend/src/apps/budget/proxy.ts

- `export const BUDGET_APP_ID = 'budget';`: Reverse proxy for the separate "Libeks Budget" HA app, shown at https://libeks.eu/budget/. Browser ─► Worker (/budget/*) ─► api.libeks.eu ─► this route ─► http://<hash>-libeks-budget:8787/budget/* Authentication is the global onRequest hook (both Access JWTs, as for /api). Authorization: admins or users granted app 'budget'; guests and the wall display never. The HA kill switch does not apply. Upstream gets an allowlist of client headers plus X-Budget-Key (shared secret) and X-Portal-* set here; anything the client sent under those names is never forwarded.
- `export function budgetTarget(base: string, rawUrl: string): URL | null`: Upstream URL for a raw request URL (path + query), or null when it's not a clean /budget path. Rejects dot segments (also percent-encoded), encoded slashes/backslashes, control characters and empty segments, so nothing can escape the /budget prefix on the budget app.
- `export function clientIp(req: FastifyRequest): string | undefined`: Real client IP: as forwarded by the Worker (CF-Connecting-IP → X-Portal-Client-Ip), else X-Forwarded-For's first hop.
- `export function portalHeaders(sharedKey: string, who: { email: string; clientIp?: string |`: Headers the portal sets towards the budget app (shared key + who is asking); never taken from the client.
- `export class BudgetUnavailable extends Error`: Thrown by budgetApi when the budget app can't be reached or answers with something that isn't JSON.
- `export async function budgetApi`: One JSON call to the budget app's API (`/budget/api/…`), as the portal backend itself (the MCP tools). Same target checks and headers as the proxy. Returns the status and the parsed JSON body; 401 (shared key mismatch), network errors, timeouts and non-JSON answers throw BudgetUnavailable.
- `scope.addHook('onRequest', async (req, reply) =>`: Authorization before the body is read. Authentication already happened in the global hook.
- `if (res.statusCode === 401)`: 401 from the budget app = shared key mismatch; not the user's login (the SPA would treat 401 as "log in again").

## backend/src/apps/car/appLogs.ts

- `export interface AppLogData`: The phone app's own diagnostic logs (record kind 'app-log', one per app session): what the app did, which jobs failed and why. Uploaded by the phone's sync next to the car history; read here for the MCP tools list_app_sessions / get_app_log. Read-only like everything in this app. Record data (written by libeks-car android/EngineLog.cs → app/src/sync/appLogs.ts): session, startedAt, endedAt?, running, appVersion, carId?, protocol?, cable?, phone?, jobs { started, ok, failed }, errors [{ count, text }], engineLog, engineLogTruncated, trace (ifh.trc blocks of failed jobs only), traceBytes (whole trace on the phone), traceBlocks.
- `export function appSessions(db: DatabaseSync, q: { carId?: string; withErrors?: boolean; l`: App sessions newest first; car = sessions that used that car; withErrors = only sessions with failed jobs or errors.
- `export function appLog`: Lines of one session's engine.log or trace excerpt. grep (case-insensitive text or /regex/) keeps matching lines with `context` lines around them; offset/limit page through the result.

## backend/src/apps/car/book.ts

- `export interface BookPart`: The Libeks Car service book as the phone syncs it: one record per book entry (kind 'book-entry', id "book-<entry id>"), `data.entry` = the entry (work, km, parts, costs, notes, attachments with small previews; full-size photos stay on the phone), `data.total` = its cost in EUR. Read-only here. The phone sends the newest version of an entry; an entry deleted on the phone stays here.
- `export interface BookEntryFull`: One book entry as the Auto page shows it: everything except the photo previews (served one by one).
- `export function bookPage(db: DatabaseSync, carId: string, now = new Date()): BookPage`: Everything the Auto page's "Servisa grāmata" shows for one car: the visible entries (newest first), costs (incl. parts vs labour, split like the phone app does) and the km line. Reminders and CBS data are not synced by the phone, so they are not here.
- `export function bookPreview(db: DatabaseSync, carId: string, entryId: string, attachmentId`: One attachment's small preview as image bytes (null when there is none or it is not a plain image).

## backend/src/apps/car/routes.ts

- `export function registerCarSyncRoute(app: FastifyInstance, deps: CarRouteDeps): void`: Phone upload. Authentication happens in the app's onRequest hook (Access service JWT + device token); `req.carDevice` is the device id.
- `if (req.carDevice === null) return reply.code(401).send({ error: 'bad_device_token' });`: Only a phone that passed the device-token check may upload (defence in depth for the auth hook).
- `scope.get<{ Params: { car: string }; Querystring: { kind?: string; limit?: string; offset?`: History feed: diagnostics records + the book's automatic service / coding / cleared-fault entries.

## backend/src/apps/car/store.ts

- `export const RECORD_KINDS = ['scan', 'faults', 'live', 'mileage', 'coding-backup', 'note',`: Libeks Car history synced from the phone app (one row per history record, the record JSON as is). Read-only for everything except the phone's upload; nothing here can change a car.
- `export const APP_LOG = 'app-log';`: The phone app's own diagnostic log of one app session (appLogs.ts) — not car history: lists skip it unless asked for.
- `export const BOOK_ENTRY = 'book-entry';`: One entry of the phone app's service book (book.ts): work, parts, costs, small photo previews.

## backend/src/apps/car/summary.ts

- `export interface FaultView`: Read-only views over synced Libeks Car records, shared by the Auto tile API and the MCP tools. The phone's record shapes are read defensively (older app versions may lack fields).
- `export function listCars(db: DatabaseSync): CarView[]`: Every car that has synced (non-demo) records or service book entries, with its last scan and mileage check.
- `kind: string;`: A history kind, or for automatic service book entries: 'service' | 'faults-cleared' | 'coding' | 'fa'.
- `export const FEED_BOOK_KINDS = ['service', 'faults-cleared', 'coding', 'fa'] as const;`: Automatic book entries that have no history record of their own (service functions, cleared faults, coding writes).
- `export const FEED_FILTERS = ['scan', 'faults', 'live', 'mileage', 'coding', 'note', 'servi`: Feed filters: a history kind, or one of the book-only kinds ('coding' = backups + coding changes).
- `export function historyFeed(db: DatabaseSync, carId: string, opts: { limit?: number; offse`: The Auto page's history feed: diagnostics records plus the service book's automatic entries for service functions, cleared faults and coding changes (those exist only in the book), newest first.
- `export function explainFault(db: DatabaseSync, carId: string, moduleId: string, code: stri`: Everything stored about one fault (English text from the phone's translation pack), without guessing.

## backend/src/apps/docs/routes.ts

- `export const DOC_NAME = /^[a-z0-9][a-z0-9-]{0,78}\.html$/;`: "Shēmas": private HTML pages (e.g. architecture diagrams made with Archify) that an admin uploads. The pages live only in the portal database on the Pi — never in this (public) repo or the Worker. Admins only; never on the kiosk listener. Pages are viewed as full pages at /api/apps/docs/view/<name>, so their relative links (overview.html → request-path.html) keep working. They are untrusted HTML with inline scripts, so they are served with a CSP sandbox: an opaque origin without the portal's cookies, storage or API.

## backend/src/apps/docs/sync.ts

- `export const GITHUB_API = 'https:`: Keeps Shēmas in step with a private GitHub repository: every `*.html` in the repo's root becomes a page. Runs at start, every hour and on "Sinhronizēt tagad". - The token should be a fine-grained token for that one repository with Contents: read-only. It is only sent to api.github.com and never logged. - The repository wins for pages it provides (source 'github'); pages an admin uploaded by hand (source 'upload') are left alone unless the repo has a page with the same name. - A page removed from the repo is removed here. If the listing fails or has no pages at all, nothing is deleted (a wrong repo or token must not wipe the pages).
- `run(): Promise<DocsSyncStatus>`: Runs a sync (joins one that is already running; at most one start per DOCS_SYNC_MIN_GAP_MS).

## backend/src/apps/foto/cloudflare.ts

- `export const NO_DEVICE_RULE = { ip: { ip: '192.0.2.1/32' } } as const;`: Access groups need at least one include rule. The photo app's policy is Service Auth, which refuses groups with identity rules (email, email domain), so the empty-group placeholder is an IP rule for a reserved documentation address (TEST-NET-1) that never reaches Cloudflare.
- `export interface ServiceToken`: Cloudflare Access service tokens = the phones that may reach the photo hostname. One token per phone; the phone's Immich app sends it as CF-Access-Client-Id / CF-Access-Client-Secret headers. Optionally the token ids are kept as the include list of an Access group (the photo app's Service Auth policy includes that group), so a new phone works without editing the policy. Needs an API token with "Access: Service Tokens - Edit" (+ "Access: ... Groups - Edit" for the group). The API token and the client secrets are never logged or put into error messages.
- `const r = await this.call<CreatedToken>('POST', '/access/service_tokens', { name, duration`: 1 year; Cloudflare emails before it expires. Re-add the phone then (or extend it in the dashboard).

## backend/src/apps/foto/immich.ts

- `export interface ImmichSession`: The few Immich calls the portal makes (Libeks Foto on the home PC, reached on the LAN). Read-only: the portal never changes photos or albums. Header x-api-key; the key should only have asset.read, asset.statistics, album.read and session.read. Short timeouts: the PC is often off.
- `async lastUpload(now: Date): Promise<{ at: string; file: string } | null>`: Newest upload from a phone (createdAt = upload time; external-library files are skipped). Immich cannot sort by upload time, so it looks in growing windows: last day, week, month, year.

## backend/src/apps/foto/mcp.ts

- `export const FOTO_INSTRUCTIONS`: Read-only MCP tools for Libeks Foto (status + CLIP search). Nothing here changes photos or albums.

## backend/src/apps/foto/routes.ts

- `export function registerFotoRoutes(app: FastifyInstance, deps: { db: DatabaseSync; foto: F`: Foto (Libeks Foto = Immich on the home PC): status, phones (Access service tokens), sorter albums, experimental Wake-on-LAN. Admins only; never on the kiosk listener.

## backend/src/apps/foto/service.ts

- `export interface PcState`: Libeks Foto (Immich on the home PC): PC on/off watch, last known numbers, phones (= Access service tokens). The PC is off a lot, so everything shown is "last known" with a timestamp; nothing here fails when it's off.
- `private async cfLastSeen(): Promise<Map<string, string | null>>`: Last time Cloudflare saw each token (= the phone came in over the internet); cached 1 min, best effort.
- `await this.syncGroup(id);`: Cloudflare refuses to delete a service token that an Access group still includes, so take it out of the group first (that alone already locks the phone out), then delete the token itself.

## backend/src/apps/ha/actions.ts

- `export function toServiceCall(entityId: string, action: string, value?: number): ServiceCa`: Validates an action and translates it into a Home Assistant service call. Throws ActionError(400).

## backend/src/apps/ha/labels.ts

- `export class LabelResolver implements LabelSource`: Resolves label members through HA's template API, at most once per `refreshMs`. On error the last known members are kept and the problem is logged once per label.

## backend/src/apps/ha/meta.ts

- `export function parseAliases(result: unknown): Map<string, string[]>`: Parses the answer of `config/entity_registry/get_entries` ({ "<id>": { aliases: [...] } | null }). Only non-empty strings are kept (newer HA versions may put `null` = "the entity name" in the list).
- `export const SAFE_ENTITY_ID = /^[a-z0-9_]+\.[a-z0-9_]+$/;`: Only plain entity IDs are put into the template (nothing that could break out of the Jinja string).
- `export function shortName(name: string, device: string): string`: HA builds names of device entities as "<device> <entity>" (e.g. "Output 1 Virtuve"). The portal shows only the entity part; the device's main entity (name = device name) stays as is.
- `export function ambiguousShortNames(entries: { id: string; name: string; device: string }[`: IDs whose short name would clash with another entity's name (e.g. two gate devices whose entities are both called "Home"): these keep their full "<device> <entity>" name.
- `export class MetaResolver implements MetaSource`: Resolves area/device through HA's template API, at most once per `refreshMs` (or when new IDs appear).

## backend/src/apps/ha/notify.ts

- `notice?(message: string): void;`: Security-relevant notice (e.g. a new phone was registered); sent unless notify_on is 'none'.
- `send?(input: { message: string; url?: string }): void;`: Free-form notification (guest created/revoked, approval requests). Sent regardless of `notify_on` — approval requests must reach the admin. `url` makes the phone notification open that page when tapped (HA companion app `clickAction` / `url`).
- `export function notifyPayload(domain: string, input: { message: string; url?: string }): R`: Service data for a free-form notification; the link goes into `data` for the companion app.

## backend/src/apps/ha/policy.ts

- `export function buildPolicy(cfg: PolicyConfig, labels: LabelMembers): EntityPolicy`: allowed = whitelist ∪ visible-label ∪ confirm-label ∪ secure-label confirm = confirmEntities ∪ confirm-label secure  = secureEntities ∪ secure-label   (gate/garage/door covers are added per state, see isSecure)
- `export function needsConfirm(state: HaState, policy: EntityPolicy, secureNeedsConfirm = tr`: "Are you sure?" dialog. Secure entities need it too only when no fingerprint step-up is available (`secureNeedsConfirm`); with step-up the fingerprint replaces the dialog.

## backend/src/apps/ha/routes.ts

- `export function missingEntities(whitelist: Iterable<string>, states: HaState[]): string[]`: Whitelisted IDs that don't exist in Home Assistant (typos, display names instead of IDs …).
- `export function remoteEnabled(killSwitch: HaState | null | undefined): boolean`: Remote control is on when the kill-switch entity is 'on' or doesn't exist (unavailable/unknown = off).
- `stepUp?: StepUpGate;`: fingerprint step-up for secure entities; without it secure entities only need confirmation
- `const secureNeedsConfirm = !deps.stepUp;`: With a fingerprint step-up, secure entities don't additionally need the confirmation dialog.
- `let fullName = new Set<string>();`: Entities whose short name would clash with another one keep their full name (updated with every list).
- `const guestView = (req: FastifyRequest) =>`: Guests and the wall display have no fingerprint: secure devices need approval (guests, if their grant says so) or the confirmation dialog (wall display).
- `const exposed = states.filter((s) => policy.allowed.has(s.entity_id));`: Names are made unique over everything the portal exposes, so guests see the same names as owners.
- `endOn: (req, id, s) => Boolean(killSwitch) && id === killSwitch && !switchAllows(s) && !re`: Remote access switched off: outside streams end (reconnecting then gets 503 remote_disabled).
- `if (needsConfirm(current, policy, !(user.guest?.needsApprovalSecure ?? false)) && confirm `: Guests and the wall display have no registered phones: no fingerprint. Secure devices need the admin's approval (guests whose grant says so) or the confirmation dialog.
- `if (user.guest && user.guest.needsApprovalSecure && secure)`: Guests: secure devices (gates…) need the admin's live approval; the backend runs the action later.

## backend/src/apps/ha/stream.ts

- `export type StreamEnd = (req: FastifyRequest, entityId: string, newState: HaState) => bool`: GET /api/apps/ha/stream — Server-Sent Events with live state changes of allowed entities. Must be registered inside the scope that already checks the `ha` app permission.
- `app.addHook('preClose', async () =>`: End open streams BEFORE the server waits for connections to finish (onClose would deadlock)

## backend/src/apps/plans/care.ts

- `export const MAX_ROWS = 1000;`: Plāns "care" data: suggestions (Ieteikumi), the owner's pain points (Problēmas) and maintenance (Apkope). Repo ideas / maintenance tasks come from the synced house; everything the owner adds, every status change, AI proposals and the "done" log live only in portal.db. AI (MCP) can only PROPOSE ideas and tasks — it never edits pain points, never changes statuses and never marks anything done.
- `export function setIdeaStatus(db: DatabaseSync, id: string, status: (typeof IDEA_STATUSES)`: Owner sets a status (also accepts an AI proposal with 'idea'/'planned' or rejects it with 'rejected').
- `export function listMaintenance(db: DatabaseSync, now: Date): TaskView[]`: Every task with its last done date, next due date and due/overdue flags (relative to `now`).

## backend/src/apps/plans/careRoutes.ts

- `export function registerCareRoutes`: Ieteikumi / Problēmas / Apkope endpoints. Registered inside the Plāns route scope (same access check: admins + granted users, never guests or the kiosk); `canEdit` = not role 'viewer'.

## backend/src/apps/plans/mcp.ts

- `export const PLANS_INSTRUCTIONS`: MCP tools for Plāns (the house as built). Read-only, except plans_propose_variant, which only creates a PROPOSED design variant the user accepts or rejects in the app. The as-built house is never changed.
- `export function fixturePlacement(poly: Pt[]): { centre: Pt; width: number; depth: number; `: Where a piece of furniture is and how big it is, in the terms plans_propose_variant uses (place / size).

## backend/src/apps/plans/merge.ts

- `export const FILE_ORDER = ['house.json', 'site.json', 'ground.json', 'upper.json', 'roofs.`: The private repo splits the house into several JSON files under `house/` (e.g. house.json with meta/grid/ buildups/specs, ground.json and upper.json with one level each, roofs.json, site.json, variants.json). Each file is a partial House, a single Level (has `walls`), or an array of variants. They are merged in FILE_ORDER, then the rest alphabetically: - meta, grid.x, grid.y, buildups, specs: keys merged (later file wins) - levels: by id — arrays (walls, openings, rooms, stairs, fixtures) appended, other fields replaced - roofs, variants, ideas, maintenance: appended; site: arrays appended, other fields replaced
- `export function mergePart(acc: House, part: unknown, file: string): void`: Merges one parsed file into `acc` (mutates). Throws `bad_file:<name>` / `bad_level:<name>` on a wrong shape.

## backend/src/apps/plans/panoramas.ts

- `export const PANO_DIR = 'panoramas';`: Skati (360° panoramas of the house) synced from the private repo, next to the house data: panoramas/data.json            the manifest written by the repo's render tool (views, links, surfaces, files) panoramas/views/<id>/…         beauty WebP + recolour passes (PNG) per view, evening set in views/<id>/evening/ Files are cached on disk by git blob SHA (`<cacheDir>/panoramas/<sha>.<ext>`) and served from /api/plans/pano/<sha>.<ext>; the manifest is stored in portal.db with every file path replaced by that name. Nothing of this is in the portal repo.
- `files: Partial<Record<(typeof FILE_KEYS)[number], string>>;`: key (beauty, light, …) → served name (<sha>.<ext>); in the repo manifest: a path under panoramas/
- `export function parseManifest(v: unknown): PanoManifest`: Validates panoramas/data.json; throws `bad_panoramas` on a wrong shape (so nothing is replaced).

## backend/src/apps/plans/renders.ts

- `export const RENDER_WORKER_PREFIX = '/api/plans/worker/';`: Skati render queue: a design variant's look rendered on the home PC. - A user asks for (view, day|evening, variant). The variant's render overrides (material:…, furniture:…, kitchen…, plus room wall/floor colours and fixture colour/remove) and the panorama set's renderVersion are hashed; an existing job with that hash is reused (the cache), otherwise a job is queued. - The PC worker (outbound only: polls api.libeks.eu with an Access service token + its own worker token) takes the next job, renders it with Blender and uploads the files, then reports done/failed. - The PC counts as on while it polled in the last WORKER_ONLINE_MS; otherwise the app says the render waits. Results live on disk under <cacheDir>/renders/<job id>/; only the newest MAX_JOBS jobs are kept.
- `export function renderOverrides(overrides: Override[]): Override[]`: The overrides that change a render, in render-tool terms; other overrides (build-ups, specs…) are dropped.
- `take(): { id: string; hash: string; view: string; time: TimeOfDay; overrides: Override[] }`: Worker: the oldest queued job, now running (stale running jobs go back to the queue first).
- `export function registerSkatiRoutes`: User routes, registered inside the Plāns scope (its preHandler already checked the user may use Plāns).
- `export function registerRenderWorkerRoutes(app: FastifyInstance, deps: { queue: RenderQueu`: PC worker routes. Authentication happens in the app's onRequest hook (Access service JWT + worker token); `req.renderWorker` is true here.

## backend/src/apps/plans/routes.ts

- `export interface PlansRouteDeps`: "Plāns": the house as built (2D/3D viewer data), photographed drawings and design variants. Admins, plus users an admin granted the app; never guests or the wall display (kiosk listener). Role 'viewer' can look but not create or decide variants.

## backend/src/apps/plans/store.ts

- `export const DRAWING_ID = /^[a-z0-9][a-z0-9-]{0,60}$/;`: Plāns storage in portal.db: the merged house from the private repo (one row), the drawing list (images are cached on disk, see sync.ts) and design variants. Variants are the users' own data and live only here — the as-built house is never changed by a variant; a variant is a list of overrides on top of it.
- `export function repoVariants(db: DatabaseSync): Variant[]`: Variants that come with the house repo (variants.json) and have not been decided here yet. Deciding one copies it into the database under the same id; from then on the database row wins.
- `export function decideVariant(db: DatabaseSync, id: string, status: 'accepted' | 'rejected`: proposed → accepted | rejected; anything else is refused ('not_found' | 'already_decided').

## backend/src/apps/plans/sync.ts

- `export const PLANS_SYNC_INTERVAL_MS = 60 * 60 * 1000;`: Keeps Plāns in step with a private GitHub repository (same model as the Shēmas sync): - every `house/*.json` except drawings.json is merged into one House (see merge.ts) and stored in portal.db; downloaded again only when a file's git blob SHA changes - `house/drawings.json` lists photographed drawings; their image files are cached on disk under `<cacheDir>/drawings/<blob sha>.<ext>` and downloaded only when the SHA changes - `panoramas/data.json` + `panoramas/views/…` (Skati, see panoramas.ts): files cached under `<cacheDir>/panoramas/<blob sha>.<ext>`, downloaded only when the SHA changes; no panoramas folder = none Runs 15 s after start, every hour and on "Sinhronizēt". On any error nothing stored is changed or deleted. The token (fine-grained, one repo, Contents read-only) is only sent to api.github.com and never logged.
- `const dirs = new Map<string, Listed[]>();`: 1) find every file (one listing per folder), 2) download what is not cached, 3) then store the manifest

## backend/src/apps/plans/types.ts

- `export type Mm = number;`: House data contract for the Plāns app (no house data here — the data lives in a private repo). Units: millimetres. Plan x grows from axis 1 toward the last numbered axis, y from axis A toward the last lettered axis. Drawn with +x right and +y UP (non-mirrored); three.js: x → x, y → −z, z (level) → y. meta.northDeg = degrees clockwise from plan +y to true north. z = level relative to ±0.000. Texts shown to the user are Latvian. Keep in step with the frontend copy (frontend/src/apps/plans/schema.ts).
- `export interface Sash { width: Mm; opens: 'fixed' | 'turn' | 'tilt' | 'tilt-turn' | 'pivot`: One sash / leaf of a window or door. Opening: fixed, turn (side-hung), tilt (bottom-hung), tilt-turn, pivot (roof window), door leaf.
- `shape?: 'rect' | 'triangle';`: triangle: right angle at the bottom, high side toward the higher end of the wall top (gable windows)
- `voids?: { id: string; name?: string; polygon: Pt[]; note?: string }[];`: Openings in this level's floor slab (stairwell): the ceiling of the level below is cut there.
- `hingeEnd?: 'a' | 'b';`: Wall end the door hinge is at ('a' = toward wall.a, 'b' = toward wall.b), read from the drawing's swing arc. Overrides the spec's hinge for this door; the handle and the light switch go on the other (latch) side.
- `treads?: Pt[][];`: Optional explicit tread outlines, bottom to top; tread i sits at from + (to − from)·(i+1)/steps.
- `stringers?: Pt[][] }`: Stringer lines (plan), one per straight run; the beam slopes from the tread at its start to the tread at its end.
- `category?: 'built-in' | 'furniture' | 'appliance' | 'electronics';`: What it is for the interior layers: built-ins stay with the house, furniture/appliances/electronics move.
- `export interface Override { target: string; field: string; value: string | number }`: One change on top of the as-built data. Render targets (Skati renders; 2D/3D show the colour): material:<room id>/<floor|wall|ceiling>  field "material", value = materialLibrary id or #rrggbb furniture:<fixture id>                   field "asset" | "color" | "hidden" | "yaw" kitchen                                  field "worktop" | "fronts" (library id) | "handle" | "plinth" | "worktop_mm" kitchen:<fixture id>                     field "front" (library id or #rrggbb) | "finish" (matt | gloss | wood)
- `export interface Idea`: Suggestion ("Ieteikumi"). Costs are rough EUR estimates. Repo ideas are AI/author suggestions; user and AI-proposed ones live in portal.db.
- `export interface MaintenanceTask`: Maintenance task ("Apkope"): suggested ones from the repo (source 'ai'), own ones and AI proposals in portal.db.

## backend/src/apps/registry.ts

- `path: string;`: Frontend route. Paths under /apps/ are client-side routes of the portal SPA; anything else (e.g. /budget/) is a separate app behind the portal and is opened with a full page navigation.
- `export const APPS: AppManifest[] =`: All apps the portal knows about (and admins can grant). Users see only the ones they're permitted to.
- `export function enabledApps(opts: { budget: boolean; plans?: boolean }): AppManifest[]`: Apps that are switched on in this installation (budget only when its proxy is configured, plans only with its repo).

## backend/src/auth/access.ts

- `export class AccessVerifier`: Verifies Cloudflare Access JWTs. - service JWT: proves the request passed Access on api.libeks.eu - user JWT: identifies the logged-in user (issued by Access on libeks.eu)
- `async verifyUserFor(token: string | undefined, audience: string): Promise<Identity>`: A user JWT issued by another Access application (e.g. the MCP hostname, where Access itself is the OAuth server for MCP clients). Same team, same keys, its own AUD.

## backend/src/auth/webauthn-routes.ts

- `export function registerWebAuthnRoutes(app: FastifyInstance, deps: { service: WebAuthnServ`: Fingerprint (WebAuthn) endpoints. All of them sit behind the normal Access authentication.

## backend/src/auth/webauthn-store.ts

- `export function checkEnrollmentCode(db: DatabaseSync, email: string, code: unknown, now = `: Checks a code without consuming it (it is deleted once a phone is registered). Constant-time comparison; after MAX_CODE_ATTEMPTS wrong tries the code is destroyed.

## backend/src/db.ts

- `'CREATE TABLE IF NOT EXISTS guests`: Guests (time-limited access) + approvals for their secure actions. IF NOT EXISTS: safe to reorder.
- `'CREATE TABLE IF NOT EXISTS docs`: Private pages (e.g. architecture diagrams) uploaded by an admin: stored only here, never in the repo.
- `'CREATE TABLE IF NOT EXISTS plans_house`: Plāns: merged house from the private repo, its drawing list (images cached on disk) and design variants.
- `'CREATE TABLE IF NOT EXISTS plans_pain_points`: Plāns: the owner's pain points, own ideas + status of repo ideas, own maintenance tasks and the done log.
- `'CREATE TABLE IF NOT EXISTS foto_devices`: Libeks Foto: phones allowed to back up (one Cloudflare Access service token each; the secret is never stored) and the PC state (last seen / offline since, last known numbers) so the tile survives restarts.
- `'CREATE TABLE IF NOT EXISTS plans_panoramas`: Plāns Skati: the panorama manifest from the private repo (files cached on disk), render jobs for design variants (results on disk under <cacheDir>/renders/<job id>/) and the PC render worker (token hash only).
- `'CREATE TABLE IF NOT EXISTS car_gate_keys`: Gates from Android Auto (apps/car/gates.ts): a car-sync phone's two Keystore keys + what an admin approved.

## backend/src/guests/cloudflare.ts

- `export interface AccessSync`: Optional Cloudflare Access sync: keeps an Access group's include list equal to the active guest emails, and revokes Access sessions of guests whose access ended. No-op when not configured. The API token is never logged or put into error messages.

## backend/src/guests/routes.ts

- `export function registerGuestApprovalRoute(app: FastifyInstance, deps: { db: DatabaseSync;`: GET /api/apps/ha/approvals/:id — the guest polls the status of their pending request. Must be registered inside the scope that checks the `ha` app permission. Only the requesting guest (or an admin) sees it; anyone else gets 404.

## backend/src/guests/service.ts

- `export type ApprovalGuard =`: Hook for the fingerprint step-up: may refuse an admin's approval (e.g. "needs a fresh passkey assertion"). Default: allow. Wired by the coordinator when the WebAuthn track lands.
- `async decide(approval: Approval, decision: 'approved' | 'denied', admin: User, ip?: string`: Admin decision. Claims the approval atomically (so the action runs at most once), re-checks that the guest is still active and may use the device, then executes it.

## backend/src/guests/store.ts

- `export function resolveGuest(db: DatabaseSync, email: string, now: Date): GuestResolution`: Looks up guest grants for an email. Several active grants are merged (union of devices, latest end; approval required if ANY grant requires it — the stricter wins).
- `export function decideApproval`: Atomically moves a still-pending, not-yet-expired approval to `status`. Returns false when someone else decided first or it expired — so an action runs at most once.

## backend/src/guests/validate.ts

- `export function parseGuestInput(body: GuestInputBody, now: Date, exposed: ReadonlySet<stri`: Validates a guest invitation. `exposed` = entity IDs the portal currently exposes; guests can only get devices from that set.

## backend/src/ha/ws.ts

- `export interface StateChange`: Home Assistant WebSocket client (https://developers.home-assistant.io/docs/api/websocket). Uses Node's global WebSocket (Node ≥ 22) — no extra dependency. Protocol handling lives in pure functions below (unit-tested); the class only wires sockets, timers and listeners.
- `command?<T = unknown>(msg: Record<string, unknown>, timeoutMs?: number): Promise<T>;`: One request/response command (e.g. `config/entity_registry/get_entries`); optional in fakes.
- `subscribeEvents(type: string, handler: EventHandler): () => void`: Subscribe to any HA event type (e.g. `mobile_app_notification_action`). Returns an unsubscribe function.
- `command<T = unknown>(msg: Record<string, unknown>, timeoutMs = 5000): Promise<T>`: Sends one command and waits for its `result` (rejects when not connected, on an error or timeout).

## backend/src/index.ts

- `const homeNetwork = new HomeNetwork(settings.homeNetworks, fetch, { warn: (o, m) => app.lo`: Home network = the public IP the Pi itself has (+ home_networks): there remote access can be switched on again.
- `const kioskEnabled = settings.kiosk.key.length >= MIN_KIOSK_KEY;`: Wall display on the home network: same frontend + HA API on a second port, without Cloudflare Access.

## backend/src/kiosk.ts

- `export const KIOSK_USER: User = { email: 'siena@kiosk.local', isAdmin: false, displayName:`: Local kiosk (wall display): a second listener on the home network that serves the portal frontend and the HA API without Cloudflare Access. The wall pairs once by opening /kiosk?key=<kiosk_key>, which stores a cookie; every API request then needs that cookie and a private source address.

## backend/src/mcp/server.ts

- `clientIp: req.clientIp,`: set by the auth hook from cf-connecting-ip (Cloudflare); client-sent IP headers are not trusted

## backend/src/remote.ts

- `export const OPEN_WHEN_OFF = new Set(['/api/health', '/api/me', '/api/remote-access']);`: Remote access switch (`kill_switch_entity`, default input_boolean.portal_remote_access). Off = nothing from outside the home network: every portal API call (HA, budget, car, MCP …) answers 503 remote_disabled, except /api/health, /api/me and the switch itself. Requests from the home network (and the wall display's local port) keep working. Admins may switch it off from anywhere, but on again only from the home network (or in Home Assistant).
- `export const OPEN_WHEN_OFF = new Set(['/api/health', '/api/me', '/api/remote-access']);`: Paths that stay open while remote access is off (the portal must still be able to say so).
- `export function switchAllows(s: { state: string } | null | undefined): boolean`: Switch state → remote access allowed? Missing entity = no switch (allowed); otherwise only 'on'.
- `export class RemoteSwitch`: Cached switch state: read from HA at most every `ttlMs`; the last known value survives HA errors.
- `async enabled(): Promise<boolean>`: true = remote access allowed. No switch configured, or the entity doesn't exist in HA = allowed. Fails closed otherwise: only 'on' allows; 'off', 'unavailable', 'unknown' and "HA never answered since start" block (budget, car and MCP don't need HA, so a down HA must not open them).
- `export function homeIpv6Networks(resp: unknown): string[]`: Home IPv6 networks from Home Assistant's network adapters (WebSocket command `network`). HA Core runs on the host network, so it sees the Pi's real global IPv6 addresses; this app's container is IPv4-only, so the Cloudflare IPv6 trace below never works from here. Global unicast only (2000::/3), as /64 (or the adapter's prefix when shorter).
- `export const TRACE_URLS = ['https:`: Where the Pi itself appears on the internet (IPv4 and IPv6), asked from Cloudflare's resolver.
- `export class HomeNetwork`: "Is this client at home?": its public IP equals the home's public IPv4, or shares the home's IPv6 /64. The home addresses are detected by the Pi itself (every 10 min) plus the optional `home_networks` option.
- `setTimeout(() => void this.refresh(), 30_000).unref();`: once more shortly after start: the HA WebSocket (IPv6 adapters) is usually not connected yet

## backend/src/settings.ts

- `mcpAud: string;`: MCP server (car + budget tools): AUD of the Access app on the MCP hostname ('' = MCP off).
- `docsGithub: { repo: string; token: string };`: Shēmas pages from a private GitHub repo ("owner/name" + read-only token); repo "" = upload only.
- `plansGithub: { repo: string; token: string; cacheDir: string };`: Plāns house data + drawings from a private GitHub repo; repo "" = app off. Images cached in cacheDir.
- `foto: { immichUrl: string; apiKey: string; publicUrl: string; accessGroupId: string; pcMac`: Libeks Foto (Immich on the home PC). immichUrl '' = not set up (the tile says so). Phones are Access service tokens made with the cloudflare API token; accessGroupId '' = no group sync; pcMac '' = no Wake-on-LAN button.
- `devIdentityEmail: string | undefined;`: Local development only: skip Access and act as this email. Ignored when NODE_ENV=production.
- `export function defaultBudgetUrl(hostname: string | undefined): string`: Apps from the same HA repository share the hostname prefix `<repo hash>-`: this app runs as `<hash>-libeks-portal`, so the budget app is `<hash>-libeks-budget`. Otherwise the default.

## frontend/lib/apiProxy.ts

- `export interface ProxyEnv`: Pure logic of the Cloudflare Worker proxy that forwards /api/* (and the budget app, /budget/*) to the backend on the Pi. The backend proxies /budget/* on to the separate "Libeks Budget" HA app. Browser ──► libeks.eu (Cloudflare Access: user login) ──► this proxy ──► api.libeks.eu (Access: service token) - The user's identity is the Access JWT Cloudflare puts in `cf-access-jwt-assertion` on the incoming request. It is forwarded as `X-Portal-User-Jwt` (the backend verifies its signature). - The service token (`CF-Access-Client-Id/Secret`) lets the request through Access on api.libeks.eu. - Only an allowlist of client headers is forwarded; anything the client sends that could spoof identity (x-portal-user-jwt, cf-access-*, cookies, authorization …) is dropped.
- `export const BUDGET_SECURITY_HEADERS: Record<string, string> =`: Worker responses don't get public/_headers (that file only applies to static assets), so the budget responses get the portal's security headers here. The CSP comes from the budget app.
- `export function userAssertion(request: Request): string | null`: The user's Cloudflare Access JWT. Access puts it in the `cf-access-jwt-assertion` header for proxied origins, but for Workers on a custom domain only the `CF_Authorization` cookie carries it. Either way the backend verifies signature, issuer and audience, so a forged value is rejected there.
- `if (request.method === 'POST')`: CSRF protection for state-changing requests: only the portal's own pages may POST, and only JSON (a cross-site HTML form can't send application/json).
- `redirect: 'manual',`: Never follow redirects: an Access login redirect upstream means the service token was rejected.
- `export const DOCS_VIEW_PREFIX = '/api/apps/docs/view/';`: Private pages of the "Shēmas" app (admin-uploaded HTML with inline scripts), opened as full pages. Whatever the backend sends, they always get a CSP sandbox: an opaque origin, so their scripts can't use the portal's cookies, storage or API. Same policy as backend/src/apps/docs/routes.ts.
- `export const PLANS_DRAWING_PREFIX = '/api/plans/drawings/';`: Plāns drawing images (large JPEGs behind ETags) and Skati panorama files (content-addressed: a cached panorama /api/plans/pano/<sha>.<ext>, a render result /api/plans/renders/<job>/<file>) may be cached by the browser: their upstream cache-control is passed through. Only these image paths — every other response stays no-store. A shared-cache directive (public / s-maxage) is never passed on: the images are private.
- `export const STREAM_PATH = '/api/apps/ha/stream';`: Long-lived Server-Sent Events endpoint: the timeout must only cover the wait for response headers.
- `export function toBudgetResponse(upstream: Response, request: Request): Response`: Budget app response for the browser. Redirects pass only within /budget on this origin (e.g. /budget → /budget/); any other redirect (Access login on api.libeks.eu) means the service token failed.
- `const controller = new AbortController();`: Abort only if the headers don't arrive in time; once streaming, the body may stay open for hours.

## frontend/src/api/client.ts

- `export function reloadForLogin(): boolean`: 401 means the Cloudflare Access session expired: a full reload lets Access log the user in again. Guarded so a misconfigured backend can't cause an endless reload loop. Returns true if a reload was triggered.

## frontend/src/api/queries.ts

- `export function useSetRemoteAccess()`: Remote access switch (admins: off anywhere, on only from home). Everything else is re-read afterwards.
- `export function useHaAction()`: Sends an action. The entities cache is updated optimistically (e.g. a light flips at once), rolled back on error, replaced with Home Assistant's answer on success, and re-read shortly after.

## frontend/src/apps/car/CarBook.tsx

- `export function CarBook({ car }: { car: CarSummary })`: "Servisa grāmata": the phone's service book for one car (read-only): costs, the km line, and the timeline with category filter and search. Reminders / CBS are not synced, so they are not here.
- `<div className="flex flex-col gap-4 lg:grid lg:grid-cols-[minmax(0,1fr)_360px] lg:grid-row`: Phone: intro + costs, then the timeline, then the km line. Wide: timeline left, costs + km right.

## frontend/src/apps/car/CarFeed.tsx

- `export const KIND_COLOR: Record<string, string> =`: The car's history: scans, fault reads, mileage checks, coding backups, live recordings, notes, plus the service book's automatic entries for service functions, cleared faults and coding changes. Every row names its kind in Latvian; tap a row for its full text.

## frontend/src/apps/car/CarHud.tsx

- `const TONE_COLOR: Record<Tone, string> = { ok: HUD.green, warn: HUD.amber, bad: HUD.red, m`: Auto in the HUD theme: a dial per car (outer segments = modules that answered in the last scan, inner arc = mileage), faults and history beside it; wide screens get three columns.
- The phone needs a device token before the first sync, so the list must show without a car too.

## frontend/src/apps/car/bookView.ts

- `export const BOOK_CATEGORIES = ['repair', 'maintenance', 'part', 'inspection', 'tyres', 'c`: Pure helpers for the service book and the history feed on the Auto page (tested in test/car.test.ts).
- `export function filterBook(entries: BookEntry[], f: BookFilter): BookEntry[]`: Entries matching the filter (all words must match), order kept (newest first from the API).
- `export function feedSubject(item: Pick<FeedItem, 'title' | 'from'>): string`: The phone's English title without the kind prefix ("Coding · Light module" → "Light module").
- `export function groupFeed(items: FeedItem[], gapMs = 15 * 60_000): FeedRow[]`: Coding backups come in bursts (one per module, seconds apart) and would fill the feed: consecutive backups less than 15 min apart become one row.

## frontend/src/apps/car/view.ts

- `export const CAR_APP_PACKAGE = 'eu.libeks.car';`: Android package of the Libeks Car app: the "open on phone" link starts it (Chrome on Android).

## frontend/src/apps/docs/DocThumb.tsx

- `export function DocThumb({ seed, color }: { seed: string; color: string })`: Decorative diagram preview for a Shēmas card (the real pages can't be framed: frame-ancestors 'none').

## frontend/src/apps/docs/DocsPage.tsx

- `export function DocsPage()`: Shēmas: private pages (architecture diagrams) uploaded by an admin, opened as full sandboxed pages.

## frontend/src/apps/docs/api.ts

- `export interface DocFile`: Shēmas: private HTML pages stored in the portal database (admins only). See backend/src/apps/docs.

## frontend/src/apps/foto/FotoPage.tsx

- `function AddDeviceSheet({ open, onClose }: { open: boolean; onClose: () => void })`: Wizard: name → one-time setup values (server URL, the two header values) + steps for the Immich app.

## frontend/src/apps/foto/api.ts

- `export interface PcState`: Foto: Libeks Foto (Immich on the home PC), admins only. See backend/src/apps/foto and docs/api.md.

## frontend/src/apps/ha/ControlSheets.tsx

- `function ThermostatDial`: Round thermostat: the arc runs from TEMP_MIN to TEMP_MAX, filled up to the target (red while heating), a dot marks the current temperature; − / + are round buttons in the dial's gap.

## frontend/src/apps/ha/HaPage.tsx

- `function useMajaManifest()`: The Māja page, following the design canvas: phone = concept A (one column), wall display / wide landscape = concept C (three columns, one screen, no scrolling).
- `function useMajaManifest()`: While Māja is open, installing gives the separate "Māja" app (the Worker does the same on a direct load).
- `function PhoneView({ p, notices, liveDot, voice }: { p: Parts; notices: React.ReactNode; l`: Phone (concept A): header with clock + weather, chips, then lights, blinds, heating, gates, waste.
- `const orb = hud && voice;`: HUD phone: orb with the lights on both sides, then gates, blinds, heating; voice + phones last
- `function HudPhoneHeader({ d, now }: { d: Dashboard; now: Date })`: HUD phone header (design "Gala-Maja"): time + date, outside temperature, condition · inside average.

## frontend/src/apps/ha/PhoneOrb.tsx

- `const ORB = 236;`: Phone HUD: the orb (lights + heating rings, RUNĀ in the middle) with the lights as bands on both sides. Each band runs off the screen edge; its inner edge follows the orb (a circular mask), so the bands near the top and bottom wrap around it. Up to 8 bands (4 a side); with more lights the last band opens all of them.
- `const sub: ReactNode = extra ? '+${extra.count}' : busy ? '…' : pct !== undefined ? '${pct`: short on purpose: the middle bands are only ~75 px wide before the orb (the icon glow shows on/off)

## frontend/src/apps/ha/Tiles.tsx

- `export function CoverRowView`: One blind row: name + state, (wall: position bar), ▲ ■ ▼. Tapping the name opens the sheet.
- `export function HeatGrid({ zones, onPick, columns = 2 }: { zones: HaEntity[]; onPick: (e: `: Wall: every zone visible (2 columns); tap opens that zone's controls. Also used in the phone sheet.
- `export function GateButton`: Gate button. Phone: round icon, tap (fingerprint). Wall: big button; where the backend wants a confirmation (wall display, guests), HOLD for ~1 s instead of a dialog — the hold is the confirmation.
- `const abort = () =>`: finger moved away / the page started scrolling (touch-pan-y): drop the hold quietly, no hint

## frontend/src/apps/ha/WallHud.tsx

- `function Ring({ p, className, legend, segments }: { p: Parts; className?: string; legend?:`: Centre ring: outer arc = share of lights on, inner amber arc = share of heating zones that are heating (design "Gala-Siena", rings as in "Gala-Parskats"). The wall shows the inside temperature in the middle; the phone puts the voice button there.
- `function BlindCard({ row, p, stacked = false }: { row: CoverRow; p: Parts; stacked?: boole`: Compact blind card for a 2-column grid: name + state, ▲ ■ ▼. Tapping the name opens the sheet.
- `function CentreDial({ p }: { p: Parts })`: Dial: the heating ring is split into one arc per zone (red while heating); each zone's label sits next to its arc. Blinds as a 2-column grid.
- `const k = Math.ceil(n / 2);`: Many zones (up to ~10): compact labels in two columns beside the ring, in arc order: arcs run clockwise from the top, so the right column goes top→bottom, the left bottom→top.
- `export function WallHud({ p, notices, kiosk, live, entities }: { p: Parts; notices: ReactN`: Wall display in the HUD theme (design "Gala-Siena", 1280×800): clock/weather/waste | ring, heating, blinds | lights + gates, with a status bar at the bottom. Same controls as the classic wall layout.

## frontend/src/apps/ha/approvals.tsx

- `export function useGuestApprovals()`: Guest side of approvals: remembers pending requests, polls their status and refreshes the device list once one is approved.

## frontend/src/apps/ha/controls.ts

- `export function tapBehavior(e: HaEntity): TapBehavior`: What tapping the tile does: toggle on/off directly, open the sheet, or nothing (read-only).
- `export function actionLabel(e: HaEntity, req: HaActionRequest): string`: Human description of an action for the confirmation dialog, e.g. "atvērt" / "iestatīt 40 %".

## frontend/src/apps/ha/dashboard.ts

- `export interface Dashboard`: Splits the exposed entities into the sections of the Māja design (canvas concepts A = phone, C = wall): lights, blinds, heating, gates, waste, weather, phones.
- `export function coverTree(covers: HaEntity[]): CoverRow[]`: A blind is nested under a group when it is a member of that group AND shares the group's first word ("Ēdamzona kreisā" under "Ēdamzona visas"), so "Lielās uz ielu" stays visible next to "Abas lielās".
- `const owns = new Set(parentOf.values());`: A group that owns at least one blind lists ALL its hidden member blinds, also those owned by a sub-group ("Ēdamzona visas" shows kreisā + labā from "Ēdamzona sāni" and vidus: 3, not 1). Groups that own none ("Visas 1. stāvs", "Abas lielās") stay plain group rows.
- `export const WASTE_HORIZON_DAYS = 30;`: Waste calendars with no pick-up within this many days are hidden (e.g. bio paused for winter).

## frontend/src/apps/ha/format.ts

- `export function tileDetail(e: HaEntity): string | undefined`: One short secondary line for a compact phone tile, e.g. "75 %", "40 %", "21,5 °C → 22 °C". Returns undefined when the state label alone says enough.

## frontend/src/apps/ha/stream.ts

- `export function applyStateEvent(data: HaEntitiesResponse | undefined, entity: HaEntity): H`: Replaces (or appends) one entity in the cached list. Returns the same object when nothing changed.
- `export function useHaStream(enabled = true): StreamStatus`: Live state updates over Server-Sent Events. Patches the entities query cache on every change. Returns 'live' while the stream is open AND the backend is connected to Home Assistant; otherwise 'polling' (the entities query then polls every 10 s). The stream is closed while the page is hidden and reopened (with a refresh) when it is visible again.

## frontend/src/apps/ha/useActionRunner.tsx

- `export function useActionRunner(notify: (message: string, link?: ToastLink) => void)`: Sends actions exactly like the Māja tiles do: confirmation dialog where the entity requires it, fingerprint step-up for secure entities (bound to this action), guest approvals, and the backend's error answers (kill switch 503, step-up needed, …). Shared by the Māja and voice pages.
- `return { outcome: { kind: 'cancelled' }, retry: () => run({ ...e, requiresStepUp: true }, `: Backend says this is a secure device (e.g. a label was just added): retry with a fingerprint

## frontend/src/apps/ha/voice/VoicePage.tsx

- `export function VoicePage()`: /balss — voice commands (phone only; the wall display has no microphone). Speech → text → deterministic parser → the normal action API (fingerprint, approvals, kill switch).
- `const auto = /[?&](src=shortcut|auto=1)/.test(location.search);`: Opened from the app-icon shortcut or the Māja mic button: try to listen at once. Browsers may require a tap first — then only the big mic button is shown (no error).

## frontend/src/apps/ha/voice/parse.ts

- `export type VoiceIntent = 'on' | 'off' | 'toggle' | 'open' | 'close' | 'stop' | 'set_tempe`: Voice commands → actions. Deterministic (no AI): normalise the Latvian text, find the verb (intent), an optional number (temperature) and score the user's own entities by name, HA aliases, area and domain words ("gaismas", "vārti", "žalūzijas"). The result only says WHAT to do; execution goes through the normal action API, so every security check (fingerprint, approvals, kill switch) applies.
- `export function stem(word: string): string`: Crude stemming: drops one common ending so "vārtus", "vārti", "vārtiem" all become "vart".
- `export function stemsMatch(a: string, b: string): boolean`: Same stem, or one a prefix of the other (long stems, small difference: "virtuv" / "virtuvit"), or a one-letter slip of speech recognition on a long stem ("edamzon" / "edamzom").
- `export function findNumber(ws: string[]): { value: number; used: Set<number> } | null`: First number in the words: digits ("21", "21.5") or words ("divdesmit viens un pus" = 21.5).
- `const numberAt = intent === 'set_temperature' ? num?.used : undefined;`: the number belongs to the temperature; elsewhere it may be part of a name ("Visas 1. stāvs")
- `if ((all || plural) && (want === 'light' || want === 'blind' || want === 'fan'))`: "visas gaismas viesistabā", "izslēdz ēdamzonas gaismas": every matching light/blind (never gates)
- `.filter((s) => s.hits > 0 || (want !== null && location.length === 0))`: a match needs a name/alias/area word, or only the device word ("atver vārtus") when nothing else was said
- `export function groupLabel(text: string): string`: "Izslēdz ēdamzonas gaismas" → "Ēdamzonas gaismas"; "visas gaismas viesistabā" → "Gaismas viesistabā".

## frontend/src/apps/ha/voice/speech.ts

- `interface Alternative`: Web Speech API (SpeechRecognition / webkitSpeechRecognition), Latvian. Chrome on Android sends the audio to its own speech service; nothing goes through the portal. The portal only gets the text.
- `export function useSpeech(onFinal: (alternatives: string[]) => void)`: Listens once (until the user stops talking) and calls `onFinal` with the alternatives (best first). `start()` must usually be called from a tap; `tryAutoStart()` attempts it without one.

## frontend/src/apps/plans/Drawings.tsx

- `export function DrawingViewer({ drawing, onClose }: { drawing: Drawing; onClose: () => voi`: Full-screen viewer: pinch / wheel zoom, drag to pan, rotate in 90° steps (some photos are sideways).

## frontend/src/apps/plans/House3D.tsx

- `const M = 1 / 1000;`: 3D model (loaded lazily — three.js is only downloaded when the 3D view is opened). Units in the scene are metres: plan x → x, plan y → z, height → y. Procedural textures (textures.ts) for facade, roof, ground and floors; image-based light from RoomEnvironment.
- `function splitFaces(mesh: THREE.Mesh, minus: THREE.Material, plus: THREE.Material, edges: `: One material per wall face (caps: first half = local −z face = the wall's −n side, second half = +n side).
- `const tints = new Map<string, THREE.Material>();`: A cached copy of a material with its colour replaced (design variants: facade, roof, trim, paint).
- `c.color.set(hex);`: textured materials: the texture carries the pattern, the colour multiplies it (lighten the texture's own tone)
- `function lineAbove(line: [number, number][], cut: number): [number, number][]`: A whole wall as one shape: bottom at base, top along `line`, openings cut as holes; extruded across the thickness.
- `function lineAbove(line: [number, number][], cut: number): [number, number][]`: The part of a wall's top line above z = cut, from the first to the last crossing (the gable).
- `function glassWall(w: Wall, z0: number, z1: number, spans: { u0: number; u1: number }[])`: A glazed wall: frame posts about every 900 mm, sill, transom at 2100 above base, head, glass between (openings left free).
- `function wallTriangle(w: Wall, u0: number, u1: number, z0: number, z1: number, tri: 'u0' |`: A right triangle in a wall's plane (right angle at the bottom on side `tri`), inset by `inset` mm, v0..v1 across.
- `function underRoofs(poly: Pt[], zc: number, roofs: House['roofs']): Pt[]`: The part of a room outline where a ceiling at zc stays under every roof above it (its underside).
- `function ceilingMesh(poly: Pt[], z: number, mat: THREE.Material)`: A ceiling: one face looking down (invisible from above, so the roof-off view still shows the rooms).
- `const zc = r.ceiling ? z + r.ceiling : nextUp ? nextUp.z - 300 : z + l.height;`: ceiling: under the next floor up (its build-up ~300 mm), else at the room's own height; cut away where the roof underside comes lower (sloped ceilings follow the roof, see roofs below)
- `wg.add(wallShape(w, base, line.map(([u, z]) => [u, Math.min(z, cut)] as [number, number]),`: below the level's own wall height, and the gable part above it (hidden together with the roof)
- `if (l === sorted[0] && w.exterior && ground !== undefined && ground < base && base <= l.z `: plinth from the ground up to the wall base (also under glazed walls, e.g. the porch, so nothing floats)
- `if (l === sorted[0] && !w.exterior && !w.glazed) wg.add(wallBox(w, 0, length, -w.thickness`: inner ground-floor walls reach down to the lowest floor next to them (garage, boiler room are lower)
- `const f = wallFrame(w);`: which (indoor) room is on each side of the wall? Vote over several points: a single probe can land between two rooms, in an inner wall. No room on a side of an exterior wall = facade.
- `const plusOutside = w.exterior && !(plus.n > minus.n);`: exterior: the side with more room hits is inside (a tie puts the facade on the + side, as before)
- `const tz = s.treads.map((_, i) => s.from + ((s.to - s.from) * (i + 1)) / s.steps);`: the handrail follows the treads under it (the nearest one where the line runs along an edge)
- `const under = new THREE.Mesh(geo.clone(), ROOF_UNDERSIDE);`: underside: white plaster (sloped ceilings inside, soffits outside), one roof build-up lower
- `const inner = new THREE.Group();`: seen from inside: a pine frame with daylight in it, on the plaster underside (the light well)
- `function balustrade(line: Pt[], baseZ: (p: Pt) => number, height: number, mat: THREE.Mater`: Wooden balustrade along a polyline: square balusters every ~120 mm, a handrail on top, newel posts at the corners. baseZ(p) gives the walking surface under p (constant on a gallery, the treads on a stair).
- `const loc = house.meta.location ?? DEFAULT_LOCATION;`: Real sun: azimuth/elevation for the house location and moment; dusk light below the horizon.
- `const cam = new URLSearchParams(window.location.search).get('cam')?.split(',').map(Number)`: ?cam=x,y,z,tx,ty,tz (plan mm, z = height): a fixed view, e.g. for checking one spot or a screenshot

## frontend/src/apps/plans/InfoSheet.tsx

- `export function LayerStack({ buildup }: { buildup: Buildup })`: Layers drawn as a section: bar height follows the thickness (with a minimum so films stay visible).
- `function SashDiagram({ width, height, transom, sashes }: { width: number; height: number; `: Window / door sash layout as seen from outside: dashed lines meet at the hinge side (turn), at the top (tilt), diamond = pivot.

## frontend/src/apps/plans/Maintenance.tsx

- `export function Maintenance()`: Apkope: maintenance grouped Overdue / This month / Later, "done" log, own tasks, AI proposals.

## frontend/src/apps/plans/PainPoints.tsx

- `export function PainPoints({ house }: { house: House | undefined })`: Problēmas: the owner's own pain points, most annoying first, with the ideas that address them.

## frontend/src/apps/plans/PanoViewer.tsx

- `const VS = '#version 300 es`: 360° panorama with jump markers and instant recolouring (WebGL2, no libraries). Recolour: beauty × T(L·A·k + G) / T(L·A + G) with the render's own light (L), gloss (G) and albedo (A) passes and the surface mask, so light and shadows stay; T = AgX curve. See the render tool for the pass encoding.

## frontend/src/apps/plans/Plan2D.tsx

- `export function Plan2D`: 2D plan of one level (or the site), drawn in millimetres inside a pan/zoom transform. Every tappable shape carries data-sel; the tap handler turns it into a Selection.
- `const xs = r.polygon.map((q) => q[0]);`: shrink the name to fit the room (down to 9 px); hide it until zoomed in if it still does not fit
- `function UText({ x, y, dy = 0, rotate, children, ...rest }: { x: number; y: number; dy?: n`: Text that stays upright inside the y-flipped plan group. (x, y) = plan mm; dy = offset in screen direction (down positive, in the same units as fontSize); rotate = degrees, screen sense.
- `function Dims({ house, px, b }: { house: House; px: Helpers['px']; b: { minX: number; minY`: Grid axes with bubbles + dimension chains above (max plan y, drawn up) and to the left, like the drawings.

## frontend/src/apps/plans/PlansPage.tsx

- `const [heat, setHeat] = useState(() => qp.get('heat') === '1');`: ?heat=1, ?walk=1 (or x,y,heading° in plan mm), ?sun=2026-06-21T15:30 — for links and screenshots

## frontend/src/apps/plans/Skati.tsx

- `export default function Skati({ house }: { house: House })`: Skati: walk through the 360° renders; day/evening; a variant's colours live, its materials as a PC render.

## frontend/src/apps/plans/api.ts

- `export const HOUSE_URL = '/api/plans/house';`: Plāns: the house model (one JSON for 2D and 3D) and the photographed drawing sheets. The data lives in a private repo and is synced by the backend; nothing about the real house is in this repo.

## frontend/src/apps/plans/care.ts

- `const BASE = '/api/plans';`: Ieteikumi / Problēmas / Apkope data. Repo suggestions + the owner's own entries come from the backend; AI (MCP) can only propose ideas and tasks, which the owner accepts or rejects here.
- `export function sortIdeas(ideas: Idea[]): Idea[]`: Cheap and easy first: status (proposals, planned, ideas, done, rejected), effort, then the lower cost.
- `export function groupTasks(tasks: TaskView[]): Record<TaskGroup, TaskView[]>`: Overdue / due this month (or never done) / later; AI proposals on their own; rejected left out.

## frontend/src/apps/plans/geometry.ts

- `export function signedArea(poly: Pt[]): number`: Plain geometry for the 2D plan and the 3D model (millimetres, plan coordinates). No three.js here.
- `export function wallOutline(w: Wall): Pt[]`: Wall outline as a rectangle. Ends are extended by half the thickness so two walls that meet at a corner (centrelines ending in the same point) close the corner without a notch.
- `export function hingeAtB(o: Opening, spec: OpeningSpec): boolean`: True when the door hinge is at the wall.b end of the opening: the opening's own hingeEnd (read from the drawing) wins over the spec's hinge side (u grows from wall.a, so spec hinge "right" = the b end, as before).
- `export function cutWall(length: number, height: number, holes: { u0: number; u1: number; z`: Cut openings out of a wall face: returns the solid pieces left over — full-height piers between openings, plus a lintel above and a parapet below each opening. Openings are clamped to the wall; overlapping openings are merged into one hole.
- `export function wallPieces(wall: Wall, level: Level, specs: Record<string, OpeningSpec>): `: Wall pieces for the 3D model; the corner extension (half thickness) is added to the end pieces.
- `export function roofHeightAt(roof: Roof, p: Pt): number`: Roof surface height (mm) at a plan point: falls linearly from the ridge to the furthest eave.
- `export function gableProfile(wall: Wall, topZ: number, roof: Roof): [number, number][]`: Gable fill above a wall: the triangle (or trapezoid) between the wall top and the roof surface, in wall coordinates (u along, z absolute). Empty when the roof is not above the wall top there.
- `export function bearingVector(northDeg: number, bearing: number): Pt`: Plan vector (+y up) of a compass bearing (degrees clockwise from north), given meta.northDeg = degrees clockwise from plan +y to true north.
- `export function planToWorld(p: Pt, z: number): [number, number, number]`: Plan (x, y, level z) in mm → three.js world (x, y, z) in metres: x → x, z → y (up), y → −z. That keeps the model non-mirrored (plan +y = away from a camera on the default +z side).
- `export const PLAN_TO_WORLD_SCALE: [number, number, number] = [1, 1, -1];`: The 3D meshes are built in a local frame (x, z, y) — plan y → local +z — and the root group is scaled by PLAN_TO_WORLD_SCALE so local +z becomes world −z (three.js flips face winding for negative scale).
- `export function flippedRect(minX: number, minY: number, maxX: number, maxY: number): [numb`: 2D SVG: plan +y is drawn UP. Screen = (vx + s·x, vy − s·y). Bounds in plan mm → the rectangle to fit in the flipped space (y' = −y).
- `export function wallTopLine(wall: Wall, wallTop: number, roofs: Roof[], covered: boolean, `: Top edge of a wall in (u, z absolute), sampled along the wall incl. the corner extension. - Under a higher floor (covered): flat at the wall's own top. - Exterior wall with a roof above: follows the roof (fills gables, never pokes through). - Interior wall with a roof above: its own top, but never above the roof.
- `const above = roofs.filter((r) => Math.max(roofHeightAt(r, wallPoint(wall, uc)), r.eaveZ) `: lowest roof across the wall thickness, so a sloping roof never shows the wall's outer edge only roofs above this wall count (a lower roof next to it — porch, garage — must not cut it away)

## frontend/src/apps/plans/panoData.ts

- `export interface PanoSurface { index: number; slot: string; surface: string; albedo: strin`: Skati: 360° panoramas of the house rendered on the home PC (data synced by the backend from the private repo, see backend/src/apps/plans/panoramas.ts) and renders of design variants from the PC render queue.
- `export function shownSet(view: PanoView, time: TimeOfDay, job?: RenderJob | null): ShownSe`: The set to show: a finished render of the variant if there is one, else the synced panorama.
- `export function variantColours(house: House, surfaces: PanoSurface[], overrides: Override[`: Paint colours a variant gives the surfaces of this panorama, applied live by the recolour shader: room:<id> wallColor, material:<room>/wall with a #hex or a paint (kind wall) from the library, and the same for ceilings. Tiles, floors and anything else need a real render.
- `export function projectDot`: Screen position (0..1) of the jump marker for another viewpoint, or null when behind / off screen. Panorama orientation: yaw 0 = plan +y, clockwise; pitch up positive; z up.
- `const dz = Math.max(to.floor, from.floor) - (from.floor + from.eye) + Math.min(dist * 0.04`: a marker on the floor at the other point (raised a little for far ones so they stay visible)

## frontend/src/apps/plans/schema.ts

- `export type Mm = number;`: House data contract for the Plāns app (types only — the house data itself lives in a private repo and reaches the browser through GET /api/plans/house). Keep in step with the private repo's house/schema.ts.  Units: millimetres. Plan coordinates: x grows from axis 1 toward axis 9, y grows from axis A toward axis G. Draw with +x right and +y UP (axis G at the top) — the real, non-mirrored view. In three.js: x → x, y → −z, z (level) → y. z = level in mm relative to ±0.000 (ground floor finish). Text shown to the user is Latvian.
- `export interface Sash { width: Mm; opens: 'fixed' | 'turn' | 'tilt' | 'tilt-turn' | 'pivot`: One sash / leaf of a window or door. Opening: fixed, turn (side-hung), tilt (bottom-hung), tilt-turn, pivot (roof window), door leaf.
- `shape?: 'rect' | 'triangle';`: triangle: right angle at the bottom, high side toward the higher end of the wall top (gable windows)
- `voids?: { id: string; name?: string; polygon: Pt[]; note?: string }[];`: Openings in this level's floor slab (stairwell): the ceiling of the level below is cut there.
- `hingeEnd?: 'a' | 'b';`: Wall end the door hinge is at ('a' = toward wall.a, 'b' = toward wall.b), read from the drawing's swing arc. Overrides the spec's hinge for this door; the handle and the light switch go on the other (latch) side.
- `treads?: Pt[][];`: Optional explicit tread outlines, bottom to top; tread i sits at from + (to − from)·(i+1)/steps.
- `stringers?: Pt[][] }`: Stringer lines (plan), one per straight run; the beam slopes from the tread at its start to the tread at its end.
- `category?: 'built-in' | 'furniture' | 'appliance' | 'electronics';`: What it is for the interior layers: built-ins stay with the house, furniture/appliances/electronics move.
- `export interface Override { target: string; field: string; value: string | number }`: One change on top of the as-built data, e.g. {target:"roof:main", field:"covering", value:"…"}. Render targets (Skati renders; 2D/3D show the colour): material:<room id>/<floor|wall|ceiling>  field "material", value = materialLibrary id or #rrggbb furniture:<fixture id>                   field "asset" | "color" | "hidden" | "yaw" kitchen                                  field "worktop" | "fronts" (library id) | "handle" | "plinth" | "worktop_mm" kitchen:<fixture id>                     field "front" (library id or #rrggbb) | "finish" (matt | gloss | wood)
- `export interface Drawing`: A photographed drawing sheet: GET /api/plans/drawings → { drawings: Drawing[] }; image bytes from /api/plans/drawings/:id.

## frontend/src/apps/plans/sun.ts

- `export function sunPosition(date: Date, lat: number, lon: number): { azimuth: number; elev`: Sun position (NOAA simplified algorithm, accuracy ~0.5°, plenty for shadows). Returns the azimuth (degrees clockwise from true north) and elevation (degrees above the horizon).
- `export const DEFAULT_LOCATION = { lat: 56.95, lon: 24.1 };`: Generic Latvia when the house data has no location (the real one is only in the private data).

## frontend/src/apps/plans/textures.ts

- `const SIZE = 512;`: Procedural textures drawn on a canvas (no image downloads). Every texture covers 1 × 1 m and repeats; mesh UVs are in metres, so one tile = one metre.
- `export function paintColor(finish: string | undefined): string | null`: Paint colour from a Latvian wall-finish text ("Gaiši pelēka krāsa", "… augšā krēmkrāsa"): the colour of the upper / main part. null when the text names no colour (tiles, panelling …).

## frontend/src/apps/plans/usePanZoom.ts

- `export function usePanZoom(opts: { minS?: number; maxS?: number; onTap?: (target: Element,`: Pan (one finger / mouse drag), pinch zoom (two fingers) and wheel zoom for a container. A pointer that did not move is a tap: `onTap` gets the element under it (no pointer capture until the pointer really moves, so taps still hit the element underneath).

## frontend/src/apps/plans/variants.ts

- `export function applyVariant(house: House, variant: Pick<Variant, 'overrides'> | null | un`: Design variants: a list of overrides on top of the as-built house. The as-built data is never changed; applyVariant returns a new house. Targets: "<kind>:<id>"  kind = room | wall | opening | fixture | stair | roof | level   (searched on every level) "spec:<id>"    an opening spec (window/door type) "buildup:<id>" "style"        house-wide look: facade, roof, trim (window frames), plinth colours "meta" | "site" Field: a dotted path inside that object, e.g. "color", "finishes.floor", "covering". Furniture (target "fixture:<id>"), applied in order: place   "x,y" or "x,y,turn"  move the piece's centre to x,y (mm); turn = degrees counter-clockwise size    "w,d" or "w,d,h"      new width × depth (× height) in mm, same centre and direction remove  any value             take the piece out New piece (target "level:<id>"): addFixture  JSON {"id","kind","name","x","y","w","d","h"?,"turn"?,"z"?,"color"?,"category"?,"link"?} Render targets (Skati; here only their colour shows): "material:<room>/<floor|wall>" (library id or #hex → floorColor / wallColor), "furniture:<id>" color / hidden, "kitchen:<id>" front → that fixture's colour. Extra insulation outside (target "buildup:<id>"): addOutside  mm, or JSON {"mm", "layers"?: [{name, thickness?, material}], "at"?: index} every exterior wall with this build-up grows outward by mm (the inside face stays put, windows move out with the wall centre); the layers go into the build-up at index "at"

## frontend/src/apps/plans/walk.ts

- `export const EYE = 1600;`: Walk-through: where the floor is under a point and whether a step would go through a wall. Pure functions on the house data (mm), so they can be tested without three.js.
- `export function floorsAt(house: House, p: Pt): number[]`: All floor heights under p: rooms of every level, stair treads, decks, paving and the ground.
- `export const FOOT = 120;`: Feet are not a point: floors this close around p count too (bridges small gaps between a stair and a floor).
- `export function floorAt(house: House, p: Pt, z: number): number | null`: The floor to stand on at p when coming from height z: the highest one that is not more than a step above.
- `export function blocked(house: House, p: Pt, z: number): boolean`: True when standing at p (feet at z) would be inside a wall, except where a door lets you through.
- `export function move(house: House, p: Pt, z: number, q: Pt): { p: Pt; z: number }`: One move from (p, z) toward q. Slides along walls (tries x and y separately) and refuses drops or climbs higher than a step. Returns the new position and floor height.

## frontend/src/auth/fingerprint.ts

- `export async function fingerprintFor`: Asks the phone for a fingerprint for exactly this action and returns the signed response. The server binds the challenge to entity + action + value, valid for 60 s and single use.
- `export const cancelFingerprint = () => WebAuthnAbortService.cancelCeremony();`: Closes an open fingerprint prompt (the pending `fingerprintFor` rejects with an AbortError).
- `export async function registerThisPhone(code: string, deviceName: string): Promise<Fingerp`: Steps 2+3: code → registration options → phone creates a key (fingerprint) → server stores it.
- `export function deviceNameFromUA(ua: string, platform?: string): string`: A readable default name for this device, e.g. "Android tālrunis", "iPhone", "Windows dators".

## frontend/src/components/BottomSheet.tsx

- `let idleCloseMs = 0;`: Close sheets after this long without a touch/key (0 = never). The wall display (kiosk) turns it on, like the old HA wall dashboard's popup timeout, so a popup never stays open for hours.
- `export function BottomSheet`: Phone-first bottom sheet: slides up from the bottom (thumb zone), closes on backdrop tap, Esc or the close button, moves focus into the sheet and restores it afterwards.

## frontend/src/components/Layout.tsx

- Compact sticky top bar; extends under the status bar when installed as an app. The wall display (kiosk) has nothing to navigate to, so it gets the whole screen.

## frontend/src/components/RemoteSwitch.tsx

- `export function RemoteSwitch({ remote, onMessage, className = '' }: { remote: RemoteAccess`: Remote access switch for admins: hold to switch OFF (from anywhere); switching ON again only works on the home network. Everyone else only sees it while it is off.

## frontend/src/components/hud/rings.tsx

- `export const HUD = { cyan: '#39d0ff', violet: '#8b9dff', amber: '#ffb347', green: '#46f0b0`: Drawing parts for the HUD ("JARVIS") pages: segmented rings, tick rings, arcs and a countdown ring. Angles are in degrees, 0 = top, clockwise. Colours are fixed hex values (the HUD palette), as on the launcher dial, so every page reads the same.
- `export function HudPageHead({ title, sub, back = '/', backLabel = t.back, ring, actions }:`: HUD page title row: back button, optional ring, title and a mono subline, actions on the right.

## frontend/src/components/useHold.ts

- `export function useHold({ ms, onHold, onTap, enabled = true }: { ms: number; onHold: () =>`: Press-and-hold: `onHold` fires after `ms` while the pointer stays down; a short press calls `onTap` instead. Spread `handlers` on the element; `holding` drives a progress fill. A keyboard "click" (no pointer) counts as a tap.

## frontend/src/i18n/vocative.ts

- `const isFeminine = (word: string) => /[ae]$/i.test(word);`: Latvian greeting forms. Masculine names and surnames drop the final -s / -š in the vocative (Jānis → Jāni, Edgars → Edgar, Mārtiņš → Mārtiņ, Ingus → Ingu); feminine ones (-a, -e) stay as they are. A name whose first word ends in -a / -e is taken as feminine: "Sveika" instead of "Sveiks". Other endings (foreign names) are left unchanged.

## frontend/src/index.css

- `@theme`: Portal design tokens — the single source of the shared look. Every app uses these via Tailwind utilities (bg-surface, text-muted, border-line, text-accent …).
- `@font-face`: HUD theme (data-theme="hud" on <html>, see src/theme/theme.ts): the same tokens, redefined. Components restyle through these; structural differences use the `hud:` variant below. Fonts are self-hosted (public/fonts, SIL OFL) — the CSP allows fonts from this origin only.
- `:root[data-theme='hud'].orb,`: `jarvis` (set by Layout on every HUD page except the phone Māja page) = the same rounded look as the JARVIS launcher. HUD on the wall display ("orb"): the round dial is the centrepiece, so everything around it is rounded too: pill cards, round buttons, no cut corners. WallHud sets the `orb` class on <html> while it is shown, so the sheets (popups) follow as well; phones keep the angular HUD.
- `@custom-variant wall (@media (min-width: 1100px) and (orientation: landscape));`: Wall display (Waveshare 10.1", 1280×800 landscape kiosk) and other wide landscape screens: the same URL switches to a one-screen layout without scrolling (`wall:` utilities).
- `-webkit-tap-highlight-color: transparent;`: Phone-first: no grey flash on tap, no double-tap zoom delay, no bounce into browser chrome
- `@utility tap`: Mobile design rules (shared by all apps): - phone first: 2-column tiles on phones, more columns only on wider screens - every tappable element ≥ 44 px (use the `tap` utility for feedback) - primary actions in the lower half of the screen (thumb zone): use bottom sheets, not top menus - respect safe areas (notch, gesture bar) via the `pt-safe` / `pb-safe` utilities

## frontend/src/pages/LauncherPage.tsx

- `return isPortalRoute(app.path) ?`: Separate apps behind the portal (e.g. /budget/) need a full page load, not a client-side route.

## frontend/src/pages/admin/ApprovalCard.tsx

- `export function ApprovalCard({ approval, onError, big = false }: { approval: Approval; onE`: One guest request with big Atļaut / Noraidīt buttons (used on /approve/:id and in the admin tab).

## frontend/src/pages/admin/ApprovePage.tsx

- `export function ApprovePage()`: /approve/:id — opened from the phone notification ("Atvērt"). Works from anywhere via the portal.

## frontend/src/pages/admin/GuestsTab.tsx

- `const pick = (p: PastGuest) =>`: Earlier guest: fill name + email and tick the devices of their last grant that still exist.

## frontend/src/pages/admin/UsersTab.tsx

- `const budgetEnabled = useMe().data?.apps.some((a) => a.id === 'budget') ?? false;`: Admins see every enabled app in /api/me, so this tells whether the budget app is switched on.

## frontend/src/pages/admin/api.ts

- `export async function createGuest(g: NewGuest, sign: typeof fingerprintFor = fingerprintFo`: Creates a guest. A grant with a gate / garage / door needs the admin's fingerprint: the server answers 409 stepup_required, then the phone signs a challenge bound to the guest's email and we send again.

## frontend/src/pages/admin/guestForm.ts

- `export function guestGroups(entities: HaEntity[]): [GuestGroup, HaEntity[]][]`: Device groups for the guest form: gates/doors (secure) first, then the usual domain groups.
- `export function presetUntil(preset: Exclude<DurationPreset, 'custom'>, now: Date): Date`: End of the guest window for a preset. "tonight" = today 23:00 local time; if it's already past 22:00, tomorrow 23:00 (so the guest gets at least an hour).
- `export function pastGuests(guests: { email: string; name: string; entities: string[]; crea`: Earlier guests, one per email (latest grant wins), newest first — for quick picks in the form.

## frontend/src/pages/launcher/JarvisLauncher.tsx

- `const APP_COLOR: Record<string, string> = { ha: '#39d0ff', budget: '#46f0b0', car: '#ffb34`: HUD launcher ("JARVIS"): the apps sit as glowing orbs on a multi-ring dial with live readouts in the core; left = greeting, weather and the remote access switch, right = today's one-liners. Wide screens get three columns; phones stack dial → today → the rest.
- `return isPortalRoute(app.path) ?`: Separate apps behind the portal (e.g. /budget/) need a full page load, not a client-side route.

## frontend/src/pages/launcher/summary.ts

- `interface BudgetStatus`: Live one-liners for the launcher (HUD "orb"): each app's data comes from the API that app already uses, and only for apps the user has. Nothing is fetched while remote access is off and the device is away from home (every call would be 503 anyway).
- `interface BudgetStatus`: Libeks Budget /api/status, only the fields the launcher shows. Money is in CENTS (the budget web API).
- `export const eur = (v: number) =>`: Whole euros like the budget app ("25 €"), but cents below 10 € so a small amount doesn't read as 0 or 1 €.

## frontend/src/pages/profile.ts

- `export function isPortalRoute(path: string): boolean`: Launcher tiles: the portal's own pages (/apps/…) are client-side routes; separate apps behind the portal (e.g. /budget/, served by the Worker proxy) need a full page navigation.

## frontend/src/theme/theme.ts

- `export const THEMES = ['klasisks', 'hud'] as const;`: Visual themes. "klasisks" = the original dark look, "hud" = cyan sci-fi HUD (Exo 2 + JetBrains Mono, grid background, scan line). The choice is per device (localStorage); the wall display defaults to HUD. Colours/fonts/radii come from CSS variables in index.css (`:root[data-theme='hud']`), so most components restyle without code; components use the `hud:` variant for the rest.
- `export const KIOSK_DEFAULT_THEME: Theme = 'hud';`: The wall display (kiosk) starts in HUD; open it once with `?theme=klasisks` to change that.
- `export const KIOSK_KEY = 'libeks:kiosk';`: remembered once the device turned out to be the wall display (so the next load starts in HUD at once)
- `export function themeFromQuery(search: string): Theme | null`: `?theme=hud` / `?theme=klasisks` in the URL (e.g. the wall display's start URL), else null.
- `export function initTheme(): void`: Called once before React renders: applies the URL / saved theme (no flash of the wrong theme).
- `export function applyKioskDefault(): void`: Once we know the device is the wall display: use HUD unless something was chosen explicitly.

## frontend/worker/index.ts

- `import { isBudgetPath, proxy, type ProxyEnv } from '../lib/apiProxy';`: Cloudflare Worker entry for libeks.eu. Only functions may be exported here (workerd treats named exports as entrypoints). - /api/*  → proxy to the backend on the Pi (logic in lib/apiProxy.ts, unit-tested) - /budget, /budget/* → same proxy; the backend forwards it to the separate budget app (full page, not the SPA) - /apps/ha, /apps/ha/* → the SPA, but linking the "Māja" manifest, so installing from there gives a separate Māja app - else    → static frontend from ./dist (SPA fallback configured in wrangler.jsonc)
- `const CANONICAL_HOST = 'libeks.eu';`: Canonical host: passkeys (WebAuthn) are bound to one origin, so www redirects to the apex.
