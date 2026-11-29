/**
 * Firestore-backed conversation state (read receipts + stars), shared by the team and every device.
 * Model + doc shape: src/lib/conversationStateModel.js.
 *
 *   useConversationStates(accountId, ids)       -> { states: { [contactId]: doc }, uid } for the inbox
 *   useConversationStateDoc(accountId, contactId) -> { state, uid } for one conversation (e.g. ContactDetail)
 *   writeConversationRead / writeConversationUnread / writeConversationStar  -> fire-and-forget writers
 *   useConversationPrefs(uid) / saveConversationPrefs(uid, prefs)  -> the person's own inbox preferences
 *
 * Writes use setDoc(merge) so a missing doc is created on first use. They never throw: a failed write (offline,
 * no permission) is logged and reported as `false`.
 * A sub-account on PostgreSQL (conversationsApiModel flag) reads and writes the same documents through the VPS API.
 */
import { useEffect, useRef, useState } from "react";
import { collection, doc, documentId, getDocs, limit, onSnapshot, orderBy, query, setDoc, updateDoc, where } from "firebase/firestore";
import { auth, db } from "@/lib/firebase";
import { conversationStateId, conversationPrefsFrom, readPatch, unreadPatch, starPatch } from "@/lib/conversationStateModel";
import * as pg from "@/lib/conversationsApi";

const COLL = "ConversationState";

const currentUid = () => auth.currentUser?.uid || null;

async function writePatch(accountId, contactId, patch) {
  if (!patch || !accountId || !contactId) return true;
  try {
    await setDoc(doc(db, COLL, conversationStateId(accountId, contactId)), patch, { merge: true });
    return true;
  } catch (err) {
    console.warn("ConversationState write failed:", err?.message || err);
    return false;
  }
}

export function writeConversationRead(accountId, contactId, state, seenUpTo) {
  if (pg.usesPostgresConversations(accountId)) return readPatch(state, { accountId, contactId, uid: currentUid(), seenUpTo }) ? pg.markRead(accountId, contactId, seenUpTo) : Promise.resolve(true);
  return writePatch(accountId, contactId, readPatch(state, { accountId, contactId, uid: currentUid(), seenUpTo }));
}

export function writeConversationUnread(accountId, contactId, state) {
  if (pg.usesPostgresConversations(accountId)) return pg.markUnread(accountId, contactId);
  return writePatch(accountId, contactId, unreadPatch(state, { accountId, contactId }));
}

export function writeConversationStar(accountId, contactId, state, starred) {
  if (pg.usesPostgresConversations(accountId)) return starPatch(state, { accountId, contactId, uid: currentUid(), starred }) ? pg.setStar(accountId, contactId, starred) : Promise.resolve(true);
  return writePatch(accountId, contactId, starPatch(state, { accountId, contactId, uid: currentUid(), starred }));
}

/** The most recently changed states are live; a sub-account with more than this has the others looked up by id. */
const LIVE_STATES = 1000;
const ID_CHUNK = 30;

/**
 * ConversationState docs of the sub-account, keyed by contact id: the newest LIVE_STATES live (any older one that changes
 * becomes one of them), everything this person starred, and the ones of the conversations on screen (`contactIds`).
 */
export function useConversationStates(accountId, contactIds = []) {
  const [states, setStates] = useState({});
  const [partial, setPartial] = useState(false);
  const asked = useRef(new Set());
  const uid = currentUid();

  const keep = useRef((docs) => {
    const found = docs.map((d) => ({ id: d.id, ...d.data() })).filter((x) => x.contact_id);
    if (found.length) setStates((prev) => ({ ...prev, ...Object.fromEntries(found.map((x) => [x.contact_id, x])) }));
  }).current;

  useEffect(() => {
    setStates({});
    setPartial(false);
    asked.current = new Set();
    if (!accountId) return undefined;
    // PostgreSQL: the newest states and this person's starred ones in one read, again on every state change.
    if (pg.usesPostgresConversations(accountId)) {
      return pg.watchStates(accountId, (docs) => {
        keep(docs.map((d) => ({ id: d.id, data: () => d })));
        if (docs.length >= LIVE_STATES) setPartial(true); // older ones are looked up by id below
      });
    }
    let stop = () => {};
    const start = (ordered) => {
      const q = query(collection(db, COLL), where("sub_account_id", "==", accountId), ...(ordered ? [orderBy("updated_at", "desc")] : []), limit(LIVE_STATES));
      stop = onSnapshot(q, (snap) => {
        keep(snap.docs);
        if (snap.docs.length >= LIVE_STATES) setPartial(true);
      }, (err) => {
        if (ordered && String(err?.code || "").includes("failed-precondition")) start(false); // index still building
        else console.warn("ConversationState listener error:", err?.message || err);
      });
    };
    start(true);
    return () => stop();
  }, [accountId, keep]);

  useEffect(() => {
    if (!accountId || !partial || !uid || pg.usesPostgresConversations(accountId)) return undefined;
    const q = query(collection(db, COLL), where("sub_account_id", "==", accountId), where("starred_by", "array-contains", uid), limit(500));
    return onSnapshot(q, (snap) => keep(snap.docs), (err) => console.warn("Starred conversations:", err?.message || err));
  }, [accountId, partial, uid, keep]);

  useEffect(() => {
    if (!accountId || !partial) return;
    const mine = asked.current; // replaced when the sub-account changes
    const todo = contactIds.filter((id) => id && !id.includes("/") && !states[id] && !mine.has(id));
    todo.forEach((id) => mine.add(id));
    if (pg.usesPostgresConversations(accountId)) {
      (async () => {
        for (let i = 0; i < todo.length && asked.current === mine; i += 200) {
          const docs = await pg.fetchStates(accountId, todo.slice(i, i + 200)).catch(() => []);
          if (asked.current === mine) keep(docs.map((d) => ({ id: d.id, data: () => d })));
        }
      })();
      return;
    }
    const chunks = [];
    for (let i = 0; i < todo.length; i += ID_CHUNK) chunks.push(todo.slice(i, i + ID_CHUNK).map((id) => conversationStateId(accountId, id)));
    (async () => {
      for (let i = 0; i < chunks.length && asked.current === mine; i += 8) {
        const snaps = await Promise.all(chunks.slice(i, i + 8).map((ids) =>
          getDocs(query(collection(db, COLL), where("sub_account_id", "==", accountId), where(documentId(), "in", ids))).catch(() => ({ docs: [] }))));
        if (asked.current === mine) keep(snaps.flatMap((s) => s.docs));
      }
    })();
    // `states` only decides what is worth asking for; asking again when it changes would never find more.
  }, [accountId, partial, contactIds, keep]);

  return { states, uid };
}

/** One conversation's state (null until loaded / when it does not exist). */
export function useConversationStateDoc(accountId, contactId) {
  const [state, setState] = useState(null);
  useEffect(() => {
    setState(null);
    if (!accountId || !contactId) return undefined;
    if (pg.usesPostgresConversations(accountId)) return pg.watchStates(accountId, (docs) => setState(docs.find((d) => d.contact_id === contactId) || null), [contactId]);
    const unsub = onSnapshot(
      doc(db, COLL, conversationStateId(accountId, contactId)),
      (snap) => setState(snap.exists() ? { id: snap.id, ...snap.data() } : null),
      (err) => console.warn("ConversationState listener error:", err?.message || err)
    );
    return () => unsub();
  }, [accountId, contactId]);
  return { state, uid: currentUid() };
}

/**
 * The signed-in person's own inbox preferences (Users/{uid}.conversation_prefs, stored like Users/{uid}.notifications).
 * Everything is off until the profile says otherwise - also while it loads or when it cannot be read.
 */
export function useConversationPrefs(uid) {
  const [prefs, setPrefs] = useState(() => conversationPrefsFrom(null));
  useEffect(() => {
    setPrefs(conversationPrefsFrom(null));
    if (!uid) return undefined;
    const unsub = onSnapshot(
      doc(db, "Users", uid),
      (snap) => setPrefs(conversationPrefsFrom(snap.exists() ? snap.data() : null)),
      (err) => console.warn("Inbox preferences listener error:", err?.message || err)
    );
    return () => unsub();
  }, [uid]);
  return prefs;
}

/** Saves the person's inbox preferences (the whole map, like the notification preferences). Throws when it fails. */
export function saveConversationPrefs(uid, prefs) {
  if (!uid) return Promise.reject(new Error("Sign in again to change this preference."));
  return updateDoc(doc(db, "Users", uid), { conversation_prefs: conversationPrefsFrom({ conversation_prefs: prefs }) });
}
