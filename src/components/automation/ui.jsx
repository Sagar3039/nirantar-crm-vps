import { STEP_ICONS, FALLBACK_STEP_ICON } from "./stepIcons";
import { cn } from "@/lib/utils";
import { SingleTagInput } from "@/components/common/TagSuggestInput";
import { StatusPill as KitStatusPill } from "@/components/app/kit";

/** Icon by name (names come from the catalogs in workflowModel.js). */
export function StepIcon({ name, className }) {
  const Icon = STEP_ICONS[name] || FALLBACK_STEP_ICON;
  return <Icon className={className} />;
}

export function Field({ label, hint, children, className }) {
  return (
    <label className={cn("block", className)}>
      {label && <span className="mb-1.5 block text-[13px] font-medium text-ink-2">{label}</span>}
      {children}
      {hint && <span className="mt-1 block text-xs text-ink-3">{hint}</span>}
    </label>
  );
}

const controlClass =
  "w-full rounded-lg border border-line-2 bg-surface-1 px-3 py-2 text-[13.5px] text-ink placeholder:text-ink-4 transition-colors hover:border-line-3 focus:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 disabled:bg-surface-2 disabled:text-ink-3";

export function TextInput({ className, ...props }) {
  return <input className={cn(controlClass, className)} {...props} />;
}

/**
 * One tag (Add / Remove tag steps, the Tag added trigger, Wait for tag): the sub-account's tags starting with what is
 * typed are listed to pick from (TagSuggestInput); an existing tag typed in another case is saved as it is spelled.
 */
export function TagField(props) {
  return <SingleTagInput as={TextInput} {...props} />;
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

const STATUS_TONES = {
  success: "green",
  active: "green",
  published: "green",
  waiting: "amber",
  running: "blue",
  partial: "amber",
  failed: "red",
  stopped: "neutral",
  skipped: "neutral",
  draft: "neutral",
};

/** Run / workflow status, rendered with the kit pill so every status chip in the app looks the same. */
export function StatusPill({ status, children }) {
  const key = String(status || "").toLowerCase();
  return <KitStatusPill tone={STATUS_TONES[key] || "neutral"}>{children || key.replace(/^./, (c) => c.toUpperCase())}</KitStatusPill>;
}

export function formatDateTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}
