/**
 * VPS reads/writes behind the opportunity window (every sub-account is on the VPS): who may read which deals ("only assigned data"), a contact's
 * deals, server-side contact search, quick contact creation, opportunity custom fields and deal activity entries.
 */
import { useAuth } from "@/lib/AuthContext";
import { fetchDeals, isRestrictedUser } from "@/lib/pipelineOps";
import { vpsList, vpsAdd, vpsUpdate, vpsDelete } from "@/lib/vpsRecords";
import { pgContactsPage, pgSearchContacts } from "@/lib/contactsApi";
import { createContact } from "@/lib/contactsWrite";
import { combineDeals } from "@/lib/crmModel";
import { guessCountryCode, phoneExampleE164 } from "@/lib/localeDefaults";
import { searchContacts } from "@/lib/contactsData";
import { splitName, isOpportunityCustomField, phoneLookupVariants } from "./opportunityForm";

/** Dial codes tried for a phone typed without one: the viewer's country, India (home market), then +1 as before. */
function dialCodes() {
  const viewer = /^\+(\d{1,4})/.exec(phoneExampleE164(guessCountryCode()))?.[1];
  return [...new Set([viewer, "91", "1"].filter(Boolean))];
}

/** Records of `coll` matching every `field == value` pair, from the VPS (filters must name the sub_account_id). */
export async function listWhere(coll, filters) {
  const accountId = filters?.sub_account_id;
  if (!accountId) throw Object.assign(new Error("A sub-account is needed."), { code: "invalid-argument" });
  return vpsList(accountId, coll, filters);
}

/** Writes of the window's records (activities: notes / tasks; account records) on the VPS. */
export const addRecord = (accountId, coll, data) => vpsAdd(accountId, coll, { ...data, sub_account_id: accountId });
export const updateRecord = (accountId, coll, id, patch) => vpsUpdate(accountId, coll, id, patch);
export const deleteRecord = (accountId, coll, id) => vpsDelete(accountId, coll, id);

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
  // legacy `Opportunity` docs were loaded into deals by the importer: nothing else to show
  return includeLegacy ? combineDeals(deals, [], pipelines) : deals;
}

/* ------------------------------------------------------------------ contact search ------------------------------------------------------------------ */

// Shared with every other screen (bounded prefix queries, never the whole list): lib/contactsData.js.
export { searchContacts };

/** Kept for callers that tell the search about a contact they just created (searches read Firestore directly now). */
export function rememberContact() {}

/** A few contacts to show before anything is typed (no ordering, so no index needed). */
export async function firstContacts(accountId, max = 6) {
  if (!accountId) return [];
  return (await pgContactsPage(accountId, {}, { pageSize: max })).contacts || [];
}

/* ------------------------------------------------------------------ contact creation ------------------------------------------------------------------ */

/** An existing contact of the sub-account with exactly this email (or phone), or null. */
export async function findExistingContact(accountId, { email, phone } = {}) {
  if (!accountId) return null;
  const e = String(email || "").trim();
  const p = String(phone || "").trim();
  try {
    {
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
export function logDealActivity() {
  // The server writes the entry from the deal change itself (server/src/events/opportunityHandlers.js).
  return Promise.resolve(null);
}
