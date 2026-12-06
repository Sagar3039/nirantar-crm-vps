---
name: run-tests
description: Run the right tests for the files changed on this branch without overloading the 7 GB dev PC, then check CI for the pushed commit. Use before handing off any code change.
argument-hint: "[file or area]"
---

1. List changed files: `git diff --name-only origin/main...HEAD` (plus uncommitted).
2. Pick tests, only for what changed:
   - `tests/*.test.js` touched or matching the area: `node --test tests/<file>.test.js`
   - page suites: `node tests/integration/<name>.integration.mjs`
   - server: `cd server && node --test test/<file>.test.js`
   - always `npm run lint`; UI text changed: `node scripts/i18n-audit.mjs` (then `--update-baseline` if intended).
   - new test file: confirm it is registered (`node --test tests/runner-coverage.test.js`).
3. Never run `npm run test:all`, the full `test:pages` or the full server suite locally.
4. Push the branch, then `CI_GATE_WAIT=1800 bash deploy/vps/ci-gate.sh $(git rev-parse HEAD)`.
5. Report: commands run, pass/fail counts, the decisive failing lines if any, CI run URL and conclusion. Never report a result you did not see.
