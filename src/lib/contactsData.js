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
 * Firebase-zero (docs/vps/FIREBASE_ZERO.md): every sub-account is on the VPS; all of these read the contacts API.
 */
import { accountDialCode } from "@/lib/accountPhoneCountry";
import { pgCountContacts, pgSearchContacts, pgContactsByIds, pgRequest } from "@/lib/contactsApi";

/** Up to this many contacts a screen may still load the whole list (and filter / sort it itself). */
export const SMALL_ACCOUNT_MAX = 2000;
/** How many of a large sub-account's newest contacts a screen gets to start with. */
export const LARGE_PREVIEW = 300;

const COUNT_TTL_MS = 60 * 1000;
/* ---- the contacts API (server/src/app.js contacts routes) ---- */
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
  const promise = pgCountContacts(accountId)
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

/** The newest contacts first. */
export async function newestContacts(accountId, max) {
  return pgNewest(accountId, max);
}

/**
 * A sub-account's contacts for a screen: all of them while there are at most `max`, else only the newest `preview`.
 * `complete` says which; when it is false, look other contacts up with getContactsByIds / searchContacts.
 */
export async function loadAccountContacts(accountId, { max = SMALL_ACCOUNT_MAX, preview = LARGE_PREVIEW } = {}) {
  if (!accountId) return { contacts: [], total: 0, complete: true };
  const total = await countContacts(accountId);
  // pages of 200 by cursor, newest first; one more than `max` says the list is not complete
  const contacts = await pgNewest(accountId, total !== null && total > max ? preview : max + 1);
  if (contacts.length <= max && (total === null || total <= max)) return { contacts, total: contacts.length, complete: true };
  return { contacts: contacts.slice(0, preview), total: total ?? contacts.length, complete: false };
}

/** These contacts of the sub-account (missing ones are left out) as Map(id -> contact). */
export async function getContactsByIds(accountId, ids) {
  const list = [...new Set((ids || []).map((x) => String(x || "").trim()).filter((x) => x && !x.includes("/")))];
  const out = new Map();
  if (!accountId || !list.length) return out;
  return pgContactsByIds(accountId, list);
}

/* ---- search ---------------------------------------------------------------------------------------------------- */

/**
 * Dial codes tried for a phone typed without one: the open SUB-ACCOUNT's first (lib/phoneDefault.js; never the
 * viewer's browser locale), then +1 and India (numbers saved before the rule).
 */
export function dialCodes() {
  return [...new Set([accountDialCode(), "1", "91"].filter(Boolean))];
}

/** Contacts whose name, email, phone or company starts with `term`, best matches first. Never reads the whole list. */
export async function searchContacts(accountId, term, { max = 20 } = {}) {
  const t = String(term || "").trim();
  if (!accountId || !t) return [];
  return pgSearchContacts(accountId, t, { max });
}

/** Existing contacts that have one of these emails or phones (as typed, and as phones are usually stored). */
export async function findContactsByKeys(accountId, { emails = [], phones = [] } = {}) {
  // exact email / last-10-digit phone matches (server/src/records/contactExtras.js)
  const r = await pgRequest("POST", `/v1/accounts/${encodeURIComponent(accountId)}/contacts/by-keys`, { body: { emails: emails.filter(Boolean), phones: phones.filter(Boolean) } });
  return r.contacts || [];
}


/* ---- lists ------------------------------------------------------------------------------------------------------ */

/**
 * One page of the contact list (newest or oldest first), optionally one status / source / tag.
 * `after`: the cursor the previous page returned. -> { contacts, cursor, hasMore }
 */
export async function contactsPage(accountId, { status, source, tags, importList, direction = "desc", pageSize = 20, after = null } = {}) {
  const r = await pgRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}/contacts`, { query: pgListQuery({ status, source, tags, importList, direction, limit: pageSize, cursor: after }) });
  return { contacts: r.contacts || [], cursor: r.nextCursor || null, hasMore: Boolean(r.nextCursor) };
}

/** How many contacts match (same filters as contactsPage). */
export async function countMatching(accountId, filters = {}) {
  return Number(await pgCountContacts(accountId, pgListQuery(filters))) || 0;
}

/**
 * The newest Activity documents of the sub-account (of these types), newest first. Importing contacts writes one
 * "Contact created" entry each, so "every Activity" is as large as the contact list: always bounded here.
 */
export async function latestActivities(accountId, { types = null, max = 500 } = {}) {
  if (!accountId) return [];
  // every activity type from the one activities table (server/src/records/contactExtras.js)
  const r = await pgRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}/activity-feed`, { query: { types: types ? [...new Set(types)].join(",") : "", limit: max } });
  return r.activities || [];
}
