/**
 * The contactsQuery callable (functions/src/contacts/query.js): everything about a LARGE sub-account's contacts that
 * needs to look at all of them - search, smart-list conditions, sorting, "select all", duplicates, export - without
 * sending them to the browser. Plain pages come straight from Firestore (contactsData.contactsPage). A sub-account on
 * the VPS (PostgreSQL) gets the same answers from the API, worked out in SQL (server/src/lib/contactFilterSql.js).
 */
import { httpsCallable } from "@/lib/callable";
import { functions } from "@/lib/firebase";

import { usesPostgres, pgContactsQuery } from "@/lib/contactsApi";

/** Actions the VPS answers with SQL for a sub-account moved there (server/src/app.js POST .../contacts/query). */
const VPS_ACTIONS = new Set(["page", "ids", "rows", "full", "counts", "facets", "warm"]);

const call = (payload) => (payload?.accountId && VPS_ACTIONS.has(payload.action) && usesPostgres(payload.accountId)
  ? pgContactsQuery(payload.accountId, payload)
  : httpsCallable(functions, "contactsQuery", { timeout: 130000 })(payload).then((r) => r.data || {}));

export const queryContactsPage = (accountId, spec, page, pageSize, { fresh = false } = {}) => call({ action: "page", accountId, spec, page, pageSize, fresh });
export const queryContactIds = (accountId, spec, { fresh = true } = {}) => call({ action: "ids", accountId, spec, fresh });
export const queryListCounts = (accountId, { lists = [], specs = [] } = {}) => call({ action: "counts", accountId, lists, specs });
export const queryContactFacets = (accountId) => call({ action: "facets", accountId });
export const queryDuplicates = (accountId, { limit = 100, fresh = false } = {}) => call({ action: "duplicates", accountId, limit, fresh });
/** Starts reading the contacts on the server, so the first search or filter answers quickly. Never throws. */
export const warmContacts = (accountId) => call({ action: "warm", accountId }).catch(() => null);

const ROWS_PER_CALL = 5000;
const FULL_PER_CALL = 500;

async function inChunks(ids, size, run, onProgress) {
  const out = [];
  for (let i = 0; i < ids.length; i += size) {
    out.push(...(await run(ids.slice(i, i + size))));
    onProgress?.(Math.min(i + size, ids.length), ids.length);
  }
  return out;
}

/** Compact contacts (name, email, phone, company, tags, Do Not Disturb) for these ids, or for a whole list (spec). */
export async function fetchCompactContacts(accountId, { ids = null, spec = null, onProgress = null } = {}) {
  if (ids) return inChunks(ids, ROWS_PER_CALL, async (part) => (await call({ action: "rows", accountId, ids: part })).rows || [], onProgress);
  const out = [];
  let offset = 0;
  while (offset !== null) {
    const r = await call({ action: "rows", accountId, spec: spec || {}, offset, limit: ROWS_PER_CALL });
    out.push(...(r.rows || []));
    onProgress?.(out.length, r.total || out.length);
    offset = r.next ?? null;
  }
  return out;
}

/** Full contact documents for these ids, or for a whole list (spec), given to onChunk as they arrive (CSV export). */
export async function fetchFullContacts(accountId, { ids = null, spec = null, onChunk, onProgress = null } = {}) {
  let done = 0;
  if (ids) {
    for (let i = 0; i < ids.length; i += FULL_PER_CALL) {
      const r = await call({ action: "full", accountId, ids: ids.slice(i, i + FULL_PER_CALL) });
      onChunk(r.contacts || []);
      done += (r.contacts || []).length;
      onProgress?.(Math.min(i + FULL_PER_CALL, ids.length), ids.length);
    }
    return done;
  }
  let offset = 0;
  while (offset !== null) {
    const r = await call({ action: "full", accountId, spec: spec || {}, offset, limit: FULL_PER_CALL });
    onChunk(r.contacts || []);
    done += (r.contacts || []).length;
    onProgress?.(done, r.total || done);
    offset = r.next ?? null;
  }
  return done;
}
