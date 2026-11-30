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
  "email": "janis@example.com",
  "isAdmin": true,
  "apps": [
    { "id": "ha", "name": "Māja", "description": "Home Assistant", "icon": "home", "path": "/apps/ha" }
  ]
}
```

### `GET /api/apps/ha/entities` (requires app `ha`)
Only entities on the backend whitelist (`ha_entities` add-on option).
```json
{
  "entities": [
    {
      "entityId": "light.virtuve",
      "domain": "light",
      "name": "Virtuve",
      "state": "on",
      "attributes": { "brightness": 180 },
      "lastChanged": "2026-11-29T20:01:00Z",
      "controls": ["turn_on", "turn_off", "toggle", "set_brightness"],
      "requiresConfirm": false
    }
  ]
}
```
- `controls`: actions this user may perform on this entity (empty = read-only: user has role
  `viewer`, or the domain has no supported actions).
- `requiresConfirm`: the UI must ask "are you sure?" and send `"confirm": true`
  (gates/garage doors/doors, and entities listed in the `ha_confirm_entities` option).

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
Response 200 — the entity after the action (same shape as in `/entities`):
```json
{ "entity": { "entityId": "cover.uz_ielu", "state": "opening", "...": "..." } }
```
Errors:
| Status | `error` | When |
|---|---|---|
| 400 | `invalid_action` | action not supported for the domain, or `value` missing / out of range |
| 403 | `forbidden` | entity not whitelisted, or user is `viewer` |
| 409 | `confirmation_required` | entity needs confirmation and `confirm` was not `true` |
| 429 | `rate_limited` | more than 30 actions per minute per user |
| 502 | `ha_unavailable` | Home Assistant did not respond |

Every action (allowed or rejected) is written to the backend audit log.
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

### Planned
- PIN for sensitive actions (gates)
- Admin: `GET/PUT /api/admin/users` — users and per-app permissions
