import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { CalendarCheck } from "lucide-react";
import { EmptyState, NativeSelect, Pagination, Section, StatCard, StatGrid, StatusPill } from "@/components/app/kit";
import { SkeletonInline, SkeletonTable } from "@/components/ui/skeleton";
import { DataTable } from "@/components/marketing/reporting/ReportViews";
import { useTranslation } from "@/i18n/react";
import { formatDateTime, formatNumber } from "@/i18n/format";
import { loadAllRows } from "./reportsApi";
import { APPT_COLORS, APPT_STATUSES, showRate } from "./reportModel";
import { DonutCard, DownloadButton, LoadError, useReportPart } from "./reportParts";

const PALETTE = ["#2563eb", "#10b981", "#f97316", "#8b5cf6", "#eab308", "#ef4444", "#06b6d4", "#ec4899", "#94a3b8", "#84cc16", "#f43f5e", "#14b8a6"];
const TONES = { showed: "green", confirmed: "blue", no_show: "amber", cancelled: "red" };

/** GoHighLevel's appointment report: totals by status, how and from where they were booked, outcomes, calendars, people. */
export default function AppointmentReport({ accountId, range, fileDate }) {
  const { t } = useTranslation("marketing");
  const [by, setBy] = useState("created");
  const [calendar, setCalendar] = useState("");
  const [owner, setOwner] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [owners, setOwners] = useState([]);
  const filters = { by, calendar, owner };
  const sum = useReportPart(accountId, "appointments", range, filters);
  const list = useReportPart(accountId, "appointments/list", range, { ...filters, status, page, page_size: pageSize });
  const rangeKey = `${range?.from?.getTime()}|${range?.to?.getTime()}`;
  useEffect(() => { setPage(1); }, [by, calendar, owner, status, pageSize, rangeKey]);
  useEffect(() => { if (sum.data && !owner) setOwners(sum.data.owners.filter((o) => o.id && o.name)); }, [sum.data]);

  const d = sum.data;
  const label = (s) => t(`callReport.appt_status.${s}`, { defaultValue: s });
  const channel = (c) => t(`callReport.channel.${c}`, { defaultValue: c });
  const slices = (rows, name) => (rows || []).map((r, i) => ({ key: r.name, label: name(r.name), n: r.n, color: PALETTE[i % PALETTE.length] }));
  const unknown = (s) => (s === "Unknown" ? t("callReport.unknown") : s);
  const sumOf = (rows) => (rows || []).reduce((a, r) => a + r.n, 0);
  const outcomes = APPT_STATUSES.filter((s) => d?.status[s]).map((s) => ({ key: s, label: label(s), n: d.status[s], color: APPT_COLORS[s] }));
  const top = (d?.byCalendar || []).slice(0, 5);
  const rate = d ? showRate(d.status) : null;
  const percent = (v) => (v === null ? "—" : t("callReport.percent", { n: formatNumber(v) }));
  const none = t("callReport.no_appointments");
  const blank = sum.loading ? <SkeletonInline className="w-12" /> : "—";
  const ownerCols = [
    { key: "name", label: t("callReport.col.agent"), format: (v) => v || t("callReport.unassigned") }, { key: "n", label: t("reports.col.booked"), num: true }, { key: "showed", label: t("reports.col.showed"), num: true },
    { key: "no_show", label: t("reports.col.noShow"), num: true }, { key: "rate", label: t("callReport.show_rate"), num: true, format: percent },
  ];
  const csvCols = [
    { key: "title", label: t("callReport.col.title") }, { key: "contact_name", label: t("callReport.col.contact") }, { key: (r) => (r.start_time ? formatDateTime(r.start_time) : ""), label: t("callReport.col.when") },
    { key: (r) => formatDateTime(r.created_at), label: t("callReport.col.booked_on") }, { key: "calendar", label: t("callReport.col.calendar") }, { key: "owner", label: t("callReport.col.agent") },
    { key: (r) => channel(r.channel), label: t("callReport.col.channel") }, { key: "source", label: t("callReport.col.source") }, { key: (r) => label(r.status), label: t("callReport.col.status") },
  ];
  const rows = list.data?.appointments || [];

  return (
    <>
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t("callReport.filters")}>
        <NativeSelect size="sm" className="w-44" aria-label={t("callReport.col.calendar")} value={calendar} onChange={(e) => setCalendar(e.target.value)}>
          <option value="">{t("callReport.all_calendars")}</option>
          {(d?.calendars || []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </NativeSelect>
        <NativeSelect size="sm" className="w-40" aria-label={t("callReport.col.agent")} value={owner} onChange={(e) => setOwner(e.target.value)}>
          <option value="">{t("callReport.all_agents")}</option>
          {owners.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </NativeSelect>
        <NativeSelect size="sm" className="w-48" aria-label={t("callReport.by")} value={by} onChange={(e) => setBy(e.target.value)}>
          <option value="created">{t("callReport.by_created")}</option>
          <option value="start">{t("callReport.by_start")}</option>
        </NativeSelect>
      </div>
      <LoadError error={sum.error || list.error} />
      <StatGrid>
        <StatCard label={t("reports.col.booked")} icon={CalendarCheck} value={d ? formatNumber(d.total) : blank} hint={rate === null ? "" : t("reports.stat.showRate", { n: rate })} />
        {APPT_STATUSES.map((s) => <StatCard key={s} label={label(s)} value={d ? formatNumber(d.status[s] || 0) : blank} />)}
      </StatGrid>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <DonutCard title={t("callReport.outcomes")} slices={outcomes} total={sumOf(outcomes)} empty={none} loading={sum.loading} />
        <DonutCard title={t("callReport.channels")} slices={slices(d?.channels, channel)} total={sumOf(d?.channels)} empty={none} loading={sum.loading} />
        <DonutCard title={t("callReport.sources")} slices={slices(d?.sources, unknown)} total={sumOf(d?.sources)} empty={none} loading={sum.loading} />
        <DonutCard title={t("callReport.top_calendars")} slices={top.map((c, i) => ({ key: c.id || "none", label: c.name || t("callReport.no_calendar"), n: c.n, color: PALETTE[i] }))} total={sumOf(top)} empty={none} loading={sum.loading} />
      </div>
      <Section title={t("callReport.by_person")} flush>
        {d?.owners?.length ? <DataTable columns={ownerCols} rows={d.owners.map((o) => ({ ...o, rate: showRate(o) }))} empty={null} /> : sum.loading ? <SkeletonTable rows={4} cols={5} label={t("callReport.loading")} /> : <p className="px-5 py-8 text-center text-[13px] text-ink-3">{none}</p>}
      </Section>
      <Section
        flush
        title={t("callReport.appt_list")}
        actions={
          <div className="flex items-center gap-2">
            <NativeSelect size="sm" className="w-36" aria-label={t("callReport.col.status")} value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">{t("callReport.all_statuses")}</option>
              {APPT_STATUSES.map((s) => <option key={s} value={s}>{label(s)}</option>)}
            </NativeSelect>
            <DownloadButton filename={`appointments-${fileDate}.csv`} columns={csvCols} disabled={!list.data?.total} load={() => loadAllRows(accountId, "appointments/list", "appointments", range, { ...filters, status })} />
          </div>
        }
      >
        {rows.length ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[12.5px]">
              <thead>
                <tr className="border-b border-line text-ink-3">
                  {["title", "contact", "when", "calendar", "agent", "source", "status"].map((c) => <th key={c} scope="col" className="px-4 py-2 font-medium">{t(`callReport.col.${c}`)}</th>)}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="px-4 py-2.5 text-ink">{r.title || "—"}</td>
                    <td className="px-4 py-2.5">{r.contact_id ? <Link className="text-blue-300 hover:underline" to={`/account/${accountId}/contacts/${r.contact_id}`}>{r.contact_name || t("callReport.unknown")}</Link> : <span className="text-ink-2">{r.contact_name || "—"}</span>}</td>
                    <td className="whitespace-nowrap px-4 py-2.5 tabular-nums text-ink-2">{r.start_time ? formatDateTime(r.start_time, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : "—"}</td>
                    <td className="px-4 py-2.5 text-ink-2">{r.calendar || "—"}</td>
                    <td className="px-4 py-2.5 text-ink-2">{r.owner || "—"}</td>
                    <td className="px-4 py-2.5 text-ink-2">{unknown(r.source)}</td>
                    <td className="px-4 py-2.5"><StatusPill tone={TONES[r.status] || "neutral"}>{label(r.status)}</StatusPill></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : list.loading ? <SkeletonTable rows={8} cols={6} label={t("callReport.loading")} />
          : <EmptyState compact icon={CalendarCheck} title={t("reports.empty.appointments")} body={t("reports.empty.appointmentsBody")} />}
        {list.data?.total ? <Pagination page={page} pageSize={pageSize} total={list.data.total} onPageChange={setPage} onPageSizeChange={setPageSize} /> : null}
      </Section>
    </>
  );
}
