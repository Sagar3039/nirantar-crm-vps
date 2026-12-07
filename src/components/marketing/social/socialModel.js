/**
 * Social Planner model for the browser: per-network composer checks, time zones (the sub-account's zone, IST by
 * default), Recurring / Evergreen maths, Bulk CSV validation and the calendar. Pure: no React, no Firebase, so Node
 * tests import it. The server mirror is functions/src/social/model.js; both read the same networkRules.json and
 * tests/social-planner.test.js checks they agree.
 */
import RULES_FILE from "../../../../functions/src/social/networkRules.json";

export const RULES = RULES_FILE.networks;
export const NETWORKS = RULES_FILE.order.slice();
export const MAJOR = RULES_FILE.major.slice();
export const ALSO = RULES_FILE.also.slice();
export const DEFAULT_TIMEZONE = "Asia/Kolkata";
export const CSV_MAX_ROWS = 200;
export const CSV_COLUMNS = ["date", "time", "content", "media_urls", "link", "first_comment", "networks", "title"];

const str = (v, max = 500) => (typeof v === "string" ? v.trim().slice(0, max) : "");

// ---- text ---------------------------------------------------------------------------------------

let segmenter = null;
export function graphemeLength(text) {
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

export function textLength(network, text) {
  const r = RULES[network];
  return r && r.text_unit === "graphemes" ? graphemeLength(text) : Array.from(String(text || "")).length;
}

const HASHTAG_RE = /(^|[^\w&])#([\p{L}\p{N}_]{1,100})/gu;
const MENTION_RE = /(^|[^\w])@([A-Za-z0-9_.]{1,60})/g;
export const countHashtags = (text) => (String(text || "").match(HASHTAG_RE) || []).length;
export const countMentions = (text) => (String(text || "").match(MENTION_RE) || []).length;

export function isHttpsUrl(v) {
  try {
    const u = new URL(String(v || ""));
    return u.protocol === "https:" && Boolean(u.hostname) && u.hostname.includes(".");
  } catch {
    return false;
  }
}

export function isHttpUrl(v) {
  try {
    const u = new URL(String(v || ""));
    return (u.protocol === "https:" || u.protocol === "http:") && Boolean(u.hostname) && u.hostname.includes(".");
  } catch {
    return false;
  }
}

export function textFor(post, network) {
  const o = post?.overrides?.[network];
  if (o && typeof o.text === "string" && o.text.trim()) return o.text;
  return String(post?.text || "");
}

export function firstCommentFor(post, network) {
  const o = post?.overrides?.[network];
  return o && typeof o.first_comment === "string" ? o.first_comment.trim() : "";
}

export function linkFor(post, network) {
  const o = post?.overrides?.[network];
  if (o && typeof o.link === "string" && o.link.trim()) return o.link.trim();
  return String(post?.link || "").trim();
}

// ---- media --------------------------------------------------------------------------------------

const VIDEO_EXT = /\.(mp4|m4v|mov|webm|avi|mpe?g)(\?|#|$)/i;
const IMAGE_EXT = /\.(jpe?g|png|gif|webp|heic|tiff?|bmp)(\?|#|$)/i;
const EXT_MIME = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", heic: "image/heic", tif: "image/tiff", tiff: "image/tiff", bmp: "image/bmp", mp4: "video/mp4", m4v: "video/x-m4v", mov: "video/quicktime", webm: "video/webm", avi: "video/x-msvideo", mpg: "video/mpeg", mpeg: "video/mpeg" };

export function mediaKind(m) {
  const mime = String(m?.mime || m?.content_type || "").toLowerCase();
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("image/")) return "image";
  if (m?.type === "video" || m?.type === "image") return m.type;
  const name = `${m?.name || ""} ${m?.url || ""}`;
  if (VIDEO_EXT.test(name)) return "video";
  if (IMAGE_EXT.test(name)) return "image";
  return "image";
}

export function mimeFromName(name) {
  const m = /\.([a-z0-9]{2,5})(\?|#|$)/i.exec(String(name || ""));
  return m ? EXT_MIME[m[1].toLowerCase()] || "" : "";
}

/** A Media Storage pick ({ id, url, name, content_type, size }) -> a post media item. */
export function mediaFromFile(file, probe = {}) {
  const mime = String(file?.content_type || "").toLowerCase() || mimeFromName(file?.name || file?.url);
  return {
    url: file.url,
    type: mediaKind({ mime, name: file.name, url: file.url }),
    mime,
    name: file.name || "",
    size: Number(file.size) || null,
    width: probe.width || null,
    height: probe.height || null,
    duration_s: probe.duration_s || null,
    media_file_id: file.id || null,
    alt: "",
  };
}

// ---- validation (mirror of the server) ----------------------------------------------------------

const MB = (n) => `${Math.round((n / 1000000) * 10) / 10} MB`;
const secs = (s) => (s >= 3600 ? `${Math.round((s / 3600) * 10) / 10} hours` : s >= 60 ? `${Math.round((s / 60) * 10) / 10} minutes` : `${s} seconds`);

export function validateForNetwork(post, network) {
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

export function validatePost(post, networks) {
  const byNetwork = {};
  let blocking = false;
  for (const n of [...new Set(networks || [])]) {
    const issues = validateForNetwork(post, n);
    byNetwork[n] = issues;
    if (issues.some((i) => i.level === "error")) blocking = true;
  }
  return { byNetwork, blocking };
}

/** Characters left for the caption on each chosen network: [{ network, used, max, over }]. */
export function captionCounters(post, networks) {
  return [...new Set(networks)].map((n) => {
    const used = textLength(n, textFor(post, n));
    return { network: n, used, max: RULES[n].text_max, over: used > RULES[n].text_max };
  });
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

export function isValidTimeZone(tz) {
  if (!tz || typeof tz !== "string") return false;
  try {
    partsFormatter(tz);
    return true;
  } catch {
    return false;
  }
}

export function resolveTimeZone(...candidates) {
  for (const c of candidates) {
    const tz = c === "Asia/Calcutta" ? "Asia/Kolkata" : c;
    if (isValidTimeZone(tz)) return tz;
  }
  return DEFAULT_TIMEZONE;
}

const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export function zonedParts(ms, tz) {
  const parts = partsFormatter(tz).formatToParts(new Date(ms));
  const get = (t) => parts.find((p) => p.type === t)?.value;
  return { year: Number(get("year")), month: Number(get("month")), day: Number(get("day")), hour: Number(get("hour")) % 24, minute: Number(get("minute")), second: Number(get("second")), weekday: WEEKDAYS[get("weekday")] ?? 0 };
}

function offsetMs(ms, tz) {
  const p = zonedParts(ms, tz);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}

export function zonedTimeToUtc(year, month, day, hour, minute, tz) {
  const guess = Date.UTC(year, month - 1, day, hour, minute, 0);
  let t = guess - offsetMs(guess, tz);
  const o2 = offsetMs(t, tz);
  if (guess - o2 !== t) t = guess - o2;
  return t;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;
export function parseTime(v) {
  const m = TIME_RE.exec(String(v || "").trim());
  return m ? { hour: Number(m[1]), minute: Number(m[2]) } : null;
}
export function parseDate(v) {
  const m = DATE_RE.exec(String(v || "").trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  return { year: y, month: mo, day: d };
}
export function localToUtcMs(date, time, tz) {
  const d = parseDate(date);
  const t = parseTime(time);
  if (!d || !t) return null;
  return zonedTimeToUtc(d.year, d.month, d.day, t.hour, t.minute, tz);
}
const pad = (n) => String(n).padStart(2, "0");
export function utcToLocal(ms, tz) {
  const p = zonedParts(ms, tz);
  return { date: `${p.year}-${pad(p.month)}-${pad(p.day)}`, time: `${pad(p.hour)}:${pad(p.minute)}` };
}
function addDays({ year, month, day }, n) {
  const t = new Date(Date.UTC(year, month - 1, day + n));
  return { year: t.getUTCFullYear(), month: t.getUTCMonth() + 1, day: t.getUTCDate() };
}
const dayNumber = ({ year, month, day }) => Math.floor(Date.UTC(year, month - 1, day) / 86400000);

/** "Nov 25, 2026, 9:30 AM" in tz. */
export function formatWhen(ms, tz, opts = {}) {
  if (!Number.isFinite(ms)) return "";
  try {
    return new Date(ms).toLocaleString("en-US", { timeZone: tz, month: "short", day: "numeric", year: opts.year === false ? undefined : "numeric", hour: "numeric", minute: "2-digit" });
  } catch {
    return new Date(ms).toLocaleString();
  }
}

export function formatTime(ms, tz) {
  try {
    return new Date(ms).toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" });
  } catch {
    return "";
  }
}

export function zoneLabel(tz, at = Date.now()) {
  try {
    const name = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "short" }).formatToParts(new Date(at)).find((p) => p.type === "timeZoneName")?.value || tz;
    return tz === "Asia/Kolkata" ? "IST" : name;
  } catch {
    return tz;
  }
}

// ---- recurring / evergreen ----------------------------------------------------------------------

const FREQS = new Set(["daily", "weekly", "monthly"]);
export function normalizeRecurrence(input) {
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
  return { freq, interval, weekdays, time: `${pad(time.hour)}:${pad(time.minute)}`, start_date: `${start.year}-${pad(start.month)}-${pad(start.day)}`, until: until ? `${until.year}-${pad(until.month)}-${pad(until.day)}` : null, count };
}

function ruleMatchesDay(rule, day) {
  const start = parseDate(rule.start_date);
  const diff = dayNumber(day) - dayNumber(start);
  if (diff < 0) return false;
  if (rule.until && dayNumber(day) > dayNumber(parseDate(rule.until))) return false;
  if (rule.freq === "daily") return diff % rule.interval === 0;
  if (rule.freq === "weekly") {
    const wd = new Date(Date.UTC(day.year, day.month - 1, day.day)).getUTCDay();
    if (!rule.weekdays.includes(wd)) return false;
    const startWd = new Date(Date.UTC(start.year, start.month - 1, start.day)).getUTCDay();
    return Math.floor((diff + startWd) / 7) % rule.interval === 0;
  }
  const months = (day.year - start.year) * 12 + (day.month - start.month);
  if (months % rule.interval !== 0) return false;
  const last = new Date(Date.UTC(day.year, day.month, 0)).getUTCDate();
  return day.day === Math.min(start.day, last);
}

export function nextOccurrence(rule, afterMs, tz) {
  const t = parseTime(rule.time);
  const p = zonedParts(afterMs, tz);
  let day = { year: p.year, month: p.month, day: p.day };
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

/** The next `n` occurrence times (for the composer preview and the calendar). */
export function upcomingOccurrences(rule, fromMs, tz, n = 5) {
  const out = [];
  let t = fromMs;
  for (let i = 0; i < n; i++) {
    t = nextOccurrence(rule, t, tz);
    if (t === null) break;
    if (rule.count && out.length >= rule.count) break;
    out.push(t);
  }
  return out;
}

export const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function describeRecurrence(rule) {
  if (!rule) return "";
  const every = rule.interval > 1 ? `Every ${rule.interval} ${rule.freq === "daily" ? "days" : rule.freq === "weekly" ? "weeks" : "months"}` : rule.freq === "daily" ? "Every day" : rule.freq === "weekly" ? "Every week" : "Every month";
  const on = rule.freq === "weekly" ? ` on ${rule.weekdays.map((d) => WEEKDAY_NAMES[d].slice(0, 3)).join(", ")}` : rule.freq === "monthly" ? ` on day ${Number(rule.start_date.slice(8, 10))}` : "";
  const end = rule.until ? `, until ${rule.until}` : rule.count ? `, ${rule.count} times` : "";
  return `${every}${on} at ${rule.time}${end}`;
}

export function normalizeSlots(list) {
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

export function nextSlotMs(slots, afterMs, tz) {
  if (!Array.isArray(slots) || !slots.length) return null;
  const p = zonedParts(afterMs, tz);
  let day = { year: p.year, month: p.month, day: p.day };
  for (let i = 0; i < 8; i++) {
    const wd = new Date(Date.UTC(day.year, day.month - 1, day.day)).getUTCDay();
    let best = null;
    for (const s of slots) {
      if (s.day !== wd) continue;
      const t = parseTime(s.time);
      const at = zonedTimeToUtc(day.year, day.month, day.day, t.hour, t.minute, tz);
      if (at > afterMs && (best === null || at < best)) best = at;
    }
    if (best !== null) return best;
    day = addDays(day, 1);
  }
  return null;
}

// ---- CSV ----------------------------------------------------------------------------------------

export function parseCsv(text) {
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

export function normalizeCsvDate(v) {
  const s = String(v || "").trim();
  if (parseDate(s)) return s;
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (!m) return null;
  const iso = `${m[3]}-${pad(Number(m[2]))}-${pad(Number(m[1]))}`;
  return parseDate(iso) ? iso : null;
}

export function normalizeCsvTime(v) {
  const s = String(v || "").trim().toUpperCase();
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?$/.exec(s);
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

function cleanDefaults(defaults) {
  const out = {};
  for (const n of NETWORKS) {
    const d = defaults?.[n];
    if (!d) continue;
    const c = {};
    if (n === "tiktok" && ["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR", "SELF_ONLY"].includes(d.privacy)) c.privacy = d.privacy;
    if (n === "youtube" && ["public", "unlisted", "private"].includes(d.privacy)) c.privacy = d.privacy;
    if (Object.keys(c).length) out[n] = c;
  }
  return out;
}

/** Same rules as the server's validateCsvRows (the server checks again on import). */
export function validateCsvRows(table, { tz = DEFAULT_TIMEZONE, now = Date.now(), networks = [], maxRows = CSV_MAX_ROWS, defaults = {} } = {}) {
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
  const defs = cleanDefaults(defaults);
  body.slice(0, maxRows).forEach((cells, i) => {
    const line = i + 2;
    const get = (name) => (col(name) >= 0 ? String(cells[col(name)] ?? "").trim() : "");
    const rowErrors = [];
    const date = normalizeCsvDate(get("date"));
    const time = normalizeCsvTime(get("time"));
    if (!date) rowErrors.push("date must look like 2026-11-25 (or 25/11/2026)");
    if (!time) rowErrors.push("time must look like 09:30 or 9:30 PM");
    let scheduledMs = null;
    if (date && time) {
      scheduledMs = localToUtcMs(date, time, tz);
      if (scheduledMs <= now + 60 * 1000) rowErrors.push(`${date} ${time} is in the past`);
    }
    const mediaUrls = get("media_urls").split(/[|\s]+/).filter(Boolean);
    const badUrl = mediaUrls.find((u) => !isHttpsUrl(u));
    if (badUrl) rowErrors.push(`media URL "${badUrl.slice(0, 60)}" must start with https://`);
    const media = mediaUrls.filter(isHttpsUrl).map((url) => {
      const name = url.split("?")[0].split("/").pop();
      const mime = mimeFromName(name || url);
      return { url, type: mediaKind({ mime, name, url }), mime, name, size: null, width: null, height: null, duration_s: null };
    });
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
      const o = { ...defs[n] };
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

/** The template users download (header + two example rows, CRLF, quoted like a spreadsheet writes it). */
export function csvTemplate(tz = DEFAULT_TIMEZONE, now = Date.now()) {
  const day = (n) => utcToLocal(now + n * 86400000, tz).date;
  const rows = [
    CSV_COLUMNS,
    [day(1), "09:30", "Fresh batch out of the oven! Come by before noon. #bakery", "", "https://example.com/menu", "Open 8am to 8pm", "", ""],
    [day(2), "6:00 PM", "Our new menu is live", "https://example.com/photo.jpg", "", "", "facebook|instagram", ""],
  ];
  return rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\r\n");
}

// ---- posts, status and the calendar -------------------------------------------------------------

export const STATUS_META = {
  draft: { label: "Draft", tone: "neutral" }, // i18n-ignore: English fallback; shown through marketing:social
  scheduled: { label: "Scheduled", tone: "blue" }, // i18n-ignore: English fallback; shown through marketing:social
  publishing: { label: "Publishing", tone: "amber" }, // i18n-ignore: English fallback; shown through marketing:social
  published: { label: "Published", tone: "green" }, // i18n-ignore: English fallback; shown through marketing:social
  partial: { label: "Partly published", tone: "amber" }, // i18n-ignore: English fallback; shown through marketing:social
  failed: { label: "Failed", tone: "red" }, // i18n-ignore: English fallback; shown through marketing:social
  queued: { label: "In queue", tone: "neutral" }, // i18n-ignore: English fallback; shown through marketing:social
  used: { label: "Used", tone: "neutral" }, // i18n-ignore: English fallback; shown through marketing:social
  recurring: { label: "Recurring", tone: "blue" }, // i18n-ignore: English fallback; shown through marketing:social
  ended: { label: "Ended", tone: "neutral" }, // i18n-ignore: English fallback; shown through marketing:social
};

export const TARGET_META = {
  pending: { label: "Scheduled", tone: "blue" }, // i18n-ignore: English fallback; shown through marketing:social
  publishing: { label: "Publishing", tone: "amber" }, // i18n-ignore: English fallback; shown through marketing:social
  processing: { label: "Processing", tone: "amber" }, // i18n-ignore: English fallback; shown through marketing:social
  retrying: { label: "Retrying", tone: "amber" }, // i18n-ignore: English fallback; shown through marketing:social
  published: { label: "Published", tone: "green" }, // i18n-ignore: English fallback; shown through marketing:social
  failed: { label: "Failed", tone: "red" }, // i18n-ignore: English fallback; shown through marketing:social
};

export const TABS = [
  { key: "all", label: "All" }, // i18n-ignore: English fallback; shown through marketing:social
  { key: "drafts", label: "Drafts" }, // i18n-ignore: English fallback; shown through marketing:social
  { key: "scheduled", label: "Scheduled" }, // i18n-ignore: English fallback; shown through marketing:social
  { key: "published", label: "Published" }, // i18n-ignore: English fallback; shown through marketing:social
  { key: "failed", label: "Failed" }, // i18n-ignore: English fallback; shown through marketing:social
];

const TAB_STATUSES = {
  drafts: ["draft"],
  scheduled: ["scheduled", "publishing", "recurring"],
  published: ["published", "partial"],
  failed: ["failed", "partial"],
};

/** Posts that belong in a calendar tab (Evergreen library items stay in their queue). */
export function postsForTab(posts, tab) {
  const list = (posts || []).filter((p) => !["queued", "used"].includes(p.status));
  if (tab === "all" || !TAB_STATUSES[tab]) return list;
  return list.filter((p) => TAB_STATUSES[tab].includes(p.status) && (tab !== "failed" || p.status === "failed" || Number(p.failed_count) > 0));
}

export function tabCounts(posts) {
  const out = {};
  for (const t of TABS) out[t.key] = postsForTab(posts, t.key).length;
  return out;
}

/** The moment a post sits on the calendar: when it went out, when it's due, or when it was last edited. */
export function postTime(p) {
  if (Number.isFinite(p?.scheduled_ms) && p.scheduled_ms) return p.scheduled_ms;
  const t = Date.parse(p?.first_published_at || p?.updated_at || p?.created_at || "");
  return Number.isFinite(t) ? t : null;
}

const dayKey = (p) => `${p.year}-${pad(p.month)}-${pad(p.day)}`;

/** "YYYY-MM-DD" of `ms` in tz. */
export function dayKeyOf(ms, tz) {
  return dayKey(zonedParts(ms, tz));
}

/**
 * Month grid in tz: whole weeks (Sunday first) covering `year`/`month` (1-12).
 * [{ key: "YYYY-MM-DD", day, inMonth, isToday }]
 */
export function monthGrid(year, month, tz, now = Date.now()) {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const lead = first.getUTCDay();
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const total = Math.ceil((lead + days) / 7) * 7;
  const today = dayKeyOf(now, tz);
  const out = [];
  for (let i = 0; i < total; i++) {
    const d = new Date(Date.UTC(year, month - 1, 1 - lead + i));
    const key = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
    out.push({ key, day: d.getUTCDate(), inMonth: d.getUTCMonth() === month - 1, isToday: key === today });
  }
  return out;
}

/** The 7 days (Sunday first) of the week holding `anchorMs`, in tz. */
export function weekDays(anchorMs, tz, now = Date.now()) {
  const p = zonedParts(anchorMs, tz);
  const today = dayKeyOf(now, tz);
  const out = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(Date.UTC(p.year, p.month - 1, p.day - p.weekday + i));
    const key = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
    out.push({ key, day: d.getUTCDate(), weekday: i, month: d.getUTCMonth() + 1, year: d.getUTCFullYear(), isToday: key === today });
  }
  return out;
}

/** Map "YYYY-MM-DD" -> posts that day (in tz), each day sorted by time. */
export function groupByDay(posts, tz) {
  const map = new Map();
  for (const p of posts || []) {
    const t = postTime(p);
    if (t === null) continue;
    const k = dayKeyOf(t, tz);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(p);
  }
  for (const list of map.values()) list.sort((a, b) => postTime(a) - postTime(b));
  return map;
}

/** Recurring series shown on the calendar as their upcoming occurrences (not yet created as posts). */
export function recurringGhosts(posts, fromMs, toMs, tz) {
  const out = [];
  for (const p of posts || []) {
    if (p.status !== "recurring" || !p.recurrence) continue;
    let t = Number(p.recurrence_next_ms) || nextOccurrence(p.recurrence, fromMs - 1, tz);
    let n = Number(p.occurrences_created) || 0;
    for (let i = 0; i < 62 && t !== null && t <= toMs; i++) {
      if (p.recurrence.count && n >= p.recurrence.count) break;
      if (t >= fromMs) out.push({ ...p, id: `${p.id}@${t}`, series_id: p.id, scheduled_ms: t, status: "scheduled", ghost: true });
      n++;
      t = nextOccurrence(p.recurrence, t, tz);
    }
  }
  return out;
}

/** The networks a post goes to, from its targets (or its saved networks). */
export function postNetworks(p) {
  const fromTargets = Object.values(p?.targets || {}).map((t) => t.network);
  return [...new Set(fromTargets.length ? fromTargets : p?.networks || [])].filter((n) => RULES[n]);
}

/** One line for a post in lists: its caption, else its media name, else "(no caption)". */
export function postTitle(p) {
  const t = String(p?.text || "").replace(/\s+/g, " ").trim();
  if (t) return t.length > 90 ? `${t.slice(0, 89)}…` : t;
  const m = (p?.media || [])[0];
  return m ? m.name || (mediaKind(m) === "video" ? "Video post" : "Image post") : "(no caption)";
}

/** Reads a media file's dimensions / duration in the browser (best effort; resolves {} on failure). */
export function probeMedia(item, { timeoutMs = 8000 } = {}) {
  if (typeof document === "undefined" || !item?.url) return Promise.resolve({});
  return new Promise((resolve) => {
    const done = (v) => { clearTimeout(timer); resolve(v); };
    const timer = setTimeout(() => resolve({}), timeoutMs);
    if (mediaKind(item) === "video") {
      const v = document.createElement("video");
      v.preload = "metadata";
      v.onloadedmetadata = () => done({ width: v.videoWidth || null, height: v.videoHeight || null, duration_s: Number.isFinite(v.duration) ? Math.round(v.duration * 10) / 10 : null });
      v.onerror = () => done({});
      v.src = item.url;
    } else {
      const img = new Image();
      img.onload = () => done({ width: img.naturalWidth || null, height: img.naturalHeight || null });
      img.onerror = () => done({});
      img.src = item.url;
    }
  });
}
