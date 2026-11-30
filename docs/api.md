# API contract (frontend ⇄ backend)

The browser only ever talks to `https://libeks.eu`. Cloudflare Access protects the whole site
(Google login). A Cloudflare Worker forwards `/api/*` to `https://api.libeks.eu` and adds:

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
    { "id": "ha", "name": "Māja", "description": "Home Assistant", "icon": "home", "path": "/apps/ha" }
  ]
}
```
`displayName` is `null` until the user sets it.

### `PUT /api/me`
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
      "requiresStepUp": false
    }
  ]
}
```
- `remoteEnabled`: `false` when the kill switch (`kill_switch_entity`, default
  `input_boolean.portal_remote_access`) is `off`. All `controls` are then empty and actions
  return 503. A missing kill-switch entity counts as on.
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

### `POST /api/apps/ha/actions` (requires app `ha`, role ≠ `viewer`)
Request (JSON):
```json
{ "entityId": "cover.uz_ielu", "action": "set_position", "value": 40, "confirm": false }
```
For `requiresStepUp` entities add `"stepUp": <AuthenticationResponseJSON>` (from `startAuthentication`).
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
Every successful action sends a notification (`notify_service`, e.g. `notify.mobile_app_phone`;
empty = HA persistent notification; `notify_on`: `all` | `secure` | `none`), e.g.
"Jānis: Virtuve — ieslēgt". A failed notification never fails the action.
POST requests must come from the portal's own origin (the proxy rejects cross-site POSTs).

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
- Admin: `GET/PUT /api/admin/users` — users and per-app permissions
