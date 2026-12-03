/**
 * Exact numbers and small slices of a sub-account's contacts and activities, however large it is. Companion of
 * contactsData.js, same rule: nothing here reads a whole collection.
 *   countContactsWhere / countActivities     how many match (aggregation, nothing downloaded)
 *   contactStatusCounts / newContactTotals   the numbers behind "Contacts by Status" and "new vs prior 30 days"
 *   loadAccountActivities                    every activity of a small account; a bounded, useful slice of a large one
 *   loadOfType / loadTasks                   activities of one type (all while there are few, else the newest)
 *   contactActivities / watchContactActivities   one contact's timeline, bounded (once / live)
 *   contactNeighbours                        the contact before / after this one (newest first) with two 1-document reads
 *   possibleDuplicates                       contacts a duplicate check has to look at
 *   countTags / forEachTaggedContactPage     how many contacts carry each tag; the contacts with a tag, page by page
 */
import {
  collection, query, where, orderBy, limit, startAfter, getDocs, documentId, getCountFromServer, onSnapshot,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import { CONVERSATION_ACTIVITY_TYPES } from "@/lib/conversationChannels";
import { tagForms } from "@/lib/contactListQuery";
import { SMALL_ACCOUNT_MAX, findContactsByKeys, isLargeAccount, latestActivities, loadAccountContacts } from "@/lib/contactsData";
import { createdWindow, duplicatePhoneForms, inBatches, periodWindows, statusCountsFrom, statusForms, STATUS_KEYS } from "@/lib/accountStatsModel";
import { accountOnVps, vpsRequest } from "@/lib/vpsRecords";
import { subscribeAccount } from "@/lib/contactsApi";
import { BROWSER_ACTIVITY_TYPES } from "@/lib/vpsRecordsModel";

/* A sub-account on the VPS (src/lib/vpsRecords.js) reads its activities from the VPS API, never Firestore. */
const enc = encodeURIComponent;
/** The contact's timeline on the VPS: the newest `max` entries plus every task and note (up to 500 each). */
export async function vpsContactActivities(accountId, contactId, max = CONTACT_ACTIVITY_MAX) {
  const [timeline, kept] = await Promise.all([
    vpsRequest("GET", `/v1/accounts/${enc(accountId)}/contacts/${enc(contactId)}/activities`, { query: { limit: Math.min(max, 1000) } }).then((r) => r.activities || []),
    vpsRequest("GET", `/v1/accounts/${enc(accountId)}/activities`, { query: { type: "task,note", contact_id: contactId, limit: 1000 } }).then((r) => r.activities || []).catch(() => []),
  ]);
  return uniqueById(kept, timeline);
}
/** Activities of one browser-written type on the VPS (tasks, notes, ...): -> { items, total, complete } */
async function vpsOfType(accountId, type, max) {
  const rows = (await vpsRequest("GET", `/v1/accounts/${enc(accountId)}/activities`, { query: { type, limit: Math.min(max + 1, 2000) } })).activities || [];
  return rows.length <= max ? { items: rows, total: rows.length, complete: true } : { items: rows.slice(0, max), total: null, complete: false };
}

const docsOf = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));
const isMissingIndex = (err) => String(err?.code || "").includes("failed-precondition");
const scoped = (coll, accountId, ...conds) => query(collection(db, coll), where("sub_account_id", "==", accountId), ...conds);
const countOf = (q) => getCountFromServer(q).then((s) => Number(s.data().count) || 0);

/* ---- counts ------------------------------------------------------------------------------------------------------ */

export const countContactsWhere = (accountId, ...conds) => countOf(scoped("Contact", accountId, ...conds));
export const countActivities = (accountId, ...conds) => countOf(scoped("Activity", accountId, ...conds));

/** where(...) pair for "created after `from`, up to and including `to`" (created_date is an ISO string). */
export function createdBetween(from, to) {
  const w = createdWindow(from, to);
  return [where("created_date", ">", w.from), where("created_date", "<=", w.to)];
}

/** Contacts per status, counted by Firestore. Anything that is not one of the known statuses counts as a lead. */
export async function contactStatusCounts(accountId, total) {
  const others = STATUS_KEYS.filter((k) => k !== "lead");
  const counts = await Promise.all(others.map((k) => countContactsWhere(accountId, where("status", "in", statusForms(k)))));
  return statusCountsFrom(total, Object.fromEntries(others.map((k, i) => [k, counts[i]])));
}

/**
 * { current, previous } new contacts in the last `days` days and the `days` before (reportData.periodTotals, counted by
 * Firestore). `countWhere(...conds)` counts in whatever scope the caller has.
 */
export async function newContactTotals(countWhere, { days = 30, now = new Date() } = {}) {
  const w = periodWindows(days, now);
  const [current, previous] = await Promise.all([
    countWhere(...createdBetween(w.current.from, w.current.to)),
    countWhere(...createdBetween(w.previous.from, w.previous.to)),
  ]);
  return { current, previous };
}

/* ---- activities -------------------------------------------------------------------------------------------------- */

export const MESSAGE_TYPES = [...CONVERSATION_ACTIVITY_TYPES, "message"];
export const OTHER_TYPES = [
  "task", "note", "meeting", "appointment", "contact", "email_event", "lead_ad", "payment", "invoice", "form", "survey",
  "import", "opportunity", "review", "document", "stage_change", "deal", "system", "workflow",
];

const uniqueById = (...lists) => [...new Map(lists.flat().map((x) => [x.id, x])).values()];

/**
 * A sub-account's activities for a screen. Small account: all of them. Large one: the newest `preview`, plus the newest
 * of the messages / calls and of everything else, so neither kind hides the other (an import writes one "Contact
 * created" entry per contact). -> { activities, complete }
 */
export async function loadAccountActivities(accountId, { max = SMALL_ACCOUNT_MAX, preview = 50, perKind = 20 } = {}) {
  if (!accountId) return { activities: [], complete: true };
  if (accountOnVps(accountId)) {
    const all = await latestActivities(accountId, { max: Math.min(max + 1, 2000) });
    if (all.length <= max) return { activities: all, complete: true };
    const [messages, other] = await Promise.all([
      latestActivities(accountId, { types: MESSAGE_TYPES, max: perKind }).catch(() => []),
      latestActivities(accountId, { types: OTHER_TYPES, max: perKind }).catch(() => []),
    ]);
    return { activities: uniqueById(all.slice(0, preview), messages, other), complete: false };
  }
  const total = await countActivities(accountId).catch(() => null);
  if (total === null || total <= max) {
    const all = docsOf(await getDocs(scoped("Activity", accountId, limit(max + 1))));
    if (all.length <= max) return { activities: all, complete: true };
  }
  const [newest, messages, other] = await Promise.all([
    latestActivities(accountId, { max: preview }),
    latestActivities(accountId, { types: MESSAGE_TYPES, max: perKind }).catch(() => []),
    latestActivities(accountId, { types: OTHER_TYPES, max: perKind }).catch(() => []),
  ]);
  return { activities: uniqueById(newest, messages, other), complete: false };
}

export const TASKS_MAX = 2000;

/**
 * Activities of one type ("call", "note", ...) of a sub-account: all of them while there are at most `max`, else the
 * newest `max`. -> { items, total, complete }; total is null when there are more but they could not be counted.
 */
export async function loadOfType(accountId, type, { max }) {
  if (!accountId) return { items: [], total: 0, complete: true };
  if (accountOnVps(accountId) && BROWSER_ACTIVITY_TYPES.includes(type)) return vpsOfType(accountId, type, max);
  const isType = where("type", "==", type);
  const all = docsOf(await getDocs(scoped("Activity", accountId, isType, limit(max + 1))));
  if (all.length <= max) return { items: all, total: all.length, complete: true };
  const [items, total] = await Promise.all([
    latestActivities(accountId, { types: [type], max }),
    countActivities(accountId, isType).catch(() => null),
  ]);
  return { items, total, complete: false };
}

/** Task activities (Activity, type "task"). -> { tasks, total, complete } */
export async function loadTasks(accountId, { max = TASKS_MAX } = {}) {
  const { items, total, complete } = await loadOfType(accountId, "task", { max });
  return { tasks: items, total, complete };
}

/** How many tasks are still open (status "pending", or none written). Counted by Firestore above `max` tasks. */
export async function countPendingTasks(accountId, { max = 500 } = {}) {
  if (accountOnVps(accountId)) {
    const r = await vpsRequest("GET", `/v1/accounts/${enc(accountId)}/activities`, { query: { type: "task", limit: 2000 } });
    return (r.activities || []).filter((t) => t.status === "pending" || !t.status).length;
  }
  const total = await countActivities(accountId, where("type", "==", "task"));
  if (!total) return 0;
  if (total > max) return countActivities(accountId, where("type", "==", "task"), where("status", "==", "pending"));
  const { tasks } = await loadTasks(accountId, { max });
  return tasks.filter((t) => t.status === "pending" || !t.status).length;
}

/** One contact's timeline shows at most this many entries (the newest). */
export const CONTACT_ACTIVITY_MAX = 1000;

/**
 * The queries behind one contact's timeline: `all` reads up to `max` + 1 entries in any order (equality filters only, no
 * composite index); only a contact with more than `max` needs `newest` (newest first, needs an index).
 */
export function activityQueries(accountId, contactId, max = CONTACT_ACTIVITY_MAX) {
  const base = [where("contact_id", "==", contactId)];
  return {
    all: scoped("Activity", accountId, ...base, limit(max + 1)),
    newest: scoped("Activity", accountId, ...base, orderBy("created_date", "desc"), limit(max)),
  };
}

/** A long timeline is cut to its newest entries, but the contact's tasks and notes are always all there (up to 500 each). */
export async function contactTasksAndNotes(accountId, contactId) {
  const parts = await Promise.all(["task", "note"].map((type) =>
    getDocs(scoped("Activity", accountId, where("contact_id", "==", contactId), where("type", "==", type), limit(500))).then(docsOf).catch(() => [])));
  return parts.flat();
}

/** One contact's activities (unsorted): all of them, or the newest `max` (plus tasks and notes) of a contact that has more. */
export async function contactActivities(accountId, contactId, max = CONTACT_ACTIVITY_MAX) {
  if (!accountId || !contactId) return [];
  if (accountOnVps(accountId)) return vpsContactActivities(accountId, contactId, max);
  const q = activityQueries(accountId, contactId, max);
  const all = docsOf(await getDocs(q.all));
  if (all.length <= max) return all;
  const [newest, kept] = await Promise.all([
    getDocs(q.newest).then(docsOf).catch((err) => {
      if (!isMissingIndex(err)) throw err;
      return all.slice(0, max);
    }),
    contactTasksAndNotes(accountId, contactId),
  ]);
  return uniqueById(kept, newest);
}

/**
 * Live version of contactActivities: onChange(activities) now and on every change. Returns the function that stops it.
 */
/** The contact's timeline on the VPS, read now and again after activity changes (SSE stream), once per burst. */
export function watchVpsContactActivities(accountId, contactId, onChange, onError = () => {}, max = CONTACT_ACTIVITY_MAX) {
  let live = true;
  let t = null;
  const load = () => vpsContactActivities(accountId, contactId, max).then((a) => { if (live) onChange(a); }).catch((err) => { if (live) onError(err); });
  load();
  const off = subscribeAccount(accountId, (ev) => {
    if (ev.type !== "resync" && !["activity", "message"].includes(ev.entity_type)) return;
    clearTimeout(t);
    t = setTimeout(load, 300);
  });
  return () => { live = false; clearTimeout(t); off(); };
}

export function watchContactActivities(accountId, contactId, onChange, onError = () => {}, max = CONTACT_ACTIVITY_MAX) {
  if (accountOnVps(accountId)) {
    // VPS: read now and again after activity changes in the sub-account (SSE stream), once per burst
    let live = true;
    let t = null;
    const load = () => vpsContactActivities(accountId, contactId, max).then((a) => { if (live) onChange(a); }).catch((err) => { if (live) onError(err); });
    load();
    const off = subscribeAccount(accountId, (ev) => {
      if (ev.type !== "resync" && !["activity", "message"].includes(ev.entity_type)) return;
      clearTimeout(t);
      t = setTimeout(load, 300);
    });
    return () => { live = false; clearTimeout(t); off(); };
  }
  const q = activityQueries(accountId, contactId, max);
  let ended = false;
  let stop = () => {};
  const watchNewest = (fallback) => {
    let kept = [];
    let newest = null;
    const emit = () => { if (!ended && newest) onChange(uniqueById(kept, newest)); };
    contactTasksAndNotes(accountId, contactId).then((list) => { kept = list; emit(); });
    stop = onSnapshot(q.newest, (snap) => { newest = docsOf(snap); emit(); }, (err) => {
      if (!isMissingIndex(err)) { onError(err); return; }
      newest = fallback.slice(0, max);
      emit();
    });
  };
  stop = onSnapshot(q.all, (snap) => {
    const all = docsOf(snap);
    if (all.length <= max) {
      onChange(all);
      return;
    }
    stop();
    if (!ended) watchNewest(all);
  }, onError);
  return () => { ended = true; stop(); };
}

/* ---- one contact ------------------------------------------------------------------------------------------------- */

/**
 * The contacts right above and below this one when the list is newest first. `snap` is the contact's document snapshot
 * (the cursor: contacts imported in the same instant are not skipped). -> { prevId, nextId }, null = none / unknown.
 */
export async function contactNeighbours(accountId, snap) {
  if (!accountId || !snap?.exists?.() || !snap.data()?.created_date) return { prevId: null, nextId: null };
  const one = async (direction) => {
    const res = await getDocs(scoped("Contact", accountId, orderBy("created_date", direction), startAfter(snap), limit(1)));
    return res.docs[0]?.id || null;
  };
  const [prevId, nextId] = await Promise.all([one("asc"), one("desc")]);
  return { prevId, nextId };
}

/**
 * The contacts a duplicate check (utils/validation checkContactDuplicates) has to compare with: the whole list of a
 * small sub-account, the ones with this email / phone in a large one.
 */
export async function possibleDuplicates(accountId, { email, phone } = {}) {
  if (!accountId || !(email || phone)) return [];
  if (!(await isLargeAccount(accountId))) {
    const { contacts, complete } = await loadAccountContacts(accountId);
    if (complete) return contacts;
  }
  return findContactsByKeys(accountId, { emails: [email], phones: duplicatePhoneForms(phone) });
}

/* ---- tags -------------------------------------------------------------------------------------------------------- */

/** How many contacts carry this tag (any of its usual spellings). */
export const countTagged = (accountId, tag) => (accountOnVps(accountId)
  // VPS: tags are matched case-insensitively there already (tag_keys)
  ? vpsRequest("GET", `/v1/accounts/${enc(accountId)}/contacts/count`, { query: { tag } }).then((r) => Number(r.total) || 0)
  : countContactsWhere(accountId, where("tags", "array-contains-any", tagForms(tag))));

/** How many contacts carry each of these tags, in the same order (null = could not be counted). onProgress(done, total). */
export async function countTags(accountId, tags, onProgress) {
  let done = 0;
  return inBatches(tags, 10, async (tag) => {
    const n = await countTagged(accountId, tag).catch((err) => {
      console.warn("Contacts with a tag could not be counted:", err?.code || err?.message);
      return null;
    });
    done += 1;
    onProgress?.(done, tags.length);
    return n;
  });
}

/**
 * Calls `onPage(documentSnapshots)` for every page of contacts that carry the tag, until there are no more. Pages are
 * read one after the other with a cursor, so changing the tag while paging neither repeats nor skips a contact.
 * -> how many contacts were handed over
 */
export async function forEachTaggedContactPage(accountId, tag, onPage, { pageSize = 300 } = {}) {
  let cursor = null;
  let seen = 0;
  for (;;) {
    const conds = [where("tags", "array-contains-any", tagForms(tag)), orderBy(documentId())];
    if (cursor) conds.push(startAfter(cursor));
    const snap = await getDocs(scoped("Contact", accountId, ...conds, limit(pageSize)));
    if (!snap.docs.length) return seen;
    cursor = snap.docs[snap.docs.length - 1];
    await onPage(snap.docs);
    seen += snap.docs.length;
    if (snap.docs.length < pageSize) return seen;
  }
}
