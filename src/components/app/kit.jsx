/**
 * Inasuitcase app kit: the one page system every screen is built from.
 * Linear-style dark: canvas ground, surface-1 panels with hairlines, one blue accent, one heading scale.
 * Rules (see DESIGN-SYSTEM.md): one page header per screen, one tab style, stat cards without coloured
 * icon tiles, panels at most two boxes deep, empty states that say what to do next.
 */
import { forwardRef, useId, cloneElement, isValidElement } from "react";
import { Link } from "react-router-dom";
import { Search, X, ChevronDown, ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Trans, useTranslation } from "@/i18n/react";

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
    <nav role="tablist" className={cn("no-scrollbar flex items-center gap-1 overflow-x-auto overflow-y-hidden border-b border-line -mb-px", className)}>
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
    <div role="radiogroup" aria-label={ariaLabel} className={cn("no-scrollbar inline-flex h-8 max-w-full items-center gap-0.5 overflow-x-auto rounded-lg border border-line bg-surface-1 p-0.5", className)}>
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
              "h-full shrink-0 whitespace-nowrap rounded-md px-2.5 text-[12.5px] font-medium transition-colors",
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
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-5 pt-4 pb-3">
          <div className="min-w-0 flex-1 basis-48">
            {title && <h2 className="text-[14px] font-semibold text-ink">{title}</h2>}
            {description && <p className="mt-0.5 text-[12.5px] text-ink-3">{description}</p>}
          </div>
          {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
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

/* ------------------------------------------------------------------ forms + lists ------------------------------------------------------------------ */

/** Shared look for raw <input>/<select>/<textarea> when the ui primitives don't fit. */
export const fieldClass =
  "w-full rounded-lg border border-line-2 bg-surface-1 px-3 text-[13.5px] text-ink placeholder:text-ink-4 transition-[border-color,box-shadow] hover:border-line-3 focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25 disabled:cursor-not-allowed disabled:opacity-50";

/** Search box: icon, clear button, 32px (sm) or 36px (md). onChange receives the string value. */
export const SearchInput = forwardRef(function SearchInput(
  { value, onChange, placeholder: placeholderProp, className, size = "sm", "aria-label": ariaLabel, ...props },
  ref
) {
  const { t } = useTranslation("common");
  const placeholder = placeholderProp ?? t("search.placeholder");
  const h = size === "md" ? "h-9" : "h-8";
  return (
    <div className={cn("relative min-w-[180px]", className)}>
      <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-4" />
      <input
        ref={ref}
        type="search"
        value={value}
        onChange={(e) => onChange?.(e.target.value, e)}
        placeholder={placeholder}
        aria-label={ariaLabel || placeholder.replace(/…$/, "")}
        autoComplete="off"
        spellCheck={false}
        className={cn(fieldClass, h, "pl-8 pr-7 [&::-webkit-search-cancel-button]:hidden")}
        {...props}
      />
      {value ? (
        <button
          type="button"
          aria-label={t("search.clear")}
          onClick={() => onChange?.("", null)}
          className="absolute right-1.5 top-1/2 grid h-5 w-5 -translate-y-1/2 place-items-center rounded text-ink-4 hover:bg-surface-3 hover:text-ink"
        >
          <X aria-hidden="true" className="h-3 w-3" />
        </button>
      ) : null}
    </div>
  );
});

/**
 * Labelled form field. Pass one control as the child; it receives id / aria wiring automatically.
 *   <Field label="Email" hint="We never share it" error={err}><Input type="email" /></Field>
 * layout="row" puts label + hint on the left and the control on the right (settings pages).
 */
export function Field({ label, hint, error, required, children, className, layout = "stack", id: idProp }) {
  const auto = useId();
  const id = idProp || children?.props?.id || `f-${auto}`;
  const hintId = hint ? `${id}-hint` : undefined;
  const errId = error ? `${id}-err` : undefined;
  const control = isValidElement(children)
    ? cloneElement(children, {
        id,
        "aria-invalid": error ? true : children.props["aria-invalid"],
        "aria-describedby": [children.props["aria-describedby"], hintId, errId].filter(Boolean).join(" ") || undefined,
      })
    : children;
  const labelEl = label ? (
    <label htmlFor={id} className="block text-[12.5px] font-medium text-ink-2">
      {label}
      {required ? <span aria-hidden="true" className="ml-0.5 text-red-400">*</span> : null}
    </label>
  ) : null;
  const hintEl = hint ? <p id={hintId} className="text-[12px] text-ink-3">{hint}</p> : null;
  const errEl = error ? <p id={errId} role="alert" className="text-[12px] text-red-400">{error}</p> : null;
  if (layout === "row") {
    return (
      <div className={cn("grid gap-3 py-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)] sm:gap-6", className)}>
        <div className="space-y-0.5">{labelEl}{hintEl}</div>
        <div className="space-y-1.5">{control}{errEl}</div>
      </div>
    );
  }
  return (
    <div className={cn("space-y-1.5", className)}>
      {labelEl}
      {control}
      {hintEl}
      {errEl}
    </div>
  );
}

/** Native <select> styled like Input (keeps plain onChange events). */
export const NativeSelect = forwardRef(function NativeSelect({ className, children, size = "md", ...props }, ref) {
  return (
    <div className={cn("relative", className)}>
      <select ref={ref} className={cn(fieldClass, size === "sm" ? "h-8" : "h-9", "appearance-none pr-8")} {...props}>
        {children}
      </select>
      <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-4" />
    </div>
  );
});

/** List footer: "Showing x–y of N", rows per page, prev / next. page is 1-based. */
export function Pagination({ page, pageSize, total, onPageChange, onPageSizeChange, pageSizes = [10, 20, 50, 100], className }) {
  const { t } = useTranslation("common");
  const pages = Math.max(1, Math.ceil((total || 0) / (pageSize || 1)));
  const from = total ? (page - 1) * pageSize + 1 : 0;
  const to = Math.min(total || 0, page * pageSize);
  return (
    <div className={cn("flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-2.5 text-[12.5px] text-ink-3", className)}>
      <p className="tabular-nums">
        <Trans t={t} i18nKey="pagination.showing" values={{ from, to, total: total || 0 }} components={{ n: <span className="text-ink-2" /> }} />
      </p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {onPageSizeChange ? (
          <label className="flex items-center gap-2 whitespace-nowrap">
            {t("pagination.rows_per_page")}
            <NativeSelect size="sm" className="w-[72px]" value={pageSize} onChange={(e) => onPageSizeChange(Number(e.target.value))}>
              {pageSizes.map((n) => <option key={n} value={n}>{n}</option>)}
            </NativeSelect>
          </label>
        ) : null}
        <span className="whitespace-nowrap tabular-nums">{t("pagination.page_of", { page, pages })}</span>
        <div className="flex items-center gap-1">
          <Button variant="outline" size="icon" className="h-8 w-8" aria-label={t("pagination.previous_page_short")} disabled={page <= 1} onClick={() => onPageChange?.(page - 1)}>
            <ChevronLeft aria-hidden="true" />
          </Button>
          <Button variant="outline" size="icon" className="h-8 w-8" aria-label={t("pagination.next_page_short")} disabled={page >= pages} onClick={() => onPageChange?.(page + 1)}>
            <ChevronRight aria-hidden="true" />
          </Button>
        </div>
      </div>
    </div>
  );
}

/**
 * Standard dialog shell: title, optional description, scrollable body, footer with Cancel + primary action.
 * With onSubmit the body is a <form> and the primary button submits it (Enter works).
 */
export function FormDialog({
  open, onOpenChange, title, description, children, onSubmit, submitText, submitting = false,
  submitDisabled = false, cancelText, footerStart, danger = false, size = "md", hideFooter = false, className,
}) {
  const { t } = useTranslation("common");
  const width = size === "sm" ? "max-w-md" : size === "lg" ? "max-w-2xl" : size === "xl" ? "max-w-4xl" : "max-w-lg";
  const Body = onSubmit ? "form" : "div";
  const formProps = onSubmit
    ? {
        onSubmit: (e) => {
          e.preventDefault();
          // The dialog is portalled, but React synthetic events bubble through the React tree:
          // without this, a FormDialog opened from inside another <form> also submits the outer form.
          e.stopPropagation();
          if (!submitting && !submitDisabled) onSubmit(e);
        },
      }
    : {};
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={cn("flex max-h-[88vh] flex-col gap-0 p-0", width, className)}>
        <Body className="flex min-h-0 flex-1 flex-col" {...formProps}>
          <div className="border-b border-line px-5 py-4 pr-12">
            <DialogTitle className="text-[15px] font-semibold text-ink">{title}</DialogTitle>
            {description ? (
              <DialogDescription className="mt-0.5 text-[12.5px] text-ink-3">{description}</DialogDescription>
            ) : (
              <DialogDescription className="sr-only">{title}</DialogDescription>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
          {hideFooter ? null : (
            <div className="flex items-center gap-2 border-t border-line px-5 py-3">
              <div className="mr-auto flex items-center gap-2">{footerStart}</div>
              <Button type="button" variant="outline" onClick={() => onOpenChange?.(false)}>{cancelText ?? t("actions.cancel")}</Button>
              {onSubmit ? (
                <Button type="submit" disabled={submitting || submitDisabled} variant={danger ? "destructive" : "default"}>
                  {submitting ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
                  {submitText ?? t("actions.save")}
                </Button>
              ) : null}
            </div>
          )}
        </Body>
      </DialogContent>
    </Dialog>
  );
}
