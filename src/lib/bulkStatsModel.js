/**
 * Bulk Actions > Statistics: the cards, tabs and rows of the popup (no React, no network; unit tested).
 * Three kinds: "messages" (bulk SMS / email / WhatsApp recipients), "import" (what each row of a file became),
 * "items" (any other action: its counters and the problems its record keeps).
 */
import { isFinalStatus } from "./bulkActionModel.js";

const ROW_IMPORTS = new Set(["contacts_import", "companies_import", "opportunities_import"]);
const isServerJob = (view) => String(view?.id || "").startsWith("job_");
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

export function statsKind(view) {
  if (!view) return "items";
  if (/^send_/.test(view.type) && !view.legacy) return "messages";
  return ROW_IMPORTS.has(view.type) && isServerJob(view) ? "import" : "items";
}

/** The tabs of a kind, in order. */
export const STATS_TABS = Object.freeze({
  messages: ["all", "pending", "sent", "delivered", "failed", "skipped"],
  import: ["all", "success", "error", "warning", "skipped"],
  items: ["all", "failed", "skipped", "warning"],
});

const TONES = { pending: "neutral", sent: "green", success: "green", failed: "red", error: "red", skipped: "amber", delivered: "green" };
const CARDS = { messages: ["pending", "sent", "failed", "skipped"], import: ["success", "error", "skipped"], items: ["success", "failed", "skipped"] };

/** [{ key, value, pct (of all, null when there is nothing), tone, sub? }]: "all" first. `counts` as the API gives them. */
export function statsCards(kind, counts) {
  const c = counts || {};
  const total = num(c.total);
  const card = (key) => ({ key, value: num(c[key]), pct: total ? (num(c[key]) / total) * 100 : null, tone: TONES[key] });
  return [{ key: "all", value: total, pct: null, tone: "neutral" }, ...CARDS[kind].map((k) => (k === "sent" ? { ...card(k), sub: card("delivered") } : card(k)))];
}

/** The counts of an action without a per-row list: from its record. */
export const itemCounts = (view) => ({
  total: num(view?.total), success: num(view?.stats?.succeeded ?? view?.stats?.sent), failed: num(view?.stats?.failed), skipped: num(view?.stats?.skipped),
});
export const itemRows = (view, tab) => (view?.errors || []).filter((e) => tab === "all" || (e.outcome || "failed") === tab);

/** What the Status column says about a recipient: its delivery once known, else its sending status. */
export function recipientStatus(r) {
  if (r?.status !== "sent") return r?.status || "pending";
  return r.delivery_status || (r.delivered ? "delivered" : "sent");
}
export const statusTone = (s) => ({ sent: "blue", delivered: "green", created: "green", updated: "blue", failed: "red", undelivered: "red", bounced: "red", spam: "red", skipped: "amber" }[s] || "neutral");

/** A finished contact import that created contacts can be reverted once (they go to the Recycle Bin). */
export const canRevertImport = (view) => Boolean(view) && view.type === "contacts_import" && isServerJob(view) && isFinalStatus(view.status)
  && num(view.stats?.created) > 0 && !view.params?.reverted_by_job;

/** "Show imported": a contact import of this server's job list with someone to show. */
export const canShowImported = (view) => Boolean(view) && (view.type === "contacts_import" || view.type === "hubspot_import") && isServerJob(view)
  && num(view.stats?.created) + num(view.stats?.updated) > 0;

/** The contact list's conditions for one import. */
export const importConditions = (jobId) => ({ match: "all", groups: [{ match: "all", conditions: [{ field: "import_job", operator: "is", value: String(jobId) }] }] });
