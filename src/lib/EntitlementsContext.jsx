/**
 * Plan entitlements for the current agency / sub-account.
 *
 * Source of truth is the `access` Cloud Function (functions/src/billing/core.js).
 * The UI uses it to HIDE what a plan does not include and to guard routes; the
 * backend independently enforces limits, sending and billing features, so
 * tampering with this in the browser never grants real access.
 *
 * Fail-open on fetch errors (a billing outage must not lock people out of their
 * CRM); the server still enforces.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { useAuth } from "@/lib/AuthContext";
import { fetchAccess, catalog as fetchCatalog } from "@/lib/billingApi";

const Ctx = createContext(null);
const PREVIEW_KEY = "billing_preview_plan";
const OPEN = { ready: true, permissive: true, state: "ok", features: {}, modules: {}, limits: {}, usage: null, addons: [], plan_id: null, plan_name: null };

export function EntitlementsProvider({ children }) {
  const { user, isAuthenticated } = useAuth();
  const location = useLocation();
  const accountId = location.pathname.match(/^\/account\/([^/]+)/)?.[1] || null;
  const [data, setData] = useState(null);
  const [error, setError] = useState(false);
  const [preview, setPreviewState] = useState(() => { try { return sessionStorage.getItem(PREVIEW_KEY) || ""; } catch { return ""; } });
  const [plans, setPlans] = useState(null);
  const seq = useRef(0);

  const agencyId = user?.agencyId || user?.agency_id || null;
  const platformAdmin = Boolean(user?.isPlatformAdmin);

  const load = useCallback(async () => {
    if (!isAuthenticated || !user?.uid) return;
    const mine = ++seq.current;
    try {
      const payload = accountId ? { accountId } : platformAdmin ? { agencyId: agencyId || undefined } : {};
      const res = await fetchAccess(payload);
      if (mine === seq.current) { setData(res); setError(false); }
    } catch (e) {
      console.warn("[entitlements] could not load plan access, failing open:", e.message);
      if (mine === seq.current) { setData(null); setError(true); }
    }
  }, [isAuthenticated, user?.uid, accountId, platformAdmin, agencyId]);

  useEffect(() => { setData(null); load(); }, [load]);
  useEffect(() => {
    const h = () => load();
    window.addEventListener("billing:changed", h);
    return () => window.removeEventListener("billing:changed", h);
  }, [load]);

  // Platform admins can preview any plan (sandbox tool) - UI only.
  useEffect(() => {
    if (!preview || plans) return;
    fetchCatalog().then((c) => setPlans(c.plans)).catch((err) => {
      console.warn("EntitlementsContext: failed to fetchCatalog for preview:", err);
    });
  }, [preview, plans]);

  const setPreview = useCallback((planId) => {
    try { planId ? sessionStorage.setItem(PREVIEW_KEY, planId) : sessionStorage.removeItem(PREVIEW_KEY); } catch (err) { console.debug("EntitlementsContext setPreview storage error:", err); }
    setPreviewState(planId || "");
  }, []);

  const value = useMemo(() => {
    let a = data;
    let previewing = null;
    if (platformAdmin && preview && plans) {
      const p = plans.find((x) => x.id === preview);
      if (p) {
        previewing = p.name;
        const modules = Object.fromEntries((p.modules || []).map((m) => [m, true]));
        a = { state: "ok", plan_id: p.id, plan_name: p.name, features: p.features, modules, limits: p.limits, addons: [], usage: data?.usage || null };
      }
    }
    const permissive = !a || (a.platform_admin && !previewing) || a.no_agency || error;
    const ready = Boolean(a) || error;
    const src = permissive ? OPEN : a;
    return {
      ready, permissive, previewing, error,
      state: permissive ? "ok" : src.state,
      planId: src.plan_id, planName: src.plan_name, addons: src.addons || [],
      limits: src.limits || {}, usage: src.usage || null, trialDaysLeft: src.trial_days_left || 0,
      source: src.source || "agency", saasPlanName: src.saas_plan_name || null,
      // lifecycle (lock screens & banners)
      lockReason: permissive ? null : src.lock_reason || null,
      graceDaysLeft: src.grace_days_left || 0,
      deletionAt: src.deletion_at || null, deletionDaysLeft: src.deletion_days_left ?? null,
      agencyContact: src.agency_contact || null,
      canManageBilling: permissive ? true : Boolean(src.can_manage_billing),
      agencyWide: permissive ? true : Boolean(src.agency_wide),
      accountPaused: Boolean(a?.account_paused), // shown as a banner even to admins who are never locked out
      accountLifecycle: a?.account_lifecycle || "active",
      saasStatus: src.saas_status || null, saasSelfCancel: Boolean(src.saas_self_cancel),
      agencyRebilling: permissive ? true : Boolean(src.agency_rebilling),
      hasModule: (m) => (permissive ? true : src.modules?.[m] === true),
      // What the server enforces for THIS sub-account's plan (functions/src/billing assertSubAccountModule), also
      // for platform admins, whose screens are otherwise never locked. Unknown (no account, not loaded, fetch
      // error, no agency) -> true: fail open like the rest, the server still decides.
      accountHasModule: (m) => {
        if (previewing) return a?.modules?.[m] === true;
        if (!accountId || !data || error || data.no_agency) return true;
        return data.modules?.[m] === true;
      },
      hasFeature: (f) => (permissive ? true : src.features?.[f] === true),
      limit: (k) => (permissive ? -1 : src.limits?.[k] ?? -1),
      isPlatformAdmin: platformAdmin,
      refresh: load, setPreview, preview,
    };
  }, [data, error, platformAdmin, preview, plans, load, setPreview, accountId]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

const FALLBACK = {
  ready: true, permissive: true, state: "ok", hasModule: () => true, accountHasModule: () => true, hasFeature: () => true, limit: () => -1, limits: {}, usage: null,
  addons: [], isPlatformAdmin: false, refresh: () => {}, setPreview: () => {}, preview: "", previewing: null,
};
export const useEntitlements = () => useContext(Ctx) || FALLBACK;

/** Cached plan catalog (for "available on Agency Pro" copy). */
let catalogCache = null;
export function usePlanCatalog() {
  const [c, setC] = useState(catalogCache);
  useEffect(() => {
    if (catalogCache) return;
    fetchCatalog().then((r) => { catalogCache = r; setC(r); }).catch(() => {});
  }, []);
  return c;
}
