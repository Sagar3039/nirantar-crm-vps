/**
 * Public Sites API used by /f/... and /s/... pages. Plain fetch against the sitesPublic / submitForm HTTP
 * functions: no Firebase SDK, so the public pages stay small and never boot the signed-in app.
 */
import { UTM_KEYS } from "./formModel.js";

/**
 * Ad parameters a landing page may carry (server/src/lib/attribution.cjs PARAM_KEYS): kept for the session and sent
 * with the form, so the contact's Attribution filters (UTM campaign id, keyword, match type, ad group, ad, click ids)
 * have their values.
 */
export const CAPTURE_PARAMS = [...new Set([...UTM_KEYS, "utm_id", "campaign_id", "campaignid", "utm_campaign_id", "utm_keyword", "keyword",
  "utm_matchtype", "matchtype", "match_type", "adgroup_id", "adgroupid", "utm_adgroup", "ad_group_id", "ad_id", "adid", "utm_ad_id", "creative",
  "gbraid", "wbraid"])];

const env = (typeof import.meta !== "undefined" && import.meta.env) || {};

/**
 * Base URL of the public Sites endpoints on the VPS API (/sitesPublic/*, /submitForm; server/src/sites/public.js and
 * routes/intake.js): VITE_CRM_API_URL ("/api", which Caddy also serves on customers' own domains). VITE_SITES_API_BASE
 * overrides it. Firebase-zero: no Cloud Functions.
 */
export function functionsBase() {
  if (env.VITE_SITES_API_BASE) return String(env.VITE_SITES_API_BASE).replace(/\/$/, "");
  return String(env.VITE_CRM_API_URL || "/api").replace(/\/+$/, "");
}

async function readJson(res) {
  let body = null;
  try { body = await res.json(); } catch { body = null; }
  if (!res.ok) {
    const err = new Error(body?.error || (res.status === 404 ? "This page does not exist." : "Something went wrong. Try again."));
    err.status = res.status;
    err.errors = body?.errors || null;
    throw err;
  }
  return body;
}

export async function fetchPublicForm(accountId, formId, { signal } = {}) {
  const qs = new URLSearchParams({ accountId, formId });
  const res = await fetch(`${functionsBase()}/sitesPublic/form?${qs}`, { signal });
  return (await readJson(res)).form;
}

export async function fetchPublicPage({ accountId, site, page, host }, { signal } = {}) {
  const qs = new URLSearchParams();
  if (host) qs.set("host", host);
  else { qs.set("accountId", accountId); qs.set("site", site); }
  if (page) qs.set("page", page);
  const res = await fetch(`${functionsBase()}/sitesPublic/page?${qs}`, { signal });
  return readJson(res);
}

/**
 * Starts the submitForm function while the visitor fills in the form (it reads and writes nothing), so pressing Submit
 * doesn't wait for a cold start. Once per page.
 */
let warmed = false;
export function warmUpFormSubmit() {
  if (warmed || typeof fetch !== "function") return;
  warmed = true;
  fetch(`${functionsBase()}/submitForm?warmup=1`, { method: "GET", keepalive: true }).catch(() => {});
}

export async function submitPublicForm(payload) {
  const res = await fetch(`${functionsBase()}/submitForm`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return readJson(res);
}

/** Fire-and-forget page view / conversion ping (deduped per session on the server). */
export function trackEvent({ accountId, siteId, pageId, event = "view" }) {
  const body = JSON.stringify({ accountId, siteId, pageId, sessionId: sessionId(), event });
  const url = `${functionsBase()}/sitesPublic/track`;
  try {
    if (navigator.sendBeacon && navigator.sendBeacon(url, new Blob([body], { type: "text/plain" }))) return;
  } catch {
    /* fall through to fetch */
  }
  fetch(url, { method: "POST", headers: { "Content-Type": "text/plain" }, body, keepalive: true }).catch(() => {});
}

/** One id per browser tab session, used only to count a visitor once per page. */
export function sessionId() {
  const KEY = "nirantar_site_session";
  try {
    let id = sessionStorage.getItem(KEY);
    if (!id) {
      const b = new Uint8Array(12);
      crypto.getRandomValues(b);
      id = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
      sessionStorage.setItem(KEY, id);
    }
    return id;
  } catch {
    return "nosession";
  }
}

/**
 * UTM / click ids from the current URL (or the parent page URL an embed passes in), remembered for the
 * session so a visitor who lands on step 1 with UTMs keeps them when they submit on step 2.
 */
export function captureUtm(search = typeof window !== "undefined" ? window.location.search : "") {
  const KEY = "nirantar_utm";
  const params = new URLSearchParams(search);
  const parent = params.get("parent_url");
  const fromParent = (() => {
    try { return parent ? new URL(parent).searchParams : null; } catch { return null; }
  })();
  const found = {};
  for (const k of CAPTURE_PARAMS) {
    const v = params.get(k) || fromParent?.get(k);
    if (v) found[k] = v.slice(0, 200);
  }
  try {
    if (Object.keys(found).length) sessionStorage.setItem(KEY, JSON.stringify(found));
    else return JSON.parse(sessionStorage.getItem(KEY) || "{}");
  } catch {
    /* storage unavailable */
  }
  return found;
}

/** Reads a URL param from this page or the embedding page (for hidden fields). */
export function urlParam(name, search = typeof window !== "undefined" ? window.location.search : "") {
  if (!name) return "";
  const params = new URLSearchParams(search);
  const direct = params.get(name);
  if (direct) return direct;
  try {
    const parent = params.get("parent_url");
    return parent ? new URL(parent).searchParams.get(name) || "" : "";
  } catch {
    return "";
  }
}
