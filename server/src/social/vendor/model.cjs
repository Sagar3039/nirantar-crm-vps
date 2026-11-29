/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/social/model.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Social Planner: pure rules shared by the callables, the publishing engine and the sweeps. No Firestore, no network.
 * The front-end mirror is src/components/marketing/social/socialModel.js; both read ./networkRules.json and
 * tests/social-planner.test.js checks they give the same answers.
 *
 *   validateForNetwork(post, network)   composer / server checks: caption length, media counts / types / sizes /
 *                                       aspect ratios / video length, title, link, first comment
 *   cleanPostInput(input)               what a browser may store on a post (everything else is the engine's)
 *   zonedTimeToUtc / zonedParts         wall-clock time in the sub-account's zone (IST by default) <-> epoch ms
 *   nextOccurrence(rule, after, tz)     Recurring Post
 *   nextSlotMs(slots, after, tz)        Evergreen queue time slots per weekday
 *   summarizeTargets(targets)           post status from its per-account results
 *   retryDelayMs(attempt)               backoff for retryable failures
 *   parseCsv / validateCsvRows          Bulk Scheduling with CSV
 *   parseFeed / renderFeedTemplate      RSS / Atom feed to posts
 */
const RULES_FILE = require("./networkRules.json");

const RULES = RULES_FILE.networks;
const NETWORKS = RULES_FILE.order.slice();
const DEFAULT_TIMEZONE = "Asia/Kolkata";

// Engine limits.
const MAX_ATTEMPTS = 5; // the first try + 4 retries
const RETRY_DELAYS_MS = [60 * 1000, 5 * 60 * 1000, 15 * 60 * 1000, 60 * 60 * 1000];
const CSV_MAX_ROWS = 200;
const MAX_ACCOUNTS_PER_POST = 50;
const MAX_MEDIA = 20;
const TEXT_HARD_MAX = 70000;

const TARGET_FINAL = new Set(["published", "failed"]);
const TARGET_ACTIVE = new Set(["pending", "publishing", "processing", "retrying"]);

const str = (v, max = 500) => (typeof v === "string" ? v.trim().slice(0, max) : "");

// ---- text ---------------------------------------------------------------------------------------

let segmenter = null;
/** User-perceived characters (Bluesky counts graphemes: an emoji is 1). */
function graphemeLength(text) {
  const s = String(text || "");
  if (!s) return 0;
  try {
    if (!segmenter) segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
    let n = 0;
    for (const _ of segmenter.segment(s)) n++;
    return n;
  } catch {
    return Array.from(s).length;
  }
}

function textLength(network, text) {
  const r = RULES[network];
  return r && r.text_unit === "graphemes" ? graphemeLength(text) : Array.from(String(text || "")).length;
}

const HASHTAG_RE = /(^|[^\w&])#([\p{L}\p{N}_]{1,100})/gu;
const MENTION_RE = /(^|[^\w])@([A-Za-z0-9_.]{1,60})/g;

function countHashtags(text) {
  return (String(text || "").match(HASHTAG_RE) || []).length;
}

function countMentions(text) {
  return (String(text || "").match(MENTION_RE) || []).length;
}

function isHttpsUrl(v) {
  try {
    const u = new URL(String(v || ""));
    return u.protocol === "https:" && Boolean(u.hostname) && u.hostname.includes(".");
  } catch {
    return false;
  }
}

function isHttpUrl(v) {
  try {
    const u = new URL(String(v || ""));
    return (u.protocol === "https:" || u.protocol === "http:") && Boolean(u.hostname) && u.hostname.includes(".");
  } catch {
    return false;
  }
}

/** The caption one network gets: its own override when set, else the shared text. */
function textFor(post, network) {
  const o = post?.overrides?.[network];
  if (o && typeof o.text === "string" && o.text.trim()) return o.text;
  return String(post?.text || "");
}

function firstCommentFor(post, network) {
  const o = post?.overrides?.[network];
  return o && typeof o.first_comment === "string" ? o.first_comment.trim() : "";
}

function linkFor(post, network) {
  const o = post?.overrides?.[network];
  if (o && typeof o.link === "string" && o.link.trim()) return o.link.trim();
  return String(post?.link || "").trim();
}

// ---- media --------------------------------------------------------------------------------------

const VIDEO_EXT = /\.(mp4|m4v|mov|webm|avi|mpe?g)(\?|#|$)/i;
const IMAGE_EXT = /\.(jpe?g|png|gif|webp|heic|tiff?|bmp)(\?|#|$)/i;
const EXT_MIME = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", heic: "image/heic", tif: "image/tiff", tiff: "image/tiff", bmp: "image/bmp", mp4: "video/mp4", m4v: "video/x-m4v", mov: "video/quicktime", webm: "video/webm", avi: "video/x-msvideo", mpg: "video/mpeg", mpeg: "video/mpeg" };

/** image / video from the MIME type, else from the file extension of the URL or name. */
function mediaKind(m) {
  const mime = String(m?.mime || m?.content_type || "").toLowerCase();
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("image/")) return "image";
  if (m?.type === "video" || m?.type === "image") return m.type;
  const name = `${m?.name || ""} ${m?.url || ""}`;
  if (VIDEO_EXT.test(name)) return "video";
  if (IMAGE_EXT.test(name)) return "image";
  return "image";
}

function mimeFromName(name) {
  const m = /\.([a-z0-9]{2,5})(\?|#|$)/i.exec(String(name || ""));
  return m ? EXT_MIME[m[1].toLowerCase()] || "" : "";
}

function cleanMedia(list) {
  const out = [];
  for (const m of Array.isArray(list) ? list.slice(0, MAX_MEDIA) : []) {
    if (!m || typeof m !== "object") continue;
    const url = str(m.url, 2000);
    if (!isHttpsUrl(url)) continue;
    const mime = str(m.mime || m.content_type, 100).toLowerCase() || mimeFromName(m.name || url);
    const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v) * 1000) / 1000 : null);
    out.push({
      url,
      type: mediaKind({ ...m, mime }),
      mime,
      name: str(m.name, 200),
      size: num(m.size),
      width: num(m.width),
      height: num(m.height),
      duration_s: num(m.duration_s),
      media_file_id: str(m.media_file_id || m.id, 128) || null,
      alt: str(m.alt, 1000),
    });
  }
  return out;
}

// ---- validation ---------------------------------------------------------------------------------

const MB = (n) => `${Math.round((n / 1000000) * 10) / 10} MB`;
const secs = (s) => (s >= 3600 ? `${Math.round((s / 3600) * 10) / 10} hours` : s >= 60 ? `${Math.round((s / 60) * 10) / 10} minutes` : `${s} seconds`);

/**
 * Problems with `post` for one network: [{ level: "error" | "warning", code, message }]. Errors block scheduling,
 * warnings don't. `post` = { text, media, link, overrides }.
 */
function validateForNetwork(post, network) {
  const r = RULES[network];
  const out = [];
  const err = (code, message) => out.push({ level: "error", code, message });
  const warn = (code, message) => out.push({ level: "warning", code, message });
  if (!r) {
    err("unknown_network", "This network isn't supported.");
    return out;
  }
  const text = textFor(post, network);
  const media = Array.isArray(post?.media) ? post.media : [];
  const images = media.filter((m) => mediaKind(m) === "image");
  const videos = media.filter((m) => mediaKind(m) === "video");
  const link = linkFor(post, network);
  const len = textLength(network, text);

  if (len > r.text_max) err("text_too_long", `${r.label} allows ${r.text_max.toLocaleString("en-US")} characters; this caption has ${len.toLocaleString("en-US")}.`);
  if (!text.trim() && !media.length && !(link && r.link_preview)) err("empty", `Write a caption or add media for ${r.label}.`);
  if (r.requires_video && videos.length !== 1) err("needs_video", `${r.label} needs exactly one video.`);
  else if (r.requires_media && !media.length) err("needs_media", `${r.label} needs at least one image or video.`);

  if (images.length && !r.images_max) err("no_images", `${r.label} posts can't include images.`);
  else if (images.length > r.images_max) err("too_many_images", `${r.label} allows up to ${r.images_max} image${r.images_max === 1 ? "" : "s"}; this post has ${images.length}.`);
  if (videos.length && !r.videos_max) err("no_video", `${r.label} posts can't include video from here.`);
  else if (videos.length > r.videos_max) err("too_many_videos", `${r.label} allows ${r.videos_max === 1 ? "one video" : `up to ${r.videos_max} videos`}; this post has ${videos.length}.`);
  if (images.length && videos.length && !r.mix_images_and_video) err("mixed_media", `${r.label} can't mix images and video in one post.`);
  if (r.items_max && media.length > r.items_max) err("too_many_items", `${r.label} allows up to ${r.items_max} items in one post.`);

  for (const m of images) {
    const name = m.name || "An image";
    if (m.mime && r.image_types.length && !r.image_types.includes(String(m.mime).toLowerCase())) {
      err("image_type", `${name}: ${r.label} accepts ${r.image_types.map((t) => t.replace("image/", "").toUpperCase()).join(", ")} images only.`);
    }
    if (m.size && r.image_max_bytes && m.size > r.image_max_bytes) err("image_too_big", `${name} is ${MB(m.size)}; ${r.label} allows images up to ${MB(r.image_max_bytes)}.`);
    if (m.size && r.image_min_bytes && m.size < r.image_min_bytes) err("image_too_small", `${name} is too small for ${r.label} (at least ${Math.round(r.image_min_bytes / 1024)} KB).`);
    if (m.width && m.height && r.image_aspect_min && r.image_aspect_max) {
      const ratio = m.width / m.height;
      if (ratio < r.image_aspect_min - 0.005 || ratio > r.image_aspect_max + 0.005) {
        err("image_aspect", `${name} is ${m.width}×${m.height}; ${r.label} needs an aspect ratio between 4:5 (portrait) and 1.91:1 (landscape).`);
      }
    }
  }
  for (const m of videos) {
    const name = m.name || "The video";
    if (m.mime && r.video_types.length && !r.video_types.includes(String(m.mime).toLowerCase())) {
      err("video_type", `${name}: ${r.label} accepts ${r.video_types.map((t) => t.replace("video/", "").toUpperCase()).join(", ")} videos.`);
    }
    if (m.size && r.video_max_bytes && m.size > r.video_max_bytes) err("video_too_big", `${name} is ${MB(m.size)}; ${r.label} allows videos up to ${MB(r.video_max_bytes)} from here.`);
    if (m.duration_s && r.video_max_s && m.duration_s > r.video_max_s) err("video_too_long", `${name} is ${secs(Math.round(m.duration_s))}; ${r.label} allows up to ${secs(r.video_max_s)}.`);
    if (m.duration_s && r.video_min_s && m.duration_s < r.video_min_s) err("video_too_short", `${name} is shorter than ${r.label}'s minimum of ${secs(r.video_min_s)}.`);
    if (!m.duration_s && r.video_max_s) warn("video_unchecked", `${name}: the length couldn't be checked; ${r.label} allows up to ${secs(r.video_max_s)}.`);
  }

  if (r.hashtags_max) {
    const tags = countHashtags(text);
    if (tags > r.hashtags_max) {
      if (network === "instagram") err("too_many_hashtags", `Instagram allows up to ${r.hashtags_max} hashtags; this caption has ${tags}.`);
      else warn("many_hashtags", `${r.label} works best with at most ${r.hashtags_max} hashtag${r.hashtags_max === 1 ? "" : "s"}; only the first may be used as the topic.`);
    }
  }
  if (r.mentions_max && countMentions(text) > r.mentions_max) err("too_many_mentions", `${r.label} allows up to ${r.mentions_max} @mentions.`);

  const o = post?.overrides?.[network] || {};
  if (r.title_required && !str(o.title, 1000)) err("needs_title", `${r.label} needs a video title.`);
  if (r.privacy_required && !o.privacy) err("needs_privacy", `Choose who can see the ${r.label} video (${r.label} requires you to pick).`);
  if (r.title_max && str(o.title, 5000).length > r.title_max) err("title_too_long", `${r.label} titles are up to ${r.title_max} characters.`);
  if (link && !isHttpUrl(link)) err("bad_link", "The link must start with https:// (or http://).");
  if (link && !r.link_preview) warn("link_not_clickable", `${r.label} doesn't make links in captions clickable.`);
  const fc = firstCommentFor(post, network);
  if (fc && !r.first_comment) warn("first_comment_unsupported", `${r.label} doesn't support a first comment; it will be skipped.`);
  if (fc && r.first_comment && textLength(network, fc) > r.text_max) err("comment_too_long", `The first comment is longer than ${r.label} allows.`);
  return out;
}

/** { network: issues[] } for every network of the chosen accounts, plus whether anything blocks. */
function validatePost(post, networks) {
  const byNetwork = {};
  let blocking = false;
  for (const n of [...new Set(networks || [])]) {
    const issues = validateForNetwork(post, n);
    byNetwork[n] = issues;
    if (issues.some((i) => i.level === "error")) blocking = true;
  }
  return { byNetwork, blocking };
}

const YT_PRIVACY = new Set(["public", "unlisted", "private"]);
const TT_PRIVACY = new Set(["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR", "SELF_ONLY"]);
const GBP_CTA = new Set(["LEARN_MORE", "BOOK", "ORDER", "SHOP", "SIGN_UP", "CALL"]);

/** Per-network customisation a browser may store. Unknown networks and keys are dropped. */
function cleanOverrides(input) {
  const out = {};
  if (!input || typeof input !== "object") return out;
  for (const n of NETWORKS) {
    const o = input[n];
    if (!o || typeof o !== "object") continue;
    const c = {};
    if (typeof o.text === "string" && o.text.trim()) c.text = o.text.slice(0, TEXT_HARD_MAX);
    if (typeof o.first_comment === "string" && o.first_comment.trim()) c.first_comment = o.first_comment.slice(0, 8000);
    if (typeof o.title === "string" && o.title.trim()) c.title = o.title.trim().slice(0, 300);
    if (typeof o.link === "string" && o.link.trim()) c.link = o.link.trim().slice(0, 2000);
    if (n === "youtube" && YT_PRIVACY.has(o.privacy)) c.privacy = o.privacy;
    if (n === "tiktok" && TT_PRIVACY.has(o.privacy)) c.privacy = o.privacy;
    if (n === "tiktok") {
      for (const k of ["disable_comment", "disable_duet", "disable_stitch", "brand_content", "brand_organic"]) if (o[k] === true) c[k] = true;
    }
    if (n === "gbp" && GBP_CTA.has(o.cta)) c.cta = o.cta;
    if (n === "youtube" && o.made_for_kids === true) c.made_for_kids = true;
    if (Object.keys(c).length) out[n] = c;
  }
  return out;
}

/** The content part of a post as a browser sends it, cleaned. */
function cleanPostInput(input) {
  const p = input && typeof input === "object" ? input : {};
  return {
    text: typeof p.text === "string" ? p.text.slice(0, TEXT_HARD_MAX) : "",
    media: cleanMedia(p.media),
    link: typeof p.link === "string" ? p.link.trim().slice(0, 2000) : "",
    overrides: cleanOverrides(p.overrides),
  };
}

// ---- time zones ---------------------------------------------------------------------------------

const fmtCache = new Map();
function partsFormatter(tz) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", weekday: "short" });
    fmtCache.set(tz, f);
  }
  return f;
}

function isValidTimeZone(tz) {
  if (!tz || typeof tz !== "string") return false;
  try {
    partsFormatter(tz);
    return true;
  } catch {
    return false;
  }
}

function resolveTimeZone(...candidates) {
  for (const c of candidates) {
    const tz = c === "Asia/Calcutta" ? "Asia/Kolkata" : c;
    if (isValidTimeZone(tz)) return tz;
  }
  return DEFAULT_TIMEZONE;
}

const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Wall-clock parts of `ms` in `tz`: { year, month (1-12), day, hour, minute, second, weekday (0 = Sunday) }. */
function zonedParts(ms, tz) {
  const parts = partsFormatter(tz).formatToParts(new Date(ms));
  const get = (t) => parts.find((p) => p.type === t)?.value;
  return {
    year: Number(get("year")),
    month: Number(get("month")),
    day: Number(get("day")),
    hour: Number(get("hour")) % 24,
    minute: Number(get("minute")),
    second: Number(get("second")),
    weekday: WEEKDAYS[get("weekday")] ?? 0,
  };
}

function offsetMs(ms, tz) {
  const p = zonedParts(ms, tz);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}

/** Epoch ms of a wall-clock time in `tz` (month 1-12). A time skipped by a DST jump moves forward. */
function zonedTimeToUtc(year, month, day, hour, minute, tz) {
  const guess = Date.UTC(year, month - 1, day, hour, minute, 0);
  let t = guess - offsetMs(guess, tz);
  const o2 = offsetMs(t, tz);
  if (guess - o2 !== t) t = guess - o2;
  return t;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;

function parseTime(v) {
  const m = TIME_RE.exec(String(v || "").trim());
  return m ? { hour: Number(m[1]), minute: Number(m[2]) } : null;
}

function parseDate(v) {
  const m = DATE_RE.exec(String(v || "").trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  return { year: y, month: mo, day: d };
}

/** "2026-11-25" + "09:30" in tz -> epoch ms, or null. */
function localToUtcMs(date, time, tz) {
  const d = parseDate(date);
  const t = parseTime(time);
  if (!d || !t) return null;
  return zonedTimeToUtc(d.year, d.month, d.day, t.hour, t.minute, tz);
}

const pad = (n) => String(n).padStart(2, "0");
/** epoch ms -> { date: "YYYY-MM-DD", time: "HH:MM" } in tz. */
function utcToLocal(ms, tz) {
  const p = zonedParts(ms, tz);
  return { date: `${p.year}-${pad(p.month)}-${pad(p.day)}`, time: `${pad(p.hour)}:${pad(p.minute)}` };
}

/** Calendar day after (y, m, d) as plain numbers (no zone involved). */
function addDays({ year, month, day }, n) {
  const t = new Date(Date.UTC(year, month - 1, day + n));
  return { year: t.getUTCFullYear(), month: t.getUTCMonth() + 1, day: t.getUTCDate() };
}

const dayNumber = ({ year, month, day }) => Math.floor(Date.UTC(year, month - 1, day) / 86400000);

// ---- recurring posts ----------------------------------------------------------------------------

const FREQS = new Set(["daily", "weekly", "monthly"]);

/** A clean recurrence rule, or throws Error with a readable message. */
function normalizeRecurrence(input) {
  const r = input && typeof input === "object" ? input : {};
  const freq = FREQS.has(r.freq) ? r.freq : null;
  if (!freq) throw new Error("Choose how often the post repeats (daily, weekly or monthly).");
  const interval = Math.round(Number(r.interval) || 1);
  if (interval < 1 || interval > 30) throw new Error("Repeat every 1 to 30 days / weeks / months.");
  const time = parseTime(r.time);
  if (!time) throw new Error("Choose the time of day the post goes out.");
  const start = parseDate(r.start_date);
  if (!start) throw new Error("Choose the date the repeats start.");
  let weekdays = [];
  if (freq === "weekly") {
    weekdays = [...new Set((Array.isArray(r.weekdays) ? r.weekdays : []).map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort();
    if (!weekdays.length) throw new Error("Pick at least one weekday for a weekly repeat.");
  }
  const until = r.until ? parseDate(r.until) : null;
  if (r.until && !until) throw new Error("The end date isn't a valid date.");
  if (until && dayNumber(until) < dayNumber(start)) throw new Error("The end date is before the start date.");
  const count = r.count === null || r.count === undefined || r.count === "" ? null : Math.round(Number(r.count));
  if (count !== null && (!Number.isFinite(count) || count < 1 || count > 365)) throw new Error("Stop after 1 to 365 posts.");
  return {
    freq,
    interval,
    weekdays,
    time: `${pad(time.hour)}:${pad(time.minute)}`,
    start_date: `${start.year}-${pad(start.month)}-${pad(start.day)}`,
    until: until ? `${until.year}-${pad(until.month)}-${pad(until.day)}` : null,
    count,
  };
}

/** Does the rule post on this calendar day? */
function ruleMatchesDay(rule, day) {
  const start = parseDate(rule.start_date);
  const diff = dayNumber(day) - dayNumber(start);
  if (diff < 0) return false;
  if (rule.until && dayNumber(day) > dayNumber(parseDate(rule.until))) return false;
  if (rule.freq === "daily") return diff % rule.interval === 0;
  if (rule.freq === "weekly") {
    const wd = new Date(Date.UTC(day.year, day.month - 1, day.day)).getUTCDay();
    if (!rule.weekdays.includes(wd)) return false;
    // Weeks counted from the Sunday of the start date's week.
    const startWd = new Date(Date.UTC(start.year, start.month - 1, start.day)).getUTCDay();
    const week = Math.floor((diff + startWd) / 7);
    return week % rule.interval === 0;
  }
  // monthly: the start date's day of the month, or the month's last day when it is shorter
  const months = (day.year - start.year) * 12 + (day.month - start.month);
  if (months % rule.interval !== 0) return false;
  const last = new Date(Date.UTC(day.year, day.month, 0)).getUTCDate();
  return day.day === Math.min(start.day, last);
}

/** The first time the rule posts strictly after `afterMs` (epoch ms), or null when it has ended. */
function nextOccurrence(rule, afterMs, tz) {
  const t = parseTime(rule.time);
  let day = (() => {
    const p = zonedParts(afterMs, tz);
    return { year: p.year, month: p.month, day: p.day };
  })();
  const start = parseDate(rule.start_date);
  if (dayNumber(start) > dayNumber(day)) day = start;
  const limit = 366 * Math.max(1, rule.interval) + 31;
  for (let i = 0; i < limit; i++) {
    if (rule.until && dayNumber(day) > dayNumber(parseDate(rule.until))) return null;
    if (ruleMatchesDay(rule, day)) {
      const at = zonedTimeToUtc(day.year, day.month, day.day, t.hour, t.minute, tz);
      if (at > afterMs) return at;
    }
    day = addDays(day, 1);
  }
  return null;
}

const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function describeRecurrence(rule) {
  if (!rule) return "";
  const every = rule.interval > 1 ? `Every ${rule.interval} ${rule.freq === "daily" ? "days" : rule.freq === "weekly" ? "weeks" : "months"}` : rule.freq === "daily" ? "Every day" : rule.freq === "weekly" ? "Every week" : "Every month";
  const on = rule.freq === "weekly" ? ` on ${rule.weekdays.map((d) => WEEKDAY_NAMES[d].slice(0, 3)).join(", ")}` : rule.freq === "monthly" ? ` on day ${Number(rule.start_date.slice(8, 10))}` : "";
  const end = rule.until ? `, until ${rule.until}` : rule.count ? `, ${rule.count} times` : "";
  return `${every}${on} at ${rule.time}${end}`;
}

// ---- evergreen queue ----------------------------------------------------------------------------

/** [{ day: 0-6, time: "HH:MM" }] cleaned, sorted, de-duplicated. Throws when empty. */
function normalizeSlots(list) {
  const seen = new Set();
  const out = [];
  for (const s of Array.isArray(list) ? list.slice(0, 100) : []) {
    const day = Number(s?.day);
    const t = parseTime(s?.time);
    if (!Number.isInteger(day) || day < 0 || day > 6 || !t) continue;
    const time = `${pad(t.hour)}:${pad(t.minute)}`;
    const key = `${day}_${time}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ day, time });
  }
  out.sort((a, b) => a.day - b.day || a.time.localeCompare(b.time));
  return out;
}

/** The next slot strictly after `afterMs`, as epoch ms in tz, or null without slots. */
function nextSlotMs(slots, afterMs, tz) {
  if (!Array.isArray(slots) || !slots.length) return null;
  const p = zonedParts(afterMs, tz);
  let day = { year: p.year, month: p.month, day: p.day };
  let best = null;
  for (let i = 0; i < 8; i++) {
    const wd = new Date(Date.UTC(day.year, day.month - 1, day.day)).getUTCDay();
    for (const s of slots) {
      if (s.day !== wd) continue;
      const t = parseTime(s.time);
      const at = zonedTimeToUtc(day.year, day.month, day.day, t.hour, t.minute, tz);
      if (at > afterMs && (best === null || at < best)) best = at;
    }
    if (best !== null) return best;
    day = addDays(day, 1);
  }
  return best;
}

/**
 * The library post an evergreen slot publishes next: never published first (oldest first), then the one published
 * longest ago. Posts that don't recycle and were published already are out.
 */
function pickEvergreenPost(posts, { recycle = true } = {}) {
  const pool = (posts || []).filter((p) => p && p.status === "queued" && (recycle || !(Number(p.publish_count) > 0)));
  pool.sort((a, b) => {
    const la = Number(a.last_queued_ms) || 0;
    const lb = Number(b.last_queued_ms) || 0;
    if (la !== lb) return la - lb;
    return String(a.created_at || "").localeCompare(String(b.created_at || "")) || String(a.id || "").localeCompare(String(b.id || ""));
  });
  return pool[0] || null;
}

// ---- engine helpers -----------------------------------------------------------------------------

/** Delay before retry number `attempt` (1 = the first retry), or null when out of attempts. */
function retryDelayMs(attempt) {
  if (attempt < 1 || attempt >= MAX_ATTEMPTS) return null;
  return RETRY_DELAYS_MS[Math.min(attempt - 1, RETRY_DELAYS_MS.length - 1)];
}

/**
 * Post status from its targets: published (all), partial (some published, the rest failed), failed (none), or
 * publishing while any account is still pending / processing / retrying.
 */
function summarizeTargets(targets) {
  const list = Object.values(targets || {});
  if (!list.length) return { status: "failed", published: 0, failed: 0, active: 0, nextMs: null };
  let published = 0;
  let failed = 0;
  let active = 0;
  let nextMs = null;
  for (const t of list) {
    if (t.status === "published") published++;
    else if (t.status === "failed") failed++;
    else {
      active++;
      const n = Number(t.next_ms) || 0;
      if (nextMs === null || n < nextMs) nextMs = n;
    }
  }
  const status = active ? "publishing" : failed === 0 ? "published" : published ? "partial" : "failed";
  return { status, published, failed, active, nextMs };
}

// ---- CSV ----------------------------------------------------------------------------------------

const CSV_COLUMNS = ["date", "time", "content", "media_urls", "link", "first_comment", "networks", "title"];

/** RFC 4180 CSV -> array of rows (arrays of strings). Handles quotes, "" escapes, CRLF / LF and a UTF-8 BOM. */
function parseCsv(text) {
  let s = String(text || "");
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += c;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ""));
}

/** "2026-11-25" or "25/11/2026" -> "2026-11-25", else null. */
function normalizeCsvDate(v) {
  const s = String(v || "").trim();
  if (parseDate(s)) return s;
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (!m) return null;
  const iso = `${m[3]}-${pad(Number(m[2]))}-${pad(Number(m[1]))}`;
  return parseDate(iso) ? iso : null;
}

/** "09:30", "9:30", "9:30 PM", "21:30:00" -> "HH:MM", else null. */
function normalizeCsvTime(v) {
  const s = String(v || "").trim().toUpperCase();
  let m = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?$/.exec(s);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2]);
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    if (m[3] === "AM" && h === 12) h = 0;
    if (m[3] === "PM" && h !== 12) h += 12;
  }
  if (h > 23 || min > 59) return null;
  return `${pad(h)}:${pad(min)}`;
}

const NETWORK_ALIASES = { fb: "facebook", facebook: "facebook", ig: "instagram", instagram: "instagram", insta: "instagram", li: "linkedin", linkedin: "linkedin", yt: "youtube", youtube: "youtube", gbp: "gbp", google: "gbp", "google business profile": "gbp", gmb: "gbp", pin: "pinterest", pinterest: "pinterest", tiktok: "tiktok", tt: "tiktok", threads: "threads", bluesky: "bluesky", bsky: "bluesky" };

/**
 * Validates parsed CSV rows (header first) against the accounts chosen in the import dialog.
 *   opts = { tz, now, networks: [networks of the chosen accounts], maxRows, defaults: per-network overrides for every row
 *            (e.g. { tiktok: { privacy } }, chosen in the import dialog) }
 * Returns { rows: [{ line, scheduled_ms, date, time, post: { text, media, link, overrides }, networks }],
 *           errors: [{ line, message }], warnings: [{ line, message }], total }
 * `line` is the spreadsheet row number (the header is line 1).
 */
function validateCsvRows(table, { tz = DEFAULT_TIMEZONE, now = Date.now(), networks = [], maxRows = CSV_MAX_ROWS, defaults = {} } = {}) {
  const errors = [];
  const warnings = [];
  const rows = [];
  if (!Array.isArray(table) || !table.length) return { rows, errors: [{ line: 1, message: "The file is empty." }], warnings, total: 0 };
  const header = table[0].map((h) => String(h || "").trim().toLowerCase().replace(/\s+/g, "_"));
  const col = (name) => header.indexOf(name);
  for (const required of ["date", "time", "content"]) {
    if (col(required) < 0) errors.push({ line: 1, message: `The header row needs a "${required}" column (download the template).` });
  }
  if (errors.length) return { rows, errors, warnings, total: Math.max(0, table.length - 1) };
  const body = table.slice(1);
  if (body.length > maxRows) errors.push({ line: maxRows + 2, message: `Only ${maxRows} rows can be imported at once; this file has ${body.length}. Split it into smaller files.` });
  const chosen = [...new Set(networks)];
  if (!chosen.length) errors.push({ line: 1, message: "Choose at least one account to post to." });
  body.slice(0, maxRows).forEach((cells, i) => {
    const line = i + 2;
    const get = (name) => (col(name) >= 0 ? String(cells[col(name)] ?? "").trim() : "");
    const rowErrors = [];
    const date = normalizeCsvDate(get("date"));
    const time = normalizeCsvTime(get("time"));
    if (!date) rowErrors.push('date must look like 2026-11-25 (or 25/11/2026)');
    if (!time) rowErrors.push("time must look like 09:30 or 9:30 PM");
    let scheduledMs = null;
    if (date && time) {
      scheduledMs = localToUtcMs(date, time, tz);
      if (scheduledMs <= now + 60 * 1000) rowErrors.push(`${date} ${time} is in the past`);
    }
    const mediaUrls = get("media_urls").split(/[|\s]+/).filter(Boolean);
    const badUrl = mediaUrls.find((u) => !isHttpsUrl(u));
    if (badUrl) rowErrors.push(`media URL "${badUrl.slice(0, 60)}" must start with https://`);
    const media = cleanMedia(mediaUrls.map((url) => ({ url, name: url.split("?")[0].split("/").pop() })));
    let rowNetworks = chosen;
    const listed = get("networks");
    if (listed) {
      const names = listed.split(/[|,;]+/).map((s) => NETWORK_ALIASES[s.trim().toLowerCase()]).filter(Boolean);
      const unknown = listed.split(/[|,;]+/).map((s) => s.trim()).filter((s) => s && !NETWORK_ALIASES[s.toLowerCase()]);
      if (unknown.length) rowErrors.push(`unknown network "${unknown[0]}"`);
      rowNetworks = chosen.filter((n) => names.includes(n));
      if (!unknown.length && !rowNetworks.length) rowErrors.push("none of the networks in this row are among the chosen accounts");
    }
    const link = get("link");
    if (link && !isHttpUrl(link)) rowErrors.push("link must start with https://");
    const firstComment = get("first_comment");
    const title = get("title");
    const overrides = {};
    for (const n of rowNetworks) {
      const o = { ...cleanOverrides(defaults)[n] };
      if (firstComment && RULES[n].first_comment) o.first_comment = firstComment;
      if (title && RULES[n].title_max) o.title = title.slice(0, RULES[n].title_max);
      if (Object.keys(o).length) overrides[n] = o;
    }
    const post = { text: get("content"), media, link, overrides };
    for (const n of rowNetworks) {
      for (const issue of validateForNetwork(post, n)) {
        if (issue.code === "video_unchecked") continue;
        if (issue.level === "error") rowErrors.push(`${RULES[n].label}: ${issue.message}`);
        else warnings.push({ line, message: `${RULES[n].label}: ${issue.message}` });
      }
    }
    if (rowErrors.length) errors.push({ line, message: rowErrors.join("; ") });
    else rows.push({ line, date, time, scheduled_ms: scheduledMs, post, networks: rowNetworks });
  });
  return { rows, errors, warnings, total: body.length };
}

// ---- RSS / Atom ---------------------------------------------------------------------------------

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
function decodeEntities(s) {
  return String(s || "").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

function stripCdata(s) {
  return String(s || "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
}

function htmlToText(html) {
  return decodeEntities(
    String(html || "")
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/p>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
  )
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

function tagText(block, names) {
  for (const name of names) {
    const re = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i");
    const m = re.exec(block);
    if (m) return stripCdata(m[1]).trim();
  }
  return "";
}

function attr(tag, name) {
  const m = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i").exec(tag);
  return m ? decodeEntities(m[2] ?? m[3] ?? "") : "";
}

function firstImage(block) {
  const tags = block.match(/<(enclosure|media:content|media:thumbnail)\b[^>]*>/gi) || [];
  for (const t of tags) {
    const url = attr(t, "url");
    const type = attr(t, "type");
    const medium = attr(t, "medium");
    if (url && (/^image\//i.test(type) || medium === "image" || /^<media:thumbnail/i.test(t) || IMAGE_EXT.test(url))) return url;
  }
  const html = decodeEntities(stripCdata(tagText(block, ["content:encoded", "description", "content", "summary"])));
  const img = /<img\b[^>]*>/i.exec(html);
  return img ? attr(img[0], "src") : "";
}

/** RSS 2.0 / Atom XML -> [{ guid, title, link, description, image, published_ms }] (newest first, max 50). */
function parseFeed(xml) {
  const s = String(xml || "");
  const blocks = s.match(/<item\b[\s\S]*?<\/item>/gi) || s.match(/<entry\b[\s\S]*?<\/entry>/gi) || [];
  const items = [];
  for (const block of blocks.slice(0, 100)) {
    const title = htmlToText(decodeEntities(tagText(block, ["title"])));
    let link = decodeEntities(tagText(block, ["link"]));
    if (!link || /^</.test(link)) {
      const linkTags = block.match(/<link\b[^>]*>/gi) || [];
      const alt = linkTags.find((t) => !attr(t, "rel") || attr(t, "rel") === "alternate") || linkTags[0];
      link = alt ? attr(alt, "href") : "";
    }
    const guid = decodeEntities(tagText(block, ["guid", "id"])) || link || title;
    const description = htmlToText(decodeEntities(tagText(block, ["description", "summary", "content:encoded", "content"]))).slice(0, 2000);
    const dateText = tagText(block, ["pubDate", "published", "updated", "dc:date"]);
    const published = Date.parse(dateText);
    if (!guid) continue;
    items.push({
      guid: guid.slice(0, 1000),
      title: title.slice(0, 500),
      link: isHttpUrl(link) ? link.trim() : "",
      description,
      image: isHttpsUrl(firstImage(block)) ? firstImage(block) : "",
      published_ms: Number.isFinite(published) ? published : null,
    });
  }
  items.sort((a, b) => (b.published_ms || 0) - (a.published_ms || 0));
  return items.slice(0, 50);
}

const DEFAULT_FEED_TEMPLATE = "{{title}}\n\n{{link}}";

function renderFeedTemplate(template, item) {
  const t = typeof template === "string" && template.trim() ? template : DEFAULT_FEED_TEMPLATE;
  return t
    .replace(/\{\{\s*title\s*\}\}/g, item.title || "")
    .replace(/\{\{\s*link\s*\}\}/g, item.link || "")
    .replace(/\{\{\s*description\s*\}\}/g, item.description || "")
    .trim();
}

module.exports = {
  RULES,
  NETWORKS,
  MAJOR: RULES_FILE.major.slice(),
  ALSO: RULES_FILE.also.slice(),
  DEFAULT_TIMEZONE,
  MAX_ATTEMPTS,
  RETRY_DELAYS_MS,
  CSV_MAX_ROWS,
  CSV_COLUMNS,
  MAX_ACCOUNTS_PER_POST,
  TARGET_FINAL,
  TARGET_ACTIVE,
  graphemeLength,
  textLength,
  countHashtags,
  countMentions,
  isHttpsUrl,
  isHttpUrl,
  textFor,
  firstCommentFor,
  linkFor,
  mediaKind,
  mimeFromName,
  cleanMedia,
  validateForNetwork,
  validatePost,
  cleanOverrides,
  cleanPostInput,
  isValidTimeZone,
  resolveTimeZone,
  zonedParts,
  zonedTimeToUtc,
  parseDate,
  parseTime,
  localToUtcMs,
  utcToLocal,
  normalizeRecurrence,
  nextOccurrence,
  describeRecurrence,
  normalizeSlots,
  nextSlotMs,
  pickEvergreenPost,
  retryDelayMs,
  summarizeTargets,
  parseCsv,
  normalizeCsvDate,
  normalizeCsvTime,
  validateCsvRows,
  decodeEntities,
  htmlToText,
  parseFeed,
  renderFeedTemplate,
  DEFAULT_FEED_TEMPLATE,
};
