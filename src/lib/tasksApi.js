/**
 * The Tasks tab on the VPS (server/src/records/tasks.js): one page of tasks filtered / sorted by PostgreSQL, and bulk
 * complete / reopen / delete in one request. Firestore sub-accounts keep loading tasks as before (GHLTasksView).
 */
import { vpsRequest } from "@/lib/vpsRecords";

const enc = encodeURIComponent;

/** -> { tasks, total } */
export async function pgTasksPage(accountId, query) {
  const r = await vpsRequest("GET", `/v1/accounts/${enc(accountId)}/tasks`, { query });
  return { tasks: r.tasks || [], total: Number(r.total) || 0 };
}

/** op: complete | reopen | delete; at most 500 ids per call (bigger selections go in parts). */
export async function pgTasksBatch(accountId, op, ids) {
  const out = { updated: 0, deleted: 0, created: 0 };
  for (let i = 0; i < ids.length; i += 500) {
    const r = await vpsRequest("POST", `/v1/accounts/${enc(accountId)}/tasks/batch`, { body: { op, ids: ids.slice(i, i + 500) } });
    out.updated += r.updated || 0;
    out.deleted += r.deleted || 0;
    out.created += r.created || 0;
  }
  return out;
}
