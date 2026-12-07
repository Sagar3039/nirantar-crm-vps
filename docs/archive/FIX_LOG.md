> **Archived report.** A point-in-time note from the Firebase era, kept for history. It does not describe the current VPS app.

# Fix Log

## Applied fixes during audit

### F-001 — Legacy campaign dispatch caller
- **File:** `src/pages/Campaigns.jsx`
- **Change:** `executeCampaign` now calls `dispatchCampaign` with `{ campaignId, accountId }`, using `campaign.sub_account_id`.
- **Reason:** `invoke` only handles voice-call actions and does not support `executeCampaign`.
- **Status:** Fixed in working tree.
- **Regression risk:** low — UI behavior preserved, but success feedback remains `alert()` style for consistency.

### F-002 — CampaignRecipient batch write bug
- **File:** `functions/src/marketing.js`
- **Change:** replaced `ref.set(...)` with `batch.set(ref, ...)`.
- **Reason:** recipients were never committed to Firestore, so dispatch reporting and recipient analytics were missing.
- **Status:** Fixed in working tree.

## No code changes made elsewhere
- Other issues were audited and documented but not rewritten without scope.
- Authentication, Google Sign-In, OAuth redirect URI configuration, and credential delivery remain environment/config problems rather than code fixes.

## Recommended follow-up fixes
1. Replace `alert()` feedback with `toast`/`sonner` to match the rest of the app.
2. Wire a UI entry point for `repairTenantData` if it must be operational.
3. Either implement or hide the placeholder marketing/affiliate/add-on/marketplace/snapshot screens.
4. Move Google Calendar token handling to the backend.
5. Reduce the 3.7 MB bundle with code-splitting.
6. Clean up the lint/typecheck errors before production hardening.
