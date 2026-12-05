/**
 * Bulk Actions in the browser, on the VPS API only (Firebase is used for sign-in alone: no Firestore, no callables).
 *
 *   startContactsJob({ accountId, op, contactIds, params, origin, schedule })   delete / add_tags / remove_tags /
 *       set_field as a server job (POST /v1/accounts/:a/jobs/contacts). Resolves { actionId, total, title } at once.
 *   startTagJob / startConversationDeleteJob / startPipelineJob / startDealsJob   the other server jobs.
 *   startBrowserBulkAction({ accountId, type, title, total, ... })     for work this tab does itself (CSV imports,
 *       opportunity edits): writes the BulkAction account record (VPS records API) BEFORE the work starts and returns
 *       a tracker:
 *         tracker.progress(stats)    throttled progress writes (every PROGRESS_WRITE_MS / 10% step)
 *         tracker.addErrors([...])   problems to keep (capped)
 *         tracker.finish({ stats })  final status + duration
 *         tracker.fail(err, stats)   final "failed" with the reason
 *         tracker.cancelRequested    true once Cancel was pressed for it (the work loop checks it)
 *       It never throws: if the record cannot be saved the work still runs (the tracker becomes a no-op).
 *   useBulkActions(accountId)  /  useBulkActionTray(accountId)   server jobs (pgJobs.js) + browser-run records, live.
 * Pure helpers: src/lib/bulkActionModel.js.
 */
import { useEffect, useMemo, useState } from "react";
import { auth } from "@/lib/firebase";
import {
  ERROR_SAMPLE_MAX, PROBLEM_OUTCOMES, RUNNING_STATUSES, TYPES, normalizeAction, problemRank, shouldWriteProgress,
} from "@/lib/bulkActionModel";
import { resolveTimeZone } from "@/lib/localeDefaults";
import { followPgJob, isPgJobId, usePgJobs, watchPgJob } from "@/lib/pgJobs";
import { pgStartDealsJob, pgStartPipelineMove } from "@/lib/opportunitiesApi";
import { dealsJobBody, pipelineJobBody } from "@/lib/opportunitiesApiModel";
import { pgRequest, pgStartContactsJob, pgStartTagJob } from "@/lib/contactsApi";
import { apiSchedule } from "@/lib/contactsWriteModel";
import { routeAccountId, vpsAdd, vpsGet, vpsRequest, vpsUpdate, vpsWatch } from "@/lib/vpsRecords";
import { readSubAccount } from "@/lib/tenancyWrites";

const acc = (accountId) => `/v1/accounts/${encodeURIComponent(accountId)}`;
const jobAnswer = (r) => ({ actionId: r.total || r.status !== "completed" ? r.actionId : null, total: r.total, title: r.title, status: r.status, batches: r.batches || 1 });

/** A browser-run bulk action (account record), followed by polling its record (and the SSE stream). */
function watchVpsAction(accountId, actionId, onRecord, onError = () => {}) {
  let live = true;
  const load = () => vpsGet(accountId, "BulkAction", actionId).then((a) => { if (live && a) onRecord(a); }).catch((err) => { if (live) onError(err); });
  const off = vpsWatch(accountId, "BulkAction", {}, () => load(), () => {}, { everyMs: 5000 });
  return () => { live = false; off(); };
}

/** Server contacts job. op: delete | add_tags | remove_tags | set_field. `schedule`: now or at one time. */
export async function startContactsJob({ accountId, op, contactIds, spec = null, params = null, origin = "contacts", schedule = null }) {
  if (op === "add_to_workflow") throw new Error("Adding contacts to a workflow from here is not available on the new servers yet. Use the workflow's own enrolment.");
  const s = apiSchedule(schedule);
  // `spec`: "Select all" on a filtered list / smart list - the server works out every match (no id list to send).
  const who = spec ? { spec } : { ids: contactIds };
  return jobAnswer(await pgStartContactsJob(accountId, { op, ...who, params, origin, ...(s ? { schedule: s } : {}) }));
}

/** Settings > Tags: rename a tag on every contact, or take tags off them. -> { actionId (null: no contact has it), total, title } */
export async function startTagJob({ accountId, op, tag = null, to = null, tags = null }) {
  const r = await pgStartTagJob(accountId, op === "rename" ? { op, tag, to } : { op, tags });
  return { actionId: r.actionId, total: r.total, title: r.title };
}

/** Conversations > Delete (one or many) as a server job. conversations: [{ contactIds, numbers }]. */
export const startConversationDeleteJob = ({ accountId, conversations }) =>
  pgRequest("POST", `${acc(accountId)}/jobs/conversations-delete`, { body: { conversations: conversations || [] } });

/**
 * Moving a whole pipeline as a server job. Stage changes are saved with the pipeline itself (PATCH moves); a
 * stage_changes job is sent as it is and the server says so (its pages never start one).
 */
export const startPipelineJob = ({ accountId, ...job }) => (job.op === "move_pipeline"
  ? pgStartPipelineMove(accountId, pipelineJobBody(job))
  : pgRequest("POST", `${acc(accountId)}/jobs/pipelines`, { body: job }));

/** Follows one bulk action while this page is open: onChange(normalized view) on every change. Returns the stop function. */
export function watchBulkAction(actionId, onChange) {
  if (!actionId) return () => {};
  if (isPgJobId(actionId)) return watchPgJob(actionId, (a) => onChange(normalizeAction(a)));
  const accountId = routeAccountId();
  if (!accountId) return () => {};
  return watchVpsAction(accountId, actionId, (a) => onChange(normalizeAction(a)), (err) => console.debug("Bulk action not readable:", err?.code || err?.message || err));
}

/** Server opportunity job: deals_update / deals_delete over deal ids, create_opportunities over contact ids. */
export const startDealsJob = ({ accountId, op, ids, params = null }) => pgStartDealsJob(accountId, dealsJobBody({ op, ids, params }));

/**
 * Follows a bulk action while this tab is open: onUpdate(record) on every change. Resolves with the final record (or
 * null when it can't be read); `stop()` on the returned promise ends the watch early (the job carries on).
 */
export function followBulkAction(actionId, onUpdate = null, { accountId: knownAccount = null } = {}) {
  if (isPgJobId(actionId)) return followPgJob(actionId, onUpdate);
  // a browser-run record (account record): its sub-account, else the page's
  const accountId = knownAccount || routeAccountId();
  let stop = () => {};
  const done = new Promise((resolve) => {
    if (!accountId) { resolve(null); return; }
    let finished = false;
    let stopVps = () => {};
    const end = (v) => { if (finished) return; finished = true; stopVps(); resolve(v); };
    stopVps = watchVpsAction(accountId, actionId, (a) => {
      try { onUpdate?.(a); } catch (e) { console.warn("Bulk action watcher failed:", e); }
      if (!RUNNING_STATUSES.includes(a.status)) end(a);
    }, () => end(null));
    stop = () => end(null);
  });
  done.stop = () => stop();
  return done;
}

const zoneCache = new Map(); // accountId -> SubAccount.timezone ("" when unset)

/**
 * The sub-account's time zone, as the bulk dialogs label and send it (the server uses the same one): its saved
 * `timezone`, else this browser's zone. `known`: a zone the page already has (skips the read).
 */
export function useSubAccountTimeZone(accountId, known = null) {
  const [tz, setTz] = useState(() => resolveTimeZone(known || zoneCache.get(accountId) || ""));
  useEffect(() => {
    if (known) { setTz(resolveTimeZone(known)); return undefined; }
    if (!accountId) return undefined;
    if (zoneCache.has(accountId)) { setTz(resolveTimeZone(zoneCache.get(accountId))); return undefined; }
    let alive = true;
    readSubAccount(accountId)
      .then((s) => {
        const d = s || {};
        const v = d.timezone || d.time_zone || "";
        zoneCache.set(accountId, v);
        if (alive) setTz(resolveTimeZone(v));
      })
      .catch(() => { /* not readable: the browser's zone (the server falls back the same way) */ });
    return () => { alive = false; };
  }, [accountId, known]);
  return tz;
}

/** Per-batch counters of a drip bulk message (bulk_action_batches), batch 1 first. Re-read when `version` changes. */
export function useBulkActionBatches(accountId, actionId, version = 0) {
  const [state, setState] = useState({ items: [], loading: true });
  useEffect(() => {
    if (!accountId || !actionId) { setState({ items: [], loading: false }); return undefined; }
    let alive = true;
    vpsRequest("GET", `${acc(accountId)}/messaging/bulk/${encodeURIComponent(actionId)}/batches`)
      .then((r) => { if (alive) setState({ items: (r.batches || []).sort((a, b) => (a.n || 0) - (b.n || 0)), loading: false }); })
      .catch(() => { if (alive) setState({ items: [], loading: false }); });
    return () => { alive = false; };
  }, [accountId, actionId, version]);
  return state;
}

/** The VPS audits record writes from its outbox: nothing to ask. Kept for callers. */
export const requestAudit = () => Promise.resolve(null);

// ---- operations run by this tab ---------------------------------------------------------------------------------

const localTrackers = new Map(); // actionId -> tracker, for Cancel from the tray / tab of this browser tab

export const isLocalBulkAction = (id) => localTrackers.has(id);

/** Cancel an operation this tab runs. Returns false when it is not running here. */
export function requestLocalCancel(id) {
  const t = localTrackers.get(id);
  if (!t) return false;
  t.cancelRequested = true;
  return true;
}

function currentUser(user) {
  const u = auth.currentUser;
  const uid = user?.uid || u?.uid || null;
  const email = user?.email || u?.email || "";
  const name = user?.full_name || user?.display_name || user?.displayName || u?.displayName || (email ? email.split("@")[0] : "") || "Team member";
  return { uid, name: String(name).slice(0, 120), email: String(email).slice(0, 200) };
}

// Failures first, then values left out (warnings), then skips (a stable sort keeps each kind in row order).
const capErrors = (list) => [...list].sort((a, b) => problemRank(a) - problemRank(b)).slice(0, ERROR_SAMPLE_MAX);

const cleanError = (e) => ({
  ...(e.row !== undefined && e.row !== null ? { row: e.row } : {}),
  ...(e.contact_id ? { contact_id: String(e.contact_id) } : {}),
  ...(e.label ? { label: String(e.label).slice(0, 120) } : {}),
  reason: String(e.reason || "Unknown error").slice(0, 300),
  outcome: PROBLEM_OUTCOMES.includes(e.outcome) ? e.outcome : "failed",
});

/**
 * Registers an operation this tab is about to run and returns its tracker (see the file comment).
 * extraStats: the type's own counters at zero (e.g. { created: 0, updated: 0, duplicates: 0 }).
 */
export async function startBrowserBulkAction({
  accountId, agencyId = null, type, title, total, params = null, extraStats = {}, fileName = null, details = null,
  pipeline = null, module, user = null, cancellable = false,
}) {
  const me = currentUser(user);
  const nowIso = new Date().toISOString();
  const tracker = {
    id: null, cancelRequested: false, finished: false, accountId,
    stats: { processed: 0, succeeded: 0, failed: 0, skipped: 0, ...extraStats },
    total: Math.max(0, Number(total) || 0), errors: [], errorCount: 0,
    startedAt: Date.now(), lastWriteAt: 0, lastProcessed: 0, timer: null, pending: false,
  };
  if (accountId && me.uid && TYPES[type]) {
    const record = {
      schema_version: 2, sub_account_id: accountId, ...(agencyId ? { agency_id: agencyId } : {}),
      type, module: module || TYPES[type].module, title: String(title || TYPES[type].label).slice(0, 200), runner: "browser",
      status: "in_progress", total: tracker.total, stats: tracker.stats, errors: [], error_count: 0,
      created_by: me, created_by_uid: me.uid, created_at: nowIso, started_at: nowIso, updated_at: nowIso, heartbeat_at: nowIso,
      cancellable: Boolean(cancellable), params: params || null, needs_audit: true,
      ...(fileName ? { file_name: String(fileName).slice(0, 200) } : {}),
      ...(details ? { details: String(details).slice(0, 300) } : {}),
      ...(pipeline?.id ? { pipeline_id: pipeline.id, pipeline_name: pipeline.name || "" } : {}),
    };
    try {
      const ref = await vpsAdd(accountId, "BulkAction", record);
      tracker.id = ref.id;
      localTrackers.set(ref.id, tracker);
    } catch (err) {
      console.warn("Bulk action record not saved (the operation still runs):", err?.code || err);
    }
  }

  const write = async (patch) => {
    if (!tracker.id) return;
    try {
      await vpsUpdate(accountId, "BulkAction", tracker.id, patch);
    } catch (err) {
      console.debug("Bulk action progress not saved:", err?.code || err);
    }
  };

  const flush = async () => {
    clearTimeout(tracker.timer);
    tracker.timer = null;
    tracker.pending = false;
    if (tracker.finished) return;
    tracker.lastWriteAt = Date.now();
    tracker.lastProcessed = tracker.stats.processed || 0;
    const nowIso2 = new Date().toISOString();
    await write({
      stats: tracker.stats, total: tracker.total, errors: tracker.errors, error_count: tracker.errorCount,
      updated_at: nowIso2, heartbeat_at: nowIso2, ...(tracker.cancelRequested ? { cancel_requested_at: nowIso2 } : {}),
    });
  };

  tracker.progress = (stats = {}, { total: newTotal } = {}) => {
    tracker.stats = { ...tracker.stats, ...stats };
    if (Number.isFinite(newTotal)) tracker.total = newTotal;
    if (!tracker.id || tracker.finished) return;
    if (shouldWriteProgress({ lastAt: tracker.lastWriteAt, lastProcessed: tracker.lastProcessed, processed: tracker.stats.processed || 0, total: tracker.total })) {
      flush();
    } else if (!tracker.timer) {
      tracker.pending = true;
      tracker.timer = setTimeout(flush, 1500);
    }
  };

  tracker.addErrors = (list = []) => {
    if (!list.length) return;
    tracker.errorCount += list.length;
    tracker.errors = capErrors([...tracker.errors, ...list.map(cleanError)]);
  };

  tracker.finish = async ({ stats = {}, status = null, cancelled = false, lastError = null } = {}) => {
    clearTimeout(tracker.timer);
    if (tracker.finished) return tracker.finalStatus || null;
    tracker.stats = { ...tracker.stats, ...stats };
    const failed = Number(tracker.stats.failed) || 0;
    const succeeded = Number(tracker.stats.succeeded) || 0;
    const final = status || (cancelled || tracker.cancelRequested ? "cancelled" : failed > 0 && succeeded === 0 ? "failed" : failed > 0 ? "completed_with_errors" : "completed");
    const completedAt = new Date().toISOString();
    tracker.finished = true;
    tracker.finalStatus = final;
    await write({
      status: final, stats: tracker.stats, total: tracker.total, errors: tracker.errors, error_count: tracker.errorCount,
      completed_at: completedAt, updated_at: completedAt, heartbeat_at: completedAt, duration_ms: Date.now() - tracker.startedAt,
      cancellable: false, ...(lastError ? { last_error: String(lastError).slice(0, 300) } : {}),
      ...(final === "cancelled" ? { cancel_requested_at: completedAt } : {}),
    });
    if (tracker.id) {
      localTrackers.delete(tracker.id);
    }
    return final;
  };

  tracker.fail = (err, stats = {}) => {
    const reason = err?.message || String(err || "The operation stopped with an error");
    tracker.addErrors([{ reason, outcome: "failed" }]);
    return tracker.finish({ stats, status: "failed", lastError: reason });
  };

  return tracker;
}

// ---- live lists -------------------------------------------------------------------------------------------------

const byNewest = (a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0);

/** Browser-run bulk actions of a sub-account (account records), live. */
function useVpsBrowserActions(accountId) {
  const [state, setState] = useState({ items: [], loading: Boolean(accountId) });
  useEffect(() => {
    if (!accountId) { setState({ items: [], loading: false }); return undefined; }
    return vpsWatch(accountId, "BulkAction", {}, (items) => setState({ items, loading: false }), () => setState({ items: [], loading: false }), { everyMs: 15000 });
  }, [accountId]);
  return state;
}

/** Every bulk action of a sub-account (server jobs + browser-run records), newest first, live. */
export function useBulkActions(accountId, { max = 200 } = {}) {
  const local = useVpsBrowserActions(accountId);
  const pg = usePgJobs(accountId, { limit: Math.min(max, 200) });
  const items = useMemo(() => [...local.items, ...pg.items].map(normalizeAction).sort(byNewest), [local.items, pg.items]);
  return { items, loading: pg.loading || local.loading, error: pg.error || null, maybeMore: pg.items.length >= Math.min(max, 200) };
}

/** For the floating tray: the sub-account's latest server jobs and browser-run records (running ones included). */
export function useBulkActionTray(accountId) {
  const local = useVpsBrowserActions(accountId);
  const pg = usePgJobs(accountId, { limit: 30 });
  const items = useMemo(() => {
    const map = new Map();
    for (const r of [...local.items.slice(0, 30), ...pg.items]) map.set(r.id, r);
    return [...map.values()].map(normalizeAction).sort(byNewest);
  }, [local.items, pg.items]);
  return { items, loading: pg.loading || local.loading };
}

const RUNNING_EVERY_MS = 15000;

/**
 * Bulk actions the signed-in person started that are still running, in EVERY sub-account (the header indicator and
 * the "running elsewhere" list): GET /v1/me/running-bulk-actions, re-read every 15 s.
 */
export function useMyRunningBulkActions(uid) {
  const [state, setState] = useState({ items: [], loading: Boolean(uid) });
  useEffect(() => {
    if (!uid) { setState({ items: [], loading: false }); return undefined; }
    let alive = true;
    let timer = null;
    const load = () => {
      clearTimeout(timer);
      vpsRequest("GET", "/v1/me/running-bulk-actions")
        .then((r) => { if (alive) setState({ items: Array.isArray(r.actions) ? r.actions : [], loading: false }); })
        .catch(() => { if (alive) setState((s) => ({ ...s, loading: false })); })
        .finally(() => { if (alive) timer = setTimeout(load, RUNNING_EVERY_MS); });
    };
    load();
    return () => { alive = false; clearTimeout(timer); };
  }, [uid]);
  const items = useMemo(() => state.items.map((r) => ({ ...normalizeAction(r), accountId: r.sub_account_id || null })).sort(byNewest), [state.items]);
  return { items, loading: state.loading, error: null };
}
