> **Archived report.** A point-in-time note from the Firebase era, kept for history. It does not describe the current VPS app.

# Consolidated Audit Findings — Nirantar CRM

## Confirmed Findings

### CRITICAL
- **F-001 — Legacy Campaigns "Send Now" used the wrong Cloud Function**
  - **Status:** Fixed in working tree
  - **Evidence:** `src/pages/Campaigns.jsx:109-119` called `httpsCallable(functions, "invoke")({ action: "executeCampaign" })`. `functions/src/twilioVoice.js` only supports call actions like `endCall`, `setCallHold`, `blindTransfer`, and recording controls. There is no `executeCampaign` case, so every SMS "Send Now" action on the agency Campaigns page hit the default branch and failed with `Unknown action: executeCampaign`.
  - **Impact:** SMS dispatch button always failed.
  - **Fix:** Route to `dispatchCampaign` with `campaignId` + `accountId` sourced from `campaign.sub_account_id`.

- **F-002 — `dispatchCampaign` never persisted `CampaignRecipient` documents**
  - **Status:** Fixed in working tree
  - **Evidence:** `functions/src/marketing.js:239-244` built a Firestore batch, then called `ref.set(...)` instead of `batch.set(ref, ...)`. `batch.commit()` committed an empty batch, so no per-recipient rows were written.
  - **Impact:** `getCampaignStats`, `CampaignRecipient` analytics, and per-recipient audit data were missing even though sends succeeded.
  - **Fix:** Write each recipient into the batch via `batch.set`.

### HIGH
- **F-003 — Backend-only utilities are unreachable from the UI**
  - **Status:** Confirmed
  - **Evidence:** `repairTenantData`, `setDefaultCountryCode`, `getCampaignStats`, and `removeSubAccountStaff` are exported in `functions/index.js`, but only some have frontend callers.
    - `removeSubAccountStaff` does have a caller in `src/components/settings/SubAccountStaffManager.jsx:497`, so that part of the audit was incorrect.
    - `getTwilioNumbers` has multiple callers (`src/hooks/useTwilioNumbers.js:31`, `src/pages/account/AccountPhoneSystem.jsx:27`, `src/pages/account/Launchpad.jsx:248`, `src/components/contacts/BulkSmsModal.jsx:61`, `src/components/settings/SubAccountPhoneSystem.jsx:47`, `src/components/settings/SubAccountStaffManager.jsx:168`).
  - **Impact:** Administrative utilities exist but are not discoverable from the UI except where already wired.
  - **Recommendation:** Keep only the functions the UI actually uses, or add UI controls for the rest.

- **F-004 — Agency-level settings pages are still placeholder screens**
  - **Status:** Confirmed
  - **Evidence:** `src/pages/SubAccountConfig.jsx:47-53` renders `PlaceholderTab` for 5 of 6 tabs; `src/pages/AffiliatePortal.jsx` is static mock copy with hardcoded zeros and no copy handler; `src/pages/AddOns.jsx` is a static catalog; `src/pages/AccountSnapshots.jsx`, `src/pages/AppMarketplace.jsx`, and `src/pages/DesktopApp.jsx` are also static placeholders.
  - **Impact:** Several visible features are not functional.
  - **Recommendation:** Either wire them to real data or mark them clearly as previews and hide the nonfunctional actions.

### MEDIUM
- **F-005 — Google Calendar integration bypasses the backend and stores OAuth access token in `localStorage`**
  - **Status:** Confirmed
  - **Evidence:** `src/lib/googleCalendarService.js:6-95` stores `nirantar_gcal_access_token`, email, and expiry in `localStorage`, then calls Google Calendar REST endpoints directly from the browser.
  - **Impact:** Bearer tokens are exposed to XSS, and there is no server-side refresh or revocation flow.
  - **Recommendation:** Move calendar auth/token storage to the same backend-controlled pattern used for mailbox sync, or at minimum revoke tokens on disconnect and shorten client-side persistence.

- **F-006 — Production bundle is very large**
  - **Status:** Confirmed
  - **Evidence:** `npm run build` produced `dist/assets/index-D9XvC354.js` at **3,685.50 kB** (gzip ~885.75 kB) and warned that chunks exceed 500 kB.
  - **Impact:** Slow first load on low-bandwidth clients and higher runtime memory pressure.
  - **Recommendation:** Code-split heavy routes/modules and inspect manualChunks for Firebase, Recharts, Quill, and Three.js.

### LOW
- **F-007 — Legacy page uses `alert()` and `window.alert()` for user feedback**
  - **Status:** Confirmed
  - **Evidence:** `src/pages/Campaigns.jsx` used `alert()` for both success and failure; the new dispatch fix now uses `window.alert()` to remain consistent with the existing page.
  - **Impact:** Inconsistent UX and weaker error handling.
  - **Recommendation:** Replace alerts with the existing `toast`/`sonner` pattern.

- **F-008 — Lint and type health are not production-ready**
  - **Status:** Confirmed
  - **Evidence:** `npx eslint src/` returned **265 problems** (89 errors, 176 warnings). `npm run typecheck` fails with many `TS2739`/`TS2339` errors, mostly prop/typing drift across components.
  - **Impact:** Higher regression risk and noisy code review.
  - **Recommendation:** Fix the real errors first; ignore cosmetic unused-import warnings until the next cleanup pass.

- **F-009 — Route/data quality is uneven**
  - **Status:** Confirmed
  - **Evidence:** `/contacts` delegates to real child tabs, `/conversations` is functional, `/platform/*` pages work, and `/account/*` views are wired to Firestore. In contrast, `/affiliate-portal`, `/app-marketplace`, `/add-ons`, `/account-snapshots`, and `/desktop-app` are static placeholders.
  - **Impact:** The product looks complete in navigation but is not fully implemented everywhere.
  - **Recommendation:** Mark placeholder pages as preview only, or wire them to real data.

## Unverified / Agent-Reported Items Rejected During Verification
- The claim that `/dashboard` crashes on `fetch(firebaseConfig)` was **not reproduced** in the current codebase; the file uses Firestore helpers instead.
- The claim that `removeSubAccountStaff`, `getCampaignStats`, `setDefaultCountryCode`, `repairTenantData`, and `getTwilioNumbers` had no frontend callers was **partially wrong**: only `repairTenantData` and `getCampaignStats` remain unwired; the others are already used in the app.
- The claim that `Campaigns.jsx` always called the wrong endpoint was **correct** and has been fixed.

## Verification Notes
- `functions/index.js` exports 63 callables; all checked routes/functions exist.
- `npm test` in `functions/` passed **53/53**.
- Root `node tests/run-tests.js` passed **170/170**.
- `npx vite build` passed.
- `npx eslint src/` and `npm run typecheck` still need cleanup work.
