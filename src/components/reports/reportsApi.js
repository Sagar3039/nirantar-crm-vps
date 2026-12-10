import { pgRequest } from "@/lib/contactsApi";
import { browserTimeZone } from "@/components/marketing/reporting/reportApi";

/** The call, appointment and agent reports (server/src/admin/callReports.js). */
const base = (accountId) => `/v1/accounts/${encodeURIComponent(accountId)}`;
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== "" && v !== null && v !== undefined && v !== false));

/** The page's { from, to } dates -> query; the server leaves the end out, the page's range ends on its last millisecond. */
export const rangeQuery = (range) => clean({
  from: range?.from ? range.from.toISOString() : "", to: range?.to ? new Date(range.to.getTime() + 1).toISOString() : "", tz: browserTimeZone(),
});

export const loadReportPart = (accountId, part, range, filters = {}) => pgRequest("GET", `${base(accountId)}/reports/${part}`, { query: { ...rangeQuery(range), ...clean(filters) } });

/** Every row of a list report for a file, up to `max`. */
export async function loadAllRows(accountId, part, key, range, filters, max = 10000) {
  const out = [];
  for (let page = 1; out.length < max; page++) {
    const r = await loadReportPart(accountId, part, range, { ...filters, page, page_size: 100 });
    out.push(...r[key]);
    if (!r[key].length || out.length >= r.total) break;
  }
  return out.slice(0, max);
}

export const getTracking = (accountId) => pgRequest("GET", `${base(accountId)}/phone/tracking`);
export const saveTrackingNumber = (accountId, body) => pgRequest("PATCH", `${base(accountId)}/phone/tracking/numbers`, { body });
export const saveNumberPool = (accountId, id, body) => pgRequest(id ? "PATCH" : "POST", `${base(accountId)}/phone/tracking/pools${id ? `/${encodeURIComponent(id)}` : ""}`, { body });
export const deleteNumberPool = (accountId, id) => pgRequest("DELETE", `${base(accountId)}/phone/tracking/pools/${encodeURIComponent(id)}`);
