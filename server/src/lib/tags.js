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

/* Tags from data (src/lib/tagNames.js has the browser copy; test/tagsFromData.test.js checks they agree). */
export const TAG_CELL_SEPARATORS = /[,;|\r\n]+/;
const EDGE_QUOTES = /^["'“”‘’`]+|["'“”‘’`]+$/g;

/** One value as a tag: trimmed, single-spaced, without wrapping quotes, at most 100 characters. "" for nothing. */
export function cleanTagValue(value) {
  if (value === null || value === undefined || typeof value === "object" || typeof value === "boolean") return "";
  const s = String(value).trim().replace(/\s+/g, " ").replace(EDGE_QUOTES, "");
  return cleanTagName(s).trim();
}

/** The tags in one cell or list: split on , ; | and line breaks (unless split is false), cleaned, once each. */
export function splitTagCell(cell, { split = true } = {}) {
  const parts = [];
  for (const v of Array.isArray(cell) ? cell : [cell]) {
    const text = typeof v === "number" ? String(v) : typeof v === "string" ? v : "";
    if (!text) continue;
    for (const p of split ? text.split(TAG_CELL_SEPARATORS) : [text]) parts.push(cleanTagValue(p));
  }
  return cleanTags(parts);
}

/** A value with the optional prefix: ("Florida", "State:") -> "State: Florida". "" when the value is empty. */
export function tagFromValue(value, prefix = "") {
  const v = cleanTagValue(value);
  if (!v) return "";
  const p = cleanTagName(prefix);
  return (p ? cleanTagName(`${p} ${v}`) : v).trim();
}

/**
 * The tag names as the sub-account spells them: `known` Map(tag key -> name) from account_tags; a tag it does not
 * have keeps the first spelling seen (and is added to `known`, so later rows of the same run reuse it).
 */
export function canonicalTags(names, known) {
  const out = [];
  const seen = new Set();
  for (const n of cleanTags(names)) {
    const key = tagKey(n);
    if (seen.has(key)) continue;
    seen.add(key);
    if (!known.has(key)) known.set(key, n);
    out.push(known.get(key));
  }
  return out;
}
