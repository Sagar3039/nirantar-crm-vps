/**
 * ONE switch for every module: which sub-accounts the web app serves from PostgreSQL (the VPS API) instead of
 * Firestore. Pure (no Firebase, no "@/" imports; Node tests load it). The live copy is src/lib/backendEnv.js.
 *
 * Source of the list, first match wins:
 *   1. the runtime config served by the API: GET <VITE_CRM_API_URL>/v1/public/backend-config
 *      { pgAccounts: ["<id>", ...] | ["*"], frozenAccounts: [...], platformBilling: bool }   (backend_config table,
 *      changed by deploy/vps/cutover.sh: a cutover needs no rebuild)
 *   2. build time: VITE_PG_ACCOUNTS (comma list, "*" = every sub-account), VITE_PLATFORM_BILLING_BACKEND=postgres
 *   3. nothing: every module on Firestore (the default).
 * The per-module build flags of earlier rounds (VITE_CONTACTS_BACKEND / VITE_CONTACTS_PG_ACCOUNTS, ...) are ignored:
 * they are REPLACED by the one list, so a sub-account can never be half on PostgreSQL. effectiveEnv() writes them for
 * the module models (contactsApiModel.js, ...), which keep reading `VITE_<MODULE>_BACKEND` / `_PG_ACCOUNTS`.
 */

/** Every front-end module that has a Firestore / PostgreSQL switch (the VITE_<NAME>_BACKEND flags). */
export const MODULES = [
  "CONTACTS", "CONVERSATIONS", "OPPORTUNITIES", "WORKFLOWS", "CALENDARS", "MARKETING", "SITES", "MEMBERSHIPS", "BILLING",
  // apps modules (src/lib/appsApiModel.js; their account list is VITE_APPS_PG_ACCOUNTS)
  "DOCUMENTS", "REPUTATION", "LIVECHAT", "AI", "WHATSAPP", "META", "SOCIAL",
];
// Not per sub-account, so not in the list: tenancy (VITE_TENANCY_BACKEND, users / roles for everyone) and platform
// billing (VITE_BILLING_PLATFORM_BACKEND from `platformBilling`). They keep their own switches.

const ID = /^[A-Za-z0-9_-]{1,128}$/;
export const cleanAccounts = (v) => {
  const list = Array.isArray(v) ? v : String(v || "").split(",");
  return [...new Set(list.map((s) => String(s).trim()).filter((s) => s === "*" || ID.test(s)))];
};

/** The runtime answer of the API, cleaned; null when it is not a usable answer. */
export function parseRuntimeConfig(body) {
  if (!body || typeof body !== "object" || !Array.isArray(body.pgAccounts)) return null;
  return {
    pgAccounts: cleanAccounts(body.pgAccounts),
    frozenAccounts: cleanAccounts(body.frozenAccounts || []),
    platformBilling: body.platformBilling === true,
    // created on the VPS (server/src/admin/accounts.js createSubAccount): never had Firestore data
    bornAccounts: cleanAccounts(body.bornAccounts || []).filter((s) => s !== "*"),
    // "postgres": new sub-accounts are created on the VPS; "firestore" = the rollback switch (old Firebase callable)
    defaultBackend: body.defaultBackend === "firestore" ? "firestore" : "postgres",
    defaultBackendSince: typeof body.defaultBackendSince === "string" ? body.defaultBackendSince : null,
    updatedAt: typeof body.updatedAt === "string" ? body.updatedAt : null,
  };
}

/** Build-time fallback (VITE_PG_ACCOUNTS / VITE_PLATFORM_BILLING_BACKEND). */
export function buildTimeConfig(base = {}) {
  return {
    pgAccounts: cleanAccounts(base.VITE_PG_ACCOUNTS || ""),
    frozenAccounts: [],
    platformBilling: String(base.VITE_PLATFORM_BILLING_BACKEND || "").trim().toLowerCase() === "postgres",
    bornAccounts: [],
    defaultBackend: "postgres",
    defaultBackendSince: null,
    updatedAt: null,
  };
}

/**
 * The env object every module model reads: `base` (import.meta.env) with VITE_<MODULE>_BACKEND / _PG_ACCOUNTS for
 * ALL modules set from ONE list. No VITE_CRM_API_URL or an empty list -> every module "firestore".
 */
export function effectiveEnv(base = {}, runtime = null) {
  const cfg = runtime || buildTimeConfig(base);
  const api = Boolean(base.VITE_CRM_API_URL);
  const all = cfg.pgAccounts.includes("*");
  const ids = cfg.pgAccounts.filter((s) => s !== "*");
  const on = api && (all || ids.length > 0);
  const out = { ...base };
  for (const m of MODULES) {
    out[`VITE_${m}_BACKEND`] = on ? "postgres" : "firestore";
    // the models read an empty list as "every sub-account", so a list is always written unless "*" is meant
    out[`VITE_${m}_PG_ACCOUNTS`] = on && !all ? ids.join(",") : "";
  }
  out.VITE_APPS_PG_ACCOUNTS = on && !all ? ids.join(",") : "";
  out.VITE_BILLING_PLATFORM_BACKEND = api && cfg.platformBilling ? "postgres" : "firestore";
  out.VITE_FROZEN_ACCOUNTS = cfg.frozenAccounts.join(",");
  out.VITE_NEW_ACCOUNTS_BACKEND = api && cfg.defaultBackend !== "firestore" ? "postgres" : "firestore";
  out.VITE_NEW_ACCOUNTS_SINCE = cfg.defaultBackendSince || "";
  return out;
}

/** Are new sub-accounts created on the VPS? (the API is there and backend_config.default_backend is not "firestore") */
export const newAccountsOnVps = (env = {}) => Boolean(env.VITE_CRM_API_URL) && String(env.VITE_NEW_ACCOUNTS_BACKEND || "postgres") === "postgres";

/**
 * Must an open page reload after the backend switch changed (startBackendConfigRefresh)? A sub-account that changed
 * backend must not keep writing to the old one, so any change does - except ids that were BORN on the VPS joining
 * pgAccounts (a new sub-account: no page can hold Firestore state for it) and freeze-list changes.
 */
export function needsReload(before, after) {
  if (!before || !after) return Boolean(before) !== Boolean(after);
  if (before.platformBilling !== after.platformBilling) return true;
  const was = new Set(before.pgAccounts);
  const now = new Set(after.pgAccounts);
  if (was.has("*") !== now.has("*")) return true;
  for (const id of was) if (!now.has(id)) return true;
  const born = new Set(after.bornAccounts || []);
  for (const id of now) if (!was.has(id) && !born.has(id)) return true;
  return false;
}

/** "postgres" | "firestore" for a sub-account under the effective env (what every module answers for it). */
export function accountBackend(accountId, env = {}) {
  if (String(env.VITE_CONTACTS_BACKEND || "firestore") !== "postgres") return "firestore";
  const only = String(env.VITE_CONTACTS_PG_ACCOUNTS || "").split(",").filter(Boolean);
  if (!only.length) return "postgres";
  return accountId && only.includes(accountId) ? "postgres" : "firestore";
}

export const isFrozen = (accountId, env = {}) => Boolean(accountId) && String(env.VITE_FROZEN_ACCOUNTS || "").split(",").includes(accountId);

/** Same lists (order aside)? Used to reload the page when a cutover flips a sub-account while the app is open. */
export function sameConfig(a, b) {
  const key = (c) => (c ? JSON.stringify([[...c.pgAccounts].sort(), [...c.frozenAccounts].sort(), c.platformBilling]) : "");
  return key(a) === key(b);
}

/** Is any sub-account served by the VPS? (platform-wide pages: API keys, support, suggestions follow the VPS then) */
export const platformOnVps = (env = {}) => Boolean(env.VITE_CRM_API_URL) && String(env.VITE_CONTACTS_BACKEND || "").trim().toLowerCase() === "postgres";

/**
 * The VPS API as an absolute URL for links people copy or send (trigger links, the public REST API base): the build's
 * VITE_CRM_API_URL ("/api" when the app and the API share the host, crm.inasuitcase.com) resolved against the page.
 */
export function absoluteApiBase(env = {}, origin = "") {
  const raw = String(env.VITE_CRM_API_URL || "").trim().replace(/\/+$/, "");
  if (!raw) return "";
  if (/^https?:\/\//i.test(raw)) return raw;
  const o = String(origin || "").replace(/\/+$/, "");
  return `${o}${raw.startsWith("/") ? "" : "/"}${raw}`;
}
