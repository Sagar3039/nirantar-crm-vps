import * as Icons from "lucide-react";
import { cn } from "@/lib/utils";

/** Icon by name (names come from the catalogs in workflowModel.js). */
export function StepIcon({ name, className }) {
  const Icon = Icons[name] || Icons.Zap;
  return <Icon className={className} />;
}

export function Field({ label, hint, children, className }) {
  return (
    <label className={cn("block", className)}>
      {label && <span className="mb-1.5 block text-[13px] font-medium text-slate-700">{label}</span>}
      {children}
      {hint && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
    </label>
  );
}

const controlClass =
  "w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-sm placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20 disabled:bg-slate-50";

export function TextInput({ className, ...props }) {
  return <input className={cn(controlClass, className)} {...props} />;
}

export function TextArea({ className, ...props }) {
  return <textarea className={cn(controlClass, "min-h-[84px] resize-y", className)} {...props} />;
}

export function NativeSelect({ className, children, ...props }) {
  return (
    <select className={cn(controlClass, "pr-8", className)} {...props}>
      {children}
    </select>
  );
}

const STATUS_STYLES = {
  success: "bg-emerald-50 text-emerald-700 border-emerald-200",
  active: "bg-emerald-50 text-emerald-700 border-emerald-200",
  published: "bg-emerald-50 text-emerald-700 border-emerald-200",
  waiting: "bg-amber-50 text-amber-700 border-amber-200",
  running: "bg-blue-50 text-blue-700 border-blue-200",
  partial: "bg-orange-50 text-orange-700 border-orange-200",
  failed: "bg-rose-50 text-rose-700 border-rose-200",
  stopped: "bg-slate-100 text-slate-600 border-slate-200",
  skipped: "bg-slate-100 text-slate-600 border-slate-200",
  draft: "bg-slate-100 text-slate-600 border-slate-300",
};

export function StatusPill({ status, children }) {
  const key = String(status || "").toLowerCase();
  return (
    <span className={cn("inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium", STATUS_STYLES[key] || STATUS_STYLES.draft)}>
      {children || key.replace(/^./, (c) => c.toUpperCase())}
    </span>
  );
}

export function formatDateTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}
