/**
 * Memberships (staff side): pure helpers shared by the builder, offers and members screens.
 * No Firebase here, so tests/memberships-model.test.js can run them under plain node.
 */
import { parseRFC4180Csv, escapeCsvField } from "../../../utils/csvHelper.js";

/** Same rule as functions/src/growth/memberships.js EMAIL_REGEX. */
export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const normalizeEmail = (v) => String(v || "").trim().toLowerCase();
export const isEmail = (v) => EMAIL_REGEX.test(normalizeEmail(v));

const intFmt = new Intl.NumberFormat();

/** A MemberAccess grant that still gives access (same as isActiveGrant on the server). */
export const isActiveGrant = (g) => Boolean(g) && !g.revoked_at && g.status !== "revoked";

/** "1 lesson", "2 lessons", "1,204 members". */
export function plural(n, one, many = `${one}s`) {
  const num = Number(n) || 0;
  return `${intFmt.format(num)} ${num === 1 ? one : many}`;
}

/** Curly-quoted names for dialog titles (“Gold Plan”) and labels (‘Intro’). */
export const dq = (s) => `“${String(s ?? "").trim() || "Untitled"}”`;
export const sq = (s) => `‘${String(s ?? "").trim() || "Untitled"}’`;

/** Whole-number percent clamped to 0..100 (NaN -> 0). */
export function clampPct(n) {
  const v = Math.round(Number(n));
  if (!Number.isFinite(v)) return 0;
  return Math.min(100, Math.max(0, v));
}

/** Percent for one course entry of Member.progress ({ done, total, pct }). */
export function coursePct(entry) {
  if (!entry || typeof entry !== "object") return 0;
  const total = Number(entry.total);
  const done = Number(entry.done);
  if (Number.isFinite(total) && total > 0 && Number.isFinite(done)) return clampPct((Math.min(done, total) / total) * 100);
  return clampPct(entry.pct);
}

/**
 * Overall percent for a member from Member.progress ({ [courseId]: { done, total, pct } }), optionally limited
 * to some course ids. null when there is nothing to measure (show "—").
 */
export function memberProgressPct(member, courseIds = null) {
  const prog = member?.progress;
  if (!prog || typeof prog !== "object") return null;
  const only = courseIds ? new Set(courseIds) : null;
  let done = 0;
  let total = 0;
  let pctSum = 0;
  let pctCount = 0;
  for (const [id, entry] of Object.entries(prog)) {
    if (only && !only.has(id)) continue;
    if (!entry || typeof entry !== "object") continue;
    const t = Number(entry.total);
    const d = Number(entry.done);
    if (Number.isFinite(t) && t > 0) {
      total += t;
      done += Number.isFinite(d) ? Math.min(Math.max(d, 0), t) : 0;
    } else if (Number.isFinite(Number(entry.pct))) {
      pctSum += clampPct(entry.pct);
      pctCount++;
    }
  }
  if (total > 0) return clampPct((done / total) * 100);
  if (pctCount > 0) return clampPct(pctSum / pctCount);
  return null;
}

/** Move one item; returns a new array (unchanged copy when the indexes are out of range). */
export function reorderList(list, from, to) {
  const out = Array.isArray(list) ? [...list] : [];
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from >= out.length || to < 0 || to >= out.length || from === to) return out;
  const [item] = out.splice(from, 1);
  out.splice(to, 0, item);
  return out;
}

/** The `order` writes needed so the list reads 0..n-1 top to bottom. */
export function orderUpdates(list) {
  const out = [];
  (list || []).forEach((it, i) => { if (it && it.id && it.order !== i) out.push({ id: it.id, order: i }); });
  return out;
}

export const byOrder = (a, b) => (Number(a.order) || 0) - (Number(b.order) || 0) || String(a.title || "").localeCompare(String(b.title || ""));

/**
 * The lesson a member should open next: first not-completed lesson in module order, then lesson order.
 * Lessons whose module is missing come last. null when every lesson is done (or there are none).
 */
export function nextLessonId(modules, lessons, completed) {
  const done = completed instanceof Set ? completed : new Set(completed || []);
  const mods = [...(modules || [])].sort(byOrder);
  const pos = new Map(mods.map((m, i) => [m.id, i]));
  const ordered = [...(lessons || [])].sort((a, b) => {
    const ma = pos.has(a.module_id) ? pos.get(a.module_id) : Infinity;
    const mb = pos.has(b.module_id) ? pos.get(b.module_id) : Infinity;
    if (ma !== mb) return ma - mb;
    return byOrder(a, b);
  });
  const next = ordered.find((l) => !done.has(l.id));
  return next ? next.id : null;
}

/** Split into chunks of `size` (import batches, `in` queries). */
export function chunk(list, size) {
  const out = [];
  const n = Math.max(1, Math.floor(size) || 1);
  for (let i = 0; i < (list || []).length; i += n) out.push(list.slice(i, i + n));
  return out;
}

export const MAX_IMPORT_ROWS = 5000;
export const IMPORT_CHUNK = 200;

const EMAIL_HEADERS = new Set(["email", "e-mail", "email address", "e-mail address", "emailaddress", "mail"]);
const NAME_HEADERS = new Set(["name", "full name", "fullname", "member name", "contact name"]);
const FIRST_HEADERS = new Set(["first name", "firstname", "first", "first_name", "given name"]);
const LAST_HEADERS = new Set(["last name", "lastname", "last", "last_name", "surname", "family name"]);
const headerKey = (s) => String(s || "").trim().toLowerCase().replace(/[_\s]+/g, " ");

/**
 * Members CSV -> { rows: [{ email, name }], invalid: [{ line, value, reason }], duplicates, truncated, total }.
 * Accepts a header row (email + name / first name + last name, any order) or headerless "email,name" /
 * "name,email". Emails are trimmed and lower-cased; the first row for an email wins.
 */
export function parseMemberCsv(input, { maxRows = MAX_IMPORT_ROWS } = {}) {
  const table = Array.isArray(input) ? input : parseRFC4180Csv(String(input || ""));
  const result = { rows: [], invalid: [], duplicates: 0, truncated: false, total: 0 };
  if (!table.length) return result;

  const head = table[0].map(headerKey);
  let emailCol = head.findIndex((h) => EMAIL_HEADERS.has(h) || /\be-?mail\b/.test(h));
  let nameCol = head.findIndex((h) => NAME_HEADERS.has(h));
  const firstCol = head.findIndex((h) => FIRST_HEADERS.has(h));
  const lastCol = head.findIndex((h) => LAST_HEADERS.has(h));
  const hasHeader = emailCol >= 0;
  if (!hasHeader) {
    // Headerless: the column that holds an @ in the first row is the email; the first other column is the name.
    emailCol = table[0].findIndex((c) => String(c).includes("@"));
    if (emailCol < 0) emailCol = 0;
    nameCol = table[0].length > 1 ? (emailCol === 0 ? 1 : 0) : -1;
  }

  const seen = new Set();
  const body = hasHeader ? table.slice(1) : table;
  body.forEach((cells, i) => {
    const line = i + (hasHeader ? 2 : 1);
    result.total++;
    const raw = String(cells[emailCol] ?? "").trim();
    const email = normalizeEmail(raw);
    let name = nameCol >= 0 ? String(cells[nameCol] ?? "").trim() : "";
    if (!name && (firstCol >= 0 || lastCol >= 0)) {
      name = [firstCol >= 0 ? cells[firstCol] : "", lastCol >= 0 ? cells[lastCol] : ""].map((s) => String(s ?? "").trim()).filter(Boolean).join(" ");
    }
    if (!email) { result.invalid.push({ line, value: raw, reason: "No email address" }); return; }
    if (!EMAIL_REGEX.test(email)) { result.invalid.push({ line, value: raw, reason: "Not a valid email address" }); return; }
    if (seen.has(email)) { result.duplicates++; return; }
    if (result.rows.length >= maxRows) { result.truncated = true; return; }
    seen.add(email);
    result.rows.push({ email, name: name.slice(0, 120) });
  });
  return result;
}

/** Spreadsheet formula injection guard: a cell that starts with = + - @ (or tab / CR) gets a leading '. */
export function safeCsvCell(value) {
  const s = value === null || value === undefined ? "" : String(value);
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

const isoDate = (v) => (v ? String(v).slice(0, 10) : "");

/**
 * Members -> CSV text. `grantsByMember` (optional) maps member id -> active grants ({ offer_name }).
 * Every cell is quoted (RFC-4180) and formula-safe.
 */
export function toMembersCsv(members, { grantsByMember = {} } = {}) {
  const header = ["Name", "Email", "Status", "Joined", "Last Login", "Progress %", "Offers"];
  const lines = [header.map((h) => escapeCsvField(h)).join(",")];
  for (const m of members || []) {
    const pct = memberProgressPct(m);
    const offers = (grantsByMember[m.id] || []).filter(isActiveGrant).map((g) => g.offer_name || "Offer").join("; ");
    const cells = [m.name || "", m.email || "", m.status === "active" ? "Active" : m.status ? "Revoked" : "", isoDate(m.created_at), isoDate(m.last_login_at), pct === null ? "" : pct, offers];
    lines.push(cells.map((c) => escapeCsvField(safeCsvCell(c))).join(","));
  }
  return lines.join("\r\n");
}

/** https-only links for lesson videos, files and covers. */
export function isHttpsUrl(v) {
  try {
    const u = new URL(String(v || "").trim());
    return u.protocol === "https:" && Boolean(u.hostname);
  } catch { return false; }
}

/** File name from a URL ("guide.pdf"), never throws on bad escapes. */
export function fileNameFromUrl(url) {
  const last = String(url || "").split("?")[0].split("#")[0].split("/").filter(Boolean).pop() || "File";
  try { return decodeURIComponent(last); } catch { return last; }
}

/** Money with the link / offer currency ("$49.00", "€12.50"). */
export function formatMoney(cents, currency = "usd") {
  const amount = (Number(cents) || 0) / 100;
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency: String(currency || "usd").toUpperCase() }).format(amount);
  } catch {
    return `${String(currency || "USD").toUpperCase()} ${amount.toFixed(2)}`;
  }
}

/**
 * Welcome email rules, mirroring validateOfferInput / SAFE_TAGS in functions/src/growth/memberships.js:
 * the subject is one line without links; the body may hold at most one https:// link; only these merge tags
 * are filled (the server drops anything else, and always appends the sign-in link below the text).
 */
export const WELCOME_TAGS = [
  { tag: "{{membership.greeting}}", label: "Greeting", sample: "Hi Jane," }, // i18n-ignore: English fallback; shown through marketing:memberships.offers.tags
  { tag: "{{contact.first_name}}", label: "First name", sample: "Jane" }, // i18n-ignore: English fallback; shown through marketing:memberships.offers.tags
  { tag: "{{contact.last_name}}", label: "Last name", sample: "Doe" }, // i18n-ignore: English fallback; shown through marketing:memberships.offers.tags
  { tag: "{{contact.name}}", label: "Full name", sample: "Jane Doe" }, // i18n-ignore: English fallback; shown through marketing:memberships.offers.tags
  { tag: "{{contact.full_name}}", label: "Full name", sample: "Jane Doe", hidden: true }, // i18n-ignore: English fallback; shown through marketing:memberships.offers.tags
  { tag: "{{contact.email}}", label: "Email", sample: "jane@example.com", hidden: true }, // i18n-ignore: English fallback; shown through marketing:memberships.offers.tags
  { tag: "{{membership.offer_name}}", label: "Offer name" }, // i18n-ignore: English fallback; shown through marketing:memberships.offers.tags
  { tag: "{{location.name}}", label: "Business name" }, // i18n-ignore: English fallback; shown through marketing:memberships.offers.tags
  { tag: "{{location.phone}}", label: "Business phone", sample: "your business phone", hidden: true }, // i18n-ignore: English fallback; shown through marketing:memberships.offers.tags
  { tag: "{{location.email}}", label: "Business email", sample: "your business email", hidden: true }, // i18n-ignore: English fallback; shown through marketing:memberships.offers.tags
];
export const DEFAULT_WELCOME_SUBJECT = "Your access to {{membership.offer_name}}";
export const DEFAULT_WELCOME_BODY = "{{membership.greeting}}\n\nYou now have access to {{membership.offer_name}} from {{location.name}}.";
export const WELCOME_SUBJECT_MAX = 150;
export const WELCOME_BODY_MAX = 5000;

const TAG_RE = /\{\{\s*([^{}]*?)\s*\}\}/g;
const SAFE_TAG_KEYS = new Set(WELCOME_TAGS.map((t) => t.tag.slice(2, -2)));

/** Fill the supported tags with sample values for the live preview; unsupported tags show as typed. */
export function renderWelcomePreview(text, { offerName = "", accountName = "" } = {}) {
  const values = Object.fromEntries(WELCOME_TAGS.map((t) => [t.tag.slice(2, -2), t.sample || ""]));
  values["membership.offer_name"] = offerName || "your membership";
  values["location.name"] = accountName || "your business";
  return String(text || "").replace(TAG_RE, (m, key) => {
    const k = String(key).trim().toLowerCase();
    return SAFE_TAG_KEYS.has(k) ? values[k] : m;
  });
}

/** Tags in the text the server won't accept (it refuses the save), e.g. {{membership.login_link}}. */
export function unsupportedTags(text) {
  const found = [...String(text || "").matchAll(TAG_RE)].map((m) => String(m[1]).trim());
  return Array.from(new Set(found.filter((k) => !SAFE_TAG_KEYS.has(k.toLowerCase())).map((k) => `{{${k}}}`)));
}

// Same as URL_LIKE on the server: anything a mail client may turn into a link.
const URL_LIKE = /\b[a-z][a-z0-9+.-]*:\/\/[^\s<>"']*|\bwww\.[^\s<>"']+|\b(?:javascript|vbscript|data|file|blob):(?=\S)[^\s<>"']*|\b(?:[a-z0-9-]+\.)+[a-z]{2,}\/[^\s<>"']*/gi;

/** Link-looking tokens in a text. */
export const linksIn = (text) => String(text || "").match(URL_LIKE) || [];
export const hasLink = (text) => linksIn(text).length > 0;

/** The server's welcome-email checks, client side. Returns a message or "". */
export function welcomeEmailProblem({ subject = "", body = "" } = {}) {
  const sub = String(subject).trim();
  const text = String(body).replace(/\r\n?/g, "\n").trim();
  if (sub.length > WELCOME_SUBJECT_MAX) return `Keep the subject under ${WELCOME_SUBJECT_MAX} characters.`;
  if (/[\r\n]/.test(sub)) return "The subject must be one line.";
  if (hasLink(sub)) return "The subject can’t contain links.";
  if (text.length > WELCOME_BODY_MAX) return `Keep the message under ${plural(WELCOME_BODY_MAX, "character")}.`;
  const links = linksIn(text);
  if (links.some((l) => !isHttpsUrl(l) || !/^https:\/\//i.test(l))) return "Links in the message must start with https://.";
  if (links.length > 1) return "The message can contain at most one link. Your sign-in link is added automatically.";
  const bad = unsupportedTags(`${sub}\n${text}`);
  if (bad.length) return `${bad.join(", ")} can’t be used here. Use the tags under the message; the sign-in link is added automatically.`;
  return "";
}

const SKIP_REASONS = {
  invalid_email: "Not a valid email address",
  duplicate: "Listed twice",
  already_has_access: "Already has this offer",
  plan: "Memberships aren’t in this account’s plan",
  revoked: "Membership was revoked",
  unverified_account: "Email belongs to an unverified account",
};

/** Human text for an importMembers skip reason (codes, or a server message as-is). */
export function skipReasonLabel(reason) {
  const r = String(reason || "").trim();
  if (!r) return "Skipped";
  if (SKIP_REASONS[r]) return SKIP_REASONS[r];
  return /^[a-z_]+$/.test(r) ? r.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()) : r;
}

/**
 * What a (scoped) staff user may do here; mirrors requirePermission(…, "general", action) and the Course / Lesson /
 * Offer rules: viewers read only, staff edit unless general.edit is off, and delete only when general.delete is on.
 */
export function membershipRights(scopedUser) {
  const u = scopedUser;
  if (!u || u.isViewer) return { canEdit: false, canDelete: false };
  if (u.isPlatformAdmin || u.isAgencyOwner || u.isSubAccountAdmin) return { canEdit: true, canDelete: true };
  const perms = u.permissions?.general;
  return {
    canEdit: !(perms && perms.edit === false),
    canDelete: Boolean(perms && perms.delete === true),
  };
}

/** Lesson form validation; returns an error message or "". */
export function validateLesson(f) {
  if (!String(f?.title || "").trim()) return "Give the lesson a title.";
  if (f.type === "video" && !isHttpsUrl(f.video_url)) return "Add a video link that starts with https://, or pick a video from Media Storage.";
  if (f.type === "file" && !(f.files || []).length) return "Attach at least one file.";
  const bad = (f.files || []).find((x) => !isHttpsUrl(x?.url));
  if (bad) return `The file link for ${sq(bad.name || "file")} must start with https://.`;
  return "";
}
