TASK: Agency Email Services page and Agency Launchpad email step answer 400
OBJECTIVE: Agency owners can see and save agency-level email sender settings (the defaults sub-accounts without their own fall back to), as in GoHighLevel.
OWNER: backend-developer
INPUTS: docs/vps/QA_REPORT.md (B4); server/src/email/identities.js ctxFor (~line 161-165); src/pages/settings EmailServicesSettings, AgencyLaunchpad (send subAccountId "agency_default").
DEPENDENCIES: none. Email lane: coordinate with the email & messaging agent.
EXPECTED OUTPUT: getEmailStatus (and the save callables) accept "agency_default" for an agency admin and read/write the `agency_default:<agencyId>` row the sender resolver already reads; server test.
ACCEPTANCE CRITERIA:
- Agency admin: POST /api/v1/callables/getEmailStatus {subAccountId:"agency_default"} answers 200 with the agency default settings.
- Sub-account user (not agency admin): same call answers 403.
- Agency settings > Email Services and Agency Launchpad load with no failed request.
STATUS: Backlog
BLOCKERS: none
EVIDENCE: Checked: production 2026-12-06, opening /settings?tab=email-services as platform admin -> POST /api/v1/callables/getEmailStatus 400 "Open a sub-account to change its email settings." Same on Agency Launchpad. Assumed: the resolver's agency_default row is the intended storage (read from code, not run).
