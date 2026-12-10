/**
 * Settings > Contacts > "Customize the Add Contact form" (GoHighLevel parity): which fields the Add Contact drawer
 * shows, in what order, and which must be filled. Kept on the sub-account as contact_settings.add_form:
 *   [{ key: "email" | "custom.<id>" | ..., visible: true, required: false }, ...]
 * First name always shows and is always required (a contact needs a name). Fields not in the saved list (a custom
 * field made later) show, after the saved ones.
 */

/** The Add Contact drawer's own fields, in their default order. */
export const STANDARD_ADD_FIELDS = ["photo", "first_name", "last_name", "email", "phone", "additional_emails", "additional_phones", "timezone", "company", "job_title", "dnd", "status", "source", "tags"];
export const LOCKED_ADD_FIELDS = new Set(["first_name"]);
/** Fields whose "required" means a non-empty list. */
const LIST_FIELDS = new Set(["additional_emails", "additional_phones", "tags"]);

const customKey = (cf) => `custom.${cf.id}`;

/** The full layout: the saved entries that still exist (in order), then every other field (shown, optional). */
export function addFormLayout(saved, customFields = []) {
  const known = [...STANDARD_ADD_FIELDS, ...(customFields || []).filter((cf) => cf?.id).map(customKey)];
  const knownSet = new Set(known);
  const out = [];
  const seen = new Set();
  for (const e of Array.isArray(saved) ? saved : []) {
    const key = typeof e?.key === "string" ? e.key : null;
    if (!key || !knownSet.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push({ key, visible: LOCKED_ADD_FIELDS.has(key) || e.visible !== false, required: LOCKED_ADD_FIELDS.has(key) || e.required === true });
  }
  for (const key of known) {
    if (!seen.has(key)) out.push({ key, visible: true, required: LOCKED_ADD_FIELDS.has(key) });
  }
  return out;
}

/** What to save (only key / visible / required, the locked field kept as it must be). */
export function addFormToSave(layout) {
  return (layout || []).map((e) => ({ key: e.key, visible: LOCKED_ADD_FIELDS.has(e.key) || e.visible !== false, required: LOCKED_ADD_FIELDS.has(e.key) || (e.visible !== false && e.required === true) }));
}

/** Lookups for the drawer: shown(key), required(key), order(key) (CSS order within its section). */
export function addFormRules(layout) {
  const byKey = new Map((layout || []).map((e, i) => [e.key, { ...e, order: i }]));
  return {
    shown: (key) => byKey.get(key)?.visible !== false,
    required: (key) => byKey.get(key)?.required === true && byKey.get(key)?.visible !== false,
    order: (key) => byKey.get(key)?.order ?? 999,
  };
}

const blank = (v) => (Array.isArray(v) ? !v.some((x) => String(x ?? "").trim()) : v === null || v === undefined || String(v).trim() === "" || v === false);

/**
 * The required fields left empty -> { key: true }. form: the drawer's fields; custom: { id: value }; dnd: the DND
 * choice ({ all } or channels) - "required" there means a choice was made.
 */
export function missingRequired(layout, { form = {}, custom = {}, dnd = {} } = {}) {
  const out = {};
  for (const e of layout || []) {
    if (!e.required || e.visible === false || LOCKED_ADD_FIELDS.has(e.key)) continue;
    let v;
    if (e.key.startsWith("custom.")) v = custom?.[e.key.slice(7)];
    else if (e.key === "dnd") v = Object.values(dnd || {}).some(Boolean) ? "yes" : "";
    else v = form?.[e.key];
    if (LIST_FIELDS.has(e.key) ? blank(Array.isArray(v) ? v : []) : blank(v)) out[e.key] = true;
  }
  return out;
}

/** Drag / arrow reorder: `key` takes `ontoKey`'s place. */
export function moveAddField(layout, key, ontoKey) {
  const list = [...(layout || [])];
  const from = list.findIndex((e) => e.key === key);
  const to = list.findIndex((e) => e.key === ontoKey);
  if (from < 0 || to < 0 || from === to) return list;
  const [item] = list.splice(from, 1);
  list.splice(to, 0, item);
  return list;
}
