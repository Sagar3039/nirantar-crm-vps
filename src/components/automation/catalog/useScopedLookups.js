import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { collection, doc, getDoc, getDocs, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { payHub } from "@/lib/billingApi";

/**
 * Small sub-account lists the newer trigger fields and conditions need that useWorkflowLookups does not load yet
 * (calendars, smart lists, membership offers, products, custom field types, a form's questions). Loaded on first use,
 * cached per sub-account for the session, always scoped to the sub-account in the URL.
 */
const cache = new Map();

function cached(key, load) {
  if (!cache.has(key)) cache.set(key, load().catch((err) => { cache.delete(key); console.warn(`[workflow] could not load ${key}:`, err?.message); return []; }));
  return cache.get(key);
}

const scoped = (coll, accountId) => getDocs(query(collection(db, coll), where("sub_account_id", "==", accountId))).then((s) => s.docs.map((d) => ({ id: d.id, ...d.data() })));

const LOADERS = {
  calendars: (accountId) => scoped("BookingCalendar", accountId).then((list) => list.filter((c) => !c.deleted_at).map((c) => ({ id: c.id, name: c.name || c.title || "Calendar" }))),
  smartLists: (accountId) => scoped("SmartList", accountId).then((list) => list.map((l) => ({ id: l.id, name: l.name || "Smart list" }))),
  offers: (accountId) => scoped("Offer", accountId).then((list) => list.filter((o) => o.status !== "archived").map((o) => ({ id: o.id, name: o.name || "Offer" }))),
  workflows: (accountId) => scoped("Automation", accountId).then((list) => list.filter((w) => !w.deleted_at).map((w) => ({ id: w.id, name: w.name || "Untitled workflow" }))),
  // Contact custom fields with their type (text / number / date), for typed conditions and date fields.
  customFieldTypes: (accountId) => scoped("CustomField", accountId).then((list) => list
    .filter((f) => (f.object_type || "Contact") === "Contact")
    .map((f) => {
      const t = String(f.field_type || f.type || f.data_type || "").toLowerCase();
      return { id: f.id, name: f.field_name || f.name || f.id, type: t.includes("date") ? "date" : t === "number" || t.includes("monetary") || t.includes("numeric") ? "number" : "text" };
    })),
  // Payments products are server-only: listed through the Payments callable.
  products: (accountId) => payHub(accountId, "list", { type: "product" }).then((r) => (r?.items || []).map((p) => ({ id: p.id, name: p.name || "Product", recurring: p.interval && p.interval !== "one_time" }))),
};

/** One list for the sub-account in the URL: { items, loading }. `enabled: false` skips loading. */
export function useScopedList(kind, { enabled = true } = {}) {
  const { accountId } = useParams();
  const [state, setState] = useState({ items: [], loading: Boolean(enabled && accountId) });
  useEffect(() => {
    if (!enabled || !accountId || !LOADERS[kind]) { setState({ items: [], loading: false }); return undefined; }
    let alive = true;
    cached(`${kind}|${accountId}`, () => LOADERS[kind](accountId)).then((items) => { if (alive) setState({ items, loading: false }); });
    return () => { alive = false; };
  }, [kind, accountId, enabled]);
  return state;
}

/** The questions of one form of this sub-account: [{ id, label, type, options }] (form steps flattened). */
export function useFormQuestions(formId) {
  const { accountId } = useParams();
  const [state, setState] = useState({ items: [], loading: Boolean(formId) });
  useEffect(() => {
    if (!formId || !accountId) { setState({ items: [], loading: false }); return undefined; }
    let alive = true;
    cached(`form|${accountId}|${formId}`, async () => {
      const snap = await getDoc(doc(db, "Form", formId));
      const form = snap.exists() ? snap.data() : null;
      if (!form || form.sub_account_id !== accountId) return [];
      const fields = [...(Array.isArray(form.steps) ? form.steps.flatMap((st) => (Array.isArray(st?.fields) ? st.fields : [])) : []), ...(Array.isArray(form.fields) ? form.fields : [])];
      return fields.filter((f) => f && f.id && !["heading", "paragraph", "divider", "html"].includes(f.type)).map((f) => ({ id: f.id, label: f.label || f.name || f.id, type: f.type || "text", options: Array.isArray(f.options) ? f.options.map(String) : [] }));
    }).then((items) => { if (alive) setState({ items, loading: false }); });
    return () => { alive = false; };
  }, [formId, accountId]);
  return state;
}
