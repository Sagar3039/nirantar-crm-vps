/**
 * Firestore reads/writes behind the opportunity window: who may read which deals ("only assigned data"), a contact's
 * deals, server-side contact search, quick contact creation, opportunity custom fields and deal activity entries.
 */
import { collection, query, where, getDocs, limit } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { useAuth } from "@/lib/AuthContext";
import { fetchDeals, isRestrictedUser } from "@/lib/pipelineOps";
import { _addDoc, cleanData } from "@/lib/firestoreCrud";
import { combineDeals } from "@/lib/crmModel";
import { guessCountryCode, phoneExampleE164 } from "@/lib/localeDefaults";
import { contactMatches, rankContacts, splitName, isOpportunityCustomField, phoneLookupVariants } from "./opportunityForm";

const docsOf = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));

/** Dial codes tried for a phone typed without one: the viewer's country, India (home market), then +1 as before. */
function dialCodes() {
  const viewer = /^\+(\d{1,4})/.exec(phoneExampleE164(guessCountryCode()))?.[1];
  return [...new Set([viewer, "91", "1"].filter(Boolean))];
}

/** Docs of `coll` matching every `field == value` pair (equality only, so no composite index is needed). */
export async function listWhere(coll, filters) {
  const conds = Object.entries(filters).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => where(k, "==", v));
  return docsOf(await getDocs(query(collection(db, coll), ...conds)));
}

/* ------------------------------------------------------------------ "only assigned data" ------------------------------------------------------------------ */

/**
 * { uid, user, restricted, ready }: restricted is true for staff limited to "only assigned data" (Users
 * restrict_assigned_data, not an admin of the sub-account): firestore.rules let them read only deals they own or
 * follow, so every deal query must be scoped to them, and a deal they create must be owned by them.
 */
export function useDealAccess(accountId) {
  const { user } = useAuth() || {};
  const uid = user?.uid || null;
  return { uid, user, restricted: isRestrictedUser(user, accountId), ready: Boolean(uid) };
}

/**
 * Deals of one contact (fetchDeals from pipelineOps: one query, or owner + follower queries for restricted staff),
 * plus legacy `Opportunity` docs shown in Deal shape when `includeLegacy` (pass `pipelines` for their stage names).
 * Legacy docs carry no owner, so restricted staff never read them.
 */
export async function fetchContactDeals({ accountId, contactId, uid = null, restricted = false, includeLegacy = false, pipelines = [] }) {
  if (!accountId || !contactId) return [];
  let deals;
  try {
    deals = await fetchDeals({ accountId, uid, restricted, conds: [["contact_id", contactId]] });
  } catch (err) {
    // Restricted staff without a (sub_account_id, contact_id, owner_id / follower_ids) index: read their deals, filter.
    if (!(restricted && uid && String(err?.code || "").includes("failed-precondition"))) throw err;
    deals = (await fetchDeals({ accountId, uid, restricted })).filter((d) => d.contact_id === contactId);
  }
  if (!includeLegacy || restricted) return deals;
  const legacy = await listWhere("Opportunity", { sub_account_id: accountId, contact_id: contactId }).catch(() => []);
  return combineDeals(deals, legacy, pipelines);
}

/* ------------------------------------------------------------------ contact search ------------------------------------------------------------------ */

// Prefix queries need Contact composite indexes (sub_account_id + first_name / last_name / email / phone). Until they
// exist the first failure switches this session to the fallback: one read of the sub-account's contacts, cached.
let prefixUnavailable = false;
const fullListCache = new Map(); // accountId -> { at, promise }
const FULL_LIST_TTL = 2 * 60 * 1000;

function allContacts(accountId) {
  const hit = fullListCache.get(accountId);
  if (hit && Date.now() - hit.at < FULL_LIST_TTL) return hit.promise;
  const promise = listWhere("Contact", { sub_account_id: accountId }).catch((err) => {
    fullListCache.delete(accountId);
    throw err;
  });
  fullListCache.set(accountId, { at: Date.now(), promise });
  return promise;
}

/** Lets a contact created in this session show up in fallback searches without waiting for the cache to expire. */
export function rememberContact(accountId, contact) {
  const hit = fullListCache.get(accountId);
  if (hit && contact?.id) hit.promise = hit.promise.then((list) => [contact, ...list.filter((c) => c.id !== contact.id)]);
}

const capitalise = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

function prefixQuery(accountId, field, value, max) {
  return query(
    collection(db, "Contact"),
    where("sub_account_id", "==", accountId),
    where(field, ">=", value),
    where(field, "<=", `${value}\uf8ff`),
    limit(max)
  );
}

/** Contacts of the sub-account whose name, email or phone starts with (or contains) `term`. Best matches first. */
export async function searchContacts(accountId, term, { max = 8 } = {}) {
  const t = String(term || "").trim();
  if (!accountId || !t) return [];
  if (!prefixUnavailable) {
    try {
      const specs = new Set();
      const add = (field, v) => { if (v) specs.add(`${field}\u0000${v}`); };
      const first = t.split(/\s+/)[0];
      for (const v of [first, capitalise(first.toLowerCase())]) {
        add("first_name", v);
        add("last_name", v);
      }
      add("email", t.toLowerCase());
      const digits = t.replace(/\D/g, "");
      if (digits.length >= 3 && /^[\d\s()+.-]+$/.test(t)) {
        for (const v of phoneLookupVariants(t, dialCodes())) add("phone", v);
      }
      const snaps = await Promise.all([...specs].map((s) => {
        const [field, v] = s.split("\u0000");
        return getDocs(prefixQuery(accountId, field, v, max));
      }));
      const found = new Map();
      snaps.forEach((snap) => docsOf(snap).forEach((c) => found.set(c.id, c)));
      return rankContacts([...found.values()].filter((c) => contactMatches(c, t)), t).slice(0, max);
    } catch (err) {
      // Missing index (failed-precondition) or anything else: fall back to the cached full list from now on.
      prefixUnavailable = true;
      if (!String(err?.code || "").includes("failed-precondition")) console.warn("Contact search fell back to a full read:", err?.code || err?.message);
    }
  }
  const all = await allContacts(accountId);
  return rankContacts(all.filter((c) => contactMatches(c, t)), t).slice(0, max);
}

/** A few contacts to show before anything is typed (no ordering, so no index needed). */
export async function firstContacts(accountId, max = 6) {
  if (!accountId) return [];
  return docsOf(await getDocs(query(collection(db, "Contact"), where("sub_account_id", "==", accountId), limit(max))));
}

/* ------------------------------------------------------------------ contact creation ------------------------------------------------------------------ */

/** An existing contact of the sub-account with exactly this email (or phone), or null. */
export async function findExistingContact(accountId, { email, phone } = {}) {
  if (!accountId) return null;
  const e = String(email || "").trim();
  const p = String(phone || "").trim();
  try {
    if (e) {
      const byEmail = (await listWhere("Contact", { sub_account_id: accountId, email: e }))[0]
        || (e !== e.toLowerCase() ? (await listWhere("Contact", { sub_account_id: accountId, email: e.toLowerCase() }))[0] : null);
      if (byEmail) return byEmail;
    }
    if (p) {
      // The number as typed, and as it is usually stored ("98765 43210" is saved as "+919876543210").
      const variants = phoneLookupVariants(p, dialCodes());
      const snap = await getDocs(query(collection(db, "Contact"), where("sub_account_id", "==", accountId), where("phone", "in", variants)));
      const found = docsOf(snap);
      return found.find((c) => c.phone === p) || found[0] || null;
    }
  } catch {
    /* a failed lookup must not block creating the contact */
  }
  return null;
}

/**
 * Creates a contact the way the pipeline always has (lead, "Pipeline Lead" tag). `fields` is either
 * { first_name, last_name, email, phone, company } or { name, email, phone }. Returns the new contact.
 */
export async function createQuickContact({ accountId, agencyId = null, fields = {}, createdBy = null }) {
  const names = fields.name !== undefined ? splitName(fields.name) : { first_name: fields.first_name || "", last_name: fields.last_name || "" };
  const now = new Date().toISOString();
  const created = await _addDoc("Contact", {
    first_name: String(names.first_name || "").trim(),
    last_name: String(names.last_name || "").trim(),
    email: String(fields.email || "").trim() || undefined,
    phone: String(fields.phone || "").trim() || undefined,
    company: String(fields.company || "").trim() || undefined,
    status: "lead",
    source: "other",
    tags: ["Pipeline Lead"],
    sub_account_id: accountId || undefined,
    agency_id: agencyId || undefined,
    created_source: "manual",
    created_by_id: createdBy?.uid || undefined,
    created_by_name: createdBy?.displayName || createdBy?.email || undefined,
    created_date: now,
  });
  rememberContact(accountId, created);
  return created;
}

/* ------------------------------------------------------------------ custom fields + activity ------------------------------------------------------------------ */

const customFieldCache = new Map(); // accountId -> Promise<defs>

/** Opportunity custom field definitions of the sub-account (Settings > Custom Fields, object "Opportunity"). */
export function loadOpportunityCustomFields(accountId, { refresh = false } = {}) {
  if (!accountId) return Promise.resolve([]);
  if (refresh || !customFieldCache.has(accountId)) {
    customFieldCache.set(
      accountId,
      listWhere("CustomField", { sub_account_id: accountId })
        .then((list) =>
          list
            .filter(isOpportunityCustomField)
            .sort((a, b) => String(a.folder || "").localeCompare(String(b.folder || "")) || String(a.field_name || "").localeCompare(String(b.field_name || "")))
        )
        .catch((err) => {
          customFieldCache.delete(accountId);
          console.warn("Could not load opportunity custom fields:", err?.code || err?.message);
          return [];
        })
    );
  }
  return customFieldCache.get(accountId);
}

/**
 * Writes an Activity entry for a deal (same shape the board logs: type "opportunity", deal_id). Never throws.
 * `extra` carries ids for reports, e.g. { from_stage_id, to_stage_id, pipeline_id } for a stage move (the Forecast
 * tab's time in stage and stage conversion read them).
 */
export function logDealActivity({ deal, accountId, agencyId = null, user = null, title, description = "", extra = null }) {
  if (!deal?.id || !accountId) return Promise.resolve(null);
  return _addDoc("Activity", cleanData({
    ...(extra || {}),
    type: "opportunity",
    title,
    description,
    contact_id: deal.contact_id || undefined,
    contact_name: deal.contact_name || "",
    deal_id: deal.id,
    sub_account_id: accountId,
    agency_id: agencyId || undefined,
    owner_email: user?.email || null,
    owner_uid: user?.uid || undefined,
    status: "completed",
    created_date: new Date().toISOString(),
  })).catch(() => null);
}
