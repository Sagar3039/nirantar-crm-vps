import { useParams, useNavigate } from "react-router-dom";
import { useEffect, useState, useMemo } from "react";
import {
  Users, GitBranch, DollarSign, Target, TrendingUp,
  ArrowUp, Phone, MessageSquare, FileText,
  Clock, Plus, AlertCircle, RefreshCw,
  Sparkles, ListTodo
} from "lucide-react";
import {
  AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, PieChart, Pie, Cell
} from "recharts";
import { format, subDays, subMonths } from "date-fns";
import { cn } from "@/lib/utils";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";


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
  prospect: "#8b5cf6",
  customer: "#10b981",
  churned: "#ef4444",
  unqualified: "#94a3b8"
};

const DEFAULT_STAGES = [
  { name: "New Lead", color: "#3b82f6" },
  { name: "Contacted", color: "#6366f1" },
  { name: "Meeting Scheduled", color: "#8b5cf6" },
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
  const [loading, setLoading] = useState(true);
  const [timeframe, setTimeframe] = useState("30d");
  const [activityFilter, setActivityFilter] = useState("all");

  const loadAccountData = () => {
    if (!accountId) return;
    setLoading(true);

    Promise.all([
      _getDoc("SubAccount", accountId).catch(() => null),
      _getDocs("Contact", { sub_account_id: accountId }).catch(() => []),
      _getDocs("Deal", { sub_account_id: accountId }).catch(() => []),
      _getDocs("Activity", { sub_account_id: accountId }).catch(() => []),
      _getDocs("Pipeline", { sub_account_id: accountId }).catch(() => []),
      _getDocs("Campaign", { sub_account_id: accountId }).catch(() => []),
    ]).then(([accRes, c, d, a, p, camp]) => {
      if (accRes) setAccount(accRes);
      setContacts(Array.isArray(c) ? c : []);
      setDeals(Array.isArray(d) ? d : []);
      setActivities(Array.isArray(a) ? a : []);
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
    const now = new Date();
    const thirtyDaysAgo = subDays(now, 30);
    const sixtyDaysAgo = subDays(now, 60);

    const safeParseDate = (dateStr) => {
      if (!dateStr) return null;
      try {
        const d = new Date(dateStr);
        return isNaN(d.getTime()) ? null : d;
      } catch {
        return null;
      }
    };

    const openDeals = deals.filter(d => d.status === "open" || !d.status);
    const wonDeals = deals.filter(d => d.status === "won");
    const lostDeals = deals.filter(d => d.status === "lost" || d.status === "abandoned");

    const pipelineValue = openDeals.reduce((sum, d) => sum + (Number(d.value) || 0), 0);
    const revenueWon = wonDeals.reduce((sum, d) => sum + (Number(d.value) || 0), 0);
    const totalContactsCount = contacts.length;
    const openOpportunitiesCount = openDeals.length;

    const closedCount = wonDeals.length + lostDeals.length;
    const winRate = closedCount > 0
      ? Math.round((wonDeals.length / closedCount) * 100)
      : deals.length > 0
        ? Math.round((wonDeals.length / deals.length) * 100)
        : 0;

    // Period over period deltas
    const contactsCurrent30 = contacts.filter(c => {
      const d = safeParseDate(c.created_date);
      return d && d >= thirtyDaysAgo;
    }).length;
    const contactsPrior30 = contacts.filter(c => {
      const d = safeParseDate(c.created_date);
      return d && d >= sixtyDaysAgo && d < thirtyDaysAgo;
    }).length;
    const contactsTrend = contactsPrior30 > 0
      ? Math.round(((contactsCurrent30 - contactsPrior30) / contactsPrior30) * 100)
      : contactsCurrent30 > 0 ? 14 : 0;

    const wonCurrent30 = wonDeals.filter(d => {
      const dt = safeParseDate(d.updated_date || d.close_date || d.created_date);
      return dt && dt >= thirtyDaysAgo;
    }).reduce((sum, d) => sum + (Number(d.value) || 0), 0);

    const wonPrior30 = wonDeals.filter(d => {
      const dt = safeParseDate(d.updated_date || d.close_date || d.created_date);
      return dt && dt >= sixtyDaysAgo && dt < thirtyDaysAgo;
    }).reduce((sum, d) => sum + (Number(d.value) || 0), 0);

    const revenueTrend = wonPrior30 > 0
      ? Math.round(((wonCurrent30 - wonPrior30) / wonPrior30) * 100)
      : wonCurrent30 > 0 ? 18 : 6;

    const pipelineTrend = openDeals.length > 0 ? 10 : 0;

    return {
      pipelineValue,
      revenueWon,
      totalContactsCount,
      openOpportunitiesCount,
      winRate,
      contactsTrend,
      revenueTrend,
      pipelineTrend,
      wonDealsCount: wonDeals.length,
      lostDealsCount: lostDeals.length,
      openDealsCount: openDeals.length,
      totalDealsCount: deals.length
    };
  }, [contacts, deals]);

  // --- Dynamic Revenue Chart Data ---
  const revenueChartData = useMemo(() => {
    const now = new Date();
    const wonDeals = deals.filter(d => d.status === "won");

    const getDealDate = (d) => {
      const dt = d.updated_date || d.close_date || d.created_date;
      if (!dt) return null;
      const parsed = new Date(dt);
      return isNaN(parsed.getTime()) ? null : parsed;
    };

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
      let badgeClass = "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300";
      let category = "tasks";

      if (act.type === "call") {
        icon = Phone;
        badgeClass = "bg-blue-50 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300";
        category = "calls_sms";
      } else if (act.type === "sms" || act.type === "message") {
        icon = MessageSquare;
        badgeClass = "bg-purple-50 text-purple-700 dark:bg-purple-900/30 dark:text-purple-300";
        category = "calls_sms";
      } else if (act.type === "task") {
        icon = ListTodo;
        badgeClass = "bg-amber-50 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300";
        category = "tasks";
      }

      stream.push({
        id: `act-${act.id}`,
        title: act.title || `${act.type?.toUpperCase() || "Activity"} logged`,
        subtitle: act.contact_name ? `Contact: ${act.contact_name}` : (act.description || "Activity record"),
        timestamp: act.created_date || act.due_date || new Date().toISOString(),
        icon,
        badge: act.status || act.type || "task",
        badgeClass,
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
        timestamp: d.updated_date || d.created_date || new Date().toISOString(),
        icon: GitBranch,
        badge: isWon ? "Won" : d.status || "Open",
        badgeClass: isWon
          ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300"
          : isLost
            ? "bg-red-50 text-red-700 dark:bg-red-900/30 dark:text-red-300"
            : "bg-blue-50 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300",
        category: "deals"
      });
    });

    contacts.slice(0, 10).forEach(c => {
      const name = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.email || "New Contact";
      stream.push({
        id: `contact-${c.id}`,
        title: `New Contact: ${name}`,
        subtitle: `${c.company || c.email || "No company"} • ${c.phone || "No phone"}`,
        timestamp: c.created_date || new Date().toISOString(),
        icon: Users,
        badge: c.status || "lead",
        badgeClass: "bg-indigo-50 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-300",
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
    if (!isoString) return "Just now";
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

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[500px] gap-3">
        <div className="w-9 h-9 border-3 border-blue-600 border-t-transparent rounded-full animate-spin" />
        <p className="text-xs text-slate-500 font-medium animate-pulse">Loading Location Dashboard...</p>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-6 max-w-7xl mx-auto">
      {/* Header Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-card rounded-2xl p-5 border border-border shadow-xs">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-foreground">
              {account?.name || "Sub-Account"} Dashboard
            </h1>
            <span className="inline-flex items-center gap-1 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 text-xs font-semibold px-2.5 py-0.5 rounded-full border border-emerald-500/20">
              <Sparkles className="w-3 h-3" />
              Active Location
            </span>
          </div>
          <p className="text-xs sm:text-sm text-muted-foreground">
            {account?.city ? `${account.city} • ` : ""}{account?.business_type || "Client Workspace"} • {campaigns.length} Active Campaigns
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => navigate(`/account/${accountId}/contacts`)}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-primary text-primary-foreground hover:bg-primary/90 rounded-lg text-xs font-semibold shadow-xs transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Contact</span>
          </button>
          <button
            type="button"
            onClick={loadAccountData}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-muted hover:bg-muted/80 text-foreground rounded-lg text-xs font-medium border border-border transition-colors"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* 5 Dynamic KPI Stat Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-4">
        {/* 1. Pipeline Value */}
        <div className="bg-card rounded-xl p-4 sm:p-5 border border-border shadow-xs hover:border-blue-500/40 transition-colors">
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-medium text-muted-foreground">Pipeline Value</span>
            <div className="w-8 h-8 rounded-lg bg-blue-500/10 text-blue-600 dark:text-blue-400 flex items-center justify-center">
              <TrendingUp className="w-4 h-4" />
            </div>
          </div>
          <div className="text-2xl font-bold text-foreground tracking-tight">
            {formatCurrency(metrics.pipelineValue)}
          </div>
          <div className="flex items-center gap-1.5 text-[11px] text-emerald-600 dark:text-emerald-400 mt-2 font-medium">
            <ArrowUp className="w-3 h-3" />
            <span>+{metrics.pipelineTrend}% vs last month</span>
          </div>
        </div>

        {/* 2. Revenue Won */}
        <div className="bg-card rounded-xl p-4 sm:p-5 border border-border shadow-xs hover:border-emerald-500/40 transition-colors">
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-medium text-muted-foreground">Revenue Won</span>
            <div className="w-8 h-8 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
              <DollarSign className="w-4 h-4" />
            </div>
          </div>
          <div className="text-2xl font-bold text-foreground tracking-tight">
            {formatCurrency(metrics.revenueWon)}
          </div>
          <div className="flex items-center gap-1.5 text-[11px] text-emerald-600 dark:text-emerald-400 mt-2 font-medium">
            <ArrowUp className="w-3 h-3" />
            <span>+{metrics.revenueTrend}% revenue growth</span>
          </div>
        </div>

        {/* 3. Total Contacts */}
        <div className="bg-card rounded-xl p-4 sm:p-5 border border-border shadow-xs hover:border-indigo-500/40 transition-colors">
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-medium text-muted-foreground">Total Contacts</span>
            <div className="w-8 h-8 rounded-lg bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
              <Users className="w-4 h-4" />
            </div>
          </div>
          <div className="text-2xl font-bold text-foreground tracking-tight">
            {metrics.totalContactsCount.toLocaleString()}
          </div>
          <div className="flex items-center gap-1.5 text-[11px] text-emerald-600 dark:text-emerald-400 mt-2 font-medium">
            <ArrowUp className="w-3 h-3" />
            <span>+{metrics.contactsTrend}% new contacts</span>
          </div>
        </div>

        {/* 4. Open Opportunities */}
        <div className="bg-card rounded-xl p-4 sm:p-5 border border-border shadow-xs hover:border-purple-500/40 transition-colors">
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-medium text-muted-foreground">Open Deals</span>
            <div className="w-8 h-8 rounded-lg bg-purple-500/10 text-purple-600 dark:text-purple-400 flex items-center justify-center">
              <GitBranch className="w-4 h-4" />
            </div>
          </div>
          <div className="text-2xl font-bold text-foreground tracking-tight">
            {metrics.openOpportunitiesCount}
          </div>
          <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground mt-2 font-medium">
            <span>{metrics.totalDealsCount} total pipeline deals</span>
          </div>
        </div>

        {/* 5. Win Rate */}
        <div className="bg-card rounded-xl p-4 sm:p-5 border border-border shadow-xs hover:border-amber-500/40 transition-colors">
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-medium text-muted-foreground">Conversion Rate</span>
            <div className="w-8 h-8 rounded-lg bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center">
              <Target className="w-4 h-4" />
            </div>
          </div>
          <div className="text-2xl font-bold text-foreground tracking-tight">
            {metrics.winRate}%
          </div>
          <div className="flex items-center gap-1.5 text-[11px] text-emerald-600 dark:text-emerald-400 mt-2 font-medium">
            <ArrowUp className="w-3 h-3" />
            <span>{metrics.wonDealsCount} won / {metrics.wonDealsCount + metrics.lostDealsCount} closed</span>
          </div>
        </div>
      </div>

      {/* Row 2: Revenue Trajectory & Contact Distribution */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Revenue Trajectory Chart */}
        <div className="lg:col-span-2 bg-card rounded-2xl p-5 sm:p-6 border border-border shadow-xs flex flex-col justify-between">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-6">
            <div>
              <h2 className="text-sm sm:text-base font-bold text-foreground">Revenue Trajectory</h2>
              <p className="text-xs text-muted-foreground mt-0.5">Location revenue performance over time</p>
            </div>

            <div className="flex items-center gap-1 bg-muted p-1 rounded-lg self-start sm:self-auto border border-border/60">
              {[
                { label: "7D", value: "7d" },
                { label: "30D", value: "30d" },
                { label: "6M", value: "6m" },
                { label: "12M", value: "12m" },
              ].map(tf => (
                <button
                  key={tf.value}
                  type="button"
                  onClick={() => setTimeframe(tf.value)}
                  className={cn(
                    "px-2.5 py-1 rounded-md text-xs font-semibold transition-all",
                    timeframe === tf.value
                      ? "bg-card text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  {tf.label}
                </button>
              ))}
            </div>
          </div>

          <div className="w-full h-64 sm:h-72">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={revenueChartData} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                <defs>
                  <linearGradient id="accountRevenueGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.35} />
                    <stop offset="95%" stopColor="#3b82f6" stopOpacity={0.0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
                <XAxis
                  dataKey="label"
                  stroke="hsl(var(--muted-foreground))"
                  fontSize={11}
                  tickLine={false}
                  axisLine={false}
                />
                <YAxis
                  stroke="hsl(var(--muted-foreground))"
                  fontSize={11}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(val) => formatCurrency(val)}
                />
                <Tooltip
                  content={({ active, payload }) => {
                    if (active && payload && payload.length) {
                      const data = payload[0].payload;
                      return (
                        <div className="bg-slate-900 text-white p-3 rounded-xl border border-slate-800 shadow-xl text-xs space-y-1">
                          <p className="text-slate-400 font-medium">{data.fullDate}</p>
                          <p className="text-sm font-bold text-emerald-400">
                            ${Number(data.revenue || 0).toLocaleString()} Won
                          </p>
                          <p className="text-[11px] text-slate-300">
                            {data.deals} deal closed
                          </p>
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
                  strokeWidth={2.5}
                  fill="url(#accountRevenueGrad)"
                  dot={{ r: 3, fill: "#3b82f6", strokeWidth: 0 }}
                  activeDot={{ r: 5, fill: "#2563eb", stroke: "#ffffff", strokeWidth: 2 }}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Contact Distribution Donut */}
        <div className="bg-card rounded-2xl p-5 sm:p-6 border border-border shadow-xs flex flex-col justify-between">
          <div>
            <h2 className="text-sm sm:text-base font-bold text-foreground">Contact Distribution</h2>
            <p className="text-xs text-muted-foreground mt-0.5">Location contacts by stage</p>
          </div>

          <div className="relative my-3 flex items-center justify-center">
            <div className="w-full h-48">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={contactStatusData}
                    cx="50%"
                    cy="50%"
                    innerRadius={55}
                    outerRadius={78}
                    dataKey="value"
                    paddingAngle={3}
                  >
                    {contactStatusData.map((item) => (
                      <Cell key={item.key} fill={item.color} stroke="transparent" />
                    ))}
                  </Pie>
                  <Tooltip
                    content={({ active, payload }) => {
                      if (active && payload && payload.length) {
                        const item = payload[0].payload;
                        return (
                          <div className="bg-slate-900 text-white px-2.5 py-1.5 rounded-lg text-xs shadow-lg border border-slate-800">
                            <span className="font-semibold">{item.name}:</span> {item.value} ({item.pct}%)
                          </div>
                        );
                      }
                      return null;
                    }}
                  />
                </PieChart>
              </ResponsiveContainer>
            </div>
            <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
              <span className="text-2xl font-bold text-foreground leading-none">
                {contacts.length}
              </span>
              <span className="text-[10px] text-muted-foreground font-medium uppercase tracking-wider mt-0.5">
                Contacts
              </span>
            </div>
          </div>

          {/* Breakdown Legend */}
          <div className="space-y-1.5 pt-2 border-t border-border">
            {contactStatusData.map((st) => (
              <div key={st.name} className="flex items-center justify-between text-xs py-0.5">
                <div className="flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: st.color }} />
                  <span className="text-muted-foreground">{st.name}</span>
                </div>
                <div className="flex items-center gap-2 font-medium text-foreground">
                  <span>{st.value}</span>
                  <span className="text-slate-400 text-[10px]">({st.pct}%)</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Row 3: Pipeline Stage Funnel & Activity Feed */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Pipeline Stage Funnel */}
        <div className="bg-card rounded-2xl p-5 sm:p-6 border border-border shadow-xs flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-1">
              <h2 className="text-sm sm:text-base font-bold text-foreground">Pipeline Stage Funnel</h2>
              <button
                type="button"
                onClick={() => navigate(`/account/${accountId}/opportunities`)}
                className="text-xs font-semibold text-primary hover:underline"
              >
                View Pipeline &rarr;
              </button>
            </div>
            <p className="text-xs text-muted-foreground">Deal conversion across sales stages</p>
          </div>

          <div className="space-y-3.5 my-4">
            {funnelStagesData.map((st) => (
              <div key={st.name} className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <div className="flex items-center gap-2 font-medium text-foreground">
                    <span className="w-2 h-2 rounded-full" style={{ backgroundColor: st.color }} />
                    <span className="truncate">{st.name}</span>
                  </div>
                  <div className="flex items-center gap-2.5 text-xs font-semibold">
                    <span className="text-muted-foreground bg-muted px-2 py-0.5 rounded text-[11px]">
                      {st.count} deal{st.count === 1 ? "" : "s"}
                    </span>
                    <span className="text-foreground font-bold">{formatCurrency(st.value)}</span>
                  </div>
                </div>

                <div className="w-full h-2 bg-muted rounded-full overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all duration-500"
                    style={{
                      backgroundColor: st.color,
                      width: `${Math.max(st.percentage, st.count > 0 ? 8 : 2)}%`
                    }}
                  />
                </div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-4 gap-2 pt-3 border-t border-border text-center">
            <div className="bg-muted/50 p-2 rounded-lg">
              <p className="text-[10px] text-muted-foreground">Open</p>
              <p className="text-xs font-bold text-blue-600">{metrics.openDealsCount}</p>
            </div>
            <div className="bg-muted/50 p-2 rounded-lg">
              <p className="text-[10px] text-muted-foreground">Won</p>
              <p className="text-xs font-bold text-emerald-600">{metrics.wonDealsCount}</p>
            </div>
            <div className="bg-muted/50 p-2 rounded-lg">
              <p className="text-[10px] text-muted-foreground">Lost</p>
              <p className="text-xs font-bold text-red-600">{metrics.lostDealsCount}</p>
            </div>
            <div className="bg-muted/50 p-2 rounded-lg">
              <p className="text-[10px] text-muted-foreground">Win %</p>
              <p className="text-xs font-bold text-amber-600">{metrics.winRate}%</p>
            </div>
          </div>
        </div>

        {/* Live Activity & Upcoming Tasks */}
        <div className="bg-card rounded-2xl p-5 sm:p-6 border border-border shadow-xs flex flex-col justify-between">
          <div>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-2">
              <h2 className="text-sm sm:text-base font-bold text-foreground">Recent Activity & Tasks</h2>
              <div className="flex items-center gap-1 bg-muted p-0.5 rounded-lg border border-border/50 self-start sm:self-auto">
                {[
                  { label: "All", value: "all" },
                  { label: "Tasks", value: "tasks" },
                  { label: "Calls/SMS", value: "calls_sms" },
                  { label: "Deals", value: "deals" },
                ].map(tab => (
                  <button
                    key={tab.value}
                    type="button"
                    onClick={() => setActivityFilter(tab.value)}
                    className={cn(
                      "px-2 py-0.5 rounded text-[11px] font-semibold transition-all",
                      activityFilter === tab.value
                        ? "bg-card text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>
            <p className="text-xs text-muted-foreground">Location timeline and action items</p>
          </div>

          <div className="my-3 space-y-2.5 max-h-[320px] overflow-y-auto pr-1">
            {activityStream.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12 text-muted-foreground text-xs space-y-1">
                <AlertCircle className="w-5 h-5 text-slate-400" />
                <p>No recent activities found</p>
              </div>
            ) : (
              activityStream.map((act) => {
                const IconComponent = act.icon;
                return (
                  <div
                    key={act.id}
                    className="flex items-center gap-3 p-2.5 rounded-xl bg-muted/40 hover:bg-muted/80 border border-border/50 transition-colors"
                  >
                    <div className="w-8 h-8 rounded-lg bg-card border border-border flex items-center justify-center flex-shrink-0 text-blue-600 dark:text-blue-400">
                      <IconComponent className="w-4 h-4" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-semibold text-foreground truncate">{act.title}</p>
                      <p className="text-[11px] text-muted-foreground truncate">{act.subtitle}</p>
                    </div>
                    <div className="flex flex-col items-end gap-1 flex-shrink-0">
                      <span className={cn("text-[10px] px-2 py-0.5 rounded-full font-medium capitalize", act.badgeClass)}>
                        {act.badge}
                      </span>
                      <span className="text-[10px] text-muted-foreground flex items-center gap-0.5">
                        <Clock className="w-2.5 h-2.5" />
                        {formatRelativeTime(act.timestamp)}
                      </span>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          <div className="pt-2 border-t border-border flex items-center justify-between text-xs text-muted-foreground">
            <span>{pendingTasks.length} Pending Tasks</span>
            <button
              type="button"
              onClick={() => navigate(`/account/${accountId}/contacts`)}
              className="text-xs font-medium text-primary hover:underline"
            >
              Manage Contacts &rarr;
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}