# API contract (frontend â‡„ backend)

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
    { "id": "ha", "name": "MÄja", "description": "Home Assistant", "icon": "home", "path": "/apps/ha" }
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
      "lastChanged": "2026-11-29T20:01:00Z"
    }
  ]
}
```

### Planned (next milestone)
- `POST /api/apps/ha/actions` `{ "entityId": "...", "action": "toggle" | "open" | "close" | "stop" | "set_position", "value"?: number, "pin"?: string }`
- `GET /api/apps/ha/stream` â€” server-sent events with live state changes
- Admin: `GET/PUT /api/admin/users` â€” users and per-app permissions
