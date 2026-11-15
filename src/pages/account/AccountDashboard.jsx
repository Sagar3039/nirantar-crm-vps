import { useParams, useNavigate } from "react-router-dom";
import { useEffect, useState, useMemo } from "react";
import {
  Users, GitBranch, DollarSign, Target, TrendingUp,
  ArrowRight, Phone, MessageSquare, FileText,
  Plus, AlertCircle, RefreshCw, ListTodo
} from "lucide-react";
import {
  AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, PieChart, Pie, Cell
} from "recharts";
import { format, subDays, subMonths } from "date-fns";
import { Button } from "@/components/ui/button";
import { Page, PageHeader, Section, Segmented, StatCard, StatGrid, EmptyState, StatusPill } from "@/components/app/kit";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc, getAggregateFromServer, count, sum } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { CREATED_FIELDS, DEAL_CLOSED_FIELDS, recordDate, periodTotals, trendOf } from "@/components/marketing/reporting/reportData";

const dealValue = (d) => Number(d?.value) || 0;
const isoOf = (rec, fields) => recordDate(rec, fields)?.toISOString() || "";
const byNewest = (fields) => (a, b) => (recordDate(b, fields)?.getTime() || 0) - (recordDate(a, fields)?.getTime() || 0);

/** Exact totals for one sub-account from Firestore aggregation queries (nothing downloaded). */
async function loadServerTotals(accountId) {
  const scoped = (coll, ...extra) => query(collection(db, coll), where("sub_account_id", "==", accountId), ...extra);
  const agg = (q) => getAggregateFromServer(q, { n: count(), v: sum("value") }).then((s) => s.data());
  const [c, all, won, lost, abandoned] = await Promise.all([
    getAggregateFromServer(scoped("Contact"), { n: count() }).then((s) => s.data()),
    agg(scoped("Deal")),
    agg(scoped("Deal", where("status", "==", "won"))),
    agg(scoped("Deal", where("status", "==", "lost"))),
    agg(scoped("Deal", where("status", "==", "abandoned"))),
  ]);
  return {
    contactCount: c.n || 0,
    dealCount: all.n || 0,
    dealValue: all.v || 0,
    wonCount: won.n || 0,
    wonValue: won.v || 0,
    lostCount: (lost.n || 0) + (abandoned.n || 0),
    lostValue: (lost.v || 0) + (abandoned.v || 0),
  };
}


const _getDocs = async (coll, filters) => {
  let q = collection(db, coll);
  if (filters) {
    for (const [k, v] of Object.entries(filters)) {
      if (v !== undefined) q = query(q, where(k, '==', v));
    }
  }
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
};
const _addDoc = async (coll, data) => {
  const ref = await addDoc(collection(db, coll), data);
  return { id: ref.id, ...data };
};
const _updateDoc = async (coll, id, data) => {
  await updateDoc(doc(db, coll, id), data);
  return { id, ...data };
};
const _deleteDoc = async (coll, id) => {
  await deleteDoc(doc(db, coll, id));
  return true;
};
const _getDoc = async (coll, id) => {
  const snap = await getDoc(doc(db, coll, id));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
};

const DONUT_COLORS = {
  lead: "#3b82f6",
  prospect: "#93c5fd",
  customer: "#10b981",
  churned: "#ef4444",
  unqualified: "#62666d"
};

const DEFAULT_STAGES = [
  { name: "New Lead", color: "#3b82f6" },
  { name: "Contacted", color: "#3b82f6" },
  { name: "Meeting Scheduled", color: "#3b82f6" },
  { name: "Proposal Sent", color: "#f59e0b" },
  { name: "Negotiation", color: "#ec4899" },
  { name: "Closed Won", color: "#10b981" }
];

export default function AccountDashboard() {
  const { accountId } = useParams();
  const navigate = useNavigate();
  const [contacts, setContacts] = useState([]);
  const [deals, setDeals] = useState([]);
  const [activities, setActivities] = useState([]);
  const [pipelines, setPipelines] = useState([]);
  const [campaigns, setCampaigns] = useState([]);
  const [account, setAccount] = useState(null);
  const [serverTotals, setServerTotals] = useState(null);
  const [loading, setLoading] = useState(true);
  const [timeframe, setTimeframe] = useState("30d");
  const [activityFilter, setActivityFilter] = useState("all");

  const loadAccountData = () => {
    if (!accountId) return;
    setLoading(true);
    setServerTotals(null);
    loadServerTotals(accountId)
      .then(setServerTotals)
      .catch((err) => console.warn("Dashboard totals aggregation failed; using loaded records:", err?.code || err?.message));

    Promise.all([
      _getDoc("SubAccount", accountId).catch(() => null),
      _getDocs("Contact", { sub_account_id: accountId }).catch(() => []),
      _getDocs("Deal", { sub_account_id: accountId }).catch(() => []),
      _getDocs("Activity", { sub_account_id: accountId }).catch(() => []),
      _getDocs("Pipeline", { sub_account_id: accountId }).catch(() => []),
      _getDocs("Campaign", { sub_account_id: accountId }).catch(() => []),
    ]).then(([accRes, c, d, a, p, camp]) => {
      if (accRes) setAccount(accRes);
      setContacts(Array.isArray(c) ? [...c].sort(byNewest(CREATED_FIELDS)) : []);
      setDeals(Array.isArray(d) ? [...d].sort(byNewest(["updated_at", "updated_date", ...CREATED_FIELDS])) : []);
      setActivities(Array.isArray(a) ? [...a].sort(byNewest(CREATED_FIELDS)) : []);
      setPipelines(Array.isArray(p) && p.length > 0 ? p : []);
      setCampaigns(Array.isArray(camp) ? camp : []);
      setLoading(false);
    });
  };

  useEffect(() => {
    loadAccountData();
  }, [accountId]);

  // --- Dynamic KPI Calculations ---
  const metrics = useMemo(() => {
    const openDeals = deals.filter(d => d.status === "open" || !d.status);
    const wonDeals = deals.filter(d => d.status === "won");
    const lostDeals = deals.filter(d => d.status === "lost" || d.status === "abandoned");

    // Exact server-side totals when the aggregation succeeded; otherwise the loaded records.
    const t = serverTotals;
    const wonDealsCount = t ? t.wonCount : wonDeals.length;
    const lostDealsCount = t ? t.lostCount : lostDeals.length;
    const totalDealsCount = t ? t.dealCount : deals.length;
    const openDealsCount = t ? Math.max(0, totalDealsCount - wonDealsCount - lostDealsCount) : openDeals.length;
    const revenueWon = t ? t.wonValue : wonDeals.reduce((s, d) => s + dealValue(d), 0);
    const pipelineValue = t ? Math.max(0, t.dealValue - t.wonValue - t.lostValue) : openDeals.reduce((s, d) => s + dealValue(d), 0);
    const totalContactsCount = t ? t.contactCount : contacts.length;

    const closedCount = wonDealsCount + lostDealsCount;
    const winRate = closedCount > 0 ? Math.round((wonDealsCount / closedCount) * 100) : 0;

    // Real trends: last 30 days vs the 30 days before (null = no baseline, so no trend is shown).
    const contactsTrend = trendOf(periodTotals(contacts, { fields: CREATED_FIELDS }));
    const revenueTrend = trendOf(periodTotals(wonDeals, { fields: DEAL_CLOSED_FIELDS, amount: dealValue }));
    // New pipeline: value of opportunities created in each window.
    const pipelineTrend = trendOf(periodTotals(deals, { fields: CREATED_FIELDS, amount: dealValue }));

    return {
      pipelineValue,
      revenueWon,
      totalContactsCount,
      openOpportunitiesCount: openDealsCount,
      winRate,
      contactsTrend,
      revenueTrend,
      pipelineTrend,
      wonDealsCount,
      lostDealsCount,
      openDealsCount,
      totalDealsCount
    };
  }, [contacts, deals, serverTotals]);

  // --- Dynamic Revenue Chart Data ---
  const revenueChartData = useMemo(() => {
    const now = new Date();
    const wonDeals = deals.filter(d => d.status === "won");

    // When the deal was won (close_date is only the expected close date).
    const getDealDate = (d) => recordDate(d, DEAL_CLOSED_FIELDS);

    if (timeframe === "7d") {
      return Array.from({ length: 7 }).map((_, i) => {
        const targetDay = subDays(now, 6 - i);
        const dayStr = format(targetDay, "EEE");
        const dateStr = format(targetDay, "MMM d");
        const matchingDeals = wonDeals.filter(d => {
          const dDate = getDealDate(d);
          return dDate && format(dDate, "yyyy-MM-dd") === format(targetDay, "yyyy-MM-dd");
        });
        const revenue = matchingDeals.reduce((sum, d) => sum + (Number(d.value) || 0), 0);
        return { label: dayStr, fullDate: dateStr, revenue, deals: matchingDeals.length };
      });
    }

    if (timeframe === "30d") {
      return Array.from({ length: 6 }).map((_, i) => {
        const endDay = subDays(now, (5 - i) * 5);
        const startDay = subDays(endDay, 4);
        const label = `${format(startDay, "MMM d")} - ${format(endDay, "d")}`;
        const matchingDeals = wonDeals.filter(d => {
          const dDate = getDealDate(d);
          return dDate && dDate >= startDay && dDate <= endDay;
        });
        const revenue = matchingDeals.reduce((sum, d) => sum + (Number(d.value) || 0), 0);
        return { label, fullDate: label, revenue, deals: matchingDeals.length };
      });
    }

    if (timeframe === "6m") {
      return Array.from({ length: 6 }).map((_, i) => {
        const targetMonth = subMonths(now, 5 - i);
        const monthStr = format(targetMonth, "MMM yyyy");
        const label = format(targetMonth, "MMM");
        const matchingDeals = wonDeals.filter(d => {
          const dDate = getDealDate(d);
          return dDate && dDate.getMonth() === targetMonth.getMonth() && dDate.getFullYear() === targetMonth.getFullYear();
        });
        const revenue = matchingDeals.reduce((sum, d) => sum + (Number(d.value) || 0), 0);
        return { label, fullDate: monthStr, revenue, deals: matchingDeals.length };
      });
    }

    // 12m
    return Array.from({ length: 12 }).map((_, i) => {
      const targetMonth = subMonths(now, 11 - i);
      const monthStr = format(targetMonth, "MMM yyyy");
      const label = format(targetMonth, "MMM");
      const matchingDeals = wonDeals.filter(d => {
        const dDate = getDealDate(d);
        return dDate && dDate.getMonth() === targetMonth.getMonth() && dDate.getFullYear() === targetMonth.getFullYear();
      });
      const revenue = matchingDeals.reduce((sum, d) => sum + (Number(d.value) || 0), 0);
      return { label, fullDate: monthStr, revenue, deals: matchingDeals.length };
    });
  }, [deals, timeframe]);

  // --- Dynamic Pipeline Funnel Data ---
  const funnelStagesData = useMemo(() => {
    const rawStages = pipelines[0]?.stages?.length
      ? pipelines[0].stages
      : DEFAULT_STAGES;

    const totalPipelineValue = deals.reduce((sum, d) => sum + (Number(d.value) || 0), 0) || 1;

    return rawStages.map((st, idx) => {
      const stageName = typeof st === "string" ? st : st.name;
      const stageColor = st.color || DEFAULT_STAGES[idx % DEFAULT_STAGES.length].color;

      const matchingDeals = deals.filter(d => {
        if (!d.stage) return idx === 0;
        return d.stage.toLowerCase() === stageName.toLowerCase();
      });

      const value = matchingDeals.reduce((sum, d) => sum + (Number(d.value) || 0), 0);
      const count = matchingDeals.length;
      const percentage = Math.round((value / totalPipelineValue) * 100);

      return {
        name: stageName,
        color: stageColor,
        count,
        value,
        percentage: isNaN(percentage) ? 0 : percentage
      };
    });
  }, [deals, pipelines]);

  // --- Contact Lifecycle Donut Data ---
  const contactStatusData = useMemo(() => {
    const counts = {
      lead: 0,
      prospect: 0,
      customer: 0,
      churned: 0,
      unqualified: 0
    };

    contacts.forEach(c => {
      const st = (c.status || "lead").toLowerCase();
      if (counts[st] !== undefined) {
        counts[st]++;
      } else {
        counts.lead++;
      }
    });

    const total = contacts.length || 1;

    return [
      { name: "Leads", key: "lead", value: counts.lead, color: DONUT_COLORS.lead, pct: Math.round((counts.lead / total) * 100) },
      { name: "Prospects", key: "prospect", value: counts.prospect, color: DONUT_COLORS.prospect, pct: Math.round((counts.prospect / total) * 100) },
      { name: "Customers", key: "customer", value: counts.customer, color: DONUT_COLORS.customer, pct: Math.round((counts.customer / total) * 100) },
      { name: "Churned", key: "churned", value: counts.churned, color: DONUT_COLORS.churned, pct: Math.round((counts.churned / total) * 100) },
      { name: "Unqualified", key: "unqualified", value: counts.unqualified, color: DONUT_COLORS.unqualified, pct: Math.round((counts.unqualified / total) * 100) },
    ].filter(item => item.value > 0 || contacts.length === 0);
  }, [contacts]);

  // --- Unified Activity Stream ---
  const activityStream = useMemo(() => {
    const stream = [];

    activities.forEach(act => {
      let icon = FileText;
      let tone = "neutral";
      let category = "tasks";

      if (act.type === "call") {
        icon = Phone;
        tone = "blue";
        category = "calls_sms";
      } else if (act.type === "sms" || act.type === "message") {
        icon = MessageSquare;
        tone = "blue";
        category = "calls_sms";
      } else if (act.type === "task") {
        icon = ListTodo;
        tone = "amber";
        category = "tasks";
      }

      stream.push({
        id: `act-${act.id}`,
        title: act.title || `${act.type?.toUpperCase() || "Activity"} logged`,
        subtitle: act.contact_name ? `Contact: ${act.contact_name}` : (act.description || "Activity record"),
        timestamp: isoOf(act, CREATED_FIELDS) || act.due_date || "",
        icon,
        badge: act.status || act.type || "task",
        tone,
        category
      });
    });

    deals.slice(0, 10).forEach(d => {
      const isWon = d.status === "won";
      const isLost = d.status === "lost";
      stream.push({
        id: `deal-${d.id}`,
        title: isWon ? `Deal Won: ${d.title}` : isLost ? `Deal Lost: ${d.title}` : `Deal Stage: ${d.title}`,
        subtitle: `${d.stage || "Opportunity"} • $${Number(d.value || 0).toLocaleString()} ${d.contact_name ? `• ${d.contact_name}` : ""}`,
        timestamp: isoOf(d, ["updated_at", "updated_date", ...CREATED_FIELDS]),
        icon: GitBranch,
        badge: isWon ? "Won" : d.status || "Open",
        tone: isWon ? "green" : isLost ? "red" : "blue",
        category: "deals"
      });
    });

    contacts.slice(0, 10).forEach(c => {
      const name = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.email || "New Contact";
      stream.push({
        id: `contact-${c.id}`,
        title: `New Contact: ${name}`,
        subtitle: `${c.company || c.email || "No company"} • ${c.phone || "No phone"}`,
        timestamp: isoOf(c, CREATED_FIELDS),
        icon: Users,
        badge: c.status || "lead",
        tone: "neutral",
        category: "contacts"
      });
    });

    stream.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));

    if (activityFilter === "all") return stream.slice(0, 10);
    return stream.filter(s => s.category === activityFilter).slice(0, 10);
  }, [activities, deals, contacts, activityFilter]);

  const pendingTasks = useMemo(() => {
    return activities
      .filter(a => a.type === "task" && (a.status === "pending" || !a.status))
      .sort((a, b) => new Date(a.due_date || 0) - new Date(b.due_date || 0));
  }, [activities]);

  const formatRelativeTime = (isoString) => {
    if (!isoString) return "—";
    try {
      const d = new Date(isoString);
      if (isNaN(d.getTime())) return "Recently";
      const now = new Date();
      const diffMinutes = Math.floor((now - d) / (1000 * 60));
      if (diffMinutes < 1) return "Just now";
      if (diffMinutes < 60) return `${diffMinutes}m ago`;
      const diffHours = Math.floor(diffMinutes / 60);
      if (diffHours < 24) return `${diffHours}h ago`;
      const diffDays = Math.floor(diffHours / 24);
      if (diffDays < 7) return `${diffDays}d ago`;
      return format(d, "MMM d");
    } catch {
      return "Recently";
    }
  };

  const formatCurrency = (val) => {
    if (val >= 1000000) return `$${(val / 1000000).toFixed(1)}M`;
    if (val >= 1000) return `$${(val / 1000).toFixed(1)}k`;
    return `$${Number(val || 0).toLocaleString()}`;
  };

  const rangeItems = [
    { key: "7d", label: "7D" },
    { key: "30d", label: "30D" },
    { key: "6m", label: "6M" },
    { key: "12m", label: "12M" },
  ];
  const activityItems = [
    { key: "all", label: "All" },
    { key: "tasks", label: "Tasks" },
    { key: "calls_sms", label: "Calls & SMS" },
    { key: "deals", label: "Deals" },
  ];
  const tickStyle = { fill: "#8a8f98", fontSize: 11 };

  if (loading) {
    return (
      <Page>
        <PageHeader title="Dashboard" description="Loading…" />
        <StatGrid className="xl:grid-cols-5">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="panel h-[104px] animate-pulse" />
          ))}
        </StatGrid>
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
          <div className="panel h-[360px] animate-pulse lg:col-span-2" />
          <div className="panel h-[360px] animate-pulse" />
        </div>
      </Page>
    );
  }

  const subtitle = [account?.city, account?.business_type || "Client workspace", `${campaigns.length} campaign${campaigns.length === 1 ? "" : "s"}`]
    .filter(Boolean)
    .join(" · ");

  return (
    <Page>
      <PageHeader
        eyebrow={account?.name || "Sub-account"}
        title="Dashboard"
        description={subtitle}
        actions={
          <>
            <Button variant="outline" size="sm" onClick={loadAccountData}>
              <RefreshCw aria-hidden="true" />
              Refresh
            </Button>
            <Button size="sm" onClick={() => navigate(`/account/${accountId}/contacts`)}>
              <Plus aria-hidden="true" />
              Add Contact
            </Button>
          </>
        }
      />

      <StatGrid className="xl:grid-cols-5">
        <StatCard
          label="Pipeline Value"
          icon={TrendingUp}
          value={formatCurrency(metrics.pipelineValue)}
          trend={metrics.pipelineTrend || undefined}
          hint={metrics.pipelineValue > 0 ? (metrics.pipelineTrend ? "new pipeline vs prior 30 days" : `${metrics.openDealsCount} open`) : "No open deals"}
        />
        <StatCard
          label="Revenue Won"
          icon={DollarSign}
          value={formatCurrency(metrics.revenueWon)}
          trend={metrics.revenueTrend || undefined}
          hint={metrics.revenueWon > 0 ? (metrics.revenueTrend ? "vs prior 30 days" : `${metrics.wonDealsCount} won`) : "No won deals yet"}
        />
        <StatCard
          label="Contacts"
          icon={Users}
          value={metrics.totalContactsCount.toLocaleString()}
          trend={metrics.contactsTrend || undefined}
          hint={metrics.contactsTrend ? "new vs prior 30 days" : "in this account"}
          to={`/account/${accountId}/contacts`}
        />
        <StatCard
          label="Open Deals"
          icon={GitBranch}
          value={metrics.openOpportunitiesCount}
          hint={`${metrics.totalDealsCount} deals in pipeline`}
          to={`/account/${accountId}/opportunities`}
        />
        <StatCard
          label="Win Rate"
          icon={Target}
          value={`${metrics.winRate}%`}
          hint={`${metrics.wonDealsCount} won of ${metrics.wonDealsCount + metrics.lostDealsCount} closed`}
          className="col-span-2 lg:col-span-1"
        />
      </StatGrid>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        <Section
          className="lg:col-span-2"
          title="Revenue"
          description="Won deal value over the selected range"
          actions={<Segmented items={rangeItems} value={timeframe} onChange={setTimeframe} />}
        >
          <div className="h-64 w-full sm:h-72">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={revenueChartData} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
                <defs>
                  <linearGradient id="accountRevenueFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#2563eb" stopOpacity={0.18} />
                    <stop offset="100%" stopColor="#2563eb" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="#23252a" vertical={false} />
                <XAxis dataKey="label" tick={tickStyle} tickLine={false} axisLine={false} dy={6} />
                <YAxis tick={tickStyle} tickLine={false} axisLine={false} width={56} tickFormatter={(val) => formatCurrency(val)} />
                <Tooltip
                  cursor={{ stroke: "#34343a" }}
                  content={({ active, payload }) => {
                    if (active && payload && payload.length) {
                      const data = payload[0].payload;
                      return (
                        <div className="rounded-lg border border-line-2 bg-surface-2 px-3 py-2 text-[12px]">
                          <p className="text-ink-3">{data.fullDate}</p>
                          <p className="mt-0.5 font-semibold tabular-nums text-ink">${Number(data.revenue || 0).toLocaleString()}</p>
                          <p className="text-ink-3 tabular-nums">{data.deals} deal{data.deals === 1 ? "" : "s"} won</p>
                        </div>
                      );
                    }
                    return null;
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="revenue"
                  stroke="#2563eb"
                  strokeWidth={2}
                  fill="url(#accountRevenueFill)"
                  dot={false}
                  activeDot={{ r: 4, fill: "#2563eb", stroke: "#08090a", strokeWidth: 2 }}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Section>

        <Section title="Contacts by Status" description={`${contacts.length} contact${contacts.length === 1 ? "" : "s"} in this account`}>
          <div className="relative flex items-center justify-center">
            <div className="h-44 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={contactStatusData} cx="50%" cy="50%" innerRadius={56} outerRadius={74} dataKey="value" paddingAngle={2} stroke="none">
                    {contactStatusData.map((item) => (
                      <Cell key={item.key} fill={item.color} />
                    ))}
                  </Pie>
                  <Tooltip
                    content={({ active, payload }) => {
                      if (active && payload && payload.length) {
                        const item = payload[0].payload;
                        return (
                          <div className="rounded-lg border border-line-2 bg-surface-2 px-2.5 py-1.5 text-[12px] text-ink-2">
                            <span className="font-medium text-ink">{item.name}</span> {item.value} ({item.pct}%)
                          </div>
                        );
                      }
                      return null;
                    }}
                  />
                </PieChart>
              </ResponsiveContainer>
            </div>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
              <span className="text-[22px] font-semibold leading-none tabular-nums text-ink">{contacts.length}</span>
              <span className="mt-1 text-[11.5px] text-ink-3">Contacts</span>
            </div>
          </div>
          <ul className="mt-3 divide-y divide-line border-t border-line">
            {contactStatusData.map((st) => (
              <li key={st.name} className="flex items-center justify-between py-2 text-[13px]">
                <span className="flex items-center gap-2 text-ink-2">
                  <span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ backgroundColor: st.color }} />
                  {st.name}
                </span>
                <span className="tabular-nums text-ink">
                  {st.value} <span className="ml-1 text-ink-3">{st.pct}%</span>
                </span>
              </li>
            ))}
          </ul>
        </Section>
      </div>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <Section
          title="Pipeline by Stage"
          description="Deal value in each stage"
          actions={
            <Button variant="ghost" size="sm" onClick={() => navigate(`/account/${accountId}/opportunities`)}>
              View Pipeline
              <ArrowRight aria-hidden="true" />
            </Button>
          }
        >
          <ul className="space-y-3.5">
            {funnelStagesData.map((st) => (
              <li key={st.name}>
                <div className="flex items-center justify-between gap-3 text-[13px]">
                  <span className="truncate text-ink-2">{st.name}</span>
                  <span className="flex shrink-0 items-center gap-3 tabular-nums">
                    <span className="text-ink-3">{st.count} deal{st.count === 1 ? "" : "s"}</span>
                    <span className="w-14 text-right font-medium text-ink">{formatCurrency(st.value)}</span>
                  </span>
                </div>
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-surface-3">
                  <div
                    className="h-full rounded-full bg-primary transition-[width] duration-500"
                    style={{ width: `${Math.max(st.percentage, st.count > 0 ? 8 : 0)}%` }}
                  />
                </div>
              </li>
            ))}
          </ul>
          <dl className="mt-5 grid grid-cols-4 divide-x divide-line rounded-lg border border-line text-center">
            {[
              { label: "Open", value: metrics.openDealsCount },
              { label: "Won", value: metrics.wonDealsCount },
              { label: "Lost", value: metrics.lostDealsCount },
              { label: "Win Rate", value: `${metrics.winRate}%` },
            ].map((m) => (
              <div key={m.label} className="px-2 py-2.5">
                <dt className="text-[11.5px] text-ink-3">{m.label}</dt>
                <dd className="mt-0.5 text-[14px] font-semibold tabular-nums text-ink">{m.value}</dd>
              </div>
            ))}
          </dl>
        </Section>

        <Section
          flush
          title="Recent Activity"
          description={`${pendingTasks.length} pending task${pendingTasks.length === 1 ? "" : "s"}`}
          actions={<Segmented items={activityItems} value={activityFilter} onChange={setActivityFilter} />}
          className="flex flex-col"
          bodyClassName="flex flex-1 flex-col"
        >
          {activityStream.length === 0 ? (
            <EmptyState
              compact
              icon={AlertCircle}
              title="No activity yet"
              body="Calls, messages, tasks and deal changes for this account show up here."
            />
          ) : (
            <ul className="max-h-[340px] divide-y divide-line overflow-y-auto border-t border-line">
              {activityStream.map((act) => {
                const IconComponent = act.icon;
                return (
                  <li key={act.id} className="flex items-center gap-3 px-5 py-2.5 transition-colors hover:bg-surface-2">
                    <IconComponent aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-4" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] font-medium text-ink">{act.title}</p>
                      <p className="truncate text-[12px] text-ink-3">{act.subtitle}</p>
                    </div>
                    <StatusPill tone={act.tone} className="shrink-0 capitalize">{act.badge}</StatusPill>
                    <span className="w-14 shrink-0 text-right text-[12px] tabular-nums text-ink-3">{formatRelativeTime(act.timestamp)}</span>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="mt-auto flex items-center justify-end border-t border-line px-5 py-2">
            <Button variant="ghost" size="sm" onClick={() => navigate(`/account/${accountId}/contacts`)}>
              Manage Contacts
              <ArrowRight aria-hidden="true" />
            </Button>
          </div>
        </Section>
      </div>
    </Page>
  );
}
