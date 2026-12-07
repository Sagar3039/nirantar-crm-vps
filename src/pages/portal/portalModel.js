/**
 * Pure helpers for the member portal (/portal/:accountId) and its course player. No React, no Firebase and no "@/"
 * imports, so tests/member-portal.test.js loads this file straight into Node.
 */

// Firestore document ids (and anything else we put in ?course= / ?lesson=) are short and URL-safe.
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

/** Only absolute http(s) URLs are ever rendered as links or media. Returns the normalized URL, or null. */
export function safeHref(raw) {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (!s) return null;
  let url;
  try { url = new URL(s); } catch { return null; }
  return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
}

/** A paid offer's checkout link: this app's own /pay/... path, or an absolute http(s) URL. */
export function safePayHref(raw) {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (/^\/pay\/[\w-]+(?:\/[\w-]+)*\/?$/.test(s)) return s;
  return safeHref(s);
}

/** ?course=<id>&lesson=<id> -> { courseId, lessonId }. Anything malformed reads as "not set". */
export function parsePortalUrlState(search) {
  const params = new URLSearchParams(search || "");
  const clean = (v) => (v && ID_RE.test(v) ? v : null);
  const courseId = clean(params.get("course"));
  return { courseId, lessonId: courseId ? clean(params.get("lesson")) : null };
}

/** The inverse of parsePortalUrlState: "" (course list), "?course=a" or "?course=a&lesson=b". */
export function portalSearch({ courseId, lessonId } = {}) {
  if (!courseId) return "";
  const params = new URLSearchParams({ course: courseId });
  if (lessonId) params.set("lesson", lessonId);
  return `?${params}`;
}

export const normalizeEmail = (value) => String(value || "").trim().toLowerCase();
export const isValidEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || ""));

// ---- Errors -------------------------------------------------------------------------------------------------------

/** "functions/permission-denied" -> "permission-denied" (auth/... codes are kept as they are). */
export const errorCode = (err) => String(err?.code || "").replace(/^functions\//, "");

const CODE_MESSAGES = {
  internal: "Something went wrong. Check your connection and try again.",
  unavailable: "Could not reach the server. Check your connection and try again.",
  "deadline-exceeded": "The server took too long to answer. Try again.",
  "resource-exhausted": "Too many requests. Wait a minute and try again.",
};

/** A server message fit to show a member: no SDK prefixes, no "refresh_token:" marker, starts with a capital. */
export function cleanErrorMessage(message, fallback = "Something went wrong. Try again.") {
  const s = String(message || "")
    .trim()
    .replace(/^FirebaseError:\s*/i, "")
    .replace(/^refresh_token:\s*/i, "")
    .replace(/\s*\((?:functions|auth)\/[\w-]+\)\.?$/, "")
    .trim();
  if (!s) return fallback;
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Turn a callable error into an Error with a readable message and a bare `code`. */
export function portalErrorFrom(err) {
  const code = errorCode(err);
  const raw = String(err?.message || "").trim();
  // The SDK uses the code itself as the message for network failures ("internal", "deadline-exceeded").
  const bare = !raw || raw.toLowerCase() === code || raw.toLowerCase() === code.replace(/-/g, " ");
  const message = bare && CODE_MESSAGES[code] ? CODE_MESSAGES[code] : cleanErrorMessage(raw, CODE_MESSAGES[code]);
  const e = new Error(message);
  e.code = code;
  if (err?.details?.reason) e.reason = String(err.details.reason);
  return e;
}

/** A stale ID token: refresh it once (picks up a member_of claim or a newly verified email) and try again. */
export const shouldRefreshToken = (code) => code === "unauthenticated" || code === "failed-precondition";

/** Network blips: safe to retry once for calls that can run twice without harm. */
export const isTransientError = (code) => code === "internal" || code === "unavailable" || code === "deadline-exceeded";

/** Not a member here - but an unconfirmed email is its own case (the member should sign in with the emailed link). */
export const isUnverifiedEmailError = (err) => (err?.reason || err?.details?.reason) === "email_not_verified";
export const isNoMemberError = (err) =>
  !isUnverifiedEmailError(err) && (errorCode(err) === "permission-denied" || /no membership/i.test(String(err?.message || "")));

// ---- Courses ------------------------------------------------------------------------------------------------------

/** The portal session nests lessons in modules; the player takes flat lists (like the staff course builder). */
export function flattenCourse(course) {
  const modules = [];
  const lessons = [];
  for (const m of course?.modules || []) {
    modules.push({ id: m.id, title: m.title });
    for (const l of m.lessons || []) lessons.push({ ...l, module_id: m.id });
  }
  return { modules, lessons };
}

/** Lessons grouped under their modules, in the caller's order; lessons with no known module go last. */
// `labels`: the fallback group titles in the visitor's language (CoursePlayer passes them; English by default).
export function groupLessons(modules, lessons, labels = {}) {
  const list = Array.isArray(lessons) ? lessons : [];
  const mods = Array.isArray(modules) ? modules : [];
  const known = new Set(mods.map((m) => m.id));
  const moduleTitle = labels.module || "Module"; // i18n-ignore (English default; translated by the caller)
  const looseTitle = labels.more || "More Lessons"; // i18n-ignore (English default; translated by the caller)
  const groups = mods.map((m) => ({ id: m.id, title: m.title || moduleTitle, lessons: list.filter((l) => l.module_id === m.id) }));
  const loose = list.filter((l) => !known.has(l.module_id));
  if (loose.length) groups.push({ id: "_loose", title: looseTitle, lessons: loose });
  return groups;
}

export const orderedLessons = (modules, lessons) => groupLessons(modules, lessons).flatMap((g) => g.lessons);

/** Staff previews open every lesson; members only those the server marked unlocked. */
export const isLessonOpen = (lesson, preview = false) => Boolean(lesson) && (preview || lesson.unlocked !== false);

/** Where a member lands in a course: the first open lesson not done yet, else the first open one. */
export function defaultLessonId(ordered, progress = new Set(), preview = false) {
  const list = Array.isArray(ordered) ? ordered : [];
  const open = list.filter((l) => isLessonOpen(l, preview));
  return (open.find((l) => !progress.has(l.id)) || open[0] || list[0])?.id ?? null;
}

/** The next lesson after `currentId` the member can open (drip-locked ones are skipped), or null. */
export function nextUnlockedLessonId(ordered, currentId, preview = false) {
  const list = Array.isArray(ordered) ? ordered : [];
  const i = list.findIndex((l) => l.id === currentId);
  if (i < 0) return null;
  return list.slice(i + 1).find((l) => isLessonOpen(l, preview))?.id ?? null;
}

/** Same rounding as the server's progressPercent. */
export function progressOf(lessons, progress) {
  const ids = Array.from(new Set((lessons || []).map((l) => l.id)));
  const done = ids.filter((id) => progress?.has(id)).length;
  return { done, total: ids.length, pct: ids.length ? Math.round((done / ids.length) * 100) : 0 };
}

/**
 * Apply memberMarkLessonComplete's answer ({ completed, course_progress: { pct } }) to the portal session without
 * reloading it. Without course_progress (an older server) the percentage is worked out from the lessons.
 */
export function applyLessonResult(session, lessonId, result) {
  if (!session || !Array.isArray(session.courses)) return session;
  const completed = Boolean(result?.completed);
  return {
    ...session,
    courses: session.courses.map((c) => {
      if (!(c.modules || []).some((m) => (m.lessons || []).some((l) => l.id === lessonId))) return c;
      const modules = c.modules.map((m) => ({ ...m, lessons: (m.lessons || []).map((l) => (l.id === lessonId ? { ...l, completed } : l)) }));
      const all = modules.flatMap((m) => m.lessons);
      const pct = Number.isFinite(result?.course_progress?.pct)
        ? result.course_progress.pct
        : progressOf(all, new Set(all.filter((l) => l.completed).map((l) => l.id))).pct;
      return { ...c, modules, progress: pct };
    }),
  };
}

/** "March 3, 2027"; short: "Mar 3" (with the year when it is not this year's). "" for a missing or bad date. */
export function formatUnlockDate(iso, { short = false, locale, now = new Date() } = {}) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const opts = short
    ? { month: "short", day: "numeric", ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}) }
    : { month: "long", day: "numeric", year: "numeric" };
  return d.toLocaleDateString(locale, opts);
}

/** Lesson attachments that are safe to link to. */
export function safeFiles(files) {
  return (Array.isArray(files) ? files : [])
    .map((f) => ({ name: String(f?.name || "File"), href: safeHref(f?.url) }))
    .filter((f) => f.href);
}

// ---- Sign-in ------------------------------------------------------------------------------------------------------

export const RESEND_COOLDOWN_MS = 60_000;

export function cooldownSecondsLeft(sentAt, now = Date.now(), cooldownMs = RESEND_COOLDOWN_MS) {
  if (!sentAt) return 0;
  return Math.max(0, Math.ceil((sentAt + cooldownMs - now) / 1000));
}

// ---- Offers -------------------------------------------------------------------------------------------------------

function priceLabel(o) {
  if (typeof o.price_label === "string" && o.price_label.trim()) return o.price_label.trim();
  const amount = Number(o.price);
  if (o.price == null || !Number.isFinite(amount) || amount <= 0) return "";
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency: String(o.currency || "USD").toUpperCase() }).format(amount);
  } catch {
    return "";
  }
}

/** Paid offers memberPortalInfo lists with a checkout link (paid_offers, or offers carrying a pay_url). */
export function paidOffersOf(info) {
  const list = [...(Array.isArray(info?.paid_offers) ? info.paid_offers : []), ...(Array.isArray(info?.offers) ? info.offers : [])];
  const seen = new Set();
  const out = [];
  for (const o of list) {
    const href = safePayHref(o?.pay_url);
    if (!o?.id || !href || seen.has(o.id)) continue;
    seen.add(o.id);
    out.push({ id: o.id, name: o.name || "Membership", description: o.description || "", href, price: priceLabel(o) });
  }
  return out;
}
