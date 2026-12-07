import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  Mic, Voicemail, PhoneIncoming, PhoneOutgoing, Trash2, Settings2, Loader2, ChevronDown, ChevronUp, X, User, Clock,
  ListMusic, Download, RotateCw, Timer, Lock, Gauge,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { formatDateTime, formatNumber } from "@/i18n/format";
import { useAuth } from "@/lib/AuthContext";
import { getScopedUser } from "@/lib/permissions";
import { listAssignees } from "@/lib/crmApi";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import AccessWall from "@/components/access/AccessWall";
import LockedButton from "@/components/access/LockedButton";
import { confirmAction } from "@/components/app/confirm";
import {
  Page, PageHeader, PageTabs, Section, Segmented, StatCard, StatGrid, EmptyState, Toolbar, SearchInput, NativeSelect,
  StatusPill, fieldClass,
} from "@/components/app/kit";
import RecordingDetails from "@/components/recordings/RecordingDetails";
import RecordingSettingsPanel from "@/components/recordings/RecordingSettingsPanel";
import {
  canAccessRecordings, canManageRecordings, subscribeFirstPage, fetchRecordingsPage, fetchAllRecordings,
  fetchRecordingStats, getRecording, deleteRecordings, loadRecordingContext, formatDuration,
} from "@/lib/recordingService";
import {
  RANGE_VALUES, EXPORT_MAX_ROWS, parseRecordingParams, writeRecordingParams, filtersFromParams, matchesText,
  mergeRecordings, carryOverflow, summarizeRows, retentionDaysLeft, isDeletable, deleteInBatches, recordingsToCsv,
  exportFileName, triggerKey, agentLabel, isValidTimeZone,
} from "@/components/recordings/recordingsQuery";

const PAGE_SIZE = 25;
const EMPTY_MORE = { items: [], cursor: null, hasMore: false, loaded: false };
function formatWhen(iso, timeZone) {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return "—";
  const opts = { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" };
  if (d.getFullYear() !== new Date().getFullYear()) opts.year = "numeric";
  if (isValidTimeZone(timeZone)) opts.timeZone = timeZone;
  return formatDateTime(d, opts) || "—";
}

/** yyyy-mm-dd for today + offset days (local). */
function dateInput(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function downloadCsv(text, fileName) {
  const blob = new Blob(["\uFEFF", text], { type: "text/csv;charset=utf-8" }); // BOM so Excel reads UTF-8
  const href = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = href;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 2000);
}

/** The page.load_errors key for a failed listener. */
function loadErrorKey(err) {
  if (err?.code === "permission-denied") return "denied";
  if (err?.code === "unavailable") return "unavailable";
  return "failed";
}

function durationText(r, t) {
  if (r.status === "completed" || r.status === undefined) return formatDuration(r.duration_seconds);
  if (r.status === "failed") return t("labels.status.failed");
  if (r.status === "absent") return t("labels.status.absent");
  return "…";
}

function RecordingRow({ r, open, isAdmin, checked, onCheck, onToggle, onDelete, onHoldChange, accountId, timeZone, agentName, retentionDays }) {
  const { t } = useTranslation("recordings");
  const isVm = r.kind === "voicemail";
  const DirIcon = isVm ? Voicemail : r.direction === "inbound" ? PhoneIncoming : PhoneOutgoing;
  const number = r.direction === "inbound" ? r.from_number : r.to_number;
  const name = r.contact_name || number || t("page.row.unknown_contact");
  const held = r.legal_hold === true;
  const daysLeft = retentionDaysLeft(r, retentionDays);
  const badge = daysLeft === null || daysLeft > 7 ? null
    : daysLeft === 0 ? t("labels.retention.deletes_today") : t("labels.retention.deletes_in_short", { days: daysLeft });
  const agent = agentLabel(r, agentName);
  const detailsId = `rec-details-${r.id}`;
  return (
    <li className={cn("transition-colors", open ? "bg-surface-2" : "hover:bg-surface-2")}>
      <div className="flex items-center gap-3 px-5 py-2.5">
        {isAdmin && (
          <input
            type="checkbox"
            checked={checked}
            disabled={held}
            onChange={onCheck}
            aria-label={held ? t("page.row.select_held", { name }) : t("page.row.select", { name })}
            title={held ? t("page.row.on_hold_title") : undefined}
            className="h-4 w-4 shrink-0 cursor-pointer rounded accent-[#2563eb] disabled:cursor-not-allowed disabled:opacity-40"
          />
        )}
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          aria-controls={open ? detailsId : undefined}
          className="flex min-w-0 flex-1 items-center gap-3 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
        >
          <DirIcon aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-4" />
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate text-[13.5px] font-medium text-ink">{name}</span>
              {held && <StatusPill tone="blue" dot={false} className="shrink-0">{t("page.row.on_hold")}</StatusPill>}
              {badge && <StatusPill tone="amber" dot={false} className="shrink-0">{badge}</StatusPill>}
            </span>
            <span className="block truncate text-[12px] text-ink-3">
              {number && r.contact_name ? `${number} · ` : ""}{formatWhen(r.created_date, timeZone)}
            </span>
          </span>
          <span className="hidden shrink-0 flex-col items-end gap-0.5 sm:flex">
            <span className="text-[12px] text-ink-3">{t(`labels.trigger.${triggerKey(r)}`)}</span>
            {agent && (
              <span className="flex items-center gap-1 text-[11.5px] text-ink-4">
                <User aria-hidden="true" className="h-3 w-3" />
                {agent}
              </span>
            )}
          </span>
          <span className="w-16 shrink-0 text-right text-[13px] tabular-nums text-ink-2">{durationText(r, t)}</span>
          {open
            ? <ChevronUp aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-4" />
            : <ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-4" />}
        </button>
        {isAdmin && (held ? (
          <span className="grid h-8 w-8 shrink-0 place-items-center text-ink-4" title={t("page.row.on_hold_title")}>
            <Lock aria-hidden="true" className="h-3.5 w-3.5" />
            <span className="sr-only">{t("page.row.on_hold_sr")}</span>
          </span>
        ) : (
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 shrink-0 hover:text-red-300"
            onClick={onDelete}
            title={t("page.row.delete_title")}
            aria-label={t("page.row.delete_label", { name })}
          >
            <Trash2 aria-hidden="true" />
          </Button>
        ))}
      </div>
      {open && (
        <div className="px-5 pb-4 sm:pl-12">
          <RecordingDetails
            id={detailsId}
            recording={r}
            accountId={accountId}
            timeZone={timeZone}
            agentName={agentName}
            retentionDays={retentionDays}
            canManage={isAdmin}
            onHoldChange={onHoldChange}
          />
        </div>
      )}
    </li>
  );
}

export default function AccountRecordings() {
  const { t } = useTranslation("recordings");
  const { accountId, recordingId: routeRecordingId } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const params = useMemo(() => parseRecordingParams(searchParams), [searchParams]);
  const { user } = useAuth();
  // Same scoped role / permissions the sidebar uses (subaccount_access[accountId] wins over the global profile).
  const scopedUser = useMemo(() => getScopedUser(user, accountId), [user, accountId]);
  const allowed = canAccessRecordings(scopedUser);
  const isAdmin = canManageRecordings(scopedUser);
  const agentHintId = useId();

  const tab = isAdmin && params.tab === "settings" ? "settings" : "recordings";
  const openId = params.id || routeRecordingId || "";

  // ---- URL state -> filters ----
  const { text: textQuery, ...queryFilters } = useMemo(() => filtersFromParams(params), [params]);
  const filterKey = JSON.stringify(queryFilters);
  const filters = useMemo(() => ({ accountId, pageSize: PAGE_SIZE, ...JSON.parse(filterKey) }), [accountId, filterKey]);
  const filtersActive = Boolean(
    params.q || params.kind !== "all" || params.dir !== "all" || params.range !== "all" || params.agent || params.contact
  );

  const setParams = useCallback(
    (patch) => setSearchParams((cur) => writeRecordingParams(cur, patch), { replace: true }),
    [setSearchParams]
  );

  const openRecording = useCallback((id) => {
    const next = writeRecordingParams(searchParams, { id: id || "" });
    if (routeRecordingId) {
      const search = next.toString();
      navigate({ pathname: `/account/${accountId}/recordings`, search: search ? `?${search}` : "" }, { replace: true });
    } else {
      setSearchParams(next, { replace: true });
    }
  }, [searchParams, routeRecordingId, accountId, navigate, setSearchParams]);

  // search box: typed text is debounced into ?q=
  const [searchText, setSearchText] = useState(params.q);
  const pushedQ = useRef(params.q);
  useEffect(() => {
    if (params.q === pushedQ.current) return;
    pushedQ.current = params.q; // changed from outside (back button, link)
    setSearchText(params.q);
  }, [params.q]);
  useEffect(() => {
    const next = searchText.trim().slice(0, 100);
    if (next === pushedQ.current) return undefined;
    const timer = setTimeout(() => {
      pushedQ.current = next;
      setParams({ q: next });
    }, 300);
    return () => clearTimeout(timer);
  }, [searchText, setParams]);

  // ---- Sub-account context (retention, time zone, name) and team list ----
  const [ctx, setCtx] = useState(null);
  useEffect(() => {
    if (!allowed || !accountId) return undefined;
    let cancelled = false;
    setCtx(null);
    loadRecordingContext(accountId)
      .then((c) => !cancelled && setCtx(c))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [accountId, allowed]);
  const timeZone = ctx?.timeZone || "";
  const retentionDays = ctx?.settings?.retentionDays || 0;

  const [agents, setAgents] = useState([]);
  useEffect(() => {
    if (!allowed || !accountId) return undefined;
    let cancelled = false;
    listAssignees(accountId)
      .then((list) => !cancelled && setAgents(Array.isArray(list) ? list : []))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [accountId, allowed]);
  const agentById = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);
  const agentName = useCallback((uid) => {
    const a = agentById.get(uid);
    return a ? a.email || a.name || "" : "";
  }, [agentById]);

  // ---- Recordings: live first page + "Load more" pages ----
  const [page1, setPage1] = useState(null); // null = loading
  const [more, setMore] = useState(EMPTY_MORE);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [reloadNonce, setReloadNonce] = useState(0);
  const [statsNonce, setStatsNonce] = useState(0);
  const [removedIds, setRemovedIds] = useState(() => new Set());
  // Legal hold changes made on this page: rows loaded with "Load more" are not live, so they are patched here.
  const [holdPatches, setHoldPatches] = useState(() => new Map());
  const onHoldChange = useCallback((recId, patch) => setHoldPatches((prev) => new Map(prev).set(recId, patch)), []);
  const page1Ref = useRef(null);
  const moreLoadedRef = useRef(false);
  const queryToken = useRef(0);

  useEffect(() => {
    if (!allowed || !accountId) return undefined;
    queryToken.current += 1;
    page1Ref.current = null;
    moreLoadedRef.current = false;
    setPage1(null);
    setMore(EMPTY_MORE);
    setLoadingMore(false);
    setError("");
    return subscribeFirstPage(
      filters,
      (res) => {
        const prev = page1Ref.current;
        page1Ref.current = res;
        if (prev && moreLoadedRef.current) {
          const carried = carryOverflow(prev.items, res.items, res.hasMore);
          if (carried.length) setMore((m) => ({ ...m, items: mergeRecordings(carried, m.items) }));
        }
        // a new newest recording changes the totals
        if (prev && prev.items[0]?.id !== res.items[0]?.id) setStatsNonce((n) => n + 1);
        setError("");
        setPage1(res);
      },
      (err) => {
        console.error("Recordings listener failed:", err);
        setError(loadErrorKey(err));
        setPage1((p) => p || { items: [], cursor: null, hasMore: false, degraded: false });
      }
    );
  }, [allowed, filters, reloadNonce]);

  const rows = useMemo(() => {
    if (!page1) return null;
    const merged = more.loaded ? mergeRecordings(page1.items, more.items) : page1.items;
    const kept = removedIds.size ? merged.filter((r) => !removedIds.has(r.id)) : merged;
    return holdPatches.size ? kept.map((r) => (holdPatches.has(r.id) ? { ...r, ...holdPatches.get(r.id) } : r)) : kept;
  }, [page1, more, removedIds, holdPatches]);
  const visibleRows = useMemo(() => (rows ? rows.filter((r) => matchesText(r, textQuery)) : null), [rows, textQuery]);
  const hasMore = page1 ? (more.loaded ? more.hasMore : page1.hasMore) : false;
  const degraded = Boolean(page1?.degraded);

  const loadMore = async () => {
    if (!page1 || loadingMore) return;
    const cursor = more.loaded ? more.cursor : page1.cursor;
    if (!cursor) return;
    const token = queryToken.current;
    setLoadingMore(true);
    try {
      const res = await fetchRecordingsPage({ ...filters, cursor, degraded });
      if (token !== queryToken.current) return;
      moreLoadedRef.current = true;
      setMore((m) => ({ items: mergeRecordings(m.items, res.items), cursor: res.cursor || cursor, hasMore: res.hasMore, loaded: true }));
    } catch (err) {
      if (token === queryToken.current) toast.error(err?.message || t("page.list.load_more_failed"));
    } finally {
      if (token === queryToken.current) setLoadingMore(false);
    }
  };

  // ---- Totals for the current filters (server aggregates; loaded rows as a fallback) ----
  const [serverStats, setServerStats] = useState(null); // { key, data }
  const statsFilters = useMemo(() => ({ ...filters, degraded }), [filters, degraded]);
  useEffect(() => {
    if (!allowed || !accountId) return undefined;
    let cancelled = false;
    const key = JSON.stringify(statsFilters);
    fetchRecordingStats(statsFilters)
      .then((data) => !cancelled && setServerStats({ key, data }))
      .catch((err) => {
        console.warn("Recording totals unavailable, using loaded rows:", err?.message);
        if (!cancelled) setServerStats({ key, data: null });
      });
    return () => {
      cancelled = true;
    };
  }, [allowed, accountId, statsFilters, statsNonce]);

  const localStats = useMemo(() => summarizeRows(rows || []), [rows]);
  const statsKey = JSON.stringify(statsFilters);
  const server = serverStats && serverStats.key === statsKey ? serverStats.data : null;
  const statsSettled = Boolean(serverStats && serverStats.key === statsKey);
  const allLoaded = Boolean(page1) && !hasMore;
  const stats = server
    ? { ...server, voicemails: server.voicemails ?? (allLoaded ? localStats.voicemails : null) }
    : rows && statsSettled ? localStats : null;
  const statsPartial = Boolean(stats) && !server && !allLoaded;

  // ---- Deep link: a recording that isn't in the loaded list ----
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const [linked, setLinked] = useState({ id: "", rec: null, status: "idle" });
  useEffect(() => {
    if (!openId || !allowed || !accountId) return undefined;
    if (rowsRef.current?.some((r) => r.id === openId)) return undefined;
    let cancelled = false;
    setLinked({ id: openId, rec: null, status: "loading" });
    getRecording(accountId, openId)
      .then((rec) => !cancelled && setLinked({ id: openId, rec, status: rec ? "ready" : "missing" }))
      .catch((err) => {
        if (cancelled) return;
        setLinked({ id: openId, rec: null, status: err?.code === "permission-denied" ? "missing" : "error" });
      });
    return () => {
      cancelled = true;
    };
  }, [openId, accountId, allowed]);
  const openInList = Boolean(openId && visibleRows?.some((r) => r.id === openId));
  const pinnedRec = openId && !openInList
    ? rows?.find((r) => r.id === openId) || (linked.id === openId ? linked.rec : null)
    : null;
  // bring an opened row (e.g. from a shared link) into view once
  const scrolledFor = useRef("");
  useEffect(() => {
    if (!openInList || scrolledFor.current === openId) return;
    scrolledFor.current = openId;
    document.getElementById(`rec-details-${openId}`)?.scrollIntoView({ block: "nearest" });
  }, [openInList, openId]);

  // ---- Selection (current filter set only) ----
  const [selected, setSelected] = useState(() => new Set());
  useEffect(() => {
    setSelected(new Set());
  }, [filterKey, textQuery, accountId]);
  const selectable = useMemo(() => (visibleRows || []).filter(isDeletable), [visibleRows]);
  useEffect(() => {
    // drop ids that left the list (deleted elsewhere, put on hold)
    setSelected((prev) => {
      if (!prev.size) return prev;
      const ids = new Set(selectable.map((r) => r.id));
      const next = new Set([...prev].filter((id) => ids.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [selectable]);
  const allSelected = selectable.length > 0 && selectable.every((r) => selected.has(r.id));
  const someSelected = selected.size > 0 && !allSelected;
  const selectAllRef = useRef(null);
  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = someSelected;
  });

  const toggleSelect = (id) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleSelectAll = () => setSelected(allSelected ? new Set() : new Set(selectable.map((r) => r.id)));

  // ---- Delete ----
  const [confirmIds, setConfirmIds] = useState(null);
  const [deleting, setDeleting] = useState(null); // null | { done, total }
  const confirmDelete = async () => {
    const ids = confirmIds || [];
    if (!ids.length) return;
    let done = 0;
    setDeleting({ done, total: ids.length });
    try {
      const res = await deleteInBatches(ids, async (batch) => {
        try {
          return await deleteRecordings(accountId, batch);
        } finally {
          done += batch.length;
          setDeleting({ done, total: ids.length });
        }
      });
      if (res.deletedIds.length) {
        setRemovedIds((prev) => new Set([...prev, ...res.deletedIds]));
        if (res.deletedIds.includes(openId)) openRecording("");
      }
      if (res.deleted > 0) toast.success(t("page.delete_dialog.deleted", { count: res.deleted, n: formatNumber(res.deleted) }));
      if (res.failed.length > 0) {
        toast.error(t("page.delete_dialog.failed", { count: res.failed.length, n: formatNumber(res.failed.length) }), {
          description: res.failed[0]?.error || t("page.delete_dialog.try_again"),
        });
      }
      setSelected(new Set());
      setStatsNonce((n) => n + 1);
    } finally {
      setDeleting(null);
      setConfirmIds(null);
    }
  };

  // ---- Export ----
  const [exporting, setExporting] = useState(null); // null | rows fetched so far
  const exportCsv = async () => {
    if (exporting !== null) return;
    setExporting(0);
    try {
      const { items, truncated } = await fetchAllRecordings(
        { ...filters, degraded },
        { max: EXPORT_MAX_ROWS, onProgress: (n) => setExporting(n) }
      );
      const list = items.filter((r) => matchesText(r, textQuery));
      if (!list.length) {
        toast.info(t("page.export.none"));
        return;
      }
      downloadCsv(recordingsToCsv(list, { timeZone, agentName }), exportFileName(ctx?.name || accountId));
      toast.success(t("page.export.done", { count: list.length, n: formatNumber(list.length) }), truncated
        ? { description: t("page.export.truncated", { max: formatNumber(EXPORT_MAX_ROWS) }) }
        : undefined);
    } catch (err) {
      toast.error(err?.message || t("page.export.failed"));
    } finally {
      setExporting(null);
    }
  };

  // ---- Tabs (confirm before leaving unsaved settings) ----
  const [settingsDirty, setSettingsDirty] = useState(false);
  const switchTab = async (key) => {
    if (key === tab) return;
    if (tab === "settings" && settingsDirty) {
      const ok = await confirmAction({
        title: t("page.settings_confirm.title"),
        description: t("page.settings_confirm.description"),
        confirmText: t("page.settings_confirm.confirm"),
        cancelText: t("page.settings_confirm.cancel"),
        tone: "danger",
      });
      if (!ok) return;
    }
    setSettingsDirty(false);
    setSearchParams((cur) => writeRecordingParams(cur, { tab: key }));
  };
  const onSettingsSaved = useCallback((s) => {
    setCtx((c) => ({ ...(c || {}), settings: { ...(c?.settings || {}), ...s } }));
  }, []);

  if (!allowed) {
    return (
      <AccessWall
        label={t("page.title")}
        requestKey="recordings"
        accountId={accountId}
        icon={ListMusic}
        reason={t("page.access.reason")}
        help={t("page.access.help")}
      />
    );
  }

  const clearFilters = () => {
    pushedQ.current = "";
    setSearchText("");
    setParams({ q: "", kind: "", dir: "", range: "", agent: "", contact: "" });
  };
  const changeRange = (value) => {
    if (value === "custom") setParams({ range: "custom", from: params.from || dateInput(-6), to: params.to || dateInput(0) });
    else setParams({ range: value });
  };
  const contactName = params.contact
    ? rows?.find((r) => r.contact_id === params.contact)?.contact_name || t("page.filters.contact_fallback")
    : "";

  const headerActions = tab !== "recordings" ? null : isAdmin ? (
    <Button variant="outline" size="sm" onClick={exportCsv} disabled={exporting !== null || !page1}>
      {exporting !== null ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Download aria-hidden="true" />}
      {exporting !== null ? t("page.export.exporting", { n: formatNumber(exporting) }) : t("page.export.button")}
    </Button>
  ) : (
    <>
      <LockedButton icon={Download} label={t("page.export.locked_label")} requestKey="recordings" accountId={accountId} help={t("page.admin_only_help")} size="sm">
        {t("page.export.button")}
      </LockedButton>
      <LockedButton icon={Trash2} label={t("page.delete_locked_label")} requestKey="recordings" accountId={accountId} help={t("page.admin_only_help")} size="sm">
        {t("page.delete")}
      </LockedButton>
    </>
  );

  const statValue = (v, fmt = (x) => formatNumber(x)) => (stats && v !== null && v !== undefined ? fmt(v) : "—");
  const partialHint = statsPartial ? t("page.stats.partial") : textQuery ? t("page.stats.name_search") : undefined;

  return (
    <Page>
      <PageHeader
        title={t("page.title")}
        description={t("page.description")}
        actions={headerActions}
      >
        {isAdmin && (
          <PageTabs
            items={[
              { key: "recordings", label: t("page.tabs.recordings"), icon: ListMusic, count: server ? server.total : undefined },
              { key: "settings", label: t("page.tabs.settings"), icon: Settings2 },
            ]}
            value={tab}
            onChange={switchTab}
          />
        )}
      </PageHeader>

      {tab === "settings" ? (
        <Section title={t("page.settings_section.title")} description={t("page.settings_section.description")}>
          <RecordingSettingsPanel accountId={accountId} onDirtyChange={setSettingsDirty} onSaved={onSettingsSaved} />
        </Section>
      ) : (
        <>
          {retentionDays > 0 && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-line bg-surface-1 px-4 py-2.5 text-[12.5px] text-ink-3">
              <Timer aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-4" />
              <span>
                {t("page.retention_banner", { count: retentionDays })}
              </span>
              {isAdmin && (
                <button type="button" onClick={() => switchTab("settings")} className="font-medium text-blue-300 hover:underline">
                  {t("page.change")}
                </button>
              )}
            </div>
          )}

          <StatGrid>
            <StatCard icon={Mic} label={t("page.stats.recordings")} value={statValue(stats?.total)} hint={partialHint} />
            <StatCard icon={Clock} label={t("page.stats.recorded_time")} value={statValue(stats?.seconds, formatDuration)} />
            <StatCard icon={Voicemail} label={t("page.stats.voicemails")} value={statValue(stats?.voicemails)} />
            <StatCard icon={Gauge} label={t("page.stats.average_length")} value={statValue(stats?.average, formatDuration)} />
          </StatGrid>

          {error && (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-500/25 bg-red-500/10 px-4 py-3">
              <p className="text-[13px] text-red-300">{t(`page.load_errors.${error}`)}</p>
              <Button variant="outline" size="sm" onClick={() => setReloadNonce((n) => n + 1)}>
                <RotateCw aria-hidden="true" />
                {t("common:actions.retry")}
              </Button>
            </div>
          )}

          {openId && !openInList && (
            <Section
              title={pinnedRec ? pinnedRec.contact_name || pinnedRec.from_number || pinnedRec.to_number || t("page.linked.fallback_title") : t("page.linked.fallback_title")}
              description={pinnedRec ? t("page.linked.description_when", { when: formatWhen(pinnedRec.created_date, timeZone) }) : t("page.linked.description")}
              actions={
                <Button variant="ghost" size="sm" onClick={() => openRecording("")}>
                  <X aria-hidden="true" />
                  {t("common:actions.close")}
                </Button>
              }
            >
              {pinnedRec ? (
                <RecordingDetails
                  recording={holdPatches.has(pinnedRec.id) ? { ...pinnedRec, ...holdPatches.get(pinnedRec.id) } : pinnedRec}
                  accountId={accountId}
                  timeZone={timeZone}
                  agentName={agentName}
                  retentionDays={retentionDays}
                  canManage={isAdmin}
                  onHoldChange={onHoldChange}
                />
              ) : linked.id !== openId || linked.status === "loading" ? (
                <div role="status" className="space-y-2">
                  <span className="sr-only">{t("page.linked.loading")}</span>
                  <div aria-hidden="true" className="h-9 animate-pulse rounded-lg bg-surface-2" />
                  <div aria-hidden="true" className="h-16 animate-pulse rounded-lg bg-surface-2" />
                </div>
              ) : (
                <p className="text-[13px] text-ink-3">
                  {linked.status === "error"
                    ? t("page.linked.failed")
                    : t("page.linked.missing")}
                </p>
              )}
            </Section>
          )}

          <Section flush>
            <Toolbar className="border-b border-line px-5 py-3">
              <SearchInput
                value={searchText}
                onChange={(v) => setSearchText(v)}
                placeholder={t("page.filters.search_placeholder")}
                aria-label={t("page.filters.search_label")}
                className="w-full sm:w-72"
              />
              <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
                <Segmented
                  aria-label={t("page.filters.kind_label")}
                  items={[{ key: "all", label: t("page.filters.kind_all") }, { key: "call", label: t("page.filters.kind_call") }, { key: "voicemail", label: t("page.filters.kind_voicemail") }]}
                  value={params.kind}
                  onChange={(v) => setParams({ kind: v })}
                />
                <Segmented
                  aria-label={t("page.filters.direction_label")}
                  items={[{ key: "all", label: t("page.filters.direction_all") }, { key: "inbound", label: t("page.filters.direction_inbound") }, { key: "outbound", label: t("page.filters.direction_outbound") }]}
                  value={params.dir}
                  onChange={(v) => setParams({ dir: v })}
                />
                <NativeSelect size="sm" aria-label={t("page.filters.range_label")} value={params.range} onChange={(e) => changeRange(e.target.value)} className="w-[150px]">
                  {RANGE_VALUES.map((value) => <option key={value} value={value}>{t(`labels.range.${value}`)}</option>)}
                </NativeSelect>
                <NativeSelect
                  size="sm"
                  aria-label={t("page.filters.agent_label")}
                  aria-describedby={agentHintId}
                  title={t("page.filters.agent_title")}
                  value={params.agent}
                  onChange={(e) => setParams({ agent: e.target.value })}
                  className="w-[170px]"
                >
                  <option value="">{t("page.filters.agent_any")}</option>
                  {agents.map((a) => <option key={a.id} value={a.id}>{a.name || a.email || t("page.filters.agent_team_member")}</option>)}
                  {params.agent && !agentById.has(params.agent) && <option value={params.agent}>{t("page.filters.agent_unknown")}</option>}
                </NativeSelect>
                <span id={agentHintId} className="sr-only">{t("page.filters.agent_hint")}</span>
              </div>
            </Toolbar>

            {params.range === "custom" && (
              <div className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-2.5 text-[12.5px] text-ink-3">
                <label className="flex items-center gap-2">
                  {t("page.filters.from")}
                  <input
                    type="date"
                    value={params.from}
                    max={params.to || undefined}
                    onChange={(e) => setParams({ range: "custom", from: e.target.value })}
                    className={cn(fieldClass, "h-8 w-auto")}
                  />
                </label>
                <label className="flex items-center gap-2">
                  {t("page.filters.to")}
                  <input
                    type="date"
                    value={params.to}
                    min={params.from || undefined}
                    onChange={(e) => setParams({ range: "custom", to: e.target.value })}
                    className={cn(fieldClass, "h-8 w-auto")}
                  />
                </label>
              </div>
            )}

            {(params.contact || params.agent || degraded) && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line px-5 py-2 text-[12px] text-ink-3">
                {params.contact && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-line-2 bg-surface-2 py-0.5 pl-2.5 pr-1 text-ink-2">
                    {t("page.filters.contact", { name: contactName })}
                    <button
                      type="button"
                      onClick={() => setParams({ contact: "" })}
                      aria-label={t("page.filters.clear_contact")}
                      className="grid h-4 w-4 place-items-center rounded-full text-ink-4 hover:bg-surface-3 hover:text-ink"
                    >
                      <X aria-hidden="true" className="h-3 w-3" />
                    </button>
                  </span>
                )}
                {params.agent && <span>{t("page.filters.agent_note")}</span>}
                {degraded && <span className="text-amber-300">{t("page.filters.degraded")}</span>}
              </div>
            )}

            {isAdmin && selected.size > 0 && (
              <div className="flex items-center justify-between gap-3 border-b border-line bg-surface-2 px-5 py-2">
                <span className="text-[13px] font-medium text-ink">{t("page.selection.selected", { count: selected.size })}</span>
                <div className="flex items-center gap-1.5">
                  <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>{t("common:actions.clear")}</Button>
                  <Button variant="destructive" size="sm" onClick={() => setConfirmIds([...selected])}>
                    <Trash2 aria-hidden="true" />
                    {t("page.selection.delete_selected")}
                  </Button>
                </div>
              </div>
            )}

            {visibleRows === null ? (
              <div role="status">
                <span className="sr-only">{t("page.list.loading")}</span>
                <ul aria-hidden="true" className="divide-y divide-line">
                  {[0, 1, 2, 3].map((i) => (
                    <li key={i} className="flex items-center gap-3 px-5 py-3.5">
                      <div className="h-4 w-4 animate-pulse rounded bg-surface-3" />
                      <div className="h-3 w-48 animate-pulse rounded bg-surface-3" />
                      <div className="ml-auto h-3 w-12 animate-pulse rounded bg-surface-3" />
                    </li>
                  ))}
                </ul>
              </div>
            ) : visibleRows.length === 0 ? (
              error ? null : (
                <EmptyState
                  icon={Mic}
                  title={filtersActive ? t("page.list.empty_filtered") : t("page.list.empty")}
                  body={
                    textQuery && hasMore
                      ? t("page.list.empty_name_search")
                      : filtersActive
                        ? t("page.list.empty_filtered_body")
                        : t("page.list.empty_body")
                  }
                  action={filtersActive ? <Button variant="outline" size="sm" onClick={clearFilters}>{t("page.list.clear_filters")}</Button> : null}
                />
              )
            ) : (
              <>
                <div className="flex items-center gap-3 border-b border-line px-5 py-2 text-[12px] font-medium text-ink-3">
                  {isAdmin && (
                    <input
                      ref={selectAllRef}
                      type="checkbox"
                      checked={allSelected}
                      disabled={selectable.length === 0}
                      onChange={toggleSelectAll}
                      aria-label={t("page.selection.select_all")}
                      className="h-4 w-4 cursor-pointer rounded accent-[#2563eb] disabled:cursor-not-allowed disabled:opacity-40"
                    />
                  )}
                  <span className="tabular-nums">
                    {t("page.list.shown", { count: visibleRows.length, n: formatNumber(visibleRows.length) })}{hasMore ? t("page.list.more_available") : ""}
                  </span>
                </div>
                <ul className="divide-y divide-line">
                  {visibleRows.map((r) => (
                    <RecordingRow
                      key={r.id}
                      r={r}
                      open={openId === r.id}
                      isAdmin={isAdmin}
                      checked={selected.has(r.id)}
                      onCheck={() => toggleSelect(r.id)}
                      onToggle={() => openRecording(openId === r.id ? "" : r.id)}
                      onDelete={() => setConfirmIds([r.id])}
                      onHoldChange={onHoldChange}
                      accountId={accountId}
                      timeZone={timeZone}
                      agentName={agentName}
                      retentionDays={retentionDays}
                    />
                  ))}
                </ul>
              </>
            )}

            {visibleRows !== null && hasMore && !error && (
              <div className="flex justify-center border-t border-line p-2">
                <Button variant="ghost" size="sm" onClick={loadMore} disabled={loadingMore}>
                  {loadingMore && <Loader2 aria-hidden="true" className="animate-spin" />}
                  {loadingMore ? t("page.list.loading_more") : t("page.list.load_more")}
                </Button>
              </div>
            )}
          </Section>
          <p className="sr-only" role="status" aria-live="polite">
            {exporting !== null ? t("page.export.progress", { n: exporting }) : ""}
          </p>
        </>
      )}

      <AlertDialog open={Boolean(confirmIds)} onOpenChange={(o) => !o && !deleting && setConfirmIds(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("page.delete_dialog.title", { count: confirmIds?.length ?? 0 })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("page.delete_dialog.description")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleting && deleting.total > 100 && (
            <p role="status" className="text-[12.5px] text-ink-3 tabular-nums">
              {t("page.delete_dialog.progress", { done: formatNumber(deleting.done), total: formatNumber(deleting.total) })}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={Boolean(deleting)}>{t("common:actions.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              disabled={Boolean(deleting)}
              onClick={(e) => { e.preventDefault(); confirmDelete(); }}
              className="bg-red-600 text-white hover:bg-red-700"
            >
              {deleting ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : t("page.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Page>
  );
}
