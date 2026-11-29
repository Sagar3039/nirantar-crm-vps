import AiInsightCard from "@/components/ai/AiInsightCard";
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
import { endOfDay, format, startOfDay, subDays, subMonths } from "date-fns";
import { Button } from "@/components/ui/button";
import { Page, PageHeader, Section, Segmented, StatCard, StatGrid, EmptyState, StatusPill, NativeSelect } from "@/components/app/kit";
import { useAuth } from "@/lib/AuthContext";
import { currencyFor, formatMoney, isRestrictedUser } from "@/lib/pipelineOps";
import { loadAccountDeals, dealLoadMessage } from "@/components/pipeline/forecast/dealReads";
import { prepareStages, dealsOfPipeline, defaultPipelineOf, stageFunnel, dealClosedAt, statusOf } from "@/components/pipeline/forecast/forecastMath";
import { WidgetNote, stageColor, share } from "@/components/pipeline/forecast/ForecastWidgets";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc, getAggregateFromServer, count, sum } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { CONVERSATION_ACTIVITY_TYPES } from "@/lib/conversationChannels";
import { CREATED_FIELDS, DEAL_CLOSED_FIELDS, recordDate, periodTotals, trendOf } from "@/components/marketing/reporting/reportData";
import { forgetContactCount, loadAccountContacts } from "@/lib/contactsData";
import { contactStatusCounts, countContactsWhere, countPendingTasks, loadAccountActivities, newContactTotals, MESSAGE_TYPES, OTHER_TYPES } from "@/lib/accountStats";
import { statusCountsOf, totalLabel } from "@/lib/accountStatsModel";
import { listsOnVps, loadDashboard, loadDashboardTotals } from "@/lib/appsLists";
import { pgContactsPage, pgRequest } from "@/lib/contactsApi";
import { usesPgOpportunities, pgListPipelines } from "@/lib/opportunitiesApi";
import { usesPgMarketing, pgListCampaigns } from "@/lib/marketingApi";
import { tenancyBackendIsPostgres, getSubAccountDoc } from "@/lib/tenancyApi";

/** Activity types shown under "Calls & SMS" in the activity stream (every messaging channel; "message" is legacy). */
const MESSAGE_ACTIVITY_TYPES = new Set([...CONVERSATION_ACTIVITY_TYPES.filter((t) => t !== "call"), "message"]);

const dealValue = (d) => Number(d?.value) || 0;
const isoOf = (rec, fields) => recordDate(rec, fields)?.toISOString() || "";
const byNewest = (fields) => (a, b) => (recordDate(b, fields)?.getTime() || 0) - (recordDate(a, fields)?.getTime() || 0);

/**
 * Exact totals for one sub-account from Firestore aggregation queries (nothing downloaded). Deal totals are only
 * aggregated for people who see every deal (`withDeals`): an unfiltered Deal aggregation is refused for staff limited
 * to "only assigned data", whose numbers come from the deals they can read instead.
 */
async function loadServerTotals(accountId, { withDeals = true } = {}) {
  // VPS (VITE_TENANCY_BACKEND=postgres, contacts on PostgreSQL): GET /v1/accounts/:a/dashboard counts them in SQL.
  if (listsOnVps("dashboard", accountId)) return loadDashboardTotals(accountId, { withDeals });
  const scoped = (coll, ...extra) => query(collection(db, coll), where("sub_account_id", "==", accountId), ...extra);
  const agg = (q) => getAggregateFromServer(q, { n: count(), v: sum("value") }).then((s) => s.data());
  const c = await getAggregateFromServer(scoped("Contact"), { n: count() }).then((s) => s.data());
  if (!withDeals) return { contactCount: c.n || 0, deals: null };
  const [all, won, lost, abandoned] = await Promise.all([
    agg(scoped("Deal")),
    agg(scoped("Deal", where("status", "==", "won"))),
    agg(scoped("Deal", where("status", "==", "lost"))),
    agg(scoped("Deal", where("status", "==", "abandoned"))),
  ]);
  return {
    contactCount: c.n || 0,
    deals: {
      dealCount: all.n || 0,
      dealValue: all.v || 0,
      wonCount: won.n || 0,
      wonValue: won.v || 0,
      lostCount: lost.n || 0,
      lostValue: lost.v || 0,
      abandonedCount: abandoned.n || 0,
      abandonedValue: abandoned.v || 0,
    },
  };
}


const isOpenTask = (a) => a.type === "task" && (a.status === "pending" || !a.status);

/**
 * The page's contact numbers. Small sub-account: worked out from its whole list. Large one: counted by Firestore, with
 * only the newest contacts downloaded for the activity stream. status / created are null when they could not be counted.
 */
async function loadContactNumbers(accountId) {
  const res = await loadAccountContacts(accountId, { preview: 20 });
  if (res.complete) {
    return { ...res, status: statusCountsOf(res.contacts), created: periodTotals(res.contacts, { fields: CREATED_FIELDS }) };
  }
  const known = res.total > res.contacts.length; // not counted (offline, no permission): no made-up chart
  const soft = (p) => p.catch((err) => { console.warn("Dashboard: contacts could not be counted:", err?.code || err?.message); return null; });
  const [status, created] = await Promise.all([
    known ? soft(contactStatusCounts(accountId, res.total)) : null,
    soft(newContactTotals((...conds) => countContactsWhere(accountId, ...conds))),
  ]);
  return { ...res, status, created };
}

/** The activity stream's entries and the number of open tasks (counted by Firestore when there are too many entries). */
async function loadActivityNumbers(accountId) {
  const { activities, complete } = await loadAccountActivities(accountId);
  if (complete) return { activities, pendingTasks: activities.filter(isOpenTask).length };
  return { activities, pendingTasks: await countPendingTasks(accountId).catch(() => null) };
}

const NO_CONTACTS = { contacts: [], total: 0, complete: true, status: statusCountsOf([]), created: { current: 0, previous: 0 } };

/**
 * The same numbers for a sub-account on PostgreSQL: one GET /v1/accounts/:a/dashboard (totals, contacts by status, new
 * contacts, open tasks, counted in SQL), the newest 20 contacts, and the newest messages / other entries of the
 * activity stream (GET .../messages, which takes at most 20 types per call).
 */
async function loadVpsNumbers(accountId, { withDeals }) {
  const msgs = (types) => pgRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}/messages`, { query: { types: types.slice(0, 20).join(","), limit: 30 } })
    .then((r) => r.messages || []).catch(() => []);
  const [{ totals, numbers }, page, messages, other] = await Promise.all([
    loadDashboard(accountId, { withDeals }),
    pgContactsPage(accountId, {}, { pageSize: 20 }).catch(() => ({ contacts: [] })),
    msgs(MESSAGE_TYPES),
    msgs(OTHER_TYPES),
  ]);
  const contacts = page.contacts || [];
  const activities = [...new Map([...messages, ...other].map((a) => [a.id, a])).values()];
  return {
    totals,
    contactNumbers: { contacts, total: numbers.total, complete: numbers.total <= contacts.length, status: numbers.status, created: numbers.created },
    activityNumbers: { activities, pendingTasks: numbers.pendingTasks },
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
  prospect: "hsl(var(--chart-pale))",
  customer: "#10b981",
  churned: "#ef4444",
  unqualified: "hsl(var(--chart-quiet))"
};

export default function AccountDashboard() {
  const { accountId } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth() || {};
  const uid = user?.uid || null;
  const restricted = Boolean(uid) && isRestrictedUser(user, accountId);
  const [dealsError, setDealsError] = useState("");
  const [funnelPipelineId, setFunnelPipelineId] = useState(null);
  const [contactNumbers, setContactNumbers] = useState(NO_CONTACTS);
  const contacts = contactNumbers.contacts;
  const [deals, setDeals] = useState([]);
  const [activities, setActivities] = useState([]);
  const [pendingTasks, setPendingTasks] = useState(0);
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
    forgetContactCount(accountId);
    // Sub-account on PostgreSQL: the counts, the newest contacts and the activity stream come from the VPS API.
    const vps = listsOnVps("dashboard", accountId)
      ? loadVpsNumbers(accountId, { withDeals: !restricted }).catch((err) => { console.warn("Dashboard numbers failed:", err?.code || err?.message); return null; })
      : null;
    (vps ? vps.then((v) => v?.totals || null) : loadServerTotals(accountId, { withDeals: !restricted }))
      .then(setServerTotals)
      .catch((err) => console.warn("Dashboard totals aggregation failed; using loaded records:", err?.code || err?.message));

    Promise.all([
      (tenancyBackendIsPostgres() ? getSubAccountDoc(accountId) : _getDoc("SubAccount", accountId)).catch(() => null),
      vps ? vps.then((v) => v?.contactNumbers || NO_CONTACTS) : loadContactNumbers(accountId).catch(() => NO_CONTACTS),
      // Staff limited to "only assigned data" only read the deals they own or follow (firestore.rules).
      loadAccountDeals(user, accountId).then(
        (rows) => { setDealsError(""); return rows; },
        (err) => { console.warn("Dashboard: opportunities failed:", err?.code || err); setDealsError(dealLoadMessage(err)); return []; }
      ),
      vps ? vps.then((v) => v?.activityNumbers || { activities: [], pendingTasks: 0 }) : loadActivityNumbers(accountId).catch(() => ({ activities: [], pendingTasks: 0 })),
      (usesPgOpportunities(accountId) ? pgListPipelines(accountId) : _getDocs("Pipeline", { sub_account_id: accountId })).catch(() => []),
      (usesPgMarketing(accountId) ? pgListCampaigns(accountId) : _getDocs("Campaign", { sub_account_id: accountId })).catch(() => []),
    ]).then(([accRes, c, d, a, p, camp]) => {
      if (accRes) setAccount(accRes);
      setContactNumbers({ ...c, contacts: [...c.contacts].sort(byNewest(CREATED_FIELDS)) });
      setDeals(Array.isArray(d) ? [...d].sort(byNewest(["updated_at", "updated_date", ...CREATED_FIELDS])) : []);
      setActivities([...a.activities].sort(byNewest(CREATED_FIELDS)));
      setPendingTasks(a.pendingTasks);
      setPipelines(Array.isArray(p) && p.length > 0 ? p : []);
      // Social Planner posts share the Campaign collection (type "social"): not counted as campaigns.
      setCampaigns(Array.isArray(camp) ? camp.filter((x) => x && x.type !== "social" && !x.deleted_at) : []);
      setLoading(false);
    });
  };

  useEffect(() => {
    loadAccountData();
    // Reload when the person or their access changes, not on every new profile object.
  }, [accountId, uid, restricted]);

  const currency = currencyFor(account);
  const money = (val) => formatMoney(val, currency);

  // --- Dynamic KPI Calculations ---
  const metrics = useMemo(() => {
    const openDeals = deals.filter(d => statusOf(d) === "open");
    const wonDeals = deals.filter(d => statusOf(d) === "won");
    const lostDeals = deals.filter(d => statusOf(d) === "lost");
    const abandonedDeals = deals.filter(d => statusOf(d) === "abandoned");

    // Exact server-side totals when the aggregation succeeded (people who see every deal); otherwise the loaded records.
    const t = serverTotals?.deals || null;
    const wonDealsCount = t ? t.wonCount : wonDeals.length;
    const lostDealsCount = t ? t.lostCount : lostDeals.length;
    const abandonedDealsCount = t ? t.abandonedCount : abandonedDeals.length;
    const totalDealsCount = t ? t.dealCount : deals.length;
    const openDealsCount = t ? Math.max(0, totalDealsCount - wonDealsCount - lostDealsCount - abandonedDealsCount) : openDeals.length;
    const revenueWon = t ? t.wonValue : wonDeals.reduce((s, d) => s + dealValue(d), 0);
    const pipelineValue = t ? Math.max(0, t.dealValue - t.wonValue - t.lostValue - t.abandonedValue) : openDeals.reduce((s, d) => s + dealValue(d), 0);
    const totalContacts = serverTotals ? serverTotals.contactCount.toLocaleString() : totalLabel(contactNumbers);

    // Win rate = won / (won + lost); abandoned opportunities are left out (shown on their own).
    const closedCount = wonDealsCount + lostDealsCount;
    const winRate = closedCount > 0 ? Math.round((wonDealsCount / closedCount) * 100) : 0;

    // Real trends: last 30 days vs the 30 days before (null = no baseline, so no trend is shown).
    const contactsTrend = contactNumbers.created ? trendOf(contactNumbers.created) : null;
    const revenueTrend = trendOf(periodTotals(wonDeals, { fields: DEAL_CLOSED_FIELDS, amount: dealValue }));
    // New pipeline: value of opportunities created in each window.
    const pipelineTrend = trendOf(periodTotals(deals, { fields: CREATED_FIELDS, amount: dealValue }));

    return {
      pipelineValue,
      revenueWon,
      totalContacts,
      openOpportunitiesCount: openDealsCount,
      winRate,
      contactsTrend,
      revenueTrend,
      pipelineTrend,
      wonDealsCount,
      lostDealsCount,
      abandonedDealsCount,
      openDealsCount,
      totalDealsCount
    };
  }, [contactNumbers, deals, serverTotals]);

  // --- Dynamic Revenue Chart Data ---
  const revenueChartData = useMemo(() => {
    const now = new Date();
    const wonDeals = deals.filter(d => statusOf(d) === "won");

    // When the deal was won: won_at, then last_status_change (close_date is only the expected close date).
    const getDealDate = (d) => dealClosedAt(d);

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
        // Whole calendar days: five days per bar, back to back. The bars used to run from "now minus 4 days" to "now",
        // 5 days apart, which left a day uncharted between every two bars.
        const endDay = endOfDay(subDays(now, (5 - i) * 5));
        const startDay = startOfDay(subDays(endDay, 4));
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

  // --- Pipeline funnel: one pipeline (the default one unless picked), its OPEN deals per stage (matched by stage id) ---
  const funnelPipelines = useMemo(
    () => pipelines
      .filter((p) => p && !p.deleted_at)
      .map((p) => ({ ...p, stages: prepareStages(p.stages) }))
      .sort((a, b) => Number(b.is_default === true) - Number(a.is_default === true) || String(a.name || "").localeCompare(String(b.name || ""))),
    [pipelines]
  );
  const defaultFunnelPipeline = defaultPipelineOf(funnelPipelines);
  const funnelPipeline = funnelPipelines.find((p) => p.id === funnelPipelineId) || defaultFunnelPipeline;
  const funnelStagesData = useMemo(() => {
    if (!funnelPipeline) return { rows: [], unstaged: { count: 0, value: 0 } };
    // Deals saved without a pipeline belong to the default pipeline.
    const own = dealsOfPipeline(deals, funnelPipeline, { isDefault: funnelPipeline === defaultFunnelPipeline });
    const { funnel, unstaged } = stageFunnel(own, funnelPipeline.stages);
    const max = Math.max(0, ...funnel.map((r) => r.value));
    const maxCount = Math.max(0, ...funnel.map((r) => r.count));
    const rows = funnel.map((r) => {
      const i = funnelPipeline.stages.findIndex((st) => (r.id && st.id === r.id) || st.name === r.name);
      return { ...r, color: stageColor(funnelPipeline.stages[i], Math.max(0, i)), percentage: max ? share(r.value, max) : share(r.count, maxCount) };
    });
    return { rows, unstaged };
  }, [deals, funnelPipeline, defaultFunnelPipeline]);

  // --- Contact Lifecycle Donut Data ---
  const contactStatusData = useMemo(() => {
    const counts = contactNumbers.status;
    if (!counts) return [];
    const total = contactNumbers.total || 1;

    return [
      { name: "Leads", key: "lead", value: counts.lead, color: DONUT_COLORS.lead, pct: Math.round((counts.lead / total) * 100) },
      { name: "Prospects", key: "prospect", value: counts.prospect, color: DONUT_COLORS.prospect, pct: Math.round((counts.prospect / total) * 100) },
      { name: "Customers", key: "customer", value: counts.customer, color: DONUT_COLORS.customer, pct: Math.round((counts.customer / total) * 100) },
      { name: "Churned", key: "churned", value: counts.churned, color: DONUT_COLORS.churned, pct: Math.round((counts.churned / total) * 100) },
      { name: "Unqualified", key: "unqualified", value: counts.unqualified, color: DONUT_COLORS.unqualified, pct: Math.round((counts.unqualified / total) * 100) },
    ].filter(item => item.value > 0 || contactNumbers.total === 0);
  }, [contactNumbers]);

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
      } else if (MESSAGE_ACTIVITY_TYPES.has(act.type)) {
        // WhatsApp, email, website chat, Facebook, Instagram and voicemail are conversations too (they fell under Tasks).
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
        subtitle: `${d.stage || "Opportunity"} • ${formatMoney(d.value, currency)} ${d.contact_name ? `• ${d.contact_name}` : ""}`,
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
  }, [activities, deals, contacts, activityFilter, currency]);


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

  const formatCurrency = (val) => formatMoney(val, currency, { compact: true });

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
  const tickStyle = { fill: "hsl(var(--ink-3))", fontSize: 11 };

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

      <AiInsightCard kind="daily_briefing" accountId={accountId} records={aiBriefingRecords({ deals, activities, pendingTasks, contactNumbers })} />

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
          value={metrics.totalContacts}
          trend={metrics.contactsTrend || undefined}
          hint={metrics.contactsTrend ? "new vs prior 30 days" : "in this account"}
          to={`/account/${accountId}/contacts`}
        />
        <StatCard
          label="Open Deals"
          icon={GitBranch}
          value={metrics.openOpportunitiesCount}
          hint={restricted ? "Assigned to you or followed" : `${metrics.totalDealsCount} deals in pipeline`}
          to={`/account/${accountId}/opportunities`}
        />
        <StatCard
          label="Win Rate"
          icon={Target}
          value={`${metrics.winRate}%`}
          hint={`${metrics.wonDealsCount} won of ${metrics.wonDealsCount + metrics.lostDealsCount} decided${metrics.abandonedDealsCount ? ` · ${metrics.abandonedDealsCount} abandoned not counted` : ""}`}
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
          {dealsError && <div className="mb-3"><WidgetNote>{dealsError}</WidgetNote></div>}
          <div className="h-64 w-full sm:h-72">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={revenueChartData} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
                <defs>
                  <linearGradient id="accountRevenueFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#2563eb" stopOpacity={0.18} />
                    <stop offset="100%" stopColor="#2563eb" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="hsl(var(--line))" vertical={false} />
                <XAxis dataKey="label" tick={tickStyle} tickLine={false} axisLine={false} dy={6} />
                <YAxis tick={tickStyle} tickLine={false} axisLine={false} width={56} tickFormatter={(val) => formatCurrency(val)} />
                <Tooltip
                  cursor={{ stroke: "hsl(var(--line-2))" }}
                  content={({ active, payload }) => {
                    if (active && payload && payload.length) {
                      const data = payload[0].payload;
                      return (
                        <div className="rounded-lg border border-line-2 bg-surface-2 px-3 py-2 text-[12px]">
                          <p className="text-ink-3">{data.fullDate}</p>
                          <p className="mt-0.5 font-semibold tabular-nums text-ink">{money(data.revenue)}</p>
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
                  activeDot={{ r: 4, fill: "#2563eb", stroke: "hsl(var(--canvas))", strokeWidth: 2 }}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Section>

        <Section title="Contacts by Status" description={`${totalLabel(contactNumbers)} contact${contactNumbers.total === 1 ? "" : "s"} in this account`}>
          {!contactNumbers.status && <div className="mb-3"><WidgetNote>The contacts could not be counted by status right now. Refresh to try again.</WidgetNote></div>}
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
              <span className="text-[22px] font-semibold leading-none tabular-nums text-ink">{totalLabel(contactNumbers)}</span>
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
                  {st.value.toLocaleString()} <span className="ml-1 text-ink-3">{st.pct}%</span>
                </span>
              </li>
            ))}
          </ul>
        </Section>
      </div>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <Section
          title="Pipeline by Stage"
          description={funnelPipeline ? `Open opportunities in each stage of ${funnelPipeline.name || "this pipeline"}` : "Open opportunities in each stage"}
          actions={
            <>
              {funnelPipelines.length > 1 && (
                <NativeSelect size="sm" aria-label="Pipeline" className="w-40" value={funnelPipeline?.id || ""} onChange={(e) => setFunnelPipelineId(e.target.value)}>
                  {funnelPipelines.map((p) => <option key={p.id} value={p.id}>{p.name || "Untitled pipeline"}</option>)}
                </NativeSelect>
              )}
              <Button variant="ghost" size="sm" onClick={() => navigate(`/account/${accountId}/opportunities`)}>
                View Pipeline
                <ArrowRight aria-hidden="true" />
              </Button>
            </>
          }
        >
          {dealsError && <div className="mb-3"><WidgetNote>{dealsError}</WidgetNote></div>}
          {!funnelPipeline ? (
            <EmptyState
              compact
              icon={GitBranch}
              title="No pipelines yet"
              body="Open Opportunities to set up a pipeline and its stages."
              action={<Button variant="outline" size="sm" onClick={() => navigate(`/account/${accountId}/opportunities`)}>Open Opportunities</Button>}
            />
          ) : funnelStagesData.rows.length === 0 ? (
            <EmptyState compact icon={GitBranch} title="No stages to show" body="Add stages to this pipeline, or turn on “Show in funnel” for them." />
          ) : (
            <ul className="space-y-3.5">
              {funnelStagesData.rows.map((st) => (
                <li key={st.id || st.name}>
                  <div className="flex items-center justify-between gap-3 text-[13px]">
                    <span className="flex min-w-0 items-center gap-2 text-ink-2">
                      <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: st.color }} />
                      <span className="truncate">{st.name}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-3 tabular-nums">
                      <span className="text-ink-3">{st.count} deal{st.count === 1 ? "" : "s"}</span>
                      <span className="w-16 text-right font-medium text-ink">{formatCurrency(st.value)}</span>
                    </span>
                  </div>
                  <div aria-hidden="true" className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-surface-3">
                    <div
                      className="h-full rounded-full transition-[width] duration-500"
                      style={{ width: `${st.percentage}%`, backgroundColor: st.color }}
                    />
                  </div>
                </li>
              ))}
              {funnelStagesData.unstaged.count > 0 && (
                <li className="text-[12px] text-ink-4">
                  {funnelStagesData.unstaged.count} open deal{funnelStagesData.unstaged.count === 1 ? "" : "s"} ({formatCurrency(funnelStagesData.unstaged.value)}) in a stage this pipeline no longer has.
                </li>
              )}
            </ul>
          )}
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
          description={pendingTasks === null ? "Calls, messages, tasks and deals" : `${pendingTasks.toLocaleString()} pending task${pendingTasks === 1 ? "" : "s"}`}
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

/** Today's facts for the AI briefing when the sub-account is still on Firestore (Postgres loads its own). */
function aiBriefingRecords({ deals = [], activities = [], pendingTasks = 0, contactNumbers = {} }) {
  const today = new Date().toISOString().slice(0, 10);
  const week = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
  return {
    now: new Date().toISOString().slice(0, 16),
    counts: { open_deals: deals.filter((d) => (d.status || "open") === "open").length, pending_tasks: pendingTasks, contacts: contactNumbers?.total ?? null },
    deals_closing_within_7_days_or_overdue: deals
      .filter((d) => (d.status || "open") === "open" && d.close_date && String(d.close_date).slice(0, 10) <= week)
      .slice(0, 10)
      .map((d) => ({ title: d.title, value: d.value, stage: d.stage, close_date: d.close_date, overdue: String(d.close_date).slice(0, 10) < today, contact: d.contact_name })),
    recent_customer_messages: activities
      .filter((a) => a.direction === "inbound")
      .slice(0, 15)
      .map((a) => ({ channel: a.type, contact: a.contact_name || a.title, text: String(a.description || "").slice(0, 300), at: a.created_date })),
  };
}
