# API contract (frontend ⇄ backend)

The browser only ever talks to `https://libeks.eu`. Cloudflare Access protects the whole site
(Google login). A Cloudflare Worker forwards `/api/*` (and the budget app, `/budget` + `/budget/*`, see
"Budget app" below) to `https://api.libeks.eu` and adds:

| Header | Set by | Meaning |
|---|---|---|
| `CF-Access-Client-Id` / `CF-Access-Client-Secret` | Worker proxy (service token) | lets the request through Access on `api.libeks.eu` |
| `Cf-Access-Jwt-Assertion` | Cloudflare Access on `api.libeks.eu` | proves the request passed Access (service token JWT, aud = API app) |
| `X-Portal-User-Jwt` | Worker proxy, copied from the user's own `Cf-Access-Jwt-Assertion` | **who the user is** (aud = portal app, `email` claim) |

The backend verifies **both** JWTs against `https://<team>.cloudflareaccess.com/cdn-cgi/access/certs`.
Authorization (which apps a user may open) lives in the backend database.

All responses are JSON. Errors: `{ "error": "<code>" }` with status 401 (not authenticated),
403 (not allowed), 404, 502 (Home Assistant unreachable).

## Endpoints

### `GET /api/health` (no auth)
```json
{ "status": "ok", "version": "0.1.0", "access": true, "ha": "ok" }
```
`ha`: `"ok" | "unreachable" | "not_configured"`

### `GET /api/me`
```json
{
  "email": "user@example.com",
  "displayName": "Jānis",
  "isAdmin": true,
  "apps": [
    { "id": "ha", "name": "Māja", "description": "Home Assistant", "icon": "home", "path": "/apps/ha" },
    { "id": "budget", "name": "Budžets", "description": "Mājas budžets", "icon": "wallet", "path": "/budget/" }
  ]
}
```
`displayName` is `null` until the user sets it. `isGuest` is `false` for regular users.
`apps`: admins get every enabled app, users the ones granted to them. `budget` is listed only while the
budget proxy is configured (`budget_shared_key` set). A `path` under `/apps/` is a portal route; any other
path (`/budget/`) is a separate app and is opened with a full page navigation.

Guests (see "Guests" below) get
`{ "email", "displayName": "<name the admin gave>", "isAdmin": false, "isGuest": true, "validUntil": "<ISO>", "apps": [ha] }`.

Everyone except the wall display also gets `"remote": { "enabled", "atHome", "canTurnOff", "canTurnOn" }`
(see "Remote access switch" below).

### Remote access switch
`kill_switch_entity` (default `input_boolean.portal_remote_access`; missing in HA = on) anything but **on** (off, `unavailable`, `unknown`, or HA not answering since the portal started) means
nothing works from outside the home network: every request except `GET /api/health`, `GET/POST /api/me`
and `/api/remote-access` answers `503 { "error": "remote_disabled" }` — HA, budget (`/budget/*`),
car history and sync, Shēmas, admin and MCP alike (non-GET attempts are audited). Open HA live streams
from outside end when the switch turns off. The wall display port and requests from the home network keep
working. The state is read from HA at most every 3 s (last known value kept while HA is unreachable). Which requests are public, car sync or MCP, and this list of open paths, are decided by the **route Fastify matched**, not the raw URL, so percent-encoded paths get no special treatment.

Home network = the client's public IP (`X-Portal-Client-Ip` set by the Worker from `cf-connecting-ip`;
`cf-connecting-ip` for `/mcp` and `/api/car/sync`) equals the Pi's own public IPv4 or shares its
IPv6 /64. The Pi detects them itself every 10 min: the public IPv4 from `https://1.1.1.1/cdn-cgi/trace`, the IPv6
networks from Home Assistant's network adapters (WebSocket `network`; HA Core sees the host, this app's container
is IPv4-only, so phones on the home Wi-Fi that use IPv6 would otherwise not count as home);
option `home_networks` adds IPs / CIDRs. Note: with carrier-grade NAT at home, other customers sharing the
public IPv4 also count as "home" (they still need a portal login).

- `GET /api/remote-access` → `{ "enabled", "atHome", "canTurnOff", "canTurnOn", "ip"? }` (`ip`: admins only, the address the
  portal sees for this device).
- `POST /api/remote-access` `{ "enabled": boolean }` (admins only): off from anywhere, on only from the home
  network (403 `not_at_home`). Calls `homeassistant.turn_on/turn_off`, audits (`remote_on`/`remote_off`)
  and sends a security notice. Errors: 403 `forbidden`, 404 `no_switch`. Answer: the new state.

### `POST /api/me` (also accepts `PUT`)
Request (JSON): `{ "displayName": "Jānis" }` — trimmed, whitespace collapsed, 1–40 characters,
no control characters. Response: same as `GET /api/me`. Errors: 400 `invalid_name`
(or `bad_request` when the body shape is wrong).

### `GET /api/apps/ha/entities` (requires app `ha`)
Only entities the portal exposes (see "Which entities" below).
```json
{
  "remoteEnabled": true,
  "entities": [
    {
      "entityId": "light.virtuve",
      "domain": "light",
      "name": "Virtuve",
      "state": "on",
      "attributes": { "brightness": 180 },
      "lastChanged": "2026-11-29T20:01:00Z",
      "controls": ["turn_on", "turn_off", "toggle", "set_brightness"],
      "requiresConfirm": false,
      "requiresStepUp": false,
      "secure": false,
      "area": "Virtuve"
    }
  ]
}
```
- `name`: HA's friendly name without the device-name prefix ("Output 1 Virtuve" → "Virtuve"), unless the short name would clash with another exposed entity (two gates whose entities are both "Home" keep "Pagalma vārti Home" / "Garāžas vārti Home").
- `area`: the entity's HA area (or its device's area); omitted when none. Area and device are
  resolved through `POST /api/template` (`area_name`, `device_attr`) and cached for 5 minutes.
- `aliases`: the entity's HA aliases (Settings → Entities → Voice assistants → Aliases), used by the
  voice commands page (`/balss`); omitted when none. Read over the WebSocket API
  (`config/entity_registry/get_entries`) together with the area; on errors the last known ones are kept.
- `secure`: gate / garage / door (also `true` for guests, who get approvals instead of `requiresStepUp`);
  the UI shows these in their own section.
- `remoteEnabled`: `false` when the remote access switch is off (see "Remote access switch"); from outside
  the request is then already 503, so in practice this is `true` (home network or switch on). A missing
  switch entity counts as on.
- `controls`: actions this user may perform on this entity (empty = read-only: user has role
  `viewer`, remote control is off, or the domain has no supported actions).
- `requiresConfirm`: the UI must ask "are you sure?" and send `"confirm": true`.
- `requiresStepUp`: secure device (gate, garage, door). Every action needs a fingerprint step-up
  (see "Fingerprint step-up" below); the confirmation dialog is then not required. Only when the
  backend runs without WebAuthn (no `webauthn` config) does secure fall back to `requiresConfirm`.

#### Which entities

| Set | Sources |
|---|---|
| exposed | `ha_entities` ∪ members of labels `label_visible` (`portal`), `label_confirm` (`portal-confirm`), `label_secure` (`portal-secure`) |
| confirm | `ha_confirm_entities` ∪ `label_confirm` members |
| secure  | `ha_secure_entities` ∪ `label_secure` members ∪ covers with `device_class` gate / garage / door |

Label members are read through HA's template API (`label_entities('<label>')`) at most once a
minute; on errors the last known members are kept.

Supported actions per domain:

| Domain | Actions | `value` |
|---|---|---|
| `light` | `turn_on`, `turn_off`, `toggle`, `set_brightness` | brightness 1–100 (%) |
| `switch`, `input_boolean`, `fan` | `turn_on`, `turn_off`, `toggle` | — |
| `cover` | `open`, `close`, `stop`, `set_position` | position 0–100 (%) |
| `climate` | `set_temperature` | °C, 5–30, step 0.5 |
| `script` | `turn_on` (e.g. a script calling `rest_command.open_village_gate`) | — |
| `button` | `press` | — |

Read-only entities shown by the Māja page (expose them with the `portal` label): `weather.*` (current
condition + `temperature`), `calendar.*` (waste collection: `message`, `start_time`, `all_day` of the
next event), `sensor.*` with `device_class: battery` (phone batteries), other sensors. Exposed
attributes: `brightness`, `current_position`, `current_temperature`, `temperature`, `hvac_action`,
`unit_of_measurement`, `device_class`, `entity_id` (cover-group members), `message`, `start_time`,
`all_day`; everything else is dropped.

### `GET /api/apps/ha/forecast/:entityId` (requires app `ha`)
Daily forecast of an exposed `weather.*` entity (HA `weather.get_forecasts`, cached 30 min):
`{ "forecast": [{ "datetime": "2026-12-01T…", "condition": "cloudy", "temperature": -2.4, "templow": -4.8 }] }`
(max 7 days). 404 for anything that is not an exposed weather entity.

### `POST /api/apps/ha/actions` (requires app `ha`, role ≠ `viewer`)
Request (JSON):
```json
{ "entityId": "cover.uz_ielu", "action": "set_position", "value": 40, "confirm": false }
```
For `requiresStepUp` entities add `"stepUp": <AuthenticationResponseJSON>` (from `startAuthentication`).
Optional `"source": "balss"` marks a voice command: it changes nothing about the checks (whitelist,
confirmation, fingerprint, guest approval, kill switch) and only shows up in the audit log as
`result` + ` (balss)`, e.g. `ok (balss)`.
Response 200 — the entity after the action (same shape as in `/entities`):
```json
{ "entity": { "entityId": "cover.uz_ielu", "state": "opening", "...": "..." } }
```
Errors:
| Status | `error` | When |
|---|---|---|
| 400 | `invalid_action` | action not supported for the domain, or `value` missing / out of range |
| 403 | `forbidden` | entity not whitelisted, or user is `viewer` |
| 403 | `stepup_failed` | fingerprint response invalid, expired (60 s), already used, or for another entity/action/value |
| 409 | `confirmation_required` | entity needs confirmation and `confirm` was not `true` |
| 409 | `stepup_enrollment_required` | secure entity, but the user has no registered phone |
| 409 | `stepup_required` | secure entity and no `stepUp` was sent |
| 429 | `rate_limited` | more than 30 actions per minute per user |
| 502 | `ha_unavailable` | Home Assistant did not respond |
| 503 | `remote_disabled` | the kill switch is off |

Every action (allowed or rejected) is written to the backend audit log.
A successful action can send a notification (`notify_service`, e.g. `notify.mobile_app_phone`;
empty = HA persistent notification), e.g. "Jānis: Virtuve — ieslēgt". Two filters, both must match:
`notify_on` = which actions (`all` | `secure` = secure entities such as gates only | `none`) and
`notify_from` = whose (`guests` (default) | `others` = everyone except admins, incl. the wall display |
`everyone`). A failed notification never fails the action.
POST requests must come from the portal's own origin (the proxy rejects cross-site POSTs).

`car_gate_radius_m` (50–5000, default 500) = how close to HA's `zone.home` a phone must be for `near-home` gates from Android Auto.

### `GET /api/apps/ha/stream` (requires app `ha`) — live updates
Server-Sent Events (`content-type: text/event-stream`). The backend keeps one WebSocket connection to
Home Assistant (`subscribe_events: state_changed`) and forwards changes of **allowed entities only**.

```
event: hello
data: {"connected":true}        ← first message; repeated whenever the backend↔HA link goes up/down

event: state
data: { …same shape as one item of /entities (incl. controls, requiresConfirm)… }

: ping                          ← heartbeat every 25 s (keeps Cloudflare from closing an idle stream)
```
- Max 5 concurrent streams per user (else 429 `rate_limited`).
- The Worker proxy applies its 10 s timeout only until the response headers arrive.
- Frontend: the page is "live" while the stream is open and `connected` is true (polling every 60 s as a
  safety net); otherwise it falls back to polling every 10 s and retries the stream with backoff
  (2 s → 60 s). The stream is closed while the page is hidden and reopened (plus a refresh) when visible.

### Fingerprint step-up (WebAuthn / passkeys)
Phones are registered once; afterwards every action on a secure entity needs the phone's
fingerprint (or screen lock). Relying party = `webauthn_rp_id` (default `libeks.eu`), expected
origin = `webauthn_origin` (default `https://libeks.eu`; `www` redirects to the apex). The
fingerprint never leaves the phone; the backend stores only the public key.

**Registering a phone** (proves access to Home Assistant, not just to a Google session):
1. `POST /api/webauthn/enroll/start` `{}` → `{ "ok": true }`. A random 6-digit code is shown as a
   **Home Assistant persistent notification** ("Libeks: tālruņa reģistrācija"), valid 10 min,
   5 guesses. Only its SHA-256 hash is stored. Max 3 codes per user per hour (429 `rate_limited`).
2. `POST /api/webauthn/register/options` `{ "code": "123456" }` → `{ "options": PublicKeyCredentialCreationOptionsJSON }`
   (platform authenticator, user verification required, resident key preferred, existing phones excluded).
   Errors: 403 `invalid_code`, 410 `code_expired`, 429 `too_many_attempts` (code destroyed).
3. Browser: `startRegistration({ optionsJSON })` → phone asks for the fingerprint.
4. `POST /api/webauthn/register/verify` `{ "response": RegistrationResponseJSON, "deviceName": "Pixel 9" }`
   → `{ "credential": { "id", "deviceName" }, "credentials": [...] }`. The code is consumed; a
   notification "Jauna ierīce reģistrēta…" is sent (unless `notify_on: none`).
   Errors: 409 `registration_expired` (5 min), 400 `registration_failed`, 409 `already_registered`.

**Managing phones**
- `GET /api/webauthn/credentials` → `{ "credentials": [{ "id", "deviceName", "createdAt", "lastUsedAt" }] }`
- `POST /api/webauthn/credentials/:id/delete` → updated list (404 `not_found` for someone else's / unknown id)

**Step-up for one action**
1. `POST /api/webauthn/stepup/options` `{ "entityId", "action", "value"? }` →
   `{ "options": PublicKeyCredentialRequestOptionsJSON }` (409 `stepup_enrollment_required` without a phone).
   The challenge is bound server-side to *user + entityId + action + value*, valid **60 s**, single use.
2. Browser: `startAuthentication({ optionsJSON })` → fingerprint prompt.
3. `POST /api/apps/ha/actions` with the same entityId/action/value plus `"stepUp": <response>`.
   On success the credential's signature counter and `lastUsedAt` are updated.

### Planned

## Guests

A guest is an email with a **time window** (max 7 days) and a list of devices, created by an admin.
It is not a regular user (an email that is a regular user can't be a guest: 409 `already_user`).

- Every request re-checks the window: expired or revoked → **403 `guest_expired`** (UI: "Piekļuve beigusies");
  an unknown email stays 403 `forbidden`. Several active grants for one email are merged
  (union of devices, latest end, approval required if any grant requires it).
- `GET /api/apps/ha/entities` (and the stream) only contain the guest's devices ∩ the exposed set.
  Guests can control them (like role `user`); `POST /api/me` is 403 for guests.
- **Secure devices** (gates…) with `needsApprovalSecure` (default on): `POST /api/apps/ha/actions` (after the
  usual `confirm`) answers **202** `{ "approvalId", "status": "pending", "expiresAt" }` instead of running the
  action. The admin gets a notification with a link `https://libeks.eu/approve/<id>` (companion app:
  `data.url` / `data.clickAction`, so a tap opens the portal — this works away from home, unlike HA
  notification buttons). An approval expires after **2 minutes**. When the admin approves, the backend runs
  the stored action itself (audit: guest email, result `ok (approved by <admin>)`).
- Guest actions notify the admin ("Pēteris (viesis): Virtuve — ieslēgt") as filtered by `notify_on`
  (`notify_from` always includes guests).
  Guest created/revoked and approval requests are always sent.

### `GET /api/apps/ha/approvals/:id` (requires app `ha`)
The guest polls their own request (admins may read any; others get 404):
`{ "approval": { "id", "status": "pending|approved|denied|expired|failed", "entityId", "entityName", "action", "value", "expiresAt" } }`

## Admin API (admins only — everyone else, guests included, gets 403)

The Worker proxy only forwards GET/POST, so changes use POST.

| Method & path | Body | Result |
|---|---|---|
| `GET /api/admin/users` | — | `{ users: [{ email, displayName, isAdmin, createdAt, apps: [{ app, role }] }] }` |
| `POST /api/admin/users` | `{ email, apps: [{ app: "ha" \| "budget", role: "user" \| "viewer" }] }` | 201 `{ users }`; 409 `already_exists`; 400 `invalid_email` / `invalid_apps` |
| `POST /api/admin/users/:email/apps` | `{ apps: [...] }` (replaces all) | `{ users }`; 400 `admin_has_all_apps` for admins |
| `POST /api/admin/users/:email/delete` | — | `{ users }`; 400 `cannot_delete_admin` (admins come from `admin_emails`, incl. yourself) |
| `GET /api/admin/guests` | — | `{ guests: [{ id, email, name, createdBy, validFrom, validUntil, revokedAt, needsApprovalSecure, createdAt, entities[], status: active\|scheduled\|expired\|revoked }] }` |
| `POST /api/admin/guests` | `{ email, name, entities[], validFrom?, validUntil, needsApprovalSecure?, stepUp? }` | 201 `{ guest }`. **A grant with any secure device (gate/garage/door cover, `portal-secure` label) needs the admin's fingerprint** (when WebAuthn is on): get options from `POST /api/webauthn/stepup/options` with `{ entityId: "guest:<guest email, lowercase>", action: "create_guest" }`, send the signed response as `stepUp`; otherwise 409 `stepup_required` / `stepup_enrollment_required`, 403 `stepup_failed`; 400 `invalid_email` / `invalid_name` / `invalid_entities` (must be currently exposed) / `invalid_window` / `window_too_long` (> 7 days); 409 `already_user` |
| `POST /api/admin/guests/:id/revoke` | — | `{ guest }` (ends access immediately, revokes the Cloudflare Access session if sync is on); 409 `already_revoked` |
| `GET /api/admin/approvals?status=pending` | — | `{ approvals: [{ id, guestEmail, guestName, entityId, entityName, action, value, status, createdAt, expiresAt, decidedAt, decidedBy }] }` |
| `GET /api/admin/approvals/:id` | — | `{ approval }` |
| `POST /api/admin/approvals/:id/approve` | — | `{ approval }` (executed once); 409 `not_pending` (already decided/expired); 400/503 `guest_expired`, `forbidden`, `remote_disabled` (status `failed`); the step-up hook may refuse (e.g. 403) |
| `POST /api/admin/approvals/:id/deny` | — | `{ approval }`; 409 `not_pending` |
| `GET /api/admin/audit?limit=100` | — | `{ entries: [{ id, ts, email, app, action, target, result, ip }] }` (max 500) |

### Optional Cloudflare Access sync
Add-on options `cloudflare_api_token`, `cloudflare_account_id`, `access_guest_group_id` (all three, else off).
Every 60 s (and right after create/revoke) the backend sets the Access group's include list to the emails
of the currently active guests (`PUT /accounts/{acc}/access/groups/{group}`; an empty list becomes a
placeholder rule that matches nobody) and calls `POST /accounts/{acc}/access/organizations/revoke_user`
for guests whose access ended. The sweep also expires pending approvals. The token is never logged.

### Planned
- Fingerprint (WebAuthn) step-up for `requiresStepUp` entities (hook `approvalGuard` for approving guest requests)

## Budget app (`/budget/`)

The separate HA app "Libeks Budget" is shown at `https://libeks.eu/budget/` through the portal:

```
Browser ─► Worker (/budget, /budget/*) ─► api.libeks.eu ─► backend /budget/* ─► budget_url + same path + query
```

- **Options** (backend `config.yaml`): `budget_url` (default empty =
  derived from this app's own hostname `<repo hash>-libeks-portal` → `<repo hash>-libeks-budget:8787`) and
  `budget_shared_key` (password; **must equal the budget app's `portal_shared_key`**). Empty key = feature off:
  no route, no launcher tile.
- **Authentication** as for `/api` (both Access JWTs). **Authorization**: admins, or users granted app
  `budget`; guests and the wall display never (403). The remote access switch applies as for every API route.
  The kiosk listener (port 8100) has no budget route.
- **Methods**: GET and POST (POST: same-Origin + `application/json` enforced by the Worker). Body ≤ 1 MB (413).
- **Upstream request**: only `accept`, `accept-language`, `content-type`, `if-none-match`, `if-modified-since`
  from the client, plus headers set by the backend (client-supplied values under these names are never forwarded):

  | Header | Value |
  |---|---|
  | `X-Budget-Key` | `budget_shared_key` |
  | `X-Portal-User` | the user's email |
  | `X-Portal-Client-Ip` | real client IP (CF-Connecting-IP forwarded by the Worker, else first `X-Forwarded-For` hop) |
  | `X-Portal-User-Agent` | the browser's User-Agent |

- **Paths**: only `/budget` and `/budget/…`; dot segments (also percent-encoded), encoded slash or backslash,
  `//` and control characters → 400, so nothing outside `/budget` on the budget app is reachable.
- **Response** is streamed back with status, `content-type`, cache headers (`cache-control`, `etag`,
  `last-modified`, `expires`, `vary`), the budget app's own `content-security-policy` and a few others;
  no cookies. Redirects to the budget app's own origin become paths. The Worker adds HSTS, `nosniff`,
  `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy` (and `frame-ancestors 'none'` when the
  budget app sent no CSP); redirects outside `/budget` → 502 `upstream_auth_failed`.
- **Timeouts / errors**: connect 5 s, response 60 s (idle) → 502 `budget_unavailable` (a small HTML page
  when the request accepts `text/html`, else JSON). A 401 from the budget app (shared key mismatch)
  becomes 502 `budget_misconfigured`, so the browser never mistakes it for a portal logout.

## Auto app — Libeks Car history (admins only, read-only)

The Libeks Car phone app uploads its history records (scans, fault reads, live recordings, mileage
checks, coding backups, notes). The portal only stores and shows them; **nothing here can talk to a car**.
Records stay in the app's SQLite database on the Pi (`/data`). Example (demo) records are stored but
hidden from every view. Kind `app-log` is the phone app's own diagnostic log of one app session (engine.log
and the trace blocks of failed jobs, see `backend/src/apps/car/appLogs.ts`): it is not car history, so the
car list, record counts and history lists skip it unless `kind=app-log` is asked for. carId `app` = no car
selected in that session. Kind `book-entry` (app 0.28.0+) is one entry of the phone's **service book**: id
`book-<entry id>`, `data.entry` = the entry (date, km, category, title, who did it, parts with part numbers and
prices, labour, notes, linked faults, automatic-entry details / coding changes, attachments with ~240 px previews —
full-size photos stay on the phone), `data.total` = cost in EUR. The phone re-sends an entry when it changes (same
id, newest wins); an entry deleted on the phone stays here. Like `app-log` it is skipped by the car list, record
counts and history lists unless asked for (`kind=book-entry`); see `backend/src/apps/car/book.ts`.

### `POST /api/car/sync` — phone upload
Not a portal-user request. Authentication:
1. Cloudflare Access on the API hostname: the phone sends a **service token** (`CF-Access-Client-Id`,
   `CF-Access-Client-Secret`) that is allowed by the API Access application's Service Auth policy; the
   backend verifies the resulting service JWT like every other request.
2. `Authorization: Bearer <device token>` — created in the Auto page (shown once, stored as SHA-256).
   Revoked tokens get 401.

Body `{ "records": HistoryRecord[] }` (1–50 records, each ≤ 1 MiB, request ≤ 8 MiB). Records are
upserted by `id`. Response `{ "accepted": string[], "rejected": { id, error }[] }`
(`bad_id`, `bad_car`, `bad_kind`, `bad_time`, `bad_title`, `bad_summary`, `too_large`).

### `GET /api/apps/car/summary`
`{ cars: [{ carId, chassis?, model?, year?, appVersion?, records, bookEntries, lastSyncAt, lastScan, mileage, openFaults }], devices }`
— a car with only service book entries is listed too (`records` 0);
— `lastScan` = `{ recordId, at, modulesAnswered, modulesTotal, faultCount, activeCount }`;
`mileage` = `{ recordId, at, verdict, clusterKm, highestKm, reasons }`; `openFaults` = faults of the last scan.

### `GET /api/apps/car/records?car=&kind=&limit=` · `GET /api/apps/car/records/:id` · `GET /api/apps/car/cars/:car/faults`
History rows (newest first, limit ≤ 500); one full record (+ `scan` view for scans); faults across the
last 20 scans with `seenInScans`, `firstSeen`, `lastSeen`, `inLastScan`.

### `GET /api/apps/car/cars/:car/feed?kind=&limit=&offset=` — history feed of the Auto page
History records (with the record's `note`) plus the service book's automatic entries that have no record of their
own (`service` = service functions / component tests, `faults-cleared`, `coding` / `fa` = coding written), newest
first: `{ items: [{ id, kind, from: 'record'|'book', at, title, summary, note?, ok?, details? }], more }` (limit ≤ 200).
`kind` filter: `scan`, `faults`, `live`, `mileage`, `coding` (backups + coding changes), `note`, `service`,
`faults-cleared`; anything else 400 `bad_kind`. Hidden book entries are left out.

### `GET /api/apps/car/cars/:car/book` — service book ("Servisa grāmata")
`{ entries, costs, km }`: visible entries newest first (`{ id, date, km, category, title, notes?, doneBy?, shop?, parts[],
labour?, partsCost, total, fixesFaults[], auto: { kind, ok?, details[], changes[] } | null, attachments: [{ id, kind,
caption?, w?, h?, preview: boolean }], appVersion? }` — no image data); `costs` = `costs_summary` + `parts`, `labour`,
`other` (EUR, split like the phone app); `km` = `[{ date, km, source: 'book'|'mileage', title }]` oldest first (book
entries' km + mileage checks' cluster km). Reminders and CBS data are not synced by the phone, so they are not here.

### `GET /api/apps/car/cars/:car/book/:id/attachments/:att` — photo / receipt preview
The small preview the phone synced, as image bytes (`image/jpeg|png|webp` only, `cache-control: private, max-age=86400`);
404 when there is none.

### Devices: `GET /api/apps/car/devices` · `POST /api/apps/car/devices` `{ name }` → `201 { device, token }` · `POST /api/apps/car/devices/:id/delete`

The `car` app is admin-only: it is never listed for other users and cannot be granted (400 `invalid_apps`).

### Gates from Android Auto (Libeks Car) — `/api/car/gates*`
The phone's Android Auto tiles never talk to Home Assistant. Same credentials as `/api/car/sync` (Access service
token + `Authorization: Bearer <device token>`); the remote-access switch applies as everywhere. Each phone has two
P-256 keys made in its Android Keystore: `plain` and `bio` (usable only right after a fingerprint on the phone).

- `POST /api/car/gates/register` `{ plainKey, bioKey }` (base64 SubjectPublicKeyInfo) → `201 { status: "pending", fingerprint }`.
  Same keys again → `200` with the current status. **New keys drop the approval and all grants.** 400 `invalid_keys`.
- `GET /api/car/gates` → `{ status: "none" | "pending" | "approved", fingerprint?, gates: [{ entityId, name, rule, action }] }`
  (only entities still exposed to the portal; `action` = `open` for covers, `turn_on` for scripts, `press` for buttons,
  `toggle` for gate relays = switches with the `portal-secure` label; other switches cannot be granted).
- `POST /api/car/gates/challenge` `{ entityId }` → `{ challengeId, nonce, expiresAt, rule, action }` (one use, 60 s); 403 `not_granted`.
- `POST /api/car/gates/action` `{ payload, signature }`: `payload` = the exact JSON text that was signed
  (SHA256withECDSA, DER, base64): `{ v: 1, challengeId, nonce, entityId, action, lat?, lon?, accuracy?, fixAt? }`.
  - rule `near-home`: signed with the **plain** key; `lat`/`lon`/`accuracy` (m)/`fixAt` (ms epoch) required; fix ≤ 60 s old,
    accuracy ≤ 100 m, within `car_gate_radius_m` (default 500) of HA's `zone.home`.
  - rule `fingerprint`: signed with the **bio** key; no location needed.
  - → `{ ok: true, entityId, name, distanceM? }`. Errors: 400 `bad_payload` / `location_required`, 403 `bad_challenge` /
    `not_granted` / `bad_signature` / `location_stale` / `location_inaccurate` / `not_near_home` (+ `distanceM`, `radiusM`) /
    `forbidden`, 404 `not_found`, 429 `rate_limited` (6 a minute per phone), 503 `home_unknown`. Any attempt uses up the
    challenge. Every attempt is audited (`app = ha`, result `… (auto:<device>)`); a run notifies like a secure action.

Admins (portal user):
- `GET /api/apps/car/gates` → `{ devices: [{ id, name, status, fingerprint, registeredAt, approvedAt, approvedBy, grants }], candidates, rules }`.
- `POST /api/apps/car/devices/:id/gates` `{ fingerprint, grants: [{ entityId, rule: "near-home" | "fingerprint" }], stepUp }` —
  replaces the grants. `fingerprint` must equal the one the phone shows (409 `fingerprint_mismatch`; 409 `no_keys`).
  With passkeys on, `stepUp` = the admin's fingerprint from `/api/webauthn/stepup/options`
  `{ entityId: "cardevice:<id>", action: "grant_car_gates" }`. 400 `invalid_grants` (not exposed / no car action / unknown rule).
- `POST /api/apps/car/devices/:id/gates/delete` → revokes the approval and all grants (keys stay; approve again to restore).
  Revoking the device token (`/api/apps/car/devices/:id/delete`) stops everything.

### MCP server: `POST /mcp` (Streamable HTTP, JSON responses)
On only when the option `access_mcp_aud` is set. Meant for its own hostname routed through the tunnel and
protected by a Cloudflare Access application that acts as the OAuth server for MCP clients; the backend
verifies the Access JWT (`Cf-Access-Jwt-Assertion`, audience = `access_mcp_aud`) and requires an admin.
`GET`/`DELETE /mcp` → 405 (no server-initiated stream). Protocol versions 2025-06-18, 2025-03-26, 2024-11-05.
Non-admins get 403 before any tool runs, so they never see or call the budget tools.

One server for several apps (`backend/src/mcp/server.ts`, a small tool registry): `serverInfo` =
`{ name: "libeks", title: "Libeks (read-only + proposals)" }`. Each app contributes tools and a paragraph of
`instructions`. A tool result with an `error` key is returned with `isError: true`.

**Libeks Car** (all `readOnlyHint: true`): `list_cars`, `get_last_scan {car_id}`, `list_faults {car_id, only_current?}`,
`get_live_recordings {car_id, recording_id?, limit?}`, `get_history {car_id, kind?, limit?, record_id?}`,
`explain_fault {car_id, module_id, code}` (stored English text, types, freeze frame, how often seen),
`list_app_sessions {car_id?, with_errors?, limit?}` (the phone app's own sessions: version, car, protocol, jobs
run/failed, distinct errors), `get_app_log {session_id, part?: engine|trace, grep?, context?, offset?, limit?}`
(engine.log lines, or the EdiabasLib trace blocks of failed jobs; grep = text or /regex/).
Service book: `list_service_history {car_id, category?, query?, automatic?, include_hidden?, limit?}` (newest first;
query = words in title, notes, parts, part numbers, shop), `get_service_entry {car_id, entry_id}`,
`costs_summary {car_id}` (EUR all time / this year / per year / per category, highest km; hidden entries left out).
There is deliberately no tool that clears faults, codes, runs service functions or contacts a car.

**Libeks Budget** (money coach; listed only while the budget proxy is configured, i.e. `budget_shared_key` set).
Each tool calls the budget app's `/budget/api/coach/…` endpoints over `budget_url` with `X-Budget-Key` and the
calling admin as `X-Portal-User` (same headers as the `/budget` proxy; the Access JWT is not forwarded), 15 s
response timeout. Money in results is **euros** (numbers, 2 decimals; negative = over plan / money out); names
are the user's own. Budget app errors (`{ error, message }`, e.g. `unknown_line`), a wrong shared key
(`budget_misconfigured`), an unreachable app (`budget_unavailable`) or a non-JSON answer
(`budget_bad_response`) come back as tool errors (`isError: true`).

| Tool | Arguments | Budget endpoint |
|---|---|---|
| `budget_periods` | — | `GET coach/periods` — period keys (`YYYY-MM`, the month the salary period starts) with start/end, current |
| `budget_status` | `period?` | `GET coach/status` — days to salary, overall status, left today/week/period, projected end, income, group totals |
| `budget_plan_lines` | `period?` | `GET coach/plan-lines` — per line planned/actual/expected by now/projected/status/flags + top overruns |
| `budget_transactions` | `period?`, `line?` (name or id, or `unsorted`), `limit?` (default 50, max 200), `search?` | `GET coach/transactions` — date, amount, bank text, counterparty, line, account nickname; no IBANs or bank references |
| `budget_goals` | — | `GET coach/goals` — target, saved, deadline, status, forecast |
| `budget_wishlist` | — | `GET coach/wishlist` — price/range, priority, status, when affordable ("pieejams") |
| `budget_proposals` | `status?` (`pending` / `accepted` / `rejected`) | `GET coach/proposals` |
| `budget_weekly_review` | `limit?` (1–10, default 1 = latest) | `GET coach/weekly-reviews` — the app's Sunday reviews, newest first: headline, bullets, goal verdicts, created proposals, facts |
| `propose_plan_change` | `title`, `reason?`, `scope` (`current` / `next` / `once`), `period?` (only for `once`), `changes: [{ line, to, from? }]` (euros) | `POST coach/proposals` |

All budget tools are `readOnlyHint: true` except `propose_plan_change` (`readOnlyHint: false`,
`destructiveHint: false`): it only creates a **pending** proposal (source `coach`, shown in the budget app as
"treneris · no Claude"). Nothing in the plan changes until the user accepts it in the budget app; unknown
line names are rejected with the list of valid ones.

**Libeks Foto** (listed only while `foto_immich_url` + `foto_immich_api_key` are set; `readOnlyHint: true`):
`foto_status` (PC on/off + since when, counts, last phone backup, phones) and `foto_search {query, limit?}` (CLIP smart
search: id, file, takenAt, type, place; tool error `pc_offline` while the PC is off). No tool deletes, moves or edits photos.

## Foto app — Libeks Foto (Immich on the home PC; admins only)
Phones back up into Immich on the home PC (`foto_public_url`, default `https://photos.libeks.eu`, behind a Cloudflare
Access app with a Service Auth policy; on the home Wi-Fi straight to `foto_immich_url`). The portal only watches and
manages access; it never changes photos or albums. Admins only (a grant does not open it); not on the kiosk port.
Everything degrades: with `foto_immich_url` empty the tile says "Nav iestatīts"; without `foto_immich_api_key` only
on/off is known; without `cloudflare_api_token` + `cloudflare_account_id` phones cannot be added here.

Options: `foto_immich_url` (LAN URL of Immich), `foto_immich_api_key` (Immich key with `asset.read`,
`asset.statistics`, `album.read`, `session.read`), `foto_public_url`, `foto_access_group_id` (Access group whose
include list the portal keeps equal to the phone tokens; the photo app's Service Auth policy includes this group),
`foto_pc_mac` (experimental Wake-on-LAN through HA `wake_on_lan.send_magic_packet`). The Cloudflare API token
needs **Access: Service Tokens – Edit** (+ Access groups edit for the group).

The PC is pinged (`GET /api/server/ping`, 3 s timeout) every 60 s and on a status request when the last check is
older than 20 s. State is kept in SQLite (`foto_state`): `online`, `checkedAt`, `lastSeenAt`, `offlineSince`
(first failed check after the PC was last seen) and the last known numbers, so the tile shows them while the PC is off.

### `GET /api/apps/foto/status`
`{ configured: { immich, apiKey, devices, groupSync, wake }, pc: { online: bool|null, checkedAt, lastSeenAt, offlineSince },
known: { at, version, photos, videos, lastUpload: { at, file } | null, sessions: [{ deviceType, deviceOS, lastActiveAt }] } | null,
devices: <count>, publicUrl }`. `lastUpload` = newest phone upload (Immich `createdAt`; external-library files skipped).

### Phones: `GET /api/apps/foto/devices` · `POST /api/apps/foto/devices` `{ name }` · `POST /api/apps/foto/devices/:id/delete`
List: `{ configured, devices: [{ id, name, clientId, createdAt, createdBy, expiresAt, lastSeenRemoteAt }], sessions, lastUpload, knownAt }`
(`lastSeenRemoteAt` = Cloudflare's `last_seen_at` of the token, i.e. the last upload over the internet).
Add (name 1–40 letters/digits/space `._'-`, unique): creates the Access service token "Libeks Foto: <name>" (1 year)
and answers ONCE, `cache-control: no-store`:
`{ device, setup: { serverUrl, localUrl, headers: [{ name: "CF-Access-Client-Id", value }, { name: "CF-Access-Client-Secret", value }] }, warning?: "group_sync_failed" }`.
The secret is never stored. Errors: `400 bad_name`, `409 name_taken | not_configured`, `502 cloudflare_forbidden` (missing
permission) / `cloudflare_failed`. Delete = deletes the token (404 at Cloudflare counts as done) and updates the group.
Both are in the audit log (`app = foto`, `device_add` / `device_revoke`).

### `GET /api/apps/foto/albums`
Albums made by the sorter (name prefix `Šķirots: `): `{ online, at, albums: [{ id, name, count, url }] }`, biggest first;
the last list is cached and returned while the PC is off.

### `POST /api/apps/foto/wake` (experimental)
Sends a Wake-on-LAN packet through HA (`409 not_configured` without `foto_pc_mac`). Over Wi-Fi this rarely works.

## Shēmas app — private pages (admins only)

HTML pages an admin uploads (e.g. architecture diagrams made with Archify). They are stored only in the
backend database (`docs` table in `portal.db`), never in this repository or the Worker. The `docs` app is
admin-only like `car` (never listed for others, cannot be granted). Not available on the kiosk listener.

| Endpoint | Result |
|---|---|
| `GET /api/apps/docs/files` | `{ files: [{ name, size, uploadedBy, updatedAt, source }], sync }`; `source` = `github` \| `upload`; `sync` = `null` (not set up) or `{ configured, running, lastAt, ok, error, added, updated, removed }` |
| `POST /api/apps/docs/sync` | runs the GitHub sync now → `{ sync }`; 409 `sync_not_configured` |
| `GET /api/apps/docs/view/:name` | the page as `text/html`, opened as a full page (relative links resolve to sibling pages) |
| `POST /api/apps/docs/files` `{ name, html }` | `{ name, size }`; same name replaces. 400 `bad_name` / `no_html` / `too_many` (max 50), 413 `too_large` (max 6 MiB) |
| `POST /api/apps/docs/files/:name/delete` | `{ ok: true }` or 404 |

`name` must match `^[a-z0-9][a-z0-9-]{0,78}\.html$`. Upload, delete and manual sync are written to the audit log.

**GitHub sync** (options `docs_github_repo` = `owner/name`, `docs_github_token` = fine-grained token for that
one repository, Contents read-only): every `*.html` in the repository root becomes a page (`source: github`),
15 s after start, every hour and on `POST …/sync`. Only changed files (git blob SHA) are downloaded. A page
removed from the repo is removed here; uploaded pages are kept, except that the repo wins on a name clash.
If GitHub fails or the repo root has no pages, nothing is deleted. Errors are codes only (`github_bad_token`,
`github_repo_not_found`, `github_forbidden_or_rate_limited`, `github_no_pages`, `too_many`); the token is
sent only to `api.github.com` and never logged.
View responses carry `Content-Security-Policy: sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox
allow-downloads allow-modals; frame-ancestors 'none'; …` (no `allow-same-origin`): the page runs in an opaque
origin and cannot read the portal's cookies or storage or call its API. The Worker proxy sets the same CSP on
`/api/apps/docs/view/*` even if the backend did not.

## Plāns app — the house as built (admins + granted users)

House data (2D/3D viewer), photographed drawings and design variants. Off until `plans_github_repo` is set
(then listed in `/api/me` apps). Admins, and users an admin granted app `plans`; never guests, never on the
kiosk listener (403). Role `viewer` may read but not create or decide variants. The house data lives only in a
private repository and `portal.db`, never in this repository.

| Endpoint | Result |
|---|---|
| `GET /api/plans/house` | the merged `House` (schema: `backend/src/apps/plans/types.ts`), `variants` = the repo's variants then the stored ones (newest first, no emails); 404 `no_house` before the first sync |
| `GET /api/plans/status` | `{ updatedAt, sync }`; `sync` = `{ configured, running, lastAt, ok, error, houseUpdated, drawings, downloaded, missing, panoramas }` |
| `POST /api/plans/refresh` | admins only: runs the GitHub sync now → `{ sync }`; 409 `sync_not_configured` |
| `GET /api/plans/drawings` | `{ drawings: [{ id, title, sheet, kind, rotate, size, mime }] }` in drawings.json order; `kind` = plan \| section \| facade \| site \| schedule \| buildup; `rotate` = 0/90/180/270 (degrees clockwise to show it upright) |
| `GET /api/plans/drawings/:id` | the image bytes (`image/jpeg` / `png` / `webp`), `ETag` = git blob SHA (304 on `If-None-Match`), `Cache-Control: private, max-age=86400`; 404 |
| `GET /api/plans/variants?status=` | `{ variants: [{ id, name, status, author, created, overrides, note?, createdBy, decidedBy, decidedAt }] }`; 400 `bad_status` |
| `POST /api/plans/variants` `{ name, overrides: [{ target, field, value }], note? }` | 201 `{ variant }` (status `proposed`, author `user`); 400 `bad_variant` / `too_many` (max 500); 403 for viewers |
| `POST /api/plans/variants/:id/accept` · `…/reject` | `{ variant }`; 404 `not_found`, 409 `already_decided` (only `proposed` can be decided); 403 for viewers |

Limits: name 1–80, ≤ 200 overrides (target ≤ 120, field ≤ 80, value string ≤ 1000 or number), note ≤ 2000.
Variant create/accept/reject and manual sync are written to the audit log. A variant never changes the
as-built house; it is a list of overrides the viewer applies on top.

Overrides (applied in order by `frontend/src/apps/plans/variants.ts`): target `<kind>:<id>` (room, wall, opening,
fixture, stair, roof, level), `spec:<id>`, `buildup:<id>`, `style` (`facade`, `roof`, `trim`, `plinth` colours) or
`meta`/`site`; field = a dotted path (`finishes.floor`, `color`, `wallColor` …). Outlines and ids cannot be written.
Furniture operations: `fixture:<id>` + `place` `"x,y[,turn°]"`, `size` `"w,d[,h]"`, `remove`; `level:<id>` + `addFixture`
= JSON `{ id, kind, name, x, y, w, d, h?, turn?, z?, color?, category?, link? }` (link only http/https).
Extra insulation: `buildup:<id>` + `addOutside` = mm or JSON `{ mm, layers?, at? }`: exterior walls with that build-up
grow outward by mm (inside face stays), the layers go into the build-up at index `at`.
Render targets (Skati renders; ids from `materialLibrary`, see below): `material:<room>/<floor|wall|ceiling>` + `material`
= library id or `#rrggbb`; `furniture:<fixture>` + `asset` | `color` | `hidden` | `yaw`; `kitchen` + `worktop` | `fronts`
(library id) | `handle` | `plinth` | `worktop_mm`; `kitchen:<fixture>` + `front` | `finish`. Variants can also come from the
house repo (`house/variants.json`); accepting or rejecting one copies it into the database under the same id.

**GitHub sync** (options `plans_github_repo` = `owner/name`, `plans_github_token` = fine-grained token for that
one repository, Contents read-only), 15 s after start, every hour and on `POST …/refresh`:
- every `house/*.json` except `drawings.json` is merged in the order house, site, ground, upper, roofs, ideas, maintenance, variants,
  then the rest alphabetically. A file is a partial House, a single Level (has `walls`) or an array of variants.
  `meta`, `grid.x/y`, `buildups`, `specs` merge by key; levels merge by `id` (walls/openings/rooms/stairs/
  fixtures appended); `roofs`, `variants` and `site` arrays are appended. Downloaded only when a blob SHA changes.
- `house/drawings.json` = `[{ id, title, sheet?, file, kind, rotate? }]` (`file` = repo path of a jpg/png/webp,
  max 80 drawings, 20 MiB each). Images are cached in `/data/plans/drawings/<sha>.<ext>`, downloaded only when
  the SHA changes; unused cached images are deleted. A listed file that is not in the repo is skipped (`missing`).
- `house/materials.json` = `{ materialLibrary: [{ id, kind: floor|wall|tile|worktop|front, name, swatch, render?, source, license }] }`
  arrives as `House.materialLibrary`.
- `panoramas/data.json` (Skati manifest: `{ start, renderVersion, swatches, views: [{ id, name, short, room, at, floor, eye, yaw,
  links, exterior, exposure, rgbmRange, width, files: { beauty, light?, gloss?, albedo?, mask? }, surfaces, variants: { evening? } }] }`,
  file paths `views/<id>[/<variant>]/<name>.(webp|png|jpg)` under `panoramas/`, max 80 views, 800 files, 30 MiB each). Files are
  cached in `/data/plans/panoramas/<sha>.<ext>` and the stored manifest names them that way; files not in the repo are left out
  (a set without its beauty image is dropped). No `panoramas/` folder = no panoramas. Error: `bad_panoramas`.
- On any error (`github_bad_token`, `github_not_found`, `github_forbidden_or_rate_limited`, `github_no_house`,
  `bad_json:<file>`, `bad_file:<file>`, `bad_level:<file>`, `bad_drawings`) the stored house and drawings stay.

MCP (when both MCP and Plāns are on): `plans_list_rooms`, `plans_get_room` `{ id }` (with floor build-up and the
fixtures/stairs inside; fixtures carry `placement` = centre, width, depth, turn), `plans_get_element` `{ id }` (wall/opening/roof/build-up/spec/stair/fixture/room/site item,
references resolved), `plans_find` `{ query }` (case and diacritics ignored), `plans_list_variants` `{ status? }`
— read-only; `plans_propose_variant` `{ name, overrides, note? }` (`readOnlyHint: false`, not destructive) creates a
**proposed** variant (author `ai`) that the user accepts or rejects in the app. `plans_list_materials` `{ kind? }` lists the
material library (read-only).

### Skati — 360° panoramas and the PC render queue (same access; viewers read only)

| Request | Response |
|---|---|
| `GET /api/plans/panoramas` | `{ manifest \| null, updatedAt, worker }`; manifest as above with every file = `<sha>.<ext>`; `worker` = `{ configured, online, lastSeenAt, queued }` (online = polled in the last 90 s) |
| `GET /api/plans/pano/:name` | a cached panorama file (`<40 hex>.webp\|png\|jpg`), `Cache-Control: private, max-age=31536000, immutable`; 404 |
| `GET /api/plans/renders?variant=` | `{ jobs: [{ id, view, time, variantId, status: queued\|running\|done\|failed, error, createdAt, finishedAt, files: { beauty?, light?, gloss?, albedo?, mask? } (URLs), set: { exposure, rgbmRange, width, surfaces } \| null }], worker }` (newest 200) |
| `POST /api/plans/renders` `{ view, time: day\|evening, variant }` | the variant's render overrides (render targets above, plus `room:` wallColor/floorColor and `fixture:` color/remove) + the manifest's `renderVersion` are hashed: an existing job with that hash → 200 `{ job, worker }` (a failed one is queued again → 201); else 201 queued. 400 `bad_view` / `bad_time` / `bad_variant` / `nothing_to_render`, 404 `variant_not_found`, 429 `queue_full` (30 open jobs), 403 viewers |
| `GET /api/plans/renders/:id/:file` | a done job's file (`pano.webp`, `light.png`, `gloss.png`, `albedo.png`, `mask.png`); 404 |
| `POST /api/plans/render-worker/token` | admins: 201 `{ token }` — the PC worker's token, shown once (only its SHA-256 is stored; a new one replaces the old) |
| `POST /api/plans/render-worker/delete` | admins: `{ ok: true }`, the worker can no longer connect |

**PC render worker** (`api.libeks.eu`, like the Libeks Car upload: Access service token + `Authorization: Bearer <worker token>`;
every request marks the PC as seen):
- `POST /api/plans/worker/poll` → `{ job: { id, hash, view, time, overrides } | null }`; the job is now `running`. Running jobs
  older than 3 h go back to the queue first.
- `POST /api/plans/worker/jobs/:id/files/:name` (`application/octet-stream`, ≤ 30 MiB, names as above) → `{ ok }`; 409 `bad_name` / `not_running`
- `POST /api/plans/worker/jobs/:id/done` `{ ok, error?, set? }` → `{ job }`; 409 `missing_files` (ok without pano.webp) / `not_running`.
Results are kept in `/data/plans/renders/<job id>/` for the newest 200 jobs.

### Ieteikumi, Problēmas, Apkope (same access; viewers read only)

Repo files `house/ideas.json` `{ ideas: Idea[] }` and `house/maintenance.json` `{ maintenance: MaintenanceTask[] }`
are merged into the house (appended, after roofs). Everything the owner adds, every status, AI proposals and the
"done" log live only in portal.db. Types: `Idea`, `PainPoint`, `MaintenanceTask` in `backend/src/apps/plans/types.ts`.

| Endpoint | Result |
|---|---|
| `GET /api/plans/pain-points` | `{ painPoints: PainPoint[] }` — open first, then priority 1→3, newest first |
| `POST /api/plans/pain-points` `{ title, detail?, where?: string[], season?: winter\|summer\|all, priority?: 1\|2\|3 (default 2) }` | 201 `{ painPoint }` (status `open`); 400 `bad_pain_point` / `too_many` (max 1000) |
| `POST /api/plans/pain-points/:id` (same body + `status?: open\|solved`) | `{ painPoint }` (replaces the fields); 404 |
| `POST /api/plans/pain-points/:id/delete` | `{ ok: true }`; 404 |
| `GET /api/plans/ideas` | `{ ideas: Idea[] }` — repo ideas (`source: "repo"`, with the owner's status) then own (`user`) and AI (`ai`) ones, newest first. `status` = proposed \| idea \| planned \| done \| rejected |
| `POST /api/plans/ideas` `{ title, category, effort, costPro: [min,max], why, how?: string[], saving?, diy?: { level, cost, hours, tools?, steps?, safety? }, painPoints?, targets? }` | 201 `{ idea }` (source `user`, status `idea`); 400 `bad_idea` |
| `POST /api/plans/ideas/:id/status` `{ status: idea\|planned\|done\|rejected }` | `{ idea }` — also how an AI proposal is accepted (`idea`/`planned`) or rejected; 404 |
| `GET /api/plans/maintenance` | `{ tasks: [MaintenanceTask & { origin: repo\|own, status: active\|proposed\|rejected, lastDone?, nextDue, due, overdue, history: [{ date, note?, by }] }] }`. `nextDue` = last done + `every` months (null = never done); `due` = never done or due within 30 days; `overdue` = past `nextDue` (active tasks only) |
| `POST /api/plans/maintenance` `{ title, area, every (months 1–240), season?, who?: diy\|pro, minutes?, costPro?, steps?, targets? }` | 201 `{ task }` (own, active); 400 `bad_task` |
| `POST /api/plans/maintenance/:id/done` `{ date?: YYYY-MM-DD (default today, not in the future), note? ≤ 500 }` | `{ task }`; 404; 409 `not_active` (proposed/rejected) |
| `POST /api/plans/maintenance/:id/accept` · `…/reject` | AI proposals: `{ task }`; 404; 409 `already_decided` |
| `POST /api/plans/maintenance/:id/delete` | own tasks only (with their log): `{ ok: true }`; 409 `repo_task`; 404 |

MCP: `plans_list_ideas` `{ status?, category? }`, `plans_list_pain_points`, `plans_list_maintenance` `{ dueOnly? }` —
read-only; `plans_propose_idea` and `plans_propose_maintenance_task` create **proposed** items (source `ai`) the
owner accepts or rejects in the app. There is no MCP tool to edit pain points, change a status or mark a task done.

## Wall display (local kiosk port 8100)
Active only when the app option `kiosk_key` (min. 16 characters) is set. A second listener on port
8100 (published on the HA host, home network only; never routed through the tunnel) serves the
built frontend and the same API without Cloudflare Access:
- `GET /kiosk?key=<kiosk_key>` (private source address only) sets the `libeks_kiosk` cookie
  (hash of the key, HttpOnly, 10 years) and redirects to `/apps/ha`. Use it as the kiosk start URL.
- Every `/api/*` request needs that cookie and a private source address; otherwise 401.
- The user is the wall display ("Siena", `isKiosk: true` in `/api/me`): sees all exposed entities,
  secure devices need the confirmation dialog (no fingerprint), the kill switch does not apply
  (it blocks remote control only), every action is notified. No admin, name, guest-approval or
  WebAuthn endpoints.