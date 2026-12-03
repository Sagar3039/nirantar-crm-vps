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
 * Firebase-zero (docs/vps/FIREBASE_ZERO.md): every sub-account is on the VPS; everything here reads the VPS API.
 */
import { CONVERSATION_ACTIVITY_TYPES } from "@/lib/conversationChannels";
import { SMALL_ACCOUNT_MAX, findContactsByKeys, isLargeAccount, latestActivities, loadAccountContacts } from "@/lib/contactsData";
import { createdWindow, duplicatePhoneForms, inBatches, periodWindows, statusCountsFrom, STATUS_KEYS } from "@/lib/accountStatsModel";
import { vpsRequest } from "@/lib/vpsRecords";
import { subscribeAccount } from "@/lib/contactsApi";
import { BROWSER_ACTIVITY_TYPES } from "@/lib/vpsRecordsModel";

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
  const ask = Math.min(max + 1, 2000);
  const rows = (await vpsRequest("GET", `/v1/accounts/${enc(accountId)}/activities`, { query: { type, limit: ask } })).activities || [];
  // the server answers at most 2000: a full answer may have more behind it even when max is 2000 or more
  const more = rows.length > max || rows.length === ask && ask === 2000;
  return !more ? { items: rows, total: rows.length, complete: true } : { items: rows.slice(0, max), total: null, complete: false };
}

/* ---- counts ------------------------------------------------------------------------------------------------------ */

/**
 * How many contacts match `filters` (the contacts list query: status, source, tag, tags_all, assigned_to, company_id,
 * import_list, has_email, has_phone, created_after, created_before): GET /v1/accounts/:a/contacts/count.
 */
export const countContactsWhere = (accountId, filters = {}) =>
  vpsRequest("GET", `/v1/accounts/${enc(accountId)}/contacts/count`, { query: filters }).then((r) => Number(r.total) || 0);

/** Contacts-list filters for "created after `from`, up to and including `to`" (created_date is an ISO string). */
export function createdBetween(from, to) {
  const w = createdWindow(from, to);
  return { created_after: w.from, created_before: w.to };
}

/** Contacts per status, counted by the server. Anything that is not one of the known statuses counts as a lead. */
export async function contactStatusCounts(accountId, total) {
  const others = STATUS_KEYS.filter((k) => k !== "lead");
  const counts = await Promise.all(others.map((k) => countContactsWhere(accountId, { status: k })));
  return statusCountsFrom(total, Object.fromEntries(others.map((k, i) => [k, counts[i]])));
}

/**
 * { current, previous } new contacts in the last `days` days and the `days` before (reportData.periodTotals, counted by
 * the server). `countWhere(filters)` counts in whatever scope the caller has (filters: created_after / created_before).
 */
export async function newContactTotals(countWhere, { days = 30, now = new Date() } = {}) {
  const w = periodWindows(days, now);
  const [current, previous] = await Promise.all([
    countWhere(createdBetween(w.current.from, w.current.to)),
    countWhere(createdBetween(w.previous.from, w.previous.to)),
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
  const all = await latestActivities(accountId, { max: Math.min(max + 1, 2000) });
  if (all.length <= max) return { activities: all, complete: true };
  const [messages, other] = await Promise.all([
    latestActivities(accountId, { types: MESSAGE_TYPES, max: perKind }).catch(() => []),
    latestActivities(accountId, { types: OTHER_TYPES, max: perKind }).catch(() => []),
  ]);
  return { activities: uniqueById(all.slice(0, preview), messages, other), complete: false };
}

export const TASKS_MAX = 2000;

/**
 * Activities of one type ("call", "note", ...) of a sub-account: all of them while there are at most `max`, else the
 * newest `max`. -> { items, total, complete }; total is null when there are more but they could not be counted.
 */
export async function loadOfType(accountId, type, { max }) {
  if (!accountId) return { items: [], total: 0, complete: true };
  if (BROWSER_ACTIVITY_TYPES.includes(type)) return vpsOfType(accountId, type, max);
  // other types (calls, messages, ...): the newest from the activity feed; one more than `max` says there are more
  const rows = await latestActivities(accountId, { types: [type], max: Math.min(max + 1, 2000) });
  return rows.length <= max ? { items: rows, total: rows.length, complete: true } : { items: rows.slice(0, max), total: null, complete: false };
}

/** Task activities (Activity, type "task"). -> { tasks, total, complete } */
export async function loadTasks(accountId, { max = TASKS_MAX } = {}) {
  if (!accountId) return { tasks: [], total: 0, complete: true };
  // tasks always live on the VPS (Firebase is sign-in only)
  const { items, total, complete } = await vpsOfType(accountId, "task", max);
  return { tasks: items, total, complete };
}

/** How many tasks are still open (status "pending", or none written). Counted by Firestore above `max` tasks. */
export async function countPendingTasks(accountId) {
  // open tasks counted by PostgreSQL (GET /tasks?status=pending: the total only)
  const r = await vpsRequest("GET", `/v1/accounts/${enc(accountId)}/tasks`, { query: { status: "pending", limit: 1 } });
  return Number(r.total) || 0;
}

/** One contact's timeline shows at most this many entries (the newest). */
export const CONTACT_ACTIVITY_MAX = 1000;

/** One contact's activities (unsorted): all of them, or the newest `max` (plus tasks and notes) of a contact that has more. */
export async function contactActivities(accountId, contactId, max = CONTACT_ACTIVITY_MAX) {
  if (!accountId || !contactId) return [];
  return vpsContactActivities(accountId, contactId, max);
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
  // read now and again after activity changes in the sub-account (SSE stream), once per burst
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

/* ---- one contact ------------------------------------------------------------------------------------------------- */

/**
 * The contacts right above and below this one when the list is newest first. `contact`: the contact (its id); a
 * Firestore-style snapshot is accepted too. -> { prevId, nextId }, null = none / unknown.
 */
export async function contactNeighbours(accountId, contact) {
  const c = typeof contact?.data === "function" ? (contact.exists?.() ? { id: contact.id, ...contact.data() } : null) : contact;
  if (!accountId || !c?.id) return { prevId: null, nextId: null };
  // GET /v1/accounts/:a/contacts/:id/neighbours (server/src/records/contactParity.js): newest first
  const r = await vpsRequest("GET", `/v1/accounts/${enc(accountId)}/contacts/${enc(c.id)}/neighbours`);
  return { prevId: r.prevId || null, nextId: r.nextId || null };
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
// tags are matched case-insensitively by the server (tag_keys)
export const countTagged = (accountId, tag) => countContactsWhere(accountId, { tag });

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
 * Calls `onPage(contacts)` for every page of contacts that carry the tag, until there are no more (the contacts list
 * with a cursor, oldest first, so changing the tag while paging neither repeats nor skips a contact).
 * -> how many contacts were handed over
 */
export async function forEachTaggedContactPage(accountId, tag, onPage, { pageSize = 300 } = {}) {
  let cursor = null;
  let seen = 0;
  for (;;) {
    const r = await vpsRequest("GET", `/v1/accounts/${enc(accountId)}/contacts`, { query: { tag, sort: "created_date", direction: "asc", limit: Math.min(pageSize, 500), cursor } });
    const page = r.contacts || [];
    if (!page.length) return seen;
    await onPage(page);
    seen += page.length;
    if (!r.nextCursor) return seen;
    cursor = r.nextCursor;
  }
}
