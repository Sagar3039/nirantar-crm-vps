/**
 * Live-ish "signals" for the opportunity cards on screen: each contact's open tasks and next due date, notes, next
 * appointment and unread messages (rules in card/cardSignalsModel.js).
 *
 * One batched loader for every visible card, never one query per card: the visible deals' contact ids are read in
 * chunks of 30 with `in` queries (Activity, Task, Appointment, ConversationState: four queries per 30 contacts).
 * On PostgreSQL the same signals come from one API call per 300 contacts (opportunitiesApi.pgCardSignals).
 * Results are cached per sub-account for a few minutes, so scrolling, filtering or re-sorting the board does not read
 * again. They are refreshed when the window gets focus again (at most once a minute) and, for one contact, when the
 * opportunity window that was open for them closes (notes / tasks / appointments may have been added there).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { collection, getDocs, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { useAuth } from "@/lib/AuthContext";
import { usesPgOpportunities, pgCardSignals } from "@/lib/opportunitiesApi";
import { buildContactSignals, chunk, contactIdsOf, PG_SIGNAL_CHUNK } from "../card/cardSignalsModel";

const TTL = 5 * 60 * 1000;
const FOCUS_GAP = 60 * 1000;

// accountId -> Map(contactId -> { at, signals }); shared by every board instance in this tab.
const cache = new Map();
// accountId -> Set(contactId) being read right now.
const inflight = new Map();

const bucketOf = (accountId) => {
  if (!cache.has(accountId)) cache.set(accountId, new Map());
  return cache.get(accountId);
};

function readLocalMap(key) {
  try {
    const v = JSON.parse(localStorage.getItem(key) || "null");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

/** Every doc of `coll` in this sub-account whose contact_id is one of `ids` (equality filters only: no index needed). */
async function docsFor(coll, accountId, ids) {
  const snap = await getDocs(query(collection(db, coll), where("sub_account_id", "==", accountId), where("contact_id", "in", ids)));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

async function loadSignals(accountId, ids, uid) {
  // The Conversations page keeps these per browser (read receipts, manual unread); same keys, same meaning.
  const local = {
    receipts: readLocalMap(`nirantar_read_receipts_${accountId}`),
    manualUnread: readLocalMap(`nirantar_manual_unread_${accountId}`),
    manualSeen: readLocalMap(`nirantar_manual_seen_${accountId}`),
  };
  // PostgreSQL (the whole sub-account moves together: contacts, conversations, calendars, opportunities): one call
  // per PG_SIGNAL_CHUNK contacts (POST .../deals/card-signals); a source the person may not read comes back null.
  if (usesPgOpportunities(accountId)) {
    const pgParts = await Promise.all(chunk(ids, PG_SIGNAL_CHUNK).map(async (part) => {
      const r = await pgCardSignals(accountId, part);
      return buildContactSignals(part, { activities: r.activities ?? null, tasks: r.tasks || [], appointments: r.appointments ?? null, states: r.states || [], uid, local });
    }));
    const pgOut = new Map();
    for (const m of pgParts) for (const [id, s] of m) pgOut.set(id, s);
    return pgOut;
  }
  const parts = await Promise.all(
    chunk(ids).map(async (part) => {
      const [acts, tasks, appts, states] = await Promise.allSettled([
        docsFor("Activity", accountId, part),
        docsFor("Task", accountId, part),
        docsFor("Appointment", accountId, part),
        docsFor("ConversationState", accountId, part),
      ]);
      for (const r of [acts, appts]) {
        if (r.status === "rejected") console.warn("Card details could not be loaded:", r.reason?.code || r.reason);
      }
      return buildContactSignals(part, {
        activities: acts.status === "fulfilled" ? acts.value : null,
        tasks: tasks.status === "fulfilled" ? tasks.value : [], // older collection: missing access = none (same as the Tasks tab)
        appointments: appts.status === "fulfilled" ? appts.value : null,
        states: states.status === "fulfilled" ? states.value : [],
        uid,
        local,
      });
    })
  );
  const out = new Map();
  for (const m of parts) for (const [id, s] of m) out.set(id, s);
  return out;
}

/**
 * Map(contactId -> signals) for the given deals. `openContactId`: the contact whose opportunity window is open now;
 * when it changes away from a contact, that contact is read again.
 */
export function useCardSignals(accountId, deals, { openContactId = null } = {}) {
  const { user } = useAuth() || {};
  const uid = user?.uid || null;
  const [version, setVersion] = useState(0);
  const alive = useRef(true);
  const lastFull = useRef(0);

  const idsKey = useMemo(() => contactIdsOf(deals).join("|"), [deals]);
  const ids = useMemo(() => (idsKey ? idsKey.split("|") : []), [idsKey]);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  // Reads `wanted` (skipping ids already being read) and stores the results.
  const fetchRef = useRef(null);
  fetchRef.current = async (wanted) => {
    if (!accountId || !wanted.length) return;
    const busy = inflight.get(accountId) || new Set();
    inflight.set(accountId, busy);
    const todo = wanted.filter((id) => !busy.has(id));
    if (!todo.length) return;
    todo.forEach((id) => busy.add(id));
    try {
      const found = await loadSignals(accountId, todo, uid);
      const bucket = bucketOf(accountId);
      const at = Date.now();
      for (const [id, signals] of found) bucket.set(id, { at, signals });
    } catch (err) {
      console.warn("Card details could not be loaded:", err?.code || err);
    } finally {
      todo.forEach((id) => busy.delete(id));
      if (alive.current) setVersion((v) => v + 1);
    }
  };

  // New or expired contacts on screen.
  useEffect(() => {
    if (!accountId || !ids.length) return;
    const bucket = bucketOf(accountId);
    const now = Date.now();
    const missing = ids.filter((id) => !bucket.has(id) || now - bucket.get(id).at > TTL);
    if (missing.length) fetchRef.current(missing);
  }, [accountId, ids]);

  // Back to the window: read everything on screen again (tasks or messages may have changed elsewhere).
  useEffect(() => {
    if (!accountId) return undefined;
    const refresh = () => {
      if (document.visibilityState === "hidden" || !ids.length || Date.now() - lastFull.current < FOCUS_GAP) return;
      lastFull.current = Date.now();
      fetchRef.current(ids);
    };
    lastFull.current = Date.now();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [accountId, ids]);

  // The opportunity window for a contact closed: read that contact again.
  const prevOpen = useRef(openContactId);
  useEffect(() => {
    const prev = prevOpen.current;
    prevOpen.current = openContactId;
    if (prev && prev !== openContactId) fetchRef.current([String(prev)]);
  }, [openContactId]);

  // `version` is a dependency on purpose: it changes whenever the cache was filled.
  return useMemo(() => {
    const bucket = version >= 0 ? cache.get(accountId) : null;
    const out = new Map();
    if (bucket) for (const id of ids) if (bucket.has(id)) out.set(id, bucket.get(id).signals);
    return out;
  }, [accountId, ids, version]);
}
