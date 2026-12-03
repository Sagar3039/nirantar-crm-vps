/**
 * Account-scoped records on the VPS API for the collections that have no module client of their own (rules in
 * src/lib/vpsRecordsModel.js, server in server/src/records/). Used by src/lib/firestoreCrud.js, src/lib/accountDocs.js,
 * src/lib/accountStore.js, src/lib/tenantScope.js and pages. Firebase-zero: every sub-account is on the VPS and nothing
 * here touches Firestore (field sentinels: src/lib/fieldValues.js).
 */
import { auth } from "@/lib/firebase";
import { resolveFieldValue, sentinelKind as kindOf } from "./fieldValues.js";
import { apiError, apiUrl } from "@/lib/contactsApiModel";
import { subscribeAccount } from "@/lib/contactsApi";
import { accountBackend } from "./backendFlagsModel.js";
import { backendEnv } from "./backendEnv.js";
import {
  accountIdFromPath, eventConcerns, isRecordCollection, listRequest, matchesFilters, toVpsPatch, vpsReadable, vpsWritable,
} from "./vpsRecordsModel.js";

const enc = encodeURIComponent;
const acc = (a) => `/v1/accounts/${enc(a)}`;

/** Is this sub-account served by the VPS (PostgreSQL)? One answer for every module. */
export const accountOnVps = (accountId) => Boolean(accountId) && accountBackend(accountId, backendEnv) === "postgres";

/** The sub-account of the page being shown (/account/:id/...), or null. */
export const routeAccountId = () => (typeof window !== "undefined" ? accountIdFromPath(window.location.pathname) : null);

/**
 * The sub-account a read / write of `coll` goes to the VPS for, or null (Firestore): `hint` (the document's or the
 * filter's sub_account_id) first, else the page's sub-account.
 */
export function vpsAccountFor(coll, hint = null, { write = false, filters = null } = {}) {
  const accountId = hint || routeAccountId();
  if (!accountOnVps(accountId)) return null;
  if (write) return vpsWritable(coll) ? accountId : null;
  if (!vpsReadable(coll)) return null;
  return filters && !listRequest(accountId, coll, filters) ? null : accountId;
}

export async function vpsRequest(method, path, { query, body } = {}) {
  const user = auth.currentUser;
  if (!user) throw apiError(401, { error: { message: "You must be signed in." } });
  const token = await user.getIdToken();
  const res = await fetch(apiUrl(backendEnv.VITE_CRM_API_URL || "", path, query), {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw apiError(res.status, data);
  return data;
}

/** Which sentinel `v` is ("deleteField", "serverTimestamp", "arrayUnion", ...), or null for a plain value. */
export const sentinelKind = kindOf;
const ARRAY_OR_NUMBER = ["arrayUnion", "arrayRemove", "increment"];
/** arrayUnion / arrayRemove / increment applied to the stored values (`current`); other values unchanged. */
const resolveAll = (data, current) => Object.fromEntries(Object.entries(data).map(([k, v]) => [k, ARRAY_OR_NUMBER.includes(sentinelKind(v)) ? resolveFieldValue(v, current?.[k]) : v]));
const needsCurrent = (data) => Object.entries(data || {}).some(([k, v]) => k.includes(".") || ARRAY_OR_NUMBER.includes(sentinelKind(v)));

/** Every document of `coll` in the sub-account matching the equality `filters` (Firestore `where ==` semantics). */
export async function vpsList(accountId, coll, filters = {}) {
  const r = listRequest(accountId, coll, filters);
  if (!r) throw Object.assign(new Error(`${coll} can't be read this way on the VPS.`), { code: "unimplemented" });
  const data = await vpsRequest("GET", r.path, { query: r.query });
  const rows = Array.isArray(data[r.key]) ? data[r.key] : [];
  return rows.filter((d) => matchesFilters(d, filters));
}

export async function vpsGet(accountId, coll, id) {
  if (isRecordCollection(coll)) {
    try {
      return (await vpsRequest("GET", `${acc(accountId)}/records/${enc(coll)}/${enc(id)}`)).record;
    } catch (err) {
      if (err.code === "not-found") return null;
      throw err;
    }
  }
  const rows = await vpsList(accountId, coll, {});
  return rows.find((d) => d.id === id) || null;
}

const base = (accountId, coll) => (coll === "Activity" ? `${acc(accountId)}/activities` : `${acc(accountId)}/records/${enc(coll)}`);
const one = (coll, data) => (coll === "Activity" ? data.activity : data.record);
const clean = (data) => Object.fromEntries(Object.entries(data || {}).filter(([, v]) => v !== undefined));

/** addDoc: -> the stored document ({ id, ...doc }). */
export async function vpsAdd(accountId, coll, data, { id = null } = {}) {
  const { patch } = toVpsPatch(resolveAll(clean(data), null), { kind: sentinelKind });
  const body = coll === "Activity" ? { activity: patch, ...(id ? { id } : {}) } : { record: patch, ...(id ? { id } : {}) };
  return one(coll, await vpsRequest("POST", base(accountId, coll), { body }));
}

/** updateDoc (deleteField() / serverTimestamp() understood; dotted paths merged into the stored value). */
export async function vpsUpdate(accountId, coll, id, update) {
  const current = needsCurrent(update) ? await vpsGet(accountId, coll, id) : null;
  const { patch, remove } = toVpsPatch(resolveAll(clean(update), current), { kind: sentinelKind, current });
  return one(coll, await vpsRequest("PATCH", `${base(accountId, coll)}/${enc(id)}`, { body: { patch, remove } }));
}

/** setDoc (whole document; `merge` = updateDoc). */
export async function vpsSet(accountId, coll, id, data, { merge = false } = {}) {
  if (merge) {
    const existing = await vpsGet(accountId, coll, id);
    if (existing) return vpsUpdate(accountId, coll, id, data);
  }
  if (coll === "Activity") return vpsAdd(accountId, coll, data, { id });
  const { patch } = toVpsPatch(resolveAll(clean(data), null), { kind: sentinelKind });
  const r = await vpsRequest("POST", `${base(accountId, coll)}/batch`, { body: { ops: [{ op: "set", id, data: patch }] } });
  return r.records?.[0] || { id, ...patch };
}

export async function vpsDelete(accountId, coll, id) {
  try {
    await vpsRequest("DELETE", `${base(accountId, coll)}/${enc(id)}`);
  } catch (err) {
    if (err.code !== "not-found") throw err; // Firestore deleteDoc of a missing document succeeds too
  }
  return true;
}

/** writeBatch of one records collection: [{ op: "set" | "update" | "delete", id, data }] -> stored documents. */
export async function vpsBatch(accountId, coll, ops) {
  const body = {
    ops: ops.map((o) => {
      if (o.op === "delete") return { op: "delete", id: o.id };
      const { patch, remove } = toVpsPatch(resolveAll(clean(o.data), null), { kind: sentinelKind });
      return { op: o.op, id: o.id, data: patch, ...(remove.length ? { remove } : {}) };
    }),
  };
  return (await vpsRequest("POST", `${base(accountId, coll)}/batch`, { body })).records || [];
}

/**
 * onSnapshot(query(collection(db, coll), where ==...)) for a VPS sub-account: onData(docs) now and after every change
 * the SSE stream reports for that collection (records, activities, ...); `everyMs` polls as well for collections whose
 * table writes no outbox rows. -> unsubscribe
 */
export function vpsWatch(accountId, coll, filters, onData, onError = () => {}, { everyMs = 0 } = {}) {
  let live = true;
  let pending = null;
  const load = () => vpsList(accountId, coll, filters).then((docs) => { if (live) onData(docs); }).catch((err) => { if (live) onError(err); });
  load();
  const off = subscribeAccount(accountId, (ev) => {
    if (!eventConcerns(ev, coll)) return;
    clearTimeout(pending);
    pending = setTimeout(load, 300);
  });
  const timer = everyMs ? setInterval(load, everyMs) : null;
  return () => { live = false; clearTimeout(pending); if (timer) clearInterval(timer); off(); };
}
