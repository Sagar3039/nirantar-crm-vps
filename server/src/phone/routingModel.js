/**
 * Inbound call handling settings of a sub-account and the pure decisions behind the voice webhooks (GoHighLevel-style:
 * ring the team at once or one after the other / round robin, business hours, after-hours forward or voicemail, a
 * press-1 / press-2 menu, extra forwarding numbers, a whisper to the person who answers, voicemail greeting,
 * missed-call text-back). Stored in sub_accounts.settings (the keys the Firebase settings page already writes, plus
 * `call_routing`), so values imported from Firestore keep working.
 *
 *   callSettings(settings)                 -> normalized settings with defaults (never throws)
 *   parseCallSettingsPatch(body, current)  -> settings keys to merge (validated; throws InputError)
 *   isOpenAt(businessHours, date, tz)      -> true when inside business hours (or hours are off)
 *   rotate(list, start)                    -> list starting at `start` (round robin)
 *   buildLegs({ takers, routing, users, numbers }) -> [{ clients: [uid], numbers: [E.164] }] in ring order
 *   ivrOption(ivr, digits)                 -> the menu option for the pressed key, or null
 */
import { InputError } from "../lib/contactModel.js";
import { digitsOf, ringTargets } from "../conversations/model.js";

export const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
export const MODES = ["simultaneous", "sequential", "round_robin"];
export const IVR_ACTIONS = ["ring", "forward", "voicemail"];
export const DEFAULT_VOICEMAIL_TEXT = "Sorry we missed you. Please leave a message after the tone.";
export const DEFAULT_MISSED_TEXT = "Hi, this is {{location.name}}. Sorry we missed your call, how can we help?";
export const DEFAULT_WHISPER = "Call from {{contact.name}}.";
const E164 = /^\+[1-9]\d{7,14}$/;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

const str = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const uniq = (a) => [...new Set(a)];
const uidList = (v) => (Array.isArray(v) ? uniq(v.filter((x) => typeof x === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(x))).slice(0, 50) : []);
const numList = (v) => (Array.isArray(v) ? uniq(v.map((x) => String(x || "").replace(/[\s()-]/g, "")).filter((x) => E164.test(x))).slice(0, 10) : []);
const httpsUrl = (v) => {
  const s = str(v, 1000);
  try { return s && new URL(s).protocol === "https:" ? s : ""; } catch { return ""; }
};
function validTz(tz) {
  if (!tz) return null;
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return tz; } catch { return null; }
}

function cleanHours(h) {
  const out = {};
  for (const d of DAYS) {
    const ranges = Array.isArray(h?.[d]) ? h[d] : [];
    out[d] = ranges.filter((r) => Array.isArray(r) && HHMM.test(r[0]) && HHMM.test(r[1]) && r[0] < r[1]).slice(0, 4).map((r) => [r[0], r[1]]);
  }
  return out;
}

const DEFAULT_HOURS = Object.fromEntries(DAYS.map((d) => [d, d === "sun" || d === "sat" ? [] : [["09:00", "17:00"]]]));

/** Stored settings -> what the webhooks use. Unknown / broken values fall back to the defaults. */
export function callSettings(settings = {}, { timezone = null } = {}) {
  const s = settings && typeof settings === "object" ? settings : {};
  const r = s.call_routing && typeof s.call_routing === "object" ? s.call_routing : {};
  const t = Number(s.incoming_call_timeout);
  const bh = r.business_hours && typeof r.business_hours === "object" ? r.business_hours : {};
  const ah = r.after_hours && typeof r.after_hours === "object" ? r.after_hours : {};
  const ivr = r.ivr && typeof r.ivr === "object" ? r.ivr : {};
  const wh = r.whisper && typeof r.whisper === "object" ? r.whisper : {};
  const each = Number(r.ring_seconds_each);
  return {
    timeout: Number.isFinite(t) && t >= 5 && t <= 120 ? Math.round(t) : 20,
    voicemail_enabled: s.voicemail_enabled !== false,
    voicemail_text: str(s.voicemail_message, 500) || DEFAULT_VOICEMAIL_TEXT,
    voicemail_audio_url: httpsUrl(s.voicemail_greeting_url) || null,
    // Only an explicit "on" sends texts (the Firebase page showed it on by default but nothing ever sent them).
    missed_text: s.auto_missed_call_text_back === true,
    missed_text_message: str(s.missed_call_text_back_message, 640) || DEFAULT_MISSED_TEXT,
    routing: {
      mode: MODES.includes(r.mode) ? r.mode : "simultaneous",
      ring_seconds_each: Number.isFinite(each) && each >= 5 && each <= 60 ? Math.round(each) : 15,
      users: uidList(r.users),
      forward_numbers: numList(r.forward_numbers),
      business_hours: {
        enabled: bh.enabled === true,
        timezone: validTz(bh.timezone) || validTz(timezone) || "UTC",
        hours: bh.hours ? cleanHours(bh.hours) : DEFAULT_HOURS,
      },
      after_hours: {
        action: ah.action === "forward" && numList([ah.number]).length ? "forward" : "voicemail",
        number: numList([ah.number])[0] || null,
        message: str(ah.message, 300) || null,
      },
      ivr: {
        enabled: ivr.enabled === true && Array.isArray(ivr.options) && ivr.options.length > 0,
        greeting: str(ivr.greeting, 600) || "Thanks for calling. Press 1 for sales, press 2 for support.",
        timeout_s: Number(ivr.timeout_s) >= 3 && Number(ivr.timeout_s) <= 15 ? Math.round(Number(ivr.timeout_s)) : 6,
        options: (Array.isArray(ivr.options) ? ivr.options : []).filter((o) => o && /^[0-9*#]$/.test(String(o.digit)) && IVR_ACTIONS.includes(o.action)).slice(0, 12).map((o) => ({
          digit: String(o.digit), label: str(o.label, 80), action: o.action, users: uidList(o.users), number: numList([o.number])[0] || null,
        })),
      },
      whisper: { enabled: wh.enabled === true, text: str(wh.text, 300) || DEFAULT_WHISPER },
    },
  };
}

/**
 * A PATCH body from the Phone System page -> the settings keys to merge into sub_accounts.settings. Validation errors
 * use the page's words. Keys left out are not changed.
 */
export function parseCallSettingsPatch(b = {}) {
  const out = {};
  if (b.incoming_call_timeout !== undefined) {
    const t = Number(b.incoming_call_timeout);
    if (!Number.isFinite(t) || t < 5 || t > 120) throw new InputError("Incoming call timeout must be between 5 and 120 seconds.");
    out.incoming_call_timeout = Math.round(t);
  }
  if (b.voicemail_message !== undefined) {
    if (typeof b.voicemail_message !== "string" || b.voicemail_message.length > 500) throw new InputError("The voicemail greeting can be at most 500 characters.");
    out.voicemail_message = b.voicemail_message.trim();
  }
  if (b.voicemail_greeting_url !== undefined) {
    if (b.voicemail_greeting_url && !httpsUrl(b.voicemail_greeting_url)) throw new InputError("The voicemail recording must be an https:// address of an audio file (mp3 or wav).");
    out.voicemail_greeting_url = b.voicemail_greeting_url ? httpsUrl(b.voicemail_greeting_url) : "";
  }
  if (b.voicemail_enabled !== undefined) out.voicemail_enabled = Boolean(b.voicemail_enabled);
  if (b.auto_missed_call_text_back !== undefined) out.auto_missed_call_text_back = Boolean(b.auto_missed_call_text_back);
  if (b.missed_call_text_back_message !== undefined) {
    if (typeof b.missed_call_text_back_message !== "string" || b.missed_call_text_back_message.length > 640) throw new InputError("The missed-call text can be at most 640 characters.");
    out.missed_call_text_back_message = b.missed_call_text_back_message.trim();
  }
  if (b.call_routing !== undefined) {
    const r = b.call_routing;
    if (!r || typeof r !== "object" || Array.isArray(r)) throw new InputError("call_routing must be an object.");
    if (r.mode !== undefined && !MODES.includes(r.mode)) throw new InputError(`Ring mode must be one of ${MODES.join(", ")}.`);
    for (const n of [].concat(r.forward_numbers || [], r.after_hours?.number || [], ...(Array.isArray(r.ivr?.options) ? r.ivr.options.map((o) => o?.number || []) : []))) {
      if (!E164.test(String(n).replace(/[\s()-]/g, ""))) throw new InputError(`"${n}" is not a phone number in international format (for example +14155550100).`);
    }
    if (r.forward_numbers !== undefined && (!Array.isArray(r.forward_numbers) || r.forward_numbers.length > 10)) throw new InputError("At most 10 forwarding numbers.");
    if (r.business_hours?.timezone && !validTz(r.business_hours.timezone)) throw new InputError(`Unknown time zone "${r.business_hours.timezone}".`);
    for (const [d, ranges] of Object.entries(r.business_hours?.hours || {})) {
      if (!DAYS.includes(d)) throw new InputError(`Unknown day "${d}" in business hours.`);
      for (const x of Array.isArray(ranges) ? ranges : [ranges]) {
        if (!Array.isArray(x) || !HHMM.test(x[0]) || !HHMM.test(x[1]) || x[0] >= x[1]) throw new InputError(`Business hours on ${d} must be "HH:MM" from-to pairs, the end after the start.`);
      }
    }
    if (r.after_hours?.action === "forward" && !r.after_hours.number) throw new InputError("Pick the number after-hours calls are forwarded to.");
    if (r.ivr?.enabled) {
      const opts = Array.isArray(r.ivr.options) ? r.ivr.options : [];
      if (!opts.length) throw new InputError("A phone menu needs at least one option.");
      const seen = new Set();
      for (const o of opts) {
        if (!o || !/^[0-9*#]$/.test(String(o.digit))) throw new InputError("Each menu option needs one key: 0-9, * or #.");
        if (seen.has(String(o.digit))) throw new InputError(`Key ${o.digit} is used twice in the menu.`);
        seen.add(String(o.digit));
        if (!IVR_ACTIONS.includes(o.action)) throw new InputError(`Menu option ${o.digit}: the action must be ring, forward or voicemail.`);
        if (o.action === "forward" && !o.number) throw new InputError(`Menu option ${o.digit}: pick the number to forward to.`);
      }
    }
    // Store the normalized form (what callSettings reads back), so the page shows exactly what is used.
    const n = callSettings({ call_routing: r }).routing;
    out.call_routing = {
      mode: n.mode, ring_seconds_each: n.ring_seconds_each, users: n.users, forward_numbers: n.forward_numbers,
      business_hours: { enabled: n.business_hours.enabled, timezone: r.business_hours?.timezone ? n.business_hours.timezone : null, hours: n.business_hours.hours },
      after_hours: n.after_hours, ivr: { ...n.ivr, enabled: r.ivr?.enabled === true }, whisper: n.whisper,
    };
  }
  return out;
}

/** Minutes since midnight and weekday of `date` in time zone `tz`. */
function localParts(date, tz) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(date).map((p) => [p.type, p.value]));
  return { day: String(parts.weekday).slice(0, 3).toLowerCase(), minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}
const toMin = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

export function isOpenAt(bh, date = new Date()) {
  if (!bh?.enabled) return true;
  const { day, minutes } = localParts(date, bh.timezone || "UTC");
  return (bh.hours?.[day] || []).some(([a, b]) => minutes >= toMin(a) && minutes < toMin(b));
}

export function rotate(list, start = 0) {
  if (!list.length) return [];
  const i = ((Number(start) || 0) % list.length + list.length) % list.length;
  return [...list.slice(i), ...list.slice(0, i)];
}

/**
 * takers: [{ uid, data }] who may take calls here (conversations/webhooks callTakers), to: the dialled number,
 * mainNumber: the sub-account's main number. users: limit to these uids (routing.users / an IVR option), [] = all.
 * Simultaneous -> one leg with everyone (browser + forwarded mobiles) and the forwarding numbers.
 * Sequential / round robin -> one leg per person (their browser and, when they forward, their mobile), then one leg
 * per forwarding number.
 */
export function buildLegs({ takers, to, mainNumber = null, mode = "simultaneous", users = [], numbers = [], start = 0 }) {
  const pool = users.length ? takers.filter((t) => users.includes(t.uid)) : takers;
  // Keep the configured order of `users` (who rings first), else the takers' order.
  const ordered = users.length ? users.map((u) => pool.find((t) => t.uid === u)).filter(Boolean) : pool;
  if (mode === "simultaneous") {
    const { clients, numbers: phones } = ringTargets(ordered, to, mainNumber);
    const all = uniq([...phones, ...numbers]);
    return clients.length || all.length ? [{ clients, numbers: all }] : [];
  }
  // People with this number as their own line (call_settings.inbound_number) still win, as in ringTargets.
  const dialled = digitsOf(to);
  const isMain = Boolean(mainNumber) && digitsOf(mainNumber) === dialled;
  const dedicated = dialled && !isMain ? ordered.filter((t) => digitsOf(t.data?.call_settings?.inbound_number) === dialled) : [];
  const people = dedicated.length ? dedicated : ordered;
  const seq = mode === "round_robin" ? rotate(people, start) : people;
  const legs = seq.map((t) => ringTargets([t], to, null)).map((x) => ({ clients: x.clients, numbers: x.numbers }));
  for (const n of uniq(numbers)) legs.push({ clients: [], numbers: [n] });
  return legs.filter((l) => l.clients.length || l.numbers.length);
}

export function ivrOption(ivr, digits) {
  const d = String(digits || "").slice(0, 1);
  return d ? (ivr?.options || []).find((o) => o.digit === d) || null : null;
}
