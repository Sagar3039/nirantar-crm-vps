/**
 * Small chart pieces for the Forecast tab: horizontal bar rows (plain HTML, readable by screen readers as text) and
 * an inline per-widget notice. Recharts charts reuse the tooltip / tick / legend styles from the report views.
 */
import { cn } from "@/lib/utils";

export const STAGE_FALLBACK_COLORS = ["#3b82f6", "#6366f1", "#8b5cf6", "#ec4899", "#f59e0b", "#10b981", "#06b6d4", "#ef4444", "#64748b", "#14b8a6"];

export const stageColor = (stage, i) => stage?.color || STAGE_FALLBACK_COLORS[Math.abs(i) % STAGE_FALLBACK_COLORS.length];

/**
 * Bar rows: [{ key, label, primary, secondary?, pct (0-100), color?, onClick? }]. The bar is decoration; the numbers
 * are written out next to it.
 */
export function BarRows({ rows, className }) {
  return (
    <ul className={cn("flex flex-col gap-3.5", className)}>
      {rows.map((r) => (
        <li key={r.key} className="flex flex-col gap-1.5">
          <div className="flex items-baseline justify-between gap-3 text-[13px]">
            <span className="flex min-w-0 items-center gap-2">
              {r.color && <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: r.color }} />}
              <span className="truncate font-medium text-ink">{r.label}</span>
              {r.secondary && <span className="shrink-0 text-[12px] text-ink-4 tabular-nums">{r.secondary}</span>}
            </span>
            <span className="shrink-0 text-right font-medium tabular-nums text-ink">{r.primary}</span>
          </div>
          <div aria-hidden="true" className="h-1.5 w-full overflow-hidden rounded-full bg-surface-3">
            <div
              className="h-full rounded-full transition-[width] duration-300"
              style={{ width: `${Math.max(0, Math.min(100, r.pct || 0))}%`, backgroundColor: r.color || "var(--primary, #2563eb)" }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

/** A notice inside one widget (a failed read, a fallback), so a problem never blanks the whole tab. */
export function WidgetNote({ tone = "amber", children }) {
  const tones = {
    amber: "border-amber-500/25 bg-amber-500/10 text-amber-300",
    neutral: "border-line bg-surface-2 text-ink-3",
  };
  return (
    <p role={tone === "amber" ? "alert" : undefined} className={cn("rounded-lg border px-3 py-2 text-[12.5px]", tones[tone])}>
      {children}
    </p>
  );
}

/** Share of `part` in `whole` as 0-100 (0 when whole is 0); a non-zero part always shows a sliver. */
export function share(part, whole) {
  if (!whole || !part) return 0;
  return Math.max(3, Math.round((part / whole) * 100));
}
