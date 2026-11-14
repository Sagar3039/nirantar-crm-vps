/**
 * Thin client for the billing Cloud Functions (see functions/src/billing/api.js).
 * The browser never touches billing collections directly - all reads/writes go
 * through these callables so tenant isolation + validation live on the server.
 *
 * A "target" identifies whose billing we operate on:
 *   { scope: "agency", agencyId }      or      { scope: "subaccount", accountId }
 */
import { httpsCallable } from "firebase/functions";
import { functions } from "@/lib/firebase";

const callable = (name) => httpsCallable(functions, name);

async function invoke(name, payload) {
  try {
    const res = await callable(name)(payload);
    return res.data;
  } catch (err) {
    const e = new Error(err?.message?.replace(/^.*?:\s*(?=[A-Z])/, "") || "Something went wrong. Please try again.");
    e.code = err?.code;
    throw e;
  }
}

/** Anything that can change what the user is allowed to use re-fetches entitlements app-wide. */
const READ_ONLY = new Set(["overview", "summary", "catalog", "invoices", "transactions", "usage", "events", "preview_plan_change", "list", "status"]);
const notifyChanged = () => { try { window.dispatchEvent(new Event("billing:changed")); } catch (err) { console.debug("billingApi notifyChanged non-browser:", err); } };

export const agencyTarget = (user) => ({ scope: "agency", agencyId: user?.agencyId || user?.agency_id || undefined });
export const subTarget = (accountId) => ({ scope: "subaccount", accountId });

export const bill = async (target, action, data = {}) => {
  const res = await invoke("billing", { ...target, action, ...data });
  if (!READ_ONLY.has(action)) notifyChanged();
  return res;
};
export const catalog = () => invoke("billing", { action: "catalog" });
export const saas = async (target, action, data = {}) => {
  const res = await invoke("saas", { agencyId: target?.agencyId, action, ...data });
  if (action !== "overview") notifyChanged();
  return res;
};
export const fetchAccess = (payload = {}) => invoke("access", payload);
export const createSubAccountApi = async (payload) => {
  const res = await invoke("createSubAccount", payload);
  notifyChanged();
  return res;
};
export const pay = (accountId, action, data = {}) => invoke("payments", { accountId, action, ...data });
export const publicPay = (action, data) => invoke("publicPayments", { action, ...data });
