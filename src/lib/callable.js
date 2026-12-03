/**
 * Drop-in replacement for `httpsCallable` from "firebase/functions" that routes each callable to the region it is
 * deployed in. functions/src/functionRegions.json lists, per region, the callables that run there (each region has
 * its own Cloud Run CPU quota); anything not listed is us-central1. Same signature as the SDK function - the first
 * argument (the Functions instance) is ignored in favour of the right regional instance.
 *
 * Errors keep their `code` and `details`, but their message loses the HTTP status the SDK appends
 * ("... not included in this account's plan. [403]"), so pages can show `err.message` as is.
 */
import { httpsCallable as sdkHttpsCallable } from "firebase/functions";
import { functionsInRegion } from "@/lib/firebase";
import { tidyCallableError } from "@/lib/errorMessage";
import regions from "../../functions/src/functionRegions.json";
import { tenancyCallable, callTenancyOnVps } from "@/lib/tenancyApi";
import { ACCOUNT_TENANCY_CALLABLES, accountCallableTargets, platformCallableOnVps } from "@/lib/tenancyApiModel";
import { accountOnVps } from "@/lib/vpsRecords";
import { appsCallableRoute } from "@/lib/appsApiModel";
import { callVpsCallable } from "@/lib/appsApi";
import { backendEnv } from "@/lib/backendEnv";
import { messagingCallableRoute } from "@/lib/messagingApiModel";

const REGION_OF = new Map();
for (const [region, names] of Object.entries(regions)) {
  if (region.startsWith("_") || !Array.isArray(names)) continue;
  for (const name of names) REGION_OF.set(name, region);
}

export function regionFor(name) {
  return REGION_OF.get(name) || "us-central1";
}

export function functionsFor(name) {
  return functionsInRegion(regionFor(name));
}

export function httpsCallable(_functions, name, options) {
  // Tenancy, audit log and reports on the VPS (VITE_TENANCY_BACKEND=postgres, src/lib/tenancyApiModel.js).
  const vps = tenancyCallable(name);
  if (vps) return vps;
  const fn = sdkHttpsCallable(functionsFor(name), name, options);
  // Apps modules moved to the VPS (documents, reputation, AI agents: src/lib/appsApiModel.js flags) answer there.
  const call = (data) => {
    // per-sub-account tenancy callables (customSchema) of a sub-account on the VPS
    if (ACCOUNT_TENANCY_CALLABLES.has(name) && accountOnVps(data?.accountId)) return callTenancyOnVps(name, data);
    // lifecycle / snapshot deploys of sub-accounts on the VPS: the VPS is their master (src/lib/tenancyApiModel.js)
    const targets = accountCallableTargets(name, data);
    if (targets && targets.ids.every((id) => accountOnVps(id))) {
      return callTenancyOnVps(name, data).then((res) => {
        if (targets.mirror) fn(data).catch((err) => console.warn(`${name}: the Firebase copy was not updated:`, err?.message || err));
        return res;
      });
    }
    // customer support + suggestions board: platform-wide, on the VPS once the app runs against it (server/src/support)
    if (platformCallableOnVps(name, backendEnv)) return callVpsCallable(`/v1/callables/${name}`, data);
    const vps = appsCallableRoute(name, data, backendEnv) || messagingCallableRoute(name, data, backendEnv);
    if (vps) return callVpsCallable(vps, data);
    return fn(data).catch((err) => { throw tidyCallableError(err); });
  };
  if (typeof fn.stream === "function") call.stream = (...args) => fn.stream(...args);
  return call;
}
