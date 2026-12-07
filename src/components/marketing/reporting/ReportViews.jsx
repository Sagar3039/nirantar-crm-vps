import { useMemo, useState, useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, PieChart, Pie, Cell, BarChart, Bar } from "recharts";
import {
  Users, GitBranch, DollarSign, LineChart as LineChartIcon, Megaphone, Download, CalendarCheck, Phone, Mail,
  Target, PhoneMissed, Clock, Percent, MessageSquare, XCircle, Trophy, Timer, PhoneIncoming, PhoneOutgoing,
} from "lucide-react";
import { loadOfType } from "@/lib/accountStats";
import { cn } from "@/lib/utils";
import { formatCallDuration } from "@/lib/callUtils";
import { Button } from "@/components/ui/button";
import { Section, StatCard, StatGrid, EmptyState, NativeSelect, fieldClass } from "@/components/app/kit";
import { RANGE_PRESETS, resolveRange, toCsv, downloadCsv, formatDuration, fmtCurrency, fmtCents } from "./reportData";
import { useTranslation } from "@/i18n/react";
import { t as tr } from "@/i18n";
import { formatDate, formatDateTime, formatNumber } from "@/i18n/format";

/** Tab labels are read when drawn, so they follow the chosen language. */
const reportTab = (key) => ({ key, get label() { return tr(`marketing:reports.tabs.${key}`); } });

export const REPORT_TABS = [
  reportTab("overview"),
  reportTab("attribution"),
  reportTab("appointments"),
  reportTab("calls"),
  reportTab("messaging"),
  reportTab("sales"),
];

const STATUS_COLORS = { lead: "#2563eb", prospect: "hsl(var(--chart-pale))", customer: "#10b981", churned: "#ef4444", unqualified: "#94a3b8" };
export const tick = { fill: "hsl(var(--ink-3))", fontSize: 11 };
export const tooltipProps = {
  contentStyle: { background: "hsl(var(--popover))", border: "1px solid hsl(var(--line-2))", borderRadius: 8, fontSize: 12, color: "hsl(var(--ink-2))" },
  labelStyle: { color: "hsl(var(--ink-3))" },
  itemStyle: { color: "hsl(var(--ink))" },
  cursor: { fill: "hsl(var(--ink) / 0.03)", stroke: "hsl(var(--line-2))" },
};

/** Tab + date range live in the URL (?tab=&range=&from=&to=) so a report can be bookmarked or shared. */
export function useReportState() {
  const [params, setParams] = useSearchParams();
  const tab = REPORT_TABS.some((rt) => rt.key === params.get("tab")) ? params.get("tab") : "overview";
  const preset = RANGE_PRESETS.some((p) => p.key === params.get("range")) ? params.get("range") : "30d";
  const from = params.get("from") || "";
  const to = params.get("to") || "";
  const range = useMemo(() => resolveRange(preset, { from, to }), [preset, from, to]);
  const set = (patch) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === undefined || v === "") next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { replace: true });
  };
  return { tab, preset, from, to, range, params, set };
}

export function RangePicker({ state }) {
  const { t } = useTranslation("marketing");
  const { preset, from, to, set } = state;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <NativeSelect size="sm" aria-label={t("reports.range.label")} value={preset} onChange={(e) => set({ range: e.target.value })} className="w-40">
        {RANGE_PRESETS.map((p) => <option key={p.key} value={p.key}>{t(`reports.range.${p.key}`, { defaultValue: p.label })}</option>)}
      </NativeSelect>
      {preset === "custom" && (
        <>
          <label className="sr-only" htmlFor="report-from">{t("reports.range.from")}</label>
          <input id="report-from" type="date" value={from} max={to || undefined} onChange={(e) => set({ from: e.target.value })} className={`${fieldClass} h-8 w-[150px]`} />
          <span className="text-[12px] text-ink-3" aria-hidden="true">{t("reports.range.to")}</span>
          <label className="sr-only" htmlFor="report-to">{t("reports.range.toLabel")}</label>
          <input id="report-to" type="date" value={to} min={from || undefined} onChange={(e) => set({ to: e.target.value })} className={`${fieldClass} h-8 w-[150px]`} />
        </>
      )}
    </div>
  );
}

export function ExportButton({ filename, rows, columns }) {
  const { t } = useTranslation("marketing");
  return (
    <Button type="button" variant="outline" size="sm" disabled={!rows?.length} onClick={() => downloadCsv(filename, toCsv(rows, columns))}>
      <Download aria-hidden="true" className="h-3.5 w-3.5" /> {t("reports.exportCsv")}
    </Button>
  );
}

export function DataTable({ columns, rows, empty }) {
  if (!rows.length) return empty;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[13px]">
        <thead>
          <tr className="border-y border-line text-left text-[12px] text-ink-3">
            {columns.map((c) => <th key={c.label} scope="col" className={`px-5 py-2 font-medium ${c.num ? "text-right" : ""}`}>{c.label}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((r, i) => (
            <tr key={r.id || r.name || i} className="h-10">
              {columns.map((c) => {
                const v = typeof c.key === "function" ? c.key(r) : r[c.key];
                return <td key={c.label} className={`px-5 py-2 ${c.num ? "text-right tabular-nums text-ink" : "text-ink-2"}`}>{c.format ? c.format(v, r) : v}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export const ChartLegend = ({ items }) => (
  <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-ink-3">
    {items.map((it) => (
      <li key={it.label} className="flex items-center gap-1.5">
        <span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ backgroundColor: it.color }} />
        {it.label}
      </li>
    ))}
  </ul>
);

const pct = (v) => `${v}%`;

/**
 * The report body for one tab, drawn from the figures the server worked out for the date range (reportSummary,
 * functions/src/reporting/report.js assembleReport): the browser no longer downloads the records.
 * Opportunities: new ones by created date, won / lost by the date they were closed.
 * `report.currency` is the money currency (null = the sub-accounts use different currencies; amounts are added as-is),
 * `report.dealsError` a message when some opportunities failed to load, `report.paymentsAvailable` false when the
 * person can't see payments (`report.transactionsHint` says why).
 * `prefix` names the exported files; `linkBase` (sub-account only) makes KPI tiles link to their pages.
 */
export function ReportBody({ tab, report, prefix = "report", linkBase = null }) {
  const { t } = useTranslation("marketing");
  // Mixed currencies (null): plain numbers rather than a made-up "$".
  const money = (v) => (report.currency ? fmtCurrency(v, report.currency) : formatNumber(Math.round(Number(v) || 0)));
  const mixedNote = report.currency === null ? t("reports.mixedNote") : "";
  const file = (name) => `${prefix}-${name}-${new Date().toISOString().slice(0, 10)}.csv`;
  const to = (p) => (linkBase ? `${linkBase}/${p}` : undefined);

  if (tab === "attribution") {
    const r = report.attribution;
    const cols = [{ key: "name", label: t("reports.col.source") }, { key: "value", label: t("reports.col.contacts"), num: true }];
    const block = (title, description, rows, name) => (
      <Section title={title} description={description} flush actions={<ExportButton filename={file(name)} rows={rows} columns={cols} />}>
        <DataTable columns={cols} rows={rows} empty={<EmptyState compact icon={Target} title={t("reports.empty.contacts")} body={t("reports.empty.contactsBody")} />} />
      </Section>
    );
    return (
      <>
        <StatGrid className="lg:grid-cols-3">
          <StatCard label={t("reports.stat.newContacts")} icon={Users} value={formatNumber(r.total)} to={to("contacts")} />
          <StatCard label={t("reports.stat.becameCustomers")} icon={Target} value={formatNumber(r.customers)} />
          <StatCard label={t("reports.stat.sources")} icon={GitBranch} value={formatNumber(r.bySource.length)} />
        </StatGrid>
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {block(t("reports.attr.first"), t("reports.attr.firstBody"), r.firstTouch, "first-touch")}
          {block(t("reports.attr.last"), t("reports.attr.lastBody"), r.lastTouch, "last-touch")}
          {block(t("reports.attr.source"), t("reports.attr.sourceBody"), r.bySource, "source")}
          {block(t("reports.attr.utm"), t("reports.attr.utmBody"), r.byCampaign, "utm-campaigns")}
        </div>
      </>
    );
  }

  if (tab === "appointments") {
    const r = report.appointments;
    const cols = [
      { key: "name", label: t("reports.col.calendar") }, { key: "booked", label: t("reports.col.booked"), num: true }, { key: "showed", label: t("reports.col.showed"), num: true },
      { key: "noShow", label: t("reports.col.noShow"), num: true }, { key: "cancelled", label: t("reports.col.cancelled"), num: true }, { key: "upcoming", label: t("reports.col.upcoming"), num: true },
    ];
    return (
      <>
        <StatGrid>
          <StatCard label={t("reports.col.booked")} icon={CalendarCheck} value={formatNumber(r.booked)} to={to("calendars")} />
          <StatCard label={t("reports.col.showed")} icon={Users} value={formatNumber(r.showed)} hint={t("reports.stat.showRate", { n: r.showRate })} />
          <StatCard label={t("reports.col.noShow")} icon={PhoneMissed} value={formatNumber(r.noShow)} />
          <StatCard label={t("reports.col.cancelled")} icon={Clock} value={formatNumber(r.cancelled)} />
        </StatGrid>
        <Section title={t("reports.appt.byCalendar")} description={t("reports.appt.byCalendarBody")} flush actions={<ExportButton filename={file("appointments")} rows={r.byCalendar} columns={cols} />}>
          <DataTable columns={cols} rows={r.byCalendar} empty={<EmptyState compact icon={CalendarCheck} title={t("reports.empty.appointments")} body={t("reports.empty.appointmentsBody")} />} />
        </Section>
      </>
    );
  }

  if (tab === "calls") {
    const r = report.calls;
    const rows = [
      { name: t("reports.calls.inbound"), value: r.inbound }, { name: t("reports.calls.outbound"), value: r.outbound }, { name: t("reports.calls.missed"), value: r.missed },
      { name: t("reports.calls.completed"), value: r.completed }, { name: t("reports.calls.talkSeconds"), value: r.totalSeconds }, { name: t("reports.calls.avgSeconds"), value: r.avgSeconds },
    ];
    const cols = [{ key: "name", label: t("reports.col.metric") }, { key: "value", label: t("reports.col.value"), num: true }];
    return (
      <>
        <StatGrid>
          <StatCard label={t("reports.tabs.calls")} icon={Phone} value={formatNumber(r.total)} hint={t("reports.calls.split", { inbound: r.inbound, outbound: r.outbound })} />
          <StatCard label={t("reports.calls.missed")} icon={PhoneMissed} value={formatNumber(r.missed)} />
          <StatCard label={t("reports.calls.talkTime")} icon={Clock} value={formatDuration(r.totalSeconds)} />
          <StatCard label={t("reports.calls.average")} icon={Clock} value={formatDuration(r.avgSeconds)} />
        </StatGrid>
        <Section title={t("reports.calls.summary")} description={t("reports.calls.summaryBody")} flush actions={<ExportButton filename={file("calls")} rows={rows} columns={cols} />}>
          {r.total ? <DataTable columns={cols} rows={rows} /> : <EmptyState compact icon={Phone} title={t("reports.empty.calls")} body={t("reports.empty.callsBody")} />}
        </Section>
        <CallLogSection accountId={report.accountId || (linkBase.startsWith("/account/") ? linkBase.split("/")[2] : null)} />
      </>
    );
  }

  if (tab === "messaging") {
    const m = report.messaging.channels;
    const c = report.messaging.campaigns;
    const chanRows = [[t("reports.col.email"), m.email], ["SMS", m.sms], ["WhatsApp", m.whatsapp]].map(([name, v]) => ({ name, ...v }));
    const chanCols = [{ key: "name", label: t("reports.col.channel") }, { key: "outbound", label: t("reports.col.sent"), num: true }, { key: "inbound", label: t("reports.col.received"), num: true }, { key: "failed", label: t("reports.col.failed"), num: true }];
    const campCols = [
      { key: "name", label: t("reports.col.campaign") }, { key: "type", label: t("reports.col.type"), format: (v) => (v === "sms" ? "SMS" : t("reports.col.email")) },
      { key: "sent", label: t("reports.col.sent"), num: true }, { key: "delivered", label: t("reports.col.delivered"), num: true }, { key: "opened", label: t("reports.col.opened"), num: true },
      { key: "clicked", label: t("reports.col.clicked"), num: true }, { key: "bounced", label: t("reports.col.bounced"), num: true }, { key: "unsubscribed", label: t("reports.col.unsubscribed"), num: true }, { key: "spam", label: t("reports.col.spam"), num: true },
    ];
    return (
      <>
        <StatGrid>
          <StatCard label={t("reports.msg.sent")} icon={Megaphone} value={formatNumber(c.totals.sent)} to={to("marketing")} />
          <StatCard label={t("reports.msg.openRate")} icon={Percent} value={pct(c.openRate)} hint={t("reports.msg.emailCampaigns")} />
          <StatCard label={t("reports.msg.clickRate")} icon={Percent} value={pct(c.clickRate)} hint={t("reports.msg.emailCampaigns")} />
          <StatCard label={t("reports.msg.bouncedSpam")} icon={Mail} value={`${c.totals.bounced} / ${c.totals.spam}`} />
        </StatGrid>
        <Section title={t("reports.msg.conversations")} description={t("reports.msg.conversationsBody")} flush actions={<ExportButton filename={file("messages")} rows={chanRows} columns={chanCols} />}>
          <DataTable columns={chanCols} rows={chanRows} />
        </Section>
        <Section title={t("reports.msg.campaigns")} description={t("reports.msg.campaignsBody")} flush actions={<ExportButton filename={file("campaigns")} rows={c.rows} columns={campCols} />}>
          <DataTable columns={campCols} rows={c.rows} empty={<EmptyState compact icon={MessageSquare} title={t("reports.empty.campaigns")} body={t("reports.empty.campaignsBody")} />} />
        </Section>
      </>
    );
  }

  if (tab === "sales") {
    const r = report.sales;
    const rate = (v) => (v === null || v === undefined ? "—" : pct(v));
    const stageCols = [
      { key: "pipeline", label: t("reports.col.pipeline") }, { key: "stage", label: t("reports.col.stage") }, { key: "count", label: t("reports.col.opportunities"), num: true },
      { key: "open", label: t("reports.col.open"), num: true }, { key: "won", label: t("reports.col.won"), num: true }, { key: "lost", label: t("reports.col.lost"), num: true },
      { key: "value", label: t("reports.col.value"), num: true, format: money },
    ];
    const reasonCols = [{ key: "name", label: t("reports.col.lostReason") }, { key: "count", label: t("reports.col.lost"), num: true }, { key: "value", label: t("reports.col.value"), num: true, format: money }];
    const sourceCols = [{ key: "name", label: t("reports.col.source") }, { key: "count", label: t("reports.col.won"), num: true }, { key: "value", label: t("reports.col.revenue"), num: true, format: money }];
    const ownerCols = [
      { key: "name", label: t("reports.col.owner") }, { key: "won", label: t("reports.col.won"), num: true }, { key: "wonValue", label: t("reports.col.wonValue"), num: true, format: money },
      { key: "lost", label: t("reports.col.lost"), num: true }, { key: "winRate", label: t("reports.col.winRate"), num: true, format: rate },
      { key: "open", label: t("reports.col.openNow"), num: true }, { key: "openValue", label: t("reports.col.openValue"), num: true, format: money },
    ];
    const dealsNote = report.dealsError ? (
      <div role="alert" className="rounded-xl border border-amber-500/25 bg-amber-500/10 px-4 py-3 text-[13px] text-amber-300">{report.dealsError}</div>
    ) : null;
    return (
      <>
        {dealsNote}
        <StatGrid>
          <StatCard label={t("reports.sales.openPipeline")} icon={GitBranch} value={money(r.open.value)} hint={t("reports.sales.openHint", { count: r.open.count })} to={to("opportunities")} />
          <StatCard label={t("reports.col.won")} icon={DollarSign} value={money(r.won.value)} hint={`${t("reports.sales.wonHint", { count: r.won.count })}${mixedNote ? ` · ${mixedNote}` : ""}`} />
          <StatCard label={t("reports.sales.winRate")} icon={Percent} value={rate(r.winRate)} hint={`${t("reports.sales.wonLost", { won: r.won.count, lost: r.lost.count })}${r.abandoned.count ? ` · ${t("reports.sales.abandonedNot", { count: r.abandoned.count })}` : ""}`} />
          <StatCard label={t("reports.sales.collected")} icon={DollarSign} value={report.paymentsAvailable ? fmtCents(r.collectedCents, report.currency) : "—"} hint={report.paymentsAvailable ? `${t("reports.sales.payments", { count: r.paymentsCount })}${r.refundedCents ? ` · ${t("reports.sales.refunded", { amount: fmtCents(r.refundedCents, report.currency) })}` : ""}` : report.transactionsHint || t("reports.sales.notAvailable")} to={to("payments")} />
        </StatGrid>
        <StatGrid>
          <StatCard label={t("reports.col.lost")} icon={XCircle} value={money(r.lost.value)} hint={`${t("reports.sales.lostN", { count: r.lost.count })}${r.abandoned.count ? ` · ${t("reports.sales.abandoned", { count: r.abandoned.count, amount: money(r.abandoned.value) })}` : ""}`} />
          <StatCard label={t("reports.sales.avgDeal")} icon={Trophy} value={r.avgDealSize === null ? "—" : money(r.avgDealSize)} hint={t("reports.sales.avgDealHint")} />
          <StatCard label={t("reports.sales.avgDays")} icon={Timer} value={r.avgDaysToClose === null ? "—" : formatNumber(r.avgDaysToClose)} hint={t("reports.sales.avgDaysHint")} />
          <StatCard label={t("reports.stat.newOpps")} icon={GitBranch} value={formatNumber(r.created)} hint={t("reports.sales.createdHint")} />
        </StatGrid>
        <Section title={t("reports.sales.byStage")} description={t("reports.sales.byStageBody")} flush actions={<ExportButton filename={file("opportunities")} rows={r.byStage} columns={stageCols} />}>
          <DataTable columns={stageCols} rows={r.byStage} empty={<EmptyState compact icon={GitBranch} title={t("reports.empty.opps")} body={t("reports.empty.oppsBody")} />} />
        </Section>
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          <Section title={t("reports.sales.lostReasons")} description={t("reports.sales.lostReasonsBody")} flush actions={<ExportButton filename={file("lost-reasons")} rows={r.lostReasons} columns={reasonCols} />}>
            <DataTable columns={reasonCols} rows={r.lostReasons} empty={<EmptyState compact icon={XCircle} title={t("reports.empty.lost")} body={t("reports.empty.lostBody")} />} />
          </Section>
          <Section title={t("reports.sales.bySource")} description={t("reports.sales.bySourceBody")} flush actions={<ExportButton filename={file("revenue-by-source")} rows={r.bySource} columns={sourceCols} />}>
            <DataTable columns={sourceCols} rows={r.bySource} empty={<EmptyState compact icon={Target} title={t("reports.empty.won")} body={t("reports.empty.wonBody")} />} />
          </Section>
        </div>
        <Section title={t("reports.sales.byOwner")} description={t("reports.sales.byOwnerBody")} flush actions={<ExportButton filename={file("sales-by-owner")} rows={r.byOwner} columns={ownerCols} />}>
          <DataTable columns={ownerCols} rows={r.byOwner} empty={<EmptyState compact icon={Users} title={t("reports.empty.noOpps")} body={t("reports.empty.noOppsBody")} />} />
        </Section>
      </>
    );
  }

  // overview: new contacts, won value (by won month) and new pipeline value (by created month) per month
  const o = report.overview;
  const monthly = o.monthly;
  const statusData = o.statusData;
  const camp = { rows: o.campaignRows };
  const wonRevenue = o.wonRevenue;
  const monthCols = [
    { key: "month", label: t("reports.col.month") }, { key: "contacts", label: t("reports.col.newContacts") },
    { key: "won", label: t("reports.col.wonValue") }, { key: "created", label: t("reports.col.newPipelineValue") },
  ];
  return (
    <>
      {report.dealsError && (
        <div role="alert" className="rounded-xl border border-amber-500/25 bg-amber-500/10 px-4 py-3 text-[13px] text-amber-300">{report.dealsError}</div>
      )}
      <StatGrid className="lg:grid-cols-3">
        <StatCard label={t("reports.stat.newContacts")} icon={Users} value={formatNumber(o.contacts)} to={to("contacts")} />
        <StatCard label={t("reports.stat.newOpps")} icon={GitBranch} value={formatNumber(o.opportunities)} to={to("opportunities")} />
        <StatCard label={t("reports.overview.revenueWon")} icon={DollarSign} value={money(wonRevenue)} hint={mixedNote || t("reports.overview.revenueWonHint")} className="col-span-2 lg:col-span-1" />
      </StatGrid>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        <Section
          className="lg:col-span-2"
          title={t("reports.overview.growth")}
          description={t("reports.overview.growthBody")}
          actions={<><ChartLegend items={[{ label: t("reports.col.contacts"), color: "#2563eb" }, { label: t("reports.col.wonValue"), color: "#10b981" }, { label: t("reports.overview.newPipeline"), color: "hsl(var(--ink-3))" }]} /><ExportButton filename={file("growth")} rows={monthly} columns={monthCols} /></>}
        >
          {monthly.some((m) => m.contacts || m.won || m.created) ? (
            <ResponsiveContainer width="100%" height={240}>
              <LineChart data={monthly} margin={{ top: 8, right: 0, left: -12, bottom: 0 }}>
                <CartesianGrid stroke="hsl(var(--line))" vertical={false} />
                <XAxis dataKey="month" tick={tick} tickLine={false} axisLine={false} dy={6} />
                <YAxis yAxisId="left" tick={tick} tickLine={false} axisLine={false} allowDecimals={false} />
                <YAxis yAxisId="right" orientation="right" tick={tick} tickLine={false} axisLine={false} />
                <Tooltip {...tooltipProps} formatter={(v, name) => (name === t("reports.col.contacts") ? v : money(v))} />
                <Line yAxisId="left" type="monotone" dataKey="contacts" stroke="#2563eb" strokeWidth={2} dot={monthly.length < 3 ? { r: 3, fill: "#2563eb", strokeWidth: 0 } : false} name={t("reports.col.contacts")} />
                <Line yAxisId="right" type="monotone" dataKey="won" stroke="#10b981" strokeWidth={2} dot={monthly.length < 3 ? { r: 3, fill: "#10b981", strokeWidth: 0 } : false} name={t("reports.col.wonValue")} />
                <Line yAxisId="right" type="monotone" dataKey="created" stroke="hsl(var(--ink-3))" strokeWidth={1.5} strokeDasharray="4 4" dot={monthly.length < 3 ? { r: 3, fill: "hsl(var(--ink-3))", strokeWidth: 0 } : false} name={t("reports.overview.newPipeline")} />
              </LineChart>
            </ResponsiveContainer>
          ) : (
            <EmptyState compact icon={LineChartIcon} title={t("reports.empty.growth")} body={t("reports.empty.growthBody")} />
          )}
        </Section>

        <Section title={t("reports.overview.byStatus")}>
          {statusData.length > 0 ? (
            <>
              <ResponsiveContainer width="100%" height={180}>
                <PieChart>
                  <Pie data={statusData} cx="50%" cy="50%" innerRadius={52} outerRadius={72} dataKey="value" paddingAngle={2} stroke="none">
                    {statusData.map((d) => <Cell key={d.name} fill={STATUS_COLORS[d.name] || "hsl(var(--chart-quiet))"} />)}
                  </Pie>
                  <Tooltip {...tooltipProps} />
                </PieChart>
              </ResponsiveContainer>
              <ul className="mt-2 divide-y divide-line border-t border-line">
                {statusData.map((d) => (
                  <li key={d.name} className="flex items-center justify-between py-2 text-[13px]">
                    <span className="flex items-center gap-2 capitalize text-ink-2">
                      <span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ backgroundColor: STATUS_COLORS[d.name] || "hsl(var(--chart-quiet))" }} />
                      {d.name}
                    </span>
                    <span className="tabular-nums text-ink">{d.value}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <EmptyState compact icon={Users} title={t("reports.empty.statuses")} body={t("reports.empty.statusesBody")} />
          )}
        </Section>

        <Section
          className="lg:col-span-3"
          title={t("reports.overview.campaigns")}
          description={t("reports.overview.campaignsBody")}
          actions={camp.rows.length > 0 ? <ChartLegend items={[{ label: t("reports.col.sent"), color: "hsl(var(--line-2))" }, { label: t("reports.col.opened"), color: "#2563eb" }, { label: t("reports.col.clicked"), color: "hsl(var(--chart-pale))" }]} /> : null}
        >
          {camp.rows.length > 0 ? (
            <ResponsiveContainer width="100%" height={260}>
              <BarChart data={camp.rows} margin={{ top: 8, right: 0, left: -12, bottom: 0 }} barGap={2}>
                <CartesianGrid stroke="hsl(var(--line))" vertical={false} />
                <XAxis dataKey="name" tick={tick} tickLine={false} axisLine={false} dy={6} />
                <YAxis tick={tick} tickLine={false} axisLine={false} allowDecimals={false} />
                <Tooltip {...tooltipProps} />
                <Bar dataKey="sent" fill="hsl(var(--line-2))" name={t("reports.col.sent")} radius={[3, 3, 0, 0]} maxBarSize={28} />
                <Bar dataKey="opened" fill="#2563eb" name={t("reports.col.opened")} radius={[3, 3, 0, 0]} maxBarSize={28} />
                <Bar dataKey="clicked" fill="hsl(var(--chart-pale))" name={t("reports.col.clicked")} radius={[3, 3, 0, 0]} maxBarSize={28} />
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <EmptyState compact icon={Megaphone} title={t("reports.empty.campaigns")} body={t("reports.empty.campaignsBody")} />
          )}
        </Section>
      </div>
    </>
  );
}

function CallLogSection({ accountId }) {
  const { t } = useTranslation("marketing");
  const [calls, setCalls] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState("all"); // "all" | "inbound" | "outbound" | "missed"
  const [search, setSearch] = useState("");

  useEffect(() => {
    if (!accountId) return;
    setLoading(true);
    loadOfType(accountId, "call", { max: 300 })
      .then(({ items }) => {
        const list = items
          .sort((a, b) => new Date(b.created_date || b.created_at || b.timestamp || 0) - new Date(a.created_date || a.created_at || a.timestamp || 0))
          .slice(0, 100);
        setCalls(list);
      })
      .catch((e) => {
        console.warn("Failed to load call activity:", e);
        setCalls([]);
      })
      .finally(() => setLoading(false));
  }, [accountId]);

  const filtered = useMemo(() => {
    return calls.filter((c) => {
      const isInbound = c.direction === "inbound" || c.call_direction === "inbound";
      const isMissed = c.call_status === "no-answer" || c.call_status === "busy" || c.call_status === "failed" || c.call_status === "canceled" || c.status === "missed";
      if (filter === "inbound" && !isInbound) return false;
      if (filter === "outbound" && isInbound) return false;
      if (filter === "missed" && !isMissed) return false;
      if (search.trim()) {
        const queryStr = search.toLowerCase();
        const corpus = `${c.contact_name || ""} ${c.from_number || ""} ${c.to_number || ""} ${c.title || ""}`.toLowerCase();
        if (!corpus.includes(queryStr)) return false;
      }
      return true;
    });
  }, [calls, filter, search]);

  const exportRows = filtered.map((c) => ({
    date: formatDateTime(c.created_date || c.created_at || c.timestamp || Date.now()),
    direction: c.direction || c.call_direction || "outbound",
    contact: c.contact_name || "Unknown",
    from: c.from_number || "—",
    to: c.to_number || "—",
    status: c.call_status || c.status || "completed",
    duration: c.duration ? `${c.duration}s` : "0s"
  }));
  const exportCols = [
    { key: "date", label: t("reports.log.date") },
    { key: "direction", label: t("reports.log.direction") },
    { key: "contact", label: t("reports.log.contact") },
    { key: "from", label: t("reports.range.from") },
    { key: "to", label: t("reports.range.toLabel") },
    { key: "status", label: t("reports.log.status") },
    { key: "duration", label: t("reports.log.duration") }
  ];

  return (
    <Section
      flush
      title={t("reports.log.title")}
      description={t("reports.log.body")}
      actions={<ExportButton filename="call-logs.csv" rows={exportRows} columns={exportCols} />}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-2.5">
        <div className="flex items-center gap-1">
          {["all", "inbound", "outbound", "missed"].map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setFilter(k)}
              className={cn(
                "rounded px-2.5 py-1 text-xs font-medium capitalize transition-colors",
                filter === k ? "bg-surface-4 text-ink font-semibold" : "text-ink-3 hover:bg-surface-2 hover:text-ink"
              )}
            >
              {t(`reports.log.filter.${k}`)}
            </button>
          ))}
        </div>
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t("reports.log.filterPlaceholder")}
          className="h-7 w-48 rounded border border-line-2 bg-surface-2 px-2 text-xs text-ink placeholder:text-ink-4 focus:outline-none focus:ring-1 focus:ring-primary/40"
        />
      </div>

      {loading ? (
        <p className="py-8 text-center text-xs text-ink-3">{t("reports.log.loading")}</p>
      ) : filtered.length === 0 ? (
        <EmptyState compact icon={Phone} title={t("reports.log.none")} body={t("reports.log.noneBody")} />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-line bg-surface-2/40 text-ink-3">
                <th className="px-4 py-2 font-medium">{t("reports.log.date")}</th>
                <th className="px-4 py-2 font-medium">{t("reports.log.direction")}</th>
                <th className="px-4 py-2 font-medium">{t("reports.log.contact")}</th>
                <th className="px-4 py-2 font-medium">{t("reports.log.number")}</th>
                <th className="px-4 py-2 font-medium">{t("reports.log.status")}</th>
                <th className="px-4 py-2 font-medium">{t("reports.log.duration")}</th>
                <th className="px-4 py-2 font-medium text-right">{t("reports.log.recording")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {filtered.map((c) => {
                const isInbound = c.direction === "inbound" || c.call_direction === "inbound";
                const isMissed = c.call_status === "no-answer" || c.call_status === "busy" || c.call_status === "failed";
                const audioUrl = c.recording_url || c.media_url || null;
                return (
                  <tr key={c.id} className="hover:bg-surface-2/60 transition-colors">
                    <td className="px-4 py-2.5 text-ink-2 tabular-nums whitespace-nowrap">
                      {formatDate(c.created_date || c.created_at || c.timestamp || Date.now(), { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                    </td>
                    <td className="px-4 py-2.5">
                      <span className={cn(
                        "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium capitalize",
                        isInbound ? "bg-emerald-500/10 text-emerald-300" : "bg-blue-500/10 text-blue-300"
                      )}>
                        {isInbound ? <PhoneIncoming className="w-3 h-3" /> : <PhoneOutgoing className="w-3 h-3" />}
                        {isInbound ? t("reports.calls.inbound") : t("reports.calls.outbound")}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 font-medium text-ink">
                      {c.contact_name || t("reports.log.unknown")}
                    </td>
                    <td className="px-4 py-2.5 text-ink-3 font-mono text-[11.5px]">
                      {isInbound ? (c.from_number || "—") : (c.to_number || "—")}
                    </td>
                    <td className="px-4 py-2.5">
                      <span className={cn(
                        "rounded px-1.5 py-0.5 text-[11px] font-medium capitalize",
                        isMissed ? "bg-red-500/10 text-red-300" : "bg-surface-3 text-ink-2"
                      )}>
                        {c.call_status || c.status || t("reports.calls.completed")}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 tabular-nums text-ink-2">
                      {c.duration ? formatCallDuration(Number(c.duration)) : "00:00"}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {audioUrl ? (
                        <audio controls className="h-6 w-44 inline-block" src={audioUrl}>
                          {t("reports.log.noAudioSupport")}
                        </audio>
                      ) : (
                        <span className="text-ink-4">{t("reports.log.noAudio")}</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

export function ReportSkeleton() {
  return (
    <>
      <StatGrid>{[0, 1, 2, 3].map((i) => <div key={i} className="panel h-[106px] animate-pulse" />)}</StatGrid>
      <div className="grid gap-3 lg:grid-cols-2">{[0, 1].map((i) => <div key={i} className="panel h-72 animate-pulse" />)}</div>
    </>
  );
}
