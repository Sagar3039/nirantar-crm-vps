# Sites agent: integration proposals

Funnels, websites, forms and surveys. Everything below is what the lead must wire; the code that uses it is
already in place.

## 0. Blocker for every wave agent: `functions/index.js` does not export the wave modules

`index.js` line 43 does `module.exports = { … }`, but the wave loop (lines ~195-199) writes to `exports[k]`.
After the reassignment, `exports` still points at the original empty object, so **none** of the wave functions
are exported or deployed. Checked with `node -e "require('./functions/index.js')"`: crm 0/4, conversations 0/4,
calendars 0/5, payments 0/6, growth 0/24, sites 0/4, agency 0/14. The fix is to change both `exports[k]` to
`module.exports[k]` in that loop.

## 1. Routes (`src/App.jsx`)

Add two lazy public routes. They must render without waiting for auth and without the app shell.

```jsx
const PublicForm = lazyWithRetry(() => import('./pages/public/sites/PublicForm'));
const PublicSitePage = lazyWithRetry(() => import('./pages/public/sites/PublicSitePage'));
...
<Route path="/f/:accountId/:formId" element={<PublicForm />} />
<Route path="/s/:accountId/:siteSlug" element={<PublicSitePage />} />
<Route path="/s/:accountId/:siteSlug/:pageSlug" element={<PublicSitePage />} />
```

Add `location.pathname.startsWith('/f/') || location.pathname.startsWith('/s/')` to **both**
`isStaticPublicRoute` and `isPublicRoute` in `AuthenticatedApp`.

The editor and form builder need no new routes. They live inside the existing `/account/:accountId/sites` route,
selected by query params: `?tab=funnels|websites|forms`, `?site=<id>`, `?form=<id>`.

### Fast path in `src/main.jsx` (recommended, so public pages never download App.jsx)

The public pages import only React, react-router, `src/components/sites/{FormRenderer,SiteRenderer,publicApi,
blockLibrary,formModel}.js(x)` and `src/pages/public/sites/*`. They use plain `fetch` against the HTTP functions,
with **no Firebase SDK**, so they can boot like the landing page:

```js
const PublicForm = lazy(() => import('@/pages/public/sites/PublicForm'));
const PublicSitePage = lazy(() => import('@/pages/public/sites/PublicSitePage'));
const path = window.location.pathname;
const startsOnPublicSite = path.startsWith('/f/') || path.startsWith('/s/');
// Custom domains (section 6): any host that is not one of the app's own hosts renders the site for that host.
const APP_HOSTS = (import.meta.env.VITE_APP_HOSTS || 'localhost,127.0.0.1,nirantarcrm.web.app,nirantarcrm.firebaseapp.com').split(',');
const onCustomDomain = !APP_HOSTS.includes(window.location.hostname);

if (startsOnPublicSite || onCustomDomain) {
  // skip loadApp() and skip applyBranding() (the page sets its own title/favicon)
  ReactDOM.createRoot(root).render(
    <BrowserRouter><Suspense fallback={null}><Routes>
      {onCustomDomain
        ? <Route path="/:pageSlug?" element={<PublicSitePage host={window.location.hostname} />} />
        : <>
            <Route path="/f/:accountId/:formId" element={<PublicForm />} />
            <Route path="/s/:accountId/:siteSlug/:pageSlug?" element={<PublicSitePage />} />
          </>}
    </Routes></Suspense></BrowserRouter>);
}
```

Until this lands, the routes in App.jsx work. They are just heavier on first load. Also note that
`applyBranding()` re-sets `document.title` to "Nirantar" at 500 ms. The public pages re-apply their own title at
700 ms to work around this, but the fast path makes that unnecessary.

## 2. Firestore rules (`firestore.rules`)

`tests/firestore-rules-static.test.js` currently fails on `Form, FormSubmission, SiteDomain, SitePage` until these
blocks exist (the other names it lists belong to other agents).

```
    // Forms & surveys: edited in the app, read publicly only through the sitesPublic function.
    match /Form/{docId} {
      allow read: if canReadTenantDoc(resource.data);
      allow create: if canWriteTenantDoc(request.resource.data, 'sites', 'create');
      allow update: if canUpdateTenantDoc(resource.data, request.resource.data, 'sites');
      allow delete: if canWriteTenantDoc(resource.data, 'sites', 'delete');
    }

    // Written only by the submitForm function.
    match /FormSubmission/{docId} {
      allow read: if canReadTenantDoc(resource.data);
      allow write: if false;
    }

    // Published page snapshots + stats counters: written only by publishSite / sitesPublic.
    match /SitePage/{docId} {
      allow read: if canReadTenantDoc(resource.data);
      allow write: if false;
    }

    // Slug index (id "<accountId>__<slug>"): written only by publishSite.
    match /SiteSlug/{docId} {
      allow read: if canReadTenantDoc(resource.data);
      allow write: if false;
    }

    // Custom-domain claims (id = hostname). `verified` is flipped by the platform admin after the domain is
    // connected in Firebase Hosting (section 6). Nobody else writes here.
    match /SiteDomain/{domain} {
      allow read: if canReadTenantDoc(resource.data);
      allow update: if isPlatformAdmin()
        && request.resource.data.diff(resource.data).affectedKeys().hasOnly(['verified', 'verified_at', 'updated_at']);
      allow create, delete: if false;
    }

    // Per-session dedupe markers for page views / conversions. Server only.
    match /SiteVisit/{docId} {
      allow read, write: if false;
    }
```

Optional: switch the existing `match /Site/{docId}` block from module `'general'` to `'sites'`, so staff
"sites" permissions apply. `publishSite` already checks `requirePermission(…, 'sites', 'edit')`.

**TTL policy** (console or gcloud): collection `SiteVisit`, field `expires_at` (30 days). Without it, the docs
just accumulate. They are small and nothing reads them.

## 3. Indexes (`firestore.indexes.json`)

```json
{ "collectionGroup": "FormSubmission", "queryScope": "COLLECTION",
  "fields": [ { "fieldPath": "sub_account_id", "order": "ASCENDING" },
              { "fieldPath": "form_id", "order": "ASCENDING" },
              { "fieldPath": "created_at", "order": "DESCENDING" } ] }
```

Without it, the submissions table falls back to an unordered read and sorts in the browser. Every other query is
equality-only on one or two fields (`Site`, `Form`, `SitePage` by `sub_account_id` [+ `site_id`]), so it needs no
composite index.

## 4. Storage rules (there is no `storage.rules` in the repo yet)

Uploads (section images, og:image) go to `accounts/{accountId}/sites/{siteId}/{file}` through
`getStorageInstance()`. Published pages are public, so these files must be publicly readable. Writes are limited
to people with access to the sub-account:

```
rules_version = '2';
service firebase.storage {
  match /b/{bucket}/o {
    function profile() { return firestore.get(/databases/(default)/documents/Users/$(request.auth.uid)).data; }
    function subAgency(acc) { return firestore.get(/databases/(default)/documents/SubAccount/$(acc)).data.get('agency_id', null); }
    function canWriteAccount(acc) {
      return request.auth != null && profile().get('status', 'active') == 'active' && (
        profile().role == 'platform_admin'
        || (profile().role == 'agency_owner' && subAgency(acc) != null && subAgency(acc) == profile().get('agency_id', null))
        || acc in profile().get('assigned_subaccounts', [])
      );
    }
    match /accounts/{accountId}/sites/{rest=**} {
      allow read: if true;
      allow write: if canWriteAccount(accountId)
        && request.resource.size < 5 * 1024 * 1024
        && request.resource.contentType.matches('image/.*');
    }
  }
}
```

Add `"storage": { "rules": "storage.rules" }` to `firebase.json`. If other agents also need Storage paths, merge them
into the same file.

## 5. Cloud Functions (`functions/src/wave/sites.js`, auto-exported)

| Export | Kind | Contract |
|---|---|---|
| `sitesPublic` | HTTP, public, CORS | `GET /form?accountId&formId` → `{ form }` (public view: no notify emails, no tags). `GET /page?accountId&site&page` or `?host&page` → `{ account_id, site:{id,name,slug,type,theme,nav}, page:{id,name,slug,seo,sections,next_page_slug} }`. `POST /track {accountId,siteId,pageId,sessionId,event:"view"|"conversion"}`. |
| `submitForm` | HTTP, public, CORS | `POST {accountId, formId, answers:{fieldId:value}, utm, page:{url,referrer,title,site_id,page_id}, sessionId, userAgent, _hp, _t}` → `{ ok, submission_id, on_submit:{type:"message",message}|{type:"redirect",url} }`. 400 `{error, errors:{fieldId:msg}}` on validation errors, 404 for a wrong account/form, 403 for drafts, 429 when rate-limited. |
| `publishSite` | callable | `{accountId, siteId}` → `{ ok, slug, pages:[{name,slug}], path:"/s/<acc>/<slug>", domain_warning }`. Requires `sites:edit`. |
| `unpublishSite` | callable | `{accountId, siteId}` → `{ ok }`. |

No new secrets. The optional env `SITES_IP_SALT` salts the IP hash stored on submissions (it has a default). Staff
notification emails use the existing `sendEmailInternal` (the sub-account's SendGrid settings or
`SENDGRID_API_KEY`). When email is not configured, the submission still succeeds and is marked
`notification: "failed"`. The submissions table shows that.

Spam protection: there is a honeypot field (`_hp`), and anything submitted under 800 ms after render is treated as
a bot (accepted quietly, nothing stored). Rate limits use the existing `RateLimits` counter: 6/min per IP hash
(`form_ip`), 120/min per form (`form_submit`), and 60/min per IP for tracking (`site_track`).

Optional Hosting rewrite for same-origin calls and CDN caching of published pages (the GET responses send
`Cache-Control: public, max-age=30, s-maxage=120`):
`{ "source": "/api/sites/**", "function": "sitesPublic" }` and `{ "source": "/api/submit-form", "function": "submitForm" }`,
then set `VITE_SITES_API_BASE` accordingly (see `src/components/sites/publicApi.js`).

## 6. Contracts other agents rely on

### `FormSubmission` (the growth agent's `form_submitted` trigger should fire on **create** of this doc)
```
{ sub_account_id, agency_id?, form_id, form_name,
  contact_id: string|null,          // null only if the visitor gave neither email nor phone
  contact_created: bool,
  answers: { [fieldId]: string|number|boolean|string[] },
  answers_labelled: [{ field_id, label, value }],
  contact_fields: { first_name?, last_name?, email?, phone?, company?, ... },   // what was mapped
  email, phone, tags_applied: [string],
  utm: { utm_source?, utm_medium?, utm_campaign?, utm_term?, utm_content?, gclid?, fbclid? },
  page: { url?, referrer?, title?, site_id?, page_id? },
  ip_hash, user_agent, created_at (ISO),
  notification?: "sent"|"failed" }   // set right after create, so trigger on create, not update
```
Trigger filters should match on `form_id`. Before the submission is written, the contact has already been
upserted (by email, then phone, within `sub_account_id`) with the form's tags merged.

### `Activity` written on the contact
`{ type: "form_submission", title: "Submitted <form>", description: "Label: value\n…", contact_id, contact_name,
sub_account_id, form_id, submission_id, direction: "inbound", created_date, created_at }`.

### `Contact` fields set by forms
Standard keys `first_name, last_name, email, phone, company, job_title, website, address, city, state, postal_code,
country, date_of_birth`, plus `custom_fields.<CustomField id>`. New contacts get `status:"lead"`,
`source:"Form: <name>"`, `created_source:"form"`, `tags`, and `attribution` (UTM + form_id) when UTMs were present.

### `Form` / `Site` / `SitePage` shapes
Documented at the top of `functions/src/sites/forms.js` and `functions/src/sites/blocks.js`. Legacy `Site` docs
(`{name, url}` with no `type`) are shown as **External link** rows under Websites. New ones are created with
`type: "link"`. They are never published.

## 7. Custom domains: what is real, and what the lead/infra must do

Already implemented:
- Each funnel/website has a **Domain** field. The editor shows the DNS records to add: CNAME `<sub>` →
  `nirantarcrm.web.app` for subdomains, A `@` → `199.36.158.100` for apex domains, plus TXT
  `hosting-site=nirantarcrm`.
- On publish, `SiteDomain/{hostname}` is created with `verified: false`. The function refuses to take over a hostname
  that another site has already claimed.
- `sitesPublic /page?host=` serves a site **only** when `SiteDomain.verified === true`. Nothing in the code sets it to true.
  The editor shows "Waiting for setup" until it is true.

Still needed:
1. Add each customer domain to Firebase Hosting (console: Hosting → Add custom domain, or the Hosting REST API
   `projects.sites.customDomains.create` in v1beta1). Hosting verifies DNS and provisions SSL. The exact TXT
   ownership record comes from that step and should be sent to the customer.
2. When Hosting reports the domain active (`hostState: HOST_ACTIVE`, `certState: CERT_ACTIVE`), set
   `SiteDomain/{host}.verified = true`. A platform admin can do this directly (the rule above allows it), or the lead
   can add a scheduled function that polls the Hosting API.
3. Add the `main.jsx` host fast-path from section 1, so a request to `www.customer.com/` renders `PublicSitePage`
   for that host instead of the landing page.
4. Scale note: Firebase Hosting limits how many custom domains one site can have. For many customer domains, use a
   Google Cloud external HTTPS load balancer with Certificate Manager in front of Hosting, or a SaaS custom-hostname
   product such as Cloudflare for SaaS. The `SiteDomain` lookup stays the same.

## 8. Tests

- `functions/test/sites-helpers.test.js` and `functions/test/sites-api.test.js` run with `npm --prefix functions test`.
- `tests/sites-model.test.js` covers client/server parity for validation, slugs, video URLs and sanitising.
  `tests/run-tests.js` runs an explicit file list, so add `path.join(__dirname, 'sites-model.test.js')` to its
  `files` array. Until then, run it with `node --test tests/sites-model.test.js`.

## 9. Known limitations (not faked)

- Published pages are rendered in the browser. The title, description and og:image are set with JS, which is enough
  for Google but not for link-preview crawlers (Facebook, Slack, WhatsApp), because they do not run JS. The fix is a
  Hosting rewrite `/s/**` → a small function that returns `index.html` with the `SitePage.seo` meta tags injected.
  It is not built yet.
- The calendar section embeds `/book/<accountId>/<calendar>` in an iframe. That page still boots the full app until
  `/book/` gets the same main.jsx fast path.
- Submissions cannot be deleted from the browser (`FormSubmission` is server-write-only). If GDPR deletion is needed,
  add a callable for it.
