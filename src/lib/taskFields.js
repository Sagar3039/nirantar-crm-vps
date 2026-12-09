/**
 * Task (Activity type "task") fields as the task lists read them. Tasks are written by several screens and the
 * workflow "Create task" step, and they did not agree:
 *
 *   assignee   Tasks page / pipeline Tasks tab: assignee_id + assignee_name;  contact page: assigned_to (uid) only;
 *              Manual Actions: owner_email only;  workflow step: all four.
 *   due date   date pickers: "YYYY-MM-DD";  Manual Actions and the workflow step's "in N hours": a full ISO instant.
 *
 * So a task from the contact page showed "Unassigned" on the Tasks page, a Manual Actions task could not be filtered
 * by assignee, and an ISO due date never matched "Due today" and printed as "2026-11-22T03:30:00.000Z". These helpers
 * read every form; `viewTask` gives the lists one normalized shape (the stored record is not changed).
 *
 * Pure: importable from Node tests.
 */
import { resolveAssignee } from "./assignees.js";

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const pad = (n) => String(n).padStart(2, "0");

/** The stored assignee value: a uid (assignee_id / assigned_to) or, for Manual Actions tasks, the owner's email. */
export function taskAssigneeValue(task) {
  const t = task || {};
  const v = String(t.assignee_id || t.assigned_to || t.owner_email || "").trim();
  // Some older tasks stored the filter value "me" instead of a uid: that meant the person who created the task.
  if (v.toLowerCase() === "me") return String(t.created_by || t.created_by_uid || t.owner_uid || "").trim();
  return v;
}

/** { id, name } of the task's assignee; id "" and name "Unassigned" when there is none. */
export function taskAssignee(task, members = []) {
  const t = task || {};
  const raw = taskAssigneeValue(t);
  const storedName = t.assignee_name && t.assignee_name !== "Unassigned" ? String(t.assignee_name) : "";
  if (!raw) return { id: "", name: storedName || "Unassigned" };
  const m = resolveAssignee(raw, members);
  if (m) return { id: m.id || m.uid || raw, name: m.name || m.full_name || m.display_name || m.email || storedName || "Team member" };
  return { id: raw, name: storedName || (raw.includes("@") ? raw : "Team member") };
}

/** The local calendar day ("YYYY-MM-DD") a task is due, or "" (date-only values are kept as they are). */
export function taskDueDay(due) {
  if (!due) return "";
  const s = String(due).trim();
  if (DATE_ONLY.test(s)) return s;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** "9:00 AM" (local) when the due value carries a time of day, else "". */
export function taskDueTime(due) {
  if (!due) return "";
  const s = String(due).trim();
  if (DATE_ONLY.test(s) || !s.includes("T")) return "";
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return "";
  const h = d.getHours();
  return `${h % 12 || 12}:${pad(d.getMinutes())} ${h >= 12 ? "PM" : "AM"}`;
}

/** The task as the lists show it: local due day / time, and the assignee resolved from whichever field was written. */
export function viewTask(task, members = []) {
  const t = task || {};
  const who = taskAssignee(t, members);
  return {
    ...t,
    due_date: taskDueDay(t.due_date),
    due_time: t.due_time || taskDueTime(t.due_date),
    assignee_id: who.id || null,
    assignee_name: who.name,
  };
}
