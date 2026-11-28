/**
 * The From / caller ID choices of a sub-account, from the getTwilioNumbers result ({ all, assigned, available,
 * defaultNumber }): only the numbers assigned to it in Settings > Phone System, its default number first. `all` is
 * every number of the Twilio account, which sub-accounts sharing one Account SID all see, so it only supplies the
 * numbers' names here. The server refuses any other number (bulk send, deliverSms, voice calls, transfers).
 */

const numberOf = (n) => String((n && typeof n === "object" ? n.phone_number : n) || "").trim();
const digits = (v) => String(v || "").replace(/\D/g, "");

/** [{ phone_number, friendly_name }] - assigned numbers only, default first, no duplicates. */
export function senderOptions(data) {
  const d = data || {};
  const assigned = (Array.isArray(d.assigned) ? d.assigned : []).map(numberOf).filter(Boolean);
  const def = numberOf(d.defaultNumber);
  const names = new Map((Array.isArray(d.all) ? d.all : []).map((n) => [digits(numberOf(n)), n?.friendly_name || ""]));
  const ordered = def && assigned.some((n) => digits(n) === digits(def)) ? [def, ...assigned] : assigned;
  const seen = new Set();
  const out = [];
  for (const n of ordered) {
    const key = digits(n);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ phone_number: n, friendly_name: names.get(key) || n });
  }
  return out;
}

/** The number to preselect: the default when it is one of the options, else the first option, else "". */
export function defaultSenderOf(data, options = senderOptions(data)) {
  const def = numberOf(data?.defaultNumber);
  const hit = def && options.find((o) => digits(o.phone_number) === digits(def));
  return (hit || options[0])?.phone_number || "";
}

/** How a number shows in a picker: "Name (+1555...)" when it has its own name, else the number. */
export function senderLabel(n) {
  const num = numberOf(n);
  const name = n && typeof n === "object" ? String(n.friendly_name || "").trim() : "";
  return name && name !== num ? `${name} (${num})` : num;
}
