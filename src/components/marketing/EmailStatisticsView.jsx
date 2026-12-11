import { useState, useEffect, useMemo } from "react";
import {
  Plus,
  Info,
  Search,
  CheckCircle2,
  AlertOctagon,
  UserMinus,
  ShieldAlert,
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
import { pgListCampaigns } from "@/lib/marketingApi";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Section, StatGrid, EmptyState, Toolbar } from "@/components/app/kit";
import { Switch } from "@/components/ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { SkeletonChart, SkeletonInline, SkeletonTable } from "@/components/ui/skeleton";
import {
  KPI_CARD_TOOLTIPS,
  calculateFunnelPercentages,
  calculateKpiMetrics,
  sortTopPerformingEmails,
  formatTableMetric,
  campaignSentAt,
  campaignRowMetrics,
} from "./marketingConstants";
import { useTranslation } from "@/i18n/react";
import { formatDate, formatNumber } from "@/i18n/format";

export default function EmailStatisticsView({
  accountId,
  onNavigateToCampaigns,
}) {
  const { t } = useTranslation("marketing");
  // Filter States
  const [campaignFilter, setCampaignFilter] = useState("all");
  const [dateRangeFilter, setDateRangeFilter] = useState("last_30_days");

  // Trend Metric State
  const [trendMetric, setTrendMetric] = useState("open_rate");

  // Table Controls
  const [showStatsInNumbers, setShowStatsInNumbers] = useState(false);
  const [tableSortMetric, setTableSortMetric] = useState("open_rate");
  const [tableSearchQuery, setTableSearchQuery] = useState("");

  // Campaign data
  const [realCampaigns, setRealCampaigns] = useState([]);
  const [loadingReal, setLoadingReal] = useState(true);

  useEffect(() => {
    if (!accountId) return;
    const fetchRealData = async () => {
      setLoadingReal(true);
      try {
        // the campaigns (with their counters) from the VPS API (src/lib/marketingApi.js)
        const all = await pgListCampaigns(accountId);
        const docs = all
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
      // "This month" is the calendar month (it was the last 31 days).
      const monthStart = new Date(now);
      monthStart.setDate(1);
      monthStart.setHours(0, 0, 0, 0);
      const cutoff = dateRangeFilter === "this_month" ? monthStart.getTime() : now - days * 86400000;
      result = result.filter((c) => {
        const dateStr = campaignSentAt(c);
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
    });
  }, [kpis]);

  const funnelStages = useMemo(() => [
    {
      key: "delivered",
      label: t("stats.funnel.delivered"),
      count: kpis.delivered,
      percentage: funnelPercentages.delivered,
      color: "bg-primary",
    },
    {
      key: "opened",
      label: t("stats.funnel.opened"),
      count: kpis.opened,
      percentage: funnelPercentages.opened,
      color: "bg-primary",
    },
    {
      key: "clicked",
      label: t("stats.funnel.clicked"),
      count: kpis.clicked,
      percentage: funnelPercentages.clicked,
      color: "bg-primary",
    },
    // No "Ordered" stage: orders are not attributed to email campaigns, so it could only ever show 0.
  ], [kpis, funnelPercentages, t]);

  // KPI Cards Data from real production metrics
  const kpiCards = useMemo(() => {
    return [
      {
        id: "delivered",
        label: t("stats.kpi.delivered"),
        count: kpis.delivered,
        rate: kpis.deliveryRate,
        subtext: t("stats.kpi.deliveredSub"),
        tooltip: KPI_CARD_TOOLTIPS.delivered,
        icon: CheckCircle2,
        color: "text-blue-400",
      },
      {
        id: "bounced",
        label: t("stats.kpi.bounced"),
        count: kpis.bounced,
        rate: kpis.bounceRate,
        subtext: t("stats.kpi.bouncedSub"),
        tooltip: KPI_CARD_TOOLTIPS.bounced,
        icon: AlertOctagon,
        color: "text-rose-400",
      },
      {
        id: "unsubscribed",
        label: t("stats.kpi.unsubscribed"),
        count: kpis.unsubscribed,
        rate: kpis.unsubscribeRate,
        subtext: t("stats.kpi.unsubscribedSub"),
        tooltip: KPI_CARD_TOOLTIPS.unsubscribed,
        icon: UserMinus,
        color: "text-amber-400",
      },
      {
        id: "spam",
        label: t("stats.kpi.spam"),
        count: kpis.spam,
        rate: kpis.spamRate,
        subtext: t("stats.kpi.spamSub"),
        tooltip: KPI_CARD_TOOLTIPS.spam,
        icon: ShieldAlert,
        color: "text-red-400",
      },
    ];
  }, [kpis, t]);

  // Real Trend Series computed dynamically from real campaigns
  const trendData = useMemo(() => {
    // Generate dates based on selected date range
    let daysCount = 7;
    if (dateRangeFilter === "last_30_days" || dateRangeFilter === "this_month") daysCount = 14;
    else if (dateRangeFilter === "last_90_days" || dateRangeFilter === "all_time") daysCount = 12;

    const points = [];
    const now = new Date();

    for (let i = daysCount - 1; i >= 0; i--) {
      const step = dateRangeFilter === "last_90_days" ? 7 : dateRangeFilter === "last_30_days" ? 2 : 1;
      const d = new Date(now);
      d.setDate(d.getDate() - i * step);
      const dateLabel = d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
      // Each point covers the days since the previous one (it used to count only its own day, so with points 2 or 7
      // days apart most campaigns never showed in the trend).
      const from = new Date(d);
      from.setDate(from.getDate() - (step - 1));
      const dayStart = from.setHours(0, 0, 0, 0);
      const dayEnd = new Date(d).setHours(23, 59, 59, 999);

      // Find real campaigns matching this interval
      const intervalCamps = filteredCampaigns.filter((c) => {
        const cDate = new Date(campaignSentAt(c) || 0).getTime();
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

  const selectCls =
    "h-8 rounded-lg border border-line-2 bg-surface-1 px-2.5 text-[13px] text-ink transition-colors hover:border-line-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60";

  const firstLoad = loadingReal && !realCampaigns.length;

  return (
    <div className="flex flex-col gap-6">
      {/* Filters */}
      <Toolbar>
        <label htmlFor="stats-campaign-filter" className="sr-only">{t("stats.filters.campaign")}</label>
        <select
          id="stats-campaign-filter"
          value={campaignFilter}
          onChange={(e) => setCampaignFilter(e.target.value)}
          className={cn(selectCls, "max-w-[260px]")}
        >
          <option value="all">{t("stats.filters.allCampaigns", { count: realCampaigns.length })}</option>
          {realCampaigns.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name || c.title || c.id}
            </option>
          ))}
        </select>
        <label htmlFor="stats-date-filter" className="sr-only">{t("stats.filters.dateRange")}</label>
        <select
          id="stats-date-filter"
          value={dateRangeFilter}
          onChange={(e) => setDateRangeFilter(e.target.value)}
          className={selectCls}
        >
          <option value="last_7_days">{t("stats.filters.last7")}</option>
          <option value="last_30_days">{t("stats.filters.last30")}</option>
          <option value="this_month">{t("stats.filters.thisMonth")}</option>
          <option value="last_90_days">{t("stats.filters.last90")}</option>
          <option value="all_time">{t("stats.filters.allTime")}</option>
        </select>
        <div className="ml-auto">
          <Button size="sm" onClick={() => onNavigateToCampaigns?.({ openCreateModal: true })}>
            <Plus aria-hidden="true" /> {t("campaigns.list.create")}
          </Button>
        </div>
      </Toolbar>

      {!loadingReal && realCampaigns.length === 0 && (
        <Section>
          <EmptyState
            compact
            icon={Mail}
            title={t("stats.empty.title")}
            body={t("stats.empty.body")}
            action={
              <Button size="sm" variant="outline" onClick={() => onNavigateToCampaigns?.({ openCreateModal: true })}>
                <Plus aria-hidden="true" /> {t("campaigns.list.create")}
              </Button>
            }
          />
        </Section>
      )}

      {/* KPI tiles (StatCard layout plus an info tooltip) */}
      <TooltipProvider delayDuration={150}>
        <StatGrid>
          {kpiCards.map((kpi) => {
            const Icon = kpi.icon;
            return (
              <div key={kpi.id} className="panel p-4">
                <div className="flex items-center justify-between gap-3">
                  <p className="text-[12.5px] font-medium text-ink-3">{kpi.label}</p>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        aria-label={t("stats.kpi.about", { label: kpi.label })}
                        className="rounded-md p-0.5 text-ink-4 transition-colors hover:text-ink"
                      >
                        <Info aria-hidden="true" className="w-4 h-4" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent className="max-w-xs text-xs font-normal">{kpi.tooltip}</TooltipContent>
                  </Tooltip>
                </div>
                <p className="stat-value mt-2 text-[26px] leading-8 font-semibold tracking-[-0.02em] text-ink tabular-nums">
                  {firstLoad ? <SkeletonInline className="w-16" /> : Number(kpi.count || 0).toLocaleString()}
                </p>
                <p className="mt-1 flex items-center gap-1.5 truncate text-[12px] text-ink-3">
                  <Icon aria-hidden="true" className="w-3.5 h-3.5 text-ink-4" />
                  <span className="font-medium text-ink-2 tabular-nums">{firstLoad ? null : kpi.rate}</span>
                  <span className="truncate">{kpi.subtext}</span>
                </p>
              </div>
            );
          })}
        </StatGrid>
      </TooltipProvider>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
        {/* Trend */}
        <Section
          title={t("stats.trend.title")}
          description={t("stats.trend.desc")}
          actions={
            <>
              <label htmlFor="trend-metric-select" className="sr-only">{t("stats.trend.metric")}</label>
              <select
                id="trend-metric-select"
                value={trendMetric}
                onChange={(e) => setTrendMetric(e.target.value)}
                className={selectCls}
              >
                <option value="open_rate">{t("stats.metrics.openRate")}</option>
                <option value="click_rate">{t("stats.metrics.clickRate")}</option>
                <option value="bounce_rate">{t("stats.metrics.bounceRate")}</option>
                <option value="unsubscribe_rate">{t("stats.metrics.unsubscribeRate")}</option>
              </select>
            </>
          }
        >
          <dl className="flex flex-wrap items-end gap-x-8 gap-y-3">
            <div>
              <dt className="text-[12px] text-ink-3">{t("stats.trend.average")}</dt>
              <dd className="mt-0.5 text-[26px] leading-8 font-semibold tracking-[-0.02em] text-ink tabular-nums">{firstLoad ? <SkeletonInline className="w-16" /> : headlineMetrics.rate}</dd>
            </div>
            <div>
              <dt className="text-[12px] text-ink-3">{headlineMetrics.primaryLabel}</dt>
              <dd className="mt-0.5 text-[15px] font-semibold text-ink tabular-nums">
                {firstLoad ? <SkeletonInline className="w-10" /> : Number(headlineMetrics.primaryCount || 0).toLocaleString()}
              </dd>
            </div>
            <div>
              <dt className="text-[12px] text-ink-3">{headlineMetrics.secondaryLabel}</dt>
              <dd className="mt-0.5 text-[15px] font-semibold text-ink tabular-nums">
                {firstLoad ? <SkeletonInline className="w-10" /> : Number(headlineMetrics.secondaryCount || 0).toLocaleString()}
              </dd>
            </div>
          </dl>

          <div className="mt-4 h-[260px] w-full">
            {firstLoad ? <SkeletonChart className="h-full" /> : (
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={trendData} margin={{ top: 10, right: 8, left: -20, bottom: 0 }}>
                <CartesianGrid stroke="hsl(var(--line))" vertical={false} />
                <XAxis dataKey="date" stroke="hsl(var(--ink-4))" fontSize={11} tickLine={false} axisLine={false} />
                <YAxis stroke="hsl(var(--ink-4))" fontSize={11} tickLine={false} axisLine={false} tickFormatter={(val) => `${val}%`} />
                <RechartsTooltip
                  cursor={{ stroke: "hsl(var(--line-2))" }}
                  content={({ active, payload, label }) => {
                    if (active && payload && payload.length) {
                      const data = payload[0].payload;
                      return (
                        <div className="rounded-lg border border-line-2 bg-surface-2 px-3 py-2 text-[12px]">
                          <p className="font-medium text-ink">{label}</p>
                          <p className="mt-0.5 tabular-nums text-ink-2">{t("stats.trend.rate", { rate: formatNumber(Number(data.rate) || 0) })}</p>
                          <p className="tabular-nums text-ink-3">
                            {t("stats.trend.events", { count: formatNumber(Number(data.count || 0)), total: formatNumber(Number(data.total || 0)) })}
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
                  strokeWidth={2}
                  fill={metricColor}
                  fillOpacity={0.08}
                  dot={false}
                  activeDot={{ r: 4, fill: metricColor, stroke: "hsl(var(--canvas))", strokeWidth: 2 }}
                />
              </AreaChart>
            </ResponsiveContainer>
            )}
          </div>
        </Section>

        {/* Funnel */}
        <Section title={t("stats.funnel.title")} description={t("stats.funnel.desc")}>
          <ul className="flex flex-col gap-4">
            {funnelStages.map((stage) => (
              <li key={stage.key} className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between text-[13px]">
                  <span className="text-ink-2">{stage.label}</span>
                  <span className="tabular-nums text-ink">
                    {firstLoad ? <SkeletonInline className="w-16" /> : Number(stage.count || 0).toLocaleString()}
                    {firstLoad ? null : <span className="ml-2 text-ink-3">{stage.percentage}%</span>}
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-3">
                  <div
                    className={cn("h-full rounded-full transition-[width] duration-500", stage.color)}
                    style={{ width: `${Math.max(stage.percentage, stage.count > 0 ? 1 : 0)}%` }}
                  />
                </div>
              </li>
            ))}
          </ul>
        </Section>
      </div>

      {/* Top emails */}
      <Section title={t("stats.top.title")} flush>
        <Toolbar className="border-y border-line px-5 py-2.5">
          <div className="relative w-full sm:w-64">
            <Search aria-hidden="true" className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-4" />
            <input
              type="search"
              aria-label={t("stats.top.search")}
              placeholder={t("stats.top.searchPlaceholder")}
              autoComplete="off"
              value={tableSearchQuery}
              onChange={(e) => setTableSearchQuery(e.target.value)}
              className="h-8 w-full rounded-lg border border-line-2 bg-surface-1 pl-8 pr-3 text-[13px] text-ink placeholder:text-ink-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
            />
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2">
              <Switch id="stats-in-numbers" checked={showStatsInNumbers} onCheckedChange={setShowStatsInNumbers} />
              <label htmlFor="stats-in-numbers" className="cursor-pointer select-none text-[12.5px] text-ink-3">
                {t("stats.top.showCounts")}
              </label>
            </div>
            <label htmlFor="stats-sort" className="sr-only">{t("stats.top.sortBy")}</label>
            <select id="stats-sort" value={tableSortMetric} onChange={(e) => setTableSortMetric(e.target.value)} className={selectCls}>
              <option value="open_rate">{t("stats.top.sortOpen")}</option>
              <option value="click_rate">{t("stats.top.sortClick")}</option>
              <option value="delivered">{t("stats.top.sortDelivered")}</option>
              <option value="execution_date">{t("stats.top.sortDate")}</option>
            </select>
          </div>
        </Toolbar>

        {firstLoad ? (
          <SkeletonTable rows={5} cols={6} />
        ) : tableCampaigns.length === 0 ? (
          <EmptyState
            compact
            icon={Send}
            title={t("stats.top.emptyTitle")}
            body={
              realCampaigns.length === 0
                ? t("stats.top.emptyNone")
                : t("stats.top.emptyNoMatch")
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead>
                <tr className="border-b border-line text-[12px] text-ink-3">
                  <th scope="col" className="h-9 px-5 font-medium">{t("stats.top.columns.title")}</th>
                  <th scope="col" className="h-9 px-4 font-medium">{t("stats.top.columns.sent")}</th>
                  <th scope="col" className="h-9 px-4 text-right font-medium">{t("stats.top.columns.delivered")}</th>
                  <th scope="col" className="h-9 px-4 text-right font-medium">{t("stats.metrics.openRate")}</th>
                  <th scope="col" className="h-9 px-4 text-right font-medium">{t("stats.metrics.clickRate")}</th>
                  <th scope="col" className="h-9 px-5 text-right font-medium">{t("stats.top.columns.type")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {tableCampaigns.map((email) => {
                  const title = email.title || email.name || t("stats.top.untitled");
                  const date = campaignSentAt(email);
                  const formattedDate = date ? formatDate(date) : "—";
                  const { delivered, opened: openCount, clicked: clickCount, openRate, clickRate } = campaignRowMetrics(email);
                  const campaignType = email.type && email.type !== "email" ? t(`campaigns.types.${email.type}`, { defaultValue: email.type }) : t("stats.top.emailCampaign");

                  return (
                    <tr key={email.id} className="transition-colors hover:bg-surface-2">
                      <td className="px-5 py-2.5">
                        <p className="line-clamp-1 font-medium text-ink">{title}</p>
                        {email.subject && <p className="line-clamp-1 text-[12px] text-ink-3">{email.subject}</p>}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 tabular-nums text-ink-3">{formattedDate}</td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-right tabular-nums text-ink-2">{formatNumber(Number(delivered))}</td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-right tabular-nums text-ink-2">
                        {formatTableMetric(openCount, openRate, showStatsInNumbers)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-right tabular-nums text-ink-2">
                        {formatTableMetric(clickCount, clickRate, showStatsInNumbers)}
                      </td>
                      <td className="whitespace-nowrap px-5 py-2.5 text-right capitalize text-ink-3">{campaignType}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </div>
  );
}
