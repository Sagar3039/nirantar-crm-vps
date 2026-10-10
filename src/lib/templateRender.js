/**
 * Shared Merge Tags and Renderer for Email & SMS Templates.
 * Client-side implementation matching functions/src/lib/templateRender.js
 */

export const MERGE_TAGS = [
  { tag: "first_name", label: "First Name" },
  { tag: "last_name", label: "Last Name" },
  { tag: "full_name", label: "Full Name" },
  { tag: "email", label: "Email" },
  { tag: "phone", label: "Phone" },
  { tag: "company", label: "Company" },
  { tag: "job_title", label: "Job Title" },
];

const KNOWN_TAGS = new Set(MERGE_TAGS.map((t) => t.tag));
const TAG_PATTERN = /\{\{\s*([a-zA-Z_]+)\s*\}\}/g;

export function mergeValue(contact, tag) {
  const c = contact || {};
  if (tag === "full_name") {
    const full = `${c.first_name || ""} ${c.last_name || ""}`.trim();
    return full || (c.name || "");
  }
  const value = c[tag];
  return value === undefined || value === null ? "" : String(value);
}

export function renderTemplate(text, contact) {
  return String(text || "").replace(TAG_PATTERN, (match, rawKey) => {
    const key = rawKey.toLowerCase();
    return KNOWN_TAGS.has(key) ? mergeValue(contact, key) : match;
  });
}
