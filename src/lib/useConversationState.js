/**
 * Conversation state (read receipts + stars), shared by the team and every device.
 * Model + doc shape: src/lib/conversationStateModel.js.
 *
 *   useConversationStates(accountId, ids)       -> { states: { [contactId]: doc }, uid } for the inbox
 *   useConversationStateDoc(accountId, contactId) -> { state, uid } for one conversation (e.g. ContactDetail)
 *   writeConversationRead / writeConversationUnread / writeConversationStar  -> fire-and-forget writers
 *   useConversationPrefs(uid) / saveConversationPrefs(uid, prefs)  -> the person's own inbox preferences
 *
 * Read and written through the VPS conversations API (src/lib/conversationsApi.js); the preferences live on the
 * person's own profile (PATCH /v1/me/profile).
 */
import { useEffect, useRef, useState } from "react";
import { auth } from "@/lib/firebase";
import { conversationPrefsFrom, readPatch, starPatch } from "@/lib/conversationStateModel";
import * as pg from "@/lib/conversationsApi";
import { patchOwnProfile, watchOwnProfile } from "@/lib/tenancyApi";

const currentUid = () => auth.currentUser?.uid || null;

export function writeConversationRead(accountId, contactId, state, seenUpTo) {
  return readPatch(state, { accountId, contactId, uid: currentUid(), seenUpTo }) ? pg.markRead(accountId, contactId, seenUpTo) : Promise.resolve(true);
}

export function writeConversationUnread(accountId, contactId) {
  return pg.markUnread(accountId, contactId);
}

export function writeConversationStar(accountId, contactId, state, starred) {
  return starPatch(state, { accountId, contactId, uid: currentUid(), starred }) ? pg.setStar(accountId, contactId, starred) : Promise.resolve(true);
}

/** The most recently changed states are live; a sub-account with more than this has the others looked up by id. */
const LIVE_STATES = 1000;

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
    // the newest states and this person's starred ones in one read, again on every state change
    return pg.watchStates(accountId, (docs) => {
      keep(docs.map((d) => ({ id: d.id, data: () => d })));
      if (docs.length >= LIVE_STATES) setPartial(true); // older ones are looked up by id below
    });
  }, [accountId, keep]);

  useEffect(() => {
    if (!accountId || !partial) return;
    const mine = asked.current; // replaced when the sub-account changes
    const todo = contactIds.filter((id) => id && !id.includes("/") && !states[id] && !mine.has(id));
    todo.forEach((id) => mine.add(id));
    (async () => {
      for (let i = 0; i < todo.length && asked.current === mine; i += 200) {
        const docs = await pg.fetchStates(accountId, todo.slice(i, i + 200)).catch(() => []);
        if (asked.current === mine) keep(docs.map((d) => ({ id: d.id, data: () => d })));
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
    return pg.watchStates(accountId, (docs) => setState(docs.find((d) => d.contact_id === contactId) || null), [contactId]);
  }, [accountId, contactId]);
  return { state, uid: currentUid() };
}

/**
 * The signed-in person's own inbox preferences (their profile's conversation_prefs, stored like its notifications).
 * Everything is off until the profile says otherwise - also while it loads or when it cannot be read.
 */
/** Screens showing the preferences: a save here reaches them at once (the profile itself is polled). */
const prefsListeners = new Set();

export function useConversationPrefs(uid) {
  const [prefs, setPrefs] = useState(() => conversationPrefsFrom(null));
  useEffect(() => {
    setPrefs(conversationPrefsFrom(null));
    if (!uid) return undefined;
    const onSaved = (next) => setPrefs(next);
    prefsListeners.add(onSaved);
    // only the signed-in person's own profile is readable this way (GET /v1/me, polled)
    const stop = watchOwnProfile(
      (profile) => setPrefs(conversationPrefsFrom(profile || null)),
      (err) => console.warn("Inbox preferences:", err?.message || err)
    );
    return () => { prefsListeners.delete(onSaved); stop(); };
  }, [uid]);
  return prefs;
}

/** Saves the person's inbox preferences (the whole map, like the notification preferences). Throws when it fails. */
export function saveConversationPrefs(uid, prefs) {
  if (!uid) return Promise.reject(new Error("Sign in again to change this preference."));
  const next = conversationPrefsFrom({ conversation_prefs: prefs });
  return patchOwnProfile({ conversation_prefs: next }).then((r) => {
    prefsListeners.forEach((fn) => fn(next));
    return r;
  });
}
