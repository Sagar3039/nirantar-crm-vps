/**
 * Tasks (activities of type "task"): the pure rules the Tasks API and the reminder sweep share. No database here.
 *   isTaskDone(doc)              "completed" / "done" status or completed: true (the two forms writers use)
 *   nextDueDate(day, cfg)        the next "YYYY-MM-DD" of a repeating task (TaskDrawer recurring_config)
 *   nextRecurringTask(doc)       the fields of the next occurrence when a repeating task is completed, or null (ended)
 *   cleanTaskQuery(q)            the Tasks tab's query string -> validated filters
 */
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
/** TaskDrawer weekday keys (S M T W T2 F S2) -> getUTCDay numbers. */
const DAY_KEYS = { S: 0, M: 1, T: 2, W: 3, T2: 4, F: 5, S2: 6 };
const UNITS = new Set(["days", "weeks", "months", "years"]);
const MAX_OCCURRENCES = 1000;

export const isTaskDone = (d) => Boolean(d) && (["completed", "done"].includes(String(d.status || "")) || d.completed === true || d.completed === "true");

const pad = (n) => String(n).padStart(2, "0");
const ymd = (dt) => `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
const parseDay = (s) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ""));
  if (!m) return null;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return Number.isNaN(dt.getTime()) ? null : dt;
};

/** Adds whole months, keeping the day of month where it exists (Jan 31 + 1 month -> Feb 28/29). */
function addMonths(dt, n, dayOfMonth) {
  const y = dt.getUTCFullYear();
  const m = dt.getUTCMonth() + n;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(dayOfMonth, last)));
}

/**
 * The next due day after `day` for recurring_config { repeat_interval, repeat_unit, repeat_days }. Weeks with
 * repeat_days: the next listed weekday in this week, else the first listed weekday `interval` weeks on.
 */
export function nextDueDate(day, cfg = {}) {
  const from = parseDay(day);
  if (!from) return null;
  const every = Math.max(1, Math.min(Math.floor(Number(cfg.repeat_interval) || 1), 365));
  const unit = UNITS.has(cfg.repeat_unit) ? cfg.repeat_unit : "days";
  if (unit === "days") return ymd(new Date(from.getTime() + every * 86400000));
  if (unit === "months") return ymd(addMonths(from, every, from.getUTCDate()));
  if (unit === "years") return ymd(addMonths(from, every * 12, from.getUTCDate()));
  const days = [...new Set((Array.isArray(cfg.repeat_days) ? cfg.repeat_days : []).map((k) => DAY_KEYS[k]).filter((n) => n !== undefined))].sort((a, b) => a - b);
  if (!days.length) return ymd(new Date(from.getTime() + every * 7 * 86400000));
  const dow = from.getUTCDay();
  const later = days.find((d) => d > dow);
  if (later !== undefined) return ymd(new Date(from.getTime() + (later - dow) * 86400000));
  // first listed weekday of the week `every` weeks after this one (weeks start on Sunday, as the picker shows them)
  const weekStart = from.getTime() - dow * 86400000;
  return ymd(new Date(weekStart + every * 7 * 86400000 + days[0] * 86400000));
}

/**
 * A repeating task was completed: the next occurrence (a new pending task), or null when the series ended
 * (ends "date" passed, ends "count" reached, no due date). `doc` is the Activity document (activityDoc shape).
 */
export function nextRecurringTask(doc, { today = null } = {}) {
  if (!doc || doc.type !== "task" || !doc.is_recurring || !doc.recurring_config || typeof doc.recurring_config !== "object") return null;
  const cfg = doc.recurring_config;
  const base = DATE_ONLY.test(String(doc.due_date || "")) ? doc.due_date : String(doc.due_date || "").slice(0, 10);
  let next = nextDueDate(base, cfg);
  if (!next) return null;
  // a late completion does not leave the series in the past: catch up to today (at most MAX_OCCURRENCES steps)
  const index = Math.max(1, Math.floor(Number(doc.recurrence_index) || 1));
  let n = index + 1;
  if (today && DATE_ONLY.test(today)) {
    let guard = 0;
    while (next < today && guard++ < MAX_OCCURRENCES) { next = nextDueDate(next, cfg); n++; }
  }
  if (cfg.ends === "date" && DATE_ONLY.test(String(cfg.ends_date || "")) && next > cfg.ends_date) return null;
  if (cfg.ends === "count" && n > Math.max(1, Math.floor(Number(cfg.ends_count) || 10))) return null;
  if (n > MAX_OCCURRENCES) return null;
  const { id: _id, created_date: _c, updated_date: _u, completed_at: _ca, completed_by: _cb, updated_by: _ub, sub_account_id: _s, agency_id: _a, ...rest } = doc;
  return {
    ...rest,
    status: "pending",
    completed: false,
    due_date: next,
    due_datetime: rest.due_datetime ? `${next}${String(rest.due_datetime).slice(10)}` : rest.due_datetime,
    recurrence_index: n,
    recurrence_of: doc.recurrence_of || doc.id,
  };
}

const LISTS = new Set(["all", "due_today", "overdue", "upcoming", "completed", "pending"]);
const DUE = new Set(["any", "today", "tomorrow", "this_week", "next_week", "overdue", "no_date"]);
const SORTS = new Set(["due_date_asc", "due_date_desc", "title_asc", "title_desc", "newest", "oldest"]);
const OBJECTS = new Set(["all", "contact", "opportunity", "company"]);
const ID_RE = /^[A-Za-z0-9_@.+-]{1,200}$/;

/** -> { list, status, due, object, assignees[], unassigned, q, contactId, sort, offset, limit, today, tz } or throws a message. */
export function cleanTaskQuery(q = {}) {
  const pick = (v, set, dflt) => (set.has(String(v || "")) ? String(v) : dflt);
  const today = String(q.today || "");
  if (today && !DATE_ONLY.test(today)) throw new Error("today must be YYYY-MM-DD.");
  let tz = String(q.tz || "UTC");
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); } catch { tz = "UTC"; }
  const assignees = String(q.assignee || "").split(",").map((s) => s.trim()).filter(Boolean);
  const unassigned = assignees.includes("unassigned");
  const ids = assignees.filter((s) => s !== "unassigned");
  if (!ids.every((s) => ID_RE.test(s))) throw new Error("assignee is invalid.");
  return {
    list: pick(q.list, LISTS, "all"),
    status: pick(q.status, new Set(["all", "pending", "completed"]), "all"),
    due: pick(q.due, DUE, "any"),
    object: pick(q.object, OBJECTS, "all"),
    assignees: ids.slice(0, 20),
    unassigned,
    q: String(q.q || "").trim().slice(0, 200),
    contactId: q.contact_id ? String(q.contact_id) : null,
    sort: pick(q.sort, SORTS, "due_date_asc"),
    offset: Math.max(0, Math.min(Math.floor(Number(q.offset) || 0), 1000000)),
    limit: Math.max(1, Math.min(Math.floor(Number(q.limit) || 20), 500)),
    today: today || null,
    tz,
  };
}

/** "YYYY-MM-DD" plus n days. */
export function addDays(day, n) {
  const d = parseDay(day);
  return d ? ymd(new Date(d.getTime() + n * 86400000)) : null;
}
