/**
 * Firestore-backed conversation state (read receipts + stars), shared by the team and every device.
 * Model + doc shape: src/lib/conversationStateModel.js.
 *
 *   useConversationStates(accountId)            -> { states: { [contactId]: doc }, uid } for the inbox
 *   useConversationStateDoc(accountId, contactId) -> { state, uid } for one conversation (e.g. ContactDetail)
 *   writeConversationRead / writeConversationUnread / writeConversationStar  -> fire-and-forget writers
 *   useConversationPrefs(uid) / saveConversationPrefs(uid, prefs)  -> the person's own inbox preferences
 *
 * Writes use setDoc(merge) so a missing doc is created on first use. They never throw: a failed write (offline,
 * no permission) is logged and reported as `false`.
 */
import { useEffect, useState } from "react";
import { collection, doc, onSnapshot, query, setDoc, updateDoc, where } from "firebase/firestore";
import { auth, db } from "@/lib/firebase";
import { conversationStateId, conversationPrefsFrom, readPatch, unreadPatch, starPatch } from "@/lib/conversationStateModel";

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
  return writePatch(accountId, contactId, readPatch(state, { accountId, contactId, uid: currentUid(), seenUpTo }));
}

export function writeConversationUnread(accountId, contactId, state) {
  return writePatch(accountId, contactId, unreadPatch(state, { accountId, contactId }));
}

export function writeConversationStar(accountId, contactId, state, starred) {
  return writePatch(accountId, contactId, starPatch(state, { accountId, contactId, uid: currentUid(), starred }));
}

/** Live map of every ConversationState doc of the sub-account, keyed by contact id. */
export function useConversationStates(accountId) {
  const [states, setStates] = useState({});
  useEffect(() => {
    setStates({});
    if (!accountId) return undefined;
    const q = query(collection(db, COLL), where("sub_account_id", "==", accountId));
    const unsub = onSnapshot(
      q,
      (snap) => {
        const next = {};
        snap.docs.forEach((d) => {
          const data = d.data();
          if (data?.contact_id) next[data.contact_id] = { id: d.id, ...data };
        });
        setStates(next);
      },
      (err) => console.warn("ConversationState listener error:", err?.message || err)
    );
    return () => unsub();
  }, [accountId]);
  return { states, uid: currentUid() };
}

/** One conversation's state (null until loaded / when it does not exist). */
export function useConversationStateDoc(accountId, contactId) {
  const [state, setState] = useState(null);
  useEffect(() => {
    setState(null);
    if (!accountId || !contactId) return undefined;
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
