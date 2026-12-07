/**
 * Agency Phone Integration > Sub-Accounts tab: filtering and the CSV export of each sub-account's phone status.
 * `statusByAccount` is what the listTwilioStatuses callable returns (masked: never a secret):
 *   { [subAccountId]: { connected, account_sid_masked, voice_configured, whatsapp_configured, default_number,
 *                       assigned_numbers, cached_numbers } }
 * A sub-account without its own entry uses the agency's Twilio account ("Not set" here).
 *
 * Pure: importable from Node tests.
 */
import { toCsv } from "./csv.js";

import { lt } from "./libText.js";
export const PHONE_STATUS_FILTERS = [
  { key: "all", get label() { return lt("phoneIntegration.phone_status_filters.all", {}, "All"); } },
  { key: "connected", get label() { return lt("phoneIntegration.phone_status_filters.connected", {}, "Twilio connected"); } },
  { key: "not_set", get label() { return lt("phoneIntegration.phone_status_filters.not_set", {}, "Not set"); } },
];

export function phoneStatusOf(status) {
  return status?.connected ? "connected" : "not_set";
}

/** Sub-accounts matching the name search and the status filter ("all" | "connected" | "not_set"). */
export function filterSubAccountsByPhone(accounts, statusByAccount = {}, { search = "", status = "all" } = {}) {
  const q = String(search || "").trim().toLowerCase();
  return (Array.isArray(accounts) ? accounts : []).filter((a) => {
    if (q && !String(a?.name || "").toLowerCase().includes(q)) return false;
    if (status !== "all" && phoneStatusOf(statusByAccount?.[a?.id]) !== status) return false;
    return true;
  });
}

export const PHONE_CSV_HEADER = [
  "Sub-account", "Sub-account ID", "Phone provider", "Twilio account", "Default number", "Assigned numbers",
  "Browser calling", "WhatsApp sender",
];

export function subAccountPhoneRows(accounts, statusByAccount = {}) {
  return (Array.isArray(accounts) ? accounts : []).map((a) => {
    const s = statusByAccount?.[a?.id] || null;
    const connected = Boolean(s?.connected);
    return [
      a?.name || "",
      a?.id || "",
      connected ? "Twilio" : "Not set (uses the agency account)",
      connected ? s.account_sid_masked || "" : "",
      connected ? s.default_number || "" : "",
      connected ? (Array.isArray(s.assigned_numbers) ? s.assigned_numbers : []).join("; ") : "",
      connected ? (s.voice_configured ? "On" : "Off") : "",
      connected ? (s.whatsapp_configured ? "Configured" : "Not configured") : "",
    ];
  });
}

/** CSV text (CRLF line ends, header first) for the listed sub-accounts. */
export function subAccountPhoneCsv(accounts, statusByAccount = {}) {
  return toCsv([PHONE_CSV_HEADER, ...subAccountPhoneRows(accounts, statusByAccount)]);
}
