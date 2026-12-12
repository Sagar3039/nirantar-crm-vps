/**
 * Bulk Actions > Statistics (GoHighLevel "Bulk SMS stats" / "Bulk import stats"): totals with their share, a tab per
 * result, the people or rows behind it (20 a page) and a CSV of the whole tab.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Download, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { listBulkRecipients, listImportRows } from "@/lib/bulkMessagingApi";
import { csvCell, csvFileName } from "@/lib/bulkActionModel";
import { STATS_TABS, itemCounts, itemRows, recipientStatus, statsCards, statsKind, statusTone } from "@/lib/bulkStatsModel";
import { downloadCsvFile } from "@/utils/csvHelper";
import { Button } from "@/components/ui/button";
import { SkeletonInline, SkeletonTable } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { PageTabs, Pagination, StatusPill } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { formatDateTime, formatNumber } from "@/i18n/format";

const VALUE_TONE = { neutral: "text-ink", green: "text-emerald-300", red: "text-red-300", amber: "text-amber-300" };
const when = (v) => (v ? formatDateTime(Date.parse(v), { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : "—");
const percent = (p) => `${formatNumber(p, { maximumFractionDigits: 1 })}%`;
const CONTACT_HREF = (accountId, id) => `/account/${accountId}/contacts/${id}`;

/** One page of a tab: -> { rows, next, counts } */
function fetchRows(kind, view, accountId, tab, after) {
  if (kind === "messages") {
    return listBulkRecipients(accountId, view, { status: tab === "all" ? "" : tab, after }).then((r) => ({ rows: r.recipients || [], next: r.next || null, counts: r.counts || null }));
  }
  return listImportRows(accountId, view.id, { status: tab === "all" ? "" : tab, after, limit: after ? 5000 : 500 });
}

export default function BulkStatsDialog({ view, accountId, onClose }) {
  const { t } = useTranslation("contacts");
  const [kind, setKind] = useState(() => statsKind(view));
  const [tab, setTab] = useState("all");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [data, setData] = useState({ tab: null, rows: [], next: null, counts: null, error: null });
  const [loading, setLoading] = useState(kind !== "items");
  const [downloading, setDownloading] = useState(false);
  const processed = view.stats?.processed;
  const job = useMemo(() => ({ id: view.id, type: view.type }), [view.id, view.type]);
  const S = (k, o) => t(`bulk.actions.stats.${k}`, o);

  useEffect(() => {
    if (kind === "items") return undefined;
    let live = true;
    setLoading(true);
    fetchRows(kind, job, accountId, tab, "").then((r) => {
      if (!live) return;
      // An import from before every row was kept, or a message from before the move to this server: its counters and the
      // problems of its record.
      if (!r.counts?.total && view.total > 0 && view.final) { setKind("items"); setTab("all"); }
      else setData({ ...r, tab, error: null });
      setLoading(false);
    }, (error) => {
      if (!live) return;
      if (error?.status === 404) { setKind("items"); setTab("all"); }
      else setData({ tab, rows: [], next: null, counts: null, error });
      setLoading(false);
    });
    return () => { live = false; };
  }, [kind, job, accountId, tab, processed, view.total, view.final]);

  // The page asked for lies past what is loaded: the next rows.
  const need = page * pageSize;
  useEffect(() => {
    if (kind === "items" || loading || data.tab !== tab || !data.next || data.rows.length >= need) return undefined;
    let live = true;
    setLoading(true);
    fetchRows(kind, job, accountId, tab, data.next).then((r) => {
      if (live) { setData((d) => ({ ...d, rows: [...d.rows, ...r.rows], next: r.next })); setLoading(false); }
    }, (error) => { if (live) { setData((d) => ({ ...d, next: null, error })); setLoading(false); } });
    return () => { live = false; };
  }, [kind, job, accountId, tab, need, data.tab, data.next, data.rows.length]);

  const counts = kind === "items" ? itemCounts(view) : data.counts;
  const all = kind === "items" ? itemRows(view, tab) : data.tab === tab ? data.rows : [];
  const total = kind === "items" ? all.length : Number(counts?.[tab === "all" ? "total" : tab] ?? 0);
  const rows = all.slice((page - 1) * pageSize, page * pageSize);
  const pick = (k) => { setTab(k); setPage(1); };
  const email = view.type === "send_email";
  const importing = kind === "import" || (kind === "items" && view.type.endsWith("_import"));

  const status = useCallback((s) => t(`bulk.actions.stats.statuses.${s}`, { defaultValue: String(s || "").replace(/_/g, " ") }), [t]);
  const columns = kind === "messages"
    ? [["identifier", (r) => r.contact_name || r.email || r.phone || "—"], email ? ["email", (r) => r.email || "—"] : ["phone", (r) => r.phone || "—"], ["status", (r) => status(recipientStatus(r))], ["reason", (r) => r.reason || r.error || ""], ["date", (r) => when(r.sent_at || r.send_after)]]
    : kind === "import"
      ? [["line", (r) => r.line ?? "—"], ["identifier", (r) => r.identifier || "—"], ["object", (r) => S(`objects.${r.object}`)], ["type", (r) => status(r.outcome)], ["reason", (r) => r.reason || r.warning || ""]]
      : [["identifier", (r) => (r.row ? S("line_n", { n: r.row }) : r.label || r.contact_id || "—")], ["status", (r) => status(r.outcome || "failed")], ["reason", (r) => r.reason || ""]];
  const statusOf = (r) => (kind === "messages" ? recipientStatus(r) : r.outcome || "failed");

  const download = async () => {
    setDownloading(true);
    try {
      let list = all;
      let next = kind === "items" ? null : data.next;
      while (next) {
        const r = await fetchRows(kind, job, accountId, tab, next);
        list = [...list, ...r.rows];
        next = r.next;
      }
      const lines = [columns.map(([k]) => S(`col.${k}`)), ...list.map((r) => columns.map(([, value]) => value(r)))];
      downloadCsvFile(lines.map((l) => l.map(csvCell).join(",")).join("\n"), csvFileName(view, tab === "all" ? "statistics" : tab));
    } catch (err) {
      toast.error(err?.message || t("bulk.actions.drawer.download_failed"));
    } finally {
      setDownloading(false);
    }
  };

  const cell = (key, value, r) => {
    if (key === "status" || key === "type") return <StatusPill tone={statusTone(statusOf(r))}>{value(r)}</StatusPill>;
    const contactId = key === "identifier" ? (kind === "messages" ? r.contact_id : r.object === "contact" && !r.deleted ? r.record_id : null) : null;
    if (contactId) return <Link to={CONTACT_HREF(accountId, contactId)} className="text-ink hover:underline hover:underline-offset-4">{value(r)}</Link>;
    return <>{value(r)}{key === "identifier" && r.deleted ? <span className="ml-1.5 text-[11.5px] text-ink-3">{S("deleted")}</span> : null}</>;
  };

  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="flex max-h-[90vh] w-full max-w-4xl flex-col gap-0 overflow-hidden p-0">
        <div className="px-5 pb-3 pt-5 pr-12">
          <DialogTitle className="text-[16px] font-semibold text-ink">{S("title", { operation: view.typeLabel })}</DialogTitle>
          <DialogDescription className="mt-0.5 truncate text-[12.5px] text-ink-3">{view.title}</DialogDescription>
        </div>
        <div className="grid grid-cols-2 gap-2 px-5 sm:grid-flow-col sm:auto-cols-fr sm:grid-cols-none">
          {statsCards(kind, counts).map((c) => (
            <div key={c.key} className="rounded-lg border border-line bg-surface-2 px-3 py-2" data-stat={c.key}>
              <p className="text-[11.5px] text-ink-3">{S(`tabs.${c.key}`)}</p>
              <p className="mt-0.5 flex flex-wrap items-baseline gap-x-1.5 tabular-nums">
                <span className="text-[19px] font-semibold text-ink">{counts ? formatNumber(c.value) : loading ? <SkeletonInline className="w-10" /> : "–"}</span>
                {c.pct !== null && <span className={cn("text-[11.5px] font-medium", VALUE_TONE[c.tone])}>{percent(c.pct)}</span>}
              </p>
              {c.sub && <p className="text-[11.5px] tabular-nums text-ink-3">{S("tabs.delivered")} <span className="text-ink-2">{formatNumber(c.sub.value)}</span>{c.sub.pct !== null && ` · ${percent(c.sub.pct)}`}</p>}
            </div>
          ))}
        </div>
        <PageTabs className="mt-3 px-5" value={tab} onChange={pick} items={STATS_TABS[kind].map((k) => ({ key: k, label: S(`tabs.${k}`) }))} />
        <div className="min-h-[12rem] flex-1 overflow-auto">
          {data.error && kind !== "items" ? (
            <p role="alert" className="p-8 text-center text-[13px] text-red-300">{S("load_failed")}</p>
          ) : rows.length ? (
            <table className="w-full border-separate border-spacing-0 text-left text-[12.5px]">
              <thead className="sticky top-0 bg-surface-1">
                <tr>{columns.map(([k]) => <th key={k} scope="col" className="h-9 whitespace-nowrap border-b border-line px-5 text-[12px] font-medium text-ink-3">{S(`col.${k}`)}</th>)}</tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={r.id ?? `${r.row ?? ""}-${i}`}>
                    {columns.map(([k, value]) => <td key={k} className={cn("border-b border-line px-5 py-2 tabular-nums", k === "identifier" ? "text-ink" : "text-ink-2", (k === "date" || k === "phone") && "whitespace-nowrap")}>{cell(k, value, r)}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : loading ? (
            <SkeletonTable rows={8} cols={columns.length} />
          ) : (
            <p className="p-8 text-center text-[13px] text-ink-3">{kind === "items" && importing ? S("none_problems") : kind === "items" ? S("none_items") : S("none")}</p>
          )}
          {kind === "items" && rows.length > 0 && view.errorCount > view.errors.length && <p className="px-5 py-2 text-[11.5px] text-ink-3">{t("bulk.actions.drawer.showing_first", { n: view.errors.length, total: formatNumber(view.errorCount) })}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-line pl-5">
          <Button size="sm" variant="outline" disabled={downloading || !all.length} onClick={download}>
            {downloading ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Download aria-hidden="true" />} {S("download")}
          </Button>
          <Pagination className="flex-1 border-t-0" page={page} pageSize={pageSize} total={total} onPageChange={setPage} onPageSizeChange={(n) => { setPageSize(n); setPage(1); }} pageSizes={[20, 50, 100]} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
