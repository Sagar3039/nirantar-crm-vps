/**
 * FDD waiting period (US federal rule, 16 CFR 436.2): a franchisee may not sign or pay until at least 14 calendar days
 * after receiving the Franchise Disclosure Document. Some states (e.g. Michigan, New York) count business days instead,
 * so this is a record-keeping aid, not legal advice. Pure helpers, no React.
 */
export const FDD_WAIT_DAYS = 14;

/** A date custom field that records when the FDD was received ("FDD Received Date", "FDD date", ...). */
export const isFddDateField = (cf) => cf?.field_type === "date" && /\bfdd\b/i.test(String(cf.field_name || ""));

/**
 * { earliest: "YYYY-MM-DD", daysLeft, ok } for an FDD received on `received` ("YYYY-MM-DD"), or null when not set.
 * `today` is "YYYY-MM-DD" in the user's calendar.
 */
export function fddStatus(received, today = new Date().toISOString().slice(0, 10)) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(received || ""))) return null;
  const day = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
  const earliestMs = day(received) + FDD_WAIT_DAYS * 86400000;
  const earliest = new Date(earliestMs).toISOString().slice(0, 10);
  const daysLeft = Math.max(0, Math.round((earliestMs - day(today)) / 86400000));
  return { earliest, daysLeft, ok: daysLeft === 0 };
}

export function fddHint(received, today) {
  const s = fddStatus(received, today);
  if (!s) return "";
  return s.ok ? `14-day FDD wait complete (since ${s.earliest}).` : `Earliest signing: ${s.earliest} (${s.daysLeft} day${s.daysLeft === 1 ? "" : "s"} left).`;
}
