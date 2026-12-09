/**
 * The "Custom values" picker in message composers (GHL-style): categories of merge fields on the left, the fields of
 * the chosen category (or every match while searching) on the right. Pure helpers, no React.
 */
import { MERGE_TAGS, slugKey, tagKey } from "./templateRender.js";
import { lt } from "./libText.js";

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
  { tag: "contact.country", get label() { return lt("mergeFieldCatalog.extra.country", {}, "Country"); } },
  { tag: "contact.date_of_birth", get label() { return lt("mergeFieldCatalog.extra.date_of_birth", {}, "Date of Birth"); } },
  { tag: "contact.source", get label() { return lt("mergeFieldCatalog.extra.source", {}, "Source"); } },
  { tag: "contact.website", get label() { return lt("mergeFieldCatalog.extra.website", {}, "Website"); } },
  { tag: "contact.id", get label() { return lt("mergeFieldCatalog.extra.id", {}, "Contact ID"); } },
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
  // In a category the name drops its prefix ("Contact First Name" -> "First Name"): its own dictionary entry.
  const by = (test, prefix) => MERGE_TAGS.filter((t) => test(t.tag)).map((t) => ({ tag: t.tag, label: prefix ? lt(`mergeFieldCatalog.short.${tagKey(t.tag)}`, {}, stripPrefix(t.en, prefix)) : t.label }));
  const groupName = (id, english) => lt(`mergeFieldCatalog.groups.${id}`, {}, english);
  const contactFields = (customFields || [])
    .filter(isContactField)
    .map((f) => {
      const tag = customFieldTag(f);
      if (!tag) return null;
      const typeId = String(f.field_type || f.data_type || f.type || "").toLowerCase();
      const type = FIELD_TYPE_LABELS[typeId] ? lt(`mergeFieldCatalog.field_types.${typeId}`, {}, FIELD_TYPE_LABELS[typeId]) : undefined;
      return { tag, label: f.field_name || f.name || f.label || tag, hint: [f.folder, type].filter(Boolean).join(" · ") || undefined };
    })
    .filter(Boolean)
    .sort((a, b) => a.label.localeCompare(b.label));
  const seen = new Set();
  const dedupe = (items) => items.filter((i) => (seen.has(i.tag) ? false : (seen.add(i.tag), true)));

  // GHL's category names and order: Contact (standard fields, then every contact custom field), Company, User, Message,
  // Account, Right now, Client portal, then this sub-account's custom values and trigger links.
  const groups = [
    { id: "contact", name: groupName("contact", "Contact"), items: [...by((t) => t.startsWith("contact."), "Contact "), ...EXTRA_CONTACT_ITEMS, ...contactFields] },
    { id: "company", name: groupName("company", "Company"), items: by((t) => t.startsWith("company."), "Company ") },
    { id: "user", name: groupName("user", "User"), items: by((t) => t.startsWith("user."), "User ") },
    { id: "message", name: groupName("message", "Message"), items: by((t) => t.startsWith("message."), "Message ") },
    { id: "location", name: groupName("location", "Account"), items: by((t) => t.startsWith("location."), "Location ") },
    { id: "right_now", name: groupName("right_now", "Right now"), items: by((t) => t.startsWith("right_now.")) },
    { id: "client_portal", name: groupName("client_portal", "Client portal"), items: by((t) => t.startsWith("client_portal."), "Client Portal ") },
    { id: "custom_values", name: groupName("custom_values", "Custom values"),
      items: (customValues || []).filter((v) => v?.key).map((v) => ({ tag: `custom_values.${v.key}`, label: v.name || v.key, hint: v.value ? String(v.value).slice(0, 40) : undefined })),
    },
    { id: "trigger_links", name: groupName("trigger_links", "Trigger links"), items: (triggerLinks || []).filter((l) => l?.key).map((l) => ({ tag: `trigger_link.${l.key}`, label: l.name || l.key })) },
  ];
  if (include.includes("opportunity")) groups.push({ id: "opportunity", name: groupName("opportunity", "Opportunity"), items: by((t) => t.startsWith("opportunity."), "Opportunity ") });
  if (include.includes("appointment")) groups.push({ id: "appointment", name: groupName("appointment", "Appointment"), items: by((t) => t.startsWith("appointment."), "Appointment ") });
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
