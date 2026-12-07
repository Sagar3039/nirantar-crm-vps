> **Legacy (Firebase era).** A Firestore migration plan. Current team and permission rules: [docs/vps/ADMIN.md](../vps/ADMIN.md) and [docs/vps/SECURITY.md](../vps/SECURITY.md).

# Multi-Agency Permission Hierarchy - what changed & how to deploy

This implements the 5-role hierarchy from the permission spec:
Platform Admin → Agency Owner → Sub-Account Admin → Staff → Viewer,
each scoped by USER + ROLE + SCOPE (agency_id / assigned_subaccounts).

## Files changed

**Backend**
- `functions/src/lib/guard.js` - role hierarchy + scope checks (rewritten)
- `functions/src/agencies.js` - new: create/list/update/delete Agencies (Platform Admin)
- `functions/src/auth.js` - bootstrap, profile, listUsers/setUserStatus now agency-aware
- `functions/index.js` - wires up the new agency functions
- `firestore.rules` - rewritten: enforces the agency boundary on every
  tenant collection, plus per-module Staff permissions (contacts,
  conversations, opportunities default to create/edit yes, delete no)

**Frontend**
- `src/lib/AuthContext.jsx` - exposes `role`, `agencyId`, `isPlatformAdmin` /
  `isAgencyOwner` / `isSubAccountAdmin` / `isStaff` / `isViewer`, `permissions`,
  and a `canPerform(user, module, action)` helper
- `src/components/AgencyGuard.jsx`, `src/components/PlatformAdminGuard.jsx` - route guards
- `src/pages/PlatformAgencies.jsx` - new Platform Admin console (create/suspend agencies)
- `src/pages/Team.jsx` - 5-role picker, agency-scoped roster, permission-safe writes
- `src/pages/Settings.jsx` - the old duplicate Team panel now points to `/team`
- `src/pages/SubAccounts.jsx` - stamps `agency_id` on newly created sub-accounts
- `src/App.jsx`, `src/components/Layout.jsx` - `/platform/agencies` route + nav item

## Deploy steps

1. `firebase deploy --only firestore:rules`
2. `firebase deploy --only functions`
3. Deploy the frontend as usual.
4. Whoever signs in first (or already has no active `platform_admin`) can call
   `bootstrapFirstAdmin` from the "not approved yet" screen - this promotes them
   to Platform Admin **and** creates a "Primary Agency", backfilling `agency_id`
   onto any pre-existing sub-accounts so they don't become orphaned.
5. From there, Platform Admin can create additional agencies from
   **Agencies** in the sidebar, and invite Agency Owners from **Team**.

## Signup default: instant Agency Owner

Once a platform admin exists for the app, any brand-new user who signs in
for the first time is immediately made the active **Agency Owner** of their
own new agency (a fresh `Agency` doc, `agency_id` set, `status: active`) -
no pending-approval wait. This only applies to the very first sign-in for
that Firebase Auth user; the very first user of the entire app is still
handled by `bootstrapFirstAdmin` and becomes Platform Admin instead.

**Tradeoff to be aware of:** because a cold sign-up now immediately owns
its own agency, there's currently no self-serve way for an Agency Owner to
pull that person into *their* agency afterwards - `setUserStatus` only lets
an Agency Owner manage users already in their own agency (or a truly new,
still-pending user with no agency at all, which no longer happens for cold
sign-ups). Only a Platform Admin can move a user into a different agency.
If you want real team invites (join *this specific* agency instead of
spinning up a new one), that needs an invite-token system - happy to build
one if useful.



- Per-button UI enforcement (hiding delete buttons for Staff without the
  `delete` permission, hiding create for Viewer) is enforced at the data
  layer (Firestore rules) but not yet mirrored in every individual page's
  UI (Contacts, Conversations, Opportunities, etc.) - `canPerform()` in
  `AuthContext.jsx` is ready to wire into those pages' buttons.
- Agency Owner "Assign Sub-Account Admin" is done via the Team role
  dropdown (assigns `sub_account_admin` + the sub-account in
  `assigned_subaccounts`), not a dedicated per-sub-account picker.
