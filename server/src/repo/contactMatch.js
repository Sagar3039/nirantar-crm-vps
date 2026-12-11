/**
 * Database side of the duplicate rule (lib/contactMatch.js): email first, then phone. Live contacts of one sub-account,
 * the oldest one when several share a key.
 *
 *   findMatchingContact(db, accountId, { email, phone }, { lock }) -> { contact, by: "email" | "phone" | null }
 *   applyEmailMatchPhone(existing, body, incomingPhone)  adds the phone replacement (old phone kept in
 *                                                        additional_phones) to an update body
 *   emailMatchUpdate(existingDoc, incomingDoc)           the whole update an email match makes
 *   createOrMatchContact(db, {...})                      "Add Contact" / the public API: match, update or create
 */
import { DEFAULT_MATCH_ORDER, decideMatch, matchEmailKey, matchOrderOf, matchPhoneKey, phoneChangePatch } from "../lib/contactMatch.js";
import { getSubAccountDoc } from "./tenancy.js";
import { contactDoc, parseContactInput } from "../lib/contactModel.js";
import { insertContact, updateContact } from "./contacts.js";

export async function findMatchingContact(db, accountId, { email, phone } = {}, { lock = false, order = null, useSettings = false } = {}) {
  // useSettings: duplicate prevention (forms, Add Contact, the API) follows the sub-account's "match by" choice.
  // Routing an inbound message to its contact (one key, no settings) keeps the default.
  let keys = order;
  if (!keys && useSettings) keys = matchOrderOf((await getSubAccountDoc(db, accountId))?.deduplication_settings);
  if (!keys) keys = DEFAULT_MATCH_ORDER;
  const forUpdate = lock ? " FOR UPDATE" : "";
  const one = async (col, key) => {
    const { rows } = await db.query(
      `SELECT * FROM contacts WHERE sub_account_id = $1 AND ${col} = $2 AND deleted_at IS NULL ORDER BY created_at, id LIMIT 1${forUpdate}`,
      [accountId, key],
    );
    return rows[0] || null;
  };
  // decideMatch is synchronous: look both keys up first (email only matters when present), then decide.
  const e = keys.includes("email") ? matchEmailKey(email) : "";
  const p = keys.includes("phone") ? matchPhoneKey(phone) : "";
  let byEmail = null;
  let byPhone = null;
  // Look keys up in order and stop at the first hit (only that row is locked).
  for (const k of keys) {
    if (k === "email" && e) byEmail = await one("email_key", e);
    if (k === "phone" && p) byPhone = await one("phone_tail", p);
    if (byEmail || byPhone) break;
  }
  return decideMatch({ email, phone }, { byEmail: () => byEmail, byPhone: () => byPhone }, keys);
}

const phoneKey = (p) => matchPhoneKey(p) || String(p ?? "").replace(/\D/g, "");

/**
 * An update body for an EMAIL match (plain field names, before parseContactInput): the incoming phone replaces the
 * contact's phone and the old one is kept in additional_phones; incoming additional phones are added once each.
 * Mutates and returns `body`.
 */
export function applyEmailMatchPhone(existing, body, incomingPhone) {
  const incomingExtra = Array.isArray(body.additional_phones) ? body.additional_phones : [];
  delete body.phone;
  delete body.additional_phones;
  const patch = phoneChangePatch(existing, incomingPhone);
  const current = patch ? patch.phone : existing?.phone;
  const before = Array.isArray(existing?.additional_phones) ? existing.additional_phones : [];
  const phones = [...(patch ? patch.additional_phones : before)];
  for (const raw of incomingExtra) {
    const x = String(raw ?? "").trim();
    if (!x || phoneKey(x) === phoneKey(current) || phones.some((y) => phoneKey(y) === phoneKey(x))) continue;
    phones.push(x);
  }
  if (patch) body.phone = patch.phone;
  if (JSON.stringify(phones) !== JSON.stringify(before)) body.additional_phones = phones.slice(0, 50);
  return body;
}

/** Fields an email-match update never takes from the incoming data (identity, provenance, ownership, lifecycle). */
const NOT_ON_MATCH = new Set(["id", "email", "phone", "additional_phones", "status", "source", "assigned_to", "created_source", "created_date", "created_at",
  "created_by_id", "created_by_name", "created_via", "sub_account_id", "agency_id", "tags", "custom_fields", "import_lists", "secondary_phone", "secondary_email"]);
const blank = (v) => v === undefined || v === null || (typeof v === "string" && v.trim() === "") || (Array.isArray(v) && v.length === 0);

/**
 * The update an incoming contact (plain document fields) makes to the contact it matched BY EMAIL: non-empty fields
 * overwrite, the phone rule (applyEmailMatchPhone), tags / additional emails added once each (existing spelling kept),
 * custom fields set one by one. status / source / assigned_to / provenance are never changed. -> body ({} = nothing)
 */
export function emailMatchUpdate(existingDoc, incoming) {
  const body = {};
  for (const [k, v] of Object.entries(incoming || {})) {
    if (NOT_ON_MATCH.has(k) || k.includes(".") || blank(v)) continue;
    if (k === "additional_emails") continue;
    if (JSON.stringify(existingDoc?.[k]) !== JSON.stringify(v)) body[k] = v;
  }
  const emails = Array.isArray(existingDoc?.additional_emails) ? [...existingDoc.additional_emails] : [];
  const own = matchEmailKey(existingDoc?.email);
  for (const e of Array.isArray(incoming?.additional_emails) ? incoming.additional_emails : []) {
    const k = matchEmailKey(e);
    if (k && k !== own && !emails.some((x) => matchEmailKey(x) === k)) emails.push(String(e).trim());
  }
  if (emails.length !== (existingDoc?.additional_emails || []).length) body.additional_emails = emails;
  const have = new Set((existingDoc?.tags || []).map((t) => String(t).trim().toLowerCase()));
  const newTags = (Array.isArray(incoming?.tags) ? incoming.tags : []).map((t) => String(t || "").trim()).filter((t) => t && !have.has(t.toLowerCase()) && have.add(t.toLowerCase()));
  if (newTags.length) body.tags = [...(existingDoc?.tags || []), ...newTags];
  const cf = incoming?.custom_fields && typeof incoming.custom_fields === "object" ? incoming.custom_fields : {};
  for (const [id, v] of Object.entries(cf)) {
    if (!blank(v) && JSON.stringify(existingDoc?.custom_fields?.[id]) !== JSON.stringify(v)) body[`custom_fields.${id}`] = v;
  }
  for (const [k, v] of Object.entries(incoming || {})) if (k.startsWith("custom_fields.") && !blank(v)) body[k] = v;
  if (Array.isArray(incoming?.additional_phones)) body.additional_phones = incoming.additional_phones;
  applyEmailMatchPhone(existingDoc, body, incoming?.phone);
  return body;
}

/** Serialises creates of the same email / phone in one sub-account (two requests at once must not make two contacts). */
export async function lockContactKeys(db, accountId, { email, phone } = {}) {
  const keys = [matchEmailKey(email) && `contact-email:${accountId}:${matchEmailKey(email)}`, matchPhoneKey(phone) && `contact:${accountId}:${matchPhoneKey(phone)}`].filter(Boolean);
  for (const k of keys) await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [k]);
}

/**
 * A contact coming in with { email, phone } (doc = plain document fields; input = parseContactInput(doc), possibly
 * adjusted by the caller, used when a new contact is made):
 *   email match -> that contact, updated (emailMatchUpdate)        { row, created: false, matchedBy: "email" }
 *   phone match -> that contact, untouched                        { row, created: false, matchedBy: "phone" }
 *   neither (or allowDuplicates) -> a new contact                 { row, created: true, matchedBy: null }
 * beforeInsert(db), when given, runs just before a new contact is made and may throw (the plan's contact limit).
 */
export async function createOrMatchContact(db, { accountId, agencyId = null, actorUid = null, source = "web", doc, input = null, allowDuplicates = false, checkMatch = null, beforeInsert = null }) {
  if (!allowDuplicates) {
    await lockContactKeys(db, accountId, doc);
    const { contact, by } = await findMatchingContact(db, accountId, { email: doc?.email, phone: doc?.phone }, { lock: true, useSettings: true });
    if (contact && checkMatch) checkMatch(contact); // may throw (e.g. the match is not this person's to see)
    if (by === "phone") return { row: contact, created: false, matchedBy: "phone" };
    if (by === "email") {
      const body = emailMatchUpdate(contactDoc(contact), doc);
      if (!Object.keys(body).length) return { row: contact, created: false, matchedBy: "email" };
      const row = await updateContact(db, { accountId, id: contact.id, actorUid, source, input: parseContactInput(body) });
      return { row: row || contact, created: false, matchedBy: "email" };
    }
  }
  if (beforeInsert) await beforeInsert(db);
  const row = await insertContact(db, { accountId, agencyId, actorUid, source, input: input || parseContactInput(doc) });
  return { row, created: true, matchedBy: null };
}
