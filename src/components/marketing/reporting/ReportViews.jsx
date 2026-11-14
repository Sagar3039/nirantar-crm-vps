import { useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, PieChart, Pie, Cell, BarChart, Bar } from "recharts";
import {
  Users, GitBranch, DollarSign, LineChart as LineChartIcon, Megaphone, Download, CalendarCheck, Phone, Mail,
  Target, PhoneMissed, Clock, Percent, MessageSquare,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Section, StatCard, StatGrid, EmptyState, NativeSelect, fieldClass } from "@/components/app/kit";
import {
  RANGE_PRESETS, resolveRange, filterByRange, growthByMonth, campaignReport, attributionReport, appointmentReport,
  callReport, messagingReport, salesReport, toCsv, downloadCsv, formatDuration, fmtMoney, fmtCents, isMessageCampaign,
} from "./reportData";

export const REPORT_TABS = [
  { key: "overview", label: "Overview" },
  { key: "attribution", label: "Attribution" },
  { key: "appointments", label: "Appointments" },
  { key: "calls", label: "Calls" },
  { key: "messaging", label: "Email & SMS" },
  { key: "sales", label: "Opportunities & Sales" },
];

const STATUS_COLORS = { lead: "#2563eb", prospect: "#93c5fd", customer: "#10b981", churned: "#ef4444" };
const tick = { fill: "#8a8f98", fontSize: 11 };
const tooltipProps = {
  contentStyle: { background: "#141516", border: "1px solid #34343a", borderRadius: 8, fontSize: 12, color: "#d0d6e0" },
  labelStyle: { color: "#8a8f98" },
  itemStyle: { color: "#f7f8f8" },
  cursor: { fill: "rgba(255,255,255,0.03)", stroke: "#34343a" },
};

/** Tab + date range live in the URL (?tab=&range=&from=&to=) so a report can be bookmarked or shared. */
export function useReportState() {
  const [params, setParams] = useSearchParams();
  const tab = REPORT_TABS.some((t) => t.key === params.get("tab")) ? params.get("tab") : "overview";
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
  const { preset, from, to, set } = state;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <NativeSelect size="sm" aria-label="Date range" value={preset} onChange={(e) => set({ range: e.target.value })} className="w-40">
        {RANGE_PRESETS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
      </NativeSelect>
      {preset === "custom" && (
        <>
          <label className="sr-only" htmlFor="report-from">From</label>
          <input id="report-from" type="date" value={from} max={to || undefined} onChange={(e) => set({ from: e.target.value })} className={`${fieldClass} h-8 w-[150px]`} />
          <span className="text-[12px] text-ink-3" aria-hidden="true">to</span>
          <label className="sr-only" htmlFor="report-to">To</label>
          <input id="report-to" type="date" value={to} min={from || undefined} onChange={(e) => set({ to: e.target.value })} className={`${fieldClass} h-8 w-[150px]`} />
        </>
      )}
    </div>
  );
}

export function ExportButton({ filename, rows, columns }) {
  return (
    <Button type="button" variant="outline" size="sm" disabled={!rows?.length} onClick={() => downloadCsv(filename, toCsv(rows, columns))}>
      <Download aria-hidden="true" className="h-3.5 w-3.5" /> Export CSV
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

const Legend = ({ items }) => (
  <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-ink-3">
    {items.map((it) => (
      <li key={it.label} className="flex items-center gap-1.5">
        <span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ backgroundColor: it.color }} />
        {it.label}
      </li>
    ))}
  </ul>
);

const ACTIVITY_DATE = ["created_date", "created_at", "timestamp"];
const APPT_DATE = ["start_time", "created_at", "created_date"];
const pct = (v) => `${v}%`;

/**
 * The report body for one tab. `data` holds raw docs; everything is filtered by the date range here.
 * `prefix` names the exported files; `linkBase` (sub-account only) makes KPI tiles link to their pages.
 */
export function ReportBody({ tab, range, data, prefix = "report", linkBase = null }) {
  const f = useMemo(() => ({
    contacts: filterByRange(data.contacts, range),
    deals: filterByRange(data.deals, range),
    campaigns: filterByRange((data.campaigns || []).filter(isMessageCampaign), range, ["last_dispatched_at", "created_at", "created_date", "updated_at"]),
    appointments: filterByRange(data.appointments, range, APPT_DATE),
    activities: filterByRange(data.activities, range, ACTIVITY_DATE),
    transactions: filterByRange(data.transactions, range, ["created_at"]),
  }), [data, range]);
  const file = (name) => `${prefix}-${name}-${new Date().toISOString().slice(0, 10)}.csv`;
  const to = (p) => (linkBase ? `${linkBase}/${p}` : undefined);

  if (tab === "attribution") {
    const r = attributionReport(f.contacts);
    const cols = [{ key: "name", label: "Source" }, { key: "value", label: "Contacts", num: true }];
    const block = (title, description, rows, name) => (
      <Section title={title} description={description} flush actions={<ExportButton filename={file(name)} rows={rows} columns={cols} />}>
        <DataTable columns={cols} rows={rows} empty={<EmptyState compact icon={Target} title="No contacts in this range" body="Pick a wider date range, or add contacts with a source." />} />
      </Section>
    );
    return (
      <>
        <StatGrid className="lg:grid-cols-3">
          <StatCard label="New Contacts" icon={Users} value={r.total.toLocaleString()} to={to("contacts")} />
          <StatCard label="Became Customers" icon={Target} value={r.customers.toLocaleString()} />
          <StatCard label="Sources" icon={GitBranch} value={r.bySource.length.toLocaleString()} />
        </StatGrid>
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {block("First Touch", "Where contacts first came from (UTM source / medium, or the contact source)", r.firstTouch, "first-touch")}
          {block("Last Touch", "The most recent touch recorded before converting", r.lastTouch, "last-touch")}
          {block("Contact Source", "The source field on each contact", r.bySource, "source")}
          {block("UTM Campaigns", "Contacts that arrived with a utm_campaign", r.byCampaign, "utm-campaigns")}
        </div>
      </>
    );
  }

  if (tab === "appointments") {
    const r = appointmentReport(f.appointments, data.calendarNames || {});
    const cols = [
      { key: "name", label: "Calendar" }, { key: "booked", label: "Booked", num: true }, { key: "showed", label: "Showed", num: true },
      { key: "noShow", label: "No-show", num: true }, { key: "cancelled", label: "Cancelled", num: true }, { key: "upcoming", label: "Upcoming / open", num: true },
    ];
    return (
      <>
        <StatGrid>
          <StatCard label="Booked" icon={CalendarCheck} value={r.booked.toLocaleString()} to={to("calendars")} />
          <StatCard label="Showed" icon={Users} value={r.showed.toLocaleString()} hint={`Show rate ${r.showRate}%`} />
          <StatCard label="No-show" icon={PhoneMissed} value={r.noShow.toLocaleString()} />
          <StatCard label="Cancelled" icon={Clock} value={r.cancelled.toLocaleString()} />
        </StatGrid>
        <Section title="By Calendar" description="Appointments whose start time falls in the range" flush actions={<ExportButton filename={file("appointments")} rows={r.byCalendar} columns={cols} />}>
          <DataTable columns={cols} rows={r.byCalendar} empty={<EmptyState compact icon={CalendarCheck} title="No appointments in this range" body="Bookings from your calendars show up here with their outcome." />} />
        </Section>
      </>
    );
  }

  if (tab === "calls") {
    const r = callReport(f.activities);
    const rows = [
      { name: "Inbound", value: r.inbound }, { name: "Outbound", value: r.outbound }, { name: "Missed", value: r.missed },
      { name: "Completed", value: r.completed }, { name: "Total talk time (seconds)", value: r.totalSeconds }, { name: "Average call (seconds)", value: r.avgSeconds },
    ];
    const cols = [{ key: "name", label: "Metric" }, { key: "value", label: "Value", num: true }];
    return (
      <>
        <StatGrid>
          <StatCard label="Calls" icon={Phone} value={r.total.toLocaleString()} hint={`${r.inbound} inbound · ${r.outbound} outbound`} />
          <StatCard label="Missed" icon={PhoneMissed} value={r.missed.toLocaleString()} />
          <StatCard label="Talk Time" icon={Clock} value={formatDuration(r.totalSeconds)} />
          <StatCard label="Average Call" icon={Clock} value={formatDuration(r.avgSeconds)} />
        </StatGrid>
        <Section title="Call Summary" description="Calls placed and received through your phone numbers" flush actions={<ExportButton filename={file("calls")} rows={rows} columns={cols} />}>
          {r.total ? <DataTable columns={cols} rows={rows} /> : <EmptyState compact icon={Phone} title="No calls in this range" body="Calls made or received in the dialer are counted here." />}
        </Section>
      </>
    );
  }

  if (tab === "messaging") {
    const m = messagingReport(f.activities);
    const c = campaignReport(f.campaigns);
    const chanRows = [["Email", m.email], ["SMS", m.sms], ["WhatsApp", m.whatsapp]].map(([name, v]) => ({ name, ...v }));
    const chanCols = [{ key: "name", label: "Channel" }, { key: "outbound", label: "Sent", num: true }, { key: "inbound", label: "Received", num: true }, { key: "failed", label: "Failed", num: true }];
    const campCols = [
      { key: "name", label: "Campaign" }, { key: "type", label: "Type", format: (v) => (v === "sms" ? "SMS" : "Email") },
      { key: "sent", label: "Sent", num: true }, { key: "delivered", label: "Delivered", num: true }, { key: "opened", label: "Opened", num: true },
      { key: "clicked", label: "Clicked", num: true }, { key: "bounced", label: "Bounced", num: true }, { key: "unsubscribed", label: "Unsubscribed", num: true }, { key: "spam", label: "Spam", num: true },
    ];
    return (
      <>
        <StatGrid>
          <StatCard label="Campaign Messages Sent" icon={Megaphone} value={c.totals.sent.toLocaleString()} to={to("marketing")} />
          <StatCard label="Open Rate" icon={Percent} value={pct(c.openRate)} hint="Email campaigns" />
          <StatCard label="Click Rate" icon={Percent} value={pct(c.clickRate)} hint="Email campaigns" />
          <StatCard label="Bounced / Spam" icon={Mail} value={`${c.totals.bounced} / ${c.totals.spam}`} />
        </StatGrid>
        <Section title="Conversations" description="One-to-one messages sent and received" flush actions={<ExportButton filename={file("messages")} rows={chanRows} columns={chanCols} />}>
          <DataTable columns={chanCols} rows={chanRows} />
        </Section>
        <Section title="Campaigns" description="Email and SMS campaigns sent in this range" flush actions={<ExportButton filename={file("campaigns")} rows={c.rows} columns={campCols} />}>
          <DataTable columns={campCols} rows={c.rows} empty={<EmptyState compact icon={MessageSquare} title="No campaigns in this range" body="Send a campaign from Marketing and its results show up here." />} />
        </Section>
      </>
    );
  }

  if (tab === "sales") {
    const r = salesReport(f.deals, f.transactions, data.pipelineNames || {});
    const cols = [{ key: "pipeline", label: "Pipeline" }, { key: "stage", label: "Stage" }, { key: "count", label: "Opportunities", num: true }, { key: "value", label: "Value", num: true, format: fmtMoney }];
    return (
      <>
        <StatGrid>
          <StatCard label="Open Pipeline" icon={GitBranch} value={fmtMoney(r.open.value)} hint={`${r.open.count} open`} to={to("opportunities")} />
          <StatCard label="Won" icon={DollarSign} value={fmtMoney(r.won.value)} hint={`${r.won.count} won · ${r.lost.count} lost`} />
          <StatCard label="Win Rate" icon={Percent} value={pct(r.winRate)} />
          <StatCard label="Payments Collected" icon={DollarSign} value={data.transactions ? fmtCents(r.collectedCents) : "—"} hint={data.transactions ? `${r.paymentsCount} payments${r.refundedCents ? ` · ${fmtCents(r.refundedCents)} refunded` : ""}` : data.transactionsHint || "Not available"} to={to("payments")} />
        </StatGrid>
        <Section title="Opportunities by Stage" description="Opportunities created in this range" flush actions={<ExportButton filename={file("opportunities")} rows={r.byStage} columns={cols} />}>
          <DataTable columns={cols} rows={r.byStage} empty={<EmptyState compact icon={GitBranch} title="No opportunities in this range" body="Opportunities added to a pipeline are counted by stage here." />} />
        </Section>
      </>
    );
  }

  // overview
  const monthly = growthByMonth(f.contacts, f.deals, range?.from && range?.to ? range : null);
  const statusData = ["lead", "prospect", "customer", "churned"].map((s) => ({ name: s, value: f.contacts.filter((c) => c.status === s).length })).filter((d) => d.value > 0);
  const camp = campaignReport(f.campaigns);
  const wonRevenue = f.deals.filter((d) => d.status === "won").reduce((s, d) => s + (Number(d.value) || 0), 0);
  const monthCols = [{ key: "month", label: "Month" }, { key: "contacts", label: "New contacts" }, { key: "revenue", label: "Deal value" }];
  return (
    <>
      <StatGrid className="lg:grid-cols-3">
        <StatCard label="New Contacts" icon={Users} value={f.contacts.length.toLocaleString()} to={to("contacts")} />
        <StatCard label="New Opportunities" icon={GitBranch} value={f.deals.length.toLocaleString()} to={to("opportunities")} />
        <StatCard label="Revenue Won" icon={DollarSign} value={fmtMoney(wonRevenue)} className="col-span-2 lg:col-span-1" />
      </StatGrid>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        <Section
          className="lg:col-span-2"
          title="Growth by Month"
          description="New contacts and opportunity value created each month"
          actions={<><Legend items={[{ label: "Contacts", color: "#2563eb" }, { label: "Deal value", color: "#8a8f98" }]} /><ExportButton filename={file("growth")} rows={monthly} columns={monthCols} /></>}
        >
          {monthly.some((m) => m.contacts || m.revenue) ? (
            <ResponsiveContainer width="100%" height={240}>
              <LineChart data={monthly} margin={{ top: 8, right: 0, left: -12, bottom: 0 }}>
                <CartesianGrid stroke="#23252a" vertical={false} />
                <XAxis dataKey="month" tick={tick} tickLine={false} axisLine={false} dy={6} />
                <YAxis yAxisId="left" tick={tick} tickLine={false} axisLine={false} allowDecimals={false} />
                <YAxis yAxisId="right" orientation="right" tick={tick} tickLine={false} axisLine={false} />
                <Tooltip {...tooltipProps} />
                <Line yAxisId="left" type="monotone" dataKey="contacts" stroke="#2563eb" strokeWidth={2} dot={monthly.length < 3 ? { r: 3, fill: "#2563eb", strokeWidth: 0 } : false} name="Contacts" />
                <Line yAxisId="right" type="monotone" dataKey="revenue" stroke="#8a8f98" strokeWidth={1.5} strokeDasharray="4 4" dot={monthly.length < 3 ? { r: 3, fill: "#8a8f98", strokeWidth: 0 } : false} name="Deal value" />
              </LineChart>
            </ResponsiveContainer>
          ) : (
            <EmptyState compact icon={LineChartIcon} title="No growth in this range" body="Add contacts or opportunities, or pick a wider date range." />
          )}
        </Section>

        <Section title="Contacts by Status">
          {statusData.length > 0 ? (
            <>
              <ResponsiveContainer width="100%" height={180}>
                <PieChart>
                  <Pie data={statusData} cx="50%" cy="50%" innerRadius={52} outerRadius={72} dataKey="value" paddingAngle={2} stroke="none">
                    {statusData.map((d) => <Cell key={d.name} fill={STATUS_COLORS[d.name] || "#62666d"} />)}
                  </Pie>
                  <Tooltip {...tooltipProps} />
                </PieChart>
              </ResponsiveContainer>
              <ul className="mt-2 divide-y divide-line border-t border-line">
                {statusData.map((d) => (
                  <li key={d.name} className="flex items-center justify-between py-2 text-[13px]">
                    <span className="flex items-center gap-2 capitalize text-ink-2">
                      <span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ backgroundColor: STATUS_COLORS[d.name] || "#62666d" }} />
                      {d.name}
                    </span>
                    <span className="tabular-nums text-ink">{d.value}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <EmptyState compact icon={Users} title="No contact statuses yet" body="Set a status on contacts to see the split here." />
          )}
        </Section>

        <Section
          className="lg:col-span-3"
          title="Campaign Performance"
          description="Sent, opened and clicked per email / SMS campaign"
          actions={camp.rows.length > 0 ? <Legend items={[{ label: "Sent", color: "#34343a" }, { label: "Opened", color: "#2563eb" }, { label: "Clicked", color: "#93c5fd" }]} /> : null}
        >
          {camp.rows.length > 0 ? (
            <ResponsiveContainer width="100%" height={260}>
              <BarChart data={camp.rows} margin={{ top: 8, right: 0, left: -12, bottom: 0 }} barGap={2}>
                <CartesianGrid stroke="#23252a" vertical={false} />
                <XAxis dataKey="name" tick={tick} tickLine={false} axisLine={false} dy={6} />
                <YAxis tick={tick} tickLine={false} axisLine={false} allowDecimals={false} />
                <Tooltip {...tooltipProps} />
                <Bar dataKey="sent" fill="#34343a" name="Sent" radius={[3, 3, 0, 0]} maxBarSize={28} />
                <Bar dataKey="opened" fill="#2563eb" name="Opened" radius={[3, 3, 0, 0]} maxBarSize={28} />
                <Bar dataKey="clicked" fill="#93c5fd" name="Clicked" radius={[3, 3, 0, 0]} maxBarSize={28} />
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <EmptyState compact icon={Megaphone} title="No campaigns in this range" body="Send a campaign from Marketing and its results show up here." />
          )}
        </Section>
      </div>
    </>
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
