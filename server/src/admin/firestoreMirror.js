/**
 * Reads of the Firestore copy of a sub-account WITH THE CALLER'S OWN Firebase ID token (Firestore REST API): the same
 * read the browser could make, checked by firestore.rules. No service account, no credentials of our own, never a
 * write (DECISIONS.md #8). Used by createSubAccount to adopt the id of the Firestore copy ("mirror") that the
 * Firebase createSubAccount callable created, and by the off-VPS safety net (adoption of a sub-account somebody still
 * created on Firebase).
 *
 *   createFirestoreMirror({ projectId, fetch? }) -> { enabled, getDoc(idToken, collection, id), getSubAccount(idToken, id), hasDocs(idToken, collection, id) }
 *   fromFirestoreValue(v) / fromFirestoreFields(fields)   Firestore REST value -> plain JS
 */
const BASE = "https://firestore.googleapis.com/v1";

export function fromFirestoreValue(v) {
  if (!v || typeof v !== "object") return null;
  if ("nullValue" in v) return null;
  if ("stringValue" in v) return v.stringValue;
  if ("booleanValue" in v) return Boolean(v.booleanValue);
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return Number(v.doubleValue);
  if ("timestampValue" in v) return v.timestampValue;
  if ("referenceValue" in v) return v.referenceValue;
  if ("geoPointValue" in v) return v.geoPointValue;
  if ("bytesValue" in v) return v.bytesValue;
  if ("arrayValue" in v) return (v.arrayValue?.values || []).map(fromFirestoreValue);
  if ("mapValue" in v) return fromFirestoreFields(v.mapValue?.fields || {});
  return null;
}

export function fromFirestoreFields(fields = {}) {
  const out = {};
  for (const [k, v] of Object.entries(fields || {})) out[k] = fromFirestoreValue(v);
  return out;
}

export class MirrorError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code; // "not-found" | "permission-denied" | "unavailable"
  }
}

export function createFirestoreMirror({ projectId, fetch: doFetch = globalThis.fetch, timeoutMs = 8000 } = {}) {
  const root = `${BASE}/projects/${encodeURIComponent(projectId || "")}/databases/(default)/documents`;
  async function request(url, idToken, init = {}) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await doFetch(url, { ...init, headers: { authorization: `Bearer ${idToken}`, "content-type": "application/json", ...(init.headers || {}) }, signal: ctrl.signal });
      if (res.status === 404) throw new MirrorError("not-found", "The Firebase copy of this sub-account does not exist.");
      if (res.status === 401 || res.status === 403) throw new MirrorError("permission-denied", "You cannot read the Firebase copy of this sub-account.");
      if (!res.ok) throw new MirrorError("unavailable", `Firebase answered ${res.status}.`);
      return await res.json();
    } catch (err) {
      if (err instanceof MirrorError) throw err;
      throw new MirrorError("unavailable", "Firebase could not be reached.");
    } finally {
      clearTimeout(t);
    }
  }
  return {
    enabled: Boolean(projectId && doFetch),
    /** <collection>/{id} as a plain object ({ id, ...fields, _created_at }); throws MirrorError. */
    async getDoc(idToken, collection, id) {
      const doc = await request(`${root}/${encodeURIComponent(collection)}/${encodeURIComponent(id)}`, idToken);
      return { id, ...fromFirestoreFields(doc.fields || {}), _created_at: doc.createTime || null };
    },
    /** SubAccount/{id} as a plain object ({ id, ...fields }); throws MirrorError. */
    async getSubAccount(idToken, id) {
      return this.getDoc(idToken, "SubAccount", id);
    },
    /** Does Firestore hold at least one `collection` document of this sub-account? (a structured query, limit 1) */
    async hasDocs(idToken, collection, id) {
      const body = {
        structuredQuery: {
          from: [{ collectionId: collection }],
          where: { fieldFilter: { field: { fieldPath: "sub_account_id" }, op: "EQUAL", value: { stringValue: id } } },
          limit: 1,
        },
      };
      const rows = await request(`${root}:runQuery`, idToken, { method: "POST", body: JSON.stringify(body) });
      return (Array.isArray(rows) ? rows : []).some((r) => r && r.document);
    },
  };
}
