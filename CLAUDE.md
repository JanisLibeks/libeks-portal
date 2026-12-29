# libeks-portal — notes for Claude Code

This repo is PUBLIC. Never commit personal data, emails, IP addresses, hosting details,
Access AUD tags or tokens. Those live in a separate private notes repo.

## Layout
- `backend/` — Home Assistant OS app (Node 26 + TypeScript, Fastify, `node:sqlite`). Built on the Pi by
  the HA Supervisor from `backend/Dockerfile`; options in `backend/config.yaml`, read in `src/settings.ts`.
- `frontend/` — React + Vite + Tailwind PWA served by a Cloudflare Worker (`wrangler.jsonc`,
  `worker/index.ts`), which also proxies `/api/*` to the backend (`lib/apiProxy.ts`).
- `docs/api.md` — the API contract. Keep it in sync with every API change.

## Checks (all must pass before pushing)
```
cd backend  && npm ci --ignore-scripts && npm run typecheck && npm test
cd frontend && npm ci --ignore-scripts && npm run typecheck && npm test && npm run build
```

## Releasing
- Frontend: push to `main` → the Worker deploys automatically.
- Backend: bump `version` in BOTH `backend/config.yaml` and `backend/package.json`, push; then update
  the app in Home Assistant (Settings → Apps → Libeks Portal → Update).

## Conventions
- Authentication is Cloudflare Access only; the backend verifies the Access JWTs and does authorization.
- Home Assistant is only reachable through the explicit entity whitelist / labels and allowed actions.
- UI strings in Latvian (`frontend/src/i18n/lv.ts`), phone-first, ≥44 px touch targets.
- No code comments: CI (`.github/no-comments`) fails on comments in new or changed lines. Reasons go to `docs/` or the commit message.
- Few dependencies; GitHub Actions pinned to commit SHAs; Dependabot with a cooldown.
- The Worker proxy only allows GET and POST (use `POST …/delete` style endpoints).
