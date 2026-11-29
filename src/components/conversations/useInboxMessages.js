/**
 * The inbox's messages, bounded however many the sub-account has (what is held, and why: lib/inboxWindow.js).
 *
 *   const inbox = useInboxMessages(accountId, toMessage);
 *   inbox.messages        { raw conversation key: saved messages, oldest first }
 *   inbox.loaded          the first answer arrived          inbox.error   why the list could not be read
 *   inbox.hasOlder / loadingOlder / loadOlder()             "Load older conversations"
 *   inbox.floorMs         every message newer than this is loaded (0: every message is)
 *   inbox.floorOf(ids)    ...and for the conversation of these contacts
 *   inbox.loadTails(ids)  the last few messages of these contacts
 *   inbox.forget(ids) / inbox.patch(writes)                 after deleting / updating messages
 *   const thread = useThreadMessages(inbox, accountId, target);   the open conversation (`target`: see threadTarget);
 *   thread.loading / hasOlder / loadOlder() / floorMs             its messages arrive in inbox.messages
 * Every query has a limit. Without its index a query runs unordered, so the screen still works while one is building.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { collection, getDocs, limit, onSnapshot, orderBy, query, startAfter, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { INBOX_MESSAGE_TYPES } from "@/lib/conversationChannels";
import { conversationFloor, createInboxStore, INBOX_INBOUND, INBOX_WINDOW, TAIL_SIZE, THREAD_PAGE } from "@/lib/inboxWindow";
import { allMessageIds as pgAllMessageIds, readMessages as pgReadMessages, usesPostgresConversations, watchMessages as pgWatchMessages } from "@/lib/conversationsApi";

const isMissingIndex = (err) => String(err?.code || "").includes("failed-precondition");
/**
 * What a query asks for, the same for both backends (conversationsApiModel.messageQuery): { inbox, contactId,
 * direction, noContact, field, numbers }. Sub-accounts on PostgreSQL read it from the VPS API (the flag in
 * src/lib/conversationsApiModel.js); every other one from Firestore with these where() clauses.
 */
const fsConds = (spec) => [
  ...(spec.noContact ? [where("contact_id", "==", null)] : []),
  ...(spec.contactId ? [where("contact_id", "==", spec.contactId)] : []),
  ...(spec.direction ? [where("direction", "==", spec.direction)] : []),
  ...(spec.field && spec.numbers?.length ? [where(spec.field, "in", spec.numbers)] : []),
  ...(spec.inbox ? [where("type", "in", INBOX_MESSAGE_TYPES)] : []),
];
const activities = (accountId, spec, ordered, ...rest) => query(
  collection(db, "Activity"),
  where("sub_account_id", "==", accountId),
  ...fsConds(spec),
  ...(ordered ? [orderBy("created_date", "desc")] : []),
  ...rest
);
const lastOf = (snap) => snap.docs[snap.docs.length - 1] || null;
const dateText = (d) => String(d?.data()?.created_date || "");
const timeOf = (d) => Date.parse(dateText(d)) || 0;

/** Live "newest `max`" query. onSnap(snapshot, ordered, first). */
function watchNewest(accountId, conds, max, { ordered: startOrdered = true, fallback = true, metadata = false, onSnap, onError }) {
  if (usesPostgresConversations(accountId)) {
    let first = true;
    return pgWatchMessages(accountId, conds, max, (snap) => { onSnap(snap, true, first); first = false; }, (err) => onError?.(err));
  }
  let stop = () => {};
  let stopped = false;
  const start = (ordered) => {
    let first = true;
    stop = onSnapshot(activities(accountId, conds, ordered, limit(max)), { includeMetadataChanges: metadata }, (snap) => {
      if (stopped) return;
      onSnap(snap, ordered, first);
      if (!snap.metadata?.fromCache) first = false;
    }, (err) => {
      if (stopped) return;
      if (ordered && fallback && isMissingIndex(err)) start(false);
      else onError?.(err);
    });
  };
  start(startOrdered);
  return () => { stopped = true; stop(); };
}

async function readNewest(accountId, conds, max) {
  if (usesPostgresConversations(accountId)) return { docs: (await pgReadMessages(accountId, conds, max)).docs, ordered: true };
  try {
    return { docs: (await getDocs(activities(accountId, conds, true, limit(max)))).docs, ordered: true };
  } catch (err) {
    if (!isMissingIndex(err)) throw err;
    return { docs: (await getDocs(activities(accountId, conds, false, limit(max)))).docs, ordered: false };
  }
}

/** The ids of every message of a conversation, loaded or not (deleting a conversation deletes all of it). */
export async function allThreadMessageIds(accountId, target) {
  if (usesPostgresConversations(accountId)) return pgAllMessageIds(accountId, target);
  const ids = new Set();
  const collect = async (conds) => {
    for (let after = null; ;) {
      const snap = await getDocs(activities(accountId, conds, false, ...(after ? [startAfter(after)] : []), limit(300)));
      snap.docs.forEach((d) => { if (INBOX_MESSAGE_TYPES.includes(d.data().type)) ids.add(d.id); });
      if (snap.docs.length < 300) return;
      after = lastOf(snap);
    }
  };
  for (const cid of target?.contactIds || []) await collect({ contactId: cid, inbox: true });
  if (target?.numbers?.length) {
    for (const field of ["from_number", "to_number"]) await collect({ noContact: true, field, numbers: target.numbers });
  }
  return ids;
}

const MAX_TAILS = 800;
const noOlder = () => ({ pages: 0, cursor: null, done: false, loading: false });

export default function useInboxMessages(accountId, toMessage) {
  const box = useRef(null);
  if (!box.current || box.current.accountId !== accountId) {
    box.current = {
      accountId, store: createInboxStore(toMessage), loaded: false, error: "", full: false, ordered: true, lastDoc: null,
      older: noOlder(), thread: { key: "", waiting: 0, floors: new Map() }, tails: new Set(),
      held: new Map(), // contact id -> time from which that contact's messages are loaded without holes
    };
  }
  const b = box.current;
  const [rev, setRev] = useState(0);
  const bump = useCallback(() => setRev((n) => n + 1), []);

  // The newest messages of the sub-account.
  useEffect(() => {
    if (!accountId) return undefined;
    const me = box.current;
    return watchNewest(accountId, { inbox: true }, INBOX_WINDOW, {
      onSnap: (snap, ordered, first) => {
        const paged = me.older.pages > 0 || me.older.loading;
        Object.assign(me, { loaded: true, error: "", ordered, full: snap.docs.length >= INBOX_WINDOW, lastDoc: lastOf(snap) });
        me.store.live("window", snap, { max: INBOX_WINDOW, ordered, fresh: first, keep: (m) => (paged ? "older" : me.held.has(m.contact_id) ? "tails" : null) });
        // A bulk send ran for hours while this page was open: back to the newest messages instead of growing for ever.
        if (me.store.size("older") > (me.older.pages + 1) * INBOX_WINDOW) {
          me.store.clear("older");
          me.store.clear("tails");
          Object.assign(me, { older: noOlder(), held: new Map(), tails: new Set() });
        }
        bump();
      },
      onError: (err) => {
        console.error("Activity listener error:", err);
        Object.assign(me, { loaded: true, error: err?.code || "error" });
        bump();
      },
    });
  }, [accountId, bump]);

  // Customers' messages, so outbound bulk messages never push them out.
  const watchInbound = b.full && b.ordered;
  useEffect(() => {
    if (!accountId || !watchInbound) return undefined;
    const me = box.current;
    return watchNewest(accountId, { direction: "inbound", inbox: true }, INBOX_INBOUND, {
      fallback: false,
      onSnap: (snap, ordered, first) => {
        me.store.live("inbound", snap, { max: INBOX_INBOUND, ordered, fresh: first });
        bump();
      },
      onError: (err) => console.warn("Customer messages listener:", err?.code || err?.message),
    });
  }, [accountId, watchInbound, bump]);

  /** Resolves to false when they could not be read. */
  const loadOlder = useCallback(async () => {
    const me = box.current;
    const cursor = me.older.cursor || me.lastDoc;
    if (me.older.loading || me.older.done || !cursor) return true;
    me.older = { ...me.older, loading: true };
    bump();
    let ok = true;
    try {
      const snap = usesPostgresConversations(me.accountId)
        ? await pgReadMessages(me.accountId, { inbox: true }, INBOX_WINDOW, cursor._cursor || null)
        : await getDocs(activities(me.accountId, { inbox: true }, me.ordered, startAfter(cursor), limit(INBOX_WINDOW)));
      me.store.add("older", snap.docs);
      me.older = { pages: me.older.pages + 1, cursor: lastOf(snap) || cursor, done: snap.docs.length < INBOX_WINDOW, loading: false };
    } catch (err) {
      console.warn("Older conversations:", err?.code || err?.message);
      me.older = { ...me.older, loading: false };
      ok = false;
    }
    if (box.current === me) bump();
    return ok;
  }, [bump]);

  const loadTails = useCallback(async (ids) => {
    const me = box.current;
    const todo = [...new Set(ids)].filter((id) => id && !id.includes("/") && !me.tails.has(id)).slice(0, Math.max(0, MAX_TAILS - me.tails.size));
    todo.forEach((id) => me.tails.add(id));
    for (let i = 0; i < todo.length; i += 10) {
      await Promise.all(todo.slice(i, i + 10).map(async (id) => {
        try {
          const { docs, ordered } = await readNewest(me.accountId, { contactId: id, inbox: true }, TAIL_SIZE);
          me.store.add("tails", docs);
          const complete = docs.length < TAIL_SIZE;
          if (!me.held.has(id) && (ordered || complete)) me.held.set(id, complete ? 0 : timeOf(docs[docs.length - 1]));
        } catch (err) {
          console.warn("Conversation messages:", err?.code || err?.message);
        }
      }));
      if (box.current !== me) return;
      bump();
    }
  }, [bump]);

  const forget = useCallback((ids) => { box.current.store.forget(ids); bump(); }, [bump]);
  const patch = useCallback((writes) => { writes.forEach((w) => box.current.store.patch(w.id, w.patch)); bump(); }, [bump]);

  // `rev` counts the changes inside the store.
  const messages = useMemo(() => b.store.groups(), [b, rev]);
  const hasOlder = b.older.pages > 0 ? !b.older.done : b.full;
  const floorMs = hasOlder && b.ordered ? timeOf(b.older.cursor || b.lastDoc) : 0;
  const floorOf = useCallback((ids) => conversationFloor(ids, floorMs, b.held), [b, floorMs, rev]); // rev: `held` changed
  return {
    messages,
    loaded: b.loaded,
    error: b.error,
    hasOlder,
    loadingOlder: b.older.loading,
    loadOlder,
    floorMs,
    floorOf,
    loadTails,
    forget,
    patch,
    box,
    bump,
  };
}

/** The open conversation has its own live query, so the inbox window never cuts its history off. */
export function useThreadMessages({ box, bump }, accountId, target) {
  const targetKey = target ? JSON.stringify([target.contactIds, target.numbers, target.unassignedOnly]) : "";
  const [paging, setPaging] = useState({ id: null, size: THREAD_PAGE });
  const threadSize = paging.id !== null && paging.id === target?.id ? paging.size : THREAD_PAGE;
  const targetRef = useRef(target);
  targetRef.current = target;
  useEffect(() => {
    const me = box.current;
    const t = targetRef.current;
    const thread = { key: targetKey, waiting: 0, floors: new Map() }; // floors: the lists that are full -> their oldest message
    me.thread = thread;
    if (!accountId || !t) return undefined;
    const waiting = new Set();
    const stops = [];
    const watch = (name, conds, { contactId = null, ordered: wantOrdered = true, accept = null } = {}) => {
      waiting.add(name);
      stops.push(watchNewest(accountId, conds, threadSize, {
        metadata: true,
        ordered: wantOrdered,
        onSnap: (snap, ordered, first) => {
          me.store.live(name, snap, { max: threadSize, ordered, accept, fresh: first });
          const isFull = snap.docs.length >= threadSize;
          if (isFull) thread.floors.set(name, ordered ? timeOf(lastOf(snap)) : 0); else thread.floors.delete(name);
          if (!snap.metadata?.fromCache) {
            waiting.delete(name);
            if (contactId && (ordered || !isFull)) {
              me.store.confirm(contactId, new Set(snap.docs.map((d) => d.id)), isFull ? dateText(lastOf(snap)) : null);
              me.held.set(contactId, isFull ? timeOf(lastOf(snap)) : 0);
            }
          }
          thread.waiting = waiting.size;
          bump();
        },
        onError: (err) => {
          console.warn("Conversation messages:", err?.code || err?.message);
          waiting.delete(name);
          thread.waiting = waiting.size;
          bump();
        },
      }));
    };
    for (const cid of t.contactIds) watch(`thread:${cid}`, { contactId: cid, inbox: true }, { contactId: cid });
    if (t.numbers.length) {
      const accept = (a) => INBOX_MESSAGE_TYPES.includes(a.type) && !(t.unassignedOnly && a.contact_id);
      for (const field of ["from_number", "to_number"]) watch(`thread:${field}:${t.id}`, { noContact: Boolean(t.unassignedOnly), field, numbers: t.numbers }, { ordered: false, accept });
    }
    thread.waiting = waiting.size;
    return () => stops.forEach((s) => s());
  }, [accountId, targetKey, threadSize, box, bump]);

  const loadOlder = useCallback(() => {
    const id = targetRef.current?.id;
    if (id) setPaging((p) => ({ id, size: (p.id === id ? p.size : THREAD_PAGE) + THREAD_PAGE }));
  }, []);

  const state = box.current.thread.key === targetKey ? box.current.thread : null;
  const floors = state ? [...state.floors.values()] : [];
  return { loading: Boolean(target) && (!state || state.waiting > 0), hasOlder: floors.length > 0, floorMs: Math.max(0, ...floors), loadOlder };
}
