/**
 * Contact reads that stay fast however many contacts a sub-account has.
 *
 * A sub-account can hold 100,000+ contacts. Reading "every Contact of this sub-account" into the browser froze the tab
 * (78,000 contacts = 100+ MB), so no screen may do that. Use instead:
 *   countContacts(accountId)                     how many there are (aggregation, nothing downloaded; cached a minute)
 *   loadAccountContacts(accountId)               every contact of a small sub-account; only the newest few of a large one
 *                                                -> { contacts, total, complete }
 *   getContactsByIds(accountId, ids)             just these contacts -> Map(id -> contact)
 *   searchContacts(accountId, text)              contacts whose name / email / phone / company starts with the text
 *   findContactsByKeys(accountId, {emails, phones})   existing contacts with one of these emails / phones
 *   latestActivities(accountId, { types, max })  the newest Activity documents, never all of them
 * Pickers: show loadAccountContacts().contacts first and call searchContacts as the person types when !complete.
 */
import { collection, query, where, orderBy, limit, startAfter, getDocs, getDoc, doc, documentId, getCountFromServer } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { guessCountryCode, phoneExampleE164 } from "@/lib/localeDefaults";
import { contactMatches, rankContacts, phoneLookupVariants } from "@/components/pipeline/modal/opportunityForm";
import { searchSpecs } from "@/lib/contactListQuery";
import { usesPostgres, pgCountContacts, pgSearchContacts, pgContactsByIds, pgRequest } from "@/lib/contactsApi";

/** Up to this many contacts a screen may still load the whole list (and filter / sort it itself). */
export const SMALL_ACCOUNT_MAX = 2000;
/** How many of a large sub-account's newest contacts a screen gets to start with. */
export const LARGE_PREVIEW = 300;

const COUNT_TTL_MS = 60 * 1000;
const IN_LIMIT = 30; // Firestore "in" takes at most 30 values
const ID_LIMIT = 10; // ids per query: the security rules check each one, and refuse more than about 15 at a time

const docsOf = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));
const contactsOf = (accountId, ...conds) => query(collection(db, "Contact"), where("sub_account_id", "==", accountId), ...conds);
const isMissingIndex = (err) => String(err?.code || "").includes("failed-precondition");

/* ---- a sub-account on the VPS (usesPostgres): the contacts API instead of Firestore ---- */
/** contactsPage / countMatching filters -> the API's list query. */
const pgListQuery = ({ status, source, tags, importList, direction, limit: n, cursor } = {}) => ({
  status, source, tag: tags?.length ? tags.join(",") : undefined, import_list: importList, sort: "created_date", direction: direction === "asc" ? "asc" : "desc", limit: n, cursor,
});
/** The newest `max` contacts, by cursor pages of 200. */
async function pgNewest(accountId, max) {
  const out = [];
  let cursor = null;
  while (out.length < max) {
    const r = await pgRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}/contacts`, { query: { sort: "created_date", direction: "desc", limit: Math.min(200, max - out.length), cursor } });
    out.push(...(r.contacts || []));
    if (!r.nextCursor) break;
    cursor = r.nextCursor;
  }
  return out;
}

const countCache = new Map(); // accountId -> { at, promise }

/** Number of contacts in the sub-account, or null when it could not be counted. */
export function countContacts(accountId, { fresh = false } = {}) {
  if (!accountId) return Promise.resolve(0);
  const hit = countCache.get(accountId);
  if (!fresh && hit && Date.now() - hit.at < COUNT_TTL_MS) return hit.promise;
  // A sub-account moved to PostgreSQL (VITE_CONTACTS_BACKEND, see contactsApiModel.js) is counted by the VPS API.
  const counting = usesPostgres(accountId)
    ? pgCountContacts(accountId)
    : getCountFromServer(contactsOf(accountId)).then((s) => Number(s.data().count) || 0);
  const promise = counting
    .then((n) => Number(n) || 0)
    .catch((err) => {
      countCache.delete(accountId);
      console.warn("Contacts could not be counted:", err?.code || err?.message);
      return null;
    });
  countCache.set(accountId, { at: Date.now(), promise });
  return promise;
}

/** Forget the cached count (after creating, importing or deleting contacts). */
export function forgetContactCount(accountId) {
  if (accountId) countCache.delete(accountId);
  else countCache.clear();
}

export async function isLargeAccount(accountId, max = SMALL_ACCOUNT_MAX) {
  const total = await countContacts(accountId);
  return total !== null && total > max;
}

/** The newest contacts first. `conds`: extra where(...) clauses that have an index with created_date. */
export async function newestContacts(accountId, max, ...conds) {
  // VPS (no extra where(...) clauses there: they are Firestore queries)
  if (usesPostgres(accountId) && !conds.length) return pgNewest(accountId, max);
  try {
    return docsOf(await getDocs(contactsOf(accountId, ...conds, orderBy("created_date", "desc"), limit(max))));
  } catch (err) {
    if (!isMissingIndex(err)) throw err;
    return docsOf(await getDocs(contactsOf(accountId, ...conds, limit(max))));
  }
}

/**
 * A sub-account's contacts for a screen: all of them while there are at most `max`, else only the newest `preview`.
 * `complete` says which; when it is false, look other contacts up with getContactsByIds / searchContacts.
 */
export async function loadAccountContacts(accountId, { max = SMALL_ACCOUNT_MAX, preview = LARGE_PREVIEW } = {}) {
  if (!accountId) return { contacts: [], total: 0, complete: true };
  const total = await countContacts(accountId);
  if (usesPostgres(accountId)) {
    // VPS: pages of 200 by cursor, newest first; one more than `max` says the list is not complete
    const contacts = await pgNewest(accountId, total !== null && total > max ? preview : max + 1);
    if (contacts.length <= max && (total === null || total <= max)) return { contacts, total: contacts.length, complete: true };
    return { contacts: contacts.slice(0, preview), total: total ?? contacts.length, complete: false };
  }
  if (total === null || total <= max) {
    // Read one more than `max`, so a stale count (contacts just imported) can't pull in a huge list.
    const contacts = docsOf(await getDocs(contactsOf(accountId, limit(max + 1))));
    if (contacts.length <= max) return { contacts, total: contacts.length, complete: true };
    forgetContactCount(accountId);
  }
  const contacts = await newestContacts(accountId, preview);
  return { contacts, total: total ?? contacts.length, complete: false };
}

/** These contacts of the sub-account (missing ones are left out) as Map(id -> contact). */
export async function getContactsByIds(accountId, ids) {
  const list = [...new Set((ids || []).map((x) => String(x || "").trim()).filter((x) => x && !x.includes("/")))];
  const out = new Map();
  if (!accountId || !list.length) return out;
  if (usesPostgres(accountId)) return pgContactsByIds(accountId, list);
  const chunks = [];
  for (let i = 0; i < list.length; i += ID_LIMIT) chunks.push(list.slice(i, i + ID_LIMIT));
  const readChunk = async (chunk) => {
    try {
      return docsOf(await getDocs(contactsOf(accountId, where(documentId(), "in", chunk))));
    } catch {
      const snaps = await Promise.all(chunk.map((id) => getDoc(doc(db, "Contact", id)).catch(() => null)));
      return snaps.filter((s) => s && s.exists()).map((s) => ({ id: s.id, ...s.data() })).filter((c) => c.sub_account_id === accountId);
    }
  };
  for (let i = 0; i < chunks.length; i += 8) {
    const parts = await Promise.all(chunks.slice(i, i + 8).map(readChunk));
    parts.flat().forEach((c) => out.set(c.id, c));
  }
  return out;
}

/* ---- search ---------------------------------------------------------------------------------------------------- */

/** Dial codes tried for a phone typed without one: the viewer's country, India (home market), then +1. */
export function dialCodes() {
  const viewer = /^\+(\d{1,4})/.exec(phoneExampleE164(guessCountryCode()))?.[1];
  return [...new Set([viewer, "91", "1"].filter(Boolean))];
}

const prefix = (accountId, field, value, max) => contactsOf(accountId, where(field, ">=", value), where(field, "<=", `${value}`), limit(max));

/** Contacts whose name, email, phone or company starts with `term`, best matches first. Never reads the whole list. */
export async function searchContacts(accountId, term, { max = 20 } = {}) {
  const t = String(term || "").trim();
  if (!accountId || !t) return [];
  if (usesPostgres(accountId)) return pgSearchContacts(accountId, t, { max });
  const found = new Map();
  let failed = 0;
  const specs = searchSpecs(t, (phone) => phoneLookupVariants(phone, dialCodes()));
  await Promise.all(specs.map(async ([field, v]) => {
    try {
      docsOf(await getDocs(prefix(accountId, field, v, Math.max(max, 10)))).forEach((c) => found.set(c.id, c));
    } catch (err) {
      failed += 1;
      if (!isMissingIndex(err)) console.warn("Contact search:", field, err?.code || err?.message);
    }
  }));
  if (specs.length && failed === specs.length) {
    // No search index at all (a fresh project): look through a bounded number of contacts instead.
    const { contacts } = await loadAccountContacts(accountId, { preview: 1000 });
    contacts.forEach((c) => found.set(c.id, c));
  }
  const low = t.toLowerCase();
  const all = [...found.values()].filter((c) => contactMatches(c, t) || String(c.company || "").toLowerCase().startsWith(low));
  return rankContacts(all, t).slice(0, max);
}

const emailForms = (v) => {
  const e = String(v || "").trim();
  return e ? [...new Set([e, e.toLowerCase()])] : [];
};

/** Existing contacts that have one of these emails or phones (as typed, and as phones are usually stored). */
export async function findContactsByKeys(accountId, { emails = [], phones = [] } = {}) {
  if (usesPostgres(accountId)) {
    // VPS: exact email / last-10-digit phone matches (server/src/records/contactExtras.js)
    const r = await pgRequest("POST", `/v1/accounts/${encodeURIComponent(accountId)}/contacts/by-keys`, { body: { emails: emails.filter(Boolean), phones: phones.filter(Boolean) } });
    return r.contacts || [];
  }
  const codes = dialCodes();
  const want = {
    email: [...new Set(emails.flatMap(emailForms))],
    phone: [...new Set(phones.filter(Boolean).flatMap((p) => [String(p).trim(), ...phoneLookupVariants(String(p), codes)]).filter(Boolean))],
  };
  const found = new Map();
  const jobs = [];
  for (const [field, values] of Object.entries(want)) {
    for (let i = 0; i < values.length; i += IN_LIMIT) jobs.push([field, values.slice(i, i + IN_LIMIT)]);
  }
  for (let i = 0; i < jobs.length; i += 8) {
    const parts = await Promise.all(jobs.slice(i, i + 8).map(([f, v]) => getDocs(contactsOf(accountId, where(f, "in", v))).then(docsOf)));
    parts.flat().forEach((c) => found.set(c.id, c));
  }
  return [...found.values()];
}

/* ---- lists ------------------------------------------------------------------------------------------------------ */

function listConds({ status, source, tags, importList }) {
  const conds = [];
  if (status) conds.push(where("status", "==", status));
  if (source) conds.push(where("source", "==", source));
  if (tags?.length) conds.push(where("tags", "array-contains-any", tags.slice(0, IN_LIMIT)));
  if (importList) conds.push(where("import_lists", "array-contains", importList));
  return conds;
}

/**
 * One page of the contact list straight from Firestore (newest or oldest first), optionally one status / source / tag.
 * `after`: the cursor the previous page returned. -> { contacts, cursor, hasMore }
 */
export async function contactsPage(accountId, { status, source, tags, importList, direction = "desc", pageSize = 20, after = null } = {}) {
  if (usesPostgres(accountId)) {
    const r = await pgRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}/contacts`, { query: pgListQuery({ status, source, tags, importList, direction, limit: pageSize, cursor: after }) });
    return { contacts: r.contacts || [], cursor: r.nextCursor || null, hasMore: Boolean(r.nextCursor) };
  }
  const conds = [...listConds({ status, source, tags, importList }), orderBy("created_date", direction === "asc" ? "asc" : "desc")];
  if (after) conds.push(startAfter(after));
  const snap = await getDocs(contactsOf(accountId, ...conds, limit(pageSize + 1)));
  const docs = snap.docs.slice(0, pageSize);
  return { contacts: docs.map((d) => ({ id: d.id, ...d.data() })), cursor: docs[docs.length - 1] || null, hasMore: snap.docs.length > pageSize };
}

/** How many contacts match (same filters as contactsPage). */
export async function countMatching(accountId, filters = {}) {
  if (usesPostgres(accountId)) return Number(await pgCountContacts(accountId, pgListQuery(filters))) || 0;
  return Number((await getCountFromServer(contactsOf(accountId, ...listConds(filters)))).data().count) || 0;
}

/**
 * The newest Activity documents of the sub-account (of these types), newest first. Importing contacts writes one
 * "Contact created" entry each, so "every Activity" is as large as the contact list: always bounded here.
 */
export async function latestActivities(accountId, { types = null, max = 500 } = {}) {
  if (!accountId) return [];
  if (usesPostgres(accountId)) {
    // VPS: every activity type from the one activities table (server/src/records/contactExtras.js)
    const r = await pgRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}/activity-feed`, { query: { types: types ? [...new Set(types)].join(",") : "", limit: max } });
    return r.activities || [];
  }
  const base = [where("sub_account_id", "==", accountId)];
  const list = types ? [...new Set(types)].slice(0, IN_LIMIT) : null;
  if (list) base.push(list.length === 1 ? where("type", "==", list[0]) : where("type", "in", list));
  try {
    return docsOf(await getDocs(query(collection(db, "Activity"), ...base, orderBy("created_date", "desc"), limit(max))));
  } catch (err) {
    if (!isMissingIndex(err)) throw err;
    return docsOf(await getDocs(query(collection(db, "Activity"), ...base, limit(max))));
  }
}
