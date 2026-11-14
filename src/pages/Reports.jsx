import { useState, useEffect } from "react";
import { Users, DollarSign, Target, BarChart2, PieChart as PieIcon, Layers } from "lucide-react";
import { BarChart, Bar, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, PieChart, Pie, Cell, Legend } from "recharts";
import { format, subMonths } from "date-fns";
import { _listDocs } from "@/lib/firestoreCrud";
import { Page, PageHeader, Section, StatCard, StatGrid, EmptyState } from "@/components/app/kit";

const COLORS = ["#2563eb", "#60a5fa", "#93c5fd", "#8a8f98", "#62666d", "#3b82f6"];

const AXIS = { stroke: "#62666d", fontSize: 11, tickLine: false, axisLine: false };

function ChartTooltip({ active, payload, label, money }) {
  if (!active || !payload?.length) return null;
  const p = payload[0];
  return (
    <div className="rounded-lg border border-line-2 bg-surface-2 px-3 py-2 text-[12px] shadow-lg">
      <p className="capitalize text-ink-3">{label ?? p.name}</p>
      <p className="mt-0.5 font-semibold tabular-nums text-ink">{money ? `$${Number(p.value || 0).toLocaleString()}` : Number(p.value || 0).toLocaleString()}</p>
    </div>
  );
}

export default function Reports() {
  const [contacts, setContacts] = useState([]);
  const [deals, setDeals] = useState([]);
  const [campaigns, setCampaigns] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  useEffect(() => {
    Promise.all([
      _listDocs("Contact", "-created_date", 500).catch((err) => ({ __error: err })),
      _listDocs("Deal", "-created_date", 500).catch((err) => ({ __error: err })),
      _listDocs("Campaign", "-created_date", 100).catch((err) => ({ __error: err })),
    ]).then(([c, d, camp]) => {
      const errors = [c, d, camp].filter((r) => r && r.__error);
      if (errors.length) {
        console.error("Reports load failed:", errors[0].__error);
        setLoadError("Some report data could not be loaded. Showing what is available.");
      }
      setContacts(Array.isArray(c) ? c : []);
      setDeals(Array.isArray(d) ? d : []);
      setCampaigns(Array.isArray(camp) ? camp : []);
      setLoading(false);
    });
  }, []);

  const contactList = contacts || [];
  const dealList = deals || [];
  const campaignList = campaigns || [];

  // Monthly new contacts for last 6 months
  const monthlyContacts = Array.from({ length: 6 }).map((_, i) => {
    const month = subMonths(new Date(), 5 - i);
    const label = format(month, "MMM");
    const count = contactList.filter(c => {
      if (!c.created_date) return false;
      const d = new Date(c.created_date);
      return d.getMonth() === month.getMonth() && d.getFullYear() === month.getFullYear();
    }).length;
    return { month: label, contacts: count };
  });

  // Deal funnel by stage
  const stageGroups = {};
  dealList.forEach(d => { if (d.stage) stageGroups[d.stage] = (stageGroups[d.stage] || 0) + 1; });
  const stageData = Object.entries(stageGroups).map(([stage, count]) => ({ stage, count }));

  // Revenue by month
  const monthlyRevenue = Array.from({ length: 6 }).map((_, i) => {
    const month = subMonths(new Date(), 5 - i);
    const label = format(month, "MMM");
    const rev = dealList.filter(d => {
      if (d.status !== "won" || !d.updated_date) return false;
      const ud = new Date(d.updated_date);
      return ud.getMonth() === month.getMonth() && ud.getFullYear() === month.getFullYear();
    }).reduce((s, d) => s + (Number(d.value) || 0), 0);
    return { month: label, revenue: rev };
  });

  // Contact source breakdown
  const sourceGroups = {};
  contactList.forEach(c => { if (c.source) sourceGroups[c.source] = (sourceGroups[c.source] || 0) + 1; });
  const sourceData = Object.entries(sourceGroups).map(([source, value]) => ({ source: source.replace("_", " "), value }));

  const kpis = [
    { label: "Total Contacts", value: contactList.length, icon: Users },
    { label: "Total Deals", value: dealList.length, icon: Target },
    { label: "Revenue Won", value: `$${dealList.filter(d => d.status === "won").reduce((s, d) => s + (Number(d.value) || 0), 0).toLocaleString()}`, icon: DollarSign },
    { label: "Campaigns Sent", value: campaignList.filter(c => c.status === "completed" || c.status === "active").length, icon: BarChart2 },
  ];

  const header = (
    <PageHeader title="Reports" description="Contacts, deals, revenue and campaigns across your agency." />
  );

  if (loading) return (
    <Page>
      {header}
      <StatGrid>{[0, 1, 2, 3].map((i) => <div key={i} className="panel h-[106px] animate-pulse" />)}</StatGrid>
      <div className="grid gap-3 lg:grid-cols-2">{[0, 1].map((i) => <div key={i} className="panel h-72 animate-pulse" />)}</div>
    </Page>
  );

  return (
    <Page>
      {header}

      {loadError && (
        <div role="alert" className="rounded-xl border border-amber-500/25 bg-amber-500/10 px-4 py-3 text-[13px] text-amber-300">
          {loadError}
        </div>
      )}

      <StatGrid>
        {kpis.map((k) => (
          <StatCard key={k.label} label={k.label} value={k.value} icon={k.icon} />
        ))}
      </StatGrid>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <Section title="New Contacts" description="Last 6 months">
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={monthlyContacts} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
              <CartesianGrid stroke="#23252a" vertical={false} />
              <XAxis dataKey="month" {...AXIS} />
              <YAxis allowDecimals={false} {...AXIS} />
              <Tooltip cursor={{ fill: "#141516" }} content={<ChartTooltip />} />
              <Bar dataKey="contacts" fill="#3b82f6" radius={[4, 4, 0, 0]} maxBarSize={36} />
            </BarChart>
          </ResponsiveContainer>
        </Section>

        <Section title="Revenue Won" description="Last 6 months">
          <ResponsiveContainer width="100%" height={220}>
            <LineChart data={monthlyRevenue} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
              <CartesianGrid stroke="#23252a" vertical={false} />
              <XAxis dataKey="month" {...AXIS} />
              <YAxis {...AXIS} tickFormatter={(v) => `$${Number(v).toLocaleString()}`} />
              <Tooltip cursor={{ stroke: "#34343a" }} content={<ChartTooltip money />} />
              <Line type="monotone" dataKey="revenue" stroke="#3b82f6" strokeWidth={2} dot={false} activeDot={{ r: 4, fill: "#60a5fa", stroke: "#08090a", strokeWidth: 2 }} />
            </LineChart>
          </ResponsiveContainer>
        </Section>

        <Section title="Deals by Stage" description="Deals in each pipeline stage">
          {stageData.length > 0 ? (
            <ResponsiveContainer width="100%" height={220}>
              <BarChart data={stageData} layout="vertical" margin={{ top: 0, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid stroke="#23252a" horizontal={false} />
                <XAxis type="number" allowDecimals={false} {...AXIS} />
                <YAxis dataKey="stage" type="category" width={110} {...AXIS} />
                <Tooltip cursor={{ fill: "#141516" }} content={<ChartTooltip />} />
                <Bar dataKey="count" fill="#3b82f6" radius={[0, 4, 4, 0]} maxBarSize={22} />
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <EmptyState compact icon={Layers} title="No deals yet" body="Deals added to a pipeline are counted by stage here." />
          )}
        </Section>

        <Section title="Contacts by Source" description="Where your contacts came from">
          {sourceData.length > 0 ? (
            <ResponsiveContainer width="100%" height={220}>
              <PieChart>
                <Pie data={sourceData} cx="50%" cy="50%" innerRadius={52} outerRadius={80} dataKey="value" nameKey="source" paddingAngle={2} stroke="none">
                  {sourceData.map((_, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
                </Pie>
                <Tooltip content={<ChartTooltip />} />
                <Legend iconSize={8} iconType="circle" wrapperStyle={{ fontSize: 12, textTransform: "capitalize" }} formatter={(v) => <span style={{ color: "#8a8f98" }}>{v}</span>} />
              </PieChart>
            </ResponsiveContainer>
          ) : (
            <EmptyState compact icon={PieIcon} title="No source data yet" body="Set a source on contacts to see where your leads come from." />
          )}
        </Section>
      </div>
    </Page>
  );
}
