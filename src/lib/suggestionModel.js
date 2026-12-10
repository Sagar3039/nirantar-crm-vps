/**
 * Suggestions board in the browser: labels, the keyword rules, path stripping, filters in the address bar, CSV rows.
 * Pure (no React, no Firebase): importable from Node tests. The server decides everything again
 * (functions/src/agency/suggestionModel.js); tests/suggestions-model.test.js fails when the two lists differ.
 */
import { lt } from "./libText.js";

export const STATUSES = ["new", "under_review", "planned", "in_progress", "released", "not_planned"];
export const STATUS_META = {
  new: { get label() { return lt("suggestions.status_meta.new", {}, "New"); }, tone: "neutral" },
  under_review: { get label() { return lt("suggestions.status_meta.under_review", {}, "Under review"); }, tone: "amber" },
  planned: { get label() { return lt("suggestions.status_meta.planned", {}, "Planned"); }, tone: "blue" },
  in_progress: { get label() { return lt("suggestions.status_meta.in_progress", {}, "In progress"); }, tone: "blue" },
  released: { get label() { return lt("suggestions.status_meta.released", {}, "Released"); }, tone: "green" },
  not_planned: { get label() { return lt("suggestions.status_meta.not_planned", {}, "Not planned"); }, tone: "red" },
};
export const EDITABLE_STATUSES = ["new", "under_review"];

export const CATEGORIES = [
  "contacts", "conversations", "calendars", "opportunities", "payments", "automation", "marketing", "sites", "reporting",
  "settings", "mobile", "integrations", "other",
];
export const PRIORITIES = ["urgent", "high", "medium", "low"];
export const BOARDS = {
  get live() { return lt("suggestions.boards.live", {}, "On the board"); },
  get hidden() { return lt("suggestions.boards.hidden", {}, "Hidden"); },
  get merged() { return lt("suggestions.boards.merged", {}, "Merged"); },
  get deleted() { return lt("suggestions.boards.deleted", {}, "Deleted"); },
};

export const LIMITS = {
  titleMin: 6, titleMax: 120, bodyMax: 4000, commentMin: 2, commentMax: 2000, tags: 5, tagMin: 2, tagMax: 30,
  screenshots: 3, screenshotBytes: 1_500_000, noteMax: 2000, replyMax: 2000, statusNoteMax: 500, assigneeMax: 80, versionMax: 40, urlMax: 300,
};

export const statusMeta = (s) => STATUS_META[s] || STATUS_META.new;

/** "in_progress" -> "In progress", "opportunities" -> "Opportunities". */
export function labelOf(key) {
  const s = String(key || "").replace(/[_-]+/g, " ").trim();
  return s ? s[0].toUpperCase() + s.slice(1) : "";
}

/** A category's label in the person's language ("opportunities" -> "Opportunities"); the key itself is what is saved. */
export const categoryLabel = (key) => (CATEGORIES.includes(key) ? lt(`suggestions.categories.${key}`, {}, labelOf(key)) : labelOf(key));
/** A priority's label in the person's language ("urgent" -> "Urgent"). */
export const priorityLabel = (key) => (PRIORITIES.includes(key) ? lt(`suggestions.priorities.${key}`, {}, labelOf(key)) : labelOf(key));

// ------------------------------------------------------------------ keywords ----

/** "  Bulk Edit!! " -> "bulk-edit"; "" when nothing usable is left. Same rule as the server. */
export function normalizeTag(value) {
  const s = String(value ?? "").normalize("NFC").trim().toLowerCase().replace(/^#+/, "")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, LIMITS.tagMax).replace(/-+$/, "");
  if (s.length < LIMITS.tagMin) return "";
  if (/^\d{5,}$/.test(s.replace(/-/g, ""))) return "";
  return s;
}

/** Adds typed text (may hold several, separated by commas or line ends) to a list of keywords. */
export function addTags(list, text) {
  const out = [...(list || [])];
  for (const part of String(text || "").split(/[,;\n]+/)) {
    const tag = normalizeTag(part);
    if (tag && !out.includes(tag) && out.length < LIMITS.tags) out.push(tag);
  }
  return out;
}

/** Popular keywords to offer while somebody types one: those starting with it first, then those containing it. */
export function tagSuggestions(popular, typed, chosen = [], limit = 8) {
  const needle = normalizeTag(typed) || String(typed || "").trim().toLowerCase();
  const free = (popular || []).filter((t) => !chosen.includes(t.tag));
  if (!needle) return free.slice(0, limit);
  const starts = free.filter((t) => t.tag.startsWith(needle));
  const contains = free.filter((t) => !t.tag.startsWith(needle) && t.tag.includes(needle));
  return [...starts, ...contains].slice(0, limit);
}

// ------------------------------------------------------------------ where it was posted from ----

const ROUTE_WORDS = new Set((
  "account platform launchpad dashboard contacts import pipelines campaigns automations reports sub-accounts config team snapshots reselling "
  + "add-ons affiliate templates ideas suggestions notifications settings custom conversations calendars opportunities payments documents ai-agents "
  + "marketing automation sites reputation reporting settings-account phone-system power-dialer recordings memberships media-storage app-marketplace mobile-app "
  + "agencies users no-access status support support-desk"
).split(" "));
export const routeWords = () => [...ROUTE_WORDS];

/** "/account/AbC123/contacts/x9?tab=1" -> "/account/:id/contacts/:id": the page, without anybody's ids. */
export function stripPath(value) {
  const raw = typeof value === "string" ? value.split(/[?#]/)[0].trim() : "";
  if (!/^\/(?!\/)/.test(raw)) return "";
  const parts = raw.split("/").filter(Boolean).slice(0, 8);
  const out = parts.map((p, i) => (i > 0 && parts[i - 1] === "account" ? ":id" : ROUTE_WORDS.has(p) ? p : ":id"));
  return `/${out.join("/")}`.slice(0, 160);
}

/** The board's address for the place somebody is in (sub-account, else the agency page). */
export function boardPathFor(pathname) {
  const m = /^\/account\/([^/?#]+)/.exec(String(pathname || ""));
  return m ? `/account/${m[1]}/suggestions` : "/ideas";
}

/** Where a neutral /suggestions/:id link takes this person, or null when they have no place to open it. */
export function suggestionHome(user, id) {
  const q = id ? `?s=${encodeURIComponent(id)}` : "";
  if (user?.hasAgencyAccess || user?.isPlatformAdmin) return `/ideas${q}`;
  const assigned = Array.isArray(user?.assigned_subaccounts) ? user.assigned_subaccounts : [];
  const access = user?.subaccount_access && typeof user.subaccount_access === "object" ? user.subaccount_access : {};
  const open = [...assigned, ...Object.keys(access)].find((a) => access[a]?.status !== "suspended");
  return open ? `/account/${open}/suggestions${q}` : null;
}

/** The link to share: it names the suggestion and nothing else. */
export const shareUrl = (origin, id) => `${String(origin || "").replace(/\/+$/, "")}/suggestions/${encodeURIComponent(id)}`;

// ------------------------------------------------------------------ filters ----

export const SORTS = [
  { key: "trending", get label() { return lt("suggestions.sorts.trending", {}, "Trending"); } },
  { key: "top", get label() { return lt("suggestions.sorts.top", {}, "Top"); } },
  { key: "new", get label() { return lt("suggestions.sorts.new", {}, "New"); } },
  { key: "updated", get label() { return lt("suggestions.sorts.updated", {}, "Recently updated"); } },
];
export const VIEWS = [
  { key: "all", get label() { return lt("suggestions.views.all", {}, "All"); } },
  { key: "mine", get label() { return lt("suggestions.views.mine", {}, "My posts"); } },
  { key: "voted", get label() { return lt("suggestions.views.voted", {}, "My votes"); } },
];

const pick = (v, allowed, fallback) => (allowed.includes(v) ? v : fallback);

/** The board's filters as kept in the address bar (?q= &tag= &status= &category= &sort= &view=). */
export function readFilters(params) {
  const get = (k) => (typeof params?.get === "function" ? params.get(k) : params?.[k]) || "";
  return {
    search: get("q").slice(0, 120),
    tag: normalizeTag(get("tag")),
    status: pick(get("status"), STATUSES, ""),
    category: pick(get("category"), CATEGORIES, ""),
    sort: pick(get("sort"), SORTS.map((s) => s.key), ""),
    view: pick(get("view"), ["mine", "voted"], "all"),
  };
}

/** The same filters written back, keeping every other parameter except the opened suggestion. */
export function writeFilters(params, changes) {
  const next = new URLSearchParams(params);
  const f = { ...readFilters(next), ...changes };
  const set = (k, v) => (v ? next.set(k, v) : next.delete(k));
  set("q", String(f.search || "").slice(0, 120));
  set("tag", normalizeTag(f.tag));
  set("status", f.status);
  set("category", f.category);
  set("sort", f.sort);
  set("view", f.view === "all" ? "" : f.view);
  next.delete("s");
  return next;
}

export const hasFilters = (f) => Boolean(f.search || f.tag || f.status || f.category || f.view !== "all");

/** What the `list` action is asked for. Without a chosen order a search is sorted by best match, else by trend. */
export function listPayload(f, cursor = null) {
  return {
    ...(f.search.trim() ? { search: f.search.trim() } : {}),
    ...(f.tag ? { tag: f.tag } : {}),
    ...(f.status ? { status: f.status } : {}),
    ...(f.category ? { category: f.category } : {}),
    ...(f.sort ? { sort: f.sort } : {}),
    ...(f.view !== "all" ? { scope: f.view } : {}),
    ...(cursor ? { cursor } : {}),
  };
}

/** Adds a page without repeating anything (a vote can move a post between pages). */
export function appendPage(items, page) {
  const have = new Set(items.map((i) => i.id));
  return [...items, ...page.filter((i) => !have.has(i.id))];
}

/** The same row with the vote flipped, shown before the server has answered. */
export function withVote(item, up) {
  if (!item || item.voted === up) return item;
  return { ...item, voted: up, following: up ? true : item.mine && item.following, votes: Math.max(0, (Number(item.votes) || 0) + (up ? 1 : -1)) };
}

// ------------------------------------------------------------------ the form ----

/** { field: message } for what the server would refuse; {} when it can be sent. */
export function draftErrors(draft) {
  const out = {};
  const title = String(draft?.title || "").replace(/\s+/g, " ").trim();
  if (title.length < LIMITS.titleMin) out.title = lt("suggestions.draft_errors.title_short", { min: LIMITS.titleMin }, "Write at least {{min}} characters.");
  else if (title.length > LIMITS.titleMax) out.title = lt("suggestions.draft_errors.too_long", { max: LIMITS.titleMax }, "Use at most {{max}} characters.");
  else if (!/\p{L}/u.test(title)) out.title = lt("suggestions.draft_errors.title_words", {}, "The title needs words.");
  if (String(draft?.body || "").length > LIMITS.bodyMax) out.body = lt("suggestions.draft_errors.too_long", { max: LIMITS.bodyMax }, "Use at most {{max}} characters.");
  return out;
}

/** Search text worth sending while somebody types: three letters or a keyword. */
export const similarText = (title, tags) => (String(title || "").replace(/[^\p{L}\p{N}]+/gu, "").length >= 3 || (tags || []).length > 0);

// ------------------------------------------------------------------ dates and export ----

/** "just now", "5 min ago", "3 h ago", "2 days ago", then a date. */
export function relativeTime(value, now = Date.now()) {
  const ms = Date.parse(value || "");
  if (!Number.isFinite(ms)) return "";
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return lt("suggestions.relative.now", {}, "just now");
  if (s < 3600) return lt("suggestions.relative.minutes", { count: Math.floor(s / 60) }, { one: "{{count}} min ago", other: "{{count}} min ago" });
  if (s < 86400) return lt("suggestions.relative.hours", { count: Math.floor(s / 3600) }, { one: "{{count}} h ago", other: "{{count}} h ago" });
  const days = Math.floor(s / 86400);
  if (days < 14) return lt("suggestions.relative.days", { count: days }, { one: "{{count}} day ago", other: "{{count}} days ago" });
  return new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

/** Console rows -> CSV rows (header first). Formula characters are handled by src/lib/csv.js toCsv. */
export function suggestionCsvRows(items) {
  const head = ["ID", "Title", "Description", "Status", "Priority", "Assignee", "Category", "Keywords", "Votes", "Comments", "Author", "Place", "Posted from", "App version", "Released in", "Release link", "Merged into", "Created", "Updated"];
  return [head, ...(items || []).map((i) => [
    i.id, i.title, i.body, statusMeta(i.status).label, labelOf(i.priority), i.assignee, labelOf(i.category), (i.tags || []).join(", "), i.votes, i.comment_count,
    i.author, BOARDS[i.board] || i.board, i.page_path, i.app_version, i.release?.version || "", i.release?.url || "", i.merged_into || "", i.created_at, i.updated_at,
  ])];
}
