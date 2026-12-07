> **Archived report.** A point-in-time note from the Firebase era, kept for history. It does not describe the current VPS app.

# Test Results

## Commands actually run

### `npx vite build`
- Result: **PASS**
- Build completed successfully; 2919 modules transformed.
- Warning: chunks >500 kB after minification.
- Bundle output: `dist/index.html` 0.67 kB, CSS 166.37 kB, JS ~3.68 MB.

### `npm test` inside `functions/`
- Result: **PASS**
- 53/53 tests passed.

### `node tests/run-tests.js` at repo root
- Result: **PASS**
- 170 tests passed, 0 failures.

### `npx eslint src/`
- Result: **FAIL**
- 265 problems found (89 errors, 176 warnings).
- Most issues are unused imports/vars plus some real JSX/typing drift.

### `npm run typecheck`
- Result: **FAIL**
- TypeScript reports many `TS2739`/`TS2339` errors across JSX components.

## Commands that were not run / could not be verified
- Authenticated browser smoke tests.
- Live Cloud Function deployment smoke test.
- Live Twilio/SendGrid send path verification.
- Database authorization test with real roles.
- `npm audit` — not executed.
- `npm ls` — not executed.

## Notes
- Frontend build and both test suites pass.
- Production readiness is still blocked by lint/type failures and incomplete authentication/browser verification.
