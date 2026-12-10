/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/agency/suggestionModel.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Suggestions board (product ideas), the pure parts: statuses and categories, text checks, keyword tokens, search
 * ranking, the "trending" score, page-path stripping and list cursors. No Firestore here (functions/src/agency/ideas.js).
 *
 * src/lib/suggestionModel.js repeats the lists, the tag rules and the path stripping for the browser;
 * tests/suggestions-model.test.js fails when the two differ.
 */

/** Shape version of an `Idea` document. Older documents (no schema field) are upgraded by ideas.js. */
const { BRAND } = require("../../lib/brand.cjs"); // VPS: product name
const SCHEMA = 2;

const STATUSES = Object.freeze(["new", "under_review", "planned", "in_progress", "released", "not_planned"]);
const STATUS_LABELS = Object.freeze({
  new: "New", under_review: "Under review", planned: "Planned", in_progress: "In progress", released: "Released", not_planned: "Not planned",
});
/** Still to be worked on or decided. */
const OPEN_STATUSES = Object.freeze(["new", "under_review", "planned", "in_progress"]);
/** The author may change or delete their own post only in these. */
const EDITABLE_STATUSES = Object.freeze(["new", "under_review"]);

const CATEGORIES = Object.freeze([
  "contacts", "conversations", "calendars", "opportunities", "payments", "automation", "marketing", "sites", "reporting",
  "settings", "mobile", "integrations", "other",
]);
const PRIORITIES = Object.freeze(["urgent", "high", "medium", "low"]);
/** Where a post is: on the board, hidden by the team (spam), merged into another one, or deleted (soft). */
const BOARDS = Object.freeze(["live", "hidden", "merged", "deleted"]);
/** Sort key -> the field it orders by (always newest / highest first). */
const SORTS = Object.freeze({ trending: "trend", top: "votes", new: "created_at", updated: "updated_at" });

/** Statuses and categories used before the board grew (documents without `schema`). */
const LEGACY_STATUS = Object.freeze({ open: "new", done: "released", declined: "not_planned" });
const LEGACY_CATEGORY = Object.freeze({ general: "other", agency: "settings" });

const LIMITS = Object.freeze({
  titleMin: 6, titleMax: 120, bodyMax: 4000, commentMin: 2, commentMax: 2000, tags: 5, tagMin: 2, tagMax: 30,
  keywords: 240, links: 3, screenshots: 3, screenshotBytes: 1_500_000, noteMax: 2000, replyMax: 2000, statusNoteMax: 500,
  assigneeMax: 80, versionMax: 40, urlMax: 300, history: 40, pinned: 5,
});

const ANONYMOUS = "A user";
const TEAM_NAME = BRAND.productTeam; // VPS: product name

class IdeaError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = "IdeaError";
    this.code = code;
    if (details) this.details = details;
  }
}
const bad = (message, details) => new IdeaError("invalid-argument", message, details);

const normalizeStatus = (s) => (STATUSES.includes(s) ? s : LEGACY_STATUS[s] || "new");
const normalizeCategory = (c) => (CATEGORIES.includes(c) ? c : LEGACY_CATEGORY[c] || "other");

// ------------------------------------------------------------------ text ----

/** Plain text: control characters out, line ends unified, trimmed. `multiline: false` also folds white space. */
function plainText(value, { multiline = false } = {}) {
  let s = typeof value === "string" ? value.normalize("NFC") : "";
  s = s.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f​-‏‪-‮⁠-⁩﻿]/g, "");
  s = multiline ? s.replace(/[^\S\n]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n") : s.replace(/\s+/g, " ");
  return s.trim();
}

const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
const PHONE = /(?<![\p{L}\p{N}/=#.])\+?\d(?:[\s().-]{0,2}\d){9,14}(?![\p{L}\p{N}])/gu;
/** "2026-11-25 10:30" has ten digits too: groups that read as a date stay. */
function looksLikeDate(match) {
  const groups = match.split(/\D+/).filter(Boolean);
  return groups.some((g) => /^(19|20)\d\d$/.test(g)) && groups.length >= 3 && groups.every((g) => g.length <= 4);
}
/** The board is seen by every company on the platform: e-mail addresses and phone numbers are taken out of posts. */
function maskPersonal(text) {
  return String(text || "")
    .replace(EMAIL, "[email removed]")
    .replace(PHONE, (m) => (looksLikeDate(m) ? m : "[number removed]"));
}

const LINK = /(?:https?:\/\/|www\.)\S+/gi;

function checkText(value, field, { min = 0, max, multiline = false }) {
  const s = maskPersonal(plainText(value, { multiline }));
  if (s.length < min) throw bad(`${field} must be at least ${min} characters.`);
  if (s.length > max) throw bad(`${field} must be at most ${max} characters.`);
  return s;
}

/** Obvious junk: long runs of one character, a pile of links, a link as the title, a title without words. */
function assertNotSpam({ title = "", body = "" }) {
  const all = `${title}\n${body}`;
  if (/(\S)\1{11,}/u.test(all)) throw bad("That looks like a typing accident: it repeats the same character many times.");
  if ((all.match(LINK) || []).length > LIMITS.links) throw bad(`Please use at most ${LIMITS.links} links.`);
  if (LINK.test(title)) { LINK.lastIndex = 0; throw bad("Put links in the description, not in the title."); }
  LINK.lastIndex = 0;
  if (title && !/\p{L}/u.test(title)) throw bad("The title needs words.");
}

/** Same title written differently (case, punctuation, spaces) -> the same key. */
const titleKey = (title) => words(title).join(" ").slice(0, 120);

// ------------------------------------------------------------------ tags ----

/** "  Bulk Edit!! " -> "bulk-edit"; "" when nothing usable is left. */
function normalizeTag(value) {
  const s = plainText(value).toLowerCase().replace(/^#+/, "").replace(/[^\p{L}\p{M}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, LIMITS.tagMax).replace(/-+$/, "");
  if (s.length < LIMITS.tagMin) return "";
  if (/^\d{5,}$/.test(s.replace(/-/g, ""))) return ""; // a number is never a keyword (and may be somebody's phone)
  return s;
}

function cleanTags(list) {
  const out = [];
  for (const t of Array.isArray(list) ? list.slice(0, 40) : []) {
    const tag = normalizeTag(t);
    if (tag && !out.includes(tag)) out.push(tag);
  }
  if (out.length > LIMITS.tags) throw bad(`Use at most ${LIMITS.tags} keywords.`);
  return out;
}

// ---------------------------------------------------------------- keywords --

const MIN_PREFIX = 3;
const MAX_TOKEN = 12;
// Carry no meaning: never stored, never searched.
const STOP = new Set(("a an and are as at be been but by can could did do does for from had has have how i if in into is it its just me my "
  + "no not of on or our so that the their them then there these they this to too us was we were what when where which while who will with would you your").split(" "));
// Part of nearly every suggestion: searchable, but two posts are not alike because both say "please add an option".
const NOISE = new Set("add added adding allow able ability also better enable feature give improve improvement make need new option please provide should show support suggestion use user want way".split(" "));

/** Lower-cased words (letters and digits of any script; Latin accents removed). */
function words(text) {
  return String(text || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").normalize("NFC")
    .split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
}

/** Light English singular, so "calendars" finds "calendar". Other scripts are left alone. */
function stem(w) {
  if (!/^[a-z]+$/.test(w)) return w;
  if (w.length > 4 && w.endsWith("ies")) return `${w.slice(0, -3)}y`;
  if (w.length > 4 && /(ches|shes|xes|sses|zes)$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s") && !/(ss|us|is)$/.test(w)) return w.slice(0, -1);
  return w;
}

const keep = (w) => w.length >= 2 && !STOP.has(w);

/**
 * The bounded `keywords` array of a post: whole words and their prefixes (3 letters up), title and tags first, then the
 * description while there is room. Searched with array-contains-any.
 */
function keywordsFor({ title = "", tags = [], body = "" }) {
  const out = new Set();
  const addWhole = (w) => { if (out.size < LIMITS.keywords) out.add(w.slice(0, MAX_TOKEN)); };
  const addPrefixes = (w) => { for (let n = MIN_PREFIX; n < Math.min(w.length, MAX_TOKEN); n++) addWhole(w.slice(0, n)); };
  const main = [...new Set([title, ...(tags || [])].flatMap(words).filter(keep))];
  const rest = [...new Set(words(body).filter(keep))].filter((w) => !main.includes(w));
  for (const list of [main, rest]) {
    for (const w of list) { addWhole(stem(w)); addWhole(w); }
    for (const w of list) { addPrefixes(w); addPrefixes(stem(w)); }
  }
  return [...out];
}

/** The words of a search, at most 10: { raw, stem }. */
function searchWords(text) {
  const seen = new Set();
  const out = [];
  for (const raw of words(text)) {
    if (!keep(raw) || seen.has(stem(raw))) continue;
    seen.add(stem(raw));
    out.push({ raw, stem: stem(raw) });
    if (out.length >= 10) break;
  }
  return out;
}

/** Tokens for array-contains-any (at most 30 values, Firestore's limit). */
function searchTokens(list) {
  return [...new Set((list || []).flatMap((w) => [w.stem.slice(0, MAX_TOKEN), w.raw.slice(0, MAX_TOKEN)]))].slice(0, 30);
}

/** For "already suggested?": the words that say something, unless there are no others. */
function meaningfulWords(list) {
  const rest = (list || []).filter((w) => !NOISE.has(w.raw) && !NOISE.has(w.stem));
  return rest.length ? rest : list || [];
}

/** A text as { set (words and their stems), list (distinct words) }, so hundreds of posts are ranked quickly. */
function wordIndex(...texts) {
  const list = [...new Set(texts.flatMap(words))];
  return { list, set: new Set(list.flatMap((w) => [w, stem(w)])) };
}
/** 2 = the word itself, 1 = a word starting with it, 0 = not there. */
function wordHit(index, w) {
  if (index.set.has(w.raw) || index.set.has(w.stem)) return 2;
  const prefix = w.stem.length >= MIN_PREFIX ? w.stem : w.raw;
  return index.list.some((d) => d.startsWith(prefix) || d.startsWith(w.raw)) ? 1 : 0;
}

/** How well a post matches the search words: { score, coverage (0..1), inTitle (words found in the title or tags) }. */
function matchIdea(idea, list, { phrase = "" } = {}) {
  if (!list.length) return { score: 0, coverage: 0, inTitle: 0 };
  const title = wordIndex(idea.title);
  const tags = wordIndex(...(idea.tags || []));
  const body = wordIndex(String(idea.body || "").slice(0, 2000));
  let score = 0;
  let hits = 0;
  let inTitle = 0;
  for (const w of list) {
    const t = wordHit(title, w);
    const g = wordHit(tags, w);
    const b = t === 2 && g === 2 ? 0 : wordHit(body, w);
    if (t || g) inTitle += 1;
    if (t || g || b) hits += 1;
    score += [0, 4, 6][t] + [0, 3, 5][g] + [0, 1, 1.5][b];
  }
  const coverage = hits / list.length;
  const p = words(phrase).join(" ");
  if (p.includes(" ") && words(idea.title).join(" ").includes(p)) score += 6;
  return { score: score * coverage * coverage, coverage, inTitle }; // a post with every word beats one with some
}

/** Best match first; votes break near-ties (they never outweigh a better match). */
function rankIdeas(docs, list, { phrase = "" } = {}) {
  return (docs || [])
    .map((d) => ({ d, m: matchIdea(d, list, { phrase }) }))
    .filter((x) => x.m.score > 0)
    .map((x) => ({ ...x, total: x.m.score + Math.min(1.5, Math.log2(1 + (Number(x.d.votes) || 0)) * 0.15) * x.m.coverage ** 2 }))
    .sort((a, b) => b.total - a.total || (Number(b.d.votes) || 0) - (Number(a.d.votes) || 0) || String(a.d.id).localeCompare(String(b.d.id)));
}

/** Ranked posts that are probably about the same thing. */
function similarIdeas(docs, text, { limit = 5 } = {}) {
  const list = meaningfulWords(searchWords(text));
  if (!list.length) return [];
  return rankIdeas(docs, list, { phrase: text })
    .filter(({ m }) => m.inTitle >= 1 && (m.coverage >= 0.5 || m.inTitle >= 2))
    .slice(0, limit)
    .map((x) => x.d);
}

// ---------------------------------------------------------------- trending --

const HALF_LIFE_MS = 7 * 24 * 3600 * 1000;
const EPOCH_MS = Date.UTC(2026, 0, 1);
const round6 = (n) => Math.round(n * 1e6) / 1e6;
/** log2 of what one vote made at `ms` is worth: a vote counts half as much after a week. */
const heatAt = (ms) => ((Number(ms) || 0) - EPOCH_MS) / HALF_LIFE_MS;
const log2Add = (a, b) => Math.max(a, b) + Math.log2(1 + 2 ** (Math.min(a, b) - Math.max(a, b)));

/**
 * The `trend` field: log2 of the sum of every vote's weight. Because each vote keeps its relative weight for ever,
 * the order is right at any moment without recomputing anything.
 */
function addHeat(trend, ms, weight = 1) {
  const w = heatAt(ms) + Math.log2(weight);
  return round6(Number.isFinite(trend) ? log2Add(trend, w) : w);
}
/** Takes one vote made at `ms` out again. Never falls below a fraction of a vote made when the post was created. */
function removeHeat(trend, ms, createdMs) {
  const floor = heatAt(createdMs) - 6;
  const w = heatAt(ms);
  if (!Number.isFinite(trend) || w >= trend - 1e-6) return round6(floor);
  return round6(Math.max(floor, trend + Math.log2(1 - 2 ** (w - trend))));
}

// ------------------------------------------------------------ where it came from --

/** Every word that may appear in an app address. Anything else in a path is an id or a name and becomes ":id". */
const ROUTE_WORDS = new Set((
  "account platform launchpad dashboard contacts import pipelines campaigns automations reports sub-accounts config team snapshots reselling "
  + "add-ons affiliate templates ideas suggestions notifications settings custom conversations calendars opportunities payments documents ai-agents "
  + "marketing automation sites reputation reporting settings-account phone-system power-dialer recordings memberships media-storage app-marketplace mobile-app "
  + "agencies users no-access status support support-desk"
).split(" "));

/** "/account/AbC123/contacts/x9?tab=1" -> "/account/:id/contacts/:id". Path only; "" when it is not an app path. */
function stripPath(value) {
  const raw = typeof value === "string" ? value.split(/[?#]/)[0].trim() : "";
  if (!/^\/(?!\/)/.test(raw)) return "";
  const parts = raw.split("/").filter(Boolean).slice(0, 8);
  const out = parts.map((p, i) => (i > 0 && parts[i - 1] === "account" ? ":id" : ROUTE_WORDS.has(p) ? p : ":id"));
  return `/${out.join("/")}`.slice(0, 160);
}

const cleanVersion = (v) => (typeof v === "string" && /^[A-Za-z0-9][\w.+-]{0,39}$/.test(v.trim()) ? v.trim() : "");

/** A display name people may see: never an e-mail address or a phone number. */
function publicName(value) {
  const s = plainText(value).slice(0, 60);
  if (!s || s.includes("@") || /^\+?[\d\s().-]{6,}$/.test(s)) return "";
  return s;
}
function profileName(profile) {
  const p = profile || {};
  for (const c of [p.full_name, [p.first_name, p.last_name].filter(Boolean).join(" "), p.display_name, p.name]) {
    const n = publicName(c);
    if (n) return n;
  }
  return "";
}

/** https link or in-app path for the "Released in" note; "" otherwise. */
function cleanUrl(value) {
  const s = plainText(value).slice(0, LIMITS.urlMax);
  if (/^\/(?![/\\])[^\s\\]*$/.test(s)) return s;
  if (!/^https:\/\/[^\s"'<>\\]+$/i.test(s)) return "";
  try { return new URL(s).username ? "" : s; } catch { return ""; }
}

// ------------------------------------------------------------- screenshots --

/** The real type of an image, from its first bytes (what the browser said does not count). PNG, JPEG and WebP only. */
function imageType(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24) return null;
  if (buf.readUInt32BE(0) === 0x89504e47 && buf.readUInt32BE(4) === 0x0d0a1a0a) return { type: "image/png", ext: "png" };
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { type: "image/jpeg", ext: "jpg" };
  if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return { type: "image/webp", ext: "webp" };
  return null;
}

/** [{ data: base64 }] -> [{ buffer, type, ext }]. Throws on anything that is not a small PNG / JPEG / WebP. */
function decodeScreenshots(list) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) throw bad("Screenshots are not readable.");
  if (list.length > LIMITS.screenshots) throw bad(`Add at most ${LIMITS.screenshots} screenshots.`);
  return list.map((s) => {
    const b64 = typeof s?.data === "string" ? s.data : "";
    if (!b64 || b64.length > Math.ceil(LIMITS.screenshotBytes / 3) * 4 + 4) throw bad(`Each screenshot must be under ${Math.round(LIMITS.screenshotBytes / 100000) / 10} MB.`);
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw bad("A screenshot could not be read.");
    const buffer = Buffer.from(b64, "base64");
    const kind = imageType(buffer);
    if (!kind) throw bad("Screenshots must be PNG, JPG or WebP images.");
    if (buffer.length > LIMITS.screenshotBytes) throw bad(`Each screenshot must be under ${Math.round(LIMITS.screenshotBytes / 100000) / 10} MB.`);
    return { buffer, ...kind };
  });
}

// ----------------------------------------------------------------- cursors --

const encodeCursor = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
function decodeCursor(s) {
  if (typeof s !== "string" || !s || s.length > 400) return null;
  try {
    const v = JSON.parse(Buffer.from(s, "base64url").toString("utf8"));
    return Array.isArray(v) && v.length === 2 && ["string", "number"].includes(typeof v[0]) && ["string", "number"].includes(typeof v[1]) ? v : null;
  } catch {
    return null;
  }
}

/** What a list request may ask for; anything unknown falls back to the default. */
function listParams(data = {}, { admin = false } = {}) {
  const one = (v, allowed) => (allowed.includes(v) ? v : null);
  const status = data.status === "open" && admin ? "open" : one(LEGACY_STATUS[data.status] || data.status, STATUSES);
  return {
    search: plainText(data.search).slice(0, 120),
    status,
    category: one(data.category, CATEGORIES),
    tag: normalizeTag(data.tag) || null,
    sort: SORTS[data.sort] ? data.sort : null, // null: best match while searching, else trending
    scope: one(data.scope, ["mine", "voted"]),
    board: admin ? one(data.board, BOARDS) || "live" : "live",
    priority: admin ? one(data.priority, [...PRIORITIES, "none"]) : null,
    assignee: admin ? plainText(data.assignee).slice(0, LIMITS.assigneeMax) || null : null,
    limit: Math.max(1, Math.min(admin ? 50 : 30, Math.floor(Number(data.limit)) || 20)),
    cursor: decodeCursor(data.cursor),
  };
}

module.exports = {
  SCHEMA, STATUSES, STATUS_LABELS, OPEN_STATUSES, EDITABLE_STATUSES, CATEGORIES, PRIORITIES, BOARDS, SORTS, LEGACY_STATUS,
  LEGACY_CATEGORY, LIMITS, ANONYMOUS, TEAM_NAME, IdeaError, bad,
  normalizeStatus, normalizeCategory, plainText, maskPersonal, checkText, assertNotSpam, titleKey, normalizeTag, cleanTags,
  words, stem, keywordsFor, searchWords, searchTokens, meaningfulWords, matchIdea, rankIdeas, similarIdeas,
  heatAt, addHeat, removeHeat, ROUTE_WORDS, stripPath, cleanVersion, publicName, profileName, cleanUrl,
  imageType, decodeScreenshots, encodeCursor, decodeCursor, listParams,
};
