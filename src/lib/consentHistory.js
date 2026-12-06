/**
 * Consent history on the contact page (GET /accounts/:a/contacts/:id/consent-history, server/src/records/contactConsent.js):
 * the pure parts of the "Consent history" section of the details panel. Returns i18n keys (contacts namespace,
 * detail.consent.*) and their values; the component translates them.
 *
 *   consentSourceLabel({ source, keyword })   -> { key, values }   where an event came from, in plain words
 *   consentStatusLine(channel, status)        -> { key, values }   "Opted out of SMS since {{date}} ({{source}})"
 *   consentEventLabel(keyword)                -> key               Opted out / Opted in
 */

/** messaging_opt_events.source -> key under detail.consent.source (a "_stop" / "_start" pair when the keyword matters). */
const BY_KEYWORD = {
  keyword: "replied",
  carrier_keyword: "replied",
  custom_keyword: "replied_word",
  twilio_opt_out_type: "twilio_advanced",
};

/** "some_new_source" -> "Some new source" (a readable fallback for a source this list does not know yet). */
export const readableSource = (source) => {
  const s = String(source || "").replace(/[_-]+/g, " ").trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : "";
};

export function consentSourceLabel({ source, keyword } = {}) {
  const kw = keyword === "start" ? "start" : "stop";
  if (source === "twilio_21610") return { key: "detail.consent.source.twilio_21610", values: {} };
  const base = BY_KEYWORD[source || "keyword"];
  if (base) return { key: `detail.consent.source.${base}_${kw}`, values: {} };
  return { key: "detail.consent.source.other", values: { source: readableSource(source) } };
}

export const consentEventLabel = (keyword) => (keyword === "start" ? "detail.consent.opted_in" : "detail.consent.opted_out");

/** The current-state line of one channel ("sms" | "whatsapp"); `status` is the API's current[channel]. */
export function consentStatusLine(channel, status) {
  const ch = channel === "whatsapp" ? "whatsapp" : "sms";
  if (!status?.opted_out) return { key: `detail.consent.status.not_opted_out_${ch}`, values: {} };
  if (!status.since) return { key: `detail.consent.status.opted_out_${ch}`, values: {} };
  return { key: `detail.consent.status.opted_out_since_${ch}`, values: { date: status.since }, source: consentSourceLabel({ source: status.source, keyword: "stop" }) };
}
