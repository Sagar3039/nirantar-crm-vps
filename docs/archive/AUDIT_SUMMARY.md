> **Archived report.** A point-in-time note from the Firebase era, kept for history. It does not describe the current VPS app.

# Audit Summary

## Scope
Static source audit, backend/function inventory, Firestore rules review, route mapping, and executable verification for Nirantar CRM.

## Architecture
- React 18 + Vite + React Router frontend.
- Firebase Auth, Firestore, Storage, Cloud Functions v2.
- Twilio Voice/SMS/WhatsApp, SendGrid, Gmail/Microsoft mailbox OAuth.
- 4 frontend shells: public, platform, agency, sub-account.
- 50+ declared routes and 63 exported Cloud Functions.

## Verification
- Production build: **PASS** (`vite build`; 2919 modules; large-bundle warning).
- Root tests: **PASS** — 170 tests, 0 failures.
- Cloud Functions tests: **PASS** — 53 tests, 0 failures.
- ESLint: **FAIL** — 265 problems (89 errors, 176 warnings).
- Typecheck: **FAIL** — many existing JSX/TypeScript prop and inferred-type errors.
- Authenticated browser route coverage: blocked; no safe staging credentials supplied.
- External email/SMS/voice side effects: not executed.

## Confirmed Risk Profile
- **Critical fixed:** legacy Campaigns Send Now called unsupported `invoke/executeCampaign`.
- **Critical fixed:** campaign recipient batch writes were no-ops (`ref.set` instead of `batch.set`).
- **High:** multiple visible pages remain static placeholders or have dead actions.
- **Medium:** Google Calendar stores OAuth bearer token in localStorage.
- **Medium:** 3.7 MB production JS bundle.
- **Medium:** lint/typecheck failures.

## Release Recommendation
**Not ready for production.** Core CRM, auth, tenant guards, automation, messaging, and marketing tests are strong. Release blocked by incomplete visible features, unverified authenticated UI, lint/type failures, token storage design, and production deployment/configuration verification.

## Immediate Actions
1. Deploy and smoke-test fixed `Campaigns.jsx` and `marketing.js` in staging.
2. Move Google Calendar OAuth handling server-side.
3. Either implement or hide/label placeholder pages.
4. Reduce bundle size.
5. Resolve lint errors and typecheck failures.
6. Add authenticated browser smoke tests and campaign dispatch integration tests with provider mocks.
