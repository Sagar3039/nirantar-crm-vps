import { useState, useEffect, useMemo } from "react";
import {
  Plus,
  Info,
  Search,
  CheckCircle2,
  AlertOctagon,
  UserMinus,
  ShieldAlert,
  ArrowUpDown,
  Filter,
  Calendar,
  Mail,
  Send,
} from "lucide-react";
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip as RechartsTooltip,
  ResponsiveContainer,
} from "recharts";
import { collection, query, where, getDocs } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  KPI_CARD_TOOLTIPS,
  calculateFunnelPercentages,
  calculateKpiMetrics,
  sortTopPerformingEmails,
  formatTableMetric,
} from "./marketingConstants";

export default function EmailStatisticsView({
  accountId,
  onNavigateToCampaigns,
}) {
  // Filter States
  const [campaignFilter, setCampaignFilter] = useState("all");
  const [dateRangeFilter, setDateRangeFilter] = useState("last_30_days");

  // Trend Metric State
  const [trendMetric, setTrendMetric] = useState("open_rate");

  // Table Controls
  const [showStatsInNumbers, setShowStatsInNumbers] = useState(false);
  const [tableSortMetric, setTableSortMetric] = useState("open_rate");
  const [tableSearchQuery, setTableSearchQuery] = useState("");

  // Real Firestore Data
  const [realCampaigns, setRealCampaigns] = useState([]);
  const [loadingReal, setLoadingReal] = useState(true);

  useEffect(() => {
    if (!accountId) return;
    const fetchRealData = async () => {
      setLoadingReal(true);
      try {
        const q = query(
          collection(db, "Campaign"),
          where("sub_account_id", "==", accountId)
        );
        const snap = await getDocs(q);
        const docs = snap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .filter((c) => c.type !== "social" && c.type !== "sms"); // email statistics only
        setRealCampaigns(docs);
      } catch (err) {
        console.error("Error loading email campaigns:", err);
      } finally {
        setLoadingReal(false);
      }
    };
    fetchRealData();
  }, [accountId]);

  // Filter campaigns by selected date range and campaign filter
  const filteredCampaigns = useMemo(() => {
    let result = realCampaigns;
    if (campaignFilter !== "all") {
      result = result.filter((c) => c.id === campaignFilter);
    }
    if (dateRangeFilter !== "all_time") {
      const now = Date.now();
      let days = 30;
      if (dateRangeFilter === "last_7_days") days = 7;
      else if (dateRangeFilter === "last_30_days") days = 30;
      else if (dateRangeFilter === "last_90_days") days = 90;
      else if (dateRangeFilter === "this_month") days = 31;
      const cutoff = now - days * 86400000;
      result = result.filter((c) => {
        const dateStr = c.created_at || c.created_date || c.scheduled_at;
        if (!dateStr) return true;
        const ts = new Date(dateStr).getTime();
        return !isNaN(ts) && ts >= cutoff;
      });
    }
    return result;
  }, [realCampaigns, campaignFilter, dateRangeFilter]);

  // Real KPI Metrics Calculation
  const kpis = useMemo(() => {
    return calculateKpiMetrics(filteredCampaigns);
  }, [filteredCampaigns]);

  // Funnel Data from real campaigns
  const funnelPercentages = useMemo(() => {
    return calculateFunnelPercentages({
      totalDelivered: kpis.delivered,
      totalOpened: kpis.opened,
      totalClicked: kpis.clicked,
      totalOrdered: kpis.ordered,
    });
  }, [kpis]);

  const funnelStages = useMemo(() => [
    {
      key: "delivered",
      label: "Delivered",
      count: kpis.delivered,
      percentage: funnelPercentages.delivered,
      color: "bg-blue-600",
    },
    {
      key: "opened",
      label: "Opened",
      count: kpis.opened,
      percentage: funnelPercentages.opened,
      color: "bg-indigo-600",
    },
    {
      key: "clicked",
      label: "Clicked",
      count: kpis.clicked,
      percentage: funnelPercentages.clicked,
      color: "bg-emerald-600",
    },
    {
      key: "ordered",
      label: "Ordered",
      count: kpis.ordered,
      percentage: funnelPercentages.ordered,
      color: "bg-amber-600",
    },
  ], [kpis, funnelPercentages]);

  // KPI Cards Data from real production metrics
  const kpiCards = useMemo(() => {
    return [
      {
        id: "delivered",
        label: "Email Delivered",
        count: kpis.delivered,
        rate: kpis.deliveryRate,
        subtext: "Delivery rate",
        tooltip: KPI_CARD_TOOLTIPS.delivered,
        icon: CheckCircle2,
        color: "text-blue-600",
      },
      {
        id: "bounced",
        label: "Bounced",
        count: kpis.bounced,
        rate: kpis.bounceRate,
        subtext: "Hard & soft bounces",
        tooltip: KPI_CARD_TOOLTIPS.bounced,
        icon: AlertOctagon,
        color: "text-rose-600",
      },
      {
        id: "unsubscribed",
        label: "Unsubscribed",
        count: kpis.unsubscribed,
        rate: kpis.unsubscribeRate,
        subtext: "Opt-outs",
        tooltip: KPI_CARD_TOOLTIPS.unsubscribed,
        icon: UserMinus,
        color: "text-amber-600",
      },
      {
        id: "spam",
        label: "Spam Complaints",
        count: kpis.spam,
        rate: kpis.spamRate,
        subtext: "Reported as spam",
        tooltip: KPI_CARD_TOOLTIPS.spam,
        icon: ShieldAlert,
        color: "text-red-600",
      },
    ];
  }, [kpis]);

  // Real Trend Series computed dynamically from real campaigns
  const trendData = useMemo(() => {
    // Generate dates based on selected date range
    let daysCount = 7;
    if (dateRangeFilter === "last_30_days" || dateRangeFilter === "this_month") daysCount = 14;
    else if (dateRangeFilter === "last_90_days" || dateRangeFilter === "all_time") daysCount = 12;

    const points = [];
    const now = new Date();

    for (let i = daysCount - 1; i >= 0; i--) {
      const d = new Date(now);
      d.setDate(d.getDate() - (i * (dateRangeFilter === "last_90_days" ? 7 : dateRangeFilter === "last_30_days" ? 2 : 1)));
      const dateLabel = d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
      const dayStart = new Date(d).setHours(0, 0, 0, 0);
      const dayEnd = new Date(d).setHours(23, 59, 59, 999);

      // Find real campaigns matching this interval
      const intervalCamps = filteredCampaigns.filter((c) => {
        const cDate = new Date(c.created_at || c.created_date || c.scheduled_at || 0).getTime();
        return cDate >= dayStart && cDate <= dayEnd;
      });

      const intKpis = calculateKpiMetrics(intervalCamps);
      let metricRate = 0;
      let count = 0;
      let total = intKpis.delivered || 0;

      if (trendMetric === "click_rate") {
        count = intKpis.clicked;
        metricRate = intKpis.delivered > 0 ? Number(((intKpis.clicked / intKpis.delivered) * 100).toFixed(2)) : 0;
      } else if (trendMetric === "bounce_rate") {
        count = intKpis.bounced;
        total = intKpis.sent || intKpis.delivered;
        metricRate = total > 0 ? Number(((intKpis.bounced / total) * 100).toFixed(2)) : 0;
      } else if (trendMetric === "unsubscribe_rate") {
        count = intKpis.unsubscribed;
        metricRate = intKpis.delivered > 0 ? Number(((intKpis.unsubscribed / intKpis.delivered) * 100).toFixed(2)) : 0;
      } else {
        count = intKpis.opened;
        metricRate = intKpis.delivered > 0 ? Number(((intKpis.opened / intKpis.delivered) * 100).toFixed(2)) : 0;
      }

      points.push({
        date: dateLabel,
        rate: metricRate,
        count,
        total,
      });
    }

    return points;
  }, [filteredCampaigns, dateRangeFilter, trendMetric]);

  // Headline metrics for selected trend metric
  const headlineMetrics = useMemo(() => {
    const delivered = kpis.delivered;
    const sent = kpis.sent;

    switch (trendMetric) {
      case "click_rate": {
        const clicked = kpis.clicked;
        const rate = kpis.clickRate;
        return {
          rate,
          primaryLabel: "Total Clicked",
          primaryCount: clicked,
          secondaryLabel: "Total Delivery",
          secondaryCount: delivered,
        };
      }
      case "bounce_rate": {
        const bounced = kpis.bounced;
        const rate = kpis.bounceRate;
        return {
          rate,
          primaryLabel: "Total Bounced",
          primaryCount: bounced,
          secondaryLabel: "Total Sent",
          secondaryCount: sent,
        };
      }
      case "unsubscribe_rate": {
        const unsubscribed = kpis.unsubscribed;
        const rate = kpis.unsubscribeRate;
        return {
          rate,
          primaryLabel: "Total Unsubscribed",
          primaryCount: unsubscribed,
          secondaryLabel: "Total Delivery",
          secondaryCount: delivered,
        };
      }
      case "open_rate":
      default: {
        const opened = kpis.opened;
        const rate = kpis.openRate;
        return {
          rate,
          primaryLabel: "Total Opened",
          primaryCount: opened,
          secondaryLabel: "Total Delivery",
          secondaryCount: delivered,
        };
      }
    }
  }, [trendMetric, kpis]);

  const metricColor = useMemo(() => {
    switch (trendMetric) {
      case "click_rate":
        return "#10b981";
      case "bounce_rate":
        return "#f43f5e";
      case "unsubscribe_rate":
        return "#f59e0b";
      case "open_rate":
      default:
        return "#3b82f6";
    }
  }, [trendMetric]);

  // Real Table Campaigns
  const tableCampaigns = useMemo(() => {
    let source = filteredCampaigns;
    if (tableSearchQuery.trim()) {
      const q = tableSearchQuery.trim().toLowerCase();
      source = source.filter(
        (c) =>
          (c.title || c.name || "").toLowerCase().includes(q) ||
          (c.subject || "").toLowerCase().includes(q)
      );
    }
    return sortTopPerformingEmails(source, tableSortMetric, "desc");
  }, [filteredCampaigns, tableSearchQuery, tableSortMetric]);

  return (
    <div className="space-y-6">
      {/* 1. Header Action & Filter Bar */}
      <div className="bg-card border border-border rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          <Filter className="w-4 h-4 text-muted-foreground shrink-0" />
          <span className="text-xs font-medium text-muted-foreground">Campaign:</span>
          <select
            value={campaignFilter}
            onChange={(e) => setCampaignFilter(e.target.value)}
            className="text-xs bg-background border border-border rounded-xl px-3 py-1.5 text-foreground focus:outline-hidden focus:ring-2 focus:ring-primary/50"
          >
            <option value="all">All Campaigns ({realCampaigns.length})</option>
            {realCampaigns.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name || c.title || c.id}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap justify-between sm:justify-end">
          <div className="flex items-center gap-2">
            <Calendar className="w-4 h-4 text-muted-foreground shrink-0" />
            <select
              value={dateRangeFilter}
              onChange={(e) => setDateRangeFilter(e.target.value)}
              className="text-xs bg-background border border-border rounded-xl px-3 py-1.5 text-foreground focus:outline-hidden focus:ring-2 focus:ring-primary/50"
            >
              <option value="last_7_days">Last 7 Days</option>
              <option value="last_30_days">Last 30 Days</option>
              <option value="this_month">This Month</option>
              <option value="last_90_days">Last 90 Days</option>
              <option value="all_time">All Time</option>
            </select>
          </div>

          <Button
            size="sm"
            className="rounded-xl text-xs font-medium gap-1.5"
            onClick={() => onNavigateToCampaigns?.({ openCreateModal: true })}
          >
            <Plus className="w-3.5 h-3.5" /> Create campaign
          </Button>
        </div>
      </div>

      {/* Production Zero-State Notification (when no campaigns exist yet) */}
      {!loadingReal && realCampaigns.length === 0 && (
        <div className="bg-muted/20 border border-border rounded-2xl p-6 text-center space-y-3">
          <div className="w-12 h-12 rounded-2xl bg-primary/10 text-primary flex items-center justify-center mx-auto">
            <Mail className="w-6 h-6" />
          </div>
          <div>
            <h3 className="text-base font-semibold text-foreground">No campaigns dispatched yet</h3>
            <p className="text-xs text-muted-foreground max-w-md mx-auto mt-1">
              Create and dispatch your first campaign to view live deliverability, open rates, click activity, and recipient conversion analytics.
            </p>
          </div>
          <Button
            size="sm"
            onClick={() => onNavigateToCampaigns?.({ openCreateModal: true })}
            className="rounded-xl text-xs font-medium gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" /> Create your first campaign
          </Button>
        </div>
      )}

      {/* 2. Engagement Summary Funnel */}
      <div className="bg-card border border-border rounded-2xl p-5 sm:p-6 space-y-5">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-foreground">Engagement Summary</h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              Live recipient journey from delivery to conversion
            </p>
          </div>
          <span className="text-xs px-2.5 py-1 rounded-full bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300 font-medium border border-blue-200/60 dark:border-blue-800/60">
            Conversion Funnel
          </span>
        </div>

        {/* 4 Stages: Delivered, Opened, Clicked, Ordered */}
        <div className="space-y-4">
          {funnelStages.map((stage) => (
            <div key={stage.key} className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-foreground">{stage.label}</span>
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-muted text-foreground">
                    {stage.percentage}%
                  </span>
                </div>
                <span className="font-semibold text-foreground">
                  {Number(stage.count || 0).toLocaleString()}
                </span>
              </div>
              <div className="h-3 w-full bg-muted rounded-full overflow-hidden">
                <div
                  className={`h-full ${stage.color} rounded-full transition-all duration-500`}
                  style={{ width: `${Math.max(stage.percentage, stage.count > 0 ? 1 : 0)}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* 3. Performance Analysis KPI Cards */}
      <TooltipProvider delayDuration={150}>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {kpiCards.map((kpi) => {
            const Icon = kpi.icon;
            return (
              <div
                key={kpi.id}
                className="bg-card border border-border rounded-2xl p-5 hover:shadow-xs transition-shadow"
              >
                <div className="flex items-center justify-between text-muted-foreground">
                  <span className="text-xs font-medium">{kpi.label}</span>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        aria-label={`Info about ${kpi.label}`}
                        className="text-muted-foreground/60 hover:text-foreground transition-colors p-0.5 rounded-md"
                      >
                        <Info className="w-4 h-4" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent className="max-w-xs text-xs font-normal">
                      {kpi.tooltip}
                    </TooltipContent>
                  </Tooltip>
                </div>
                <div className="mt-3 flex items-baseline justify-between">
                  <p className="text-2xl font-bold text-foreground">
                    {Number(kpi.count || 0).toLocaleString()}
                  </p>
                  <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-muted text-foreground">
                    {kpi.rate}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 mt-1 text-[11px] text-muted-foreground">
                  <Icon className={`w-3.5 h-3.5 ${kpi.color}`} />
                  <span>{kpi.subtext}</span>
                </div>
              </div>
            );
          })}
        </div>
      </TooltipProvider>

      {/* 4. Metric Trend Analysis */}
      <div className="bg-card border border-border rounded-2xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-foreground">Metric Trend Analysis</h3>
            <p className="text-xs text-muted-foreground mt-0.5">Time-series engagement fluctuations</p>
          </div>
          <div className="flex items-center gap-2">
            <label htmlFor="trend-metric-select" className="text-xs text-muted-foreground font-medium">Metric:</label>
            <select
              id="trend-metric-select"
              value={trendMetric}
              onChange={(e) => setTrendMetric(e.target.value)}
              className="text-xs bg-background border border-border rounded-xl px-3 py-1.5 text-foreground font-medium focus:outline-hidden focus:ring-2 focus:ring-primary/50"
            >
              <option value="open_rate">Open Rate</option>
              <option value="click_rate">Click Rate</option>
              <option value="bounce_rate">Bounce Rate</option>
              <option value="unsubscribe_rate">Unsubscribe Rate</option>
            </select>
          </div>
        </div>

        {/* Headline KPI Summary */}
        <div className="bg-muted/30 border border-border/60 rounded-xl p-4 flex flex-wrap items-baseline gap-6">
          <div>
            <p className="text-3xl font-extrabold text-foreground" style={{ color: metricColor }}>
              {headlineMetrics.rate}
            </p>
            <p className="text-xs text-muted-foreground mt-0.5 uppercase tracking-wider font-semibold">
              Period Average
            </p>
          </div>
          <div className="border-l border-border/80 pl-6">
            <p className="text-lg font-bold text-foreground">
              {Number(headlineMetrics.primaryCount || 0).toLocaleString()}
            </p>
            <p className="text-xs text-muted-foreground">{headlineMetrics.primaryLabel}</p>
          </div>
          <div className="border-l border-border/80 pl-6">
            <p className="text-lg font-bold text-foreground">
              {Number(headlineMetrics.secondaryCount || 0).toLocaleString()}
            </p>
            <p className="text-xs text-muted-foreground">{headlineMetrics.secondaryLabel}</p>
          </div>
        </div>

        {/* Recharts AreaChart */}
        <div className="w-full h-[280px] pt-4">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={trendData} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
              <defs>
                <linearGradient id="metricGradient" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor={metricColor} stopOpacity={0.4} />
                  <stop offset="95%" stopColor={metricColor} stopOpacity={0.0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
              <XAxis
                dataKey="date"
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
                tickFormatter={(val) => `${val}%`}
              />
              <RechartsTooltip
                content={({ active, payload, label }) => {
                  if (active && payload && payload.length) {
                    const data = payload[0].payload;
                    return (
                      <div className="bg-popover text-popover-foreground border border-border shadow-md rounded-xl p-3 text-xs">
                        <p className="font-semibold">{label}</p>
                        <p className="mt-1 font-bold" style={{ color: metricColor }}>
                          Rate: {data.rate}%
                        </p>
                        <p className="text-muted-foreground text-[11px]">
                          Events: {Number(data.count || 0).toLocaleString()} / {Number(data.total || 0).toLocaleString()}
                        </p>
                      </div>
                    );
                  }
                  return null;
                }}
              />
              <Area
                type="monotone"
                dataKey="rate"
                stroke={metricColor}
                strokeWidth={2.5}
                fill="url(#metricGradient)"
                dot={{ r: 3, fill: metricColor, strokeWidth: 0 }}
                activeDot={{ r: 5, fill: metricColor, stroke: "#ffffff", strokeWidth: 2 }}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* 5. Top Performing Emails Table */}
      <div className="bg-card border border-border rounded-2xl p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-foreground">Top Performing Emails</h3>
            <p className="text-xs text-muted-foreground mt-0.5">Campaign level performance breakdown</p>
          </div>

          <div className="flex items-center gap-4 flex-wrap">
            {/* Show statistics in numbers toggle */}
            <div className="flex items-center gap-2">
              <Switch
                id="stats-in-numbers"
                checked={showStatsInNumbers}
                onCheckedChange={setShowStatsInNumbers}
              />
              <label
                htmlFor="stats-in-numbers"
                className="text-xs text-muted-foreground font-medium cursor-pointer select-none"
              >
                Show statistics in numbers
              </label>
            </div>

            {/* Metric Sort Dropdown */}
            <div className="flex items-center gap-1.5">
              <ArrowUpDown className="w-3.5 h-3.5 text-muted-foreground" />
              <select
                value={tableSortMetric}
                onChange={(e) => setTableSortMetric(e.target.value)}
                className="text-xs bg-background border border-border rounded-xl px-2.5 py-1.5 text-foreground focus:outline-hidden focus:ring-2 focus:ring-primary/50"
              >
                <option value="open_rate">Sort: Open Rate</option>
                <option value="click_rate">Sort: Click Rate</option>
                <option value="delivered">Sort: Delivered</option>
                <option value="execution_date">Sort: Date</option>
              </select>
            </div>

            {/* Search Input */}
            <div className="relative w-full sm:w-48">
              <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <input
                type="text"
                placeholder="Search emails..."
                value={tableSearchQuery}
                onChange={(e) => setTableSearchQuery(e.target.value)}
                className="w-full text-xs bg-background border border-border rounded-xl pl-8 pr-3 py-1.5 focus:outline-hidden focus:ring-2 focus:ring-primary/50 text-foreground"
              />
            </div>
          </div>
        </div>

        {/* Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-border text-muted-foreground font-medium">
                <th className="pb-3 pl-1">Title</th>
                <th className="pb-3">Execution Date</th>
                <th className="pb-3 text-right">Delivered</th>
                <th className="pb-3 text-right">Open Rate</th>
                <th className="pb-3 text-right">Click Rate</th>
                <th className="pb-3 text-right pr-1">Type</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {tableCampaigns.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-muted-foreground">
                    <Send className="w-6 h-6 mx-auto opacity-30 mb-2" />
                    <p className="text-sm font-medium">No email campaigns found</p>
                    <p className="text-xs mt-0.5">
                      {realCampaigns.length === 0
                        ? "Create and dispatch your first campaign to view analytics."
                        : "No campaigns match your search and filter criteria."}
                    </p>
                  </td>
                </tr>
              ) : (
                tableCampaigns.map((email) => {
                  const title = email.title || email.name || "Untitled Campaign";
                  const date = email.executionDate || email.execution_date || email.created_at || email.created_date || email.scheduled_at;
                  const formattedDate = date ? new Date(date).toLocaleDateString() : "—";
                  const delivered = email.delivered || email.delivered_count || (email.sent_count ? email.sent_count - (email.bounce_count || 0) : 0);
                  const openCount = email.opened || email.open_count || 0;
                  const clickCount = email.clicked || email.click_count || 0;
                  const openRate = email.openRate ?? (delivered > 0 ? (openCount / delivered) * 100 : 0);
                  const clickRate = email.clickRate ?? (delivered > 0 ? (clickCount / delivered) * 100 : 0);
                  const campaignType = email.type ? (email.type === "email" ? "Email Campaign" : email.type) : "Email Campaign";

                  return (
                    <tr key={email.id} className="hover:bg-muted/30 transition-colors">
                      <td className="py-3 pl-1">
                        <p className="font-semibold text-foreground line-clamp-1">{title}</p>
                        {email.subject && (
                          <p className="text-[11px] text-muted-foreground line-clamp-1">{email.subject}</p>
                        )}
                      </td>
                      <td className="py-3 text-muted-foreground whitespace-nowrap">{formattedDate}</td>
                      <td className="py-3 text-right font-semibold text-foreground whitespace-nowrap">
                        {Number(delivered).toLocaleString()}
                      </td>
                      <td className="py-3 text-right font-semibold text-blue-600 whitespace-nowrap">
                        {formatTableMetric(openCount, openRate, showStatsInNumbers)}
                      </td>
                      <td className="py-3 text-right font-semibold text-emerald-600 whitespace-nowrap">
                        {formatTableMetric(clickCount, clickRate, showStatsInNumbers)}
                      </td>
                      <td className="py-3 text-right pr-1 whitespace-nowrap">
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-muted text-muted-foreground capitalize">
                          {campaignType}
                        </span>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
