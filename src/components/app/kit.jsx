/**
 * Nirantar app kit: the one page system every screen is built from.
 * Linear-style dark: canvas ground, surface-1 panels with hairlines, one blue accent, one heading scale.
 * Rules (see DESIGN-SYSTEM.md): one page header per screen, one tab style, stat cards without coloured
 * icon tiles, panels at most two boxes deep, empty states that say what to do next.
 */
import { Link } from "react-router-dom";
import { cn } from "@/lib/utils";

/** Page container: same edges and rhythm on every screen. */
export function Page({ children, className, width = "wide" }) {
  return (
    <div
      className={cn(
        "mx-auto w-full px-5 py-6 lg:px-8 lg:py-8 flex flex-col gap-6",
        width === "narrow" ? "max-w-[880px]" : width === "full" ? "max-w-none" : "max-w-[1360px]",
        className
      )}
    >
      {children}
    </div>
  );
}

/** The single page heading. `children` renders under it (usually <PageTabs>). */
export function PageHeader({ title, description, actions, eyebrow, children, className, as: Heading = "h1" }) {
  return (
    <header className={cn("flex flex-col gap-4", className)}>
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          {eyebrow && <p className="eyebrow mb-1.5">{eyebrow}</p>}
          <Heading className={Heading === "h1" ? "text-[22px] leading-7 font-semibold tracking-[-0.02em] text-ink" : "text-[17px] leading-6 font-semibold tracking-[-0.01em] text-ink"}>{title}</Heading>
          {description && <p className="mt-1 text-[13px] leading-5 text-ink-3 max-w-[64ch]">{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children}
    </header>
  );
}

/**
 * The single tab style: underline tabs on a hairline. items: [{ key, label, count?, to? }].
 * With `to` the tab is a <Link> (deep-linkable); otherwise a button calling onChange(key).
 */
export function PageTabs({ items, value, onChange, className, size = "md" }) {
  return (
    <nav role="tablist" className={cn("flex items-center gap-1 overflow-x-auto border-b border-line -mb-px", className)}>
      {items.map((t) => {
        const active = t.key === value;
        const cls = cn(
          "relative inline-flex items-center gap-1.5 whitespace-nowrap px-2.5 font-medium transition-colors",
          size === "sm" ? "h-9 text-[13px]" : "h-10 text-[13.5px]",
          active ? "text-ink" : "text-ink-3 hover:text-ink-2",
          "after:absolute after:inset-x-2 after:-bottom-px after:h-[2px] after:rounded-full",
          active ? "after:bg-primary" : "after:bg-transparent"
        );
        const inner = (
          <>
            {t.icon && <t.icon aria-hidden="true" className="w-3.5 h-3.5" />}
            {t.label}
            {t.count != null && (
              <span className={cn("rounded-full px-1.5 text-[11px] leading-4 tabular-nums", active ? "bg-primary/20 text-blue-300" : "bg-surface-3 text-ink-3")}>
                {t.count}
              </span>
            )}
          </>
        );
        return t.to ? (
          <Link key={t.key} to={t.to} role="tab" aria-selected={active} className={cls}>{inner}</Link>
        ) : (
          <button key={t.key} type="button" role="tab" aria-selected={active} onClick={() => onChange?.(t.key)} className={cls}>
            {inner}
          </button>
        );
      })}
    </nav>
  );
}

/** Segmented control for small view switches (range pickers, list/board). */
export function Segmented({ items, value, onChange, className, "aria-label": ariaLabel }) {
  return (
    <div role="radiogroup" aria-label={ariaLabel} className={cn("inline-flex h-8 items-center gap-0.5 rounded-lg border border-line bg-surface-1 p-0.5", className)}>
      {items.map((it) => {
        const key = typeof it === "string" ? it : it.key;
        const label = typeof it === "string" ? it : it.label;
        const active = key === value;
        return (
          <button
            key={key}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange?.(key)}
            className={cn(
              "h-full rounded-md px-2.5 text-[12.5px] font-medium transition-colors",
              active ? "bg-surface-4 text-ink" : "text-ink-3 hover:text-ink"
            )}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}

/** A lifted panel with an optional header row. Use for every boxed region. */
export function Section({ title, description, actions, children, className, bodyClassName, flush = false }) {
  return (
    <section className={cn("panel", className)}>
      {(title || actions) && (
        <div className="flex items-start justify-between gap-4 px-5 pt-4 pb-3">
          <div className="min-w-0">
            {title && <h2 className="text-[14px] font-semibold text-ink">{title}</h2>}
            {description && <p className="mt-0.5 text-[12.5px] text-ink-3">{description}</p>}
          </div>
          {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        </div>
      )}
      <div className={cn(flush ? "" : "px-5 pb-5", !title && !actions && !flush && "pt-5", bodyClassName)}>{children}</div>
    </section>
  );
}

/** KPI tile. Neutral icon, big tabular number, optional hint/trend. Pass `to` to make it a link. */
export function StatCard({ label, value, hint, trend, icon: Icon, to, className }) {
  const body = (
    <>
      <div className="flex items-center justify-between gap-3">
        <p className="text-[12.5px] font-medium text-ink-3">{label}</p>
        {Icon && <Icon aria-hidden="true" className="w-4 h-4 text-ink-4" />}
      </div>
      <p className="stat-value mt-2 text-[26px] leading-8 font-semibold tracking-[-0.02em] text-ink">{value}</p>
      {(hint || trend) && (
        <p className="mt-1 text-[12px] text-ink-3 truncate">
          {trend && (
            <span className={cn("mr-1.5 font-medium", trend.dir === "down" ? "text-red-400" : trend.dir === "flat" ? "text-ink-3" : "text-emerald-400")}>
              {trend.text}
            </span>
          )}
          {hint}
        </p>
      )}
    </>
  );
  const cls = cn("panel block p-4", to && "panel-hover", className);
  return to ? <Link to={to} className={cls}>{body}</Link> : <div className={cls}>{body}</div>;
}

export function StatGrid({ children, className }) {
  return <div className={cn("grid grid-cols-2 gap-3 lg:grid-cols-4", className)}>{children}</div>;
}

/** Empty state: icon, one line saying what is missing, one line saying what to do, one action. */
export function EmptyState({ icon: Icon, title, body, action, className, compact = false }) {
  return (
    <div className={cn("flex flex-col items-center justify-center text-center", compact ? "py-8" : "py-14", className)}>
      {Icon && (
        <div className="mb-3 grid h-10 w-10 place-items-center rounded-lg border border-line bg-surface-2">
          <Icon aria-hidden="true" className="w-[18px] h-[18px] text-ink-3" />
        </div>
      )}
      <p className="text-[14px] font-semibold text-ink">{title}</p>
      {body && <p className="mt-1 max-w-[46ch] text-[13px] text-ink-3">{body}</p>}
      {action && <div className="mt-4 flex items-center gap-2">{action}</div>}
    </div>
  );
}

/** Status pill. tone: neutral | blue | green | amber | red */
export function StatusPill({ tone = "neutral", children, dot = true, className }) {
  const tones = {
    neutral: "border-line-2 bg-surface-3 text-ink-2",
    blue: "border-primary/30 bg-primary/10 text-blue-300",
    green: "border-emerald-500/25 bg-emerald-500/10 text-emerald-300",
    amber: "border-amber-500/25 bg-amber-500/10 text-amber-300",
    red: "border-red-500/25 bg-red-500/10 text-red-300",
  };
  const dots = { neutral: "bg-ink-3", blue: "bg-blue-400", green: "bg-emerald-400", amber: "bg-amber-400", red: "bg-red-400" };
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11.5px] font-medium leading-4", tones[tone], className)}>
      {dot && <span aria-hidden="true" className={cn("h-1.5 w-1.5 rounded-full", dots[tone])} />}
      {children}
    </span>
  );
}

/** Toolbar row above lists: search left, filters/actions right. */
export function Toolbar({ children, className }) {
  return <div className={cn("flex flex-wrap items-center gap-2", className)}>{children}</div>;
}
