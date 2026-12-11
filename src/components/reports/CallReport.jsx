import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Columns3, Phone, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { EmptyState, NativeSelect, Pagination, Section, Segmented, StatusPill, fieldClass } from "@/components/app/kit";
import { SkeletonChart, SkeletonTable } from "@/components/ui/skeleton";
import RecordingPlayer from "@/components/recordings/RecordingPlayer";
import { tick, tooltipProps } from "@/components/marketing/reporting/ReportViews";
import { formatDuration } from "@/components/marketing/reporting/reportData";
import { canAccessRecordings } from "@/lib/recordingService";
import { getScopedUser } from "@/lib/permissions";
import { useAuth } from "@/lib/AuthContext";
import { useTranslation } from "@/i18n/react";
import { formatDate, formatDateTime, formatNumber } from "@/i18n/format";
import { loadAllRows } from "./reportsApi";
import { CALL_COLORS, callTotals, topSources } from "./reportModel";
import { DonutCard, DownloadButton, LoadError, useReportPart } from "./reportParts";

const STATUSES = ["answered", "missed", "voicemail", "no-answer", "busy", "failed", "cancelled", "open"];
const COLUMNS = ["number", "agent", "source", "campaign", "keyword", "status", "disposition", "duration", "first_time", "recording"];
const HIDDEN = ["campaign", "keyword"];
const STORE = "call_report_columns";
const NONE = { number: "", agent: "", status: "", disposition: "", source: "", min_seconds: "", first_time: "" };
const TONES = { answered: "green", missed: "amber", "no-answer": "amber", busy: "amber", failed: "red", voicemail: "blue" };

function savedColumns() {
  try {
    const v = JSON.parse(localStorage.getItem(STORE) || "null");
    if (Array.isArray(v)) return v.filter((c) => COLUMNS.includes(c));
  } catch { /* private window */ }
  return HIDDEN;
}

/** GoHighLevel's call report: calls by status, first-time callers, sources, and the list of calls. */
export default function CallReport({ accountId, range, fileDate }) {
  const { t } = useTranslation("marketing");
  const { user } = useAuth() || {};
  const canListen = canAccessRecordings(getScopedUser(user, accountId));
  const [direction, setDirection] = useState("inbound");
  const [listDirection, setListDirection] = useState("");
  const [filters, setFilters] = useState(NONE);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [hidden, setHidden] = useState(savedColumns);
  const [version, setVersion] = useState(0);
  const [options, setOptions] = useState({ numbers: [], agents: [], dispositions: [], sources: [] });

  const summary = useReportPart(accountId, "calls", range, filters, version);
  const listFilters = { ...filters, direction: listDirection };
  const list = useReportPart(accountId, "calls/list", range, { ...listFilters, page, page_size: pageSize }, version);
  const rangeKey = `${range?.from?.getTime()}|${range?.to?.getTime()}`;
  useEffect(() => { setPage(1); }, [filters, listDirection, pageSize, rangeKey]);

  // The choices of the filters: what the unfiltered report has (they don't shrink while filtering).
  const unfiltered = Object.values(filters).every((v) => !v);
  useEffect(() => {
    const d = summary.data;
    if (d && unfiltered) setOptions({ numbers: d.numbers, agents: d.agents, dispositions: d.dispositions.map((x) => x.disposition), sources: [...new Set(d.sources.map((x) => x.source))] });
    // only when fresh figures arrive: while a filter changes the old ones are still on screen
  }, [summary.data]);

  const set = (k) => (e) => { const v = e.target.type === "checkbox" ? (e.target.checked ? "1" : "") : e.target.value; setFilters((f) => ({ ...f, [k]: v })); };
  const label = (s) => t(`callReport.status.${s}`, { defaultValue: s });
  const seconds = (s) => formatDuration(s);
  const slicesOf = (tot) => tot.slices.map((s) => ({ ...s, label: label(s.key), color: CALL_COLORS[s.key] || "#94a3b8" }));
  const all = useMemo(() => callTotals(summary.data?.buckets, { direction }), [summary.data, direction]);
  const first = useMemo(() => callTotals(summary.data?.buckets, { direction, firstTime: true }), [summary.data, direction]);
  const sources = useMemo(() => topSources(summary.data?.sources, direction), [summary.data, direction]);
  const days = useMemo(() => (summary.data?.days || []).map((d) => ({ ...d, label: formatDate(`${d.day}T12:00:00`, { month: "short", day: "numeric" }) })), [summary.data]);
  const footer = (tot) => t("callReport.durations", { average: seconds(tot.average), total: seconds(tot.seconds) });
  const show = (c) => !hidden.includes(c);
  const toggle = (c) => setHidden((h) => {
    const next = h.includes(c) ? h.filter((x) => x !== c) : [...h, c];
    try { localStorage.setItem(STORE, JSON.stringify(next)); } catch { /* private window */ }
    return next;
  });
  const dirs = [{ key: "inbound", label: t("callReport.incoming") }, { key: "outbound", label: t("callReport.outgoing") }];
  const csvCols = [
    { key: (r) => formatDateTime(r.created_at), label: t("callReport.col.date") }, { key: "contact_name", label: t("callReport.col.contact") }, { key: "contact_number", label: t("callReport.col.contact_number") },
    { key: (r) => (r.direction === "inbound" ? t("callReport.incoming") : t("callReport.outgoing")), label: t("callReport.col.direction") }, { key: "number", label: t("callReport.col.number") }, { key: "number_name", label: t("callReport.col.number_name") },
    { key: "agent_name", label: t("callReport.col.agent") }, { key: "source", label: t("callReport.col.source") }, { key: "campaign", label: t("callReport.col.campaign") }, { key: "keyword", label: t("callReport.col.keyword") },
    { key: "landing_page", label: t("callReport.col.landing_page") }, { key: (r) => label(r.status), label: t("callReport.col.status") }, { key: "disposition", label: t("callReport.col.disposition") },
    { key: "seconds", label: t("callReport.col.seconds") }, { key: (r) => (r.first_time ? t("callReport.yes") : t("callReport.no")), label: t("callReport.col.first_time") },
  ];
  const rows = list.data?.calls || [];
  const nothing = t("callReport.none");

  return (
    <>
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t("callReport.filters")}>
        <NativeSelect size="sm" className="w-44" aria-label={t("callReport.col.number")} value={filters.number} onChange={set("number")}>
          <option value="">{t("callReport.all_numbers")}</option>
          {options.numbers.map((n) => <option key={n.digits} value={n.digits}>{n.name ? `${n.name} (${n.number})` : n.number}</option>)}
        </NativeSelect>
        <NativeSelect size="sm" className="w-40" aria-label={t("callReport.col.agent")} value={filters.agent} onChange={set("agent")}>
          <option value="">{t("callReport.all_agents")}</option>
          {options.agents.filter((a) => a.name).map((a) => <option key={a.agent} value={a.agent}>{a.name}</option>)}
        </NativeSelect>
        <NativeSelect size="sm" className="w-36" aria-label={t("callReport.col.status")} value={filters.status} onChange={set("status")}>
          <option value="">{t("callReport.all_statuses")}</option>
          {STATUSES.map((s) => <option key={s} value={s}>{label(s)}</option>)}
        </NativeSelect>
        {options.sources.length > 1 && (
          <NativeSelect size="sm" className="w-36" aria-label={t("callReport.col.source")} value={filters.source} onChange={set("source")}>
            <option value="">{t("callReport.all_sources")}</option>
            {options.sources.map((s) => <option key={s} value={s}>{s === "Unknown" ? t("callReport.unknown") : s}</option>)}
          </NativeSelect>
        )}
        {options.dispositions.length > 0 && (
          <NativeSelect size="sm" className="w-40" aria-label={t("callReport.col.disposition")} value={filters.disposition} onChange={set("disposition")}>
            <option value="">{t("callReport.all_dispositions")}</option>
            {options.dispositions.map((s) => <option key={s} value={s}>{s}</option>)}
          </NativeSelect>
        )}
        <input type="number" min="0" inputMode="numeric" className={`${fieldClass} h-8 w-36`} aria-label={t("callReport.min_seconds")} placeholder={t("callReport.min_seconds")} value={filters.min_seconds} onChange={set("min_seconds")} />
        <label className="flex items-center gap-1.5 text-[12.5px] text-ink-2"><input type="checkbox" checked={filters.first_time === "1"} onChange={set("first_time")} /> {t("callReport.first_only")}</label>
        {!unfiltered && <Button type="button" variant="ghost" size="sm" onClick={() => setFilters(NONE)}>{t("callReport.clear")}</Button>}
        <Button type="button" variant="outline" size="icon" className="ml-auto h-8 w-8" aria-label={t("callReport.refresh")} onClick={() => setVersion((v) => v + 1)}><RefreshCw aria-hidden="true" className={`h-3.5 w-3.5 ${summary.loading ? "animate-spin motion-reduce:animate-none" : ""}`} /></Button>
      </div>
      <LoadError error={summary.error || list.error} />

      <Segmented aria-label={t("callReport.col.direction")} items={dirs} value={direction} onChange={setDirection} />
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <DonutCard title={t("callReport.by_status")} slices={slicesOf(all)} total={all.total} footer={footer(all)} empty={nothing} loading={summary.loading} />
        <DonutCard title={t("callReport.first_by_status")} slices={slicesOf(first)} total={first.total} footer={footer(first)} empty={nothing} loading={summary.loading} />
      </div>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <Section title={t("callReport.per_day")}>
          {days.length ? (
            <ResponsiveContainer width="100%" height={220}>
              <BarChart data={days} margin={{ top: 8, right: 0, left: -20, bottom: 0 }}>
                <CartesianGrid stroke="hsl(var(--line))" vertical={false} />
                <XAxis dataKey="label" tick={tick} tickLine={false} axisLine={false} minTickGap={24} />
                <YAxis tick={tick} tickLine={false} axisLine={false} allowDecimals={false} />
                <Tooltip {...tooltipProps} />
                <Bar dataKey="inbound" stackId="a" fill="#2563eb" name={t("callReport.incoming")} maxBarSize={28} isAnimationActive={false} />
                <Bar dataKey="outbound" stackId="a" fill="#10b981" name={t("callReport.outgoing")} maxBarSize={28} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          ) : summary.loading ? <SkeletonChart label={t("callReport.loading")} className="h-[220px]" />
            : <p className="py-10 text-center text-[13px] text-ink-3">{nothing}</p>}
        </Section>
        <Section title={t("callReport.top_sources")} description={t("callReport.top_sources_body")} flush>
          {sources.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-[13px]">
                <thead>
                  <tr className="border-y border-line text-left text-[12px] text-ink-3">
                    <th scope="col" className="px-5 py-2 font-medium">{t("callReport.col.source")}</th>
                    <th scope="col" className="px-5 py-2 text-right font-medium">{t("callReport.col.calls")}</th>
                    <th scope="col" className="px-5 py-2 text-right font-medium">{t("callReport.col.won")}</th>
                    <th scope="col" className="px-5 py-2 text-right font-medium">{t("callReport.col.average")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {sources.map((s) => (
                    <tr key={s.source}>
                      <td className="px-5 py-2 text-ink-2">{s.source === "Unknown" ? t("callReport.unknown") : s.source}</td>
                      <td className="px-5 py-2 text-right tabular-nums text-ink">{formatNumber(s.n)}</td>
                      <td className="px-5 py-2 text-right tabular-nums text-ink">{formatNumber(s.won)}</td>
                      <td className="px-5 py-2 text-right tabular-nums text-ink">{seconds(s.average)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : summary.loading ? <SkeletonTable rows={4} cols={4} label={t("callReport.loading")} />
            : <p className="px-5 py-10 text-center text-[13px] text-ink-3">{nothing}</p>}
        </Section>
      </div>

      <Section
        flush
        title={t("callReport.list")}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button type="button" variant="outline" size="sm"><Columns3 aria-hidden="true" className="h-3.5 w-3.5" /> {t("callReport.columns")}</Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {COLUMNS.map((c) => <DropdownMenuCheckboxItem key={c} checked={show(c)} onCheckedChange={() => toggle(c)} onSelect={(e) => e.preventDefault()}>{t(`callReport.col.${c}`)}</DropdownMenuCheckboxItem>)}
              </DropdownMenuContent>
            </DropdownMenu>
            <DownloadButton filename={`calls-${fileDate}.csv`} columns={csvCols} disabled={!list.data?.total} load={() => loadAllRows(accountId, "calls/list", "calls", range, listFilters)} />
          </div>
        }
      >
        <div className="border-b border-line px-5 py-2.5">
          <Segmented aria-label={t("callReport.list")} items={[{ key: "", label: t("callReport.all_calls") }, ...dirs]} value={listDirection} onChange={setListDirection} />
        </div>
        {rows.length ? (
          <div className="overflow-x-auto" aria-busy={list.loading}>
            <table className="w-full text-left text-[12.5px]">
              <thead>
                <tr className="border-b border-line text-ink-3">
                  {["date", "contact", ...COLUMNS.filter(show)].map((c) => <th key={c} scope="col" className="whitespace-nowrap px-4 py-2 font-medium">{t(`callReport.col.${c}`)}</th>)}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="whitespace-nowrap px-4 py-2.5 tabular-nums text-ink-2">
                      {formatDateTime(r.created_at, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })}
                      <span className="block text-[11.5px] text-ink-3">{r.direction === "inbound" ? t("callReport.incoming") : t("callReport.outgoing")}</span>
                    </td>
                    <td className="px-4 py-2.5">
                      {r.contact_id
                        ? <Link className="font-medium text-blue-300 hover:underline" to={`/account/${accountId}/contacts/${r.contact_id}`}>{r.contact_name || r.contact_number}</Link>
                        : <span className="text-ink">{r.contact_name || t("callReport.unknown")}</span>}
                      <span className="block whitespace-nowrap text-[11.5px] tabular-nums text-ink-3">{r.contact_number}</span>
                    </td>
                    {show("number") && <td className="px-4 py-2.5 text-ink-2">{r.number_name || null}<span className={`block whitespace-nowrap tabular-nums ${r.number_name ? "text-[11.5px] text-ink-3" : ""}`}>{r.number || "—"}</span></td>}
                    {show("agent") && <td className="px-4 py-2.5 text-ink-2">{r.agent_name || "—"}</td>}
                    {show("source") && <td className="px-4 py-2.5 text-ink-2">{r.source === "Unknown" ? t("callReport.unknown") : r.source}</td>}
                    {show("campaign") && <td className="px-4 py-2.5 text-ink-2">{r.campaign || "—"}</td>}
                    {show("keyword") && <td className="px-4 py-2.5 text-ink-2">{r.keyword || "—"}</td>}
                    {show("status") && <td className="px-4 py-2.5"><StatusPill tone={TONES[r.status] || "neutral"}>{label(r.status)}</StatusPill></td>}
                    {show("disposition") && <td className="px-4 py-2.5 text-ink-2">{r.disposition || "—"}</td>}
                    {show("duration") && <td className="whitespace-nowrap px-4 py-2.5 tabular-nums text-ink-2">{seconds(r.seconds)}</td>}
                    {show("first_time") && <td className="px-4 py-2.5 text-ink-2">{r.first_time ? t("callReport.yes") : t("callReport.no")}</td>}
                    {show("recording") && (
                      <td className="px-4 py-2.5">
                        {!r.recording_sid ? <span className="text-ink-3">{t("callReport.no_recording")}</span>
                          : canListen ? <RecordingPlayer compact accountId={accountId} recording={{ id: r.recording_sid, recording_sid: r.recording_sid, kind: r.recording_kind }} />
                            : <span className="text-ink-3">{t("callReport.recording_locked")}</span>}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : list.loading ? <SkeletonTable rows={8} cols={6} label={t("callReport.loading")} />
          : <EmptyState compact icon={Phone} title={t("reports.empty.calls")} body={t("reports.empty.callsBody")} />}
        {list.data?.total ? <Pagination page={page} pageSize={pageSize} total={list.data.total} onPageChange={setPage} onPageSizeChange={setPageSize} /> : null}
      </Section>
    </>
  );
}
