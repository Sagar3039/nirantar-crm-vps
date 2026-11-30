/**
 * Firestore reads/writes behind the opportunity window: who may read which deals ("only assigned data"), a contact's
 * deals, server-side contact search, quick contact creation, opportunity custom fields and deal activity entries.
 */
import { collection, query, where, getDocs, limit } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { useAuth } from "@/lib/AuthContext";
import { fetchDeals, isRestrictedUser } from "@/lib/pipelineOps";
import { usesPgOpportunities } from "@/lib/opportunitiesApi";
import { accountOnVps } from "@/lib/vpsRecords";
import { scopedList, servedByVps } from "@/lib/accountDocs";
import { pgContactsPage, pgSearchContacts } from "@/lib/contactsApi";
import { _addDoc, cleanData } from "@/lib/firestoreCrud";
import { createContact } from "@/lib/contactsWrite";
import { combineDeals } from "@/lib/crmModel";
import { guessCountryCode, phoneExampleE164 } from "@/lib/localeDefaults";
import { searchContacts } from "@/lib/contactsData";
import { splitName, isOpportunityCustomField, phoneLookupVariants } from "./opportunityForm";

const docsOf = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));

/** Dial codes tried for a phone typed without one: the viewer's country, India (home market), then +1 as before. */
function dialCodes() {
  const viewer = /^\+(\d{1,4})/.exec(phoneExampleE164(guessCountryCode()))?.[1];
  return [...new Set([viewer, "91", "1"].filter(Boolean))];
}

/** Docs of `coll` matching every `field == value` pair (equality only, so no composite index is needed). */
export async function listWhere(coll, filters) {
  // a sub-account on the VPS: the collections it serves are read there (src/lib/accountDocs.js), never Firestore
  const accountId = filters?.sub_account_id;
  if (accountId && accountOnVps(accountId)) {
    if (servedByVps(coll, accountId, filters)) return scopedList(coll, accountId, filters);
    // legacy Opportunity docs were loaded into deals by the importer; Contact goes through the contacts API
    if (coll === "Opportunity") return [];
    throw Object.assign(new Error(`${coll} is not read this way on the VPS.`), { code: "unimplemented" });
  }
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

// Shared with every other screen (bounded prefix queries, never the whole list): lib/contactsData.js.
export { searchContacts };

/** Kept for callers that tell the search about a contact they just created (searches read Firestore directly now). */
export function rememberContact() {}

/** A few contacts to show before anything is typed (no ordering, so no index needed). */
export async function firstContacts(accountId, max = 6) {
  if (!accountId) return [];
  if (accountOnVps(accountId)) return (await pgContactsPage(accountId, {}, { pageSize: max })).contacts || [];
  return docsOf(await getDocs(query(collection(db, "Contact"), where("sub_account_id", "==", accountId), limit(max))));
}

/* ------------------------------------------------------------------ contact creation ------------------------------------------------------------------ */

/** An existing contact of the sub-account with exactly this email (or phone), or null. */
export async function findExistingContact(accountId, { email, phone } = {}) {
  if (!accountId) return null;
  const e = String(email || "").trim();
  const p = String(phone || "").trim();
  try {
    if (accountOnVps(accountId)) {
      // the contacts API search (exact email, then the phone as typed / as stored)
      if (e) {
        const hit = (await pgSearchContacts(accountId, e, { max: 20 })).find((c) => String(c.email || "").toLowerCase() === e.toLowerCase());
        if (hit) return hit;
      }
      if (p) {
        const variants = new Set([p, ...phoneLookupVariants(p, dialCodes())]);
        const found = (await pgSearchContacts(accountId, p, { max: 20 })).filter((c) => variants.has(c.phone));
        return found.find((c) => c.phone === p) || found[0] || null;
      }
      return null;
    }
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
  const created = await createContact(accountId, {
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
  // PostgreSQL: the server writes the entry from the deal change itself (server/src/events/opportunityHandlers.js).
  if (usesPgOpportunities(accountId)) return Promise.resolve(null);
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
