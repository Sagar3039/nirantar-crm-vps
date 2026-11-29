/**
 * "Merge contacts" rules (ESM copy of buildMergedContact in functions/src/wave/crmModel.js): which values the kept
 * contact ends up with. Pure; works on the app's document shape (contactModel.contactDoc).
 */

export const MAX_MERGE_DUPLICATES = 10;

/** Contact fields offered in the merge field picker (custom fields are handled separately). */
export const MERGE_FIELDS = [
  "first_name", "last_name", "email", "phone", "company", "job_title", "status", "source",
  "address", "city", "state", "postal_code", "country", "website", "date_of_birth", "timezone", "assigned_to",
  // Channel identities: keep website chat / Facebook / Instagram reachable after a merge.
  "chat_session_id", "facebook_psid", "facebook_page_id", "instagram_igsid", "instagram_account_id", "instagram_username",
];

const isEmpty = (v) => v === undefined || v === null || (typeof v === "string" && !v.trim()) || (Array.isArray(v) && !v.length);

export function unionTags(lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    for (const t of Array.isArray(list) ? list : []) {
      const key = String(t || "").trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(String(t).trim());
    }
  }
  return out;
}

/**
 * The surviving contact's fields. `fieldChoices` maps a field ("email") or a custom field ("custom_fields.<id>") to the
 * id of the contact whose value wins. Unchosen fields keep the primary's value, falling back to the first non-empty
 * duplicate value. Tags, extra emails / phones and merged ids are the union of all.
 */
export function buildMergedContact(primary, duplicates, fieldChoices = {}) {
  const all = [primary, ...duplicates];
  const byId = new Map(all.map((c) => [c.id, c]));
  const pick = (getter, choiceKey) => {
    const chosen = fieldChoices && byId.get(fieldChoices[choiceKey]);
    if (chosen) return getter(chosen);
    const own = getter(primary);
    if (!isEmpty(own)) return own;
    for (const d of duplicates) {
      const v = getter(d);
      if (!isEmpty(v)) return v;
    }
    return own;
  };

  const merged = {};
  for (const f of MERGE_FIELDS) {
    const v = pick((c) => c[f], f);
    if (v !== undefined) merged[f] = v;
  }
  const cfKeys = new Set();
  all.forEach((c) => Object.keys(c.custom_fields || {}).forEach((k) => cfKeys.add(k)));
  const custom = {};
  for (const k of cfKeys) {
    const v = pick((c) => (c.custom_fields || {})[k], `custom_fields.${k}`);
    if (v !== undefined) custom[k] = v;
  }
  merged.custom_fields = custom;
  merged.tags = unionTags(all.map((c) => c.tags));

  const norm = (v) => String(v || "").trim().toLowerCase();
  merged.additional_emails = unionTags([primary.additional_emails, ...all.map((c) => [c.email]), ...duplicates.map((c) => c.additional_emails)])
    .filter((e) => norm(e) !== norm(merged.email));
  const digits = (v) => String(v || "").replace(/\D/g, "");
  const extraPhones = [];
  const seenPhones = new Set([digits(merged.phone)]);
  for (const p of [...(primary.additional_phones || []), ...all.map((c) => c.phone), ...duplicates.flatMap((c) => c.additional_phones || [])]) {
    const d = digits(p);
    if (!d || seenPhones.has(d)) continue;
    seenPhones.add(d);
    extraPhones.push(String(p).trim());
  }
  merged.additional_phones = extraPhones;
  merged.merged_contact_ids = unionTags([primary.merged_contact_ids, duplicates.map((d) => d.id), ...duplicates.map((d) => d.merged_contact_ids)]);
  return merged;
}
