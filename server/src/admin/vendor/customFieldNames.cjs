/* Vendored unchanged from functions/src/lib/customFieldNames.js (only require paths differ). Re-copy when the Firebase file changes. */
/**
 * Names and keys of custom fields, custom values and custom field folders: what counts as a duplicate.
 *
 * Two files with the same code below this comment: src/lib/customFieldNames.js (browser, ES module) and
 * functions/src/lib/customFieldNames.js (Cloud Functions, CommonJS). tests/custom-field-names.test.js fails when they
 * differ. Pure: no imports.
 *
 * Duplicates, always within one sub-account:
 *   custom field   same object (Contact when unset) and the same name or the same key ({{contact.budget}}). A new or
 *                  renamed field may not take the name or key of a standard field of its object either ("Email").
 *   custom value   the same name or the same key ({{custom_values.support_email}}).
 *   folder         custom field folders: same object, same name. Custom value folders: same name.
 * Names are compared without case, outer / repeated spaces, and with "_" and "-" read as a space ("First_Name" =
 * "first name"). Keys are compared the way merge tags resolve them (templateRender slugKey).
 *
 * Records that were duplicates before this existed keep working: a check only looks at a name that is new or changed
 * (pass the stored record as `previous`), so their other properties can still be edited.
 *
 * Every find* function returns null, or { code: "duplicate_name" | "duplicate_key" | "standard", message, existing }
 * where existing is the record in the way (null for a standard field) and message is the sentence shown to the person.
 */

const FIELD_OBJECTS = Object.freeze(["Contact", "Opportunity", "Business"]);
const MAX_NAME_LENGTH = 120;

/* ── Names ──────────────────────────────────────────────────────────────────────────────────── */

/** "  First_Name ", "first-name", "First  Name" -> "first name". "" for a blank name. */
function normalizeName(v) {
  return String(v ?? "")
    .normalize("NFKC")
    .replace(/[­​-‍⁠﻿]/g, "")
    .toLowerCase()
    .replace(/[\s_\-‐-―−]+/g, " ")
    .trim();
}

const sameName = (a, b) => normalizeName(a) === normalizeName(b);

/** The name as it is saved: trimmed, single spaces. */
function cleanName(v) {
  return String(v ?? "").replace(/[​⁠﻿]/g, "").replace(/\s+/g, " ").trim();
}

const fieldName = (cf) => String(cf?.field_name || cf?.name || cf?.label || "");
const valueName = (cv) => String(cv?.name || "");

/* ── Objects ────────────────────────────────────────────────────────────────────────────────── */

/** The object a field or folder belongs to: "Contact" (also when unset), "Opportunity", "Business" or as stored. */
function objectOf(doc) {
  const raw = String(doc?.object_type ?? doc?.model ?? "").trim();
  const t = raw.toLowerCase();
  if (!t || t.startsWith("contact")) return "Contact";
  if (t.startsWith("opportunit") || t === "deal" || t === "deals") return "Opportunity";
  if (t.startsWith("business") || t.startsWith("compan")) return "Business";
  return raw;
}

/** Folder docs are shared with workflow folders (folder_type "workflow"), which are not custom field folders. */
const isFieldFolder = (f) => Boolean(f) && String(f.folder_type || "") !== "workflow";

/* ── Keys ───────────────────────────────────────────────────────────────────────────────────── */

/** "Company Size" -> "company_size" (the same as templateRender slugKey). "" when nothing usable is left. */
function keySlug(v) {
  return String(v ?? "").trim().toLowerCase().replace(/\s+/g, "_").replace(/[^a-z0-9_]/g, "");
}

/** A short stable id for names a key can't be made from ("बजट"), so two of them don't share the empty key. */
function nameHash(v) {
  let h = 0x811c9dc5;
  for (const ch of normalizeName(v)) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

/** The slug of a name, or null when it has no letter or digit a key could use. */
const usableSlug = (name) => {
  const s = keySlug(name);
  return /[a-z0-9]/.test(s) ? s : null;
};

/** The key a field of this name gets: ("Company Size", "Contact") -> "{{contact.company_size}}". */
function customFieldKey(name, object = "Contact") {
  return `{{${String(object || "Contact").toLowerCase()}.${usableSlug(name) || `field_${nameHash(name)}`}}}`;
}

/** The key a custom value of this name gets: "Support email" -> "{{custom_values.support_email}}". */
function customValueKey(name) {
  return `{{custom_values.${usableSlug(name) || `value_${nameHash(name)}`}}}`;
}

/** The part of a stored key that is compared: "{{contact.company_size}}", "company_size" -> "company_size". */
function tagKey(v) {
  const inner = String(v ?? "").trim().replace(/^\{\{\s*/, "").replace(/\s*\}\}$/, "").trim().toLowerCase();
  return usableSlug(inner.replace(/^(contact|opportunity|business|company|deal|custom_values?|custom_fields?)\s*\./, "")) || "";
}

/** The key a stored field / value answers to ("" when it has none). */
const fieldKeyOf = (cf) => tagKey(cf?.unique_key || cf?.field_key || cf?.key) || usableSlug(fieldName(cf)) || "";
const valueKeyOf = (cv) => tagKey(cv?.unique_key || cv?.key) || usableSlug(valueName(cv)) || "";

/* ── Standard fields ────────────────────────────────────────────────────────────────────────── */

const std = (label, keys, names = []) => ({ label, keys, names: [label, ...keys, ...names] });

/**
 * Fields every record of an object already has. Contact: what a contact import fills (contactImportModel) and the merge
 * tags that always read the contact itself (mergeFieldCatalog). Opportunity: the built-in fields of the opportunity
 * window, which never shows a custom field named like one. Business: the company record.
 */
const STANDARD_FIELDS = Object.freeze({
  Contact: [
    std("Contact ID", ["id", "contact_id"]),
    std("First Name", ["first_name"]), std("Last Name", ["last_name"]), std("Full Name", ["full_name", "name"]),
    std("Email", ["email"]), std("Phone", ["phone"]),
    // Lists of the primary Email / Phone (contact.additional_emails / additional_phones), not custom fields
    std("Additional Emails", ["additional_emails"], ["Additional Email", "Additional Email Addresses", "Additional Email Address", "Other Emails", "Other Email", "Secondary Emails", "Secondary Email"]),
    std("Additional Phones", ["additional_phones"], ["Additional Phone", "Additional Phone Numbers", "Additional Phone Number", "Other Phones", "Other Phone", "Secondary Phones", "Secondary Phone"]),
    std("Business Name", ["company", "company_name"]), std("Job Title", ["job_title"]),
    std("Contact Type", ["status"]), std("Contact Source", ["source"]), std("Tags", ["tags"]),
    std("Street Address", ["address"]), std("City", ["city"]), std("State", ["state"]),
    std("Postal Code", ["postal_code"]), std("Country", ["country"]),
    std("Website", ["website"]), std("Time Zone", ["timezone"]), std("Date Of Birth", ["date_of_birth"]),
    std("LinkedIn URL", ["linkedin"]), std("Contact Owner", ["assigned_to"]), std("Created Date", ["created_date"], ["Date Created"]),
  ],
  Opportunity: [
    std("Opportunity ID", ["id"]),
    std("Opportunity Name", ["opportunity_name", "name", "title"]), std("Pipeline", ["pipeline", "pipeline_name"]),
    std("Stage", ["stage", "stage_name", "pipeline_stage"]), std("Status", ["status"]),
    std("Value", ["value", "monetary_value", "lead_value"], ["Deal Value", "Opportunity Value"]), std("Currency", ["currency"]),
    std("Owner", ["owner", "owner_name", "assigned_to"]), std("Source", ["source"]), std("Lost Reason", ["lost_reason"]),
    std("Close Date", ["close_date"], ["Expected Close Date"]), std("Probability", ["probability"], ["Win Probability"]),
    std("Tags", ["tags"]), std("Followers", ["followers"]), std("Business Name", [], []), std("Created By", ["created_by"]),
  ],
  Business: [
    std("Business ID", ["id"]),
    std("Business Name", ["business_name", "company", "company_name", "name"]), std("Email", ["email"], ["Business Email"]),
    std("Phone", ["phone"], ["Business Phone"]), std("Website", ["website"]), std("Industry", ["industry"]),
    std("Street Address", ["address"]), std("City", ["city"]), std("State", ["state"]),
    std("Postal Code", ["postal_code"]), std("Country", ["country"]),
  ],
});

const STANDARD_INDEX = new Map(Object.entries(STANDARD_FIELDS).map(([object, list]) => {
  const names = new Map();
  const keys = new Map();
  for (const f of list) {
    for (const n of f.names) if (!names.has(normalizeName(n))) names.set(normalizeName(n), f);
    for (const k of f.keys) if (!keys.has(k)) keys.set(k, f);
  }
  return [object, { names, keys }];
}));

/** The standard field of `object` that has this name or key, or null. */
function standardFieldFor(object, name, key = "") {
  const index = STANDARD_INDEX.get(object);
  if (!index) return null;
  return index.names.get(normalizeName(name)) || (key ? index.keys.get(key) : null) || null;
}

/* ── Duplicates ─────────────────────────────────────────────────────────────────────────────── */

const live = (list) => (Array.isArray(list) ? list : []).filter((d) => d && !d.deleted_at);
const quoted = (s) => `“${s}”`;
const brief = (d, name, extra = {}) => ({ id: d.id || null, name, folder: String(d.folder || "") || null, ...extra });
const clash = (code, message, existing = null) => ({ code, message, existing });

/** "Contact › Additional Info": where a field is found in Settings > Custom Fields. */
function fieldLocation(cf) {
  const folder = String(cf?.folder || "").trim();
  return folder ? `${objectOf(cf)} › ${folder}` : objectOf(cf);
}

/**
 * Would a field called `name` on `object` duplicate another one?
 *   fields      the sub-account's CustomField docs (with ids)
 *   id          the field being edited (it never clashes with itself)
 *   previous    its stored doc: an unchanged name and object is always fine
 *   key         the key it will have (default: the one made from its name)
 *   standard    false: standard field names are allowed (default seeding, snapshot copies of seeded fields)
 */
function findFieldDuplicate({ fields = [], id = null, name, object = "Contact", previous = null, key = null, standard = true } = {}) {
  const wanted = normalizeName(name);
  if (!wanted) return null;
  const obj = objectOf({ object_type: object });
  if (previous && sameName(fieldName(previous), name) && objectOf(previous) === obj) return null;
  const wantedKey = tagKey(key || customFieldKey(name, obj));
  if (standard) {
    const s = standardFieldFor(obj, name, wantedKey);
    if (s) {
      return clash("standard", normalizeName(s.label) === wanted
        ? `${quoted(s.label)} is a standard ${obj} field. Choose another name.`
        : `${quoted(cleanName(name))} is the same as the standard ${obj} field ${quoted(s.label)}. Choose another name.`);
    }
  }
  const others = live(fields).filter((f) => f.id !== id && objectOf(f) === obj);
  const byName = others.find((f) => normalizeName(fieldName(f)) === wanted);
  if (byName) {
    return clash("duplicate_name", `A custom field named ${quoted(fieldName(byName))} already exists in ${fieldLocation(byName)}.`, brief(byName, fieldName(byName), { object: obj }));
  }
  const byKey = wantedKey ? others.find((f) => fieldKeyOf(f) === wantedKey) : null;
  if (byKey) {
    return clash("duplicate_key", `The key {{${obj.toLowerCase()}.${wantedKey}}} is already used by the custom field ${quoted(fieldName(byKey))} in ${fieldLocation(byKey)}.`, brief(byKey, fieldName(byKey), { object: obj }));
  }
  return null;
}

/** Would a custom value called `name` duplicate another one? Same options as findFieldDuplicate, without objects. */
function findValueDuplicate({ values = [], id = null, name, previous = null, key = null } = {}) {
  const wanted = normalizeName(name);
  if (!wanted) return null;
  if (previous && sameName(valueName(previous), name)) return null;
  const wantedKey = tagKey(key || customValueKey(name));
  const others = live(values).filter((v) => v.id !== id);
  const where = (v) => (String(v.folder || "").trim() ? ` in ${String(v.folder).trim()}` : "");
  const byName = others.find((v) => normalizeName(valueName(v)) === wanted);
  if (byName) {
    return clash("duplicate_name", `A custom value named ${quoted(valueName(byName))} already exists${where(byName)}.`, brief(byName, valueName(byName)));
  }
  const byKey = wantedKey ? others.find((v) => valueKeyOf(v) === wantedKey) : null;
  if (byKey) {
    return clash("duplicate_key", `The key {{custom_values.${wantedKey}}} is already used by the custom value ${quoted(valueName(byKey))}${where(byKey)}.`, brief(byKey, valueName(byKey)));
  }
  return null;
}

/** Would a custom field folder called `name` on `object` duplicate another one? (folders: Folder docs) */
function findFolderDuplicate({ folders = [], id = null, name, object = "Contact", previous = null } = {}) {
  const wanted = normalizeName(name);
  if (!wanted) return null;
  const obj = objectOf({ object_type: object });
  if (previous && sameName(previous.name, name) && objectOf(previous) === obj) return null;
  const hit = live(folders).find((f) => f.id !== id && isFieldFolder(f) && objectOf(f) === obj && normalizeName(f.name) === wanted);
  return hit ? clash("duplicate_name", `A folder named ${quoted(hit.name)} already exists in ${obj}.`, brief(hit, hit.name, { object: obj })) : null;
}

/** Custom value folders are only names. */
function findFolderNameDuplicate(names = [], name, { previous = null } = {}) {
  const wanted = normalizeName(name);
  if (!wanted || (previous !== null && sameName(previous, name))) return null;
  const hit = (names || []).find((n) => normalizeName(n) === wanted);
  return hit === undefined ? null : clash("duplicate_name", `A folder named ${quoted(hit)} already exists.`);
}

/**
 * Groups of records that already duplicate each other: [[doc, doc], ...], joined by name or by key within a scope.
 * kind: "field" | "value" | "folder".
 */
function duplicateGroups(docs = [], kind = "field") {
  const nameOf = kind === "field" ? fieldName : kind === "value" ? valueName : (f) => f.name;
  const keyOf = kind === "field" ? fieldKeyOf : kind === "value" ? valueKeyOf : () => "";
  const list = live(docs).filter((d) => kind !== "folder" || isFieldFolder(d));
  const groupOf = new Map(); // doc -> its group (an array, shared)
  const seen = new Map(); // "scope|n|name" / "scope|k|key" -> first doc
  for (const d of list) {
    const scope = kind === "value" ? "" : objectOf(d);
    groupOf.set(d, [d]);
    const marks = [];
    if (normalizeName(nameOf(d))) marks.push(`${scope}|n|${normalizeName(nameOf(d))}`);
    if (keyOf(d)) marks.push(`${scope}|k|${keyOf(d)}`);
    for (const mark of marks) {
      const first = seen.get(mark);
      if (!first) seen.set(mark, d);
      else if (groupOf.get(first) !== groupOf.get(d)) {
        const merged = [...groupOf.get(first), ...groupOf.get(d)];
        for (const x of merged) groupOf.set(x, merged);
      }
    }
  }
  return [...new Set(groupOf.values())].filter((g) => g.length > 1);
}

module.exports = {
  FIELD_OBJECTS, MAX_NAME_LENGTH, normalizeName, sameName, cleanName, fieldName, valueName, objectOf, isFieldFolder,
  keySlug, customFieldKey, customValueKey, tagKey, fieldKeyOf, valueKeyOf, STANDARD_FIELDS, standardFieldFor,
  fieldLocation, findFieldDuplicate, findValueDuplicate, findFolderDuplicate, findFolderNameDuplicate,
  duplicateGroups,
};
