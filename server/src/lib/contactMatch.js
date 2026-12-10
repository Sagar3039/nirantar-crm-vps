/**
 * THE duplicate rule for contacts (owner's request, 2026-12): two fields identify a contact, email first, phone second.
 *
 *   1. Same email (trimmed, case-insensitive)  -> the same contact. It is UPDATED with the incoming data, the phone
 *      included: a different incoming phone becomes the contact's phone and the old phone is kept in
 *      `additional_phones` (so it is never lost). See phoneChangePatch.
 *   2. No email match, same phone (normalised: the same last 10 digits, so "+91 98765 43210", "098765 43210" and
 *      "9876543210" are one number; an E.164 number compares the same way) -> the existing contact STAYS AS IT IS:
 *      nothing is changed or overwritten and no new contact is made. Also when the incoming row has an email and the
 *      existing contact has none ("stays as it is").
 *   3. Neither -> a new contact.
 *
 * Used by: the contact import (lib/importModel.js importPlanner + jobs/handlers.js), "Add Contact" (POST
 * /accounts/:id/contacts), the public API (POST /v1/contacts), forms / surveys / lead ads (repo/intake.js), inbound SMS
 * and email matching, and the Duplicates view (groupDuplicates). The browser copy of the import rule is in
 * src/utils/csvHelper.js; src/lib/crmModel.js findDuplicateGroups mirrors groupDuplicates.
 * Pure: no database (repo/contactMatch.js does the lookups).
 */

/** Lower-cased trimmed email, or "" when absent. */
export const matchEmailKey = (v) => String(v ?? "").trim().toLowerCase();

/** Last 10 digits of a phone (the contacts.phone_tail column), or "" when it has fewer than 7 digits. */
export const matchPhoneKey = (v) => {
  const digits = String(v ?? "").replace(/\D/g, "");
  return digits.length >= 7 ? digits.slice(-10) : "";
};

/** What the import summary / a row says about each outcome. */
export const MATCH_MESSAGES = Object.freeze({
  email: "Matched existing contact by email - updated",
  phone: "Matched existing contact by phone - left unchanged",
});

/**
 * Which existing contact an incoming { email, phone } is, by the rule above.
 * `lookup` = { byEmail(key) -> contact | null, byPhone(key) -> contact | null }.
 * -> { contact, by: "email" | "phone" } or { contact: null, by: null }
 */
export function decideMatch({ email, phone } = {}, lookup, order = DEFAULT_MATCH_ORDER) {
  for (const key of order) {
    if (key === "email") {
      const e = matchEmailKey(email);
      const hit = e ? lookup.byEmail(e) : null;
      if (hit) return { contact: hit, by: "email" };
    } else if (key === "phone") {
      const p = matchPhoneKey(phone);
      const hit = p ? lookup.byPhone(p) : null;
      if (hit) return { contact: hit, by: "phone" };
    }
  }
  return { contact: null, by: null };
}

export const DEFAULT_MATCH_ORDER = Object.freeze(["email", "phone"]);

/** Trimmed lower-case "first last" with single spaces, or "". */
export const matchNameKey = (v) => String(v ?? "").trim().toLowerCase().replace(/\s+/g, " ");

const DUPLICATE_RULES = { email: ["Same email", matchEmailKey], phone: ["Same phone", matchPhoneKey], name: ["Same name", matchNameKey] };

/** "Find duplicates by" one thing only (email, phone or name): every contact with the same value, oldest first. */
function groupByKey(contacts, by) {
  const [reason, keyOf] = DUPLICATE_RULES[by];
  const list = contacts.filter((c) => c && c.id).sort((a, b) => String(a.created ?? "").localeCompare(String(b.created ?? "")) || String(a.id).localeCompare(String(b.id)));
  const groups = new Map();
  for (const c of list) {
    const key = keyOf(c[by]);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(c.id);
  }
  return [...groups.values()].filter((ids) => ids.length > 1).map((ids) => ({ key: ids[0], reason, ids })).sort((a, b) => b.ids.length - a.ids.length);
}

/**
 * The sub-account's "Prevent duplicate contacts" choice (deduplication_settings, Settings > Contacts / Business
 * details): primary_preference "Email" | "Phone" | "Email or Phone", secondary_preference "Phone" | "Email" | "None".
 * -> the keys to match on, in order. Anything unknown keeps the default (email, then phone).
 */
export function matchOrderOf(settings) {
  const pick = (v) => (/^email$/i.test(String(v || "").trim()) ? "email" : /^phone$/i.test(String(v || "").trim()) ? "phone" : null);
  const primaryRaw = String(settings?.primary_preference || "").trim();
  if (!primaryRaw || /^email or phone$/i.test(primaryRaw)) return [...DEFAULT_MATCH_ORDER];
  const primary = pick(primaryRaw);
  if (!primary) return [...DEFAULT_MATCH_ORDER];
  const secondaryRaw = settings?.secondary_preference;
  if (/^none$/i.test(String(secondaryRaw || "").trim())) return [primary];
  const secondary = pick(secondaryRaw) || (primary === "email" ? "phone" : "email");
  return secondary === primary ? [primary] : [primary, secondary];
}

/**
 * The phone part of an email-match update: the incoming phone replaces the contact's phone and the old one moves to
 * additional_phones (first, once; the new number is taken out of the list if it was there).
 * -> { phone, additional_phones } or null when nothing changes (no incoming phone, or the same number).
 */
export function phoneChangePatch(existing, incomingPhone) {
  const next = String(incomingPhone ?? "").trim();
  if (!next) return null;
  const old = String(existing?.phone ?? "").trim();
  const nextKey = matchPhoneKey(next) || next.replace(/\D/g, "");
  const oldKey = matchPhoneKey(old) || old.replace(/\D/g, "");
  if (old && oldKey === nextKey) return null; // same number (maybe written differently): keep it as stored
  const keyOf = (p) => matchPhoneKey(p) || String(p).replace(/\D/g, "");
  const extra = (Array.isArray(existing?.additional_phones) ? existing.additional_phones : []).filter((p) => p && keyOf(p) !== nextKey);
  const additional = old && !extra.some((p) => keyOf(p) === oldKey) ? [old, ...extra] : extra;
  return { phone: next, additional_phones: additional.slice(0, 50) };
}

/**
 * Duplicate groups by the same rule: contacts are taken oldest first, and each one joins the group of the first older
 * contact with its email; only when no older contact has its email does it join the first older one with its phone.
 * So a contact matched by email is never pulled into another group by its phone. -> [{ key, reason, ids }] (2+ ids,
 * oldest first), largest first. `contacts`: [{ id, email, phone, created }] in any order (`created` sortable: ISO
 * text or ms).
 */
export function groupDuplicates(contacts = [], by = "any") {
  if (by === "email" || by === "phone" || by === "name") return groupByKey(contacts, by);
  const list = [...contacts].filter((c) => c && c.id).sort((a, b) => {
    const x = String(a.created ?? "");
    const y = String(b.created ?? "");
    return x < y ? -1 : x > y ? 1 : String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0;
  });
  const parent = new Map();
  const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  const firstByEmail = new Map();
  const firstByPhone = new Map();
  const kindsOf = new Map(); // root -> Set of match kinds used inside the group
  for (const c of list) {
    parent.set(c.id, c.id);
    const { contact: hit, by } = decideMatch(c, { byEmail: (k) => firstByEmail.get(k) || null, byPhone: (k) => firstByPhone.get(k) || null });
    if (hit) {
      const root = find(hit);
      parent.set(c.id, root);
      if (!kindsOf.has(root)) kindsOf.set(root, new Set());
      kindsOf.get(root).add(by);
    }
    const e = matchEmailKey(c.email);
    const p = matchPhoneKey(c.phone);
    if (e && !firstByEmail.has(e)) firstByEmail.set(e, c.id);
    if (p && !firstByPhone.has(p)) firstByPhone.set(p, c.id);
  }
  const groups = new Map();
  for (const c of list) {
    const r = find(c.id);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(c.id);
  }
  return [...groups.entries()]
    .filter(([, ids]) => ids.length > 1)
    .map(([key, ids]) => {
      const kinds = kindsOf.get(key) || new Set();
      const reason = kinds.has("email") && kinds.has("phone") ? "Same email and phone" : kinds.has("email") ? "Same email" : "Same phone";
      return { key, reason, ids };
    })
    .sort((a, b) => b.ids.length - a.ids.length);
}
