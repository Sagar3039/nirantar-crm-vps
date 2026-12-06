/**
 * Which backend serves a sub-account's sites / funnels / forms and its memberships (pure; Node tests load it).
 * Build-time flags (Vite env), like the other modules:
 *   VITE_SITES_BACKEND          "firestore" (default) | "postgres"   Site, SitePage, SiteDomain, Form, FormSubmission
 *   VITE_SITES_PG_ACCOUNTS      optional comma list of sub-account ids moved; empty = every one
 *   VITE_MEMBERSHIPS_BACKEND    "firestore" (default) | "postgres"   Course, CourseModule, Lesson, Offer, Member*, portal
 *   VITE_MEMBERSHIPS_PG_ACCOUNTS
 *   VITE_CRM_API_URL            the VPS API
 * Public pages (/s/, /f/, custom domains) read VITE_SITES_API_BASE (src/components/sites/publicApi.js): point it at
 * the VPS API (https://<host>/api) when the sites move.
 */
function backendFor(mode, list, accountId, env) {
  if (String(mode || "firestore").trim().toLowerCase() !== "postgres" || !env.VITE_CRM_API_URL) return "firestore";
  const only = String(list || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!only.length) return "postgres";
  return accountId && only.includes(accountId) ? "postgres" : "firestore";
}

export const sitesBackendFor = (accountId, env = {}) => backendFor(env.VITE_SITES_BACKEND, env.VITE_SITES_PG_ACCOUNTS, accountId, env);
export const membershipsBackendFor = (accountId, env = {}) => backendFor(env.VITE_MEMBERSHIPS_BACKEND, env.VITE_MEMBERSHIPS_PG_ACCOUNTS, accountId, env);

export const CONTENT_KINDS = ["Course", "CourseModule", "Lesson"];

/** listDocs(coll, filters) on PostgreSQL: { accountId, path, query, key, rest } for a collection + equality filters, or null. */
export function membershipListRequest(coll, filters = {}) {
  const f = { ...(filters || {}) };
  const accountId = f.sub_account_id;
  delete f.sub_account_id;
  if (!accountId) return null;
  const base = `/v1/accounts/${encodeURIComponent(accountId)}/memberships`;
  const without = (keys) => Object.fromEntries(Object.entries(f).filter(([k]) => !keys.includes(k)));
  if (CONTENT_KINDS.includes(coll)) {
    const query = {};
    if (f.course_id) query.course_id = f.course_id;
    if (f.module_id) query.module_id = f.module_id;
    return { accountId, path: `${base}/content/${coll}`, query, key: "items", rest: without(["course_id", "module_id"]) };
  }
  if (coll === "Offer") return { accountId, path: `${base}/offers`, query: {}, key: "offers", rest: f };
  if (coll === "Member" && f.email) return { accountId, path: `${base}/members`, query: { q: f.email, limit: 50 }, key: "members", rest: f };
  if (coll === "MemberAccess" && f.offer_id) return { accountId, path: `${base}/offers/${encodeURIComponent(f.offer_id)}/grants`, query: {}, key: "grants", rest: without(["offer_id"]) };
  return null;
}

/** Equality filters the API did not apply (applied in the browser on what came back). */
export const applyRest = (items, rest = {}) => items.filter((it) => Object.entries(rest).every(([k, v]) => v === undefined || it[k] === v));

/** The staff callables (membershipsStaff actions, grant / revoke) -> { method, path, body } on the VPS API, or null. */
export function membershipCallRequest(name, data = {}) {
  const ms = `/v1/accounts/${encodeURIComponent(data.accountId || "")}/memberships`;
  const kinds = { course: "Course", module: "CourseModule", lesson: "Lesson" };
  if (name === "memberGrantAccess") return { method: "POST", path: `${ms}/grant`, body: data };
  if (name === "memberRevokeAccess") return { method: "POST", path: `${ms}/revoke`, body: data };
  if (name !== "membershipsStaff") return null;
  switch (data.action) {
    case "saveOffer": return { method: "POST", path: `${ms}/offers`, body: { offer: data.offer } };
    case "deleteContent": return kinds[data.kind] ? { method: "DELETE", path: `${ms}/content/${kinds[data.kind]}/${encodeURIComponent(data.id)}` } : null;
    case "resendLogin": return { method: "POST", path: `${ms}/members/${encodeURIComponent(data.memberId)}/resend-login`, body: {} };
    case "memberDetail": return { method: "GET", path: `${ms}/members/${encodeURIComponent(data.memberId)}` };
    case "stats": return { method: "GET", path: `${ms}/stats` };
    default: return null;
  }
}

/** The member-portal callables -> { method, path, body, auth } on the VPS API ("auth": the member's ID token), or null. */
export function portalCallRequest(name, data = {}) {
  const a = encodeURIComponent(data.accountId || "");
  if (name === "memberPortalInfo") return { method: "GET", path: `/membersPublic/${a}/info`, auth: false };
  if (name === "memberClaimFreeOffer") return { method: "POST", path: `/membersPublic/${a}/claim`, body: { offerId: data.offerId, email: data.email, name: data.name }, auth: false };
  if (name === "memberPortalSession") return { method: "GET", path: `/v1/portal/${a}/session`, auth: true };
  // the portal's "email me a sign-in link" (authEmail member_link): our server mints the Firebase link and emails it
  if (name === "authEmail" && data.action === "member_link") return { method: "POST", path: `/membersPublic/${a}/sign-in-link`, body: { email: data.email, url: data.url }, auth: false };
  if (name === "memberMarkLessonComplete") return { method: "POST", path: `/v1/portal/${a}/lessons/${encodeURIComponent(data.lessonId || "")}/complete`, body: { completed: data.completed !== false }, auth: true };
  return null;
}

/**
 * The DNS records a customer adds for a custom domain served by the VPS (server/src/sites: verified when an A / AAAA
 * answer is one of SITES_DOMAIN_TARGETS, which GET .../site-domains/:domain returns as `targets`). Apex and
 * subdomains alike point A (IPv4) / AAAA (IPv6) records at the server: no CNAME, no Firebase Hosting TXT.
 * -> [{ type, host, value }]
 */
export function vpsDnsRecords(domain, targets = []) {
  const d = String(domain || "").trim().toLowerCase();
  if (!d) return [];
  const parts = d.split(".");
  const host = parts.length <= 2 ? "@" : parts.slice(0, -2).join(".");
  return (Array.isArray(targets) ? targets : [])
    .map((t) => String(t || "").trim())
    .filter(Boolean)
    .map((ip) => ({ type: ip.includes(":") ? "AAAA" : "A", host, value: ip }));
}
