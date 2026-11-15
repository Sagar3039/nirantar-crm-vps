export const STAGE_COLOR_PALETTE = [
  { name: "Blue", value: "#3b82f6" },
  { name: "Indigo", value: "#6366f1" },
  { name: "Purple", value: "#8b5cf6" },
  { name: "Pink", value: "#ec4899" },
  { name: "Amber", value: "#f59e0b" },
  { name: "Emerald", value: "#10b981" },
  { name: "Cyan", value: "#06b6d4" },
  { name: "Red", value: "#ef4444" },
  { name: "Slate", value: "#64748b" },
  { name: "Teal", value: "#14b8a6" },
  { name: "Orange", value: "#f97316" },
  { name: "Violet", value: "#7c3aed" }
];

export const COLD_OPPORTUNITIES_STAGES = [
  { id: "cold-new-lead", name: "New Lead", order: 0, color: "#3b82f6" },
  { id: "cold-contacted", name: "Contacted", order: 1, color: "#6366f1" },
  { id: "cold-proposal", name: "Proposal Sent", order: 2, color: "#f59e0b" },
  { id: "cold-closed", name: "Closed", order: 3, color: "#10b981" }
];

export const HOT_OPPORTUNITIES_STAGES = [
  { id: "hot-lead-in", name: "Lead In", order: 0, color: "#3b82f6" },
  { id: "hot-contacted", name: "Contacted", order: 1, color: "#6366f1" },
  { id: "hot-meeting", name: "Meeting Scheduled", order: 2, color: "#8b5cf6" },
  { id: "hot-proposal", name: "Proposal Sent", order: 3, color: "#f59e0b" },
  { id: "hot-negotiation", name: "Negotiation", order: 4, color: "#ec4899" },
  { id: "hot-closed-won", name: "Closed Won", order: 5, color: "#10b981" }
];

export const WARM_OPPORTUNITIES_STAGES = [
  { id: "warm-lead-in", name: "Lead In", order: 0, color: "#3b82f6" },
  { id: "warm-contacted", name: "Contacted", order: 1, color: "#6366f1" },
  { id: "warm-followup", name: "Follow Up", order: 2, color: "#8b5cf6" },
  { id: "warm-proposal", name: "Proposal Sent", order: 3, color: "#f59e0b" },
  { id: "warm-closed", name: "Closed", order: 4, color: "#10b981" }
];

export const DEFAULT_PIPELINE_STAGES = COLD_OPPORTUNITIES_STAGES;

export const DEFAULT_ONBOARDING_STAGES = [
  { id: "ob-contract", name: "Contract Signed", order: 0, color: "#3b82f6" },
  { id: "ob-kickoff", name: "Kickoff Call", order: 1, color: "#6366f1" },
  { id: "ob-assets", name: "Asset Gathering", order: 2, color: "#f59e0b" },
  { id: "ob-implementation", name: "Implementation", order: 3, color: "#8b5cf6" },
  { id: "ob-launched", name: "Live & Launched", order: 4, color: "#10b981" }
];

export const STATUS_CONFIG = {
  open: {
    label: "Open",
    tone: "blue",
    badgeClass: "bg-primary/10 text-blue-300 border-primary/30",
    dotClass: "bg-blue-400"
  },
  won: {
    label: "Won",
    tone: "green",
    badgeClass: "bg-emerald-500/10 text-emerald-300 border-emerald-500/25",
    dotClass: "bg-emerald-400"
  },
  lost: {
    label: "Lost",
    tone: "red",
    badgeClass: "bg-red-500/10 text-red-300 border-red-500/25",
    dotClass: "bg-red-400"
  },
  abandoned: {
    label: "Abandoned",
    tone: "neutral",
    badgeClass: "bg-surface-3 text-ink-2 border-line-2",
    dotClass: "bg-ink-3"
  }
};

export const DEFAULT_CARD_FIELDS = {
  showContact: true,
  showCompany: true,
  showValue: true,
  showPhone: true,
  showProbability: true,
  showTags: true,
  showCloseDate: true,
  showOwner: true
};

// GoHighLevel Card Customization Definitions (Matches Screenshots 1, 2, 3)
export const FIELD_DEFINITIONS = {
  // Enabled by default (Screenshot 1)
  opportunity_name: {
    id: "opportunity_name",
    label: "Opportunity name",
    group: "core",
    locked: true,
    sample: "Opportunity name"
  },
  smart_tags: {
    id: "smart_tags",
    label: "Smart tags",
    group: "core",
    isNew: true,
    hasCreateLink: true,
    sample: "Stale"
  },
  opportunity_owner: {
    id: "opportunity_owner",
    label: "Opportunity owner",
    group: "core",
    sample: "John Doe"
  },
  business_name: {
    id: "business_name",
    label: "Business name",
    group: "core",
    sample: "Tech Innovators Inc."
  },
  source: {
    id: "source",
    label: "Source",
    group: "core",
    sample: "Referral"
  },
  value: {
    id: "value",
    label: "Value",
    group: "core",
    sample: "$50,000.00"
  },
  lost_reason: {
    id: "lost_reason",
    label: "Lost reason",
    group: "core",
    sample: "Budget Constraints"
  },

  // Accordion 1: Other details (Screenshots 2 & 3)
  created_on: {
    id: "created_on",
    label: "Created on (EDT)",
    group: "other",
    sample: "Oct 24, 2026, 10:30 AM"
  },
  updated_on: {
    id: "updated_on",
    label: "Updated on (EDT)",
    group: "other",
    sample: "Oct 28, 2026, 04:15 PM"
  },
  last_status_change: {
    id: "last_status_change",
    label: "Last status change date (EDT)",
    group: "other",
    sample: "Oct 27, 2026"
  },
  last_stage_change: {
    id: "last_stage_change",
    label: "Last stage change date (EDT)",
    group: "other",
    sample: "Oct 26, 2026"
  },
  days_since_stage_change: {
    id: "days_since_stage_change",
    label: "Days since last stage change (EDT)",
    group: "other",
    sample: "3 days"
  },
  days_since_status_change: {
    id: "days_since_status_change",
    label: "Days since last status change (EDT)",
    group: "other",
    sample: "2 days"
  },
  days_since_update: {
    id: "days_since_update",
    label: "Days since last update (EDT)",
    group: "other",
    sample: "1 day"
  },

  // Accordion 2: Primary contact details (Screenshots 2 & 3)
  contact: {
    id: "contact",
    label: "Contact",
    group: "contact",
    sample: "Jane Smith"
  },
  next_task_due: {
    id: "next_task_due",
    label: "Next task due date (EDT)",
    group: "contact",
    sample: "Nov 2, 2026"
  },
  days_until_next_task: {
    id: "days_until_next_task",
    label: "Days until next task (EDT)",
    group: "contact",
    sample: "4 days"
  },
  engagement_score: {
    id: "engagement_score",
    label: "Engagement score",
    group: "contact",
    sample: "85"
  },
  days_until_next_appointment: {
    id: "days_until_next_appointment",
    label: "Days until next appointment (EDT)",
    group: "contact",
    sample: "5 days"
  },
  contact_email: {
    id: "contact_email",
    label: "Contact's email",
    group: "contact",
    sample: "jane@innovators.com"
  },
  contact_phone: {
    id: "contact_phone",
    label: "Contact's phone",
    group: "contact",
    sample: "+1 (555) 234-5678"
  },

  // Accordion 3: Associations (Screenshots 2 & 3)
  additional_contacts: {
    id: "additional_contacts",
    label: "Additional Contacts (Associated Contacts)",
    group: "associations",
    sample: "2 Contacts"
  },
  primary_company: {
    id: "primary_company",
    label: "Primary Company (Associated Companies)",
    group: "associations",
    sample: "Tech Innovators Inc."
  },

  // Accordion 4: Opportunity details (Screenshots 2 & 3)
  pipeline: {
    id: "pipeline",
    label: "Pipeline",
    group: "opportunity",
    sample: "Cold Opportunities"
  },
  stage: {
    id: "stage",
    label: "Stage",
    group: "opportunity",
    sample: "Proposal Sent"
  },
  status: {
    id: "status",
    label: "Status",
    group: "opportunity",
    sample: "Open"
  },
  expected_close_date: {
    id: "expected_close_date",
    label: "Expected Close Date",
    group: "opportunity",
    sample: "Nov 30, 2026"
  },
  forecast_probability: {
    id: "forecast_probability",
    label: "Forecast Probability",
    group: "opportunity",
    sample: "75%"
  },
  forecast_slippage_count: {
    id: "forecast_slippage_count",
    label: "Forecast Slippage Count",
    group: "opportunity",
    sample: "0"
  },
  forecast_slippage_days: {
    id: "forecast_slippage_days",
    label: "Forecast Slippage (Days)",
    group: "opportunity",
    sample: "0 days"
  }
};

export const ADD_FIELD_GROUPS = [
  {
    id: "other",
    title: "Other details",
    fieldKeys: [
      "created_on",
      "updated_on",
      "last_status_change",
      "last_stage_change",
      "days_since_stage_change",
      "days_since_status_change",
      "days_since_update"
    ]
  },
  {
    id: "contact",
    title: "Primary contact details",
    fieldKeys: [
      "contact",
      "next_task_due",
      "days_until_next_task",
      "engagement_score",
      "days_until_next_appointment",
      "contact_email",
      "contact_phone"
    ]
  },
  {
    id: "associations",
    title: "Associations",
    fieldKeys: [
      "additional_contacts",
      "primary_company"
    ]
  },
  {
    id: "opportunity",
    title: "Opportunity details",
    fieldKeys: [
      "pipeline",
      "stage",
      "status",
      "expected_close_date",
      "forecast_probability",
      "forecast_slippage_count",
      "forecast_slippage_days"
    ]
  }
];

export const DEFAULT_ENABLED_FIELDS = [
  "opportunity_name",
  "smart_tags",
  "opportunity_owner",
  "business_name",
  "source",
  "value",
  "lost_reason"
];

export const DEFAULT_QUICK_ACTIONS = {
  call: true,
  chat: true,
  tags: true,
  notes: true,
  tasks: true,
  appointment: true
};

export const DEFAULT_CUSTOMIZE_CARD_CONFIG = {
  layout: "default", // 'default' | 'compact' | 'unlabeled'
  enabledFields: [...DEFAULT_ENABLED_FIELDS],
  maxFields: 8,
  quickActions: { ...DEFAULT_QUICK_ACTIONS }
};

export function migrateOldCardFields(oldFields) {
  if (!oldFields || typeof oldFields !== "object") {
    return DEFAULT_CUSTOMIZE_CARD_CONFIG;
  }
  if (Array.isArray(oldFields.enabledFields)) {
    return {
      ...DEFAULT_CUSTOMIZE_CARD_CONFIG,
      ...oldFields
    };
  }

  const enabled = ["opportunity_name"];
  if (oldFields.showTags) enabled.push("smart_tags");
  if (oldFields.showOwner) enabled.push("opportunity_owner");
  if (oldFields.showCompany) enabled.push("business_name");
  enabled.push("source");
  if (oldFields.showValue) enabled.push("value");
  enabled.push("lost_reason");
  if (oldFields.showContact && !enabled.includes("contact")) enabled.push("contact");
  if (oldFields.showCloseDate && !enabled.includes("expected_close_date")) enabled.push("expected_close_date");
  if (oldFields.showProbability && !enabled.includes("forecast_probability")) enabled.push("forecast_probability");

  return {
    layout: "default",
    enabledFields: enabled,
    maxFields: 8,
    quickActions: {
      ...DEFAULT_QUICK_ACTIONS,
      call: Boolean(oldFields.showPhone !== false)
    }
  };
}

export function formatCurrency(amount) {
  const num = Number(amount) || 0;
  if (num % 1 === 0) {
    return `$${num.toLocaleString()}`;
  }
  return `$${num.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatCompactCurrency(amount) {
  const num = Number(amount) || 0;
  return `$${num.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
}

export function getInitials(name) {
  if (!name) return "??";
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/** Neutral avatar ground (no rainbow avatars in the app). Kept as a function for existing callers. */
export function getAvatarBgColor() {
  return "bg-surface-4";
}

/* ── Deal ↔ stage resolution ─────────────────────────────────────────────────────────────────
 * Deals store `stage_id` (stable across renames) plus `stage` (the name, kept for older readers,
 * exports, the public API and automations). Older deals only have the name, so reads resolve by
 * id first and fall back to the name.
 */

const stageNameOf = (s) => (typeof s === "string" ? s : s?.name || "");

/** The stage object (or name, for string stage lists) a deal is in, or null when it matches none. */
export function findDealStage(deal, stages) {
  if (!deal || !Array.isArray(stages) || stages.length === 0) return null;
  if (deal.stage_id) {
    const byId = stages.find((s) => s && typeof s === "object" && s.id && String(s.id) === String(deal.stage_id));
    if (byId) return byId;
  }
  const name = deal.stage || deal.stage_name;
  if (!name) return null;
  const want = String(name).trim().toLowerCase();
  return stages.find((s) => stageNameOf(s) === name)
    || stages.find((s) => stageNameOf(s).trim().toLowerCase() === want)
    || null;
}

/** Display name of a deal's stage: the current stage name when resolvable, else the stored name. */
export function dealStageName(deal, stages) {
  const st = findDealStage(deal, stages);
  return st ? stageNameOf(st) : (deal?.stage || deal?.stage_name || "");
}

/** Fields to write for a deal placed in `stageOrName` (an object from `stages`, or a name). */
export function stageWriteFields(stageOrName, stages = []) {
  const st = typeof stageOrName === "object" && stageOrName
    ? stageOrName
    : (Array.isArray(stages) ? stages.find((s) => stageNameOf(s) === stageOrName) : null) || null;
  const name = st ? stageNameOf(st) : String(stageOrName || "");
  const id = st && typeof st === "object" && st.id ? String(st.id) : null;
  return { stage: name, stage_id: id };
}
