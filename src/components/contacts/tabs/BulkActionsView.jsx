import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  BarChart3, Ban, CalendarClock, ChevronLeft, ChevronRight, Download, ExternalLink, FileText, Layers, Loader2, MoreHorizontal, Pause, Play, RotateCcw, ScrollText, Trash2, Undo2, Users,
} from "lucide-react";
import { toast } from "sonner";
import { canUndoBulkDelete, recycleBinPath } from "@/lib/recycleBinModel";
import { pgDownloadExport } from "@/lib/contactsApi";
import { saveBlob } from "@/utils/csvHelper";
import { vpsDelete } from "@/lib/vpsRecords";
import { isPgJobId } from "@/lib/pgJobs";
import { bulkErrorCodeRecipients, bulkErrorCodes, controlBulkAction, downloadBulkErrorCodeCsv, listBulkRecipients, revertImport } from "@/lib/bulkMessagingApi";
import { canRevertImport, canShowImported } from "@/lib/bulkStatsModel";
import { smsErrorText } from "@/lib/smsErrorCodes";
import { canEditSchedule, canPause, canResume, canRunNow, describeDelivery } from "@/lib/bulkMessagingModel";
import { buildSchedulePayload, describeSchedule, scheduleToForm, validateScheduleForm } from "@/lib/bulkScheduleModel";
import { useBulkActions, useBulkActionBatches, isLocalBulkAction, requestLocalCancel, useMyRunningBulkActions } from "@/lib/bulkActions";
import { useAuth } from "@/lib/AuthContext";
import {
  CATEGORY_FILTERS, STATUS_FILTERS, auditLogUrl, canCancel, csvFileName, failuresCsv, filterActions, formatDuration, formatInZone, isMessaging,
  problemRank, progressOf, runBy, runningProgressLine, scheduleLine, statTiles, statusMeta, summaryLine, typeFilters, usersOf,
} from "@/lib/bulkActionModel";
import { downloadCsvFile } from "@/utils/csvHelper";
import { Button } from "@/components/ui/button";
import { SkeletonList, SkeletonTable, SkeletonTableRows } from "@/components/ui/skeleton";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { EmptyState, FormDialog, NativeSelect, SearchInput, Section, StatusPill, Toolbar, fieldClass } from "@/components/app/kit";
import BulkStatsDialog from "@/components/bulk/BulkStatsDialog";
import BulkScheduleFields from "@/components/bulk/BulkScheduleFields";
import { confirmAction } from "@/components/app/confirm";
import { browserTimeZone, timeZoneAbbr } from "@/lib/localeDefaults";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { formatDateTime, formatNumber } from "@/i18n/format";

const TZ = timeZoneAbbr(browserTimeZone());
const PAGE_SIZE = 25;

function when(ms) {
  if (!ms) return "—";
  return formatDateTime(ms, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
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
  const { t } = useTranslation("contacts");
  if (view.running) {
    return (
      <div className={cn("h-1.5 w-full overflow-hidden rounded-full bg-surface-3", className)} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={p.percent} aria-label={t("bulk.actions.percent_done", { percent: p.percent })}>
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
export default function BulkActionsView({ accountId: accountIdProp, contacts = [], members = [], module = "contacts" }) {
  const { t } = useTranslation("contacts");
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
  const [statsId, setStatsId] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [editing, setEditing] = useState(null); // the paused action whose schedule is being changed
  const [, setTick] = useState(0);

  // Elapsed times of running actions move on their own.
  const anyRunning = items.some((v) => v.running);
  useEffect(() => {
    if (!anyRunning) return undefined;
    const timer = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [anyRunning]);

  const mine = useMemo(() => items.filter((v) => v.module === module), [items, module]);
  const people = useMemo(() => usersOf(mine), [mine]);
  const filtered = useMemo(() => filterActions(mine, { category, status, user, from, to, search }), [mine, category, status, user, from, to, search]);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const shown = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const dirty = category !== "all" || status !== "all" || user !== "all" || from || to || search;
  const statsView = statsId ? items.find((v) => v.id === statsId) || null : null;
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
          title: t("bulk.actions.cancel_title", { title: view.title }),
          description: isMessaging(view)
            ? t("bulk.actions.cancel_messages")
            : t("bulk.actions.cancel_items"),
          confirmText: t("bulk.actions.cancel_confirm"),
          cancelText: t("bulk.actions.keep_running"),
        });
        if (!ok) return;
        if (isLocalBulkAction(view.id)) {
          requestLocalCancel(view.id);
          toast.success(t("bulk.actions.stopping"));
          return;
        }
      }
      if (op === "retry_failed") {
        const n = Number(view.stats?.failed) || 0;
        const ok = await confirmAction({
          title: isMessaging(view) ? t("bulk.actions.retry_title_messages", { title: view.title }) : t("bulk.actions.retry_title_items", { title: view.title }),
          description: n ? t("bulk.actions.retry_body_n", { n: formatNumber(n) }) : t("bulk.actions.retry_body"),
          confirmText: t("bulk.actions.retry_failed"),
          cancelText: t("bulk.actions.not_now"),
        });
        if (!ok) return;
      }
      const res = await controlBulkAction(accountId, view.id, op);
      toast.success({ cancel: res?.stopping ? t("bulk.actions.stopping") : t("bulk.actions.done.cancelled"), pause: t("bulk.actions.done.paused"), resume: t("bulk.actions.done.resumed"), run_now: t("bulk.actions.done.run_now"), retry_failed: t("bulk.actions.done.retry_failed") }[op]);
    } catch (err) {
      toast.error(err?.message || t("bulk.actions.did_not_work"));
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (view) => {
    if (!(await confirmAction({ title: t("bulk.actions.remove_title", { title: view.title }), description: t("bulk.actions.remove_body"), confirmText: t("common:actions.remove") }))) return;
    try {
      // browser-run records are account records; server jobs stay in the job history
      if (isPgJobId(view.id)) { toast.info(t("bulk.actions.server_jobs_stay")); return; }
      await vpsDelete(accountId, "BulkAction", view.id);
      if (selectedId === view.id) setSelectedId(null);
      toast.success(t("bulk.actions.removed"));
    } catch (err) {
      toast.error(err?.code === "permission-denied" ? t("bulk.actions.remove_denied") : t("bulk.actions.remove_failed"));
    }
  };

  const revert = async (view) => {
    const ok = await confirmAction({
      title: t("bulk.actions.revert_title", { title: view.fileName || view.title }),
      description: t("bulk.actions.revert_body", { count: Number(view.stats?.created) || 0, n: formatNumber(Number(view.stats?.created) || 0) }),
      confirmText: t("bulk.actions.revert_confirm"),
    });
    if (!ok) return;
    setBusyId(view.id);
    try {
      await revertImport(accountId, view.id);
      toast.success(t("bulk.actions.reverting"));
    } catch (err) {
      toast.error(err?.message || t("bulk.actions.did_not_work"));
    } finally {
      setBusyId(null);
    }
  };

  const downloadProblems = (view) => {
    if (!view.errors.length) {
      toast.info(t("bulk.actions.nothing_to_download"));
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
          <p className="font-medium text-ink">{t("bulk.actions.running_elsewhere")}</p>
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
        <SearchInput value={search} onChange={setSearch} placeholder={t("bulk.actions.search_placeholder")} className="w-full sm:w-64" />
        <NativeSelect size="sm" className="w-44" aria-label={t("bulk.actions.filter_type")} value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="all">{CATEGORY_FILTERS[0].label}</option>
          <optgroup label={t("bulk.actions.filter_kinds")}>
            {CATEGORY_FILTERS.slice(1).filter((c) => module === "contacts" || ["import", "update", "delete", "workflow"].includes(c.value)).map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </optgroup>
          <optgroup label={t("bulk.actions.filter_one_action")}>
            {typeFilters(module).map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </optgroup>
        </NativeSelect>
        <NativeSelect size="sm" className="w-44" aria-label={t("bulk.actions.filter_status")} value={status} onChange={(e) => setStatus(e.target.value)}>
          {STATUS_FILTERS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
        </NativeSelect>
        <NativeSelect size="sm" className="w-40" aria-label={t("bulk.actions.filter_run_by")} value={user} onChange={(e) => setUser(e.target.value)}>
          <option value="all">{t("bulk.actions.anyone")}</option>
          {people.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
        </NativeSelect>
        <label className="flex items-center gap-1.5 text-[12.5px] text-ink-3">
          {t("bulk.actions.from")} <input type="date" className={DATE} value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="flex items-center gap-1.5 text-[12.5px] text-ink-3">
          {t("bulk.actions.to")} <input type="date" className={DATE} value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
        </label>
        {dirty && <Button variant="ghost" size="sm" onClick={clear}>{t("bulk.actions.clear_filters")}</Button>}
        <span className="ml-auto flex items-center gap-1.5 text-[12px] text-ink-3" title={t("bulk.actions.live_hint")}>
          <span aria-hidden="true" className={cn("h-1.5 w-1.5 rounded-full", error ? "bg-red-400" : "bg-emerald-400")} />
          {error ? t("bulk.actions.not_updating") : t("bulk.actions.live")}
        </span>
      </Toolbar>

      <Section flush className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full border-separate border-spacing-0 text-left">
            <thead>
              <tr>
                <th scope="col" className={cn(TH, "min-w-[260px]")}>{t("bulk.actions.col.action")}</th>
                <th scope="col" className={cn(TH, "min-w-[130px]")}>{t("bulk.actions.col.operation")}</th>
                <th scope="col" className={cn(TH, "min-w-[170px]")}>{t("bulk.actions.col.status")}</th>
                <th scope="col" className={cn(TH, "min-w-[150px]")}>{t("bulk.actions.col.run_by")}</th>
                <th scope="col" className={cn(TH, "min-w-[160px]")}>{t("bulk.actions.col.created", { tz: TZ })}</th>
                <th scope="col" className={cn(TH, "min-w-[160px]")}>{t("bulk.actions.col.completed", { tz: TZ })}</th>
                <th scope="col" className={cn(TH, "w-px text-center")}>{t("bulk.actions.col.statistics")}</th>
                <th scope="col" className={cn(TH, "w-px")}><span className="sr-only">{t("bulk.actions.col.row_actions")}</span></th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <SkeletonTableRows rows={5} cols={8} />
              ) : shown.length === 0 ? (
                <tr>
                  <td colSpan={8}>
                    <EmptyState
                      icon={Layers}
                      title={error ? t("bulk.actions.empty.error_title") : dirty ? t("bulk.actions.empty.filtered_title") : t("bulk.actions.empty.title")}
                      body={error
                        ? (error.code === "permission-denied" ? t("bulk.actions.empty.no_access") : t("bulk.actions.empty.check_connection"))
                        : dirty
                          ? t("bulk.actions.empty.widen")
                          : module === "opportunities"
                            ? t("bulk.actions.empty.body_opportunities")
                            : t("bulk.actions.empty.body_contacts")}
                      action={dirty && !error ? <Button variant="outline" size="sm" onClick={clear}>{t("bulk.actions.clear_filters")}</Button> : null}
                    />
                  </td>
                </tr>
              ) : (
                shown.map((v) => {
                  const p = progressOf(v);
                  const cancelable = canCancel(v, { local: isLocalBulkAction(v.id) });
                  return (
                    <tr key={v.id} className="group cursor-pointer transition-colors hover:bg-surface-2" onClick={() => setSelectedId(v.id)}>
                      <td className="border-b border-line px-4 py-2">
                        <button type="button" onClick={(e) => { e.stopPropagation(); setSelectedId(v.id); }} className="block max-w-[340px] truncate text-left text-[13px] font-medium text-ink hover:underline hover:underline-offset-4" title={v.title}>
                          {v.title}
                        </button>
                        <p className="max-w-[340px] truncate text-[12px] text-ink-3">{summaryLine(v)}{v.params?.reverted_by_job ? ` · ${t("bulk.actions.reverted")}` : ""}</p>
                      </td>
                      <td className="whitespace-nowrap border-b border-line px-4 text-[13px] text-ink-2">{v.typeLabel}</td>
                      <td className="border-b border-line px-4 py-2">
                        <BulkStatusPill view={v} />
                        {v.running && (
                          <>
                            <BulkProgressBar view={v} className="mt-1.5 w-36" />
                            <p className="mt-1 text-[11.5px] tabular-nums text-ink-3">{t("bulk.actions.running_progress", { done: formatNumber(p.done), total: formatNumber(v.total), percent: p.percent })}</p>
                          </>
                        )}
                        {v.running && scheduleLine(v) && <p className={cn("text-[11.5px] tabular-nums", v.pausedReason === "wallet" ? "text-amber-300" : "text-blue-300")}>{scheduleLine(v)}</p>}
                      </td>
                      <td className="border-b border-line px-4">
                        <div className="flex items-center gap-2">
                          <span aria-hidden="true" className="grid h-6 w-6 shrink-0 place-items-center rounded-full border border-line bg-surface-3 text-[10.5px] font-medium text-ink-2">{initials(runBy(v.createdBy, members).name)}</span>
                          <span className="max-w-[130px] truncate text-[13px] text-ink-2" title={v.createdBy.email || v.createdBy.name}>{runBy(v.createdBy, members).name}</span>
                        </div>
                      </td>
                      <td className="whitespace-nowrap border-b border-line px-4 text-[12.5px] tabular-nums text-ink-3">{when(v.createdAt)}</td>
                      <td className="whitespace-nowrap border-b border-line px-4 text-[12.5px] tabular-nums text-ink-3">{v.final ? when(v.completedAt) : "—"}</td>
                      <td className="border-b border-line px-3 text-center" onClick={(e) => e.stopPropagation()}>
                        <button type="button" aria-label={t("bulk.actions.statistics_for", { title: v.title })} title={t("bulk.actions.col.statistics")} onClick={() => setStatsId(v.id)} className="grid h-7 w-7 place-items-center rounded-md text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink">
                          <BarChart3 aria-hidden="true" className="h-4 w-4" />
                        </button>
                      </td>
                      <td className="border-b border-line px-3 text-right" onClick={(e) => e.stopPropagation()}>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <button type="button" aria-label={t("bulk.actions.actions_for", { title: v.title })} disabled={busyId === v.id} className="grid h-7 w-7 place-items-center rounded-md text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink">
                              {busyId === v.id ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : <MoreHorizontal aria-hidden="true" className="h-4 w-4" />}
                            </button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-52">
                            <DropdownMenuItem onSelect={() => setSelectedId(v.id)}><FileText aria-hidden="true" className="mr-2 h-3.5 w-3.5" />{t("bulk.actions.menu.view_details")}</DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => setStatsId(v.id)}><BarChart3 aria-hidden="true" className="mr-2 h-3.5 w-3.5" />{t("bulk.actions.col.statistics")}</DropdownMenuItem>
                            {accountId && canShowImported(v) && <DropdownMenuItem onSelect={() => navigate(`/account/${accountId}/contacts?importJob=${encodeURIComponent(v.id)}`)}><Users aria-hidden="true" className="mr-2 h-3.5 w-3.5" />{t("bulk.actions.menu.show_imported")}</DropdownMenuItem>}
                            {canRevertImport(v) && <DropdownMenuItem className="text-red-300" onSelect={() => revert(v)}><Undo2 aria-hidden="true" className="mr-2 h-3.5 w-3.5" />{t("bulk.actions.menu.revert")}</DropdownMenuItem>}
                            {v.errors.length > 0 && <DropdownMenuItem onSelect={() => downloadProblems(v)}><Download aria-hidden="true" className="mr-2 h-3.5 w-3.5" />{t("bulk.actions.menu.download_problems")}</DropdownMenuItem>}
                            {canRunNow(v.raw) && <DropdownMenuItem onSelect={() => control(v, "run_now")}><Play aria-hidden="true" className="mr-2 h-3.5 w-3.5" />{t("bulk.actions.menu.run_now")}</DropdownMenuItem>}
                            {canPause(v.raw) && <DropdownMenuItem onSelect={() => control(v, "pause")}><Pause aria-hidden="true" className="mr-2 h-3.5 w-3.5" />{t("bulk.actions.menu.pause")}</DropdownMenuItem>}
                            {canResume(v.raw) && <DropdownMenuItem onSelect={() => control(v, "resume")}><Play aria-hidden="true" className="mr-2 h-3.5 w-3.5" />{t("bulk.actions.menu.resume")}</DropdownMenuItem>}
                            {canEditSchedule(v.raw) && <DropdownMenuItem onSelect={() => control(v, "edit_schedule")}><CalendarClock aria-hidden="true" className="mr-2 h-3.5 w-3.5" />{t("bulk.actions.menu.edit_schedule")}</DropdownMenuItem>}
                            {cancelable && <DropdownMenuItem className="text-red-300" onSelect={() => control(v, "cancel")}><Ban aria-hidden="true" className="mr-2 h-3.5 w-3.5" />{t("common:actions.cancel")}</DropdownMenuItem>}
                            {v.final && (
                              <>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem className="text-red-300" onSelect={() => remove(v)}><Trash2 aria-hidden="true" className="mr-2 h-3.5 w-3.5" />{t("bulk.actions.menu.remove_from_log")}</DropdownMenuItem>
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
            {t("bulk.actions.runs_page", { count: filtered.length, formatted: formatNumber(filtered.length), page, pages })}
          </span>
          <div className="flex items-center gap-1">
            {maybeMore && page === pages && (
              <Button variant="ghost" size="sm" onClick={() => setMax((m) => m + 200)}>{t("bulk.actions.load_older")}</Button>
            )}
            <button type="button" aria-label={t("bulk.actions.previous_page")} disabled={page <= 1} onClick={() => setPage((n) => Math.max(1, n - 1))} className="grid h-7 w-7 place-items-center rounded-lg border border-line-2 bg-surface-1 text-ink-2 hover:bg-surface-3 disabled:pointer-events-none disabled:opacity-40">
              <ChevronLeft aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
            <button type="button" aria-label={t("bulk.actions.next_page")} disabled={page >= pages} onClick={() => setPage((n) => Math.min(pages, n + 1))} className="grid h-7 w-7 place-items-center rounded-lg border border-line-2 bg-surface-1 text-ink-2 hover:bg-surface-3 disabled:pointer-events-none disabled:opacity-40">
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

      {statsView && <BulkStatsDialog key={statsView.id} view={statsView} accountId={accountId} onClose={() => setStatsId(null)} />}

      {editing && <EditScheduleDialog view={editing} accountId={accountId} onClose={() => setEditing(null)} />}
    </div>
  );
}

/**
 * Change the schedule of a paused action (start, batch quantity, repeat after, weekdays, window; messages may also
 * switch mode). It stays paused; Resume follows the new schedule. Contacts jobs keep their mode and batch quantity.
 */
export function EditScheduleDialog({ view, accountId, onClose }) {
  const { t } = useTranslation("contacts");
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
      toast.success(t("bulk.actions.schedule.saved"));
      onClose();
    } catch (err) {
      toast.error(err?.message || t("bulk.actions.schedule.failed"));
      setSaving(false);
    }
  };
  return (
    <FormDialog
      open
      onOpenChange={(v) => { if (!v && !saving) onClose(); }}
      title={t("bulk.actions.menu.edit_schedule")}
      description={t("bulk.actions.schedule.description", { title: view.title, remaining: formatNumber(remaining) })}
      onSubmit={save}
      submitText={t("bulk.actions.schedule.save")}
      submitting={saving}
      submitDisabled={errors.length > 0}
      size="lg"
    >
      <BulkScheduleFields value={form} onChange={setForm} timeZone={tz} recipientCount={remaining} disabled={saving} modes={contactsJob ? [form.mode] : ["now", "scheduled", "drip"]} idPrefix="edit-schedule" showNote={false} />
      {contactsJob && form.mode === "drip" && <p className="mt-3 text-[12px] text-ink-3">{t("bulk.actions.schedule.batch_fixed")}</p>}
      {errors[0] && <p role="alert" className="mt-3 text-[12px] text-red-400">{errors[0]}</p>}
    </FormDialog>
  );
}

/** Per-batch results of a drip message (BulkActionBatch records), newest batch last. */
function Batches({ view, accountId }) {
  const { items, loading } = useBulkActionBatches(accountId, view.id, view.batch?.current || 0);
  const tz = view.schedule?.tz;
  const email = view.type === "send_email";
  const { t } = useTranslation("contacts");
  if (loading || !items.length) return null;
  return (
    <section className="space-y-2">
      <h3 className="text-[13px] font-semibold text-ink">{t("bulk.actions.batches.title")} <span className="font-normal tabular-nums text-ink-3">{t("bulk.actions.batches.count", { n: items.length, total: view.batch?.total || items.length })}</span></h3>
      <div className="max-h-56 overflow-y-auto rounded-lg border border-line">
        <table className="w-full text-left text-[12px] tabular-nums">
          <thead className="sticky top-0 bg-surface-2 text-ink-3">
            <tr>
              <th scope="col" className="px-3 py-1.5 font-medium">#</th>
              <th scope="col" className="px-3 py-1.5 font-medium">{t("bulk.actions.batches.sent_at")}</th>
              <th scope="col" className="px-3 py-1.5 font-medium">{t("bulk.actions.batches.sent")}</th>
              <th scope="col" className="px-3 py-1.5 font-medium">{t("bulk.actions.batches.delivered")}</th>
              <th scope="col" className="px-3 py-1.5 font-medium">{email ? t("bulk.actions.batches.clicked") : t("bulk.actions.batches.replied")}</th>
              <th scope="col" className="px-3 py-1.5 font-medium">{t("bulk.actions.batches.failed")}</th>
              <th scope="col" className="px-3 py-1.5 font-medium">{t("bulk.actions.batches.skipped")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {items.map((b) => (
              <tr key={b.id}>
                <td className="px-3 py-1.5 text-ink">{b.n}</td>
                <td className="whitespace-nowrap px-3 py-1.5 text-ink-2">{formatInZone(Date.parse(b.started_at || b.slot_at), tz)}{!b.finished_at && <span className="ml-1 text-blue-300">{t("bulk.actions.batches.sending")}</span>}</td>
                <td className="px-3 py-1.5 text-ink">{formatNumber(b.sent || 0)}<span className="text-ink-4"> / {formatNumber(b.size || 0)}</span></td>
                <td className="px-3 py-1.5 text-emerald-300">{formatNumber(b.delivered || 0)}</td>
                <td className="px-3 py-1.5 text-blue-300">{formatNumber((email ? b.clicked : b.replied) || 0)}</td>
                <td className="px-3 py-1.5 text-red-300">{formatNumber((b.failed || 0) + (b.undelivered || 0))}</td>
                <td className="px-3 py-1.5 text-amber-300">{formatNumber(b.skipped || 0)}</td>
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

/** Saved import modes and edited fields -> contacts:bulk.actions.params.modes.<mode> / .fields.<field> */
const IMPORT_MODE_KEYS = new Set(["create", "create_update", "update", "create_all"]);
const FIELD_KEYS = new Set(["company", "assigned_to", "dnd"]);

function ParamRows({ view }) {
  const { t } = useTranslation("contacts");
  const p = view.params || {};
  const raw = view.raw || {};
  const rows = [];
  const L = (k) => t(`bulk.actions.params.${k}`);
  if (view.fileName) rows.push([L("file"), view.fileName]);
  if (p.mode && (view.type === "contacts_import" || view.type === "hubspot_import")) rows.push([L("mode"), IMPORT_MODE_KEYS.has(p.mode) ? t(`bulk.actions.params.modes.${p.mode}`) : p.mode]);
  if (Array.isArray(p.tags) && p.tags.length) rows.push([L("tags"), p.tags.join(", ")]);
  if (p.field) rows.push([L("field"), t("bulk.actions.params.field_value", {
    field: FIELD_KEYS.has(p.field) ? t(`bulk.actions.params.fields.${p.field}`) : p.field,
    value: p.field === "dnd" ? (p.value ? t("bulk.actions.params.on") : t("bulk.actions.params.off")) : p.value_label || p.value || t("bulk.actions.params.none"),
  })]);
  if (p.workflowName || p.automationId) rows.push([L("workflow"), p.workflowName || p.automationId]);
  if (p.smart_list) rows.push([L("smart_list"), p.smart_list]);
  if (view.details) rows.push([L("details"), view.details]);
  if (raw.pipeline_name) rows.push([L("pipeline"), raw.pipeline_name]);
  if (view.schedule) rows.push([L("mode"), describeSchedule(view.schedule)]);
  else if (isMessaging(view)) rows.push([L("delivery"), describeDelivery(raw)]);
  if (view.schedule?.dlt_window) rows.push([L("dlt_hours"), L("dlt_hours_value")]);
  if (isMessaging(view)) {
    if (raw.content?.from_number) rows.push([L("from"), raw.content.from_number]);
    if (raw.content?.sender_header) rows.push([L("sender_header"), t("bulk.actions.params.sender_header_value", { header: raw.content.sender_header })]);
    if (raw.content?.subject) rows.push([L("subject"), raw.content.subject]);
    if (Array.isArray(raw.content?.attachments) && raw.content.attachments.length) rows.push([L("files"), raw.content.attachments.map((a) => a.name).join(", ")]);
  }
  if (view.consent) rows.push([L("consent"), view.consent.at ? t("bulk.actions.params.consent_value_at", { by: view.consent.by, at: when(view.consent.at) }) : t("bulk.actions.params.consent_value", { by: view.consent.by })]);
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
  const { t } = useTranslation("contacts");
  const [rows, setRows] = useState(null);
  const [filter, setFilter] = useState("all");
  // the server filters (every recipient, not only the first 500), pages of 500 and counts per status
  const [page, setPage] = useState({ next: null, counts: null, loadingMore: false });
  const done = view.stats?.processed;
  const job = useMemo(() => ({ id: view.id, type: view.type }), [view.id, view.type]);
  useEffect(() => {
    let alive = true;
    // the job's recipient rows (bulk email: server/src/email/routes.js; SMS / WhatsApp: server/src/conversations/bulk.js)
    listBulkRecipients(accountId, job, { status: filter === "all" ? "" : filter })
      .then((r) => { if (alive) { setRows(r.recipients || []); setPage({ next: r.next || null, counts: r.counts || null, loadingMore: false }); } })
      .catch(() => { if (alive) setRows([]); });
    return () => { alive = false; };
  }, [accountId, job, filter, done]);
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
  const list = rows || [];
  const filters = ["all", "sent", "failed", "skipped", "pending"];
  const countOf = (f) => (page.counts ? (f === "all" ? page.counts.total : page.counts[f]) : null);
  const download = () => {
    const lines = [["Contact", "Phone", "Email", "Status", "Delivery", "Opened", "Clicked", "Replied", "Reason"]];
    for (const r of rows || []) lines.push([r.contact_name || "", r.phone || "", r.email || "", r.status || "", r.delivery_status || (r.delivered ? "delivered" : ""), r.opened ? "yes" : "", r.clicked ? "yes" : "", r.replied ? "yes" : "", r.error || ""]);
    downloadCsvFile(lines.map((l) => l.map((c) => (/[",\n]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : c)).join(",")).join("\n"), csvFileName(view, "recipients"));
  };
  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[13px] font-semibold text-ink">{t("bulk.actions.recipients.title")}</h3>
        <div className="flex items-center gap-1">
          {filters.map((f) => (
            <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)} className={cn("rounded-md px-2 py-0.5 text-[11.5px] capitalize", filter === f ? "bg-surface-4 text-ink" : "text-ink-3 hover:bg-surface-3")}>
              {t(`bulk.actions.recipients.filters.${f}`)}{countOf(f) !== null && countOf(f) !== undefined ? <span className="ml-1 tabular-nums text-ink-4">{formatNumber(Number(countOf(f)))}</span> : null}
            </button>
          ))}
          <Button variant="ghost" size="sm" onClick={download} disabled={!rows?.length}><Download aria-hidden="true" className="!h-3.5 !w-3.5" /> CSV</Button>
        </div>
      </div>
      <div className="max-h-56 overflow-y-auto rounded-lg border border-line">
        {rows === null ? (
          <SkeletonList rows={4} avatar={false} dense label={t("bulk.actions.recipients.loading")} />
        ) : list.length === 0 ? (
          <p className="p-4 text-center text-[12.5px] text-ink-3">{t("bulk.actions.recipients.none")}</p>
        ) : (
          <table className="w-full text-left text-[12px]">
            <tbody className="divide-y divide-line">
              {list.map((r) => (
                <tr key={r.id}>
                  <td className="px-3 py-1.5 text-ink">{r.contact_name || "—"}<span className="block text-[11px] text-ink-3">{r.phone || r.email || ""}</span></td>
                  <td className="px-3 py-1.5 capitalize text-ink-2">{r.delivery_status || r.status}{r.replied ? t("bulk.actions.recipients.replied") : r.clicked ? t("bulk.actions.recipients.clicked") : r.opened ? t("bulk.actions.recipients.opened") : ""}</td>
                  <td className="px-3 py-1.5 text-[11.5px] text-ink-3">{r.reason || r.error || ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {page.next && (
        <Button variant="ghost" size="sm" onClick={loadMore} disabled={page.loadingMore}>{page.loadingMore ? t("common:status.loading") : t("bulk.actions.recipients.more")}</Button>
      )}
    </section>
  );
}

/** A finished (or paused) bulk message on the VPS with failed recipients can send those again (GoHighLevel "Retry failed"). */
const canRetryFailed = (view, accountId) => Boolean(accountId) && isPgJobId(view.id) && isMessaging(view)
  && ["completed_with_errors", "failed", "paused"].includes(view.status) && Number(view.stats?.failed) > 0;

/** Everything about one run: counters, progress, timing, who, inputs, problems, recipients, audit-log entries. */
/**
 * "Undelivered by reason": the job's failed + undelivered texts by provider error code (server bulkErrorCodes.js),
 * with a plain-language meaning, count and share. A code opens its numbers (100 a page) with a CSV of all of them.
 */
function UndeliveredByReason({ view, accountId }) {
  const { t } = useTranslation("contacts");
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [open, setOpen] = useState(undefined); // the code whose numbers are listed (null = no code), undefined = none
  const [list, setList] = useState({ rows: [], next: null, loading: false });
  const [downloading, setDownloading] = useState(false);
  const problems = Number(view.stats?.failed || 0) + Number(view.stats?.undelivered || 0);
  useEffect(() => {
    let live = true;
    bulkErrorCodes(accountId, view.id).then((d) => live && (setData(d), setError(null)), (e) => live && setError(e));
    return () => { live = false; };
  }, [accountId, view.id, problems]);
  const load = async (code, after = "") => {
    setList((l) => ({ ...(after ? l : { rows: [], next: null }), loading: true }));
    try {
      const page = await bulkErrorCodeRecipients(accountId, view.id, code, after);
      setList((l) => ({ rows: after ? [...l.rows, ...page.recipients] : page.recipients, next: page.next, loading: false }));
    } catch (err) {
      setList((l) => ({ ...l, loading: false }));
      toast.error(err?.message || t("bulk.actions.did_not_work"));
    }
  };
  const pick = (code) => {
    if (open === code) { setOpen(undefined); return; }
    setOpen(code);
    load(code);
  };
  const csv = async (code) => {
    setDownloading(true);
    try {
      saveBlob(await downloadBulkErrorCodeCsv(accountId, view.id, code), `undelivered-${code || "no-code"}.csv`);
    } catch (err) {
      toast.error(err?.message || t("bulk.actions.drawer.download_failed"));
    } finally {
      setDownloading(false);
    }
  };
  if (error) return <p className="text-[12.5px] text-red-300">{t("bulk.actions.reasons.load_failed")}</p>;
  if (!data) return (
    <section className="space-y-2">
      <h3 className="text-[13px] font-semibold text-ink">{t("bulk.actions.reasons.title")}</h3>
      <SkeletonTable rows={2} cols={3} label={t("bulk.actions.reasons.loading")} className="overflow-hidden rounded-lg border border-line" />
    </section>
  );
  return (
    <section className="space-y-2" aria-label={t("bulk.actions.reasons.title")}>
      <h3 className="text-[13px] font-semibold text-ink">{t("bulk.actions.reasons.title")} {data.problems > 0 && <span className="font-normal tabular-nums text-ink-3">({formatNumber(data.problems)})</span>}</h3>
      {data.codes.length === 0 ? (
        <p className="text-[12.5px] text-ink-3">{t("bulk.actions.reasons.none")}</p>
      ) : (
        <div className="overflow-hidden rounded-lg border border-line">
          <table className="w-full border-collapse text-left text-[12.5px]">
            <thead>
              <tr className="border-b border-line text-[11.5px] text-ink-3">
                <th scope="col" className="px-3 py-1.5 font-medium">{t("bulk.actions.reasons.code")}</th>
                <th scope="col" className="px-3 py-1.5 font-medium">{t("bulk.actions.reasons.meaning")}</th>
                <th scope="col" className="px-3 py-1.5 text-right font-medium">{t("bulk.actions.reasons.count")}</th>
                <th scope="col" className="px-3 py-1.5 text-right font-medium" title={t("bulk.actions.reasons.pct_hint")}>%</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {data.codes.map((c) => (
                <tr key={c.code ?? "none"} className={cn(open === c.code && "bg-surface-2")}>
                  <td className="px-3 py-1.5">
                    <button type="button" className="font-mono tabular-nums text-blue-300 underline-offset-2 hover:underline" aria-expanded={open === c.code} onClick={() => pick(c.code)}>
                      {c.code ?? "—"}
                    </button>
                  </td>
                  <td className="px-3 py-1.5 text-ink-2">{smsErrorText(c.code)}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums text-ink">{formatNumber(c.count)}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums text-ink-2">{formatNumber(c.pct, { maximumFractionDigits: 1 })}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open !== undefined && (
        <div className="space-y-2 rounded-lg border border-line p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[12.5px] font-medium text-ink">{t("bulk.actions.reasons.numbers_for", { code: open ?? "—", meaning: smsErrorText(open) })}</p>
            <Button variant="ghost" size="sm" disabled={downloading} onClick={() => csv(open)}>
              {downloading ? <Loader2 aria-hidden="true" className="!h-3.5 !w-3.5 animate-spin" /> : <Download aria-hidden="true" className="!h-3.5 !w-3.5" />} {t("bulk.actions.drawer.download_csv")}
            </Button>
          </div>
          <table className="w-full border-collapse text-left text-[12.5px]">
            <thead><tr className="text-[11.5px] text-ink-3"><th scope="col" className="py-1 font-medium">{t("bulk.actions.reasons.name")}</th><th scope="col" className="py-1 font-medium">{t("bulk.actions.reasons.phone")}</th><th scope="col" className="py-1 font-medium">{t("bulk.actions.reasons.time", { tz: TZ })}</th></tr></thead>
            <tbody className="divide-y divide-line">
              {list.loading && !list.rows.length ? <SkeletonTableRows rows={3} cols={3} label={t("bulk.actions.reasons.loading")} /> : null}
              {list.rows.map((r) => (
                <tr key={r.id}><td className="py-1 text-ink">{r.contact_name || "—"}</td><td className="py-1 tabular-nums text-ink-2">{r.phone || "—"}</td><td className="py-1 tabular-nums text-ink-3">{when(Date.parse(r.at || r.sent_at || ""))}</td></tr>
              ))}
            </tbody>
          </table>
          {list.loading && list.rows.length > 0 && <p className="text-[12px] text-ink-3">{t("bulk.actions.reasons.loading")}</p>}
          {list.next && !list.loading && <Button variant="outline" size="sm" onClick={() => load(open, list.next)}>{t("bulk.actions.reasons.load_more")}</Button>}
        </div>
      )}
    </section>
  );
}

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
  const { t } = useTranslation("contacts");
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
          {view.createdBy.email && view.createdBy.email !== view.createdBy.name
            ? t("bulk.actions.drawer.run_by_email", { name: view.createdBy.name, email: view.createdBy.email, when: when(view.createdAt), tz: TZ })
            : t("bulk.actions.drawer.run_by", { name: view.createdBy.name, when: when(view.createdAt), tz: TZ })}
        </SheetDescription>
      </div>

      <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
        <section className="space-y-2">
          <div className="flex items-center justify-between text-[12.5px]">
            <span className="text-ink-2">{view.running ? t("bulk.actions.drawer.processed", { done: formatNumber(p.done), total: formatNumber(view.total), noun: view.noun }) : summaryLine(view) || t("bulk.actions.drawer.finished")}</span>
            <span className="font-medium tabular-nums text-ink">{p.percent}%</span>
          </div>
          <BulkProgressBar view={view} />
          {scheduleLine(view) && <p className={cn("text-[12px] tabular-nums", view.pausedReason === "wallet" ? "text-amber-300" : "text-blue-300")}>{scheduleLine(view)}</p>}
          {/* A finished server export (VPS): its CSV can be downloaded again for 7 days. */}
          {accountId && view.raw?.type === "contacts_export" && ["completed", "completed_with_errors"].includes(view.status) && (
            <div className="pt-1">
              <Button
                variant="outline"
                size="sm"
                onClick={() => pgDownloadExport(accountId, view.id)
                  .then((blob) => saveBlob(blob, view.raw?.params?.file_name || "contacts.csv"))
                  .catch((err) => toast.error(err?.status === 410 ? t("bulk.actions.drawer.export_expired") : err?.message || t("bulk.actions.drawer.download_failed")))}
              >
                <Download aria-hidden="true" /> {t("bulk.actions.drawer.download_csv")}
              </Button>
            </div>
          )}
          {(view.running || view.cancelRequested) && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {canPause(view.raw) && <Button variant="outline" size="sm" disabled={busy} onClick={() => onControl(view, "pause")}><Pause aria-hidden="true" /> {t("bulk.actions.menu.pause")}</Button>}
              {canResume(view.raw) && <Button variant="outline" size="sm" disabled={busy} onClick={() => onControl(view, "resume")}><Play aria-hidden="true" /> {t("bulk.actions.menu.resume")}</Button>}
              {canEditSchedule(view.raw) && <Button variant="outline" size="sm" disabled={busy} onClick={() => onControl(view, "edit_schedule")}><CalendarClock aria-hidden="true" /> {t("bulk.actions.menu.edit_schedule")}</Button>}
              {canRunNow(view.raw) && view.status !== "paused" && <Button variant="ghost" size="sm" disabled={busy} onClick={() => onControl(view, "run_now")}><Play aria-hidden="true" /> {t("bulk.actions.menu.run_now")}</Button>}
              {cancelable && <Button variant="outline" size="sm" disabled={busy} className="text-red-300" onClick={() => onControl(view, "cancel")}><Ban aria-hidden="true" /> {t("common:actions.cancel")}</Button>}
              {view.cancelRequested && <span className="text-[12px] text-amber-300">{t("bulk.actions.stopping")}</span>}
              {view.runner === "browser" && !cancelable && !view.cancelRequested && <span className="text-[12px] text-ink-3">{t("bulk.actions.drawer.browser_run")}</span>}
            </div>
          )}
        </section>

        <section className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {tiles.map((tile) => (
            <div key={tile.key} className={cn("rounded-lg border px-3 py-2", TONE[tile.tone] || TONE.neutral)}>
              <p className="text-[11px] font-medium opacity-80">{tile.label}</p>
              <p className="mt-0.5 text-[20px] font-semibold tabular-nums">{formatNumber(Number(tile.value || 0))}</p>
              {tile.base && (
                <p className="text-[11px] tabular-nums opacity-80" title={t("bulk.actions.reasons.pct_tooltip", { label: tile.label, base: tile.baseLabel })}>
                  {tile.pct === null ? "–" : `${formatNumber(tile.pct, { maximumFractionDigits: 1 })}%`} <span className="opacity-70">{tile.baseLabel}</span>
                </p>
              )}
            </div>
          ))}
        </section>

        {accountId && isPgJobId(view.id) && (view.raw?.type === "send_sms" || view.raw?.type === "send_whatsapp") && <UndeliveredByReason view={view} accountId={accountId} />}

        <section>
          <dl className="grid grid-cols-2 gap-3 text-[12.5px]">
            <div><dt className="text-ink-3">{t("bulk.actions.drawer.created")}</dt><dd className="tabular-nums text-ink">{when(view.createdAt)}</dd></div>
            <div><dt className="text-ink-3">{t("bulk.actions.drawer.started")}</dt><dd className="tabular-nums text-ink">{view.status === "scheduled" ? (view.nextRunAt ? t("bulk.actions.drawer.not_yet_starts", { when: formatInZone(view.nextRunAt, view.schedule?.tz) }) : t("bulk.actions.drawer.not_yet")) : when(view.startedAt)}</dd></div>
            {view.running && view.mode === "drip" && view.nextRunAt && view.status !== "scheduled" && (
              <div className="col-span-2"><dt className="text-ink-3">{t("bulk.actions.drawer.next_batch_at")}</dt><dd className="tabular-nums text-ink">{view.status === "paused" ? t("bulk.actions.drawer.paused") : formatInZone(view.nextRunAt, view.schedule?.tz)}{view.batch?.total ? t("bulk.actions.drawer.batch_n_of", { n: Math.min(view.batch.total, view.batch.current + (view.batch.open ? 0 : 1)), total: view.batch.total }) : ""}</dd></div>
            )}
            <div><dt className="text-ink-3">{t("bulk.actions.drawer.finished")}</dt><dd className="tabular-nums text-ink">{view.completedAt ? when(view.completedAt) : "—"}</dd></div>
            <div><dt className="text-ink-3">{view.running ? t("bulk.actions.drawer.running_for") : t("bulk.actions.drawer.took")}</dt><dd className="tabular-nums text-ink">{view.status === "scheduled" ? "—" : formatDuration(elapsed)}</dd></div>
          </dl>
        </section>

        <ParamRows view={view} />

        {canRetryFailed(view, accountId) && (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" disabled={busy} onClick={() => onControl(view, "retry_failed")}><RotateCcw aria-hidden="true" /> {t("bulk.actions.retry_failed")}</Button>
            <span className="text-[12px] text-ink-3">{view.raw?.params?.retries
              ? t("bulk.actions.drawer.failed_retried", { n: formatNumber(Number(view.stats?.failed || 0)), retries: view.raw.params.retries })
              : t("bulk.actions.drawer.failed_n", { n: formatNumber(Number(view.stats?.failed || 0)) })}</span>
          </div>
        )}

        {view.lastError && (
          <p role="alert" className="rounded-lg border border-red-500/30 bg-red-500/5 px-3 py-2 text-[12.5px] text-red-300">{view.lastError}</p>
        )}

        <section className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[13px] font-semibold text-ink">
              {t("bulk.actions.drawer.problems")} {view.errorCount > 0 && <span className="font-normal tabular-nums text-ink-3">({formatNumber(view.errorCount)})</span>}
            </h3>
            {view.errors.length > 0 && (
              <Button variant="ghost" size="sm" onClick={() => onDownload(view)}><Download aria-hidden="true" className="!h-3.5 !w-3.5" /> {t("bulk.actions.drawer.download_csv")}</Button>
            )}
          </div>
          {view.errors.length === 0 ? (
            <p className="text-[12.5px] text-ink-3">{view.legacy ? t("bulk.actions.drawer.legacy_problems") : t("bulk.actions.drawer.no_problems")}</p>
          ) : (
            <>
              <div className="max-h-64 overflow-y-auto rounded-lg border border-line">
                <table className="w-full text-left text-[12px]">
                  <thead className="sticky top-0 bg-surface-2 text-ink-3">
                    <tr>
                      <th scope="col" className="px-3 py-1.5 font-medium">{view.type.endsWith("_import") ? t("bulk.actions.drawer.row") : t("bulk.actions.drawer.contact")}</th>
                      <th scope="col" className="px-3 py-1.5 font-medium">{t("bulk.actions.drawer.reason")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {problems.map((e, i) => (
                      <tr key={i}>
                        <td className="whitespace-nowrap px-3 py-1.5 align-top text-ink">
                          {e.row ? t("bulk.actions.drawer.row_n", { n: e.row }) : e.label || e.contact_id || "—"}
                          {e.row && e.label ? <span className="block text-[11px] text-ink-3">{e.label}</span> : null}
                        </td>
                        <td className={cn("px-3 py-1.5", e.outcome === "skipped" ? "text-amber-300" : e.outcome === "warning" ? "text-yellow-200" : "text-red-300")}>
                          {e.outcome === "warning" && <span className="mr-1.5 rounded bg-surface-3 px-1 py-px text-[10.5px] font-medium text-ink-2">{t("bulk.actions.drawer.value_left_out")}</span>}
                          {e.reason}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {view.errorCount > view.errors.length && (
                <p className="text-[11.5px] text-ink-3">{t("bulk.actions.drawer.showing_first", { n: view.errors.length, total: formatNumber(view.errorCount) })}</p>
              )}
            </>
          )}
        </section>

        {isMessaging(view) && view.mode === "drip" && view.schedule && <Batches view={view} accountId={accountId} />}
        {isMessaging(view) && !view.legacy && <Recipients view={view} accountId={accountId} />}
        {isMessaging(view) && view.raw.content?.message && (
          <section className="space-y-1">
            <h3 className="text-[13px] font-semibold text-ink">{t("bulk.actions.drawer.message")}</h3>
            <p className="whitespace-pre-wrap rounded-lg border border-line bg-surface-2 p-3 text-[12.5px] text-ink">{view.raw.content.message}</p>
          </section>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-5 py-3">
        <div className="flex flex-wrap items-center gap-2">
          {view.legacy ? (
            <span className="text-[11.5px] text-ink-4">{t("bulk.actions.drawer.legacy_audit")}</span>
          ) : (
            <Button variant="outline" size="sm" onClick={() => onAudit(view)}>
              <ScrollText aria-hidden="true" /> {t("bulk.actions.drawer.view_audit")} <ExternalLink aria-hidden="true" className="!h-3 !w-3 opacity-70" />
            </Button>
          )}
          {/* Undo a whole bulk delete: its contacts wait in the Recycle Bin for 30 days. */}
          {accountId && canUndoBulkDelete(view) && (
            <Button asChild size="sm">
              <Link to={recycleBinPath(accountId, view.id)}><RotateCcw aria-hidden="true" /> {t("bulk.actions.drawer.restore_deleted")}</Link>
            </Button>
          )}
        </div>
        <span className="font-mono text-[11px] text-ink-4" title={t("bulk.actions.drawer.reference")}>{view.id}</span>
      </div>
    </>
  );
}
