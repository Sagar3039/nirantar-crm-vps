/**
 * The Tasks tab's filters -> the query of GET /v1/accounts/:a/tasks (server/src/records/tasks.js), for sub-accounts on
 * the VPS: PostgreSQL filters, sorts and pages, so the tab never downloads every task. Pure (Node tests import it).
 */

/** "YYYY-MM-DD" of a Date in local time. */
export function localDay(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * @param f { listTab, customLists, assignee ('any'|'me'|'unassigned'|uid), status, dueDate, objectType, search, sort, page, pageSize }
 * @param who { uid, email, members: [{ id, email }] }
 */
export function taskQueryParams(f = {}, who = {}, { now = new Date(), tz = null } = {}) {
  const q = { sort: f.sort || "due_date_asc", limit: f.pageSize || 20, offset: Math.max(0, ((f.page || 1) - 1) * (f.pageSize || 20)), today: localDay(now) };
  try { q.tz = tz || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { q.tz = "UTC"; }
  const tab = f.listTab || "all";
  if (["due_today", "overdue", "upcoming"].includes(tab)) q.list = tab;
  let status = f.status && f.status !== "all" ? f.status : "";
  if (tab.startsWith("custom_")) {
    const custom = (f.customLists || []).find((l) => l.id === tab);
    if (custom) {
      if (custom.dueDate === "today") q.list = "due_today";
      else if (custom.dueDate === "overdue" || custom.dueDate === "upcoming") q.list = custom.dueDate;
      if (!status && (custom.status === "pending" || custom.status === "completed")) status = custom.status;
    }
  }
  if (status) q.status = status;
  if (f.dueDate && f.dueDate !== "any") q.due = f.dueDate;
  if (f.objectType && f.objectType !== "all") q.object = f.objectType;
  const a = f.assignee || "any";
  if (a === "unassigned") q.assignee = "unassigned";
  else if (a === "me") q.assignee = [who.uid, who.email].filter(Boolean).join(",");
  else if (a !== "any") {
    const m = (who.members || []).find((x) => (x.id || x.uid) === a);
    q.assignee = [a, m?.email].filter(Boolean).join(",");
  }
  const s = String(f.search || "").trim();
  if (s) q.q = s.slice(0, 200);
  return q;
}

/** Done in either form the writers use ("completed" / "done" / completed: true). */
export const isTaskDone = (t) => Boolean(t) && (t.status === "completed" || t.status === "done" || t.completed === true);
