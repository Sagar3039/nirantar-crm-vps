/**
 * Bulk Actions in the browser: start server jobs, track operations this tab runs itself, and read the live list.
 *
 *   startContactsJob({ accountId, op, contactIds, params, origin })   delete / add_tags / remove_tags / set_field /
 *       add_to_workflow, run on the server (functions/src/bulkJobs.js). Resolves { actionId, total, title } at once.
 *   startConversationDeleteJob / startPipelineJob / startTagJob / startDealsJob   the other server jobs (same record).
 *   startBrowserBulkAction({ accountId, type, title, total, ... })     for work this tab does itself (CSV imports,
 *       opportunity edits): writes the BulkAction record BEFORE the work starts and returns a tracker:
 *         tracker.progress(stats)    throttled progress writes (every PROGRESS_WRITE_MS / 10% step)
 *         tracker.addErrors([...])   problems to keep (capped)
 *         tracker.finish({ stats })  final status + duration; asks the server for the audit-log entries
 *         tracker.fail(err, stats)   final "failed" with the reason
 *         tracker.cancelRequested    true once Cancel was pressed for it (the work loop checks it)
 *       It never throws: if the record cannot be saved the work still runs (the tracker becomes a no-op).
 *   useBulkActions(accountId)  /  useBulkActionTray(accountId, uid)   live (onSnapshot) lists, normalized.
 * The record's schema: functions/src/lib/bulkActionRecord.js. Pure helpers: src/lib/bulkActionModel.js.
 */
import { useEffect, useMemo, useState } from "react";
import { addDoc, collection, doc, updateDoc, onSnapshot, query, where, orderBy, limit as fsLimit } from "firebase/firestore";
import { db, auth, functions } from "@/lib/firebase";
import { callConversations } from "@/lib/conversationsApi";
import { httpsCallable } from "@/lib/callable";
import {
  ERROR_SAMPLE_MAX, PROBLEM_OUTCOMES, RUNNING_STATUSES, TYPES, normalizeAction, problemRank, shouldWriteProgress,
} from "@/lib/bulkActionModel";
import { resolveTimeZone } from "@/lib/localeDefaults";
import { followPgJob, isPgJobId, usePgJobs, watchPgJob } from "@/lib/pgJobs";
import { usesPgOpportunities, pgStartDealsJob, pgStartPipelineMove } from "@/lib/opportunitiesApi";
import { dealsJobBody, pipelineJobBody } from "@/lib/opportunitiesApiModel";
import { accountOnVps, routeAccountId, vpsAdd, vpsGet, vpsRequest, vpsUpdate, vpsWatch } from "@/lib/vpsRecords";
import { readSubAccount } from "@/lib/tenancyWrites";
import { platformOnVps } from "@/lib/backendFlagsModel";
import { backendEnv } from "@/lib/backendEnv";

/*
 * Sub-accounts on the VPS (src/lib/vpsRecords.js): server jobs are API jobs (pgJobs.js); the records of operations a
 * browser tab runs itself are account records (BulkAction, server/src/records/routes.js); bulk message batches come
 * from /messaging/bulk/:id/batches. Nothing of theirs is read or written in Firestore.
 */
/** A browser-run bulk action of a VPS sub-account, followed by polling its record (and the SSE stream). */
function watchVpsAction(accountId, actionId, onRecord, onError = () => {}) {
  let live = true;
  const load = () => vpsGet(accountId, "BulkAction", actionId).then((a) => { if (live && a) onRecord(a); }).catch((err) => { if (live) onError(err); });
  const off = vpsWatch(accountId, "BulkAction", {}, () => load(), () => {}, { everyMs: 5000 });
  return () => { live = false; off(); };
}

const call = async (name, data) => (await httpsCallable(functions, name)(data)).data;

/**
 * Server contacts job. op: delete | add_tags | remove_tags | set_field | add_to_workflow. `schedule` (add / remove tags,
 * add to workflow): buildSchedulePayload() of src/lib/bulkScheduleModel.js - at a time or in drip mode.
 */
export const startContactsJob = ({ accountId, op, contactIds, params = null, origin = "contacts", schedule = null }) =>
  call("bulkJobs", { action: "start", accountId, op, contactIds, params, origin, ...(schedule && schedule.mode !== "now" ? { schedule } : {}) });

/**
 * Settings > Tags: rename a tag on every contact ({ op: "rename", tag, to }) or take tags off them ({ op: "delete",
 * tags }) as a server job (functions/src/contacts/tagJob.js). -> { actionId, total, title }; actionId is null when no
 * contact carries the tag.
 */
export const startTagJob = ({ accountId, op, tag = null, to = null, tags = null }) =>
  call("bulkJobs", { action: "tag_job", accountId, op, ...(op === "rename" ? { tag, to } : { tags }) });

/**
 * Conversations > Delete (one or many) as a server job (functions/src/conversations/deleteJob.js).
 * conversations: [{ contactIds, numbers }] (src/lib/inboxWindow.js threadTarget). -> { actionId, total, title }.
 */
export const startConversationDeleteJob = async ({ accountId, conversations }) =>
  (await callConversations("bulkJobs", { action: "conversation_delete_job", accountId, conversations })).data;

/**
 * Pipeline edits that rewrite opportunities, as a server job (functions/src/opportunities/stageJob.js):
 *   { op: "stage_changes", pipelineId, moves: [{ from, to }], renamed: [{ before, after }], savedIds }
 *   { op: "move_pipeline", pipelineId, toPipelineId, toStageId, deletePipeline }
 * -> { actionId, total, title }.
 */
export const startPipelineJob = ({ accountId, ...job }) => (usesPgOpportunities(accountId)
  // PostgreSQL: moving a whole pipeline is POST .../jobs/pipelines; stage changes are saved with the pipeline (PATCH moves).
  ? pgStartPipelineMove(accountId, pipelineJobBody(job))
  : call("bulkJobs", { action: "pipeline_job", accountId, ...job }));

/**
 * Follows one BulkAction record while this page is open: onChange(normalized view) on every change. Returns the
 * function that stops following it.
 */
export function watchBulkAction(actionId, onChange) {
  if (!actionId) return () => {};
  // A job of a sub-account on PostgreSQL (src/lib/pgJobs.js): same record shape, read from the VPS API.
  if (isPgJobId(actionId)) return watchPgJob(actionId, (a) => onChange(normalizeAction(a)));
  const vpsAccount = routeAccountId();
  if (accountOnVps(vpsAccount)) return watchVpsAction(vpsAccount, actionId, (a) => onChange(normalizeAction(a)), (err) => console.debug("Bulk action not readable:", err?.code || err?.message || err));
  return onSnapshot(doc(db, "BulkAction", actionId), (snap) => {
    const a = typeof snap.data === "function" ? snap.data() : null;
    if (a) onChange(normalizeAction({ id: snap.id || actionId, ...a }));
  }, (err) => console.debug("Bulk action not readable:", err?.code || err?.message || err));
}

/**
 * Server opportunity job (functions/src/opportunities/dealJobs.js): op deals_update (params.operation status | stage |
 * pipeline | owner | tags) or deals_delete over deal ids, create_opportunities over contact ids. Resolves
 * { actionId, total, title } at once; closing the tab never stops it.
 */
export const startDealsJob = ({ accountId, op, ids, params = null }) => (usesPgOpportunities(accountId)
  ? pgStartDealsJob(accountId, dealsJobBody({ op, ids, params })) // same { actionId, total, title } answer
  : call("bulkJobs", { action: "start", accountId, op, [op === "create_opportunities" ? "contactIds" : "dealIds"]: ids, params }));

/**
 * Follows a BulkAction record while this tab is open: onUpdate(record) on every change. Resolves with the final record
 * (or null when it can't be read); `stop()` on the returned promise ends the watch early (the job carries on).
 */
export function followBulkAction(actionId, onUpdate = null) {
  if (isPgJobId(actionId)) return followPgJob(actionId, onUpdate);
  const vpsAccount = routeAccountId();
  if (accountOnVps(vpsAccount)) {
    let stopVps = () => {};
    const done = new Promise((resolve) => {
      let finished = false;
      const end = (v) => { if (finished) return; finished = true; stopVps(); resolve(v); };
      stopVps = watchVpsAction(vpsAccount, actionId, (a) => {
        try { onUpdate?.(a); } catch (e) { console.warn("Bulk action watcher failed:", e); }
        if (!RUNNING_STATUSES.includes(a.status)) end(a);
      }, () => end(null));
    });
    done.stop = () => stopVps();
    return done;
  }
  let stop = () => {};
  const done = new Promise((resolve) => {
    let finished = false;
    let unsub = null;
    const end = (value) => {
      if (finished) return;
      finished = true;
      if (unsub) unsub();
      else setTimeout(() => unsub?.(), 0); // the first snapshot can arrive before onSnapshot returns
      resolve(value);
    };
    unsub = onSnapshot(doc(db, "BulkAction", actionId), (snap) => {
      const a = typeof snap.data === "function" ? snap.data() : null;
      if (!a) return;
      try { onUpdate?.(a); } catch (e) { console.warn("Bulk action watcher failed:", e); }
      if (!RUNNING_STATUSES.includes(a.status)) end(a);
    }, (err) => {
      console.warn("Bulk action progress not readable:", err?.code || err);
      end(null);
    });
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
    readSubAccount(accountId) // the VPS copy for a VPS sub-account (the master of its time zone)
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

/** Per-batch counters of a drip bulk message (BulkActionBatch), batch 1 first. Re-read when `version` changes. */
export function useBulkActionBatches(accountId, actionId, version = 0) {
  const [state, setState] = useState({ items: [], loading: true });
  useEffect(() => {
    if (!accountId || !actionId) { setState({ items: [], loading: false }); return undefined; }
    let alive = true;
    if (accountOnVps(accountId)) {
      vpsRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}/messaging/bulk/${encodeURIComponent(actionId)}/batches`)
        .then((r) => { if (alive) setState({ items: (r.batches || []).sort((a, b) => (a.n || 0) - (b.n || 0)), loading: false }); })
        .catch(() => { if (alive) setState({ items: [], loading: false }); });
      return () => { alive = false; };
    }
    const q = query(collection(db, "BulkActionBatch"), where("sub_account_id", "==", accountId), where("bulk_action_id", "==", actionId));
    const unsub = onSnapshot(q, (snap) => {
      if (alive) setState({ items: snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.n || 0) - (b.n || 0)), loading: false });
    }, () => { if (alive) setState({ items: [], loading: false }); });
    return () => { alive = false; unsub(); };
  }, [accountId, actionId, version]);
  return state;
}

/** Asks the server to write the audit-log entries this record is due (idempotent; failures are ignored). */
export function requestAudit(accountId, actionId) {
  if (!accountId || !actionId) return Promise.resolve(null);
  if (accountOnVps(accountId)) return Promise.resolve(null); // the VPS audits record writes from the outbox
  return call("bulkJobs", { action: "audit", accountId, actionId }).catch((err) => {
    console.debug("Bulk action audit request failed (the scheduler will write it):", err?.message || err);
    return null;
  });
}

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
      const ref = accountOnVps(accountId) ? await vpsAdd(accountId, "BulkAction", record) : await addDoc(collection(db, "BulkAction"), record);
      tracker.id = ref.id;
      localTrackers.set(ref.id, tracker);
      requestAudit(accountId, ref.id);
    } catch (err) {
      console.warn("Bulk action record not saved (the operation still runs):", err?.code || err);
    }
  }

  const write = async (patch) => {
    if (!tracker.id) return;
    try {
      if (accountOnVps(accountId)) await vpsUpdate(accountId, "BulkAction", tracker.id, patch);
      else await updateDoc(doc(db, "BulkAction", tracker.id), patch);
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
      requestAudit(accountId, tracker.id);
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

function useLiveQuery(buildQuery, deps, { fallback = null } = {}) {
  const [state, setState] = useState({ items: [], loading: true, error: null });
  useEffect(() => {
    const q = buildQuery();
    if (!q) {
      setState({ items: [], loading: false, error: null });
      return undefined;
    }
    setState((s) => ({ ...s, loading: true }));
    let unsubFallback = null;
    const unsub = onSnapshot(
      q,
      (snap) => setState({ items: snap.docs.map((d) => ({ id: d.id, ...d.data() })), loading: false, error: null }),
      (err) => {
        // A missing index (failed-precondition) while it builds: read without the ordering, sort here.
        const fq = fallback?.();
        if (fq && String(err?.code || "").includes("failed-precondition")) {
          unsubFallback = onSnapshot(
            fq,
            (snap) => setState({ items: snap.docs.map((d) => ({ id: d.id, ...d.data() })), loading: false, error: null }),
            (e2) => setState({ items: [], loading: false, error: e2 }),
          );
          return;
        }
        console.warn("Bulk actions could not be loaded:", err?.code || err);
        setState({ items: [], loading: false, error: err });
      },
    );
    return () => {
      unsub();
      unsubFallback?.();
    };
  }, deps); // buildQuery / fallback are rebuilt every render; `deps` says when the query really changes
  return state;
}

const byNewest = (a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0);

/** Every bulk action of a sub-account, newest first, live. `max` grows with "Load more". */
/** Browser-run bulk actions of a VPS sub-account (account records), live. Nothing for a Firestore sub-account. */
function useVpsBrowserActions(accountId) {
  const enabled = accountOnVps(accountId);
  const [state, setState] = useState({ items: [], loading: enabled });
  useEffect(() => {
    if (!enabled) { setState({ items: [], loading: false }); return undefined; }
    return vpsWatch(accountId, "BulkAction", {}, (items) => setState({ items, loading: false }), () => setState({ items: [], loading: false }), { everyMs: 15000 });
  }, [accountId, enabled]);
  return state;
}

export function useBulkActions(accountId, { max = 200 } = {}) {
  const onVps = accountOnVps(accountId);
  const vpsLocal = useVpsBrowserActions(accountId);
  const live = useLiveQuery(
    () => (accountId && !onVps ? query(collection(db, "BulkAction"), where("sub_account_id", "==", accountId), orderBy("created_at", "desc"), fsLimit(max)) : null),
    [accountId, max, onVps],
    { fallback: () => (accountId && !onVps ? query(collection(db, "BulkAction"), where("sub_account_id", "==", accountId), fsLimit(max)) : null) },
  );
  // Sub-accounts on PostgreSQL: their server jobs come from the VPS API (the same record shape).
  const pg = usePgJobs(accountId, { limit: Math.min(max, 200) });
  const items = useMemo(() => [...live.items, ...vpsLocal.items, ...pg.items].map(normalizeAction).sort(byNewest), [live.items, vpsLocal.items, pg.items]);
  return { items, loading: live.loading || pg.loading || vpsLocal.loading, error: live.error, maybeMore: live.items.length >= max };
}

/**
 * For the floating tray: everything still running in the sub-account, plus its latest records (so the current user's
 * recently finished ones can show their result). Live; reads records, not component state, so it survives reloads.
 */
export function useBulkActionTray(accountId) {
  const onVps = accountOnVps(accountId);
  const vpsLocal = useVpsBrowserActions(accountId);
  const running = useLiveQuery(
    () => (accountId && !onVps ? query(collection(db, "BulkAction"), where("sub_account_id", "==", accountId), where("status", "in", RUNNING_STATUSES), orderBy("created_at", "desc"), fsLimit(30)) : null),
    [accountId, onVps],
    { fallback: () => (accountId && !onVps ? query(collection(db, "BulkAction"), where("sub_account_id", "==", accountId), where("status", "in", RUNNING_STATUSES), fsLimit(30)) : null) },
  );
  const recent = useLiveQuery(
    () => (accountId && !onVps ? query(collection(db, "BulkAction"), where("sub_account_id", "==", accountId), orderBy("created_at", "desc"), fsLimit(15)) : null),
    [accountId, onVps],
  );
  const pg = usePgJobs(accountId, { limit: 30 });
  const items = useMemo(() => {
    const map = new Map();
    for (const r of [...running.items, ...recent.items, ...vpsLocal.items.slice(0, 30), ...pg.items]) map.set(r.id, r);
    return [...map.values()].map(normalizeAction).sort(byNewest);
  }, [running.items, recent.items, vpsLocal.items, pg.items]);
  return { items, loading: running.loading || recent.loading || pg.loading || vpsLocal.loading };
}

/**
 * Bulk actions the signed-in person started that are still running, in EVERY sub-account (the header indicator and
 * the "running elsewhere" list on the Bulk Actions tab). firestore.rules lets everyone read their own records.
 * Sub-accounts on the VPS: their running server jobs and browser-run trackers come from GET /v1/me/running-bulk-actions
 * (every VPS sub-account the person can open, one request, re-read every 15 s); their
 * stale Firestore copies are left out.
 */
export function useMyRunningBulkActions(uid) {
  const live = useLiveQuery(
    () => (uid ? query(collection(db, "BulkAction"), where("created_by_uid", "==", uid), where("status", "in", RUNNING_STATUSES), fsLimit(30)) : null),
    [uid],
  );
  const vps = useVpsRunningActions(uid);
  const items = useMemo(() => [...live.items.filter((r) => !accountOnVps(r.sub_account_id)), ...vps.items]
    .map((r) => ({ ...normalizeAction(r), accountId: r.sub_account_id || null })).sort(byNewest), [live.items, vps.items]);
  return { items, loading: live.loading || vps.loading, error: live.error };
}

const VPS_RUNNING_EVERY_MS = 15000;

/** The person's running bulk actions in sub-accounts on the VPS (polled; nothing when no sub-account is there). */
function useVpsRunningActions(uid) {
  const enabled = Boolean(uid) && platformOnVps(backendEnv);
  const [state, setState] = useState({ items: [], loading: enabled });
  useEffect(() => {
    if (!enabled) { setState({ items: [], loading: false }); return undefined; }
    let alive = true;
    let timer = null;
    const load = () => {
      clearTimeout(timer);
      vpsRequest("GET", "/v1/me/running-bulk-actions")
        .then((r) => { if (alive) setState({ items: Array.isArray(r.actions) ? r.actions : [], loading: false }); })
        .catch(() => { if (alive) setState((s) => ({ ...s, loading: false })); })
        .finally(() => { if (alive) timer = setTimeout(load, VPS_RUNNING_EVERY_MS); });
    };
    load();
    return () => { alive = false; clearTimeout(timer); };
  }, [uid, enabled]);
  return state;
}
