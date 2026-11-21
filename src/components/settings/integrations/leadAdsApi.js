import { functions } from "@/lib/firebase";
import { httpsCallable } from "@/lib/callable";

/** One action of the `leadAds` callable (functions/src/leadAds/api.js). Resolves to the action's result. */
export function callLeadAds(action, data = {}) {
  return httpsCallable(functions, "leadAds")({ action, ...data }).then((r) => r.data);
}
