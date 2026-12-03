import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  Ban, CalendarClock, ChevronLeft, ChevronRight, Download, ExternalLink, FileText, Layers, Loader2, MoreHorizontal, Pause, Play, RotateCcw, ScrollText, Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { canUndoBulkDelete, recycleBinPath } from "@/lib/recycleBinModel";
import { collection, deleteDoc, doc, getDocs, limit as fsLimit, query, where } from "firebase/firestore";
import { accountOnVps, vpsDelete } from "@/lib/vpsRecords";
import { isPgJobId } from "@/lib/pgJobs";
import { db } from "@/lib/firebase";
import { controlBulkAction, listBulkRecipients } from "@/lib/bulkMessagingApi";
import { canEditSchedule, canPause, canResume, canRunNow, describeDelivery } from "@/lib/bulkMessagingModel";
import { buildSchedulePayload, describeSchedule, scheduleToForm, validateScheduleForm } from "@/lib/bulkScheduleModel";
import { useBulkActions, useBulkActionBatches, isLocalBulkAction, requestLocalCancel, useMyRunningBulkActions } from "@/lib/bulkActions";
import { useAuth } from "@/lib/AuthContext";
import {
  CATEGORY_FILTERS, STATUS_FILTERS, auditLogUrl, canCancel, csvFileName, failuresCsv, filterActions, formatDuration, formatInZone, isMessaging,
  problemRank, progressOf, runningProgressLine, scheduleLine, statTiles, statusMeta, summaryLine, usersOf,
} from "@/lib/bulkActionModel";
import { downloadCsvFile } from "@/utils/csvHelper";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { EmptyState, FormDialog, NativeSelect, SearchInput, Section, StatusPill, Toolbar, fieldClass } from "@/components/app/kit";
import BulkScheduleFields from "@/components/bulk/BulkScheduleFields";
import { confirmAction } from "@/components/app/confirm";
import { browserTimeZone, timeZoneAbbr } from "@/lib/localeDefaults";
import { cn } from "@/lib/utils";

const TZ = timeZoneAbbr(browserTimeZone());
const PAGE_SIZE = 25;

function when(ms) {
  if (!ms) return "—";
  return new Date(ms).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}

function initials(name) {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  return (parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : parts[0].slice(0, 2)).toUpperCase();
}

/** Progress bar: blue while running, green / red / amber parts once finished. */
export function BulkProgressBar({ view, className }) {
  const p = progressOf(view);
  const s = view.stats || {};
  const total = Math.max(1, view.total || p.total || 1);
  if (view.running) {
    return (
      <div className={cn("h-1.5 w-full overflow-hidden rounded-full bg-surface-3", className)} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={p.percent} aria-label={`${p.percent}% done`}>
        <div className="h-full rounded-full bg-blue-500 transition-[width] duration-500 ease-out" style={{ width: `${Math.max(p.percent, view.status === "in_progress" ? 2 : 0)}%` }} />
      </div>
    );
  }
  const part = (n) => `${Math.min(100, (Math.max(0, Number(n) || 0) / total) * 100)}%`;
  return (
    <div className={cn("flex h-1.5 w-full overflow-hidden rounded-full bg-surface-3", className)} aria-hidden="true">
      <div className="h-full bg-emerald-500" style={{ width: part(s.succeeded ?? s.sent) }} />
      <div className="h-full bg-red-500" style={{ width: part(s.failed) }} />
      <div className="h-full bg-amber-500" style={{ width: part(s.skipped) }} />
    </div>
  );
}

export function BulkStatusPill({ view }) {
  const m = statusMeta(view.status, { cancelRequested: view.cancelRequested });
  return <StatusPill tone={m.tone}>{m.label}</StatusPill>;
}

/**
 * Bulk Actions tab: every bulk operation of the sub-account, live (running ones appear the moment they start), with
 * filters, a details drawer (all counters, problems with a CSV download, who / when, the audit-log entries) and Cancel.
 * module: "contacts" (Contacts > Bulk Actions) or "opportunities" (Opportunities > Bulk Actions).
 */
export default function BulkActionsView({ accountId: accountIdProp, contacts = [], module = "contacts" }) {
  const params = useParams();
  const navigate = useNavigate();
  const accountId = accountIdProp || params.accountId || contacts[0]?.sub_account_id || localStorage.getItem("currentAccountId") || "";
  const [max, setMax] = useState(200);
  const { items, loading, error, maybeMore } = useBulkActions(accountId, { max });
  // Your own bulk actions still running in other sub-accounts (they run on the server, wherever you are).
  const { user: me } = useAuth();
  const mineRunning = useMyRunningBulkActions(me?.uid || null);
  const elsewhere = useMemo(() => mineRunning.items.filter((v) => v.accountId && v.accountId !== accountId), [mineRunning.items, accountId]);

  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("all");
  const [status, setStatus] = useState("all");
  const [user, setUser] = useState("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState(() => new URLSearchParams(window.location.search).get("bulkAction"));
  const [busyId, setBusyId] = useState(null);
  const [editing, setEditing] = useState(null); // the paused action whose schedule is being changed
  const [, setTick] = useState(0);

  // Elapsed times of running actions move on their own.
  const anyRunning = items.some((v) => v.running);
  useEffect(() => {
    if (!anyRunning) return undefined;
    const t = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [anyRunning]);

  const mine = useMemo(() => items.filter((v) => v.module === module), [items, module]);
  const people = useMemo(() => usersOf(mine), [mine]);
  const filtered = useMemo(() => filterActions(mine, { category, status, user, from, to, search }), [mine, category, status, user, from, to, search]);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const shown = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const dirty = category !== "all" || status !== "all" || user !== "all" || from || to || search;
  const selected = selectedId ? items.find((v) => v.id === selectedId) || null : null;

  useEffect(() => setPage(1), [category, status, user, from, to, search]);

  const clear = () => {
    setCategory("all"); setStatus("all"); setUser("all"); setFrom(""); setTo(""); setSearch("");
  };

  const control = async (view, op) => {
    if (op === "edit_schedule") {
      setEditing(view);
      return;
    }
    setBusyId(view.id);
    try {
      if (op === "cancel") {
        const ok = await confirmAction({
          title: `Cancel "${view.title}"?`,
          description: isMessaging(view)
            ? "Messages not sent yet will not be sent. Messages already sent are not affected."
            : "It stops after the batch it is working on. What is already done stays done.",
          confirmText: "Cancel Action",
          cancelText: "Keep Running",
        });
        if (!ok) return;
        if (isLocalBulkAction(view.id)) {
          requestLocalCancel(view.id);
          toast.success("Stopping after the current batch…");
          return;
        }
      }
      if (op === "retry_failed") {
        const n = Number(view.stats?.failed) || 0;
        const ok = await confirmAction({
          title: `Retry the failed ${isMessaging(view) ? "messages" : "items"} of "${view.title}"?`,
          description: `${n ? `${n.toLocaleString("en-US")} failed. ` : ""}They are sent again now. Messages whose send was cut off (they may have arrived) and skipped contacts (Do Not Disturb, opt-out, no number) are not sent again.`,
          confirmText: "Retry Failed",
          cancelText: "Not Now",
        });
        if (!ok) return;
      }
      const res = await controlBulkAction(accountId, view.id, op);
      toast.success({ cancel: res?.stopping ? "Stopping after the current batch…" : "Cancelled.", pause: "Paused.", resume: "Resumed.", run_now: "The next batch starts within a minute.", retry_failed: "The failed ones are being sent again." }[op]);
    } catch (err) {
      toast.error(err?.message || "That did not work. Try again.");
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (view) => {
    if (!(await confirmAction({ title: `Remove "${view.title}" from the log?`, description: "Only this history entry is removed. Nothing it did is undone, and its audit-log entries stay.", confirmText: "Remove" }))) return;
    try {
      if (accountOnVps(accountId)) {
        // VPS: browser-run records are account records; server jobs stay in the job history
        if (isPgJobId(view.id)) { toast.info("Server jobs stay in the history on the new servers."); return; }
        await vpsDelete(accountId, "BulkAction", view.id);
      } else await deleteDoc(doc(db, "BulkAction", view.id));
      if (selectedId === view.id) setSelectedId(null);
      toast.success("Removed from the log.");
    } catch (err) {
      toast.error(err?.code === "permission-denied" ? "You need the delete permission to remove entries from this log." : "Could not remove it.");
    }
  };

  const downloadProblems = (view) => {
    if (!view.errors.length) {
      toast.info("Nothing went wrong in this run, so there is nothing to download.");
      return;
    }
    downloadCsvFile(failuresCsv(view), csvFileName(view, "problems"));
  };

  const TH = "h-9 whitespace-nowrap border-b border-line px-4 text-[12px] font-medium text-ink-3";
  const DATE = cn(fieldClass, "h-8 w-[9.5rem] px-2 text-[12.5px] tabular-nums");

  return (
    <div className="flex w-full flex-col gap-3">
      {elsewhere.length > 0 && (
        <div className="rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12.5px]" data-running-elsewhere>
          <p className="font-medium text-ink">Running in your other sub-accounts</p>
          <ul className="mt-1 flex flex-col gap-0.5">
            {elsewhere.map((v) => (
              <li key={v.id} className="flex flex-wrap items-center gap-x-2 text-ink-3">
                <Link to={`/account/${v.accountId}/contacts?tab=bulk-actions&bulkAction=${v.id}`} className="text-ink-2 hover:underline">{v.title}</Link>
                <span>{runningProgressLine(v)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <Toolbar>
        <SearchInput value={search} onChange={setSearch} placeholder="Search by name, file or person…" className="w-full sm:w-64" />
        <NativeSelect size="sm" className="w-44" aria-label="Type" value={category} onChange={(e) => setCategory(e.target.value)}>
          {CATEGORY_FILTERS.filter((c) => module === "contacts" || ["all", "import", "update", "delete", "workflow"].includes(c.value)).map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
        </NativeSelect>
        <NativeSelect size="sm" className="w-44" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
          {STATUS_FILTERS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
        </NativeSelect>
        <NativeSelect size="sm" className="w-40" aria-label="Run by" value={user} onChange={(e) => setUser(e.target.value)}>
          <option value="all">Anyone</option>
          {people.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
        </NativeSelect>
        <label className="flex items-center gap-1.5 text-[12.5px] text-ink-3">
          From <input type="date" className={DATE} value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="flex items-center gap-1.5 text-[12.5px] text-ink-3">
          To <input type="date" className={DATE} value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
        </label>
        {dirty && <Button variant="ghost" size="sm" onClick={clear}>Clear Filters</Button>}
        <span className="ml-auto flex items-center gap-1.5 text-[12px] text-ink-3" title="This list updates by itself">
          <span aria-hidden="true" className={cn("h-1.5 w-1.5 rounded-full", error ? "bg-red-400" : "bg-emerald-400")} />
          {error ? "Not updating" : "Live"}
        </span>
      </Toolbar>

      <Section flush className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full border-separate border-spacing-0 text-left">
            <thead>
              <tr>
                <th scope="col" className={cn(TH, "min-w-[260px]")}>Action</th>
                <th scope="col" className={cn(TH, "min-w-[130px]")}>Status</th>
                <th scope="col" className={cn(TH, "min-w-[180px]")}>Progress</th>
                <th scope="col" className={cn(TH, "min-w-[150px]")}>Run By</th>
                <th scope="col" className={cn(TH, "min-w-[160px]")}>Started ({TZ})</th>
                <th scope="col" className={cn(TH, "min-w-[90px]")}>Duration</th>
                <th scope="col" className={cn(TH, "w-px")}><span className="sr-only">Row actions</span></th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                Array.from({ length: 4 }).map((_, i) => (
                  <tr key={`sk-${i}`} aria-hidden="true">
                    {Array.from({ length: 7 }).map((__, j) => (
                      <td key={j} className="h-12 border-b border-line px-4">{j < 6 && <span className={cn("block h-2.5 animate-pulse rounded bg-surface-3", j === 0 ? "w-40" : "w-16")} />}</td>
                    ))}
                  </tr>
                ))
              ) : shown.length === 0 ? (
                <tr>
                  <td colSpan={7}>
                    <EmptyState
                      icon={Layers}
                      title={error ? "Bulk actions could not be loaded" : dirty ? "No bulk actions match these filters" : "No bulk actions yet"}
                      body={error
                        ? (error.code === "permission-denied" ? "You do not have access to this history." : "Check your connection and reload the page.")
                        : dirty
                          ? "Widen the date range or clear the filters to see more runs."
                          : module === "opportunities"
                            ? "Import opportunities from a CSV file, or select opportunities and change them in one go. Each run is tracked here from the moment it starts."
                            : "Import contacts, or select contacts and send, tag, update or delete them. Each run is tracked here from the moment it starts."}
                      action={dirty && !error ? <Button variant="outline" size="sm" onClick={clear}>Clear Filters</Button> : null}
                    />
                  </td>
                </tr>
              ) : (
                shown.map((v) => {
                  const p = progressOf(v);
                  const elapsed = v.running ? Date.now() - (v.startedAt || v.createdAt || Date.now()) : v.durationMs;
                  const cancelable = canCancel(v, { local: isLocalBulkAction(v.id) });
                  return (
                    <tr key={v.id} className="group cursor-pointer transition-colors hover:bg-surface-2" onClick={() => setSelectedId(v.id)}>
                      <td className="border-b border-line px-4 py-2">
                        <button type="button" onClick={(e) => { e.stopPropagation(); setSelectedId(v.id); }} className="block max-w-[340px] truncate text-left text-[13px] font-medium text-ink hover:underline hover:underline-offset-4" title={v.title}>
                          {v.title}
                        </button>
                        <p className="max-w-[340px] truncate text-[12px] text-ink-3">{v.typeLabel}{v.legacy ? "" : ` · ${summaryLine(v)}`}</p>
                      </td>
                      <td className="border-b border-line px-4"><BulkStatusPill view={v} /></td>
                      <td className="border-b border-line px-4">
                        <BulkProgressBar view={v} className="w-36" />
                        <p className="mt-1 text-[11.5px] tabular-nums text-ink-3">
                          {v.running ? `${p.done.toLocaleString("en-US")} of ${v.total.toLocaleString("en-US")} · ${p.percent}%` : summaryLine(v)}
                        </p>
                        {v.running && scheduleLine(v) && <p className={cn("text-[11.5px] tabular-nums", v.pausedReason === "wallet" ? "text-amber-300" : "text-blue-300")}>{scheduleLine(v)}</p>}
                      </td>
                      <td className="border-b border-line px-4">
                        <div className="flex items-center gap-2">
                          <span aria-hidden="true" className="grid h-6 w-6 shrink-0 place-items-center rounded-full border border-line bg-surface-3 text-[10.5px] font-medium text-ink-2">{initials(v.createdBy.name)}</span>
                          <span className="max-w-[130px] truncate text-[13px] text-ink-2" title={v.createdBy.email || v.createdBy.name}>{v.createdBy.name}</span>
                        </div>
                      </td>
                      <td className="whitespace-nowrap border-b border-line px-4 text-[12.5px] tabular-nums text-ink-3">{when(v.startedAt || v.createdAt)}</td>
                      <td className="whitespace-nowrap border-b border-line px-4 text-[12.5px] tabular-nums text-ink-3">{v.status === "scheduled" ? "—" : formatDuration(elapsed)}</td>
                      <td className="border-b border-line px-3 text-right" onClick={(e) => e.stopPropagation()}>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <button type="button" aria-label={`Actions for ${v.title}`} disabled={busyId === v.id} className="grid h-7 w-7 place-items-center rounded-md text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink">
                              {busyId === v.id ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : <MoreHorizontal aria-hidden="true" className="h-4 w-4" />}
                            </button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-52">
                            <DropdownMenuItem onSelect={() => setSelectedId(v.id)}><FileText aria-hidden="true" className="mr-2 h-3.5 w-3.5" />View Details</DropdownMenuItem>
                            {v.errors.length > 0 && <DropdownMenuItem onSelect={() => downloadProblems(v)}><Download aria-hidden="true" className="mr-2 h-3.5 w-3.5" />Download Problems (CSV)</DropdownMenuItem>}
                            {canRunNow(v.raw) && <DropdownMenuItem onSelect={() => control(v, "run_now")}><Play aria-hidden="true" className="mr-2 h-3.5 w-3.5" />Run Next Batch Now</DropdownMenuItem>}
                            {canPause(v.raw) && <DropdownMenuItem onSelect={() => control(v, "pause")}><Pause aria-hidden="true" className="mr-2 h-3.5 w-3.5" />Pause</DropdownMenuItem>}
                            {canResume(v.raw) && <DropdownMenuItem onSelect={() => control(v, "resume")}><Play aria-hidden="true" className="mr-2 h-3.5 w-3.5" />Resume</DropdownMenuItem>}
                            {canEditSchedule(v.raw) && <DropdownMenuItem onSelect={() => control(v, "edit_schedule")}><CalendarClock aria-hidden="true" className="mr-2 h-3.5 w-3.5" />Edit Schedule</DropdownMenuItem>}
                            {cancelable && <DropdownMenuItem className="text-red-300" onSelect={() => control(v, "cancel")}><Ban aria-hidden="true" className="mr-2 h-3.5 w-3.5" />Cancel</DropdownMenuItem>}
                            {v.final && (
                              <>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem className="text-red-300" onSelect={() => remove(v)}><Trash2 aria-hidden="true" className="mr-2 h-3.5 w-3.5" />Remove from Log</DropdownMenuItem>
                              </>
                            )}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-line px-4 py-2.5 text-[12.5px] text-ink-3">
          <span className="tabular-nums">
            {filtered.length.toLocaleString("en-US")} {filtered.length === 1 ? "run" : "runs"} · Page {page} of {pages}
          </span>
          <div className="flex items-center gap-1">
            {maybeMore && page === pages && (
              <Button variant="ghost" size="sm" onClick={() => setMax((m) => m + 200)}>Load Older</Button>
            )}
            <button type="button" aria-label="Previous page" disabled={page <= 1} onClick={() => setPage((n) => Math.max(1, n - 1))} className="grid h-7 w-7 place-items-center rounded-lg border border-line-2 bg-surface-1 text-ink-2 hover:bg-surface-3 disabled:pointer-events-none disabled:opacity-40">
              <ChevronLeft aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
            <button type="button" aria-label="Next page" disabled={page >= pages} onClick={() => setPage((n) => Math.min(pages, n + 1))} className="grid h-7 w-7 place-items-center rounded-lg border border-line-2 bg-surface-1 text-ink-2 hover:bg-surface-3 disabled:pointer-events-none disabled:opacity-40">
              <ChevronRight aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </Section>

      <BulkActionDrawer
        view={selected}
        accountId={accountId}
        busy={busyId === selected?.id}
        onClose={() => setSelectedId(null)}
        onControl={control}
        onDownload={downloadProblems}
        onAudit={(v) => navigate(auditLogUrl(accountId, v.id))}
      />

      {editing && <EditScheduleDialog view={editing} accountId={accountId} onClose={() => setEditing(null)} />}
    </div>
  );
}

/**
 * Change the schedule of a paused action (start, batch quantity, repeat after, weekdays, window; messages may also
 * switch mode). It stays paused; Resume follows the new schedule. Contacts jobs keep their mode and batch quantity.
 */
export function EditScheduleDialog({ view, accountId, onClose }) {
  const tz = view.schedule?.tz;
  const [form, setForm] = useState(() => scheduleToForm(view.schedule));
  const [saving, setSaving] = useState(false);
  const contactsJob = view.runner === "server";
  const errors = validateScheduleForm(form, { tz, editing: true });
  const remaining = Math.max(0, (view.total || 0) - (view.stats?.processed || 0));
  const save = async () => {
    if (errors.length) return toast.error(errors[0]);
    setSaving(true);
    try {
      await controlBulkAction(accountId, view.id, "update_schedule", { schedule: buildSchedulePayload(form, tz) });
      toast.success("Schedule saved. Resume the action to continue on the new schedule.");
      onClose();
    } catch (err) {
      toast.error(err?.message || "Could not change the schedule.");
      setSaving(false);
    }
  };
  return (
    <FormDialog
      open
      onOpenChange={(v) => { if (!v && !saving) onClose(); }}
      title="Edit Schedule"
      description={`"${view.title}" is paused. Change when the rest (${remaining.toLocaleString("en-US")} left) goes out; it stays paused until you resume it.`}
      onSubmit={save}
      submitText="Save Schedule"
      submitting={saving}
      submitDisabled={errors.length > 0}
      size="lg"
    >
      <BulkScheduleFields value={form} onChange={setForm} timeZone={tz} recipientCount={remaining} disabled={saving} modes={contactsJob ? [form.mode] : ["now", "scheduled", "drip"]} idPrefix="edit-schedule" showNote={false} />
      {contactsJob && form.mode === "drip" && <p className="mt-3 text-[12px] text-ink-3">The batch quantity of a contacts action can't change once it started; the timing can.</p>}
      {errors[0] && <p role="alert" className="mt-3 text-[12px] text-red-400">{errors[0]}</p>}
    </FormDialog>
  );
}

/** Per-batch results of a drip message (BulkActionBatch records), newest batch last. */
function Batches({ view, accountId }) {
  const { items, loading } = useBulkActionBatches(accountId, view.id, view.batch?.current || 0);
  const tz = view.schedule?.tz;
  const email = view.type === "send_email";
  if (loading || !items.length) return null;
  return (
    <section className="space-y-2">
      <h3 className="text-[13px] font-semibold text-ink">Batches <span className="font-normal tabular-nums text-ink-3">({items.length} of {view.batch?.total || items.length})</span></h3>
      <div className="max-h-56 overflow-y-auto rounded-lg border border-line">
        <table className="w-full text-left text-[12px] tabular-nums">
          <thead className="sticky top-0 bg-surface-2 text-ink-3">
            <tr>
              <th scope="col" className="px-3 py-1.5 font-medium">#</th>
              <th scope="col" className="px-3 py-1.5 font-medium">Sent at</th>
              <th scope="col" className="px-3 py-1.5 font-medium">Sent</th>
              <th scope="col" className="px-3 py-1.5 font-medium">Delivered</th>
              <th scope="col" className="px-3 py-1.5 font-medium">{email ? "Clicked" : "Replied"}</th>
              <th scope="col" className="px-3 py-1.5 font-medium">Failed</th>
              <th scope="col" className="px-3 py-1.5 font-medium">Skipped</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {items.map((b) => (
              <tr key={b.id}>
                <td className="px-3 py-1.5 text-ink">{b.n}</td>
                <td className="whitespace-nowrap px-3 py-1.5 text-ink-2">{formatInZone(Date.parse(b.started_at || b.slot_at), tz)}{!b.finished_at && <span className="ml-1 text-blue-300">sending…</span>}</td>
                <td className="px-3 py-1.5 text-ink">{(b.sent || 0).toLocaleString("en-US")}<span className="text-ink-4"> / {(b.size || 0).toLocaleString("en-US")}</span></td>
                <td className="px-3 py-1.5 text-emerald-300">{(b.delivered || 0).toLocaleString("en-US")}</td>
                <td className="px-3 py-1.5 text-blue-300">{((email ? b.clicked : b.replied) || 0).toLocaleString("en-US")}</td>
                <td className="px-3 py-1.5 text-red-300">{((b.failed || 0) + (b.undelivered || 0)).toLocaleString("en-US")}</td>
                <td className="px-3 py-1.5 text-amber-300">{(b.skipped || 0).toLocaleString("en-US")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const TONE = {
  neutral: "border-line bg-surface-2 text-ink",
  green: "border-emerald-500/30 bg-emerald-500/5 text-emerald-300",
  red: "border-red-500/30 bg-red-500/5 text-red-300",
  amber: "border-amber-500/30 bg-amber-500/5 text-amber-300",
  blue: "border-primary/30 bg-primary/5 text-blue-300",
};

function ParamRows({ view }) {
  const p = view.params || {};
  const raw = view.raw || {};
  const rows = [];
  if (view.fileName) rows.push(["File", view.fileName]);
  if (p.mode && view.type === "contacts_import") rows.push(["Mode", { create: "Create new contacts only", create_update: "Create and update", update: "Update existing only", create_all: "Create every row" }[p.mode] || p.mode]);
  if (Array.isArray(p.tags) && p.tags.length) rows.push(["Tags", p.tags.join(", ")]);
  if (p.field) rows.push(["Field", `${{ company: "Company", assigned_to: "Contact owner", dnd: "Do Not Disturb (all channels)" }[p.field] || p.field}: ${p.field === "dnd" ? (p.value ? "On" : "Off") : p.value_label || p.value || "(none)"}`]);
  if (p.workflowName || p.automationId) rows.push(["Workflow", p.workflowName || p.automationId]);
  if (p.smart_list) rows.push(["Smart list", p.smart_list]);
  if (view.details) rows.push(["Details", view.details]);
  if (raw.pipeline_name) rows.push(["Pipeline", raw.pipeline_name]);
  if (view.schedule) rows.push(["Mode", describeSchedule(view.schedule)]);
  else if (isMessaging(view)) rows.push(["Delivery", describeDelivery(raw)]);
  if (view.schedule?.dlt_window) rows.push(["DLT hours", "Promotional DLT SMS: sent only 10:00-21:00 IST (outside them it waits)"]);
  if (isMessaging(view)) {
    if (raw.content?.from_number) rows.push(["From", raw.content.from_number]);
    if (raw.content?.sender_header) rows.push(["Sender header", `${raw.content.sender_header} (DLT)`]);
    if (raw.content?.subject) rows.push(["Subject", raw.content.subject]);
    if (Array.isArray(raw.content?.attachments) && raw.content.attachments.length) rows.push(["Files", raw.content.attachments.map((a) => a.name).join(", ")]);
  }
  if (view.consent) rows.push(["Consent", `Confirmed by ${view.consent.by}${view.consent.at ? ` · ${when(view.consent.at)}` : ""}`]);
  if (!rows.length) return null;
  return (
    <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-1.5 text-[12.5px]">
      {rows.map(([k, val]) => (
        <div key={k} className="contents">
          <dt className="text-ink-3">{k}</dt>
          <dd className="min-w-0 break-words text-ink">{val}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Recipients of a bulk message (CampaignRecipient rows), loaded when the drawer opens. */
function Recipients({ view, accountId }) {
  const [rows, setRows] = useState(null);
  const [filter, setFilter] = useState("all");
  const vps = accountOnVps(accountId);
  // VPS: the server filters (every recipient, not only the first 500), pages of 500 and counts per status
  const [page, setPage] = useState({ next: null, counts: null, loadingMore: false });
  const done = view.stats?.processed;
  const job = useMemo(() => ({ id: view.id, type: view.type }), [view.id, view.type]);
  useEffect(() => {
    let alive = true;
    if (vps) {
      // VPS: the job's recipient rows (bulk email: server/src/email/routes.js; SMS / WhatsApp: server/src/conversations/bulk.js)
      listBulkRecipients(accountId, job, { status: filter === "all" ? "" : filter })
        .then((r) => { if (alive) { setRows(r.recipients || []); setPage({ next: r.next || null, counts: r.counts || null, loadingMore: false }); } })
        .catch(() => { if (alive) setRows([]); });
      return () => { alive = false; };
    }
    setRows(null);
    getDocs(query(collection(db, "CampaignRecipient"), where("sub_account_id", "==", accountId), where("campaign_id", "==", view.id), fsLimit(500)))
      .then((snap) => { if (alive) setRows(snap.docs.map((d) => ({ id: d.id, ...d.data() }))); })
      .catch(() => { if (alive) setRows([]); });
    return () => { alive = false; };
  }, [view.id, accountId, vps, job, filter, done]);
  const loadMore = async () => {
    if (!page.next) return;
    setPage((p) => ({ ...p, loadingMore: true }));
    try {
      const r = await listBulkRecipients(accountId, job, { status: filter === "all" ? "" : filter, after: page.next });
      setRows((cur) => [...(cur || []), ...(r.recipients || [])]);
      setPage((p) => ({ ...p, next: r.next || null, loadingMore: false }));
    } catch {
      setPage((p) => ({ ...p, loadingMore: false }));
    }
  };
  const list = vps ? rows || [] : (rows || []).filter((r) => filter === "all" || (filter === "sent" ? r.status === "sent" : filter === "failed" ? r.status === "failed" || r.delivery_status === "undelivered" || r.bounced === true : r.status === filter));
  const filters = vps ? ["all", "sent", "failed", "skipped", "pending"] : ["all", "sent", "failed", "skipped"];
  const countOf = (f) => (page.counts ? (f === "all" ? page.counts.total : page.counts[f]) : null);
  const download = () => {
    const lines = [["Contact", "Phone", "Email", "Status", "Delivery", "Opened", "Clicked", "Replied", "Reason"]];
    for (const r of rows || []) lines.push([r.contact_name || "", r.phone || "", r.email || "", r.status || "", r.delivery_status || (r.delivered ? "delivered" : ""), r.opened ? "yes" : "", r.clicked ? "yes" : "", r.replied ? "yes" : "", r.error || ""]);
    downloadCsvFile(lines.map((l) => l.map((c) => (/[",\n]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : c)).join(",")).join("\n"), csvFileName(view, "recipients"));
  };
  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[13px] font-semibold text-ink">Recipients</h3>
        <div className="flex items-center gap-1">
          {filters.map((f) => (
            <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)} className={cn("rounded-md px-2 py-0.5 text-[11.5px] capitalize", filter === f ? "bg-surface-4 text-ink" : "text-ink-3 hover:bg-surface-3")}>
              {f}{countOf(f) !== null && countOf(f) !== undefined ? <span className="ml-1 tabular-nums text-ink-4">{Number(countOf(f)).toLocaleString("en-US")}</span> : null}
            </button>
          ))}
          <Button variant="ghost" size="sm" onClick={download} disabled={!rows?.length}><Download aria-hidden="true" className="!h-3.5 !w-3.5" /> CSV</Button>
        </div>
      </div>
      <div className="max-h-56 overflow-y-auto rounded-lg border border-line">
        {rows === null ? (
          <p className="p-4 text-center text-[12.5px] text-ink-3">Loading recipients…</p>
        ) : list.length === 0 ? (
          <p className="p-4 text-center text-[12.5px] text-ink-3">No recipients here.</p>
        ) : (
          <table className="w-full text-left text-[12px]">
            <tbody className="divide-y divide-line">
              {list.map((r) => (
                <tr key={r.id}>
                  <td className="px-3 py-1.5 text-ink">{r.contact_name || "—"}<span className="block text-[11px] text-ink-3">{r.phone || r.email || ""}</span></td>
                  <td className="px-3 py-1.5 capitalize text-ink-2">{r.delivery_status || r.status}{r.replied ? " · replied" : r.clicked ? " · clicked" : r.opened ? " · opened" : ""}</td>
                  <td className="px-3 py-1.5 text-[11.5px] text-ink-3">{r.reason || r.error || ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {vps && page.next && (
        <Button variant="ghost" size="sm" onClick={loadMore} disabled={page.loadingMore}>{page.loadingMore ? "Loading…" : "Show more recipients"}</Button>
      )}
    </section>
  );
}

/** A finished (or paused) bulk message on the VPS with failed recipients can send those again (GoHighLevel "Retry failed"). */
const canRetryFailed = (view, accountId) => accountOnVps(accountId) && isPgJobId(view.id) && isMessaging(view)
  && ["completed_with_errors", "failed", "paused"].includes(view.status) && Number(view.stats?.failed) > 0;

/** Everything about one run: counters, progress, timing, who, inputs, problems, recipients, audit-log entries. */
export function BulkActionDrawer({ view, accountId, busy, onClose, onControl, onDownload, onAudit }) {
  const open = Boolean(view);
  return (
    <Sheet open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 border-line bg-surface-1 p-0 text-ink sm:max-w-xl">
        {view && <DrawerBody view={view} accountId={accountId} busy={busy} onControl={onControl} onDownload={onDownload} onAudit={onAudit} />}
      </SheetContent>
    </Sheet>
  );
}

function DrawerBody({ view, accountId, busy, onControl, onDownload, onAudit }) {
  const p = progressOf(view);
  const tiles = statTiles(view);
  const cancelable = canCancel(view, { local: isLocalBulkAction(view.id) });
  const elapsed = view.running ? Date.now() - (view.startedAt || view.createdAt || Date.now()) : view.durationMs;
  // Failures, then imported rows with a value left out, then skips.
  const problems = [...view.errors].sort((a, b) => problemRank(a) - problemRank(b));
  return (
    <>
      <div className="border-b border-line px-5 pb-4 pt-5 pr-12">
        <div className="flex flex-wrap items-center gap-2">
          <BulkStatusPill view={view} />
          <span className="text-[12px] text-ink-3">{view.typeLabel}</span>
        </div>
        <SheetTitle className="mt-2 text-[16px] font-semibold leading-6 text-ink">{view.title}</SheetTitle>
        <SheetDescription className="mt-0.5 text-[12.5px] text-ink-3">
          Run by {view.createdBy.name}{view.createdBy.email && view.createdBy.email !== view.createdBy.name ? ` (${view.createdBy.email})` : ""} · {when(view.createdAt)} {TZ}
        </SheetDescription>
      </div>

      <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
        <section className="space-y-2">
          <div className="flex items-center justify-between text-[12.5px]">
            <span className="text-ink-2">{view.running ? `${p.done.toLocaleString("en-US")} of ${view.total.toLocaleString("en-US")} ${view.noun} processed` : summaryLine(view) || "Finished"}</span>
            <span className="font-medium tabular-nums text-ink">{p.percent}%</span>
          </div>
          <BulkProgressBar view={view} />
          {scheduleLine(view) && <p className={cn("text-[12px] tabular-nums", view.pausedReason === "wallet" ? "text-amber-300" : "text-blue-300")}>{scheduleLine(view)}</p>}
          {(view.running || view.cancelRequested) && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {canPause(view.raw) && <Button variant="outline" size="sm" disabled={busy} onClick={() => onControl(view, "pause")}><Pause aria-hidden="true" /> Pause</Button>}
              {canResume(view.raw) && <Button variant="outline" size="sm" disabled={busy} onClick={() => onControl(view, "resume")}><Play aria-hidden="true" /> Resume</Button>}
              {canEditSchedule(view.raw) && <Button variant="outline" size="sm" disabled={busy} onClick={() => onControl(view, "edit_schedule")}><CalendarClock aria-hidden="true" /> Edit Schedule</Button>}
              {canRunNow(view.raw) && view.status !== "paused" && <Button variant="ghost" size="sm" disabled={busy} onClick={() => onControl(view, "run_now")}><Play aria-hidden="true" /> Run Next Batch Now</Button>}
              {cancelable && <Button variant="outline" size="sm" disabled={busy} className="text-red-300" onClick={() => onControl(view, "cancel")}><Ban aria-hidden="true" /> Cancel</Button>}
              {view.cancelRequested && <span className="text-[12px] text-amber-300">Stopping after the current batch…</span>}
              {view.runner === "browser" && !cancelable && !view.cancelRequested && <span className="text-[12px] text-ink-3">Running in the browser tab that started it. Keep that tab open until it finishes.</span>}
            </div>
          )}
        </section>

        <section className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {tiles.map((t) => (
            <div key={t.key} className={cn("rounded-lg border px-3 py-2", TONE[t.tone] || TONE.neutral)}>
              <p className="text-[11px] font-medium opacity-80">{t.label}</p>
              <p className="mt-0.5 text-[20px] font-semibold tabular-nums">{Number(t.value || 0).toLocaleString("en-US")}</p>
            </div>
          ))}
        </section>

        <section>
          <dl className="grid grid-cols-2 gap-3 text-[12.5px]">
            <div><dt className="text-ink-3">Created</dt><dd className="tabular-nums text-ink">{when(view.createdAt)}</dd></div>
            <div><dt className="text-ink-3">Started</dt><dd className="tabular-nums text-ink">{view.status === "scheduled" ? (view.nextRunAt ? `Not yet · starts ${formatInZone(view.nextRunAt, view.schedule?.tz)}` : "Not yet") : when(view.startedAt)}</dd></div>
            {view.running && view.mode === "drip" && view.nextRunAt && view.status !== "scheduled" && (
              <div className="col-span-2"><dt className="text-ink-3">Next batch at</dt><dd className="tabular-nums text-ink">{view.status === "paused" ? "Paused" : formatInZone(view.nextRunAt, view.schedule?.tz)}{view.batch?.total ? ` · batch ${Math.min(view.batch.total, view.batch.current + (view.batch.open ? 0 : 1))} of ${view.batch.total}` : ""}</dd></div>
            )}
            <div><dt className="text-ink-3">Finished</dt><dd className="tabular-nums text-ink">{view.completedAt ? when(view.completedAt) : "—"}</dd></div>
            <div><dt className="text-ink-3">{view.running ? "Running for" : "Took"}</dt><dd className="tabular-nums text-ink">{view.status === "scheduled" ? "—" : formatDuration(elapsed)}</dd></div>
          </dl>
        </section>

        <ParamRows view={view} />

        {canRetryFailed(view, accountId) && (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" disabled={busy} onClick={() => onControl(view, "retry_failed")}><RotateCcw aria-hidden="true" /> Retry Failed</Button>
            <span className="text-[12px] text-ink-3">{Number(view.stats?.failed || 0).toLocaleString("en-US")} failed{view.raw?.params?.retries ? ` · retried ${view.raw.params.retries}×` : ""}</span>
          </div>
        )}

        {view.lastError && (
          <p role="alert" className="rounded-lg border border-red-500/30 bg-red-500/5 px-3 py-2 text-[12.5px] text-red-300">{view.lastError}</p>
        )}

        <section className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[13px] font-semibold text-ink">
              Problems {view.errorCount > 0 && <span className="font-normal tabular-nums text-ink-3">({view.errorCount.toLocaleString("en-US")})</span>}
            </h3>
            {view.errors.length > 0 && (
              <Button variant="ghost" size="sm" onClick={() => onDownload(view)}><Download aria-hidden="true" className="!h-3.5 !w-3.5" /> Download CSV</Button>
            )}
          </div>
          {view.errors.length === 0 ? (
            <p className="text-[12.5px] text-ink-3">{view.legacy ? "This run was recorded before problems were listed." : "Nothing failed or was skipped."}</p>
          ) : (
            <>
              <div className="max-h-64 overflow-y-auto rounded-lg border border-line">
                <table className="w-full text-left text-[12px]">
                  <thead className="sticky top-0 bg-surface-2 text-ink-3">
                    <tr>
                      <th scope="col" className="px-3 py-1.5 font-medium">{view.type.endsWith("_import") ? "Row" : "Contact"}</th>
                      <th scope="col" className="px-3 py-1.5 font-medium">Reason</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {problems.map((e, i) => (
                      <tr key={i}>
                        <td className="whitespace-nowrap px-3 py-1.5 align-top text-ink">
                          {e.row ? `Row ${e.row}` : e.label || e.contact_id || "—"}
                          {e.row && e.label ? <span className="block text-[11px] text-ink-3">{e.label}</span> : null}
                        </td>
                        <td className={cn("px-3 py-1.5", e.outcome === "skipped" ? "text-amber-300" : e.outcome === "warning" ? "text-yellow-200" : "text-red-300")}>
                          {e.outcome === "warning" && <span className="mr-1.5 rounded bg-surface-3 px-1 py-px text-[10.5px] font-medium text-ink-2">Imported, value left out</span>}
                          {e.reason}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {view.errorCount > view.errors.length && (
                <p className="text-[11.5px] text-ink-3">Showing the first {view.errors.length} of {view.errorCount.toLocaleString("en-US")}; failures are listed first, then values left out, then skips.</p>
              )}
            </>
          )}
        </section>

        {isMessaging(view) && view.mode === "drip" && view.schedule && <Batches view={view} accountId={accountId} />}
        {isMessaging(view) && !view.legacy && <Recipients view={view} accountId={accountId} />}
        {isMessaging(view) && view.raw.content?.message && (
          <section className="space-y-1">
            <h3 className="text-[13px] font-semibold text-ink">Message</h3>
            <p className="whitespace-pre-wrap rounded-lg border border-line bg-surface-2 p-3 text-[12.5px] text-ink">{view.raw.content.message}</p>
          </section>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-5 py-3">
        <div className="flex flex-wrap items-center gap-2">
          {view.legacy ? (
            <span className="text-[11.5px] text-ink-4">Recorded before the audit log tracked bulk actions.</span>
          ) : (
            <Button variant="outline" size="sm" onClick={() => onAudit(view)}>
              <ScrollText aria-hidden="true" /> View in Audit Log <ExternalLink aria-hidden="true" className="!h-3 !w-3 opacity-70" />
            </Button>
          )}
          {/* Undo a whole bulk delete: its contacts wait in the Recycle Bin for 30 days. */}
          {accountId && canUndoBulkDelete(view) && (
            <Button asChild size="sm">
              <Link to={recycleBinPath(accountId, view.id)}><RotateCcw aria-hidden="true" /> Restore Deleted Contacts</Link>
            </Button>
          )}
        </div>
        <span className="font-mono text-[11px] text-ink-4" title="Reference for support">{view.id}</span>
      </div>
    </>
  );
}
