/**
 * Firestore + callable plumbing for the Documents & Contracts screens: live lists (Document, DocumentTemplate,
 * DocumentEvent), the sub-account's agency / currency, contact names, draft writes, the backend callables
 * (documentSend / documentVoid / documentRemind / documentSigningLink) and PDF download.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  collection, query, where, onSnapshot, doc, getDoc, getDocs, addDoc, updateDoc, deleteDoc, setDoc,
} from "firebase/firestore";
import { db, functions } from "@/lib/firebase";
import { httpsCallable } from "@/lib/callable";
import { currencyFor } from "@/lib/pipelineOps";
import { isSignDocument, flattenFieldValues, sortEvents } from "./manageModel";
import { starterTemplateDocs } from "./starterTemplates";
import { loadPdfExporter } from "./external";
import { decodeRecord, toStoredBlocks } from "../documentModel";
import { appsBackendFor, DOCUMENT_ENTITY_TYPES, documentPatch } from "@/lib/appsApiModel";
import { pgContactsByIds } from "@/lib/contactsApi";
import { appsRequest } from "@/lib/appsApi";
import { subscribeAccount } from "@/lib/contactsApi";
import { backendEnv } from "@/lib/backendEnv";

/* ---- VITE_DOCUMENTS_BACKEND=postgres: the same hooks over the VPS API, refreshed by the live-update stream ---- */
const onPg = (accountId) => appsBackendFor("documents", accountId, backendEnv) === "postgres";

/** GET `path` -> pick(data); re-read whenever a documents record of the sub-account changes. -> { value, loading, error, retry } */
function usePgRead(accountId, path, pick, enabled) {
  const [state, setState] = useState({ value: null, loading: true, error: null });
  const [nonce, setNonce] = useState(0);
  const pickRef = useRef(pick);
  pickRef.current = pick;
  useEffect(() => {
    if (!enabled || !accountId || !path) return undefined;
    let live = true;
    const load = () => appsRequest("GET", path)
      .then((d) => { if (live) setState({ value: pickRef.current(d), loading: false, error: null }); })
      .catch((err) => { if (live) setState({ value: null, loading: false, error: err?.code === "permission-denied" ? "denied" : err?.code === "not-found" ? "missing" : "error" }); });
    setState((st) => ({ ...st, loading: true, error: null }));
    load();
    const off = subscribeAccount(accountId, (ev) => { if (ev?.type === "resync" || DOCUMENT_ENTITY_TYPES.has(ev?.entity_type)) load(); });
    return () => { live = false; off(); };
  }, [accountId, path, enabled, nonce]);
  const retry = useCallback(() => setNonce((n) => n + 1), []);
  return { ...state, retry };
}

const docsOf = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));

/* ------------------------------------------------------------------ live lists ------------------------------------------------------------------ */

/**
 * Live e-signature documents of a sub-account (optionally one contact's). Uploaded contact files share the Document
 * collection and are left out. -> { docs, loading, error }
 */
export function useLiveDocuments(accountId, { contactId = null, enabled = true } = {}) {
  const pg = onPg(accountId);
  const pgState = usePgRead(accountId, `/v1/accounts/${accountId}/documents${contactId ? `?contact_id=${encodeURIComponent(contactId)}` : ""}`, (d) => (d.documents || []).map(decodeRecord), pg && enabled);
  const fs = useLiveDocumentsFirestore(accountId, { contactId, enabled: enabled && !pg });
  if (!pg) return fs;
  return { docs: pgState.value || [], loading: enabled ? pgState.loading : false, error: pgState.error, retry: pgState.retry };
}

function useLiveDocumentsFirestore(accountId, { contactId = null, enabled = true } = {}) {
  const [state, setState] = useState({ docs: [], loading: true, error: null });
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    if (!accountId || !enabled) { setState({ docs: [], loading: false, error: null }); return undefined; }
    setState((s) => ({ ...s, loading: true, error: null }));
    const conds = [where("sub_account_id", "==", accountId)];
    if (contactId) conds.push(where("contact_id", "==", contactId));
    return onSnapshot(
      query(collection(db, "Document"), ...conds),
      (snap) => setState({ docs: docsOf(snap).filter(isSignDocument).map(decodeRecord), loading: false, error: null }),
      (err) => {
        console.error("Documents listener failed:", err);
        setState({ docs: [], loading: false, error: err?.code === "permission-denied" ? "denied" : "error" });
      }
    );
  }, [accountId, contactId, enabled, nonce]);
  const retry = useCallback(() => setNonce((n) => n + 1), []);
  return { ...state, retry };
}

/** Live templates (soft-deleted ones included, so callers can tell "never had any" from "deleted them all"). */
export function useLiveTemplates(accountId, { enabled = true } = {}) {
  const pg = onPg(accountId);
  const pgState = usePgRead(accountId, `/v1/accounts/${accountId}/document-templates`, (d) => (d.templates || []).map(decodeRecord), pg && enabled);
  const fs = useLiveTemplatesFirestore(accountId, { enabled: enabled && !pg });
  if (!pg) return fs;
  return { templates: pgState.value || [], loading: enabled ? pgState.loading : false, error: pgState.error, retry: pgState.retry };
}

function useLiveTemplatesFirestore(accountId, { enabled = true } = {}) {
  const [state, setState] = useState({ templates: [], loading: true, error: null });
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    if (!accountId || !enabled) { setState({ templates: [], loading: false, error: null }); return undefined; }
    setState((s) => ({ ...s, loading: true, error: null }));
    return onSnapshot(
      query(collection(db, "DocumentTemplate"), where("sub_account_id", "==", accountId)),
      (snap) => setState({ templates: docsOf(snap).map(decodeRecord), loading: false, error: null }),
      (err) => {
        console.error("Templates listener failed:", err);
        setState({ templates: [], loading: false, error: err?.code === "permission-denied" ? "denied" : "error" });
      }
    );
  }, [accountId, enabled, nonce]);
  const retry = useCallback(() => setNonce((n) => n + 1), []);
  return { ...state, retry };
}

/** Live audit trail of one document, newest first. -> { events, loading, error } */
export function useDocumentEvents(accountId, documentId) {
  const pg = onPg(accountId);
  const pgState = usePgRead(accountId, documentId ? `/v1/accounts/${accountId}/documents/${documentId}/events` : null, (d) => sortEvents(d.events || []), pg);
  const fs = useDocumentEventsFirestore(pg ? null : accountId, documentId);
  if (!pg) return fs;
  return { events: pgState.value || [], loading: pgState.loading, error: pgState.error ? "error" : null };
}

function useDocumentEventsFirestore(accountId, documentId) {
  const [state, setState] = useState({ events: [], loading: true, error: null });
  useEffect(() => {
    if (!accountId || !documentId) { setState({ events: [], loading: false, error: null }); return undefined; }
    setState({ events: [], loading: true, error: null });
    return onSnapshot(
      query(collection(db, "DocumentEvent"), where("sub_account_id", "==", accountId), where("document_id", "==", documentId)),
      (snap) => setState({ events: sortEvents(docsOf(snap)), loading: false, error: null }),
      (err) => {
        console.warn("Document activity listener failed:", err?.code || err);
        setState({ events: [], loading: false, error: "error" });
      }
    );
  }, [accountId, documentId]);
  return state;
}

/** Live single Document / DocumentTemplate. -> { data, state: "loading" | "ready" | "missing" | "denied" | "error" } */
export function useLiveRecord(coll, id, accountId) {
  const pg = onPg(accountId);
  const path = !pg || !id ? null : coll === "Document" ? `/v1/accounts/${accountId}/documents/${id}` : `/v1/accounts/${accountId}/document-templates`;
  const pgState = usePgRead(accountId, path, (d) => (coll === "Document" ? decodeRecord(d.document) : (() => { const t = (d.templates || []).find((x) => x.id === id); return t ? decodeRecord(t) : null; })()), pg && Boolean(id));
  const fs = useLiveRecordFirestore(pg ? null : coll, id, accountId);
  if (!pg) return fs;
  if (pgState.loading) return { data: null, state: "loading" };
  if (pgState.error) return { data: null, state: pgState.error === "denied" ? "denied" : pgState.error === "missing" ? "missing" : "error" };
  return pgState.value ? { data: pgState.value, state: "ready" } : { data: null, state: "missing" };
}

function useLiveRecordFirestore(coll, id, accountId) {
  const [st, setSt] = useState({ data: null, state: "loading" });
  useEffect(() => {
    if (!coll || !id || !accountId) { setSt({ data: null, state: "missing" }); return undefined; }
    setSt({ data: null, state: "loading" });
    return onSnapshot(
      doc(db, coll, id),
      (snap) => {
        if (!snap.exists() || snap.data().sub_account_id !== accountId) setSt({ data: null, state: "missing" });
        else setSt({ data: decodeRecord({ id: snap.id, ...snap.data() }), state: "ready" });
      },
      (err) => {
        console.error(`${coll} listener failed:`, err);
        setSt({ data: null, state: err?.code === "permission-denied" ? "denied" : "error" });
      }
    );
  }, [coll, id, accountId]);
  return st;
}

/* ------------------------------------------------------------------ sub-account + contacts ------------------------------------------------------------------ */

const subAccountCache = new Map();

/** { agencyId, currency, name, ready } of the sub-account (agency_id is stamped on every new draft / template). */
export function useSubAccountInfo(accountId) {
  const [info, setInfo] = useState(() => subAccountCache.get(accountId) || { agencyId: null, currency: "USD", name: "", ready: false });
  useEffect(() => {
    if (!accountId) return undefined;
    const hit = subAccountCache.get(accountId);
    if (hit) { setInfo(hit); return undefined; }
    let cancelled = false;
    getDoc(doc(db, "SubAccount", accountId))
      .then((snap) => {
        const d = snap.exists() ? snap.data() : {};
        const next = { agencyId: d.agency_id || null, currency: currencyFor(d), name: d.name || "", ready: true };
        subAccountCache.set(accountId, next);
        if (!cancelled) setInfo(next);
      })
      .catch((err) => {
        console.warn("Could not load the sub-account (currency falls back to USD):", err?.code || err);
        if (!cancelled) setInfo({ agencyId: null, currency: "USD", name: "", ready: true });
      });
    return () => { cancelled = true; };
  }, [accountId]);
  return info;
}

const contactCache = new Map(); // `${accountId}/${id}` -> contact | null

/** Contacts by id for the given ids (cached per session): { [id]: contact }. Missing / unreadable ones are skipped. */
export function useContactsById(accountId, ids) {
  const key = useMemo(() => [...new Set((ids || []).filter(Boolean))].sort().join(","), [ids]);
  const [map, setMap] = useState({});
  const seq = useRef(0);
  useEffect(() => {
    const mine = ++seq.current;
    if (!accountId || !key) { setMap({}); return undefined; }
    const list = key.split(",");
    const known = () => {
      const out = {};
      for (const id of list) {
        const c = contactCache.get(`${accountId}/${id}`);
        if (c) out[id] = c;
      }
      return out;
    };
    setMap(known());
    const missing = list.filter((id) => !contactCache.has(`${accountId}/${id}`));
    if (!missing.length) return undefined;
    // a sub-account on the VPS: the contacts API (one lookup), never Firestore
    if (onPg(accountId)) {
      pgContactsByIds(accountId, missing)
        .then((found) => { for (const id of missing) contactCache.set(`${accountId}/${id}`, found.get(id) || null); })
        .catch(() => { for (const id of missing) contactCache.set(`${accountId}/${id}`, null); })
        .then(() => { if (mine === seq.current) setMap(known()); });
      return undefined;
    }
    Promise.all(missing.map((id) =>
      getDoc(doc(db, "Contact", id))
        .then((snap) => contactCache.set(`${accountId}/${id}`, snap.exists() && snap.data().sub_account_id === accountId ? { id, ...snap.data() } : null))
        .catch(() => contactCache.set(`${accountId}/${id}`, null))
    )).then(() => { if (mine === seq.current) setMap(known()); });
    return undefined;
  }, [accountId, key]);
  return map;
}

/** Remember a contact picked in this session so names show at once. */
export function rememberContactName(accountId, contact) {
  if (accountId && contact?.id) contactCache.set(`${accountId}/${contact.id}`, contact);
}

/* ------------------------------------------------------------------ writes ------------------------------------------------------------------ */

/** Blocks are stored with table rows as { cells } (Firestore rejects nested arrays). */
const stored = (data) => (data && Array.isArray(data.blocks) ? { ...data, blocks: toStoredBlocks(data.blocks) } : data);

// On the VPS the sub-account comes from the record (data.sub_account_id) or the caller (accountId argument).
const accOf = (data, accountId) => accountId || data?.sub_account_id || null;

export async function createDocument(data) {
  const acc = accOf(data);
  if (onPg(acc)) return (await appsRequest("POST", `/v1/accounts/${acc}/documents`, documentPatch(stored(data)))).id;
  const ref = await addDoc(collection(db, "Document"), stored(data));
  return ref.id;
}

export const updateDocument = (id, patch, accountId = null) => (onPg(accOf(patch, accountId))
  ? appsRequest("PATCH", `/v1/accounts/${accOf(patch, accountId)}/documents/${id}`, documentPatch(stored(patch)))
  : updateDoc(doc(db, "Document", id), stored(patch)));
export const deleteDocumentRecord = (id, accountId = null) => (onPg(accountId)
  ? appsRequest("DELETE", `/v1/accounts/${accountId}/documents/${id}`)
  : deleteDoc(doc(db, "Document", id)));

export async function createTemplate(data) {
  const acc = accOf(data);
  if (onPg(acc)) return (await appsRequest("POST", `/v1/accounts/${acc}/document-templates`, documentPatch(stored(data)))).id;
  const ref = await addDoc(collection(db, "DocumentTemplate"), stored(data));
  return ref.id;
}

export const updateTemplate = (id, patch, accountId = null) => (onPg(accOf(patch, accountId))
  ? appsRequest("PATCH", `/v1/accounts/${accOf(patch, accountId)}/document-templates/${id}`, documentPatch(stored(patch)))
  : updateDoc(doc(db, "DocumentTemplate", id), stored(patch)));

/** Templates are soft-deleted (deleted_at), so the starter templates are not seeded again afterwards. */
export const softDeleteTemplate = (id, accountId = null) => {
  const patch = { deleted_at: new Date().toISOString(), updated_at: new Date().toISOString() };
  return onPg(accountId) ? appsRequest("PATCH", `/v1/accounts/${accountId}/document-templates/${id}`, patch) : updateDoc(doc(db, "DocumentTemplate", id), patch);
};

const seeding = new Set();

/** Writes the three starter templates (fixed ids, so racing tabs write the same docs). Resolves the number written. */
export async function seedStarterTemplates({ accountId, agencyId, uid, currency }) {
  if (!accountId || seeding.has(accountId)) return 0;
  seeding.add(accountId);
  try {
    const docs = starterTemplateDocs({ accountId, agencyId, uid, currency });
    if (onPg(accountId)) await Promise.all(docs.map(({ id, data }) => appsRequest("POST", `/v1/accounts/${accountId}/document-templates`, { ...documentPatch(stored(data)), id })));
    else await Promise.all(docs.map(({ id, data }) => setDoc(doc(db, "DocumentTemplate", id), stored(data))));
    return docs.length;
  } finally {
    seeding.delete(accountId);
  }
}

/* ------------------------------------------------------------------ callables ------------------------------------------------------------------ */

async function call(name, data) {
  const res = await httpsCallable(functions, name)(data);
  return res?.data;
}

/** -> { status, sent } */
export const sendDocument = ({ accountId, documentId }) => call("documentSend", { accountId, documentId, origin: window.location.origin });
/** -> { status } */
export const voidDocument = ({ accountId, documentId, reason }) => call("documentVoid", { accountId, documentId, reason });
/** -> { reminded } (everyone who still has to sign, or one recipient) */
export const remindDocument = ({ accountId, documentId, recipientId }) => call("documentRemind", { accountId, documentId, ...(recipientId ? { recipientId } : {}) });
/** -> { url } (rotates that recipient's signing token) */
export const signingLink = ({ accountId, documentId, recipientId }) => call("documentSigningLink", { accountId, documentId, recipientId, origin: window.location.origin });

/** A friendly message for a failed callable / write. */
export function errorMessage(err, fallback = "Something went wrong. Please try again.") {
  const code = String(err?.code || "").replace(/^functions\//, "");
  if (code === "permission-denied") return "You don't have permission to do that here.";
  if (code === "not-found") return err?.message && !/^not[ -_]?found$/i.test(err.message) ? err.message : "That isn't available yet. Ask your admin to finish setting up Documents.";
  if (code === "unavailable") return "You seem to be offline. Check your connection and try again.";
  if (code === "failed-precondition" || code === "invalid-argument" || code === "resource-exhausted") return err?.message || fallback;
  return err?.message && code !== "internal" ? err.message : fallback;
}

/**
 * Copies a recipient's signing link. The clipboard write starts inside the click (Safari drops clipboard access after
 * an await), with the link resolved later; when copying is blocked the link is returned so it can be shown instead.
 * Resolves { url, copied }.
 */
export async function copySigningLink({ accountId, documentId, recipientId }) {
  const pending = signingLink({ accountId, documentId, recipientId }).then((r) => {
    if (!r?.url) throw new Error("No link came back. Please try again.");
    return r.url;
  });
  try {
    if (typeof window !== "undefined" && window.ClipboardItem && navigator.clipboard?.write) {
      const item = new window.ClipboardItem({ "text/plain": pending.then((url) => new Blob([url], { type: "text/plain" })) });
      await navigator.clipboard.write([item]);
      return { url: await pending, copied: true };
    }
  } catch {
    /* fall through to writeText */
  }
  const url = await pending;
  try {
    await navigator.clipboard.writeText(url);
    return { url, copied: true };
  } catch {
    return { url, copied: false };
  }
}

/** One-time read of a document's events (for the PDF's audit page). */
export async function fetchDocumentEvents(accountId, documentId) {
  if (onPg(accountId)) return appsRequest("GET", `/v1/accounts/${accountId}/documents/${documentId}/events`).then((d) => sortEvents(d.events || []).reverse()).catch(() => []);
  try {
    const snap = await getDocs(query(collection(db, "DocumentEvent"), where("sub_account_id", "==", accountId), where("document_id", "==", documentId)));
    return sortEvents(docsOf(snap)).reverse();
  } catch {
    return [];
  }
}

/** Builds and downloads the PDF (signed values + audit trail when there are any). */
export async function downloadDocumentPdf(accountId, d) {
  const [exportDocumentPdf, events] = await Promise.all([loadPdfExporter(), d.status && d.status !== "draft" ? fetchDocumentEvents(accountId, d.id) : []]);
  await exportDocumentPdf(d, { values: flattenFieldValues(d.field_values), events });
}

/**
 * First visit: when the sub-account has never had a template (soft-deleted ones count) and this person may write
 * templates, the three starter templates are added once.
 */
export function useStarterTemplates({ accountId, templatesState, canEdit, info, uid }) {
  const tried = useRef(new Set());
  const { loading, error, templates } = templatesState;
  useEffect(() => {
    if (!accountId || !canEdit || !info?.ready || loading || error || templates.length) return;
    if (tried.current.has(accountId)) return;
    tried.current.add(accountId);
    seedStarterTemplates({ accountId, agencyId: info.agencyId, uid, currency: info.currency })
      .catch((err) => console.warn("Starter templates could not be added:", err?.code || err));
  }, [accountId, canEdit, info?.ready, info?.agencyId, info?.currency, uid, loading, error, templates.length]);
}
