/** Tag names like functions/src/contacts/accountTagList.js: trimmed, single-spaced, compared ignoring case, first spelling kept. */
export const MAX_TAGS_PER_CONTACT = 200;

export const cleanTagName = (t) => (typeof t === "string" || typeof t === "number" ? String(t).trim().replace(/\s+/g, " ").slice(0, 100) : "");
export const tagKey = (t) => cleanTagName(t).toLowerCase();

/** Clean names, once each (first spelling). Accepts an array or "a, b" text. */
export function cleanTags(tags) {
  const list = Array.isArray(tags) ? tags : typeof tags === "string" ? tags.split(/[,;]/) : [];
  const seen = new Set();
  const out = [];
  for (const t of list) {
    const name = cleanTagName(t);
    const key = name.toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
    if (out.length >= MAX_TAGS_PER_CONTACT) break;
  }
  return out;
}
