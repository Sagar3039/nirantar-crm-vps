# Nirantar CRM (Inasuitcase)

A multi-tenant CRM for agencies and their sub-accounts: contacts, conversations (SMS, voice, WhatsApp, Meta),
opportunities, workflows, calendars, email, sites and funnels, memberships, reputation, live chat, AI assist,
billing, support desk and a public help center.

## How it runs today

| Piece | What | Where |
|---|---|---|
| Web app | React 18 + Vite + Tailwind + Radix (`src/`) | Built on the VPS, served by Caddy at `/` |
| API and worker | Node 22 + Fastify (`server/`) | Docker containers on the VPS |
| Database | PostgreSQL 17 (system of record) | Docker container on the VPS, localhost only |
| Help site | Static site from `docs-site/` (plain Node build) | `docs.<brand domain>` via Caddy |
| Sign-in | Firebase Authentication **only** | Firebase project `nirantarcrm` |
| Hosting | Hostinger VPS (Mumbai), Docker Compose, Caddy (HTTPS) | `deploy/vps/` |

Firebase is used for sign-in and nothing else. No Firestore, Cloud Functions, Storage or Messaging
(see [docs/vps/FIREBASE_ZERO.md](docs/vps/FIREBASE_ZERO.md); `tests/firebase-zero-guard.test.js` enforces it).
`functions/`, `firestore.rules`, `firebase.json` and the other Firebase files are **legacy**, kept only because some
parity tests import them. Nothing deploys them, and `npm run deploy` refuses to run on purpose.

## Repository layout

| Path | What |
|---|---|
| `src/` | Web app |
| `server/` | API (`src/index.js`), worker (`src/worker.js`), migrations, server tests |
| `deploy/vps/` | Everything on the VPS: compose file, Caddyfile, release, rollout, backup, health, restore scripts |
| `docs-site/` | Public help center source (`content/*.md`) and its builder |
| `docs/vps/` | Current engineering docs: decisions, runbooks, feature notes |
| `tests/` | Web app unit, page (jsdom) and e2e tests |
| `functions/`, `firestore.*`, `storage.rules`, `firebase*.json` | Legacy Firebase version, not deployed |

## Running locally

Needs Node 22 and, for the server, a PostgreSQL 17 you can reach.

```bash
npm install                 # web app
npm --prefix server install # API and worker

npm run dev                 # web app on Vite's dev server
```

Main web app settings (Vite `VITE_*` variables): `VITE_CRM_API_URL` (the API base URL), `VITE_APP_HOSTS`,
`VITE_GOOGLE_PLACES_API_KEY`, and the optional App Check ones (`VITE_APPCHECK_*`).

Main server settings (environment): `DATABASE_URL`, `FIREBASE_PROJECT_ID`, `CREDENTIALS_KEY`, `PUBLIC_BASE_URL`,
`PUBLIC_API_URL`, `CORS_ORIGINS`, `PG_POOL_MAX`. Full annotated list: `server/.env.example`.

```bash
npm --prefix server run migrate   # apply migrations
npm --prefix server start         # API
npm --prefix server run worker    # background jobs
```

## Tests

| Command | What |
|---|---|
| `npm run lint` | ESLint |
| `npm test` | Unit and model tests |
| `npm run test:pages` | Page tests (jsdom) |
| `npm run build` | Production build |
| `npm --prefix server test` | Server tests (needs `TEST_DATABASE_URL` pointing at a Postgres 17) |

GitHub Actions (`.github/workflows/ci.yml`) runs all of these on every push. More detail, including the legacy
Firebase-only suites: [docs/TESTING.md](docs/TESTING.md).

## Deploying

Releases go to the VPS only, and only for a commit whose CI run passed
([docs/vps/RELEASE_GATE.md](docs/vps/RELEASE_GATE.md)).

* From a PC: `deploy/vps/release.sh` (production), `--staging`, `--rollback`, `--status`.
* From GitHub: the **Deploy to VPS** workflow.

A release builds the API image and web app on the VPS, runs migrations, starts the new API next to the old one and
switches only when it is healthy; any failure puts the previous release back.

Staging runs on the same box as a second compose project with its own database (`nirantar_staging`).

## Where to read next

* [deploy/vps/README.md](deploy/vps/README.md): the box, secrets, releases, backups, monitoring
* [docs/vps/RECOVERY_RUNBOOK.md](docs/vps/RECOVERY_RUNBOOK.md): what to do when something breaks
* [docs/vps/DECISIONS.md](docs/vps/DECISIONS.md): why things are the way they are
* [docs/vps/ROADMAP_STATUS.md](docs/vps/ROADMAP_STATUS.md): what is done and what is next
* [docs/vps/README.md](docs/vps/README.md): index of the feature and operations pages
* [DESIGN-SYSTEM.md](DESIGN-SYSTEM.md): UI tokens and components
* [docs/legacy-firebase/](docs/legacy-firebase/) and [docs/archive/](docs/archive/): old Firebase-era guides and reports, kept for history
