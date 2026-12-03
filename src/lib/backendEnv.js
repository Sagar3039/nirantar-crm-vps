/**
 * The live backend switch of the web app (see src/lib/backendFlagsModel.js for the rules).
 *
 *   backendEnv                 the env object every *Api.js module reads instead of import.meta.env: the same values,
 *                              with VITE_<MODULE>_BACKEND / _PG_ACCOUNTS of ALL modules derived from ONE list
 *   loadBackendConfig()        GET <VITE_CRM_API_URL>/v1/public/backend-config (3 s timeout) -> updates backendEnv
 *                              in place; on failure the last answer kept in this browser, else the build-time list
 *   startBackendConfigRefresh()  re-reads every minute; when a cutover changed the lists the page reloads, so a
 *                              sub-account never keeps writing to the old backend (docs/vps/CUTOVER.md)
 *   frozenAccount(accountId)   true during a cutover write freeze (the app shows a "moving" notice for it)
 *   refreshBackendConfig()     read the switch again now (after creating a sub-account: it is on the VPS at once)
 */
import { effectiveEnv, parseRuntimeConfig, sameConfig, isFrozen, needsReload } from "./backendFlagsModel.js";

const base = import.meta.env || {};
const CACHE_KEY = "nirantar.backendConfig.v1";

function readCache() {
  try {
    return parseRuntimeConfig(JSON.parse(window.localStorage.getItem(CACHE_KEY) || "null"));
  } catch {
    return null;
  }
}
function writeCache(cfg) {
  try {
    window.localStorage.setItem(CACHE_KEY, JSON.stringify(cfg));
  } catch {
    /* private mode: the next start fetches again */
  }
}

let current = typeof window !== "undefined" ? readCache() : null;
export const backendEnv = effectiveEnv(base, current);
const listeners = new Set();

function apply(cfg) {
  const next = effectiveEnv(base, cfg);
  for (const k of Object.keys(backendEnv)) if (!(k in next)) delete backendEnv[k];
  Object.assign(backendEnv, next);
  current = cfg;
  for (const fn of listeners) {
    try { fn(cfg); } catch { /* a listener's problem */ }
  }
}

async function fetchConfig(timeoutMs) {
  const url = String(base.VITE_CRM_API_URL || "").replace(/\/+$/, "");
  if (!url) return null;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${url}/v1/public/backend-config`, { signal: ctrl.signal, credentials: "omit", cache: "no-store" });
    if (!res.ok) return null;
    return parseRuntimeConfig(await res.json());
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

/** -> the config in use ({ pgAccounts, frozenAccounts, platformBilling } or null = build-time list). */
export async function loadBackendConfig({ timeoutMs = 3000 } = {}) {
  const cfg = await fetchConfig(timeoutMs);
  if (cfg) {
    writeCache(cfg);
    apply(cfg);
  }
  return current;
}

let timer = null;
export function startBackendConfigRefresh({ everyMs = 60000, reload = () => window.location.reload() } = {}) {
  if (timer || !base.VITE_CRM_API_URL) return () => {};
  timer = setInterval(async () => {
    const before = current;
    const cfg = await fetchConfig(5000);
    if (!cfg || sameConfig(before, cfg)) return;
    writeCache(cfg);
    const reloadNeeded = needsReload(before, cfg); // a new (VPS-born) sub-account or a freeze change: no reload
    apply(cfg);
    if (reloadNeeded) reload(); // a sub-account changed backend: start again on the right one
  }, everyMs);
  return () => { clearInterval(timer); timer = null; };
}

export const frozenAccount = (accountId) => isFrozen(accountId, backendEnv);
export const refreshBackendConfig = () => loadBackendConfig({ timeoutMs: 5000 });
/** The switch in use now ({ pgAccounts, bornAccounts, defaultBackend, ... } or null = the build-time list). */
export const currentBackendConfig = () => current;
export const onBackendConfig = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
