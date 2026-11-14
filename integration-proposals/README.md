# Build-wave rules (read before you write code)

Seven agents build features at the same time in this repo. To avoid overwriting each other:

## You may edit
- The files listed as YOURS in your brief (plus new files you create in your own folders).
- Your own Cloud Functions module `functions/src/wave/<your-name>.js` - every export is deployed automatically
  (index.js loops over the wave modules; a duplicate export name throws, so prefix unusual names).
- Your own test files: `functions/test/<your-name>-*.test.js` (node:test, run with `npm --prefix functions test`)
  and `tests/<your-name>-*.test.js` (node:test, picked up by `npm test`).

## You may NOT edit (the lead integrates these)
- `functions/index.js`, `firestore.rules`, `storage.rules`, `firestore.indexes.json`, `firebase.json`,
  `src/App.jsx` (routes), `src/components/ui/*`, `src/components/app/kit.jsx`, `src/components/app/confirm.jsx`,
  `src/index.css`, `tailwind.config.js`, `DESIGN-SYSTEM.md`, `package.json` files.
- Instead write what you need into `integration-proposals/<your-name>.md`:
  - **Firestore rules**: exact `match` blocks (use the helpers already in firestore.rules: read it first;
    tenant docs carry `sub_account_id` + `agency_id`; reuse `canReadTenantDoc` / `canWriteTenantDoc` patterns).
    Client-locked collections (only functions write) should be `allow write: if false`.
  - **Indexes** for any composite query you add.
  - **Routes** to add to `src/App.jsx` (path, lazy component file, public or signed-in, sub-account or agency),
    and whether a public route must skip the auth gate (see `isStaticPublicRoute` / `isPublicRoute` in App.jsx).
  - **npm packages** you need (functions or web) with the exact version - prefer none.
  - **Secrets / env vars** (e.g. `STRIPE_SECRET_KEY`): name, where read, and behaviour when missing
    (must degrade gracefully - never crash a page or a function because a key is absent).
  - **Contracts** other agents rely on (callable names + argument/return shapes).

## Engineering rules
- Real features only: persist to Firestore, call real callables, no toast-only buttons, no mock data, no
  "coming soon". If something truly needs a third-party account we don't have (Meta, Google Business,
  OpenAI/Anthropic key, live Stripe), implement the real code path behind a configured secret and show a
  clear "Connect X / add your key in Settings" state when it is missing - not fake success.
- Server-side: validate input, check tenancy with `functions/src/lib/guard.js` (requireActiveUser,
  loadSubAccount, role helpers) exactly like existing callables; never trust `accountId` from the client
  without checking the caller may access it. Public (unauthenticated) endpoints must validate tokens/slugs
  and rate-limit or cap what they write.
- Frontend: follow `DESIGN-SYSTEM.md` and use `src/components/app/kit.jsx` (Page, PageHeader, PageTabs,
  Section, StatCard, EmptyState, StatusPill, Toolbar, SearchInput, Field, NativeSelect, Pagination,
  FormDialog) and `confirmAction` / `promptText` from `src/components/app/confirm.jsx`. Never window.confirm.
- Collections the app uses: Contact, Deal (opportunities - the ONLY opportunity collection going forward),
  Pipeline, Activity (messages, notes, tasks, calls), Appointment, BookingCalendar, Calendar*, Automation,
  AutomationRun, Campaign, EmailTemplate, SmsTemplate, Snippet, SubAccount, Agency, Users, PayProduct,
  PayInvoice, PayLink, PayTransaction, PaySubscription, CustomField, CustomValue, SmartList, Company, Task.
- Do NOT start servers, browsers, emulators or Playwright (the PC is low on RAM). Verify with
  `npx eslint <your changed files> --quiet`, `npm --prefix functions test` and `npm test` (run each at most a
  few times). The lead verifies in the browser afterwards.
- Keep existing tests passing. Add tests for new server logic (pure helpers are easiest to test).

## Report (final message)
Files changed/created, features now real (and how they work end to end), anything still not done and why,
plus "see integration-proposals/<name>.md" for what the lead must wire.
