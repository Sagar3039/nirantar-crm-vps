import { useState, useEffect, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import {
  Users, GitBranch, Phone, MessageSquare, FileText, RefreshCw, Plus,
  Building2, TrendingUp, ListChecks, Play, Pause, RotateCcw
} from "lucide-react";
import {
  AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, PieChart, Pie, Cell
} from "recharts";
import { format, subDays, subMonths } from "date-fns";
import { useAuth } from "@/lib/AuthContext";
import OnboardingWizard from "@/components/onboarding/OnboardingWizard";
import { _listDocs } from "@/lib/firestoreCrud";
import { collection, query, where, getAggregateFromServer, count, sum } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { CREATED_FIELDS, DEAL_CLOSED_FIELDS, recordDate, periodTotals, trendOf } from "@/components/marketing/reporting/reportData";
import { Button } from "@/components/ui/button";
import { Page, PageHeader, Section, Segmented, StatCard, StatGrid, EmptyState, StatusPill } from "@/components/app/kit";

const DONUT_COLORS = {
  lead: "#3b82f6",       // Blue
  prospect: "#3b82f6",   // Purple
  customer: "#10b981",   // Emerald
  churned: "#ef4444",    // Red
  unqualified: "#94a3b8" // Slate
};

const dealValue = (d) => Number(d?.value) || 0;
const isoOf = (rec, fields) => recordDate(rec, fields)?.toISOString() || "";
const byNewest = (fields) => (a, b) => (recordDate(b, fields)?.getTime() || 0) - (recordDate(a, fields)?.getTime() || 0);

/**
 * Exact totals from Firestore aggregation queries (nothing downloaded, no record cap).
 * scopeIds = null -> whole collection (platform admin); otherwise sub-account ids, 30 per `in` query.
 */
async function loadServerTotals(scopeIds) {
  const scopes = scopeIds === null ? [null] : [];
  if (scopeIds) for (let i = 0; i < scopeIds.length; i += 30) scopes.push(scopeIds.slice(i, i + 30));
  const out = { contactCount: 0, dealCount: 0, dealValue: 0, wonCount: 0, wonValue: 0, lostCount: 0, lostValue: 0 };
  if (!scopes.length) return out;
  const q = (coll, scope, ...extra) => query(collection(db, coll), ...(scope ? [where("sub_account_id", "in", scope)] : []), ...extra);
  const agg = (qq) => getAggregateFromServer(qq, { n: count(), v: sum("value") }).then((s) => s.data());
  const parts = await Promise.all(
    scopes.map((scope) =>
      Promise.all([
        getAggregateFromServer(q("Contact", scope), { n: count() }).then((s) => s.data()),
        agg(q("Deal", scope)),
        agg(q("Deal", scope, where("status", "==", "won"))),
        agg(q("Deal", scope, where("status", "==", "lost"))),
        agg(q("Deal", scope, where("status", "==", "abandoned"))),
      ])
    )
  );
  for (const [c, all, won, lost, abandoned] of parts) {
    out.contactCount += c.n || 0;
    out.dealCount += all.n || 0;
    out.dealValue += all.v || 0;
    out.wonCount += won.n || 0;
    out.wonValue += won.v || 0;
    out.lostCount += (lost.n || 0) + (abandoned.n || 0);
    out.lostValue += (lost.v || 0) + (abandoned.v || 0);
  }
  return out;
}

const DEFAULT_STAGES = [
  { name: "New Lead", color: "#3b82f6" },
  { name: "Contacted", color: "#3b82f6" },
  { name: "Meeting Scheduled", color: "#3b82f6" },
  { name: "Proposal Sent", color: "#f59e0b" },
  { name: "Negotiation", color: "#ec4899" },
  { name: "Closed Won", color: "#10b981" }
];

export default function Dashboard() {
  const navigate = useNavigate();
  const { user, activeAgencyId, setActiveAgencyId } = useAuth();
  const [contacts, setContacts] = useState([]);
  const [deals, setDeals] = useState([]);
  const [activities, setActivities] = useState([]);
  const [pipelines, setPipelines] = useState([]);
  const [subAccounts, setSubAccounts] = useState([]);
  const [serverTotals, setServerTotals] = useState(null);
  const [loading, setLoading] = useState(true);
  const [timeframe, setTimeframe] = useState("30d"); // "7d" | "30d" | "6m" | "12m"
  const [activityFilter, setActivityFilter] = useState("all"); // "all" | "deals" | "contacts" | "calls_sms" | "tasks"
  const [showOnboardingModal, setShowOnboardingModal] = useState(false);

  const loadData = () => {
    setLoading(true);
    Promise.all([
      // Full scoped lists (no 300 cap) for charts and trends; headline totals come from aggregations below.
      _listDocs("Contact").catch(() => []),
      _listDocs("Deal").catch(() => []),
      _listDocs("Activity").catch(() => []),
      _listDocs("Pipeline").catch(() => []),
      _listDocs("SubAccount").catch(() => []),
    ]).then(([c, d, a, p, s]) => {
      let subAccsList = Array.isArray(s) ? s : [];
      let contactsList = Array.isArray(c) ? c : [];
      let dealsList = Array.isArray(d) ? d : [];
      let activitiesList = Array.isArray(a) ? a : [];
      let pipelinesList = Array.isArray(p) ? p : [];

      if (user?.isPlatformAdmin) {
        if (activeAgencyId) {
          subAccsList = subAccsList.filter((acc) => acc.agency_id === activeAgencyId);
          const scopedSubAccountIds = new Set(subAccsList.map((acc) => acc.id));
          contactsList = contactsList.filter((item) => scopedSubAccountIds.has(item.sub_account_id));
          dealsList = dealsList.filter((item) => scopedSubAccountIds.has(item.sub_account_id));
          activitiesList = activitiesList.filter((item) => scopedSubAccountIds.has(item.sub_account_id));
        }
      } else if (user?.agency_id || (user?.assigned_subaccounts && user.assigned_subaccounts.length > 0)) {
        const assignedSet = new Set(user?.assigned_subaccounts || []);
        const cleanUserEmail = user?.email?.toLowerCase().trim();
        subAccsList = subAccsList.filter((acc) =>
          (user?.agency_id && acc.agency_id === user.agency_id) ||
          assignedSet.has(acc.id) ||
          (user?.uid && acc.owner_uid === user.uid) ||
          (cleanUserEmail && (acc.owner_email?.toLowerCase() === cleanUserEmail || acc.email?.toLowerCase() === cleanUserEmail))
        );
        const scopedSubAccountIds = new Set(subAccsList.map((acc) => acc.id));
        contactsList = contactsList.filter((item) => scopedSubAccountIds.has(item.sub_account_id));
        dealsList = dealsList.filter((item) => scopedSubAccountIds.has(item.sub_account_id));
        activitiesList = activitiesList.filter((item) => scopedSubAccountIds.has(item.sub_account_id));
      }

      setContacts([...contactsList].sort(byNewest(CREATED_FIELDS)));
      setDeals([...dealsList].sort(byNewest(["updated_at", "updated_date", ...CREATED_FIELDS])));
      setActivities([...activitiesList].sort(byNewest(CREATED_FIELDS)).slice(0, 100));
      setPipelines(pipelinesList);
      setSubAccounts(subAccsList);
      setLoading(false);

      const globalScope = Boolean(user?.isPlatformAdmin && !activeAgencyId);
      setServerTotals(null);
      loadServerTotals(globalScope ? null : subAccsList.map((acc) => acc.id))
        .then(setServerTotals)
        .catch((err) => console.warn("Dashboard totals aggregation failed; using loaded records:", err?.code || err?.message));
    });
  };

  useEffect(() => {
    loadData();
  }, [activeAgencyId, user?.isPlatformAdmin]);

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

  // --- Dynamic Revenue Trajectory Chart Data ---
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
      // 6 intervals of 5 days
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

    // 12m default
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
    // Collect active stages from first pipeline or default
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

    // 1. Base44 Activity records
    activities.forEach(act => {
      let icon = FileText;
      let badgeClass = "bg-surface-3 text-ink-2 dark:bg-surface-3 dark:text-ink-3";
      let category = "tasks";

      if (act.type === "call") {
        icon = Phone;
        badgeClass = "bg-blue-500/10 text-blue-300 dark:bg-blue-900/30 dark:text-blue-300";
        category = "calls_sms";
      } else if (act.type === "sms" || act.type === "message") {
        icon = MessageSquare;
        badgeClass = "bg-blue-500/10 text-blue-300 dark:bg-blue-900/30 dark:text-blue-300";
        category = "calls_sms";
      } else if (act.type === "note") {
        icon = FileText;
        badgeClass = "bg-amber-500/10 text-amber-300 dark:bg-amber-900/30 dark:text-amber-300";
        category = "tasks";
      }

      stream.push({
        id: `act-${act.id}`,
        title: act.title || `${act.type?.toUpperCase() || "Activity"} logged`,
        subtitle: act.contact_name ? `Contact: ${act.contact_name}` : (act.description || "Activity record"),
        timestamp: isoOf(act, CREATED_FIELDS) || act.due_date || "",
        icon,
        badge: act.type || "task",
        badgeClass,
        category
      });
    });

    // 2. Deal events
    deals.slice(0, 15).forEach(d => {
      const isWon = d.status === "won";
      const isLost = d.status === "lost";
      stream.push({
        id: `deal-${d.id}`,
        title: isWon ? `Won ${d.title}` : isLost ? `Lost ${d.title}` : `${d.title} moved to ${d.stage || "a new stage"}`,
        subtitle: `${d.stage || "Opportunity"} • $${Number(d.value || 0).toLocaleString()} ${d.contact_name ? `• ${d.contact_name}` : ""}`,
        timestamp: isoOf(d, ["updated_at", "updated_date", ...CREATED_FIELDS]),
        icon: GitBranch,
        badge: isWon ? "Won" : d.status || "Open",
        badgeClass: isWon
          ? "bg-emerald-500/10 text-emerald-300 dark:bg-emerald-900/30 dark:text-emerald-300"
          : isLost
            ? "bg-red-500/10 text-red-300 dark:bg-red-900/30 dark:text-red-300"
            : "bg-blue-500/10 text-blue-300 dark:bg-blue-900/30 dark:text-blue-300",
        category: "deals"
      });
    });

    // 3. Contact additions
    contacts.slice(0, 15).forEach(c => {
      const name = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.email || "New Contact";
      stream.push({
        id: `contact-${c.id}`,
        title: `Added ${name}`,
        subtitle: c.company || c.email || "No company",
        timestamp: isoOf(c, CREATED_FIELDS),
        icon: Users,
        badge: c.status || "lead",
        badgeClass: "bg-blue-500/10 text-blue-300 dark:bg-blue-900/30 dark:text-blue-300",
        category: "contacts"
      });
    });

    // Sort descending by timestamp
    stream.sort((a, b) => (new Date(b.timestamp).getTime() || 0) - (new Date(a.timestamp).getTime() || 0));

    // Filter by tab
    if (activityFilter === "all") return stream.slice(0, 12);
    return stream.filter(s => s.category === activityFilter).slice(0, 12);
  }, [activities, deals, contacts, activityFilter]);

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

  // --- Real-time Interactive Time Tracker State (with localStorage persistence) ---
  const [timerSeconds, setTimerSeconds] = useState(() => {
    const saved = localStorage.getItem("nirantar_timer_seconds");
    return saved ? parseInt(saved, 10) || 0 : 0;
  });
  const [timerIsRunning, setTimerIsRunning] = useState(() => {
    const saved = localStorage.getItem("nirantar_timer_running");
    return saved === "true";
  });
  const [timerLabel, setTimerLabel] = useState("Active Deal Session");

  useEffect(() => {
    let interval = null;
    if (timerIsRunning) {
      interval = setInterval(() => {
        setTimerSeconds((prev) => {
          const next = prev + 1;
          localStorage.setItem("nirantar_timer_seconds", next.toString());
          return next;
        });
      }, 1000);
    } else {
      clearInterval(interval);
    }
    localStorage.setItem("nirantar_timer_running", timerIsRunning.toString());
    return () => clearInterval(interval);
  }, [timerIsRunning]);

  const formatTimer = (totalSeconds) => {
    const hrs = Math.floor(totalSeconds / 3600);
    const mins = Math.floor((totalSeconds % 3600) / 60);
    const secs = totalSeconds % 60;
    return `${hrs.toString().padStart(2, "0")}:${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
  };

  const handleToggleTimer = () => {
    setTimerIsRunning((prev) => !prev);
  };

  const handleResetTimer = () => {
    setTimerIsRunning(false);
    setTimerSeconds(0);
    localStorage.setItem("nirantar_timer_seconds", "0");
    localStorage.setItem("nirantar_timer_running", "false");
  };

  const formatCurrency = (val) => {
    if (val >= 1000000) return `$${(val / 1000000).toFixed(1)}M`;
    if (val >= 1000) return `$${(val / 1000).toFixed(1)}k`;
    return `$${Number(val || 0).toLocaleString()}`;
  };

  const isOwner = user?.role === 'agency_owner' || user?.isAgencyOwner;

  if (loading) {
    return (
      <Page>
        <PageHeader title="Dashboard" description="Loading your agency numbers…" />
        <StatGrid>
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="panel h-[106px] animate-pulse" />
          ))}
        </StatGrid>
        <div className="grid gap-3 lg:grid-cols-3">
          <div className="panel h-72 animate-pulse lg:col-span-2" />
          <div className="panel h-72 animate-pulse" />
        </div>
      </Page>
    );
  }

  const progressData = [
    { name: "Won", value: metrics.wonDealsCount },
    { name: "Open", value: metrics.openOpportunitiesCount },
    { name: "Other", value: Math.max(0, metrics.totalDealsCount - metrics.wonDealsCount - metrics.openOpportunitiesCount) },
  ];
  const progressColors = ["#2563EB", "#60A5FA", "#23252a"];

  const contactTone = (status) => {
    const s = String(status || "lead").toLowerCase();
    if (s === "customer") return "green";
    if (s === "in_progress") return "amber";
    if (s === "churned") return "red";
    if (s === "unqualified") return "neutral";
    return "blue";
  };

  const activityTone = (item) => {
    if (item.category === "deals") {
      if (item.badge === "Won") return "green";
      if (item.badge === "lost") return "red";
      return "blue";
    }
    if (item.badge === "note") return "amber";
    if (item.category === "tasks") return "neutral";
    return "blue";
  };

  const activityFilters = [
    { key: "all", label: "All" },
    { key: "deals", label: "Deals" },
    { key: "contacts", label: "Contacts" },
    { key: "calls_sms", label: "Calls & SMS" },
    { key: "tasks", label: "Tasks" },
  ];

  const rowCls = "flex w-full items-center gap-3 px-5 py-2.5 text-left transition-colors hover:bg-surface-2";

  return (
    <Page>
      <PageHeader
        title="Dashboard"
        description="Pipeline, revenue and recent activity across your sub-accounts."
        actions={
          <>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Refresh data"
              title="Refresh data"
              onClick={loadData}
              className="h-8 w-8 text-ink-3"
            >
              <RefreshCw aria-hidden="true" />
            </Button>
            {isOwner && (
              <Button variant="outline" size="sm" onClick={() => setShowOnboardingModal(true)}>
                <ListChecks aria-hidden="true" />
                Quick Setup
              </Button>
            )}
            <Button size="sm" onClick={() => navigate("/pipelines")}>
              <Plus aria-hidden="true" />
              Add Deal
            </Button>
          </>
        }
      />

      {showOnboardingModal && isOwner && (
        <OnboardingWizard
          onComplete={() => {
            setShowOnboardingModal(false);
            loadData();
          }}
          onDismiss={() => setShowOnboardingModal(false)}
        />
      )}

      <StatGrid>
        <StatCard
          label="Open Pipeline"
          value={formatCurrency(metrics.pipelineValue)}
          hint={`${metrics.openDealsCount} open ${metrics.openDealsCount === 1 ? "deal" : "deals"}`}
          icon={GitBranch}
          to="/pipelines"
        />
        <StatCard
          label="Revenue Won"
          value={formatCurrency(metrics.revenueWon)}
          hint={`${metrics.wonDealsCount} won · ${metrics.lostDealsCount} lost`}
          icon={TrendingUp}
          to="/reports"
        />
        <StatCard
          label="Contacts"
          value={metrics.totalContactsCount.toLocaleString()}
          trend={metrics.contactsTrend || undefined}
          hint={metrics.contactsTrend ? "new vs. previous 30 days" : "Added across all accounts"}
          icon={Users}
          to="/contacts"
        />
        <StatCard
          label="Sub-Accounts"
          value={subAccounts.length}
          hint="Client accounts you manage"
          icon={Building2}
          to="/sub-accounts"
        />
      </StatGrid>

      <div className="grid gap-3 lg:grid-cols-3">
        {/* Revenue chart */}
        <Section
          title="Revenue"
          description="Won deal value over time"
          className="lg:col-span-2"
          actions={
            <Segmented
              items={[
                { key: "7d", label: "7D" },
                { key: "30d", label: "30D" },
                { key: "6m", label: "6M" },
              ]}
              value={timeframe}
              onChange={setTimeframe}
            />
          }
        >
          <div className="h-60 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={revenueChartData} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
                <CartesianGrid stroke="#23252a" vertical={false} />
                <XAxis dataKey="label" stroke="#62666d" fontSize={11} tickLine={false} axisLine={false} dy={6} />
                <YAxis
                  stroke="#62666d"
                  fontSize={11}
                  tickLine={false}
                  axisLine={false}
                  width={48}
                  tickFormatter={(val) => formatCurrency(val)}
                />
                <Tooltip
                  cursor={{ stroke: "#34343a" }}
                  content={({ active, payload }) => {
                    if (active && payload && payload.length) {
                      const data = payload[0].payload;
                      return (
                        <div className="rounded-lg border border-line-2 bg-surface-2 px-3 py-2 text-[12px] shadow-lg">
                          <p className="text-ink-3">{data.fullDate}</p>
                          <p className="mt-0.5 font-semibold tabular-nums text-ink">
                            ${Number(data.revenue || 0).toLocaleString()}
                          </p>
                          <p className="text-ink-3">{data.deals} {data.deals === 1 ? "deal" : "deals"} closed</p>
                        </div>
                      );
                    }
                    return null;
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="revenue"
                  stroke="#3b82f6"
                  strokeWidth={2}
                  fill="#2563EB"
                  fillOpacity={0.08}
                  dot={false}
                  activeDot={{ r: 4, fill: "#60A5FA", stroke: "#08090a", strokeWidth: 2 }}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Section>

        {/* Deal outcome */}
        <Section title="Deal Progress" description="Share of deals won">
          <div className="relative h-36 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={[{ name: "Track", value: 1 }]}
                  cx="50%"
                  cy="88%"
                  startAngle={180}
                  endAngle={0}
                  innerRadius={66}
                  outerRadius={84}
                  stroke="none"
                  fill="#1c1d1f"
                  dataKey="value"
                  isAnimationActive={false}
                />
                <Pie
                  data={progressData}
                  cx="50%"
                  cy="88%"
                  startAngle={180}
                  endAngle={0}
                  innerRadius={66}
                  outerRadius={84}
                  stroke="none"
                  dataKey="value"
                >
                  {progressColors.map((c) => (
                    <Cell key={c} fill={c} />
                  ))}
                </Pie>
              </PieChart>
            </ResponsiveContainer>
            <div className="absolute inset-x-0 bottom-1 text-center">
              <p className="stat-value text-[26px] font-semibold leading-8 tracking-[-0.02em] text-ink">{metrics.winRate}%</p>
              <p className="text-[12px] text-ink-3">Win rate</p>
            </div>
          </div>
          <dl className="mt-5 grid grid-cols-3 gap-2 border-t border-line pt-4">
            {progressData.map((p, i) => (
              <div key={p.name}>
                <dt className="flex items-center gap-1.5 text-[12px] text-ink-3">
                  <span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ backgroundColor: i === 2 ? "#34343a" : progressColors[i] }} />
                  {p.name}
                </dt>
                <dd className="mt-0.5 text-[14px] font-semibold tabular-nums text-ink">{p.value}</dd>
              </div>
            ))}
          </dl>
        </Section>
      </div>

      <div className="grid gap-3 lg:grid-cols-3">
        {/* Active deals */}
        <Section
          title="Active Deals"
          flush
          actions={
            <Button variant="ghost" size="sm" className="h-7 px-2 text-ink-3" onClick={() => navigate("/pipelines")}>
              <Plus aria-hidden="true" />
              New Deal
            </Button>
          }
        >
          {deals.length === 0 ? (
            <EmptyState
              compact
              icon={GitBranch}
              title="No deals yet"
              body="Add a deal to a pipeline to start tracking value here."
              action={<Button variant="outline" size="sm" onClick={() => navigate("/pipelines")}>Open Pipelines</Button>}
            />
          ) : (
            <ul className="divide-y divide-line border-t border-line pb-1">
              {deals.slice(0, 5).map((d) => (
                <li key={d.id}>
                  <button type="button" onClick={() => navigate("/pipelines")} className={rowCls}>
                    <span className="grid h-7 w-7 flex-shrink-0 place-items-center rounded-md bg-surface-3 text-[11px] font-semibold text-ink-2 ring-1 ring-line-2">
                      {(d.title || "D")[0].toUpperCase()}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13.5px] font-medium text-ink">{d.title || "Untitled Deal"}</span>
                      <span className="block truncate text-[12px] text-ink-3">{d.stage || "Opportunity"}</span>
                    </span>
                    <span className="text-[13px] font-medium tabular-nums text-ink-2">${Number(d.value || 0).toLocaleString()}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Section>

        {/* Recent contacts */}
        <Section
          title="Recent Contacts"
          flush
          actions={
            <Button variant="ghost" size="sm" className="h-7 px-2 text-ink-3" onClick={() => navigate("/contacts")}>
              <Plus aria-hidden="true" />
              Add Contact
            </Button>
          }
        >
          {contacts.length === 0 ? (
            <EmptyState
              compact
              icon={Users}
              title="No contacts yet"
              body="Add or import contacts and the newest will show here."
              action={<Button variant="outline" size="sm" onClick={() => navigate("/contacts")}>Open Contacts</Button>}
            />
          ) : (
            <ul className="divide-y divide-line border-t border-line pb-1">
              {contacts.slice(0, 5).map((c) => {
                const name = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.email || "Contact";
                const statusLabel = String(c.status || "lead").replace(/_/g, " ");
                return (
                  <li key={c.id}>
                    <button type="button" onClick={() => navigate("/contacts")} className={rowCls}>
                      <span className="grid h-7 w-7 flex-shrink-0 place-items-center rounded-full bg-surface-3 text-[11px] font-semibold text-ink-2 ring-1 ring-line-2">
                        {name[0].toUpperCase()}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13.5px] font-medium text-ink">{name}</span>
                        <span className="block truncate text-[12px] text-ink-3">{c.company || c.email || "No company"}</span>
                      </span>
                      <StatusPill tone={contactTone(c.status)} className="capitalize">{statusLabel}</StatusPill>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </Section>

        {/* Today: reminder + time tracker */}
        <div className="flex flex-col gap-3">
          <Section
            title="Pipeline Review"
            description="Today, 2:00 – 4:00 PM"
            actions={<StatusPill tone="blue">Today</StatusPill>}
          >
            <p className="text-[13px] text-ink-2">
              Review {metrics.openOpportunitiesCount} open {metrics.openOpportunitiesCount === 1 ? "deal" : "deals"} across {subAccounts.length || 1} {subAccounts.length === 1 ? "account" : "accounts"}.
            </p>
            <Button variant="outline" size="sm" className="mt-4 w-full" onClick={() => navigate("/settings?tab=team")}>
              <Phone aria-hidden="true" />
              Start Team Review
            </Button>
          </Section>

          <Section
            title="Time Tracker"
            actions={
              <StatusPill tone={timerIsRunning ? "green" : "neutral"}>{timerIsRunning ? "Running" : "Paused"}</StatusPill>
            }
            className="flex-1"
          >
            <p className="font-mono text-[28px] font-medium leading-9 tracking-[-0.02em] tabular-nums text-ink">
              {formatTimer(timerSeconds)}
            </p>
            <div className="mt-4 flex items-center gap-2">
              <Button size="sm" variant={timerIsRunning ? "outline" : "default"} onClick={handleToggleTimer} title={timerIsRunning ? "Pause timer" : "Start timer"}>
                {timerIsRunning ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
                {timerIsRunning ? "Pause" : "Start"}
              </Button>
              <Button size="sm" variant="ghost" onClick={handleResetTimer} title="Reset timer">
                <RotateCcw aria-hidden="true" />
                Reset
              </Button>
            </div>
          </Section>
        </div>
      </div>

      {/* Activity feed */}
      <Section
        title="Recent Activity"
        flush
        actions={
          <Segmented className="hidden md:inline-flex" items={activityFilters} value={activityFilter} onChange={setActivityFilter} />
        }
      >
        <div className="overflow-x-auto px-5 pb-3 md:hidden">
          <Segmented className="[&>button]:whitespace-nowrap" items={activityFilters} value={activityFilter} onChange={setActivityFilter} />
        </div>
        {activityStream.length === 0 ? (
          <EmptyState compact icon={FileText} title="No activity yet" body="Calls, messages, deals and new contacts will appear here as they happen." />
        ) : (
          <ul className="divide-y divide-line border-t border-line">
            {activityStream.slice(0, 8).map((item) => (
              <li key={item.id} className="flex items-center gap-3 px-5 py-2.5">
                <item.icon aria-hidden="true" className="h-4 w-4 flex-shrink-0 text-ink-4" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13.5px] text-ink">{item.title}</span>
                  <span className="block truncate text-[12px] text-ink-3">{item.subtitle}</span>
                </span>
                <StatusPill tone={activityTone(item)} className="hidden capitalize sm:inline-flex">{item.badge}</StatusPill>
                <span className="w-16 flex-shrink-0 text-right text-[12px] tabular-nums text-ink-3">{formatRelativeTime(item.timestamp)}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </Page>
  );
}
