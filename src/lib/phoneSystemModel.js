/**
 * Phone System page helpers (pure: no React, no Firebase; tests/phone-system.test.js).
 *
 *   receivingBadge(state)                 -> { tone, label, hint } | null   the "Receiving / Webhooks OK" badge
 *   routingForm(settings)                 server call settings -> the page's form state
 *   routingPatch(form)                    form state -> PATCH /phone/call-settings body
 *   priceLabel(price, type)               "$1.15 / month" | "See Twilio pricing"
 *   searchFilters(form)                   search form -> searchTwilioNumbers filters
 */
import { lt } from "./libText.js";

export const RECEIVING = {
  ok: { tone: "green", get label() { return lt("phoneSystem.receiving.ok", {}, "Receiving"); }, get hint() { return lt("phoneSystem.receiving.ok_hint", {}, "Texts and calls to this number reach the CRM. Webhooks OK."); } },
  repaired: { tone: "green", get label() { return lt("phoneSystem.receiving.repaired", {}, "Receiving"); }, get hint() { return lt("phoneSystem.receiving.repaired_hint", {}, "This number's webhook was wrong and has just been fixed."); } },
  elsewhere: { tone: "amber", get label() { return lt("phoneSystem.receiving.elsewhere", {}, "Texts go elsewhere"); }, get hint() { return lt("phoneSystem.receiving.elsewhere_hint", {}, "Twilio sends this number's texts to another system, so replies don't show here. Use \"Fix webhooks\" only if nothing else uses this number."); } },
  firebase: { tone: "amber", get label() { return lt("phoneSystem.receiving.firebase", {}, "On the old system"); }, get hint() { return lt("phoneSystem.receiving.firebase_hint", {}, "This number still points at the old servers (Firebase). The move of this sub-account points it here."); } },
  messaging_service: { tone: "amber", get label() { return lt("phoneSystem.receiving.messaging_service", {}, "Messaging Service"); }, get hint() { return lt("phoneSystem.receiving.messaging_service_hint", {}, "This number is in a Twilio Messaging Service that sends its texts to its own address. In Twilio: Messaging > Services > Integration > \"Defer to sender's webhook\"."); } },
  missing: { tone: "red", get label() { return lt("phoneSystem.receiving.missing", {}, "Not in Twilio"); }, get hint() { return lt("phoneSystem.receiving.missing_hint", {}, "This number is no longer in the Twilio account. Disconnect it here."); } },
  not_configured: { tone: "amber", get label() { return lt("phoneSystem.receiving.not_configured", {}, "Webhooks not set"); }, get hint() { return lt("phoneSystem.receiving.not_configured_hint", {}, "Saved here, but this server may not change Twilio yet, so the number's webhooks were not set."); } },
  needs_repair: { tone: "amber", get label() { return lt("phoneSystem.receiving.needs_repair", {}, "Webhooks need fixing"); }, get hint() { return lt("phoneSystem.receiving.needs_repair_hint", {}, "Select \"Fix webhooks\" to point this number at the CRM."); } },
  error: { tone: "red", get label() { return lt("phoneSystem.receiving.error", {}, "Check failed"); }, get hint() { return lt("phoneSystem.receiving.error_hint", {}, "Twilio did not answer the check. Try Refresh Numbers."); } },
};
export const receivingBadge = (state) => RECEIVING[state] || null;

export const DAYS = [["mon", "Mon"], ["tue", "Tue"], ["wed", "Wed"], ["thu", "Thu"], ["fri", "Fri"], ["sat", "Sat"], ["sun", "Sun"]];
export const RING_MODES = [
  ["simultaneous", "Ring everyone at once"],
  ["sequential", "One after the other (same order)"],
  ["round_robin", "Round robin (the next person first each call)"],
];

const lines = (v) => String(v || "").split(/[\n,]/).map((s) => s.trim()).filter(Boolean);

/** callSettings (server) -> form. One time range per day (the common case; more are kept as they are). */
export function routingForm(view = {}) {
  const s = view.settings || {};
  const r = s.routing || {};
  const bh = r.business_hours || {};
  const hours = {};
  for (const [d] of DAYS) {
    const first = (bh.hours?.[d] || [])[0];
    hours[d] = first ? { open: true, from: first[0], to: first[1] } : { open: false, from: "09:00", to: "17:00" };
  }
  return {
    incoming_call_timeout: s.timeout ?? 20,
    voicemail_enabled: s.voicemail_enabled !== false,
    voicemail_message: view.stored?.voicemail_message ?? "",
    voicemail_greeting_url: view.stored?.voicemail_greeting_url ?? "",
    auto_missed_call_text_back: Boolean(s.missed_text),
    missed_call_text_back_message: s.missed_text_message || "",
    mode: r.mode || "simultaneous",
    ring_seconds_each: r.ring_seconds_each ?? 15,
    users: r.users || [],
    forward_numbers: (r.forward_numbers || []).join("\n"),
    hours_enabled: Boolean(bh.enabled),
    timezone: bh.timezone || view.timezone || "UTC",
    hours,
    after_hours_action: r.after_hours?.action || "voicemail",
    after_hours_number: r.after_hours?.number || "",
    after_hours_message: r.after_hours?.message || "",
    ivr_enabled: Boolean(r.ivr?.enabled),
    ivr_greeting: r.ivr?.greeting || "",
    ivr_options: (r.ivr?.options || []).map((o) => ({ digit: o.digit, label: o.label || "", action: o.action, users: o.users || [], number: o.number || "" })),
    whisper_enabled: Boolean(r.whisper?.enabled),
    whisper_text: r.whisper?.text || "",
  };
}

/** form -> the PATCH body (server/src/phone/routingModel.js parseCallSettingsPatch validates it again). */
export function routingPatch(f) {
  const hours = {};
  for (const [d] of DAYS) hours[d] = f.hours?.[d]?.open ? [[f.hours[d].from, f.hours[d].to]] : [];
  return {
    incoming_call_timeout: Number(f.incoming_call_timeout) || 20,
    voicemail_enabled: Boolean(f.voicemail_enabled),
    voicemail_message: f.voicemail_message || "",
    voicemail_greeting_url: f.voicemail_greeting_url || "",
    auto_missed_call_text_back: Boolean(f.auto_missed_call_text_back),
    missed_call_text_back_message: f.missed_call_text_back_message || "",
    call_routing: {
      mode: f.mode,
      ring_seconds_each: Number(f.ring_seconds_each) || 15,
      users: f.users || [],
      forward_numbers: lines(f.forward_numbers),
      business_hours: { enabled: Boolean(f.hours_enabled), timezone: f.timezone || "UTC", hours },
      after_hours: { action: f.after_hours_action === "forward" ? "forward" : "voicemail", number: f.after_hours_number || null, message: f.after_hours_message || null },
      ivr: {
        enabled: Boolean(f.ivr_enabled), greeting: f.ivr_greeting || "",
        options: (f.ivr_options || []).filter((o) => o.digit).map((o) => ({ digit: String(o.digit), label: o.label || "", action: o.action || "ring", users: o.users || [], number: o.action === "forward" ? o.number || null : null })),
      },
      whisper: { enabled: Boolean(f.whisper_enabled), text: f.whisper_text || "" },
    },
  };
}

export function priceLabel(price) {
  if (!price || !Number.isFinite(Number(price.monthly))) return "See Twilio pricing";
  const sym = { USD: "$", GBP: "£", EUR: "€", INR: "₹", AUD: "A$", CAD: "C$" }[String(price.unit || "").toUpperCase()] || `${price.unit} `;
  return `${sym}${Number(price.monthly).toFixed(2)} / month`;
}

export function searchFilters(f = {}) {
  return {
    country: String(f.country || "US").toUpperCase(),
    type: ["local", "toll_free", "mobile"].includes(f.type) ? f.type : "local",
    area_code: String(f.area_code || "").replace(/\D/g, "").slice(0, 5),
    contains: String(f.contains || "").replace(/[^0-9A-Za-z*]/g, "").slice(0, 16),
    sms: Boolean(f.sms), voice: Boolean(f.voice), mms: Boolean(f.mms),
  };
}

/**
 * The searches to try in order for one "Search" click (time-zone defaults, src/lib/timezoneRegion.js): the form as it
 * is; when its area code is the suggested one, the other suggested area codes of that region and then any area code of
 * the country, so a busy area code never ends in "no numbers". A code the person typed is searched as typed only.
 */
export function searchAttempts(f = {}, suggested = { country: "", areaCodes: [] }) {
  const first = searchFilters(f);
  const codes = Array.isArray(suggested?.areaCodes) ? suggested.areaCodes : [];
  if (!first.area_code || first.country !== String(suggested?.country || "").toUpperCase() || !codes.includes(first.area_code)) return [first];
  const rest = codes.filter((c) => c !== first.area_code).map((c) => ({ ...first, area_code: c }));
  return [first, ...rest, { ...first, area_code: "" }];
}
