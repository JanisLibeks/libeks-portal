# libeks-portal

A small personal portal: one login, then a launcher with the apps each user may open.
The first app is remote control for a Home Assistant installation.

## Structure

| Folder | Purpose |
|---|---|
| `backend/` | Home Assistant OS app (add-on): Node.js + TypeScript, Fastify, SQLite |
| `frontend/` | React + Vite + Tailwind PWA, deployed as a Cloudflare Worker incl. the `/api` proxy |
| `ha-config/` | Home Assistant dashboard configuration |
| `docs/` | API contract |
| `repository.yaml` | Makes this repo installable as a Home Assistant app repository |

## Architecture

```
Browser ──► Cloudflare Access (login) ──► Cloudflare Worker: frontend + /api, /budget proxy
                                                  │ user identity (signed JWT) + service token
                                                  ▼
                          Cloudflare Access (service token only) ──► Cloudflare Tunnel
                                                  ▼
                                   Home Assistant OS app (this backend) ──► Home Assistant
                                                  └──► Libeks Budget app (/budget/*, shared key)
```

- **Authentication** is done entirely by Cloudflare Access. The backend verifies the Access JWTs
  (signature, issuer, audience) and handles only **authorization**: which user may open which app.
- The backend is reachable **only** through the tunnel — no open ports, not even on the local network.
- Home Assistant is accessed through the app's built-in Supervisor token; only whitelisted entities
  and attributes are exposed.

## Security rules

- No secrets in this repo. Configuration lives in the Home Assistant app options, Cloudflare and
  GitHub secrets.
- Every app checks permissions in the backend on every request, not only in the UI.
- Home Assistant is controlled only through an explicit whitelist of entities and actions.

## Development

See [`frontend/README.md`](frontend/README.md) and [`docs/api.md`](docs/api.md).
Backend: `cd backend && npm ci && npm test`.
