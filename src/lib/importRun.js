/**
 * Running a large import in the browser: retries that survive a dropped connection, bounded concurrency, batched saves
 * that isolate a bad row, and giving the tab time to paint. Pure (no Firebase, no DOM needed): Node tests load it.
 */

export const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * Lets the browser handle input and paint. Not setTimeout: a hidden tab's timers run once a second (or once a minute),
 * which would stall an import the moment the person looks at another tab.
 */
export function yieldToEventLoop() {
  if (typeof globalThis.scheduler?.yield === "function") return globalThis.scheduler.yield();
  if (typeof MessageChannel === "function") {
    return new Promise((resolve) => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => { port1.close(); resolve(); };
      port2.postMessage(0);
    });
  }
  return sleep(0);
}

/** Runs fn(item, index) over a list in slices, yielding between them. False when isCancelled() stopped it. */
export async function eachInSlices(list, fn, { size = 2000, onSlice = null, isCancelled = null } = {}) {
  for (let i = 0; i < list.length; i += size) {
    if (isCancelled?.()) return false;
    const end = Math.min(list.length, i + size);
    for (let k = i; k < end; k++) fn(list[k], k);
    onSlice?.(end, list.length);
    await yieldToEventLoop();
  }
  return !isCancelled?.();
}

/* ---- retries ----------------------------------------------------------------------------------------------------- */

const TRANSIENT = new Set(["unavailable", "deadline-exceeded", "aborted", "resource-exhausted", "cancelled", "internal"]);

/** An error that trying again can fix: no connection, a timeout, a busy server. */
export const isTransientError = (err) => TRANSIENT.has(String(err?.code || "").split("/").pop());

/** Waits `ms`, and as long as the browser says it is offline (at most `maxOfflineMs`). */
export async function waitToRetry(ms, { shouldStop = null, maxOfflineMs = 15 * 60 * 1000 } = {}) {
  await sleep(ms);
  const since = Date.now();
  while (globalThis.navigator?.onLine === false && !shouldStop?.() && Date.now() - since < maxOfflineMs) await sleep(2000);
}

/** fn() again after a transient error: 1 s, 2 s, 4 s ... up to 30 s apart (about 2.5 minutes in all, plus offline time). */
export async function withRetry(fn, { tries = 10, baseMs = 1000, maxMs = 30000, wait = waitToRetry, shouldStop = null } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (!isTransientError(err) || attempt >= tries || shouldStop?.()) throw err;
      await wait(Math.min(maxMs, baseMs * 2 ** (attempt - 1)), { shouldStop });
    }
  }
}

/** worker(item, index) over a list, at most `limit` at a time. The first error stops the rest and is thrown. */
export async function runPool(list, limit, worker, { shouldStop = null } = {}) {
  let next = 0;
  let failed = null;
  const lane = async () => {
    while (next < list.length && !failed && !shouldStop?.()) {
      const i = next++;
      try {
        await worker(list[i], i);
      } catch (err) {
        failed = failed || err;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, lane));
  if (failed) throw failed;
}

/* ---- pace -------------------------------------------------------------------------------------------------------- */

/**
 * Keeps a large import from going faster than the server can follow up (every saved contact runs the audit log, lead
 * score and workflow triggers; a flood would hold up everyone's workflows). wait(count) resolves when `count` more may
 * be saved: `burst` at once, then `perSecond` on average. Time a hidden tab spent waiting is made up for afterwards.
 */
export function createPacer({ perSecond = 0, burst = 0, now = Date.now, pause = sleep } = {}) {
  let start = null;
  let sent = 0;
  return async (count, shouldStop = null) => {
    if (!perSecond) return;
    if (start === null) start = now();
    for (;;) {
      const over = sent + count - burst - ((now() - start) / 1000) * perSecond;
      if (over <= 0 || shouldStop?.()) {
        sent += count;
        return;
      }
      await pause(Math.min(2000, Math.ceil((over / perSecond) * 1000)));
    }
  };
}

/* ---- saving ------------------------------------------------------------------------------------------------------ */

/** After this many refused single saves of one kind (and none that worked), the rest of that kind is not tried. */
const DENIED_ENOUGH = 25;

/**
 * Saves `count` operations in batches. makeOp(i) -> { kind, ... } or { kind, noop: true } (nothing to save).
 *   commit(ops)   saves them all or none; without it every operation is saved on its own
 *   saveOne(op)   saves one: used for a batch that was refused, so a bad row fails alone with its own reason
 * A batch that was refused although each of its operations is accepted alone was too much for one request: the next ones
 * are half as large. A batch is tried again after a transient error (the same operations: ids are made beforehand, so nothing is doubled).
 * When that keeps failing the run stops: `fatal` is that error, what was saved stays saved.
 * pace: { perSecond, burst } (createPacer) - how fast the batches may go out.
 * onResult(i, { ok, kind, op?, error? }) per operation; onBatch(size) after each batch; shouldStop() is asked before each.
 * -> { stopped, fatal }
 */
export async function saveInBatches(count, makeOp, {
  commit = null, saveOne, batchSize = 200, inFlight = 4, singles = 10, shouldStop = null, onResult = () => {}, onBatch = null, retry = {}, pace = null,
} = {}) {
  const pacer = pace ? createPacer(pace) : null;
  const worked = new Set();
  const denied = new Map(); // kind -> { n, error }
  const refused = (kind) => (!worked.has(kind) && (denied.get(kind)?.n || 0) >= DENIED_ENOUGH ? denied.get(kind).error : null);
  const opts = { ...retry, shouldStop };
  let next = 0;
  let stopped = false;
  let fatal = null;
  let perBatch = batchSize;

  const done = ({ i, op }) => { worked.add(op.kind); onResult(i, { ok: true, kind: op.kind, op }); };
  const fail = ({ i, op }, error) => onResult(i, { ok: false, kind: op.kind, op, error });

  const saveSingles = (list, onFail) => runPool(list, singles, async (item) => {
    const no = refused(item.op.kind);
    if (no) {
      onFail();
      return fail(item, no);
    }
    try {
      await withRetry(() => saveOne(item.op), opts);
    } catch (error) {
      // Still no connection: the run stops. ("internal" can be about this one row: it fails alone.)
      if (isTransientError(error) && !String(error.code).includes("internal")) throw error;
      if (String(error?.code || "").includes("permission-denied")) denied.set(item.op.kind, { n: (denied.get(item.op.kind)?.n || 0) + 1, error });
      onFail();
      return fail(item, error);
    }
    return done(item);
  });

  const saveGroup = async (group) => {
    const live = [];
    for (const item of group) {
      if (item.op.noop) onResult(item.i, { ok: true, kind: item.op.kind, op: item.op });
      else if (refused(item.op.kind)) fail(item, refused(item.op.kind));
      else live.push(item);
    }
    if (!live.length) return;
    if (commit) {
      try {
        await withRetry(() => commit(live.map((x) => x.op)), opts);
        live.forEach(done);
        return;
      } catch (error) {
        if (isTransientError(error) && !String(error.code).includes("internal")) throw error;
      }
    }
    let failed = 0;
    await saveSingles(live, () => { failed += 1; });
    if (commit && !failed) perBatch = Math.max(10, Math.min(perBatch, Math.floor(live.length / 2)));
  };

  const lane = async () => {
    while (next < count && !stopped && !fatal) {
      if (shouldStop?.()) {
        stopped = true;
        return;
      }
      const from = next;
      next = Math.min(count, from + perBatch);
      const size = next - from;
      if (pacer) {
        await pacer(size, shouldStop);
        if (shouldStop?.()) {
          stopped = true;
          return;
        }
      }
      const group = [];
      for (let i = from; i < from + size; i++) group.push({ i, op: makeOp(i) });
      try {
        await saveGroup(group);
      } catch (error) {
        fatal = fatal || error;
        return;
      }
      onBatch?.(size);
      await yieldToEventLoop();
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, inFlight) }, lane));
  return { stopped, fatal };
}
