/**
 * Tag names: one rule for "is this the same tag?" everywhere a person types one. "Lead", "lead " and " LEAD" are the
 * same tag: compared trimmed, ignoring case and repeated spaces. The first spelling seen wins, so picking or typing an
 * existing tag keeps the sub-account's spelling instead of adding a near-duplicate.
 *
 * Pure functions (no Firebase): used by the TagSuggestInput combobox, the contact forms, the import and its tests.
 */

/** The comparison key of a tag: trimmed, single-spaced, lower-case. "" for nothing. */
export function tagKey(tag) {
  return String(tag ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

/** A tag as it is stored: trimmed and single-spaced (case kept). "" for nothing. */
export function cleanTagName(tag) {
  return typeof tag === "string" || typeof tag === "number" ? String(tag).trim().replace(/\s+/g, " ") : "";
}

/** The name of a tag given as a string or as a { name } record (tags_meta, the Tag collection). */
export const tagNameOf = (t) => cleanTagName(t && typeof t === "object" ? t.name : t);

/** All the tags of the given lists, once each (first spelling wins), in order. Blank entries are dropped. */
export function mergeTags(...lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    for (const t of Array.isArray(list) ? list : []) {
      const name = tagNameOf(t);
      const key = tagKey(name);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(name);
    }
  }
  return out;
}

/**
 * `known` (records { name, ... } or strings, as useAccountTags gives them) with the `added` names that are not in it
 * yet appended as { name } - a tag just typed in this tab, suggested before the server adds it to the saved list.
 * Returns `known` itself when nothing is new.
 */
export function withAddedTags(known, added) {
  const list = Array.isArray(known) ? known : [];
  const seen = new Set(list.map((t) => tagKey(tagNameOf(t))));
  const extra = [];
  for (const name of mergeTags(Array.isArray(added) ? added : [added])) {
    const key = tagKey(name);
    if (seen.has(key)) continue;
    seen.add(key);
    extra.push({ name });
  }
  return extra.length ? [...list, ...extra] : list;
}

/** The existing spelling of `typed` among `known` (strings or { name }), or null when it is a new tag. */
export function existingTag(known, typed) {
  const key = tagKey(typed);
  if (!key) return null;
  for (const t of Array.isArray(known) ? known : []) {
    const name = tagNameOf(t);
    if (tagKey(name) === key) return name;
  }
  return null;
}

/**
 * What typed text becomes when committed: each comma / semicolon separated part trimmed and, when it matches a known
 * tag, written the way that tag is. Returned as "a, b" (what addTagsCaseInsensitive takes). "" when nothing is left.
 */
export function canonicalTagText(text, known) {
  const parts = String(text ?? "").split(/[,;]/).map(cleanTagName).filter(Boolean);
  return mergeTags(parts.map((p) => existingTag(known, p) || p)).join(", ");
}

/**
 * The suggestions for typed text: known tags whose name STARTS with it (A-Z), then those that only contain it.
 * Tags in `exclude` (already on the record) are left out; so is an exact match when `hideExact` is set.
 * Empty text: every known tag (A-Z) when `showAllWhenEmpty`, else nothing.
 * known: strings or { name, ... } records; returns the records ({ name, ...meta }), at most `limit`.
 */
export function tagSuggestions(known, typed, { exclude = [], limit = 50, showAllWhenEmpty = false } = {}) {
  const q = tagKey(typed);
  const skip = new Set((Array.isArray(exclude) ? exclude : []).map(tagKey));
  const seen = new Set();
  const starts = [];
  const contains = [];
  for (const t of Array.isArray(known) ? known : []) {
    const name = tagNameOf(t);
    const key = tagKey(name);
    if (!key || seen.has(key) || skip.has(key)) continue;
    seen.add(key);
    const rec = t && typeof t === "object" ? { ...t, name } : { name };
    if (!q) { if (showAllWhenEmpty) starts.push(rec); continue; }
    if (key.startsWith(q)) starts.push(rec);
    else if (key.includes(q)) contains.push(rec);
  }
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  return [...starts.sort(byName), ...contains.sort(byName)].slice(0, Math.max(0, limit));
}

/* ── Tags from data: a CSV "Tags" column, "Also add value as a tag", "Tag by field value" ─────────────────────── */

/** What separates several tags in one cell: GoHighLevel exports "VIP, Lead"; ";", "|" and line breaks work too. */
export const TAG_CELL_SEPARATORS = /[,;|\r\n]+/;
/** Longest tag kept (the server's limit, server/src/lib/tags.js). */
export const MAX_TAG_LENGTH = 100;
const EDGE_QUOTES = /^["'“”‘’`]+|["'“”‘’`]+$/g;

/** One value as a tag: trimmed, single-spaced, without wrapping quotes, at most MAX_TAG_LENGTH. "" for nothing. */
export function cleanTagValue(value) {
  if (value === null || value === undefined || typeof value === "object" || typeof value === "boolean") return "";
  return cleanTagName(cleanTagName(value).replace(EDGE_QUOTES, "")).slice(0, MAX_TAG_LENGTH).trim();
}

/**
 * The tags in one cell: `split` (default) cuts it on , ; | and line breaks; each part is cleaned (cleanTagValue) and
 * kept once (first spelling). A list (a multi-value custom field) gives one entry per item. Empty parts give nothing.
 */
export function splitTagCell(cell, { split = true } = {}) {
  const values = Array.isArray(cell) ? cell : [cell];
  const parts = [];
  for (const v of values) {
    const text = typeof v === "number" ? String(v) : typeof v === "string" ? v : "";
    if (!text) continue;
    for (const p of split ? text.split(TAG_CELL_SEPARATORS) : [text]) parts.push(cleanTagValue(p));
  }
  return mergeTags(parts);
}

/** A value with the optional prefix: ("Florida", "State:") -> "State: Florida". "" when the value is empty. */
export function tagFromValue(value, prefix = "") {
  const v = cleanTagValue(value);
  if (!v) return "";
  const p = cleanTagName(prefix);
  return (p ? cleanTagName(`${p} ${v}`) : v).slice(0, MAX_TAG_LENGTH).trim();
}

/** The tags a cell gives with "Also add value as a tag": { prefix, split } (split off: the whole cell is one tag). */
export function tagsFromCell(cell, { prefix = "", split = false } = {}) {
  return mergeTags(splitTagCell(cell, { split }).map((v) => tagFromValue(v, prefix)));
}

/**
 * How many rows each tag lands on, for a preview: cells -> [{ name, count }] most first (then A-Z). Spellings of one
 * tag count together under the sub-account's spelling (`known`), else the spelling seen most often.
 */
export function tagCounts(cells, opts = {}, known = []) {
  const byKey = new Map();
  for (const cell of cells || []) {
    for (const name of tagsFromCell(cell, opts)) {
      const key = tagKey(name);
      const e = byKey.get(key) || { count: 0, spellings: new Map() };
      e.count++;
      e.spellings.set(name, (e.spellings.get(name) || 0) + 1);
      byKey.set(key, e);
    }
  }
  const out = [];
  for (const [, e] of byKey) {
    const first = [...e.spellings.keys()][0];
    const best = existingTag(known, first) || [...e.spellings.entries()].sort((a, b) => b[1] - a[1])[0][0];
    out.push({ name: best, count: e.count });
  }
  return out.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/** "Will create 3 tags, e.g. Florida (320), Texas (210), Ohio (12)" (nothing to add: a plain sentence). */
export function tagPreviewText(counts, { sample = 3 } = {}) {
  const list = Array.isArray(counts) ? counts : [];
  if (!list.length) return "No tags: every cell in this column is empty.";
  const e = list.slice(0, sample).map((t) => `${t.name} (${t.count.toLocaleString("en-US")})`).join(", ");
  return `Will create ${list.length.toLocaleString("en-US")} tag${list.length === 1 ? "" : "s"}, e.g. ${e}${list.length > sample ? "…" : ""}`;
}
