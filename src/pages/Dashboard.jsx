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
import { CONVERSATION_ACTIVITY_TYPES } from "@/lib/conversationChannels";
import { CREATED_FIELDS, DEAL_CLOSED_FIELDS, recordDate, periodTotals, trendOf } from "@/components/marketing/reporting/reportData";
import { Button } from "@/components/ui/button";
import { Page, PageHeader, Section, Segmented, StatCard, StatGrid, EmptyState, StatusPill } from "@/components/app/kit";
import { Skeleton, SkeletonChart, SkeletonGroup, SkeletonInline, SkeletonTable } from "@/components/ui/skeleton";
import { formatMoney } from "@/lib/pipelineOps";
import { loadDealsForAccounts, seesEveryDeal, anyRestricted, dealLoadMessage } from "@/components/pipeline/forecast/dealReads";
import { prepareStages, defaultPipelineOf, dealProbability, dealClosedAt, statusOf, inRange } from "@/components/pipeline/forecast/forecastMath";
import { WidgetNote } from "@/components/pipeline/forecast/ForecastWidgets";
import { DataTable } from "@/components/marketing/reporting/ReportViews";
import { currencyOf, sharedCurrency } from "@/components/marketing/reporting/reportData";
import { loadScopedContacts, newestScopedActivities } from "@/lib/scopedContacts";
import { loadVpsAgencyDashboard } from "@/lib/agencyVps";
import { dashboardTotals } from "@/lib/agencyScopeModel";
import { totalLabel } from "@/lib/accountStatsModel";
import { useTranslation } from "@/i18n/react";
import { formatDate, formatNumber } from "@/i18n/format";

/** Activity types shown under "Calls & SMS" in the activity stream (every messaging channel; "message" is legacy). */
const MESSAGE_ACTIVITY_TYPES = new Set([...CONVERSATION_ACTIVITY_TYPES.filter((t) => t !== "call"), "message"]);

/**
 * The contacts behind this page: every contact in reach while there are few, else only the newest (recent lists). The
 * "new vs. previous 30 days" trend of a large scope comes from the agency dashboard endpoint (loadData).
 */
async function loadContactsForDashboard() {
  const res = await loadScopedContacts({ preview: 20 });
  return { ...res, created: null };
}

const NO_CONTACTS = { contacts: [], total: 0, complete: true, created: null };

const dealValue = (d) => Number(d?.value) || 0;
const isoOf = (rec, fields) => recordDate(rec, fields)?.toISOString() || "";
const byNewest = (fields) => (a, b) => (recordDate(b, fields)?.getTime() || 0) - (recordDate(a, fields)?.getTime() || 0);

const DAY = 24 * 60 * 60 * 1000;

export default function Dashboard() {
  const { t } = useTranslation("pages");
  const navigate = useNavigate();
  const { user, activeAgencyId, setActiveAgencyId } = useAuth();
  const [contactNumbers, setContactNumbers] = useState(NO_CONTACTS);
  const contacts = contactNumbers.contacts;
  const [deals, setDeals] = useState([]);
  const [activities, setActivities] = useState([]);
  const [pipelines, setPipelines] = useState([]);
  const [subAccounts, setSubAccounts] = useState([]);
  const [serverTotals, setServerTotals] = useState(null);
  const [loading, setLoading] = useState(true);
  const [timeframe, setTimeframe] = useState("30d"); // "7d" | "30d" | "6m" | "12m"
  const [activityFilter, setActivityFilter] = useState("all"); // "all" | "deals" | "contacts" | "calls_sms" | "tasks"
  const [showOnboardingModal, setShowOnboardingModal] = useState(false);
  const [dealsError, setDealsError] = useState("");

  const loadData = () => {
    setLoading(true);
    // Platform admins and agency owners see every deal; anyone else reads each sub-account's deals on its own, so
    // staff limited to "only assigned data" get their own / followed deals there (firestore.rules refuse the rest).
    const everyDeal = seesEveryDeal(user);
    Promise.all([
      // Headline totals come from aggregations below; contacts / activities only fill the recent lists and the trend.
      loadContactsForDashboard().catch(() => NO_CONTACTS),
      everyDeal
        ? _listDocs("Deal").then((rows) => ({ rows, error: null, failed: 0 }), (error) => ({ rows: [], error, failed: 1 }))
        : Promise.resolve(null),
      newestScopedActivities(100).catch(() => []),
      _listDocs("Pipeline").catch(() => []),
      _listDocs("SubAccount").catch(() => []),
    ]).then(async ([c, dealRead, a, p, s]) => {
      let subAccsList = Array.isArray(s) ? s : [];
      let contactsList = c.contacts;
      let dealRes = dealRead;
      if (!dealRes) {
        const ids = (Array.isArray(s) ? s : []).map((acc) => acc.id);
        const res = await loadDealsForAccounts(user, ids);
        dealRes = { rows: res.rows, error: res.error, failed: res.failedIds.length };
      }
      setDealsError(dealRes.failed ? t("dashboard.deals_partial", { message: dealLoadMessage(dealRes.error) }) : "");
      let dealsList = dealRes.rows;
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

      // Headline numbers are counted by the server (GET /v1/agencies/:id/dashboard, src/lib/agencyScopeModel.js).
      const vpsIds = subAccsList.map((acc) => acc.id);
      const viewedAgency = user?.isPlatformAdmin ? activeAgencyId || "all" : user?.agency_id || activeAgencyId || "all";
      const vpsDash = vpsIds.length
        ? await loadVpsAgencyDashboard(viewedAgency, vpsIds).catch((err) => {
          console.warn("Dashboard: numbers of the sub-accounts on the new servers could not be loaded:", err?.code || err?.message);
          return null;
        })
        : null;
      const vpsCreated = vpsDash ? { current: vpsDash.totals.contacts.new30, previous: vpsDash.totals.contacts.prev30 } : null;
      const created = c.complete ? c.created : vpsCreated;

      setContactNumbers({ ...c, created, contacts: [...contactsList].sort(byNewest(CREATED_FIELDS)), total: c.complete ? contactsList.length : c.total });
      setDeals([...dealsList].sort(byNewest(["updated_at", "updated_date", ...CREATED_FIELDS])));
      setActivities([...activitiesList].sort(byNewest(CREATED_FIELDS)).slice(0, 100));
      setPipelines(pipelinesList);
      setSubAccounts(subAccsList);
      setLoading(false);

      // No server answer leaves the totals to the loaded records. Deal totals only when this person sees every deal
      // (staff limited to "only assigned data" get their numbers from the deals they can read).
      const withDeals = everyDeal || !anyRestricted(user, vpsIds);
      setServerTotals(vpsDash ? dashboardTotals(withDeals ? null : { contactCount: 0, deals: null }, vpsDash.totals || null) : null);
    });
  };

  useEffect(() => {
    loadData();
    // Reload when the person or their access changes, not on every new profile object.
  }, [activeAgencyId, user?.isPlatformAdmin, user?.uid, user?.restrict_assigned_data]);

  // Money: each sub-account in its own currency; agency totals in the shared one (none when they differ).
  const currencyBySub = useMemo(() => new Map(subAccounts.map((sa) => [sa.id, currencyOf(sa)])), [subAccounts]);
  const agencyCurrency = sharedCurrency(subAccounts);
  const dealMoney = (d) => formatMoney(d?.value, currencyBySub.get(d?.sub_account_id) || agencyCurrency || "USD");

  // --- Dynamic KPI Calculations ---
  const metrics = useMemo(() => {
    const openDeals = deals.filter(d => statusOf(d) === "open");
    const wonDeals = deals.filter(d => statusOf(d) === "won");
    const lostDeals = deals.filter(d => statusOf(d) === "lost");
    const abandonedDeals = deals.filter(d => statusOf(d) === "abandoned");

    // Exact server-side totals when the aggregation succeeded; otherwise the loaded records.
    const srv = serverTotals?.deals || null;
    const wonDealsCount = srv ? srv.wonCount : wonDeals.length;
    const lostDealsCount = srv ? srv.lostCount : lostDeals.length;
    const abandonedDealsCount = srv ? srv.abandonedCount : abandonedDeals.length;
    const totalDealsCount = srv ? srv.dealCount : deals.length;
    const openDealsCount = srv ? Math.max(0, totalDealsCount - wonDealsCount - lostDealsCount - abandonedDealsCount) : openDeals.length;
    const revenueWon = srv ? srv.wonValue : wonDeals.reduce((s, d) => s + dealValue(d), 0);
    const pipelineValue = srv ? Math.max(0, srv.dealValue - srv.wonValue - srv.lostValue - srv.abandonedValue) : openDeals.reduce((s, d) => s + dealValue(d), 0);
    const totalContacts = serverTotals ? formatNumber(serverTotals.contactCount) : totalLabel(contactNumbers);

    // Win rate = won / (won + lost); abandoned opportunities are left out (shown on their own).
    const closedCount = wonDealsCount + lostDealsCount;
    const winRate = closedCount > 0 ? Math.round((wonDealsCount / closedCount) * 100) : 0;

    // Real trends: last 30 days vs the 30 days before (null = no baseline, so no trend is shown).
    const newContacts = contactNumbers.complete ? periodTotals(contacts, { fields: CREATED_FIELDS }) : contactNumbers.created;
    const contactsTrend = newContacts ? trendOf(newContacts) : null;
    const revenueTrend = trendOf(periodTotals(wonDeals, { fields: DEAL_CLOSED_FIELDS, amount: dealValue }));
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

  // --- Dynamic Revenue Trajectory Chart Data ---
  const revenueChartData = useMemo(() => {
    const now = new Date();
    const wonDeals = deals.filter(d => statusOf(d) === "won");

    // When the deal was won: won_at, then last_status_change (close_date is only the expected close date).
    const getDealDate = (d) => dealClosedAt(d);

    if (timeframe === "7d") {
      return Array.from({ length: 7 }).map((_, i) => {
        const targetDay = subDays(now, 6 - i);
        const dayStr = formatDate(targetDay, { weekday: "short" });
        const dateStr = formatDate(targetDay, { month: "short", day: "numeric" });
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
        const label = `${formatDate(startDay, { month: "short", day: "numeric" })} - ${formatDate(endDay, { day: "numeric" })}`;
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
        const monthStr = formatDate(targetMonth, { month: "short", year: "numeric" });
        const label = formatDate(targetMonth, { month: "short" });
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
      const monthStr = formatDate(targetMonth, { month: "short", year: "numeric" });
      const label = formatDate(targetMonth, { month: "short" });
      const matchingDeals = wonDeals.filter(d => {
        const dDate = getDealDate(d);
        return dDate && dDate.getMonth() === targetMonth.getMonth() && dDate.getFullYear() === targetMonth.getFullYear();
      });
      const revenue = matchingDeals.reduce((sum, d) => sum + (Number(d.value) || 0), 0);
      return { label, fullDate: monthStr, revenue, deals: matchingDeals.length };
    });
  }, [deals, timeframe]);

  // --- Pipeline per sub-account (each sub-account has its own pipelines, stages and currency, so no cross-account funnel) ---
  const pipelineBySubAccount = useMemo(() => {
    const pipesBySub = new Map();
    for (const p of pipelines) {
      if (!p || p.deleted_at || !p.sub_account_id) continue;
      if (!pipesBySub.has(p.sub_account_id)) pipesBySub.set(p.sub_account_id, []);
      pipesBySub.get(p.sub_account_id).push({ ...p, stages: prepareStages(p.stages) });
    }
    const since = { from: new Date(Date.now() - 30 * DAY), to: new Date() };
    const rows = new Map(subAccounts.map((sa) => [sa.id, { id: sa.id, name: sa.name || "Untitled", currency: currencyOf(sa), open: 0, openValue: 0, weighted: 0, wonValue: 0, won: 0 }])); // i18n-ignore: fallback name (data)
    for (const d of deals) {
      const row = rows.get(d.sub_account_id);
      if (!row) continue;
      const s = statusOf(d);
      if (s === "open") {
        const own = pipesBySub.get(d.sub_account_id) || [];
        // A deal's own pipeline, else (no pipeline saved) the sub-account's default pipeline.
        const pipe = own.find((x) => x.id === d.pipeline_id) || (!d.pipeline_id ? defaultPipelineOf(own) : null);
        row.open++;
        row.openValue += dealValue(d);
        row.weighted += (dealValue(d) * dealProbability(d, pipe?.stages || [])) / 100;
      } else if (s === "won" && inRange(dealClosedAt(d), since)) {
        row.won++;
        row.wonValue += dealValue(d);
      }
    }
    return [...rows.values()].filter((r) => r.open || r.won).sort((a, b) => b.openValue - a.openValue || b.wonValue - a.wonValue);
  }, [deals, pipelines, subAccounts]);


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
      } else if (MESSAGE_ACTIVITY_TYPES.has(act.type)) {
        // WhatsApp, email, website chat, Facebook, Instagram and voicemail are conversations too (they fell under Tasks).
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
        title: act.title || t("dashboard.act_logged", { type: act.type?.toUpperCase() || t("dashboard.act_activity") }),
        subtitle: act.contact_name ? t("dashboard.act_contact", { name: act.contact_name }) : (act.description || t("dashboard.act_record")),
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
        title: isWon ? t("dashboard.deal_won", { title: d.title }) : isLost ? t("dashboard.deal_lost", { title: d.title }) : t("dashboard.deal_moved", { title: d.title, stage: d.stage || t("dashboard.new_stage") }),
        subtitle: `${d.stage || t("dashboard.opportunity")} • ${dealMoney(d)} ${d.contact_name ? `• ${d.contact_name}` : ""}`,
        timestamp: isoOf(d, ["updated_at", "updated_date", ...CREATED_FIELDS]),
        icon: GitBranch,
        badge: isWon ? "Won" : d.status || "Open", // i18n-ignore: internal value, translated where shown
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
      const name = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.email || t("dashboard.new_contact");
      stream.push({
        id: `contact-${c.id}`,
        title: t("dashboard.added", { name }),
        subtitle: c.company || c.email || t("dashboard.no_company"),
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
  }, [activities, deals, contacts, activityFilter, currencyBySub, agencyCurrency, t]);

  const formatRelativeTime = (isoString) => {
    if (!isoString) return "—";
    try {
      const d = new Date(isoString);
      if (isNaN(d.getTime())) return t("dashboard.recently");
      const now = new Date();
      const diffMinutes = Math.floor((now - d) / (1000 * 60));
      if (diffMinutes < 1) return t("dashboard.just_now");
      if (diffMinutes < 60) return t("dashboard.min_ago", { n: diffMinutes });
      const diffHours = Math.floor(diffMinutes / 60);
      if (diffHours < 24) return t("dashboard.hours_ago", { n: diffHours });
      const diffDays = Math.floor(diffHours / 24);
      if (diffDays < 7) return t("dashboard.days_ago", { n: diffDays });
      return formatDate(d, { month: "short", day: "numeric" });
    } catch {
      return t("dashboard.recently");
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

  // Agency totals: in the sub-accounts' shared currency; a plain number when they use different currencies.
  const formatCurrency = (val) => (agencyCurrency
    ? formatMoney(val, agencyCurrency, { compact: true })
    : formatNumber(Number(val) || 0, { notation: "compact", maximumFractionDigits: 1 }));
  const mixedNote = agencyCurrency ? "" : t("dashboard.mixed");

  const isOwner = user?.role === 'agency_owner' || user?.isAgencyOwner;

  if (loading) {
    return (
      <Page width="full">
        <PageHeader title={t("dashboard.title")} description={t("dashboard.desc")} />
        <StatGrid>
          {[
            [t("dashboard.open_pipeline"), GitBranch],
            [t("dashboard.revenue_won"), TrendingUp],
            [t("dashboard.contacts"), Users],
            [t("dashboard.sub_accounts"), Building2],
          ].map(([label, icon]) => (
            <StatCard key={label} label={label} icon={icon} value={<SkeletonInline className="w-20" />} hint={<SkeletonInline className="w-28" />} />
          ))}
        </StatGrid>
        <div className="grid gap-3 lg:grid-cols-3">
          <Section title={t("dashboard.revenue")} description={t("dashboard.revenue_desc")} className="lg:col-span-2">
            <SkeletonChart className="h-60" label={t("dashboard.loading")} />
          </Section>
          <Section title={t("dashboard.progress")} description={t("dashboard.progress_desc")}>
            <SkeletonGroup>
              <div className="flex h-36 items-end justify-center pb-4">
                <Skeleton className="h-[84px] w-[168px] rounded-b-none rounded-t-full" />
              </div>
              <div className="mt-5 grid grid-cols-3 gap-2 border-t border-line pt-4">
                {[0, 1, 2].map((i) => <div key={i} className="space-y-2.5"><Skeleton className="h-2.5 w-14 opacity-60" /><Skeleton className="h-3.5 w-8" /></div>)}
              </div>
            </SkeletonGroup>
          </Section>
        </div>
        <Section title={t("dashboard.by_account")} description={t("dashboard.by_account_desc")} flush>
          <SkeletonTable rows={4} cols={5} />
        </Section>
      </Page>
    );
  }

  const progressData = [
    { name: t("dashboard.pie_won"), value: metrics.wonDealsCount },
    { name: t("dashboard.pie_open"), value: metrics.openOpportunitiesCount },
    { name: t("dashboard.pie_rest"), value: Math.max(0, metrics.totalDealsCount - metrics.wonDealsCount - metrics.openOpportunitiesCount) },
  ];
  const progressColors = ["#2563EB", "#60A5FA", "hsl(var(--line))"];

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
    { key: "all", label: t("dashboard.filter_all") },
    { key: "deals", label: t("dashboard.filter_deals") },
    { key: "contacts", label: t("dashboard.filter_contacts") },
    { key: "calls_sms", label: t("dashboard.filter_calls_sms") },
    { key: "tasks", label: t("dashboard.filter_tasks") },
  ];

  const badgeText = (badge) => t(`dashboard.badge.${String(badge).toLowerCase().replace(/[\s_]+/g, "_")}`, { defaultValue: badge });

  const rowCls = "flex w-full items-center gap-3 px-5 py-2.5 text-left transition-colors hover:bg-surface-2";

  return (
    <Page width="full">
      <PageHeader
        title={t("dashboard.title")}
        description={t("dashboard.desc")}
        actions={
          <>
            <Button
              variant="ghost"
              size="icon"
              aria-label={t("dashboard.refresh")}
              title={t("dashboard.refresh")}
              onClick={loadData}
              className="h-8 w-8 text-ink-3"
            >
              <RefreshCw aria-hidden="true" />
            </Button>
            {isOwner && (
              <Button variant="outline" size="sm" onClick={() => setShowOnboardingModal(true)}>
                <ListChecks aria-hidden="true" />
                {t("dashboard.quick_setup")}
              </Button>
            )}
            <Button size="sm" onClick={() => navigate("/pipelines")}>
              <Plus aria-hidden="true" />
              {t("dashboard.add_deal")}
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
          label={t("dashboard.open_pipeline")}
          value={formatCurrency(metrics.pipelineValue)}
          hint={`${t("dashboard.open_deals", { count: metrics.openDealsCount })}${mixedNote}`}
          icon={GitBranch}
          to="/pipelines"
        />
        <StatCard
          label={t("dashboard.revenue_won")}
          value={formatCurrency(metrics.revenueWon)}
          hint={`${t("dashboard.won_lost", { won: metrics.wonDealsCount, lost: metrics.lostDealsCount })}${metrics.abandonedDealsCount ? t("dashboard.abandoned", { n: metrics.abandonedDealsCount }) : ""}${mixedNote}`}
          icon={TrendingUp}
          to="/reports"
        />
        <StatCard
          label={t("dashboard.contacts")}
          value={metrics.totalContacts}
          trend={metrics.contactsTrend || undefined}
          hint={metrics.contactsTrend ? t("dashboard.contacts_trend") : t("dashboard.contacts_all")}
          icon={Users}
          to="/contacts"
        />
        <StatCard
          label={t("dashboard.sub_accounts")}
          value={subAccounts.length}
          hint={t("dashboard.sub_accounts_hint")}
          icon={Building2}
          to="/sub-accounts"
        />
      </StatGrid>

      <div className="grid gap-3 lg:grid-cols-3">
        {/* Revenue chart */}
        <Section
          title={t("dashboard.revenue")}
          description={t("dashboard.revenue_desc")}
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
          {dealsError && <div className="mb-3"><WidgetNote>{dealsError}</WidgetNote></div>}
          <div className="h-60 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={revenueChartData} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
                <CartesianGrid stroke="hsl(var(--line))" vertical={false} />
                <XAxis dataKey="label" stroke="hsl(var(--ink-4))" fontSize={11} tickLine={false} axisLine={false} dy={6} />
                <YAxis
                  stroke="hsl(var(--ink-4))"
                  fontSize={11}
                  tickLine={false}
                  axisLine={false}
                  width={48}
                  tickFormatter={(val) => formatCurrency(val)}
                />
                <Tooltip
                  cursor={{ stroke: "hsl(var(--line-2))" }}
                  content={({ active, payload }) => {
                    if (active && payload && payload.length) {
                      const data = payload[0].payload;
                      return (
                        <div className="rounded-lg border border-line-2 bg-surface-2 px-3 py-2 text-[12px] shadow-lg">
                          <p className="text-ink-3">{data.fullDate}</p>
                          <p className="mt-0.5 font-semibold tabular-nums text-ink">
                            {formatCurrency(data.revenue)}
                          </p>
                          <p className="text-ink-3">{t("dashboard.deals_closed", { count: data.deals })}</p>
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
                  activeDot={{ r: 4, fill: "#60A5FA", stroke: "hsl(var(--canvas))", strokeWidth: 2 }}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Section>

        {/* Deal outcome */}
        <Section title={t("dashboard.progress")} description={metrics.abandonedDealsCount ? t("dashboard.progress_desc_abandoned", { n: metrics.abandonedDealsCount }) : t("dashboard.progress_desc")}>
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
                  fill="hsl(var(--chart-track))"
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
              <p className="text-[12px] text-ink-3">{t("dashboard.win_rate")}</p>
            </div>
          </div>
          <dl className="mt-5 grid grid-cols-3 gap-2 border-t border-line pt-4">
            {progressData.map((p, i) => (
              <div key={p.name}>
                <dt className="flex items-center gap-1.5 text-[12px] text-ink-3">
                  <span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ backgroundColor: i === 2 ? "hsl(var(--line-2))" : progressColors[i] }} />
                  {p.name}
                </dt>
                <dd className="mt-0.5 text-[14px] font-semibold tabular-nums text-ink">{p.value}</dd>
              </div>
            ))}
          </dl>
        </Section>
      </div>

      {/* Pipeline per sub-account */}
      <Section
        title={t("dashboard.by_account")}
        description={t("dashboard.by_account_desc")}
        flush
      >
        {dealsError && <div className="px-5 pb-3"><WidgetNote>{dealsError}</WidgetNote></div>}
        <DataTable
          columns={[
            { key: "name", label: t("dashboard.col_name") },
            { key: "open", label: t("dashboard.col_open"), num: true },
            { key: "openValue", label: t("dashboard.col_open_value"), num: true, format: (v, r) => formatMoney(v, r.currency) },
            { key: "weighted", label: t("dashboard.col_weighted"), num: true, format: (v, r) => formatMoney(v, r.currency) },
            { key: "wonValue", label: t("dashboard.col_won"), num: true, format: (v, r) => formatMoney(v, r.currency) },
          ]}
          rows={pipelineBySubAccount.slice(0, 10)}
          empty={<EmptyState compact icon={GitBranch} title={t("dashboard.no_open")} body={t("dashboard.no_open_body")} />}
        />
        {pipelineBySubAccount.length > 10 && (
          <p className="border-t border-line px-5 py-2 text-[12px] text-ink-4">{t("dashboard.top_ten")}</p>
        )}
      </Section>

      <div className="grid gap-3 lg:grid-cols-3">
        {/* Active deals */}
        <Section
          title={t("dashboard.active_deals")}
          flush
          actions={
            <Button variant="ghost" size="sm" className="h-7 px-2 text-ink-3" onClick={() => navigate("/pipelines")}>
              <Plus aria-hidden="true" />
              {t("dashboard.new_deal")}
            </Button>
          }
        >
          {deals.length === 0 ? (
            <EmptyState
              compact
              icon={GitBranch}
              title={t("dashboard.no_deals")}
              body={t("dashboard.no_deals_body")}
              action={<Button variant="outline" size="sm" onClick={() => navigate("/pipelines")}>{t("dashboard.open_pipelines")}</Button>}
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
                      <span className="block truncate text-[13.5px] font-medium text-ink">{d.title || t("dashboard.untitled_deal")}</span>
                      <span className="block truncate text-[12px] text-ink-3">{d.stage || t("dashboard.opportunity")}</span>
                    </span>
                    <span className="text-[13px] font-medium tabular-nums text-ink-2">{dealMoney(d)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Section>

        {/* Recent contacts */}
        <Section
          title={t("dashboard.recent_contacts")}
          flush
          actions={
            <Button variant="ghost" size="sm" className="h-7 px-2 text-ink-3" onClick={() => navigate("/contacts")}>
              <Plus aria-hidden="true" />
              {t("dashboard.add_contact")}
            </Button>
          }
        >
          {contacts.length === 0 ? (
            <EmptyState
              compact
              icon={Users}
              title={t("dashboard.no_contacts")}
              body={t("dashboard.no_contacts_body")}
              action={<Button variant="outline" size="sm" onClick={() => navigate("/contacts")}>{t("dashboard.open_contacts")}</Button>}
            />
          ) : (
            <ul className="divide-y divide-line border-t border-line pb-1">
              {contacts.slice(0, 5).map((c) => {
                const name = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.email || t("dashboard.contact");
                const statusLabel = badgeText(String(c.status || "lead").replace(/_/g, " "));
                return (
                  <li key={c.id}>
                    <button type="button" onClick={() => navigate("/contacts")} className={rowCls}>
                      <span className="grid h-7 w-7 flex-shrink-0 place-items-center rounded-full bg-surface-3 text-[11px] font-semibold text-ink-2 ring-1 ring-line-2">
                        {name[0].toUpperCase()}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13.5px] font-medium text-ink">{name}</span>
                        <span className="block truncate text-[12px] text-ink-3">{c.company || c.email || t("dashboard.no_company")}</span>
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
          {/* No meeting is stored anywhere: the card used to show a made-up "Today, 2:00 – 4:00 PM" slot. */}
          <Section
            title={t("dashboard.review")}
            description={t("dashboard.review_desc")}
          >
            <p className="text-[13px] text-ink-2">
              {t("dashboard.review_deals", { count: metrics.openOpportunitiesCount })} {t("dashboard.review_accounts", { count: subAccounts.length || 1 })}
            </p>
            <Button variant="outline" size="sm" className="mt-4 w-full" onClick={() => navigate("/settings?tab=team")}>
              <Phone aria-hidden="true" />
              {t("dashboard.start_review")}
            </Button>
          </Section>

          <Section
            title={t("dashboard.timer")}
            actions={
              <StatusPill tone={timerIsRunning ? "green" : "neutral"}>{timerIsRunning ? t("dashboard.running") : t("dashboard.paused")}</StatusPill>
            }
            className="flex-1"
          >
            <p className="font-mono text-[28px] font-medium leading-9 tracking-[-0.02em] tabular-nums text-ink">
              {formatTimer(timerSeconds)}
            </p>
            <div className="mt-4 flex items-center gap-2">
              <Button size="sm" variant={timerIsRunning ? "outline" : "default"} onClick={handleToggleTimer} title={timerIsRunning ? t("dashboard.pause_timer") : t("dashboard.start_timer")}>
                {timerIsRunning ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
                {timerIsRunning ? t("dashboard.pause") : t("dashboard.start")}
              </Button>
              <Button size="sm" variant="ghost" onClick={handleResetTimer} title={t("dashboard.reset_timer")}>
                <RotateCcw aria-hidden="true" />
                {t("dashboard.reset")}
              </Button>
            </div>
          </Section>
        </div>
      </div>

      {/* Activity feed */}
      <Section
        title={t("dashboard.recent_activity")}
        flush
        actions={
          <Segmented className="hidden md:inline-flex" items={activityFilters} value={activityFilter} onChange={setActivityFilter} />
        }
      >
        <div className="overflow-x-auto px-5 pb-3 md:hidden">
          <Segmented className="[&>button]:whitespace-nowrap" items={activityFilters} value={activityFilter} onChange={setActivityFilter} />
        </div>
        {activityStream.length === 0 ? (
          <EmptyState compact icon={FileText} title={t("dashboard.no_activity")} body={t("dashboard.no_activity_body")} />
        ) : (
          <ul className="divide-y divide-line border-t border-line">
            {activityStream.slice(0, 8).map((item) => (
              <li key={item.id} className="flex items-center gap-3 px-5 py-2.5">
                <item.icon aria-hidden="true" className="h-4 w-4 flex-shrink-0 text-ink-4" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13.5px] text-ink">{item.title}</span>
                  <span className="block truncate text-[12px] text-ink-3">{item.subtitle}</span>
                </span>
                <StatusPill tone={activityTone(item)} className="hidden capitalize sm:inline-flex">{badgeText(item.badge)}</StatusPill>
                <span className="w-16 flex-shrink-0 text-right text-[12px] tabular-nums text-ink-3">{formatRelativeTime(item.timestamp)}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </Page>
  );
}
