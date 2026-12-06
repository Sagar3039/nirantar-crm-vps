# Inasuitcase CRM (repo: nirantar-crm-vps)

GoHighLevel-style CRM for marketing agencies: platform > agencies > sub-accounts. User-facing brand is
**Inasuitcase** (never "Nirantar"). Match GoHighLevel behaviour; when unsure, check GHL's docs.

## Stack
- Web: React 18 + Vite + Tailwind + Radix (`src/`), kit in `src/components/app/kit.jsx`, rules in `DESIGN-SYSTEM.md`, i18n via react-i18next (`docs/vps/I18N.md`).
- API + worker: Node 22, Fastify, PostgreSQL 17 (`server/`), migrations in `server/migrations/`.
- Auth: Firebase Authentication only. Nothing else uses Firebase; never deploy to Firebase from here.
- Hosting: one Hostinger VPS (Mumbai) with Docker Compose + Caddy (`deploy/vps/`, `docs/vps/`).

## Commands
- Lint: `npm run lint`. Root tests: `node tests/run-tests.js` or one file `node --test tests/<file>.test.js`.
- One page suite: `node tests/integration/<name>.integration.mjs`. One server test: `cd server && node --test test/<file>.test.js`.
- i18n gate after UI text changes: `node scripts/i18n-audit.mjs --update-baseline`.
- CI (GitHub Actions `CI`) runs everything on every push; `bash deploy/vps/ci-gate.sh <sha>` reads its result.

## Team
The dev team is defined in `.claude/agents/` (CTO + 7 specialists); how it works: `docs/team/README.md`.
Shared rules: `.claude/rules/`. Task hand-offs: `docs/team/tasks/`.

## Hard limits
- The dev PC has 7 GB RAM: run only the tests you touched locally; full suites run in CI.
- Production is read-only for everyone but the CTO's release step; releases need the owner's OK.
- Large accounts (FranNest, sub-account `QbJGv6Nt5zXrHbSt4phT`, ~166k contacts): never read all rows; filter by `sub_account_id`, use LIMIT. Live checks go in sub-account "Testing" (`nRfdfjqM3WvMGV0DmONY`).
