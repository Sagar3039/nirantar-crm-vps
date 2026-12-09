/**
 * Manual Actions "Let's Start" (GoHighLevel): work through the filtered tasks one at a time. Pure, unit-tested in
 * tests/inbox-sla.test.js.
 *
 *   q = startQueue(taskIds)            { ids, index, done: [], skipped: [] }
 *   currentId(q)                       the task on screen, or null when the queue is finished
 *   completeCurrent(q) / skipCurrent(q) / previous(q)
 *   queueProgress(q)                   { position, total, done, skipped, finished }
 * A skipped task goes to the end of the queue once (GHL: "Skip" keeps it for later); skipping it again drops it.
 */
export function startQueue(ids) {
  return { ids: [...new Set((ids || []).filter(Boolean))], index: 0, done: [], skipped: [] };
}

export const currentId = (q) => (q && q.index < q.ids.length ? q.ids[q.index] : null);

export function completeCurrent(q) {
  const id = currentId(q);
  if (!id) return q;
  const ids = q.ids.filter((_, i) => i !== q.index);
  return { ...q, ids, done: [...q.done, id] };
}

export function skipCurrent(q) {
  const id = currentId(q);
  if (!id) return q;
  if (q.skipped.includes(id)) return { ...q, index: q.index + 1 };
  const ids = [...q.ids.filter((_, i) => i !== q.index), id];
  return { ...q, ids, skipped: [...q.skipped, id] };
}

export function previous(q) {
  return q.index > 0 ? { ...q, index: q.index - 1 } : q;
}

/** Tasks that vanished (completed / deleted elsewhere) leave the queue. */
export function keepOnly(q, liveIds) {
  const live = new Set(liveIds);
  const cur = currentId(q);
  const ids = q.ids.filter((id) => live.has(id));
  let index = cur && live.has(cur) ? ids.indexOf(cur) : Math.min(q.index, ids.length);
  if (index < 0) index = 0;
  return { ...q, ids, index };
}

export function queueProgress(q) {
  const total = q.ids.length + q.done.length;
  const finished = currentId(q) === null;
  return { position: finished ? total : q.done.length + q.index + 1, total, done: q.done.length, skipped: q.skipped.length, finished };
}
