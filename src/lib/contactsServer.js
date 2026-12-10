/**
 * Everything about a sub-account's contacts that needs to look at all of them - search, smart-list conditions,
 * sorting, "select all", duplicates, export, list counts, tag facets - without sending them to the browser. VPS only
 * (Firebase is used for sign-in only): POST /v1/accounts/:a/contacts/query, worked out in SQL
 * (server/src/lib/contactFilterSql.js). The same action names and answers as the old contactsQuery callable.
 */
import { pgContactsQuery } from "@/lib/contactsApi";

/** contactsQuery on the VPS (server/src/app.js POST /v1/accounts/:a/contacts/query): every answer is SQL there. */
const call = (payload) => pgContactsQuery(payload.accountId, payload);

export const queryContactsPage = (accountId, spec, page, pageSize, { fresh = false } = {}) => call({ action: "page", accountId, spec, page, pageSize, fresh });
export const queryContactIds = (accountId, spec, { fresh = true } = {}) => call({ action: "ids", accountId, spec, fresh });
export const queryListCounts = (accountId, { lists = [], specs = [] } = {}) => call({ action: "counts", accountId, lists, specs });
export const queryContactFacets = (accountId) => call({ action: "facets", accountId });
export const queryDuplicates = (accountId, { limit = 100, fresh = false, by = "any" } = {}) => call({ action: "duplicates", accountId, limit, fresh, by });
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
