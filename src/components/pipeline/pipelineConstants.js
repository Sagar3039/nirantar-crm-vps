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

export const DEFAULT_PIPELINE_STAGES = [
  { id: "stage-lead-in", name: "Lead In", order: 0, color: "#3b82f6" },
  { id: "stage-contacted", name: "Contacted", order: 1, color: "#6366f1" },
  { id: "stage-meeting", name: "Meeting Scheduled", order: 2, color: "#8b5cf6" },
  { id: "stage-proposal", name: "Proposal Sent", order: 3, color: "#f59e0b" },
  { id: "stage-negotiation", name: "Negotiation", order: 4, color: "#ec4899" },
  { id: "stage-closed-won", name: "Closed Won", order: 5, color: "#10b981" }
];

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
    badgeClass: "bg-blue-500/10 text-blue-500 border-blue-500/20 dark:bg-blue-950/40 dark:text-blue-400 dark:border-blue-800",
    dotClass: "bg-blue-500"
  },
  won: {
    label: "Won",
    badgeClass: "bg-emerald-500/10 text-emerald-600 border-emerald-500/20 dark:bg-emerald-950/40 dark:text-emerald-400 dark:border-emerald-800",
    dotClass: "bg-emerald-500"
  },
  lost: {
    label: "Lost",
    badgeClass: "bg-rose-500/10 text-rose-600 border-rose-500/20 dark:bg-rose-950/40 dark:text-rose-400 dark:border-rose-800",
    dotClass: "bg-rose-500"
  },
  abandoned: {
    label: "Abandoned",
    badgeClass: "bg-slate-500/10 text-slate-600 border-slate-500/20 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700",
    dotClass: "bg-slate-500"
  }
};

export function formatCurrency(amount) {
  const num = Number(amount) || 0;
  return `$${num.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
}

export function getInitials(name) {
  if (!name) return "??";
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function getAvatarBgColor(str) {
  if (!str) return "bg-slate-600";
  const colors = [
    "bg-blue-600",
    "bg-indigo-600",
    "bg-purple-600",
    "bg-pink-600",
    "bg-rose-600",
    "bg-amber-600",
    "bg-emerald-600",
    "bg-teal-600",
    "bg-cyan-600"
  ];
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = str.charCodeAt(i) + ((hash << 5) - hash);
  }
  const index = Math.abs(hash) % colors.length;
  return colors[index];
}
