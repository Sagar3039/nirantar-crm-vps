/**
 * Writes and live lists of one sub-account's documents on the VPS API (the write-side companion of
 * src/lib/accountDocs.js), for the collections the VPS serves that way (account records such as Snippet, SnippetFolder,
 * SmsTemplate, AdCampaign, Affiliate, CountdownTimer, and browser-written Activity entries).
 *
 *   storeAdd(coll, accountId, data)            -> { id, ...data }
 *   storeSet(coll, accountId, id, data, opts)  ({ merge })
 *   storeUpdate(coll, accountId, id, patch)
 *   storeDelete(coll, accountId, id)
 *   storeWatch(coll, accountId, filters, onDocs, onError)   live list (SSE stream, src/lib/vpsRecords.js vpsWatch)
 */
import { vpsWritable } from "./vpsRecordsModel.js";
import { vpsAdd, vpsDelete, vpsSet, vpsUpdate, vpsWatch } from "./vpsRecords.js";

const writable = (coll) => {
  if (!vpsWritable(coll)) throw Object.assign(new Error(`${coll} can't be written this way on the VPS.`), { code: "unimplemented" });
};

export async function storeAdd(coll, accountId, data) {
  writable(coll);
  return vpsAdd(accountId, coll, data);
}

export async function storeSet(coll, accountId, id, data, { merge = false } = {}) {
  writable(coll);
  return vpsSet(accountId, coll, id, data, { merge });
}

export async function storeUpdate(coll, accountId, id, patch) {
  writable(coll);
  return vpsUpdate(accountId, coll, id, patch);
}

export async function storeDelete(coll, accountId, id) {
  writable(coll);
  return vpsDelete(accountId, coll, id);
}

/** Live list of the sub-account's documents matching equality `filters`. -> unsubscribe */
export function storeWatch(coll, accountId, filters, onDocs, onError = () => {}, { everyMs = 0 } = {}) {
  if (!accountId) return () => {};
  return vpsWatch(accountId, coll, filters || {}, onDocs, onError, { everyMs });
}
