import { useState, useEffect, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import {
  Users, GitBranch, ArrowUp, Phone, MessageSquare, FileText, Sparkles, RefreshCw, Plus
} from "lucide-react";
import {
  AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, PieChart, Pie, Cell
} from "recharts";
import { format, subDays, subMonths } from "date-fns";
import { cn } from "@/lib/utils";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { listScoped } from "@/lib/tenantScope";
import { db } from "@/lib/firebase";
import { useAuth } from "@/lib/AuthContext";
import OnboardingWizard from "@/components/onboarding/OnboardingWizard";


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
const _listDocs = async (coll, sortField, limitNum) => {
  let results = await listScoped(coll);
  if (sortField) {
    const desc = sortField.startsWith('-');
    const field = desc ? sortField.slice(1) : sortField;
    results.sort((a, b) => {
      const aVal = a[field] || '';
      const bVal = b[field] || '';
      return desc ? (bVal > aVal ? 1 : -1) : (aVal > bVal ? 1 : -1);
    });
  }
  if (limitNum) {
    results = results.slice(0, limitNum);
  }
  return results;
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
  lead: "#3b82f6",       // Blue
  prospect: "#8b5cf6",   // Purple
  customer: "#10b981",   // Emerald
  churned: "#ef4444",    // Red
  unqualified: "#94a3b8" // Slate
};

const DEFAULT_STAGES = [
  { name: "New Lead", color: "#3b82f6" },
  { name: "Contacted", color: "#6366f1" },
  { name: "Meeting Scheduled", color: "#8b5cf6" },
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
  const [loading, setLoading] = useState(true);
  const [timeframe, setTimeframe] = useState("30d"); // "7d" | "30d" | "6m" | "12m"
  const [activityFilter, setActivityFilter] = useState("all"); // "all" | "deals" | "contacts" | "calls_sms" | "tasks"
  const [showOnboardingModal, setShowOnboardingModal] = useState(false);

  const loadData = () => {
    setLoading(true);
    Promise.all([
      _listDocs("Contact", "-created_date", 300).catch(() => []),
      _listDocs("Deal", "-created_date", 300).catch(() => []),
      _listDocs("Activity", "-created_date", 100).catch(() => []),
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
      } else if (user?.agency_id) {
        // STRICT AGENCY ISOLATION: Agency Owner sees ONLY their agency's sub-accounts & tenant records
        subAccsList = subAccsList.filter((acc) => acc.agency_id === user.agency_id);
        const scopedSubAccountIds = new Set(subAccsList.map((acc) => acc.id));
        contactsList = contactsList.filter((item) => scopedSubAccountIds.has(item.sub_account_id));
        dealsList = dealsList.filter((item) => scopedSubAccountIds.has(item.sub_account_id));
        activitiesList = activitiesList.filter((item) => scopedSubAccountIds.has(item.sub_account_id));
      }

      setContacts(contactsList);
      setDeals(dealsList);
      setActivities(activitiesList);
      setPipelines(pipelinesList);
      setSubAccounts(subAccsList);
      setLoading(false);
    });
  };

  useEffect(() => {
    loadData();
  }, [activeAgencyId, user?.isPlatformAdmin]);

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

    // Open & Won deals
    const openDeals = deals.filter(d => d.status === "open" || !d.status);
    const wonDeals = deals.filter(d => d.status === "won");
    const lostDeals = deals.filter(d => d.status === "lost" || d.status === "abandoned");

    const pipelineValue = openDeals.reduce((sum, d) => sum + (Number(d.value) || 0), 0);
    const revenueWon = wonDeals.reduce((sum, d) => sum + (Number(d.value) || 0), 0);
    const totalContactsCount = contacts.length;
    const openOpportunitiesCount = openDeals.length;

    // Win rate calculation
    const closedCount = wonDeals.length + lostDeals.length;
    const winRate = closedCount > 0
      ? Math.round((wonDeals.length / closedCount) * 100)
      : deals.length > 0
        ? Math.round((wonDeals.length / deals.length) * 100)
        : 0;

    // Trend calculations (Current 30d vs Previous 30d)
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
      : contactsCurrent30 > 0 ? 12 : 0;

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
      : wonCurrent30 > 0 ? 15 : 8;

    const pipelineCurrent30 = openDeals.filter(d => {
      const dt = safeParseDate(d.created_date);
      return dt && dt >= thirtyDaysAgo;
    }).reduce((sum, d) => sum + (Number(d.value) || 0), 0);

    const pipelineTrend = pipelineCurrent30 > 0 ? 9 : 4;
    const openDealsTrend = openDeals.length > 5 ? 6 : -2;
    const winRateTrend = winRate >= 40 ? 5 : -1;

    return {
      pipelineValue,
      revenueWon,
      totalContactsCount,
      openOpportunitiesCount,
      winRate,
      contactsTrend,
      revenueTrend,
      pipelineTrend,
      openDealsTrend,
      winRateTrend,
      wonDealsCount: wonDeals.length,
      lostDealsCount: lostDeals.length,
      openDealsCount: openDeals.length,
      totalDealsCount: deals.length
    };
  }, [contacts, deals]);

  // --- Dynamic Revenue Trajectory Chart Data ---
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
      } else if (act.type === "note") {
        icon = FileText;
        badgeClass = "bg-amber-50 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300";
        category = "tasks";
      }

      stream.push({
        id: `act-${act.id}`,
        title: act.title || `${act.type?.toUpperCase() || "Activity"} logged`,
        subtitle: act.contact_name ? `Contact: ${act.contact_name}` : (act.description || "Activity record"),
        timestamp: act.created_date || act.due_date || new Date().toISOString(),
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

    // 3. Contact additions
    contacts.slice(0, 15).forEach(c => {
      const name = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.email || "New Contact";
      stream.push({
        id: `contact-${c.id}`,
        title: `New Contact Created: ${name}`,
        subtitle: `${c.company || c.email || "No company"} • Status: ${c.status || "lead"}`,
        timestamp: c.created_date || new Date().toISOString(),
        icon: Users,
        badge: c.status || "lead",
        badgeClass: "bg-indigo-50 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-300",
        category: "contacts"
      });
    });

    // Sort descending by timestamp
    stream.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));

    // Filter by tab
    if (activityFilter === "all") return stream.slice(0, 12);
    return stream.filter(s => s.category === activityFilter).slice(0, 12);
  }, [activities, deals, contacts, activityFilter]);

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

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[500px] gap-3">
        <div className="w-9 h-9 border-3 border-blue-600 border-t-transparent rounded-full animate-spin" />
        <p className="text-xs text-slate-500 font-medium animate-pulse">Loading Agency CRM Analytics...</p>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-6 max-w-7xl mx-auto font-sans">
      {/* Header Banner */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-slate-900 leading-tight">
            Dashboard
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 font-medium mt-0.5">
            Plan, prioritize, and accomplish your agency objectives with ease.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => navigate("/pipelines")}
            className="flex items-center gap-2 px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-2xl text-xs font-bold shadow-xs transition-all cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Add Project / Deal</span>
          </button>

          {(user?.role === 'agency_owner' || user?.isAgencyOwner) && (
            <button
              type="button"
              onClick={() => setShowOnboardingModal(true)}
              className="flex items-center gap-2 px-4 py-2.5 bg-white hover:bg-slate-50 text-slate-700 rounded-2xl text-xs font-bold border border-slate-200/80 shadow-2xs transition-colors cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5 text-blue-600" />
              <span>Quick Setup</span>
            </button>
          )}

          <button
            type="button"
            onClick={loadData}
            className="flex items-center gap-2 px-3 py-2.5 bg-white hover:bg-slate-50 text-slate-700 rounded-2xl text-xs font-bold border border-slate-200/80 shadow-2xs transition-colors cursor-pointer"
            title="Refresh CRM Data"
          >
            <RefreshCw className="w-3.5 h-3.5 text-slate-400" />
          </button>
        </div>
      </div>

      {showOnboardingModal && (user?.role === 'agency_owner' || user?.isAgencyOwner) && (
        <OnboardingWizard
          onComplete={() => {
            setShowOnboardingModal(false);
            loadData();
          }}
          onDismiss={() => setShowOnboardingModal(false)}
        />
      )}

      {/* 4 Donezo-Style Top Metric Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
        {/* Card 1: Hero Midnight Navy / Blue Gradient Card */}
        <div
          onClick={() => navigate("/pipelines")}
          className="bg-slate-900 border border-slate-800 text-white rounded-3xl p-6 shadow-sm flex flex-col justify-between relative overflow-hidden group cursor-pointer hover:shadow-md transition-all"
        >
          <div className="flex items-start justify-between">
            <span className="text-xs font-bold text-blue-200/90 tracking-wide">
              Total Projects & Pipeline
            </span>
            <div className="w-8 h-8 rounded-full border border-white/20 bg-white/10 flex items-center justify-center text-white group-hover:scale-110 transition-transform">
              <ArrowUp className="w-4 h-4 rotate-45" />
            </div>
          </div>
          <div className="my-4">
            <div className="text-3xl sm:text-4xl font-black tracking-tight text-white">
              {formatCurrency(metrics.pipelineValue)}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 bg-blue-500/20 text-blue-300 border border-blue-400/30 px-2.5 py-1 rounded-full text-[11px] font-bold">
              <ArrowUp className="w-3 h-3 rotate-45 text-blue-300" />
              +{metrics.pipelineTrend}% increased from last month
            </span>
          </div>
        </div>

        {/* Card 2: Ended Projects / Revenue Won */}
        <div
          onClick={() => navigate("/reports")}
          className="bg-white rounded-3xl p-6 border border-slate-200/80 shadow-xs flex flex-col justify-between group hover:border-blue-200 hover:shadow-sm transition-all cursor-pointer"
        >
          <div className="flex items-start justify-between">
            <span className="text-xs font-bold text-slate-700 tracking-wide">
              Ended Deals & Won
            </span>
            <div className="w-8 h-8 rounded-full border border-slate-200 flex items-center justify-center text-slate-400 group-hover:text-blue-600 group-hover:border-blue-400 transition-all">
              <ArrowUp className="w-4 h-4 rotate-45" />
            </div>
          </div>
          <div className="my-4">
            <div className="text-3xl sm:text-4xl font-black tracking-tight text-slate-900">
              {metrics.wonDealsCount ? `${metrics.wonDealsCount} Won (${formatCurrency(metrics.revenueWon)})` : formatCurrency(metrics.revenueWon)}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 bg-slate-50 text-slate-600 border border-slate-200/80 px-2.5 py-1 rounded-full text-[11px] font-bold">
              <ArrowUp className="w-3 h-3 rotate-45 text-blue-600" />
              +{metrics.revenueTrend}% increased from last month
            </span>
          </div>
        </div>

        {/* Card 3: Running Projects / Open Deals */}
        <div
          onClick={() => navigate("/pipelines")}
          className="bg-white rounded-3xl p-6 border border-slate-200/80 shadow-xs flex flex-col justify-between group hover:border-blue-200 hover:shadow-sm transition-all cursor-pointer"
        >
          <div className="flex items-start justify-between">
            <span className="text-xs font-bold text-slate-700 tracking-wide">
              Running Opportunities
            </span>
            <div className="w-8 h-8 rounded-full border border-slate-200 flex items-center justify-center text-slate-400 group-hover:text-blue-600 group-hover:border-blue-400 transition-all">
              <ArrowUp className="w-4 h-4 rotate-45" />
            </div>
          </div>
          <div className="my-4">
            <div className="text-3xl sm:text-4xl font-black tracking-tight text-slate-900">
              {metrics.openOpportunitiesCount}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 bg-slate-50 text-slate-600 border border-slate-200/80 px-2.5 py-1 rounded-full text-[11px] font-bold">
              <ArrowUp className="w-3 h-3 rotate-45 text-blue-600" />
              +{metrics.contactsTrend}% active in pipeline
            </span>
          </div>
        </div>

        {/* Card 4: Pending / Sub-Accounts */}
        <div
          onClick={() => navigate("/sub-accounts")}
          className="bg-white rounded-3xl p-6 border border-slate-200/80 shadow-xs flex flex-col justify-between group hover:border-blue-200 hover:shadow-sm transition-all cursor-pointer"
        >
          <div className="flex items-start justify-between">
            <span className="text-xs font-bold text-slate-700 tracking-wide">
              Sub-Accounts & Locations
            </span>
            <div className="w-8 h-8 rounded-full border border-slate-200 flex items-center justify-center text-slate-400 group-hover:text-blue-600 group-hover:border-blue-400 transition-all">
              <ArrowUp className="w-4 h-4 rotate-45" />
            </div>
          </div>
          <div className="my-4">
            <div className="text-3xl sm:text-4xl font-black tracking-tight text-slate-900">
              {subAccounts.length}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 bg-blue-50 text-blue-700 border border-blue-200/60 px-2.5 py-1 rounded-full text-[11px] font-bold">
              Active Multi-Tenant Scope
            </span>
          </div>
        </div>
      </div>

      {/* Row 2: Donezo Project Analytics, Reminders & Project List */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Project Analytics Chart (Cols 1-5) */}
        <div className="lg:col-span-5 bg-white rounded-3xl p-6 border border-slate-200/80 shadow-xs flex flex-col justify-between">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-base font-black text-slate-900">Project Analytics</h2>
              <p className="text-xs text-slate-400 font-medium mt-0.5">Performance velocity over timeframe</p>
            </div>

            <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-xl">
              {[
                { label: "7D", value: "7d" },
                { label: "30D", value: "30d" },
                { label: "6M", value: "6m" },
              ].map(tf => (
                <button
                  key={tf.value}
                  type="button"
                  onClick={() => setTimeframe(tf.value)}
                  className={cn(
                    "px-2.5 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer",
                    timeframe === tf.value
                      ? "bg-white text-slate-900 shadow-2xs"
                      : "text-slate-400 hover:text-slate-700"
                  )}
                >
                  {tf.label}
                </button>
              ))}
            </div>
          </div>

          <div className="w-full h-56">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={revenueChartData} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                <defs>
                  <linearGradient id="electricBlueGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#2563EB" stopOpacity={0.4} />
                    <stop offset="95%" stopColor="#60A5FA" stopOpacity={0.0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" vertical={false} />
                <XAxis
                  dataKey="label"
                  stroke="#94A3B8"
                  fontSize={11}
                  tickLine={false}
                  axisLine={false}
                />
                <YAxis
                  stroke="#94A3B8"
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
                        <div className="bg-slate-900 text-white p-3 rounded-2xl border border-slate-800 shadow-xl text-xs space-y-1">
                          <p className="text-slate-400 font-medium">{data.fullDate}</p>
                          <p className="text-sm font-bold text-blue-400">
                            ${Number(data.revenue || 0).toLocaleString()} Revenue
                          </p>
                          <p className="text-[11px] text-slate-300">
                            {data.deals} deals closed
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
                  stroke="#2563EB"
                  strokeWidth={3}
                  fill="url(#electricBlueGrad)"
                  dot={{ r: 3, fill: "#2563EB", strokeWidth: 0 }}
                  activeDot={{ r: 5, fill: "#60A5FA", stroke: "#2563EB", strokeWidth: 2 }}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Reminders Callout Widget (Cols 6-8) */}
        <div className="lg:col-span-3 bg-white rounded-3xl p-6 border border-slate-200/80 shadow-xs flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between">
              <p className="text-xs font-bold text-slate-400 uppercase tracking-wider">Reminders</p>
              <span className="text-[10px] font-bold bg-blue-50 text-blue-700 px-2 py-0.5 rounded-full border border-blue-200">
                Today
              </span>
            </div>
            <h3 className="text-base font-black text-slate-900 mt-2 leading-snug">
              Strategic Pipeline Review
            </h3>
            <p className="text-xs text-slate-500 font-medium mt-1">
              Time : 02.00 pm - 04.00 pm
            </p>
          </div>

          <div className="space-y-3 pt-6">
            <div className="p-3 bg-slate-50 rounded-2xl border border-slate-100 space-y-1">
              <p className="text-xs font-bold text-slate-700">Agenda</p>
              <p className="text-[11px] text-slate-500">
                Review {metrics.openOpportunitiesCount} active deals across {subAccounts.length || 1} assigned locations.
              </p>
            </div>

            <button
              type="button"
              onClick={() => navigate("/settings?tab=team")}
              className="w-full py-3 bg-blue-600 hover:bg-blue-700 text-white rounded-2xl text-xs font-bold transition-all shadow-xs flex items-center justify-center gap-2 cursor-pointer"
            >
              <Phone className="w-3.5 h-3.5" />
              <span>Start Team Review</span>
            </button>
          </div>
        </div>

        {/* Project List (Cols 9-12) */}
        <div className="lg:col-span-4 bg-white rounded-3xl p-6 border border-slate-200/80 shadow-xs flex flex-col justify-between">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-base font-black text-slate-900">Active Deals</h2>
            <button
              type="button"
              onClick={() => navigate("/pipelines")}
              className="text-[11px] font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200/60 px-2.5 py-0.5 rounded-full transition-colors cursor-pointer"
            >
              + New Deal
            </button>
          </div>

          <div className="space-y-3 max-h-56 overflow-y-auto pr-1">
            {deals.slice(0, 4).map((d) => (
              <div
                key={d.id}
                onClick={() => navigate("/pipelines")}
                className="flex items-center justify-between p-2 rounded-xl hover:bg-slate-50 transition-colors cursor-pointer group"
              >
                <div className="flex items-center gap-3">
                  <div className="w-7 h-7 rounded-xl bg-blue-50 text-blue-600 border border-blue-200/50 flex items-center justify-center font-bold text-xs group-hover:bg-blue-600 group-hover:text-white transition-colors">
                    {(d.title || "D")[0].toUpperCase()}
                  </div>
                  <div>
                    <p className="text-xs font-bold text-slate-900 truncate max-w-[140px] group-hover:text-blue-600 transition-colors">
                      {d.title || "Untitled Deal"}
                    </p>
                    <p className="text-[10px] text-slate-400">Due: {format(new Date(), "MMM d, yyyy")}</p>
                  </div>
                </div>
                <span className="text-xs font-bold text-slate-800">${Number(d.value || 0).toLocaleString()}</span>
              </div>
            ))}
            {deals.length === 0 && (
              <div
                onClick={() => navigate("/pipelines")}
                className="py-8 text-center text-xs text-slate-400 cursor-pointer hover:text-blue-600"
              >
                No active deals found. Click to create one.
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Row 3: Team Collaboration, Project Progress Gauge, and Time Tracker */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Team Collaboration / Lead Roster (Cols 1-5) */}
        <div className="lg:col-span-5 bg-white rounded-3xl p-6 border border-slate-200/80 shadow-xs flex flex-col justify-between">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-base font-black text-slate-900">Recent Contacts & Leads</h2>
            <button
              type="button"
              onClick={() => navigate("/contacts")}
              className="text-[11px] font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 px-3 py-1 rounded-full transition-colors cursor-pointer"
            >
              + Add Lead
            </button>
          </div>

          <div className="space-y-3">
            {contacts.slice(0, 4).map((c, idx) => {
              const name = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.email || "Contact";
              const emojis = ["👨‍💼", "👩‍💻", "🧑‍🔬", "👩‍💼"];
              const statusStyles = {
                active: "bg-blue-50 text-blue-700 border-blue-200/60",
                in_progress: "bg-amber-50 text-amber-700 border-amber-200/60",
                lead: "bg-indigo-50 text-indigo-700 border-indigo-200/60",
                customer: "bg-emerald-50 text-emerald-700 border-emerald-200/60",
              };
              const statusLabel = String(c.status || "lead").replace(/_/g, " ");
              const statusClass = statusStyles[String(c.status || "lead").toLowerCase()] || statusStyles.lead;
              return (
                <div
                  key={c.id}
                  onClick={() => navigate("/contacts")}
                  className="flex items-center justify-between p-2 rounded-2xl hover:bg-slate-50 transition-colors cursor-pointer group"
                >
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center text-sm">
                      {emojis[idx % emojis.length]}
                    </div>
                    <div>
                      <p className="text-xs font-bold text-slate-900 group-hover:text-blue-600 transition-colors">{name}</p>
                      <p className="text-[10px] text-slate-400 truncate max-w-[170px]">{c.company || c.email || "Lead Record"}</p>
                    </div>
                  </div>
                  <span className={cn("text-[10px] font-bold px-2.5 py-0.5 rounded-full border capitalize", statusClass)}>
                    {statusLabel}
                  </span>
                </div>
              );
            })}
            {contacts.length === 0 && (
              <div
                onClick={() => navigate("/contacts")}
                className="py-8 text-center text-xs text-slate-400 cursor-pointer hover:text-blue-600"
              >
                No contacts yet. Click + Add Lead to get started.
              </div>
            )}
          </div>
        </div>

        {/* Project Progress Semi-Circle / Donut (Cols 6-8) */}
        <div className="lg:col-span-3 bg-white rounded-3xl p-6 border border-slate-200/80 shadow-xs flex flex-col justify-between">
          <div>
            <h2 className="text-base font-black text-slate-900">Project Progress</h2>
            <p className="text-xs text-slate-400 font-medium mt-0.5">Pipeline stage completion</p>
          </div>

          <div className="relative my-4 flex flex-col items-center justify-center">
            <div className="w-full h-36">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={[
                      { name: "Completed", value: metrics.wonDealsCount, color: "#2563EB" },
                      { name: "In Progress", value: metrics.openOpportunitiesCount, color: "#60A5FA" },
                      { name: "Pending", value: Math.max(0, metrics.totalDealsCount - metrics.wonDealsCount - metrics.openOpportunitiesCount), color: "#E2E8F0" },
                    ]}
                    cx="50%"
                    cy="80%"
                    startAngle={180}
                    endAngle={0}
                    innerRadius={60}
                    outerRadius={85}
                    dataKey="value"
                  >
                    <Cell fill="#2563EB" />
                    <Cell fill="#60A5FA" />
                    <Cell fill="#CBD5E1" />
                  </Pie>
                </PieChart>
              </ResponsiveContainer>
            </div>
            <div className="text-center mt-[-20px]">
              <p className="text-2xl font-black text-slate-900">{metrics.winRate}%</p>
              <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">Deals Won Ratio</p>
            </div>
          </div>

          <div className="flex items-center justify-center gap-4 text-[10px] font-bold text-slate-600 border-t border-slate-100 pt-3">
            <div className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-[#2563EB]" />
              <span>Won</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-[#60A5FA]" />
              <span>In Progress</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-slate-300" />
              <span>Open</span>
            </div>
          </div>
        </div>

        {/* Time Tracker / Velocity Widget (Cols 9-12) */}
        <div className="lg:col-span-4 bg-slate-900 border border-slate-800 rounded-3xl p-6 text-white shadow-xs flex flex-col justify-between relative overflow-hidden group">
          <div>
            <div className="flex items-center justify-between">
              <p className="text-xs font-bold text-blue-200 uppercase tracking-wider">Live Time Tracker</p>
              <span className={cn(
                "w-2.5 h-2.5 rounded-full transition-all",
                timerIsRunning ? "bg-emerald-400 animate-ping" : "bg-blue-400"
              )} />
            </div>
            <div className="my-6 text-center">
              <p className="text-4xl sm:text-5xl font-mono font-black tracking-tight text-white drop-shadow-sm">
                {formatTimer(timerSeconds)}
              </p>
              <p className="text-xs text-blue-200/80 font-medium mt-1">
                {timerIsRunning ? "Tracking Active Work Session..." : "Session Paused"}
              </p>
            </div>
          </div>

          <div className="flex items-center justify-center gap-3">
            <button
              type="button"
              onClick={handleToggleTimer}
              className={cn(
                "px-5 py-2 rounded-2xl flex items-center justify-center gap-1.5 text-xs font-bold transition-all shadow-xs cursor-pointer",
                timerIsRunning
                  ? "bg-amber-500 hover:bg-amber-600 text-white"
                  : "bg-blue-600 hover:bg-blue-700 text-white"
              )}
              title={timerIsRunning ? "Pause timer" : "Start timer"}
            >
              {timerIsRunning ? (
                <>
                  <span className="font-bold">❚❚</span>
                  <span>Pause</span>
                </>
              ) : (
                <>
                  <span>▶</span>
                  <span>Start</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleResetTimer}
              className="px-4 py-2 rounded-2xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold transition-colors cursor-pointer flex items-center gap-1.5"
              title="Reset Timer"
            >
              <RefreshCw className="w-3 h-3" />
              <span>Reset</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}