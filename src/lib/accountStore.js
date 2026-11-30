/**
 * Writes and live lists of one sub-account's documents with the backend switch built in (the write-side companion of
 * src/lib/accountDocs.js): Firestore for a sub-account still on Firebase, the VPS API (src/lib/vpsRecords.js) for a
 * sub-account on the VPS, for the collections the VPS serves that way (account records such as Snippet, SnippetFolder,
 * SmsTemplate, AdCampaign, Affiliate, CountdownTimer, and browser-written Activity entries).
 *
 *   storeAdd(coll, accountId, data)            addDoc        -> { id, ...data }
 *   storeSet(coll, accountId, id, data, opts)  setDoc        ({ merge })
 *   storeUpdate(coll, accountId, id, patch)    updateDoc
 *   storeDelete(coll, accountId, id)           deleteDoc
 *   storeWatch(coll, accountId, filters, onDocs, onError)   onSnapshot(query(where sub_account_id ==, where k == v))
 */
import { addDoc, collection, deleteDoc, doc, onSnapshot, query, setDoc, updateDoc, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { vpsWritable } from "./vpsRecordsModel.js";
import { accountOnVps, vpsAdd, vpsDelete, vpsSet, vpsUpdate, vpsWatch } from "./vpsRecords.js";
import { servedByVps } from "./accountDocs.js";

const onVps = (coll, accountId) => accountOnVps(accountId) && vpsWritable(coll);

export async function storeAdd(coll, accountId, data) {
  if (onVps(coll, accountId)) return vpsAdd(accountId, coll, data);
  const ref = await addDoc(collection(db, coll), data);
  return { id: ref.id, ...data };
}

export async function storeSet(coll, accountId, id, data, { merge = false } = {}) {
  if (onVps(coll, accountId)) return vpsSet(accountId, coll, id, data, { merge });
  await setDoc(doc(db, coll, id), data, { merge });
  return { id, ...data };
}

export async function storeUpdate(coll, accountId, id, patch) {
  if (onVps(coll, accountId)) return vpsUpdate(accountId, coll, id, patch);
  await updateDoc(doc(db, coll, id), patch);
  return { id, ...patch };
}

export async function storeDelete(coll, accountId, id) {
  if (onVps(coll, accountId)) return vpsDelete(accountId, coll, id);
  await deleteDoc(doc(db, coll, id));
  return true;
}

/** Live list of the sub-account's documents matching equality `filters`. -> unsubscribe */
export function storeWatch(coll, accountId, filters, onDocs, onError = () => {}, { everyMs = 0 } = {}) {
  if (!accountId) return () => {};
  if (servedByVps(coll, accountId, filters || {})) return vpsWatch(accountId, coll, filters || {}, onDocs, onError, { everyMs });
  const conds = [where("sub_account_id", "==", accountId)];
  for (const [k, v] of Object.entries(filters || {})) if (v !== undefined && k !== "sub_account_id") conds.push(where(k, "==", v));
  return onSnapshot(query(collection(db, coll), ...conds), (snap) => onDocs(snap.docs.map((d) => ({ id: d.id, ...d.data() }))), onError);
}
