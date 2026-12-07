import { BRAND } from "../../lib/brand.js";
import {
  Mail,
  Share2,
  FileText,
  Timer,
  Link2,
  Handshake,
  Palette,
  Target,
  UserSearch,
  BarChart2,
  Send,
} from "lucide-react";

export const MARKETING_TABS = [
  {
    id: "emails",
    label: "Emails", // i18n-ignore: English fallback; shown through marketing:hub
    icon: Mail,
    description: "Email marketing analytics, campaigns, and templates", // i18n-ignore: English fallback; shown through marketing:hub
  },
  {
    id: "social",
    label: "Social Planner", // i18n-ignore: English fallback; shown through marketing:hub
    icon: Share2,
    description: "Plan posts by channel; connect accounts to auto-publish", // i18n-ignore: English fallback; shown through marketing:hub
  },
  {
    id: "snippets",
    label: "Snippets", // i18n-ignore: English fallback; shown through marketing:hub
    icon: FileText,
    description: "Reusable text snippets for messaging and templates", // i18n-ignore: English fallback; shown through marketing:hub
  },
  {
    id: "countdown-timers",
    label: "Countdown Timers", // i18n-ignore: English fallback; shown through marketing:hub
    icon: Timer,
    description: "Visual countdown timers for marketing campaigns and funnels", // i18n-ignore: English fallback; shown through marketing:hub
  },
  {
    id: "trigger-links",
    label: "Trigger Links", // i18n-ignore: English fallback; shown through marketing:hub
    icon: Link2,
    description: "Trackable links with automated triggers on click", // i18n-ignore: English fallback; shown through marketing:hub
  },
  {
    id: "affiliate-manager",
    label: "Affiliate Manager", // i18n-ignore: English fallback; shown through marketing:hub
    icon: Handshake,
    description: "Manage affiliate partners, referral links, and commission payouts", // i18n-ignore: English fallback; shown through marketing:hub
  },
  {
    id: "brand-boards",
    label: "Brand Boards", // i18n-ignore: English fallback; shown through marketing:hub
    icon: Palette,
    description: "Brand colors, fonts, assets, and voice guidelines", // i18n-ignore: English fallback; shown through marketing:hub
  },
  {
    id: "ad-manager",
    label: "Ad Manager", // i18n-ignore: English fallback; shown through marketing:hub
    icon: Target,
    description: "Record ad spend and results from Google, Meta and LinkedIn", // i18n-ignore: English fallback; shown through marketing:hub
  },
  {
    id: "prospecting",
    label: "Prospecting", // i18n-ignore: English fallback; shown through marketing:hub
    icon: UserSearch,
    description: "Add prospective business leads by hand and follow up from Contacts", // i18n-ignore: English fallback; shown through marketing:hub
  },
];

export const EMAIL_SUB_PILLS = [
  {
    id: "statistics",
    label: "Statistics", // i18n-ignore: English fallback; shown through marketing:hub
    icon: BarChart2,
    description: "Campaign delivery, open, and click performance metrics", // i18n-ignore: English fallback; shown through marketing:hub
  },
  {
    id: "campaigns",
    label: "Campaigns", // i18n-ignore: English fallback; shown through marketing:hub
    icon: Send,
    description: "Manage, create, and dispatch email campaigns", // i18n-ignore: English fallback; shown through marketing:hub
  },
  {
    id: "templates",
    label: "Templates", // i18n-ignore: English fallback; shown through marketing:hub
    icon: FileText,
    description: "Centralized email template library", // i18n-ignore: English fallback; shown through marketing:hub
  },
];

export const TAB_ALIASES = {
  // Email aliases
  email: "emails",
  "email-templates": "emails",
  emails: "emails",
  // SMS aliases
  sms: "snippets",
  "sms-templates": "snippets",
  snippets: "snippets",
  snippet: "snippets",
  // Social aliases
  social: "social",
  "social-planner": "social",
  // Countdown timers aliases
  timers: "countdown-timers",
  timer: "countdown-timers",
  countdown: "countdown-timers",
  "countdown-timers": "countdown-timers",
  // Trigger links aliases
  triggers: "trigger-links",
  trigger: "trigger-links",
  "trigger-links": "trigger-links",
  // Affiliate manager aliases
  affiliates: "affiliate-manager",
  affiliate: "affiliate-manager",
  "affiliate-manager": "affiliate-manager",
  // Brand boards aliases
  brand: "brand-boards",
  brands: "brand-boards",
  "brand-boards": "brand-boards",
  // Ad manager aliases
  ads: "ad-manager",
  ad: "ad-manager",
  "ad-manager": "ad-manager",
  // Prospecting aliases
  prospect: "prospecting",
  prospects: "prospecting",
  prospecting: "prospecting",
  // Sub-pill direct aliases
  statistics: "emails",
  campaigns: "emails",
  templates: "emails",
};

export const DEFAULT_MARKETING_TAB = "emails";
export const DEFAULT_EMAIL_VIEW = "statistics";

export const SUB_PILL_ALIASES = {
  statistics: "statistics",
  stats: "statistics",
  campaigns: "campaigns",
  campaign: "campaigns",
  templates: "templates",
  template: "templates",
  "email-templates": "templates",
};

export function normalizeMarketingTab(tabParam) {
  if (!tabParam || typeof tabParam !== "string") {
    return DEFAULT_MARKETING_TAB;
  }
  const clean = tabParam.trim().toLowerCase();
  if (!clean) return DEFAULT_MARKETING_TAB;

  return TAB_ALIASES[clean] || DEFAULT_MARKETING_TAB;
}

export function normalizeEmailSubPill(subParam) {
  if (!subParam || typeof subParam !== "string") {
    return DEFAULT_EMAIL_VIEW;
  }
  const clean = subParam.trim().toLowerCase();
  if (!clean) return DEFAULT_EMAIL_VIEW;

  return SUB_PILL_ALIASES[clean] || DEFAULT_EMAIL_VIEW;
}

export function normalizeMarketingParams(tabParam, viewParam) {
  const rawTab = (tabParam || "").toLowerCase().trim();
  const rawView = (viewParam || "").toLowerCase().trim();

  // If tabParam directly specifies a sub-pill
  if (["statistics", "campaigns"].includes(rawTab)) {
    return {
      tab: "emails",
      view: rawTab,
    };
  }

  // Preserve legacy email / email-templates routes
  if (rawTab === "email" || rawTab === "email-templates") {
    const directView = rawView && ["statistics", "campaigns", "templates"].includes(rawView)
      ? rawView
      : "templates";
    return {
      tab: "emails",
      view: directView,
    };
  }

  const normalizedTab = TAB_ALIASES[rawTab] || DEFAULT_MARKETING_TAB;

  let normalizedView = null;
  if (normalizedTab === "emails") {
    normalizedView = normalizeEmailSubPill(rawView);
  }

  return {
    tab: normalizedTab,
    view: normalizedView,
  };
}

export const KPI_CARD_TOOLTIPS = {
  delivered: "Total number and percentage of emails successfully accepted by recipient mail servers.",
  bounced: "Emails that could not be delivered due to invalid addresses, full mailboxes, or server rejection.",
  unsubscribed: "Recipients who clicked the unsubscribe link to opt out of future email communications.",
  spam: "Recipients who flagged your email as spam or junk. Keep this rate below 0.1% to preserve sender reputation.",
};

export const SAMPLE_EMAIL_STATISTICS = {
  totalSent: 24978,
  totalDelivered: 24580,
  totalOpened: 9232,       // 37.56% of Delivered
  totalClicked: 2704,      // 11.00% of Delivered
  totalOrdered: 246,       // 1.00% of Delivered
  totalBounced: 398,       // 1.59% of Sent
  totalUnsubscribed: 42,   // 0.17% of Delivered
  totalSpam: 3,            // 0.01% of Delivered

  // Funnel Stages: Delivered (100%), Opened (38%), Clicked (11%), Ordered (1%)
  funnel: [
    { key: "delivered", label: "Delivered", count: 24580, percentage: 100, color: "bg-blue-600" }, // i18n-ignore: sample statistics data
    { key: "opened", label: "Opened", count: 9232, percentage: 38, color: "bg-blue-400" }, // i18n-ignore: sample statistics data
    { key: "clicked", label: "Clicked", count: 2704, percentage: 11, color: "bg-emerald-600" }, // i18n-ignore: sample statistics data
    { key: "ordered", label: "Ordered", count: 246, percentage: 1, color: "bg-amber-600" }, // i18n-ignore: sample statistics data
  ],

  // Channel Distribution
  channels: [
    { key: "email_campaign", label: "Email Campaign", count: 14200, percentage: 57.8, color: "#3b82f6" }, // i18n-ignore: sample statistics data
    { key: "workflow_campaign", label: "Workflow Campaign", count: 5800, percentage: 23.6, color: "#60a5fa" }, // i18n-ignore: sample statistics data
    { key: "bulk_action", label: "Bulk Action Campaign", count: 3200, percentage: 13.0, color: "#10b981" }, // i18n-ignore: sample statistics data
    { key: "email_sequences", label: "Email sequences", count: 1380, percentage: 5.6, color: "#f59e0b" }, // i18n-ignore: sample statistics data
  ],

  // 4 KPI Cards
  kpiCards: [
    {
      id: "delivered",
      label: "Email Delivered", // i18n-ignore: sample statistics data
      count: 24580,
      rate: "98.40%",
      subtext: "Delivery rate",
      tooltip: KPI_CARD_TOOLTIPS.delivered,
      icon: "CheckCircle2",
      color: "text-blue-400",
    },
    {
      id: "bounced",
      label: "Bounced", // i18n-ignore: sample statistics data
      count: 398,
      rate: "1.60%",
      subtext: "Hard & soft bounces",
      tooltip: KPI_CARD_TOOLTIPS.bounced,
      icon: "AlertOctagon",
      color: "text-rose-400",
    },
    {
      id: "unsubscribed",
      label: "Unsubscribed", // i18n-ignore: sample statistics data
      count: 42,
      rate: "0.17%",
      subtext: "Opt-outs",
      tooltip: KPI_CARD_TOOLTIPS.unsubscribed,
      icon: "UserMinus",
      color: "text-amber-400",
    },
    {
      id: "spam",
      label: "Spam Complaints", // i18n-ignore: sample statistics data
      count: 3,
      rate: "0.01%",
      subtext: "Reported as spam",
      tooltip: KPI_CARD_TOOLTIPS.spam,
      icon: "ShieldAlert",
      color: "text-red-400",
    },
  ],

  // Top Performing Campaigns Table
  topPerformingEmails: [
    {
      id: "camp-001",
      title: "Summer Promo Blast - 40% Off VIP Early Access", // i18n-ignore: sample statistics data
      subject: "Exclusive 40% VIP Discount Inside 🔥",
      executionDate: "2026-10-04",
      delivered: 6850,
      opened: 2911,
      openRate: 42.50,
      clicked: 986,
      clickRate: 14.39,
      type: "Email Campaign",
      channel: "email_campaign",
    },
    {
      id: "camp-002",
      title: "Customer Onboarding Sequence - Welcome & Setup Guide", // i18n-ignore: sample statistics data
      subject: `Welcome to ${BRAND.name}! Here's how to get started`,
      executionDate: "2026-10-02",
      delivered: 5420,
      opened: 2276,
      openRate: 41.99,
      clicked: 759,
      clickRate: 14.00,
      type: "Workflow Campaign",
      channel: "workflow_campaign",
    },
    {
      id: "camp-003",
      title: "Weekly Product Digest - Autumn Feature Drop", // i18n-ignore: sample statistics data
      subject: "What's new this week in your dashboard",
      executionDate: "2026-09-28",
      delivered: 5100,
      opened: 1836,
      openRate: 36.00,
      clicked: 459,
      clickRate: 9.00,
      type: "Bulk Action Campaign",
      channel: "bulk_action",
    },
    {
      id: "camp-004",
      title: "Re-engagement Flash Sale - We Miss You", // i18n-ignore: sample statistics data
      subject: "Still looking for an all-in-one CRM solution?",
      executionDate: "2026-09-24",
      delivered: 4210,
      opened: 1389,
      openRate: 32.99,
      clicked: 337,
      clickRate: 8.00,
      type: "Email sequences",
      channel: "email_sequences",
    },
    {
      id: "camp-005",
      title: "VIP Exclusive Webinar Invite - Scaling Sales Pipeline", // i18n-ignore: sample statistics data
      subject: "Invitation: Live Masterclass with Growth Leaders",
      executionDate: "2026-09-20",
      delivered: 3000,
      opened: 820,
      openRate: 27.33,
      clicked: 163,
      clickRate: 5.43,
      type: "Email Campaign",
      channel: "email_campaign",
    },
  ],

  // Trend Series for AreaChart
  trendSeries: {
    open_rate: [
      { date: "Sep 22", rate: 31.2, count: 624, total: 2000 },
      { date: "Sep 24", rate: 33.0, count: 1389, total: 4210 },
      { date: "Sep 26", rate: 35.4, count: 1062, total: 3000 },
      { date: "Sep 28", rate: 36.0, count: 1836, total: 5100 },
      { date: "Sep 30", rate: 38.2, count: 1528, total: 4000 },
      { date: "Oct 02", rate: 42.0, count: 2276, total: 5420 },
      { date: "Oct 04", rate: 42.5, count: 2911, total: 6850 },
    ],
    click_rate: [
      { date: "Sep 22", rate: 6.5, count: 130, total: 2000 },
      { date: "Sep 24", rate: 8.0, count: 337, total: 4210 },
      { date: "Sep 26", rate: 9.2, count: 276, total: 3000 },
      { date: "Sep 28", rate: 9.0, count: 459, total: 5100 },
      { date: "Sep 30", rate: 10.5, count: 420, total: 4000 },
      { date: "Oct 02", rate: 14.0, count: 759, total: 5420 },
      { date: "Oct 04", rate: 14.4, count: 986, total: 6850 },
    ],
    bounce_rate: [
      { date: "Sep 22", rate: 1.8, count: 36, total: 2000 },
      { date: "Sep 24", rate: 1.7, count: 72, total: 4210 },
      { date: "Sep 26", rate: 1.5, count: 45, total: 3000 },
      { date: "Sep 28", rate: 1.6, count: 82, total: 5100 },
      { date: "Sep 30", rate: 1.4, count: 56, total: 4000 },
      { date: "Oct 02", rate: 1.5, count: 81, total: 5420 },
      { date: "Oct 04", rate: 1.3, count: 89, total: 6850 },
    ],
    unsubscribe_rate: [
      { date: "Sep 22", rate: 0.20, count: 4, total: 2000 },
      { date: "Sep 24", rate: 0.19, count: 8, total: 4210 },
      { date: "Sep 26", rate: 0.17, count: 5, total: 3000 },
      { date: "Sep 28", rate: 0.18, count: 9, total: 5100 },
      { date: "Sep 30", rate: 0.15, count: 6, total: 4000 },
      { date: "Oct 02", rate: 0.15, count: 8, total: 5420 },
      { date: "Oct 04", rate: 0.13, count: 9, total: 6850 },
    ],
  },
};

export function getSampleDataStorageKey(accountId) {
  return `nirantar_crm_marketing_sample_data_${accountId || "default"}`;
}

export function calculateFunnelPercentages(metrics) {
  const delivered = Number(metrics?.delivered ?? metrics?.totalDelivered ?? 0);
  if (!delivered || delivered <= 0) {
    return { delivered: 0, opened: 0, clicked: 0, ordered: 0 };
  }
  const opened = Number(metrics?.opened ?? metrics?.totalOpened ?? 0);
  const clicked = Number(metrics?.clicked ?? metrics?.totalClicked ?? 0);
  const ordered = Number(metrics?.ordered ?? metrics?.totalOrdered ?? 0);
  return {
    delivered: 100,
    opened: Math.round((opened / delivered) * 100),
    clicked: Math.round((clicked / delivered) * 100),
    ordered: Math.round((ordered / delivered) * 100),
  };
}

export function calculateKpiMetrics(campaigns = []) {
  if (!Array.isArray(campaigns) || campaigns.length === 0) {
    return {
      sent: 0, delivered: 0, bounced: 0, unsubscribed: 0, spam: 0,
      opened: 0, clicked: 0, ordered: 0,
      deliveryRate: "0.00%", bounceRate: "0.00%", unsubscribeRate: "0.00%",
      spamRate: "0.00%", openRate: "0.00%", clickRate: "0.00%",
    };
  }
  let sent = 0, delivered = 0, bounced = 0, unsubscribed = 0, spam = 0, opened = 0, clicked = 0, ordered = 0;
  for (const c of campaigns) {
    sent += Number(c.sent_count ?? c.sent ?? c.delivered ?? 0);
    delivered += Number(c.delivered_count ?? c.delivered ?? (c.sent_count ? c.sent_count - (c.bounce_count || 0) : 0));
    bounced += Number(c.bounce_count ?? c.bounced ?? 0);
    unsubscribed += Number(c.unsubscribe_count ?? c.unsubscribed ?? 0);
    spam += Number(c.spam_count ?? c.spam ?? 0);
    opened += Number(c.open_count ?? c.opened ?? 0);
    clicked += Number(c.click_count ?? c.clicked ?? 0);
    ordered += Number(c.ordered_count ?? c.ordered ?? 0);
  }
  if (delivered === 0 && sent > 0) delivered = Math.max(0, sent - bounced);
  const base = sent > 0 ? sent : delivered;
  return {
    sent, delivered, bounced, unsubscribed, spam, opened, clicked, ordered,
    deliveryRate: base > 0 ? `${((delivered / base) * 100).toFixed(2)}%` : "0.00%",
    bounceRate: base > 0 ? `${((bounced / base) * 100).toFixed(2)}%` : "0.00%",
    unsubscribeRate: delivered > 0 ? `${((unsubscribed / delivered) * 100).toFixed(2)}%` : "0.00%",
    spamRate: delivered > 0 ? `${((spam / delivered) * 100).toFixed(2)}%` : "0.00%",
    openRate: delivered > 0 ? `${((opened / delivered) * 100).toFixed(2)}%` : "0.00%",
    clickRate: delivered > 0 ? `${((clicked / delivered) * 100).toFixed(2)}%` : "0.00%",
  };
}

/**
 * When a campaign went out. Dispatch stamps `last_dispatched_at` (functions/src/marketing.js; the server reports
 * already use it); drafts fall back to their schedule / creation time. The statistics page used the creation date,
 * so a campaign created long ago but sent yesterday fell out of "Last 30 days" and the "Sent" column was wrong.
 */
export function campaignSentAt(c) {
  const x = c || {};
  return x.executionDate || x.execution_date || x.last_dispatched_at || x.sent_at || x.scheduled_at || x.created_at || x.created_date || null;
}

/**
 * Per-campaign counts and rates from the fields the server writes (sent_count, delivered_count, open_count,
 * click_count, bounce_count; older / sample rows: sent, delivered, opened, clicked). Delivered falls back to
 * sent - bounced when no delivery events came in (e.g. SendGrid without its event webhook). The sort read only
 * `delivered` / `opened` / `openRate`, which Campaign docs never have, so sorting by rate did nothing.
 */
export function campaignRowMetrics(c) {
  const x = c || {};
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const sent = n(x.sent_count ?? x.sent);
  const bounced = n(x.bounce_count ?? x.bounced);
  const reported = n(x.delivered ?? x.delivered_count);
  const delivered = reported > 0 ? reported : Math.max(0, sent - bounced);
  const opened = n(x.opened ?? x.open_count);
  const clicked = n(x.clicked ?? x.click_count);
  return {
    sent, delivered, opened, clicked,
    openRate: x.openRate !== undefined ? n(x.openRate) : delivered > 0 ? (opened / delivered) * 100 : 0,
    clickRate: x.clickRate !== undefined ? n(x.clickRate) : delivered > 0 ? (clicked / delivered) * 100 : 0,
  };
}

export function sortTopPerformingEmails(emails = [], sortBy = "open_rate", direction = "desc") {
  const sorted = [...emails];
  sorted.sort((a, b) => {
    let aVal, bVal;
    switch (sortBy) {
      case "open_rate":
      case "openRate":
        aVal = campaignRowMetrics(a).openRate;
        bVal = campaignRowMetrics(b).openRate;
        break;
      case "click_rate":
      case "clickRate":
        aVal = campaignRowMetrics(a).clickRate;
        bVal = campaignRowMetrics(b).clickRate;
        break;
      case "delivered":
        aVal = campaignRowMetrics(a).delivered;
        bVal = campaignRowMetrics(b).delivered;
        break;
      case "execution_date":
      case "executionDate":
      default:
        aVal = new Date(campaignSentAt(a) || 0).getTime();
        bVal = new Date(campaignSentAt(b) || 0).getTime();
        break;
    }
    if (isNaN(aVal)) aVal = 0;
    if (isNaN(bVal)) bVal = 0;
    return direction === "asc" ? aVal - bVal : bVal - aVal;
  });
  return sorted;
}

export function getMetricTrendSeries(metricKey = "open_rate") {
  const cleanKey = (metricKey || "").toLowerCase();
  if (SAMPLE_EMAIL_STATISTICS.trendSeries[cleanKey]) {
    return SAMPLE_EMAIL_STATISTICS.trendSeries[cleanKey];
  }
  return SAMPLE_EMAIL_STATISTICS.trendSeries.open_rate;
}

export function getHeadlineMetrics(metricKey, summaryData = SAMPLE_EMAIL_STATISTICS) {
  const cleanKey = (metricKey || "").toLowerCase();
  const delivered = summaryData?.totalDelivered ?? 24580;
  const sent = summaryData?.totalSent ?? 24978;

  switch (cleanKey) {
    case "click_rate": {
      const clicked = summaryData?.totalClicked ?? 2704;
      const rate = delivered > 0 ? `${((clicked / delivered) * 100).toFixed(2)}%` : "0.00%";
      return {
        rate,
        primaryLabel: "Total Clicked",
        primaryCount: clicked,
        secondaryLabel: "Total Delivery",
        secondaryCount: delivered,
      };
    }
    case "bounce_rate": {
      const bounced = summaryData?.totalBounced ?? 398;
      const rate = sent > 0 ? `${((bounced / sent) * 100).toFixed(2)}%` : "0.00%";
      return {
        rate,
        primaryLabel: "Total Bounced",
        primaryCount: bounced,
        secondaryLabel: "Total Sent",
        secondaryCount: sent,
      };
    }
    case "unsubscribe_rate": {
      const unsubscribed = summaryData?.totalUnsubscribed ?? 42;
      const rate = delivered > 0 ? `${((unsubscribed / delivered) * 100).toFixed(2)}%` : "0.00%";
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
      const opened = summaryData?.totalOpened ?? 9232;
      const rate = delivered > 0 ? `${((opened / delivered) * 100).toFixed(2)}%` : "0.00%";
      return {
        rate,
        primaryLabel: "Total Opened",
        primaryCount: opened,
        secondaryLabel: "Total Delivery",
        secondaryCount: delivered,
      };
    }
  }
}

export function formatTableMetric(count, rate, showNumbers) {
  if (showNumbers) {
    const safeCount = Number(count || 0);
    const safeRate = Number(rate || 0);
    return `${safeCount.toLocaleString()} (${safeRate.toFixed(1)}%)`;
  }
  const safeRate = Number(rate || 0);
  return `${safeRate.toFixed(2)}%`;
}
