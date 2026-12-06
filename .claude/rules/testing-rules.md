---
paths:
  - "tests/**"
  - "server/test/**"
  - "src/**"
  - "server/src/**"
  - ".github/workflows/**"
---

# Testing rules

- Every bug fix ships with a test that fails without the fix.
- Every feature has tests for its acceptance criteria, including permission-denied and empty states.
- Register new files: `tests/*.test.js` in `tests/run-tests.js`; `tests/integration/*.integration.mjs` in `package.json` `test:pages` (`tests/runner-coverage.test.js` enforces it).
- Locally run only the files you touched plus `npm run lint` (the dev PC has 7 GB RAM). CI runs the full suites.
- Done means CI green for the exact commit: `CI_GATE_WAIT=1800 bash deploy/vps/ci-gate.sh <sha>`.
- Never fabricate or summarise test results you did not see; paste the decisive lines.
- Never weaken an assertion to make a test pass; flaky tests get their cause fixed.
- Test data is synthetic. No real customer data in fixtures.
