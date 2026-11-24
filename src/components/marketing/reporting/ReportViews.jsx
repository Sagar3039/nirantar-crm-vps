import { useMemo, useState, useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, PieChart, Pie, Cell, BarChart, Bar } from "recharts";
import {
  Users, GitBranch, DollarSign, LineChart as LineChartIcon, Megaphone, Download, CalendarCheck, Phone, Mail,
  Target, PhoneMissed, Clock, Percent, MessageSquare, XCircle, Trophy, Timer, PhoneIncoming, PhoneOutgoing,
} from "lucide-react";
import { collection, query, where, getDocs } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { cn } from "@/lib/utils";
import { formatCallDuration } from "@/lib/callUtils";
import { Button } from "@/components/ui/button";
import { Section, StatCard, StatGrid, EmptyState, NativeSelect, fieldClass } from "@/components/app/kit";
import { RANGE_PRESETS, resolveRange, toCsv, downloadCsv, formatDuration, fmtCurrency, fmtCents } from "./reportData";

export const REPORT_TABS = [
  { key: "overview", label: "Overview" },
  { key: "attribution", label: "Attribution" },
  { key: "appointments", label: "Appointments" },
  { key: "calls", label: "Calls" },
  { key: "messaging", label: "Email & SMS" },
  { key: "sales", label: "Opportunities & Sales" },
];

const STATUS_COLORS = { lead: "#2563eb", prospect: "#93c5fd", customer: "#10b981", churned: "#ef4444", unqualified: "#94a3b8" };
export const tick = { fill: "#8a8f98", fontSize: 11 };
export const tooltipProps = {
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
  // Mixed currencies (null): plain numbers rather than a made-up "$".
  const money = (v) => (report.currency ? fmtCurrency(v, report.currency) : Math.round(Number(v) || 0).toLocaleString());
  const mixedNote = report.currency === null ? "Amounts in different currencies are added together." : "";
  const file = (name) => `${prefix}-${name}-${new Date().toISOString().slice(0, 10)}.csv`;
  const to = (p) => (linkBase ? `${linkBase}/${p}` : undefined);

  if (tab === "attribution") {
    const r = report.attribution;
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
    const r = report.appointments;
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
    const r = report.calls;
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
        <CallLogSection accountId={report.accountId || (linkBase.startsWith("/account/") ? linkBase.split("/")[2] : null)} />
      </>
    );
  }

  if (tab === "messaging") {
    const m = report.messaging.channels;
    const c = report.messaging.campaigns;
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
    const r = report.sales;
    const rate = (v) => (v === null || v === undefined ? "—" : pct(v));
    const stageCols = [
      { key: "pipeline", label: "Pipeline" }, { key: "stage", label: "Stage" }, { key: "count", label: "Opportunities", num: true },
      { key: "open", label: "Open", num: true }, { key: "won", label: "Won", num: true }, { key: "lost", label: "Lost", num: true },
      { key: "value", label: "Value", num: true, format: money },
    ];
    const reasonCols = [{ key: "name", label: "Lost reason" }, { key: "count", label: "Lost", num: true }, { key: "value", label: "Value", num: true, format: money }];
    const sourceCols = [{ key: "name", label: "Source" }, { key: "count", label: "Won", num: true }, { key: "value", label: "Revenue", num: true, format: money }];
    const ownerCols = [
      { key: "name", label: "Owner" }, { key: "won", label: "Won", num: true }, { key: "wonValue", label: "Won value", num: true, format: money },
      { key: "lost", label: "Lost", num: true }, { key: "winRate", label: "Win rate", num: true, format: rate },
      { key: "open", label: "Open now", num: true }, { key: "openValue", label: "Open value", num: true, format: money },
    ];
    const dealsNote = report.dealsError ? (
      <div role="alert" className="rounded-xl border border-amber-500/25 bg-amber-500/10 px-4 py-3 text-[13px] text-amber-300">{report.dealsError}</div>
    ) : null;
    return (
      <>
        {dealsNote}
        <StatGrid>
          <StatCard label="Open Pipeline" icon={GitBranch} value={money(r.open.value)} hint={`${r.open.count} open · created in this range`} to={to("opportunities")} />
          <StatCard label="Won" icon={DollarSign} value={money(r.won.value)} hint={`${r.won.count} won in this range${mixedNote ? ` · ${mixedNote}` : ""}`} />
          <StatCard label="Win Rate" icon={Percent} value={rate(r.winRate)} hint={`${r.won.count} won · ${r.lost.count} lost${r.abandoned.count ? ` · ${r.abandoned.count} abandoned (not counted)` : ""}`} />
          <StatCard label="Payments Collected" icon={DollarSign} value={report.paymentsAvailable ? fmtCents(r.collectedCents, report.currency) : "—"} hint={report.paymentsAvailable ? `${r.paymentsCount} payments${r.refundedCents ? ` · ${fmtCents(r.refundedCents, report.currency)} refunded` : ""}` : report.transactionsHint || "Not available"} to={to("payments")} />
        </StatGrid>
        <StatGrid>
          <StatCard label="Lost" icon={XCircle} value={money(r.lost.value)} hint={`${r.lost.count} lost${r.abandoned.count ? ` · ${r.abandoned.count} abandoned (${money(r.abandoned.value)})` : ""}`} />
          <StatCard label="Average Deal Size" icon={Trophy} value={r.avgDealSize === null ? "—" : money(r.avgDealSize)} hint="Per won opportunity" />
          <StatCard label="Average Days to Close" icon={Timer} value={r.avgDaysToClose === null ? "—" : `${r.avgDaysToClose}`} hint="From created to won" />
          <StatCard label="New Opportunities" icon={GitBranch} value={r.created.toLocaleString()} hint="Created in this range" />
        </StatGrid>
        <Section title="Opportunities by Stage" description="Opportunities created in this range, in pipeline stage order" flush actions={<ExportButton filename={file("opportunities")} rows={r.byStage} columns={stageCols} />}>
          <DataTable columns={stageCols} rows={r.byStage} empty={<EmptyState compact icon={GitBranch} title="No opportunities in this range" body="Opportunities added to a pipeline are counted by stage here." />} />
        </Section>
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          <Section title="Lost Reasons" description="Opportunities lost in this range, by reason" flush actions={<ExportButton filename={file("lost-reasons")} rows={r.lostReasons} columns={reasonCols} />}>
            <DataTable columns={reasonCols} rows={r.lostReasons} empty={<EmptyState compact icon={XCircle} title="Nothing lost in this range" body="When an opportunity is marked lost, its reason is counted here." />} />
          </Section>
          <Section title="Revenue by Source" description="Opportunities won in this range, by source" flush actions={<ExportButton filename={file("revenue-by-source")} rows={r.bySource} columns={sourceCols} />}>
            <DataTable columns={sourceCols} rows={r.bySource} empty={<EmptyState compact icon={Target} title="Nothing won in this range" body="Won opportunities are grouped by their source here." />} />
          </Section>
        </div>
        <Section title="Sales by Owner" description="Won and lost in this range, and what each owner has open now" flush actions={<ExportButton filename={file("sales-by-owner")} rows={r.byOwner} columns={ownerCols} />}>
          <DataTable columns={ownerCols} rows={r.byOwner} empty={<EmptyState compact icon={Users} title="No opportunities yet" body="Assign opportunities to team members to compare their results." />} />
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
    { key: "month", label: "Month" }, { key: "contacts", label: "New contacts" },
    { key: "won", label: "Won value" }, { key: "created", label: "New pipeline value" },
  ];
  return (
    <>
      {report.dealsError && (
        <div role="alert" className="rounded-xl border border-amber-500/25 bg-amber-500/10 px-4 py-3 text-[13px] text-amber-300">{report.dealsError}</div>
      )}
      <StatGrid className="lg:grid-cols-3">
        <StatCard label="New Contacts" icon={Users} value={o.contacts.toLocaleString()} to={to("contacts")} />
        <StatCard label="New Opportunities" icon={GitBranch} value={o.opportunities.toLocaleString()} to={to("opportunities")} />
        <StatCard label="Revenue Won" icon={DollarSign} value={money(wonRevenue)} hint={mixedNote || "Opportunities won in this range"} className="col-span-2 lg:col-span-1" />
      </StatGrid>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        <Section
          className="lg:col-span-2"
          title="Growth by Month"
          description="New contacts, value won (by the month it was won) and new pipeline value (by the month it was created)"
          actions={<><ChartLegend items={[{ label: "Contacts", color: "#2563eb" }, { label: "Won value", color: "#10b981" }, { label: "New pipeline", color: "#8a8f98" }]} /><ExportButton filename={file("growth")} rows={monthly} columns={monthCols} /></>}
        >
          {monthly.some((m) => m.contacts || m.won || m.created) ? (
            <ResponsiveContainer width="100%" height={240}>
              <LineChart data={monthly} margin={{ top: 8, right: 0, left: -12, bottom: 0 }}>
                <CartesianGrid stroke="#23252a" vertical={false} />
                <XAxis dataKey="month" tick={tick} tickLine={false} axisLine={false} dy={6} />
                <YAxis yAxisId="left" tick={tick} tickLine={false} axisLine={false} allowDecimals={false} />
                <YAxis yAxisId="right" orientation="right" tick={tick} tickLine={false} axisLine={false} />
                <Tooltip {...tooltipProps} formatter={(v, name) => (name === "Contacts" ? v : money(v))} />
                <Line yAxisId="left" type="monotone" dataKey="contacts" stroke="#2563eb" strokeWidth={2} dot={monthly.length < 3 ? { r: 3, fill: "#2563eb", strokeWidth: 0 } : false} name="Contacts" />
                <Line yAxisId="right" type="monotone" dataKey="won" stroke="#10b981" strokeWidth={2} dot={monthly.length < 3 ? { r: 3, fill: "#10b981", strokeWidth: 0 } : false} name="Won value" />
                <Line yAxisId="right" type="monotone" dataKey="created" stroke="#8a8f98" strokeWidth={1.5} strokeDasharray="4 4" dot={monthly.length < 3 ? { r: 3, fill: "#8a8f98", strokeWidth: 0 } : false} name="New pipeline" />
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
          actions={camp.rows.length > 0 ? <ChartLegend items={[{ label: "Sent", color: "#34343a" }, { label: "Opened", color: "#2563eb" }, { label: "Clicked", color: "#93c5fd" }]} /> : null}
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

function CallLogSection({ accountId }) {
  const [calls, setCalls] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState("all"); // "all" | "inbound" | "outbound" | "missed"
  const [search, setSearch] = useState("");

  useEffect(() => {
    if (!accountId) return;
    setLoading(true);
    const q = query(
      collection(db, "Activity"),
      where("sub_account_id", "==", accountId),
      where("type", "==", "call")
    );
    getDocs(q)
      .then((snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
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
    date: new Date(c.created_date || c.created_at || c.timestamp || Date.now()).toLocaleString(),
    direction: c.direction || c.call_direction || "outbound",
    contact: c.contact_name || "Unknown",
    from: c.from_number || "—",
    to: c.to_number || "—",
    status: c.call_status || c.status || "completed",
    duration: c.duration ? `${c.duration}s` : "0s"
  }));
  const exportCols = [
    { key: "date", label: "Date & Time" },
    { key: "direction", label: "Direction" },
    { key: "contact", label: "Contact" },
    { key: "from", label: "From" },
    { key: "to", label: "To" },
    { key: "status", label: "Status" },
    { key: "duration", label: "Duration" }
  ];

  return (
    <Section
      flush
      title="Call Logs"
      description="Recent calls placed and received with audio recordings"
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
              {k}
            </button>
          ))}
        </div>
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filter calls…"
          className="h-7 w-48 rounded border border-line-2 bg-surface-2 px-2 text-xs text-ink placeholder:text-ink-4 focus:outline-none focus:ring-1 focus:ring-primary/40"
        />
      </div>

      {loading ? (
        <p className="py-8 text-center text-xs text-ink-3">Loading call logs…</p>
      ) : filtered.length === 0 ? (
        <EmptyState compact icon={Phone} title="No call logs found" body="Call activity will appear here once calls are initiated or received." />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-line bg-surface-2/40 text-ink-3">
                <th className="px-4 py-2 font-medium">Date & Time</th>
                <th className="px-4 py-2 font-medium">Direction</th>
                <th className="px-4 py-2 font-medium">Contact</th>
                <th className="px-4 py-2 font-medium">Number</th>
                <th className="px-4 py-2 font-medium">Status</th>
                <th className="px-4 py-2 font-medium">Duration</th>
                <th className="px-4 py-2 font-medium text-right">Recording</th>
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
                      {new Date(c.created_date || c.created_at || c.timestamp || Date.now()).toLocaleDateString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                    </td>
                    <td className="px-4 py-2.5">
                      <span className={cn(
                        "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium capitalize",
                        isInbound ? "bg-emerald-500/10 text-emerald-300" : "bg-blue-500/10 text-blue-300"
                      )}>
                        {isInbound ? <PhoneIncoming className="w-3 h-3" /> : <PhoneOutgoing className="w-3 h-3" />}
                        {isInbound ? "Inbound" : "Outbound"}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 font-medium text-ink">
                      {c.contact_name || "Unknown Contact"}
                    </td>
                    <td className="px-4 py-2.5 text-ink-3 font-mono text-[11.5px]">
                      {isInbound ? (c.from_number || "—") : (c.to_number || "—")}
                    </td>
                    <td className="px-4 py-2.5">
                      <span className={cn(
                        "rounded px-1.5 py-0.5 text-[11px] font-medium capitalize",
                        isMissed ? "bg-red-500/10 text-red-300" : "bg-surface-3 text-ink-2"
                      )}>
                        {c.call_status || c.status || "Completed"}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 tabular-nums text-ink-2">
                      {c.duration ? formatCallDuration(Number(c.duration)) : "00:00"}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {audioUrl ? (
                        <audio controls className="h-6 w-44 inline-block" src={audioUrl}>
                          Your browser does not support audio playback.
                        </audio>
                      ) : (
                        <span className="text-ink-4">No audio</span>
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
