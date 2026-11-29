/**
 * The VPS API for contacts and companies (server/, PostgreSQL), used only for sub-accounts the feature flag moves
 * (contactsApiModel.contactsBackendFor). Same Firebase sign-in: every call sends the user's Firebase ID token.
 * Live updates: one Server-Sent-Events stream per sub-account (shared by every listener on the page); the stream
 * sends ids only and the listeners read the records again through the API.
 */
import { auth } from "@/lib/firebase";
import { apiError, apiUrl, contactsBackendFor, specToQuery } from "@/lib/contactsApiModel";
import { importListKey } from "@/lib/smartListFilter";

const env = import.meta.env || {};
const BASE = env.VITE_CRM_API_URL || "";

export const usesPostgres = (accountId) => contactsBackendFor(accountId, env) === "postgres";

async function request(method, path, { query, body } = {}) {
  const user = auth.currentUser;
  if (!user) throw apiError(401, { error: { message: "You must be signed in." } });
  const token = await user.getIdToken();
  const res = await fetch(apiUrl(BASE, path, query), {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw apiError(res.status, data);
  return data;
}

const acc = (accountId) => `/v1/accounts/${encodeURIComponent(accountId)}`;

/** One page of the Contacts list. -> { contacts, nextCursor, total?, unsupported } */
export async function pgContactsPage(accountId, spec, { cursor = null, pageSize = 20, withTotal = false } = {}) {
  const plan = specToQuery(spec, { importListKey });
  if (plan.none) return { contacts: [], nextCursor: null, total: 0, unsupported: [] };
  if (plan.ids) {
    const all = plan.ids;
    const start = cursor ? Number(cursor) : 0;
    const part = all.slice(start, start + pageSize);
    const found = await pgContactsByIds(accountId, part);
    return { contacts: part.map((id) => found.get(id)).filter(Boolean), nextCursor: start + pageSize < all.length ? String(start + pageSize) : null, total: all.length, unsupported: plan.unsupported };
  }
  const r = await request("GET", `${acc(accountId)}/contacts`, { query: { ...plan.query, limit: pageSize, cursor, total: withTotal ? "1" : "" } });
  return { ...r, unsupported: plan.unsupported };
}

export async function pgCountContacts(accountId, query = {}) {
  return (await request("GET", `${acc(accountId)}/contacts/count`, { query })).total;
}

export async function pgSearchContacts(accountId, term, { max = 20 } = {}) {
  return (await request("GET", `${acc(accountId)}/contacts/search`, { query: { q: term, limit: max } })).contacts || [];
}

/** -> Map(id -> contact) */
export async function pgContactsByIds(accountId, ids) {
  const out = new Map();
  const list = [...new Set((ids || []).filter(Boolean))];
  for (let i = 0; i < list.length; i += 1000) {
    const r = await request("POST", `${acc(accountId)}/contacts/lookup`, { body: { ids: list.slice(i, i + 1000) } });
    for (const c of r.contacts || []) out.set(c.id, c);
  }
  return out;
}

/** The contact, or null when it is not there (or not visible to this person). */
export async function pgGetContact(accountId, id) {
  try {
    return (await request("GET", `${acc(accountId)}/contacts/${encodeURIComponent(id)}`)).contact;
  } catch (err) {
    if (err.status === 404) return null;
    throw err;
  }
}

/** Every company of the sub-account (the Companies tab lists them all), at most `max`. */
export async function pgListCompanies(accountId, { max = 5000 } = {}) {
  const out = [];
  let cursor = null;
  do {
    const r = await request("GET", `${acc(accountId)}/companies`, { query: { limit: 200, cursor } });
    out.push(...(r.companies || []));
    cursor = r.nextCursor;
  } while (cursor && out.length < max);
  return out;
}

/* ---- live updates ---------------------------------------------------------------------------------------------- */

const streams = new Map(); // accountId -> { listeners: Set, es, lastId, retry, timer }

function openStream(accountId, s) {
  request("POST", "/v1/stream-tickets", { body: { accountId } })
    .then(({ ticket }) => {
      if (!streams.has(accountId)) return;
      const es = new EventSource(apiUrl(BASE, `${acc(accountId)}/stream`, { ticket, last_event_id: s.lastId }));
      s.es = es;
      const fire = (ev) => s.listeners.forEach((fn) => { try { fn(ev); } catch (e) { console.warn("Contact stream listener:", e); } });
      es.addEventListener("change", (e) => {
        s.lastId = e.lastEventId || s.lastId;
        s.retry = 1000;
        fire(JSON.parse(e.data));
      });
      es.addEventListener("resync", () => fire({ type: "resync" }));
      es.onerror = () => {
        // The ticket in the URL is good for a minute: reconnect with a new one (and the last event id) instead.
        es.close();
        if (!streams.has(accountId)) return;
        s.timer = setTimeout(() => openStream(accountId, s), s.retry);
        s.retry = Math.min(s.retry * 2, 30000);
      };
    })
    .catch(() => {
      if (!streams.has(accountId)) return;
      s.timer = setTimeout(() => openStream(accountId, s), s.retry);
      s.retry = Math.min(s.retry * 2, 30000);
    });
}

/** fn({ type: "change", topic, entity_type, entity_id, changed } | { type: "resync" }) -> unsubscribe */
export function subscribeAccount(accountId, fn) {
  let s = streams.get(accountId);
  if (!s) {
    s = { listeners: new Set(), es: null, lastId: "", retry: 1000, timer: null };
    streams.set(accountId, s);
    openStream(accountId, s);
  }
  s.listeners.add(fn);
  return () => {
    s.listeners.delete(fn);
    if (!s.listeners.size) {
      streams.delete(accountId);
      clearTimeout(s.timer);
      s.es?.close();
    }
  };
}

/** Like onSnapshot(doc(db, "Contact", id)): onData(contact) now and after every change. -> unsubscribe */
export function watchContact(accountId, id, onData, onError = () => {}) {
  let live = true;
  const load = () => pgGetContact(accountId, id).then((c) => { if (live && c) onData(c); }).catch((err) => live && onError(err));
  load();
  const off = subscribeAccount(accountId, (ev) => {
    if (ev.type === "resync" || (ev.entity_type === "contact" && ev.entity_id === id)) load();
  });
  return () => { live = false; off(); };
}
