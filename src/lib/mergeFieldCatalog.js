/**
 * The "Custom values" picker in message composers (GHL-style): categories of merge fields on the left, the fields of
 * the chosen category (or every match while searching) on the right. Pure helpers, no React.
 */
import { MERGE_TAGS, slugKey } from "./templateRender.js";

/** Contact keys the renderer fills from the contact itself; a custom field with one of these keys is shadowed. */
const STANDARD_CONTACT_KEYS = new Set([
  "name", "full_name", "first_name", "last_name", "email", "phone", "company", "company_name", "job_title",
  "address", "city", "state", "postal_code", "country", "id", "tags",
]);

const FIELD_TYPE_LABELS = {
  text: "Text", textarea: "Long text", large_text: "Long text", number: "Number", monetary: "Money", date: "Date",
  dropdown: "Dropdown", single_options: "Dropdown", multiple_options: "Multi-select", checkbox: "Checkbox",
  radio: "Radio", phone: "Phone", email: "Email", url: "URL", file: "File",
  multiselect: "Multi-select", textbox_list: "Text box list", datetime: "Date & time", signature: "Signature", user: "User", richtext: "Rich text",
};

/** Contact fields GHL lists that the renderers fill straight from the contact document. */
const EXTRA_CONTACT_ITEMS = [
  { tag: "contact.country", label: "Country" },
  { tag: "contact.date_of_birth", label: "Date of Birth" },
  { tag: "contact.source", label: "Source" },
  { tag: "contact.website", label: "Website" },
  { tag: "contact.id", label: "Contact ID" },
];

/** "{{contact.designation}}" / "contact.designation" -> "contact.designation". */
function innerTag(v) {
  return String(v || "").trim().replace(/^\{\{\s*/, "").replace(/\s*\}\}$/, "").trim();
}

const stripPrefix = (label, prefix) => (label.startsWith(prefix) ? label.slice(prefix.length) : label);

/**
 * The tag a contact custom field inserts: its own key ({{contact.designation}}, what GHL shows), or the id form when
 * the field has no usable key. null for fields shadowed by a standard contact field (a custom "Email" field).
 */
export function customFieldTag(field) {
  const raw = innerTag(field?.unique_key || field?.field_key);
  const key = slugKey(raw.replace(/^contact\./i, ""));
  const fromName = slugKey(field?.field_name || field?.name);
  if (STANDARD_CONTACT_KEYS.has(key) || (!key && STANDARD_CONTACT_KEYS.has(fromName))) return null;
  if (key) return `contact.${key}`;
  return field?.id ? `contact.custom_fields.${field.id}` : null;
}

/** Contact custom fields (object_type Contact, or none = legacy contact field). */
export function isContactField(field) {
  const t = String(field?.object_type || field?.model || "contact").toLowerCase();
  return t === "contact";
}

/**
 * Categories for the picker. Each: { id, name, items: [{ tag, label, hint? }] }; empty categories are dropped.
 * opts: { customFields (CustomField docs), customValues ([{ key, name, value }]), triggerLinks ([{ key, name }]),
 *         include: extra built-in groups ("opportunity", "appointment") for workflow composers }.
 */
export function buildMergeCatalog({ customFields = [], customValues = [], triggerLinks = [], include = [] } = {}) {
  const by = (test, prefix) => MERGE_TAGS.filter((t) => test(t.tag)).map((t) => ({ tag: t.tag, label: prefix ? stripPrefix(t.label, prefix) : t.label }));
  const contactFields = (customFields || [])
    .filter(isContactField)
    .map((f) => {
      const tag = customFieldTag(f);
      if (!tag) return null;
      const type = FIELD_TYPE_LABELS[String(f.field_type || f.data_type || f.type || "").toLowerCase()];
      return { tag, label: f.field_name || f.name || f.label || tag, hint: [f.folder, type].filter(Boolean).join(" · ") || undefined };
    })
    .filter(Boolean)
    .sort((a, b) => a.label.localeCompare(b.label));
  const seen = new Set();
  const dedupe = (items) => items.filter((i) => (seen.has(i.tag) ? false : (seen.add(i.tag), true)));

  // GHL's category names and order: Contact (+ its custom fields), User, Account, Right now, Custom values.
  const groups = [
    { id: "contact", name: "Contact", items: [...by((t) => t.startsWith("contact."), "Contact "), ...EXTRA_CONTACT_ITEMS] },
    { id: "contact_custom", name: "Contact custom fields", items: contactFields },
    { id: "user", name: "User", items: by((t) => t.startsWith("user."), "User ") },
    { id: "location", name: "Account", items: by((t) => t.startsWith("location."), "Location ") },
    { id: "right_now", name: "Right now", items: by((t) => t.startsWith("right_now.")) },
    {
      id: "custom_values", name: "Custom values",
      items: (customValues || []).filter((v) => v?.key).map((v) => ({ tag: `custom_values.${v.key}`, label: v.name || v.key, hint: v.value ? String(v.value).slice(0, 40) : undefined })),
    },
    { id: "trigger_links", name: "Trigger links", items: (triggerLinks || []).filter((l) => l?.key).map((l) => ({ tag: `trigger_link.${l.key}`, label: l.name || l.key })) },
  ];
  if (include.includes("opportunity")) groups.push({ id: "opportunity", name: "Opportunity", items: by((t) => t.startsWith("opportunity."), "Opportunity ") });
  if (include.includes("appointment")) groups.push({ id: "appointment", name: "Appointment", items: by((t) => t.startsWith("appointment."), "Appointment ") });
  return groups.map((g) => ({ ...g, items: dedupe(g.items) })).filter((g) => g.items.length);
}

/** Search across every category: label or tag contains every word. Returns categories with only matching items. */
export function filterMergeCatalog(groups, query) {
  const words = String(query || "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return groups;
  return groups
    .map((g) => ({
      ...g,
      items: g.items.filter((i) => {
        const hay = `${i.label} ${i.tag} ${g.name}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      }),
    }))
    .filter((g) => g.items.length);
}

/** "{{contact.first_name}}" - what gets inserted. */
export const mergeTagText = (tag) => `{{${tag}}}`;
