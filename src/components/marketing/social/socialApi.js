/**
 * Social Planner data for the browser. Reads are live Firestore listeners (firestore.rules lets members with the
 * Marketing module read SocialAccount / SocialPost / SocialCategory / SocialRssFeed of their sub-account); every
 * change goes through the `socialPlanner` callable (or `socialInvite` on the public invite page), never a direct write.
 */
import { useEffect, useState } from "react";
import { collection, query, where, onSnapshot } from "firebase/firestore";
import { db, functions } from "@/lib/firebase";
import { httpsCallable } from "@/lib/callable";

export function callPlanner(op, data = {}) {
  return httpsCallable(functions, "socialPlanner")({ op, ...data }).then((r) => r.data);
}

export function callInvite(op, data = {}) {
  return httpsCallable(functions, "socialInvite")({ op, ...data }).then((r) => r.data);
}

/** Live list of one sub-account's documents in a Social collection. { items, loading, error } */
export function useLiveSocial(coll, accountId) {
  const [state, setState] = useState({ items: [], loading: true, error: null });
  useEffect(() => {
    if (!accountId) return undefined;
    setState((s) => ({ ...s, loading: true }));
    const q = query(collection(db, coll), where("sub_account_id", "==", accountId));
    const stop = onSnapshot(
      q,
      (snap) => setState({ items: snap.docs.map((d) => ({ id: d.id, ...d.data() })), loading: false, error: null }),
      (err) => setState({ items: [], loading: false, error: err?.message || "Couldn't load." })
    );
    return () => stop();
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
