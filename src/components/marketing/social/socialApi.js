/**
 * Social Planner data for the browser, on the VPS: the lists (SocialAccount / SocialPost / SocialCategory /
 * SocialRssFeed) come from GET /v1/accounts/:a/social/<kind> and are read again when the account's live stream says a
 * social record changed; every change goes through the `socialPlanner` callable (routed by src/lib/callable.js) or
 * the public /v1/public/social/invite route on the invite page. Firebase-zero: nothing here reads Firestore.
 */
import { useEffect, useState } from "react";
import { functions } from "@/lib/firebase";
import { httpsCallable } from "@/lib/callable";
import { socialListPath, SOCIAL_ENTITY_TYPES } from "@/lib/appsApiModel";
import { appsRequest } from "@/lib/appsApi";
import { subscribeAccount } from "@/lib/contactsApi";
import { apiError } from "@/lib/contactsApiModel";
import { backendEnv } from "@/lib/backendEnv";

// One backend switch for every module (src/lib/backendEnv.js).
const env = backendEnv;

export function callPlanner(op, data = {}) {
  return httpsCallable(functions, "socialPlanner")({ op, ...data }).then((r) => r.data);
}

export async function callInvite(op, data = {}) {
  // POST <api>/v1/public/social/invite on the VPS (Firebase-zero: no socialInvite function)
  const url = `${String(env.VITE_CRM_API_URL || "/api").replace(/\/+$/, "")}/v1/public/social/invite`;
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op, ...data }) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw apiError(res.status, body);
  return body;
}

/** The VPS list of one Social collection, read again when the live stream reports a social change. */
function watchVps(coll, accountId, onData, onError) {
  let alive = true;
  let timer = null;
  const load = () => appsRequest("GET", socialListPath(coll, accountId)).then((r) => alive && onData(r.items || [])).catch((err) => alive && onError(err));
  load();
  const off = subscribeAccount(accountId, (ev) => {
    if (ev.type !== "resync" && !SOCIAL_ENTITY_TYPES.has(ev.entity_type)) return;
    clearTimeout(timer);
    timer = setTimeout(load, 300);
  });
  return () => { alive = false; clearTimeout(timer); off(); };
}

/** Live list of one sub-account's documents in a Social collection. { items, loading, error } */
export function useLiveSocial(coll, accountId) {
  const [state, setState] = useState({ items: [], loading: true, error: null });
  useEffect(() => {
    if (!accountId) return undefined;
    setState((s) => ({ ...s, loading: true }));
    const onData = (items) => setState({ items, loading: false, error: null });
    const onError = (err) => setState({ items: [], loading: false, error: err?.message || "Couldn't load." });
    if (!socialListPath(coll, accountId)) {
      onError(new Error(`${coll} is not available on the new server.`));
      return undefined;
    }
    return watchVps(coll, accountId, onData, onError);
  }, [coll, accountId]);
  return state;
}

/** Network set-up status, time zone, AI availability, permissions (the `status` op). */
export function usePlannerStatus(accountId) {
  const [state, setState] = useState({ loading: true, error: null, data: null });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!accountId) return undefined;
    let alive = true;
    callPlanner("status", { accountId })
      .then((data) => alive && setState({ loading: false, error: null, data }))
      .catch((err) => alive && setState({ loading: false, error: err?.message || "Couldn't load the Social Planner.", data: null }));
    return () => { alive = false; };
  }, [accountId, tick]);
  return { ...state, reload: () => setTick((t) => t + 1) };
}
