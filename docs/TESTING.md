# Testing

Everything CI runs (`.github/workflows/ci.yml`) on every push, and what a release needs to be green
([docs/vps/RELEASE_GATE.md](vps/RELEASE_GATE.md)).

## Web app (`src/`)

| Command | What |
|---|---|
| `npm run lint` | ESLint (unused imports, hooks rules) |
| `npm test` | Unit and model tests (`tests/run-tests.js`, Node's built-in test runner) |
| `npm run test:pages` | Page tests: the real `<App/>` in jsdom (sidebar on every route, read / unread, crash panels, ...). A few suites measure real layout and need headless Chromium |
| `npm run build` | Production build (Vite) |

`tests/firebase-zero-guard.test.js` (part of `npm test`) fails if anything in `src/` uses Firebase beyond Authentication.

## Server (`server/`)

```bash
TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/postgres npm --prefix server test
```

Needs a PostgreSQL 17 you can create databases in. Install the root dependencies too: some server tests compare
with the web app's `src/lib` copies.

## Legacy Firebase suites (not in CI)

`npm run test:functions`, `npm run test:rules` (Firestore emulator, Java 11+) and `npm run test:e2e` (Playwright
against the Auth, Firestore and Functions emulators) test the old Firebase version in `functions/` and
`firestore.rules`. Nothing deploys that code. `npm run test:all` still chains them, so prefer the commands above.
