# libeks-portal frontend

React + Vite + TypeScript + Tailwind CSS v4, React Router, TanStack Query.
Hosted on **Cloudflare Pages** at `libeks.eu`, the whole site behind **Cloudflare Access** (Google login).
There is no login form: if the API answers `401`, the page reloads and Access logs the user in again
(guarded against reload loops). Logout = `/cdn-cgi/access/logout`.

## Structure

| Path | Purpose |
|---|---|
| `src/index.css` | design tokens (`@theme`) — the shared portal look for every app |
| `src/i18n/lv.ts` | all UI strings (Latvian) |
| `src/api/` | fetch client, types (mirror `docs/api.md`), TanStack Query hooks |
| `src/components/` | layout, icons, loading/error states |
| `src/pages/` | launcher (`/`), 404 |
| `src/apps/ha/` | Home Assistant app (`/apps/ha`) |
| `functions/api/[[path]].ts` | Pages Function: proxies `/api/*` to the backend on the Pi |
| `lib/apiProxy.ts` | proxy logic (unit-tested in `test/`) |

## Mobile / install as app

The portal is designed **phone first** (most use is from an Android phone) and is an installable PWA
(`public/manifest.webmanifest`, icons in `public/icons/`).

**Install on Android:** open `https://libeks.eu` in Chrome → log in → **⋮ → Install app**
(or *Add to Home screen*). It then opens full-screen from its own icon, without the browser bar.
The manifest is fetched with `crossorigin="use-credentials"` because it sits behind Cloudflare Access.

**Mobile design rules** (apply to every app):

- Phone first: 2-column tiles on phones, more columns only from `sm:` upwards.
- Every tappable element is at least **44 px**; add the `tap` utility for press feedback.
- No hover-only interactions; hover styles only behind `sm:hover:`.
- Primary actions in the lower half of the screen (thumb zone): use bottom sheets, not top menus.
- Respect safe areas (notch, gesture bar): `pt-safe` / `pb-safe` utilities, `viewport-fit=cover`.
- Tile text: short details inline ("35 %"), longer ones on their own line — nothing gets cut off.

## Run locally

Terminal 1 — backend in dev mode (no Cloudflare Access, every request is `dev@example.com`):

```powershell
cd backend
npm ci --ignore-scripts
$env:DEV_IDENTITY_EMAIL='dev@example.com'; $env:ADMIN_EMAILS='dev@example.com'; $env:DATA_DIR='./data'
# optional, to see real devices:
# $env:HA_URL='http://homeassistant.local:8123'; $env:HA_TOKEN='<long-lived token>'; $env:HA_ENTITIES='light.virtuve,cover.uz_ielu'
npm run dev
```

Terminal 2 — frontend (Vite proxies `/api` to `http://localhost:8099`):

```powershell
cd frontend
npm ci --ignore-scripts
npm run dev     # http://localhost:5173
```

Checks: `npm run typecheck`, `npm test`, `npm run build`.

## Cloudflare Pages settings

| Setting | Value |
|---|---|
| Root directory | `frontend` |
| Build command | `npm ci --ignore-scripts && npm run build` |
| Output directory | `dist` |
| Env var `API_ORIGIN` | `https://api.libeks.eu` |
| Secret `ACCESS_CLIENT_ID` | Access service token ID (Zero Trust → Access → Service Auth) |
| Secret `ACCESS_CLIENT_SECRET` | Access service token secret |

SPA routing: no `_redirects` file is needed — Pages serves `index.html` for unknown paths when the
project has no `404.html` (a `/* /index.html 200` rule triggers Pages' infinite-loop warning).
`/api/*` is handled by the Pages Function before static assets.

## Proxy security (`lib/apiProxy.ts`)

- Requires the `cf-access-jwt-assertion` header Cloudflare Access adds (else `401`), forwards it as `X-Portal-User-Jwt`.
- Adds the service token so the request passes Access on `api.libeks.eu`.
- Forwards only an allowlist of client headers (`accept`, `accept-language`, `content-type`, `user-agent`,
  `if-none-match`); spoofed `x-portal-user-jwt` / `cf-access-*` / cookies / `authorization` are dropped.
- Upstream `Set-Cookie` is never returned; redirects (Access login) → `502 upstream_auth_failed`;
  unreachable / 10 s timeout → `502 ha_unavailable`. Only `GET`/`POST`.
