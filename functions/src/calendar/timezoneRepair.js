/**
 * One-off repair of calendar time zones left on the old US default (functions/scripts/repairCalendarTimezones.js).
 *
 * Until 2026-11-21 the Availability tab showed every unsaved schedule as "GMT-05:00 America/New_York (EST)", and
 * until this sweep the calendar editor's custom hours fell back to the same New York entry whenever the browser
 * reported a zone missing from its short list (Chrome on Indian PCs reports "Asia/Calcutta", which it lacked). Anyone
 * who saved without touching the zone stored New York: 8 AM-5 PM became 6:30 PM-3:30 AM for an Indian business.
 *
 * What counts as a repair candidate (all must hold):
 *   - the stored zone is exactly that old default label (any other New York spelling was typed or picked on purpose);
 *   - the sub-account is in India: its time zone is IST, or it has no time zone and its country / dialling code is
 *     India (a sub-account set to a US zone is never touched);
 *   - nobody confirmed the zone since (timezone_confirmed, written when someone keeps New York in the app);
 *   - it was last saved before the cutoff for its collection (a later save of New York is a choice: the defaults no
 *     longer offer it to Indian users).
 * Each repair writes timezone_repair { from, to, at, by } so the app can show "we changed this" with a one-click way
 * back, and so --revert can undo it. Pure planning (no writes) is separated so it is unit tested.
 */
const OLD_DEFAULT_LABEL = "GMT-05:00 America/New_York (EST)";
const OLD_DEFAULT_IANA = "America/New_York";
const IST_LABEL = "GMT+05:30 Asia/Kolkata (IST)";
const IST_IANA = "Asia/Kolkata";
const REPAIR_BY = "repairCalendarTimezones";

/** When each default stopped offering New York (UTC). Schedules: commit 71b5e95 (Availability tab default). */
const DEFAULT_CUTOFFS = {
  CalendarSchedule: "2026-11-21T09:54:26.000Z",
  // The calendar editor's fallback is fixed by this sweep: until it is deployed every save could still pick it up.
  BookingCalendar: null, // null = "now" (the time the script runs)
};

const INDIA_ZONES = new Set(["Asia/Kolkata", "Asia/Calcutta"]);

/** Why a sub-account counts as Indian ("timezone" | "country" | "dial_code"), or "" when it doesn't. */
function indiaSignal(sub) {
  if (!sub) return "";
  const tz = String(sub.timezone || "").trim();
  if (INDIA_ZONES.has(tz)) return "timezone";
  if (tz) return ""; // an explicit non-Indian zone: leave it alone
  const country = String(sub.country || "").trim().toLowerCase();
  if (country === "india" || country === "in") return "country";
  const dial = String(sub.phone_country_code || "").replace(/[^\d]/g, "");
  if (dial === "91") return "dial_code";
  return "";
}

const savedAt = (d) => {
  const t = Date.parse(d?.updated_at || d?.created_at || "");
  return Number.isFinite(t) ? t : 0; // never stamped = saved by the oldest builds
};

/**
 * One candidate doc -> { action: "repair", patch, ... } or { action: "skip", why }.
 * kind: "CalendarSchedule" (zone in `timezone`) | "BookingCalendar" (zone in custom_schedule.timezone).
 */
function decide(kind, id, data, sub, { cutoffMs, at }) {
  const base = { collection: kind, id, sub_account_id: data.sub_account_id || "" };
  const zone = kind === "BookingCalendar" ? data.custom_schedule?.timezone : data.timezone;
  if (zone !== OLD_DEFAULT_LABEL) return { ...base, action: "skip", why: "not the old default" };
  if (data.timezone_confirmed === true) return { ...base, action: "skip", why: "confirmed in the app" };
  const signal = indiaSignal(sub);
  if (!sub) return { ...base, action: "skip", why: "sub-account not found" };
  if (!signal) return { ...base, action: "skip", why: "sub-account is not in India" };
  if (cutoffMs && savedAt(data) >= cutoffMs) return { ...base, action: "skip", why: "saved after the default changed (a choice)" };
  const repair = { from: OLD_DEFAULT_LABEL, to: IST_LABEL, at, by: REPAIR_BY };
  let patch;
  if (kind === "BookingCalendar") {
    patch = { "custom_schedule.timezone": IST_LABEL, timezone_repair: repair };
    // The editor also stores the IANA zone of custom hours on the calendar itself.
    if (data.availability_source === "custom" && data.timezone === OLD_DEFAULT_IANA) patch.timezone = IST_IANA;
  } else {
    patch = { timezone: IST_LABEL, timezone_repair: repair };
  }
  return { ...base, action: "repair", signal, patch };
}

/** Reads every candidate and decides. db: Firestore-like (collection().where().get(), doc().get()). */
async function planRepairs(db, { now = Date.now(), cutoffs = {} } = {}) {
  const at = new Date(now).toISOString();
  const cut = { ...DEFAULT_CUTOFFS, ...cutoffs };
  const cutoffMs = (kind) => (cut[kind] ? Date.parse(cut[kind]) : now);
  const [schedules, calendars] = await Promise.all([
    db.collection("CalendarSchedule").where("timezone", "==", OLD_DEFAULT_LABEL).get(),
    db.collection("BookingCalendar").where("custom_schedule.timezone", "==", OLD_DEFAULT_LABEL).get(),
  ]);
  const subs = new Map();
  const subOf = async (id) => {
    if (!id) return null;
    if (!subs.has(id)) {
      const s = await db.collection("SubAccount").doc(id).get();
      subs.set(id, s.exists ? s.data() : null);
    }
    return subs.get(id);
  };
  const out = [];
  for (const [kind, snap] of [["CalendarSchedule", schedules], ["BookingCalendar", calendars]]) {
    for (const d of snap.docs) {
      const data = d.data();
      out.push(decide(kind, d.id, data, await subOf(data.sub_account_id), { cutoffMs: cutoffMs(kind), at }));
    }
  }
  return out;
}

async function applyRepairs(db, plan) {
  let written = 0;
  for (const p of plan) {
    if (p.action !== "repair") continue;
    await db.collection(p.collection).doc(p.id).update({ ...p.patch, updated_at: p.patch.timezone_repair.at });
    written += 1;
  }
  return written;
}

/** --revert: puts back New York on docs this script changed that nobody has touched since. */
async function planReverts(db) {
  const out = [];
  for (const kind of ["CalendarSchedule", "BookingCalendar"]) {
    const snap = await db.collection(kind).where("timezone_repair.by", "==", REPAIR_BY).get();
    for (const d of snap.docs) {
      const data = d.data();
      const zone = kind === "BookingCalendar" ? data.custom_schedule?.timezone : data.timezone;
      const base = { collection: kind, id: d.id, sub_account_id: data.sub_account_id || "" };
      if (data.timezone_repair?.acknowledged_at || zone !== data.timezone_repair?.to) {
        out.push({ ...base, action: "skip", why: "changed or confirmed in the app since" });
        continue;
      }
      const patch = kind === "BookingCalendar"
        ? { "custom_schedule.timezone": data.timezone_repair.from, timezone_repair: null, ...(data.timezone === IST_IANA && data.availability_source === "custom" ? { timezone: OLD_DEFAULT_IANA } : {}) }
        : { timezone: data.timezone_repair.from, timezone_repair: null };
      out.push({ ...base, action: "revert", patch });
    }
  }
  return out;
}

async function applyReverts(db, plan) {
  let written = 0;
  for (const p of plan) {
    if (p.action !== "revert") continue;
    await db.collection(p.collection).doc(p.id).update(p.patch);
    written += 1;
  }
  return written;
}

module.exports = {
  OLD_DEFAULT_LABEL, IST_LABEL, REPAIR_BY, DEFAULT_CUTOFFS,
  indiaSignal, decide, planRepairs, applyRepairs, planReverts, applyReverts,
};
