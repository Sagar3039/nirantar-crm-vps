import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { collection, getCountFromServer, getDocs, limit, orderBy, query, startAfter, where } from "firebase/firestore";
import { ExternalLink, Loader2, RefreshCw, RotateCcw, UserPlus, X } from "lucide-react";
import { toast } from "sonner";
import { listRunsPage, runStats, workflowCallable, workflowsOnPostgres } from "@/lib/workflowsApi";
import { db, functions } from "@/lib/firebase";
import { cn } from "@/lib/utils";
import { enrollContactsInWorkflow } from "@/lib/workflowEnrollApi";
import { Button } from "@/components/ui/button";
import LockedButton from "@/components/access/LockedButton";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import ContactPicker from "@/components/pipeline/modal/ContactPicker";
import { contactDisplayName } from "@/components/pipeline/modal/opportunityForm";
import { confirmAction } from "@/components/app/confirm";
import { STEP_BY_TYPE, activeEnrolled, flattenSteps, runSourceKey, runSourceLabel, stepLabel, stepRunCounts, totalEnrolled } from "./workflowModel";
import { NativeSelect, StatusPill, TextInput, formatDateTime } from "./ui";
import { STEP_STATUS_FILTERS, canRetryRun, runSourceNote, runStepName, runStateNotes, stepDetailLines, stepStatus, stepStatusFilterLabel } from "./runLabels";

/** Status chip for one step-log entry (retrying, notes, failures fixed by a retry). */
function StepPill({ step }) {
  const { label, tone } = stepStatus(step);
  return <StatusPill status={tone}>{label}</StatusPill>;
}

const PAGE_SIZE = 100;
const MAX_ADD = 100;

/** A callable error in plain words. */
export function callableErrorMessage(err, fallback) {
  const code = String(err?.code || "").replace("functions/", "");
  if (code === "permission-denied") return "You don't have permission to do that. Ask an admin.";
  if (code === "unimplemented" || (code === "not-found" && !/workflow|run|contact/i.test(err?.message || ""))) return "This isn't available yet. Try again later.";
  if (code === "unavailable" || code === "deadline-exceeded") return "Could not reach the server. Check your connection and try again.";
  return err?.message && code !== "internal" ? err.message : fallback;
}

/** Day (YYYY-MM-DD from a date input) -> ISO bound in the browser's time zone. */
const dayStart = (d) => (d ? new Date(`${d}T00:00:00`).toISOString() : "");
const dayEnd = (d) => (d ? new Date(`${d}T23:59:59.999`).toISOString() : "");

/**
 * Runs of one workflow (AutomationRun docs = one contact's enrollment each), newest first, a page at a time ("Load
 * more" follows a cursor, so history is never cut off). The first page refreshes every 20s. from / to: ISO bounds on
 * the enrollment time. Without the composite index (still building) the pages follow document order and the date
 * range is applied in the browser.
 */
export function useWorkflowRuns(accountId, workflowId, { pageSize = PAGE_SIZE, from = "", to = "" } = {}) {
  const [state, setState] = useState({ runs: [], loading: true, loadingMore: false, hasMore: false, error: "" });
  const byId = useRef(new Map());
  const cursor = useRef(null);
  const pages = useRef(0);
  const ordered = useRef(true);
  const generation = useRef(0);

  const fetchPage = useCallback(async (after) => {
    if (workflowsOnPostgres(accountId)) {
      // VPS: cursor pages, newest first, date range on the server (shaped like a snapshot for the code below)
      const r = await listRunsPage(accountId, { automationId: workflowId, from, to, cursor: after?.vpsCursor || null, limit: pageSize });
      const docs = r.runs.map((run) => ({ id: run.id, data: () => run }));
      if (docs.length) docs[docs.length - 1].vpsCursor = r.nextCursor;
      return { docs, vpsMore: Boolean(r.nextCursor) };
    }
    const coll = collection(db, "AutomationRun");
    const scope = [where("sub_account_id", "==", accountId), where("automation_id", "==", workflowId)];
    const page = (extra) => getDocs(query(coll, ...scope, ...extra, ...(after ? [startAfter(after)] : []), limit(pageSize)));
    if (ordered.current) {
      try {
        const range = [...(from ? [where("created_at", ">=", from)] : []), ...(to ? [where("created_at", "<=", to)] : [])];
        return await page([...range, orderBy("created_at", "desc")]);
      } catch (err) {
        if (err?.code === "permission-denied" || after) throw err;
        ordered.current = false;
      }
    }
    return page([]);
  }, [accountId, workflowId, pageSize, from, to]);

  const sorted = useCallback(() => {
    let list = Array.from(byId.current.values());
    if (!ordered.current) list = list.filter((r) => (!from || String(r.created_at || "") >= from) && (!to || String(r.created_at || "") <= to));
    return list.sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
  }, [from, to]);

  const loadFirst = useCallback(async (reset = false) => {
    if (!accountId || !workflowId) return;
    if (reset) {
      generation.current += 1;
      byId.current = new Map();
      cursor.current = null;
      pages.current = 0;
      ordered.current = true;
      setState((s) => ({ ...s, runs: [], loading: true, error: "" }));
    }
    const gen = generation.current;
    try {
      const snap = await fetchPage(null);
      if (gen !== generation.current) return;
      snap.docs.forEach((d) => byId.current.set(d.id, { id: d.id, ...d.data() }));
      const firstPageOnly = pages.current <= 1;
      if (firstPageOnly) {
        pages.current = 1;
        cursor.current = snap.docs[snap.docs.length - 1] || null;
      }
      const full = snap.vpsMore !== undefined ? snap.vpsMore : snap.docs.length === pageSize;
      setState((s) => ({ ...s, runs: sorted(), loading: false, error: "", hasMore: firstPageOnly ? full : s.hasMore }));
    } catch (err) {
      if (gen !== generation.current) return;
      console.error("Failed to load workflow runs:", err);
      setState((s) => ({ ...s, loading: false, error: err?.code === "permission-denied" ? "You don't have permission to see this workflow's history." : "Could not load history. Check your connection and try again." }));
    }
  }, [accountId, workflowId, fetchPage, sorted, pageSize]);

  const loadMore = useCallback(async () => {
    if (!cursor.current) return;
    const gen = generation.current;
    setState((s) => ({ ...s, loadingMore: true }));
    try {
      const snap = await fetchPage(cursor.current);
      if (gen !== generation.current) return;
      snap.docs.forEach((d) => byId.current.set(d.id, { id: d.id, ...d.data() }));
      cursor.current = snap.docs[snap.docs.length - 1] || cursor.current;
      pages.current += 1;
      setState((s) => ({ ...s, runs: sorted(), loadingMore: false, hasMore: snap.vpsMore !== undefined ? snap.vpsMore : snap.docs.length === pageSize }));
    } catch (err) {
      console.error("Failed to load more runs:", err);
      if (gen === generation.current) setState((s) => ({ ...s, loadingMore: false }));
      toast.error("Could not load more. Try again.");
    }
  }, [fetchPage, sorted, pageSize]);

  useEffect(() => {
    loadFirst(true);
    const t = setInterval(() => { if (document.visibilityState !== "hidden") loadFirst(false); }, 20000);
    return () => clearInterval(t);
  }, [loadFirst]);

  return { ...state, reload: () => loadFirst(false), loadMore };
}

/**
 * Totals for the stats header, counted on the server (test runs excluded). Falls back to the workflow's own counters
 * when counting is not possible.
 */
export function useRunStats(accountId, workflow, reloadKey) {
  const [stats, setStats] = useState(null);
  const fallback = useRef(workflow);
  fallback.current = workflow;
  const workflowId = workflow?.id;
  useEffect(() => {
    if (!accountId || !workflowId) return undefined;
    let cancelled = false;
    (async () => {
      if (workflowsOnPostgres(accountId)) {
        try {
          const r = await runStats(accountId, workflowId);
          if (!cancelled) setStats({ enrolled: r.enrolled, active: r.active, completed: r.completed, failed: r.failed });
        } catch (err) {
          console.warn("[workflow] could not count runs:", err?.code || err?.message);
          const w = fallback.current;
          if (!cancelled) setStats({ enrolled: totalEnrolled(w), active: activeEnrolled(w), completed: null, failed: null });
        }
        return;
      }
      const coll = collection(db, "AutomationRun");
      const scope = [where("sub_account_id", "==", accountId), where("automation_id", "==", workflowId), where("is_test", "==", false)];
      const count = async (...extra) => (await getCountFromServer(query(coll, ...scope, ...extra))).data().count;
      try {
        const [enrolled, active, completed, failed] = await Promise.all([
          count(),
          count(where("status", "in", ["waiting", "running"])),
          count(where("status", "in", ["success", "partial"])),
          count(where("status", "in", ["failed", "partial"])),
        ]);
        if (!cancelled) setStats({ enrolled, active, completed, failed });
      } catch (err) {
        console.warn("[workflow] could not count runs:", err?.code || err?.message);
        const w = fallback.current;
        if (!cancelled) setStats({ enrolled: totalEnrolled(w), active: activeEnrolled(w), completed: null, failed: null });
      }
    })();
    return () => { cancelled = true; };
  }, [accountId, workflowId, reloadKey]);
  return stats ? { ...stats, goal: Math.max(0, Number(workflow?.goal_count) || 0) } : null;
}

const STEP_COUNT_CACHE = new Map(); // workflowId -> { at, counts }
const STEP_COUNT_TTL = 60000;

/**
 * Contacts waiting at / gone through each step, for the canvas badges. Reads every waiting run plus the most recent
 * enrollments once, then caches the result for a minute (re-opening the builder does not read them again).
 */
export function useStepCounts(accountId, workflowId, { enabled = true, recent = 300 } = {}) {
  const [counts, setCounts] = useState(() => STEP_COUNT_CACHE.get(workflowId)?.counts || null);
  useEffect(() => {
    if (!enabled || !accountId || !workflowId) return undefined;
    const hit = STEP_COUNT_CACHE.get(workflowId);
    if (hit && Date.now() - hit.at < STEP_COUNT_TTL) { setCounts(hit.counts); return undefined; }
    let cancelled = false;
    (async () => {
      if (workflowsOnPostgres(accountId)) {
        const [a, b] = await Promise.all([
          listRunsPage(accountId, { automationId: workflowId, limit: recent }).catch(() => null),
          listRunsPage(accountId, { automationId: workflowId, status: "waiting", limit: 2000 }).catch(() => null),
        ]);
        if (cancelled || (!a && !b)) return;
        const all = new Map();
        [a, b].forEach((r) => r?.runs.forEach((run) => all.set(run.id, run)));
        const next = stepRunCounts(Array.from(all.values()));
        STEP_COUNT_CACHE.set(workflowId, { at: Date.now(), counts: next });
        setCounts(next);
        return;
      }
      const coll = collection(db, "AutomationRun");
      const scope = [where("sub_account_id", "==", accountId), where("automation_id", "==", workflowId)];
      const recentRuns = getDocs(query(coll, ...scope, orderBy("created_at", "desc"), limit(recent)))
        .catch(() => getDocs(query(coll, ...scope, limit(recent))))
        .catch(() => null);
      const waitingRuns = getDocs(query(coll, ...scope, where("status", "==", "waiting"), limit(2000))).catch(() => null);
      const [a, b] = await Promise.all([recentRuns, waitingRuns]);
      if (cancelled || (!a && !b)) return;
      const all = new Map();
      [a, b].forEach((snap) => snap?.docs.forEach((d) => all.set(d.id, d.data())));
      const next = stepRunCounts(Array.from(all.values()));
      STEP_COUNT_CACHE.set(workflowId, { at: Date.now(), counts: next });
      setCounts(next);
    })();
    return () => { cancelled = true; };
  }, [accountId, workflowId, enabled, recent]);
  return enabled ? counts : null;
}

function Empty({ loading, error, children }) {
  if (loading) return <div className="flex items-center justify-center gap-2 py-16 text-sm text-ink-3"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> Loading…</div>;
  if (error) return <p className="py-16 text-center text-sm text-red-400">{error}</p>;
  return <p className="py-16 text-center text-sm text-ink-3">{children}</p>;
}

function LoadMore({ hasMore, loadingMore, onLoadMore, shown }) {
  if (!hasMore) return shown ? <p className="py-4 text-center text-xs text-ink-4">That's everything.</p> : null;
  return (
    <div className="flex justify-center py-4">
      <Button type="button" variant="outline" size="sm" disabled={loadingMore} onClick={onLoadMore}>
        {loadingMore && <Loader2 aria-hidden="true" className="animate-spin" />} Load more
      </Button>
    </div>
  );
}

const th = "px-4 py-3 text-left text-xs font-semibold text-ink-3";
const td = "px-4 py-3 text-sm text-ink-2 align-top";

function StatsHeader({ stats }) {
  const items = [
    { label: "Enrolled", value: stats?.enrolled, hint: "Contacts who entered" },
    { label: "Active", value: stats?.active, hint: "Waiting or running now" },
    { label: "Completed", value: stats?.completed, hint: "Went through every step" },
    { label: "Goal reached", value: stats?.goal, hint: "Reached a Goal event" },
    { label: "Failed", value: stats?.failed, hint: "Had a step that failed", tone: stats?.failed ? "text-red-300" : "" },
  ];
  return (
    <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
      {items.map((i) => (
        <div key={i.label} className="panel p-4">
          <p className="text-[12.5px] font-medium text-ink-3">{i.label}</p>
          <p className={cn("mt-1.5 text-[22px] font-semibold tabular-nums leading-7 text-ink", i.tone)}>
            {stats == null ? <Loader2 aria-label="Loading" className="h-4 w-4 animate-spin text-ink-4" /> : i.value == null ? "—" : Number(i.value).toLocaleString()}
          </p>
          <p className="mt-0.5 truncate text-[12px] text-ink-4">{i.hint}</p>
        </div>
      ))}
    </div>
  );
}

/** Names of the workflow's steps by id (for runs: "waiting at …"). */
function useStepNames(workflow) {
  return useMemo(() => Object.fromEntries(flattenSteps(workflow?.steps || []).map((s) => [s.id, stepLabel(s)])), [workflow]);
}

/** Retry (failed) / remove (waiting) actions shared by the table and the run drawer. */
function useRunActions(accountId, reload) {
  const [busy, setBusy] = useState(null);
  const retry = async (run) => {
    if (!(await confirmAction({
      title: `Retry for ${run.contact_name || "this contact"}?`,
      description: "The contact continues from the step that failed. If that step sends a message, it is sent again.",
      confirmText: "Retry",
      tone: "default",
    }))) return;
    setBusy(run.id);
    try {
      await workflowCallable(functions, "retryWorkflowRun")({ accountId, runId: run.id });
      toast.success("Retrying. The contact continues from the failed step within a minute.");
      reload();
    } catch (err) {
      toast.error(callableErrorMessage(err, "Could not retry this run."));
    } finally {
      setBusy(null);
    }
  };
  const remove = async (run) => {
    if (!(await confirmAction({ title: `Remove ${run.contact_name || "this contact"} from the workflow?`, description: "They are stopped where they are and will not receive the remaining steps.", confirmText: "Remove Contact" }))) return;
    setBusy(run.id);
    try {
      await workflowCallable(functions, "stopWorkflowEnrollment")({ accountId, runId: run.id });
      toast.success("Contact removed from the workflow");
      reload();
    } catch (err) {
      toast.error(callableErrorMessage(err, "Could not remove the contact."));
    } finally {
      setBusy(null);
    }
  };
  return { busy, retry, remove };
}

/**
 * Enrollment history: stats, filters (status, how they entered, date range, contact), one row per enrollment with a
 * detail drawer, Retry for failed runs, Remove for waiting ones, and "Add contacts" (manual enrollment).
 * canEdit: may retry / remove / add contacts. published: contacts can only be added to a published workflow.
 */
export function EnrollmentHistory({ accountId, workflowId, workflow, canEdit = false, published = false }) {
  const [fromDay, setFromDay] = useState("");
  const [toDay, setToDay] = useState("");
  const { runs, loading, loadingMore, hasMore, error, reload, loadMore } = useWorkflowRuns(accountId, workflowId, { from: dayStart(fromDay), to: dayEnd(toDay) });
  const [statsKey, setStatsKey] = useState(0);
  const stats = useRunStats(accountId, workflow, statsKey);
  const [status, setStatus] = useState("all");
  const [source, setSource] = useState("all");
  const [q, setQ] = useState("");
  const [openId, setOpenId] = useState(null);
  const [adding, setAdding] = useState(false);
  const refresh = () => { reload(); setStatsKey((k) => k + 1); };
  const { busy, retry, remove } = useRunActions(accountId, refresh);
  const stepNames = useStepNames(workflow);

  const sources = useMemo(() => {
    const map = new Map();
    runs.forEach((r) => { const key = runSourceKey(r); if (!map.has(key)) map.set(key, runSourceLabel(r)); });
    return Array.from(map.entries()).sort((a, b) => a[1].localeCompare(b[1]));
  }, [runs]);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return runs.filter((r) => (status === "all" || r.status === status)
      && (source === "all" || runSourceKey(r) === source)
      && (!needle || String(r.contact_name || "").toLowerCase().includes(needle)));
  }, [runs, status, source, q]);

  const openRun = runs.find((r) => r.id === openId) || null;
  const filtered = status !== "all" || source !== "all" || q.trim() || fromDay || toDay;

  return (
    <div className="mx-auto max-w-6xl p-4 sm:p-6">
      <StatsHeader stats={stats} />
      <div className="mb-4 flex flex-wrap items-end gap-2">
        <TextInput className="!w-56" aria-label="Search by contact" placeholder="Search by contact" value={q} onChange={(e) => setQ(e.target.value)} />
        <NativeSelect className="!w-40" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status filter">
          <option value="all">All statuses</option>
          {["waiting", "running", "success", "partial", "failed", "stopped", "skipped"].map((st) => <option key={st} value={st}>{st.replace(/^./, (c) => c.toUpperCase())}</option>)}
        </NativeSelect>
        <NativeSelect className="!w-56" value={source} onChange={(e) => setSource(e.target.value)} aria-label="How they entered">
          <option value="all">Any trigger or source</option>
          {sources.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </NativeSelect>
        <label className="flex items-center gap-1.5 text-xs text-ink-3">From <TextInput type="date" className="!w-36" value={fromDay} max={toDay || undefined} onChange={(e) => setFromDay(e.target.value)} aria-label="Enrolled from" /></label>
        <label className="flex items-center gap-1.5 text-xs text-ink-3">To <TextInput type="date" className="!w-36" value={toDay} min={fromDay || undefined} onChange={(e) => setToDay(e.target.value)} aria-label="Enrolled until" /></label>
        <div className="ml-auto flex gap-2">
          <Button type="button" variant="outline" size="sm" onClick={refresh}><RefreshCw aria-hidden="true" className={loading ? "animate-spin" : ""} /> Refresh</Button>
          {canEdit ? (
            <Button type="button" size="sm" disabled={!published} title={published ? undefined : "Publish the workflow first"} onClick={() => setAdding(true)}>
              <UserPlus aria-hidden="true" /> Add contacts
            </Button>
          ) : (
            <LockedButton variant="default" size="sm" icon={UserPlus} label="Add contacts to workflows" requestKey="automation:edit_workflows" accountId={accountId}>
              Add contacts
            </LockedButton>
          )}
        </div>
      </div>
      {rows.length === 0 ? (
        <Empty loading={loading} error={error}>{runs.length || filtered ? "No enrollments match these filters." : "No contacts have entered this workflow yet."}</Empty>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-line bg-surface-1">
          <table className="w-full min-w-[860px]">
            <thead className="border-b border-line bg-surface-2"><tr>
              <th className={th}>Contact</th><th className={th}>How they entered</th><th className={th}>Status</th><th className={th}>Enrolled</th><th className={th}>Now / finished</th><th className={th}><span className="sr-only">Actions</span></th>
            </tr></thead>
            <tbody className="divide-y divide-line">
              {rows.map((r) => (
                <tr key={r.id} className="cursor-pointer hover:bg-surface-2/60" onClick={() => setOpenId(r.id)}>
                  <td className={td}>
                    <button type="button" onClick={(e) => { e.stopPropagation(); setOpenId(r.id); }} className="text-left font-medium text-ink hover:underline">{r.contact_name || "—"}</button>
                    {r.is_test && <span className="ml-2 rounded bg-surface-3 px-1.5 py-0.5 text-[11px] text-ink-2">test</span>}
                  </td>
                  <td className={td}>{runSourceLabel(r)}</td>
                  <td className={td}><StatusPill status={r.status} /></td>
                  <td className={`${td} whitespace-nowrap`}>{formatDateTime(r.created_at)}</td>
                  <td className={td}><RunPosition run={r} stepNames={stepNames} /></td>
                  <td className={`${td} whitespace-nowrap text-right`} onClick={(e) => e.stopPropagation()}>
                    {canEdit && canRetryRun(r) && (
                      <button type="button" disabled={busy === r.id} onClick={() => retry(r)} className="inline-flex items-center gap-1 text-sm font-medium text-blue-400 hover:text-blue-300 disabled:opacity-50">
                        <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" /> {busy === r.id ? "Retrying…" : "Retry"}
                      </button>
                    )}
                    {canEdit && r.status === "waiting" && (
                      <button type="button" disabled={busy === r.id} onClick={() => remove(r)} className="text-sm font-medium text-red-400 hover:text-red-300 disabled:opacity-50">
                        {busy === r.id ? "Removing…" : "Remove"}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!loading && !error && <LoadMore hasMore={hasMore} loadingMore={loadingMore} onLoadMore={loadMore} shown={runs.length > 0} />}
      <RunDrawer run={openRun} accountId={accountId} stepNames={stepNames} canEdit={canEdit} busy={busy} onClose={() => setOpenId(null)} onRetry={retry} onRemove={remove} />
      {canEdit && <AddContactsDialog open={adding} onOpenChange={setAdding} accountId={accountId} workflow={workflow} onAdded={() => setTimeout(refresh, 4000)} />}
    </div>
  );
}

function RunPosition({ run, stepNames }) {
  if (run.status === "waiting" && run.queued) return <>Queued<span className="block text-xs text-ink-3">starts {formatDateTime(run.resume_at)}</span></>;
  if (run.status === "waiting" && run.retry?.node_id) {
    const at = stepNames[run.retry.node_id] || waitingStepName(run, stepNames);
    return <>Retrying{at ? <> <span className="text-ink">{at}</span></> : ""}<span className="block text-xs text-ink-3">next try {formatDateTime(run.resume_at)}</span></>;
  }
  if (run.status === "waiting") {
    const at = waitingStepName(run, stepNames);
    return <>Waiting{at ? <> at <span className="text-ink">{at}</span></> : ""}<span className="block text-xs text-ink-3">until {formatDateTime(run.resume_at)}</span></>;
  }
  if (run.status === "running") return <>Running…</>;
  return <>{formatDateTime(run.finished_at)}</>;
}

function waitingStepName(run, stepNames) {
  const log = Array.isArray(run.steps) ? run.steps : [];
  for (let i = log.length - 1; i >= 0; i--) {
    if (log[i]?.status === "waiting") return log[i].name || stepNames[log[i].node_id] || "";
  }
  return stepNames[run.current_node_id] || "";
}

/** Catalog label of a step type ("send_sms" -> "Send SMS") for log entries. */
const typeLabel = (type) => STEP_BY_TYPE[type]?.label || "";

/** One enrollment in detail: every step with its time, result, message / error and attempts. */
function RunDrawer({ run, accountId, stepNames, canEdit, busy, onClose, onRetry, onRemove }) {
  const log = Array.isArray(run?.steps) ? run.steps : [];
  const lastError = [...log].reverse().find((s) => s?.status === "failed" && !s.superseded);
  return (
    <Sheet open={Boolean(run)} onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 border-line bg-surface-1 p-0 text-ink sm:max-w-lg">
        {run && (
          <>
            <div className="border-b border-line px-5 py-4 pr-12">
              <SheetTitle className="text-[15px] font-semibold text-ink">{run.contact_name || "Unknown contact"}</SheetTitle>
              <SheetDescription className="mt-0.5 text-[12.5px] text-ink-3">{runSourceLabel(run)}{runSourceNote(run) ? ` (${runSourceNote(run)})` : ""} · enrolled {formatDateTime(run.created_at)}</SheetDescription>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-[12.5px] text-ink-3">
                <StatusPill status={run.status} />
                {run.is_test && <span className="rounded bg-surface-3 px-1.5 py-0.5 text-[11px] text-ink-2">test</span>}
                {run.status === "waiting" && <span>Waiting{waitingStepName(run, stepNames) ? ` at ${waitingStepName(run, stepNames)}` : ""} until {formatDateTime(run.resume_at)}</span>}
                {run.finished_at && run.status !== "waiting" && <span>Finished {formatDateTime(run.finished_at)}</span>}
                {run.goal_reached_at && <span className="text-emerald-300">Goal reached {formatDateTime(run.goal_reached_at)}</span>}
              </div>
              {runStateNotes(run, formatDateTime).map((line) => <p key={line} className="mt-1.5 text-[12.5px] text-ink-2">{line}</p>)}
              {run.contact_id && (
                <Link to={`/account/${accountId}/contacts/${run.contact_id}`} className="mt-2 inline-flex items-center gap-1 text-[12.5px] font-medium text-blue-400 hover:text-blue-300">
                  Open contact <ExternalLink aria-hidden="true" className="h-3 w-3" />
                </Link>
              )}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
              {canRetryRun(run) && lastError?.message && (
                <p className="mb-4 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-[13px] text-red-300">{lastError.message}</p>
              )}
              {log.length === 0 ? (
                <p className="text-sm text-ink-3">No steps have run yet.</p>
              ) : (
                <ol className="space-y-3">
                  {log.map((s, i) => (
                    <li key={`${s.index ?? i}_${s.at || ""}`} className="rounded-lg border border-line p-3">
                      <div className="flex items-start justify-between gap-3">
                        <span className="min-w-0 text-[13.5px] font-medium text-ink">{runStepName(s, stepNames, typeLabel)}</span>
                        {s.status && <StepPill step={s} />}
                      </div>
                      <p className="mt-0.5 text-xs text-ink-3">
                        {formatDateTime(s.at)}
                        {stepDetailLines(s, formatDateTime).map((line) => ` · ${line}`).join("")}
                        {s.node_id && !stepNames[s.node_id] && s.kind !== "info" ? " · step no longer in the workflow" : ""}
                      </p>
                      {s.message && <p className={cn("mt-1.5 break-words text-[13px]", s.status === "failed" ? "text-red-300" : "text-ink-2")}>{s.message}</p>}
                      {s.error && s.error !== s.message && <p className="mt-1 break-words text-[12.5px] text-red-300">{s.error}</p>}
                    </li>
                  ))}
                </ol>
              )}
            </div>
            <div className="flex flex-wrap justify-end gap-2 border-t border-line px-5 py-3">
              {canEdit && canRetryRun(run) && (
                <Button type="button" disabled={busy === run.id} onClick={() => onRetry(run)}><RotateCcw aria-hidden="true" /> {busy === run.id ? "Retrying…" : "Retry"}</Button>
              )}
              {canEdit && run.status === "waiting" && (
                <Button type="button" variant="destructive" disabled={busy === run.id} onClick={() => onRemove(run)}>{busy === run.id ? "Removing…" : "Remove from workflow"}</Button>
              )}
              <Button type="button" variant="outline" onClick={onClose}>Close</Button>
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

/** Escape closes an open contact search list first, not the whole dialog. */
export function keepComboboxEscape(e) {
  const el = document.activeElement;
  if (el?.getAttribute?.("role") === "combobox" && el.getAttribute("aria-expanded") === "true") e.preventDefault();
}

/** "Add contacts": search contacts on the server, pick up to 100, enroll them (source "builder"). */
function AddContactsDialog({ open, onOpenChange, accountId, workflow, onAdded }) {
  const [term, setTerm] = useState("");
  const [picked, setPicked] = useState([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setTerm(""); setPicked([]); } }, [open]);

  const add = (c) => {
    if (!c?.id) return;
    setPicked((list) => (list.some((x) => x.id === c.id) || list.length >= MAX_ADD ? list : [...list, c]));
    setTerm("");
  };
  const submit = async () => {
    if (!picked.length || busy) return;
    setBusy(true);
    try {
      const res = await enrollContactsInWorkflow({ accountId, automationId: workflow.id, contactIds: picked.map((c) => c.id), source: "builder" });
      const parts = [`${res.enrolled} contact${res.enrolled === 1 ? "" : "s"} added`];
      if (res.skipped) parts.push(`${res.skipped} already in it`);
      if (res.notFound) parts.push(`${res.notFound} not found`);
      if (res.failed) parts.push(`${res.failed} failed`);
      (res.failed ? toast.warning : toast.success)(parts.join(" · "), { description: "They show up in this list within a minute." });
      onAdded?.();
      onOpenChange(false);
    } catch (err) {
      toast.error(callableErrorMessage(err, "Could not add the contacts."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!busy) onOpenChange(v); }}>
      <DialogContent className="flex max-h-[88vh] max-w-lg flex-col gap-0 p-0" onEscapeKeyDown={keepComboboxEscape}>
        <div className="border-b border-line px-5 py-4 pr-12">
          <DialogTitle className="text-[15px] font-semibold text-ink">Add contacts to “{workflow?.name || "this workflow"}”</DialogTitle>
          <DialogDescription className="mt-0.5 text-[12.5px] text-ink-3">They start at the first step right away, as if the trigger had fired. Contacts already in the workflow (or blocked by re-entry) are skipped.</DialogDescription>
        </div>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
          <ContactPicker id="wf-add-contacts" accountId={accountId} term={term} onTermChange={setTerm} onPick={add} />
          {picked.length > 0 ? (
            <ul className="flex flex-wrap gap-1.5" aria-label="Contacts to add">
              {picked.map((c) => (
                <li key={c.id} className="inline-flex items-center gap-1 rounded-full border border-line-2 bg-surface-2 py-0.5 pl-2.5 pr-1 text-[12.5px] text-ink">
                  {contactDisplayName(c)}
                  <button type="button" aria-label={`Remove ${contactDisplayName(c)}`} onClick={() => setPicked((list) => list.filter((x) => x.id !== c.id))} className="rounded-full p-0.5 text-ink-3 hover:bg-surface-3 hover:text-ink"><X aria-hidden="true" className="h-3 w-3" /></button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[12.5px] text-ink-3">Search by name, email or phone and pick the contacts to add (up to {MAX_ADD} at a time).</p>
          )}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">
          <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button type="button" disabled={!picked.length || busy} onClick={submit}>
            {busy && <Loader2 aria-hidden="true" className="animate-spin" />} {picked.length ? `Add ${picked.length} contact${picked.length === 1 ? "" : "s"}` : "Add contacts"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Every step result of every enrollment, newest first, with the same detail drawer. */
export function ExecutionLogs({ accountId, workflowId, workflow, canEdit = false }) {
  const { runs, loading, loadingMore, hasMore, error, reload, loadMore } = useWorkflowRuns(accountId, workflowId);
  const [status, setStatus] = useState("all");
  const [q, setQ] = useState("");
  const [openId, setOpenId] = useState(null);
  const { busy, retry, remove } = useRunActions(accountId, reload);
  const stepNames = useStepNames(workflow);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const out = [];
    for (const r of runs) {
      (Array.isArray(r.steps) ? r.steps : []).forEach((s, i) => {
        if (status !== "all" && s.status !== status) return;
        if (needle && !String(r.contact_name || "").toLowerCase().includes(needle) && !String(s.message || "").toLowerCase().includes(needle)) return;
        out.push({ key: `${r.id}_${s.index ?? i}`, run: r, step: s });
      });
    }
    return out.sort((a, b) => String(b.step.at || "").localeCompare(String(a.step.at || "")));
  }, [runs, status, q]);

  const openRun = runs.find((r) => r.id === openId) || null;

  return (
    <div className="mx-auto max-w-6xl p-4 sm:p-6">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <TextInput className="!w-64" aria-label="Search contact or message" placeholder="Search contact or message" value={q} onChange={(e) => setQ(e.target.value)} />
        <NativeSelect className="!w-44" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Step status filter">
          <option value="all">All results</option>
          {STEP_STATUS_FILTERS.map((st) => <option key={st} value={st}>{stepStatusFilterLabel(st)}</option>)}
        </NativeSelect>
        <Button type="button" variant="outline" size="sm" className="ml-auto" onClick={reload}><RefreshCw aria-hidden="true" className={loading ? "animate-spin" : ""} /> Refresh</Button>
      </div>
      {rows.length === 0 ? (
        <Empty loading={loading} error={error}>{runs.length ? "No log entries match these filters." : "Nothing has run yet. Publish the workflow, or use Test workflow."}</Empty>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-line bg-surface-1">
          <table className="w-full min-w-[820px]">
            <thead className="border-b border-line bg-surface-2"><tr>
              <th className={th}>Time</th><th className={th}>Contact</th><th className={th}>Step</th><th className={th}>Result</th><th className={th}>Details</th>
            </tr></thead>
            <tbody className="divide-y divide-line">
              {rows.map(({ key, run, step }) => (
                <tr key={key} className="cursor-pointer hover:bg-surface-2/60" onClick={() => setOpenId(run.id)}>
                  <td className={`${td} whitespace-nowrap`}>{formatDateTime(step.at)}</td>
                  <td className={td}>
                    <button type="button" onClick={(e) => { e.stopPropagation(); setOpenId(run.id); }} className="text-left hover:underline">{run.contact_name || "—"}</button>
                    {run.is_test && <span className="ml-2 rounded bg-surface-3 px-1.5 py-0.5 text-[11px] text-ink-2">test</span>}
                  </td>
                  <td className={td}>{runStepName(step, stepNames, typeLabel)}</td>
                  <td className={td}><StepPill step={step} /></td>
                  <td className={`${td} max-w-md break-words text-ink-2`}>{step.message}{stepDetailLines(step, formatDateTime).map((line) => <span key={line} className="block text-xs text-ink-3">{line}</span>)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!loading && !error && <LoadMore hasMore={hasMore} loadingMore={loadingMore} onLoadMore={loadMore} shown={runs.length > 0} />}
      <RunDrawer run={openRun} accountId={accountId} stepNames={stepNames} canEdit={canEdit} busy={busy} onClose={() => setOpenId(null)} onRetry={retry} onRemove={remove} />
    </div>
  );
}
