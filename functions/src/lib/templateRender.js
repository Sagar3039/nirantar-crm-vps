/**
 * Merge-tag rendering for Email / SMS templates.
 *
 * Mirrors src/lib/templateRender.js on the client so a template previews in
 * the browser exactly as the workflow engine will send it. Only the tags
 * listed in MERGE_TAGS are replaced; anything else in {{double braces}} is
 * left untouched so typos are visible instead of silently disappearing.
 */

const MERGE_TAGS = Object.freeze([
  { tag: "first_name", label: "First Name" },
  { tag: "last_name", label: "Last Name" },
  { tag: "full_name", label: "Full Name" },
  { tag: "email", label: "Email" },
  { tag: "phone", label: "Phone" },
  { tag: "company", label: "Company" },
  { tag: "job_title", label: "Job Title" },
]);

const KNOWN_TAGS = new Set(MERGE_TAGS.map((t) => t.tag));
const TAG_PATTERN = /\{\{\s*([a-zA-Z_]+)\s*\}\}/g;

function mergeValue(contact, tag) {
  const c = contact || {};
  if (tag === "full_name") {
    return `${c.first_name || ""} ${c.last_name || ""}`.trim();
  }
  const value = c[tag];
  return value === undefined || value === null ? "" : String(value);
}

function renderTemplate(text, contact) {
  return String(text || "").replace(TAG_PATTERN, (match, rawKey) => {
    const key = rawKey.toLowerCase();
    return KNOWN_TAGS.has(key) ? mergeValue(contact, key) : match;
  });
}

module.exports = { MERGE_TAGS, renderTemplate };
