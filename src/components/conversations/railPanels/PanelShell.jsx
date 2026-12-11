/**
 * The body every right-rail panel shares (GHL parity: one panel per rail icon). The rail shell (Conversations and the
 * contact page) draws the panel's title and close button; this draws the rest: a row with the count ("3 items"),
 * Refresh and Add, optional search, then loading / error / empty / the list and "Show more". Works from about 320 px
 * wide (rows wrap) to full width. `title` only names the region for screen readers.
 *
 *   <PanelShell title={t("rail.notes.title")} count={n} onAdd={...} addLabel={...}
 *     search={q} onSearch={setQ} searchPlaceholder={...} loading={..} error={..} onRetry={..}
 *     empty={!rows.length && <PanelEmpty icon={StickyNote} title=... body=... />} more={hasMore && loadMore}>
 *     {rows}
 *   </PanelShell>
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Plus, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SearchInput } from "@/components/app/kit";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { subscribeAccount } from "@/lib/contactsApi";
import { useTranslation } from "@/i18n/react";

export function PanelShell({
  title, count = null, onAdd, addMenu = null, addLabel, addDisabled = false, onRefresh, search, onSearch, searchPlaceholder,
  loading = false, error = "", onRetry, empty = null, more = null, loadingMore = false, toolbar = null, children, className,
  heading = null, testId, addTestId,
}) {
  const { t } = useTranslation("conversations");
  return (
    <section aria-label={title} data-testid={testId} className={cn("flex h-full min-h-0 flex-col bg-surface-1", className)}>
      {(heading || count != null || onRefresh || onAdd || addMenu) && (
        <div className="flex items-center gap-2 px-3 pt-2.5">
          {heading ? (
            <h3 className="min-w-0 flex-1 truncate text-[12.5px] font-semibold text-ink-2">
              {heading}{count != null && <span className="ml-1 font-normal tabular-nums text-ink-3">({count})</span>}
            </h3>
          ) : (
            <p className="min-w-0 flex-1 truncate text-[12px] tabular-nums text-ink-3" aria-live="polite">{count != null ? t("rail.common.count", { count }) : ""}</p>
          )}
          {onRefresh && (
            <Button type="button" variant="ghost" size="icon" className="h-7 w-7" aria-label={t("rail.common.refresh")} title={t("rail.common.refresh")} onClick={onRefresh}>
              <RefreshCw aria-hidden="true" className="!size-3.5" />
            </Button>
          )}
          {addMenu && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-[12px]" disabled={addDisabled} data-testid={addTestId}>
                  <Plus aria-hidden="true" className="!size-3.5" /> {addLabel || t("rail.common.add")}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {addMenu.map((m) => <DropdownMenuItem key={m.label} onSelect={m.onSelect}>{m.label}</DropdownMenuItem>)}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {onAdd && !addMenu && (
            <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-[12px]" onClick={onAdd} disabled={addDisabled} data-testid={addTestId}>
              <Plus aria-hidden="true" className="!size-3.5" /> {addLabel || t("rail.common.add")}
            </Button>
          )}
        </div>
      )}
      {(onSearch || toolbar) && (
        <div className="space-y-2 border-b border-line px-3 pb-2 pt-2">
          {onSearch && <SearchInput value={search} onChange={onSearch} placeholder={searchPlaceholder} className="min-w-0" />}
          {toolbar}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
        {loading ? (
          <SkeletonGroup label={t("rail.common.loading")} className="flex flex-col gap-2">
            {["w-3/5", "w-2/5", "w-1/2"].map((w) => (
              <div key={w} className="flex h-[63px] flex-col justify-center gap-2.5 rounded-lg border border-line bg-surface-2/40 px-3">
                <Skeleton className={cn("h-3", w)} />
                <Skeleton className="h-2.5 w-1/3 opacity-60" />
              </div>
            ))}
          </SkeletonGroup>
        ) : error ? (
          <div role="alert" className="space-y-2 rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2.5 text-[12.5px] text-red-300">
            <p>{error}</p>
            {onRetry && <Button type="button" size="sm" variant="outline" className="h-7 text-[12px]" onClick={onRetry}>{t("rail.common.retry")}</Button>}
          </div>
        ) : empty || (
          <>
            {children}
            {more && (
              <div className="flex justify-center py-2">
                <Button type="button" size="sm" variant="ghost" className="h-7 text-[12px]" onClick={more} disabled={loadingMore}>
                  {loadingMore && <Loader2 aria-hidden="true" className="animate-spin" />} {t("rail.common.more")}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}

/** The empty state of a panel: an icon, one line, an optional second line. */
export function PanelEmpty({ icon: Icon, title, body }) {
  return (
    <div className="flex flex-col items-center justify-center px-4 py-10 text-center">
      {Icon && <Icon aria-hidden="true" className="mb-2 h-7 w-7 text-ink-4" />}
      <p className="text-[13px] font-medium text-ink-2">{title}</p>
      {body && <p className="mt-1 text-[12px] text-ink-3">{body}</p>}
    </div>
  );
}

/** One row of a panel list. */
export function PanelRow({ children, className, ...props }) {
  return <li className={cn("rounded-lg border border-line bg-surface-2/40 px-3 py-2.5", className)} {...props}>{children}</li>;
}

/**
 * A contact-scoped list read from the API: load(limit) -> rows. Re-read on "Show more" (limit grows by `page`), on
 * reload(), when the contact changes and after live updates of `entities` in the sub-account (one read per burst).
 * -> { rows, loading, error, reload, more, loadingMore, hasMore, setRows }
 */
export function usePanelList(load, deps, { page = 50, entities = [], errorText = "" } = {}) {
  const [state, setState] = useState({ rows: [], loading: true, error: "", limit: page, loadingMore: false });
  const loadRef = useRef(load);
  loadRef.current = load;
  const limitRef = useRef(page);
  const seq = useRef(0);
  const read = useCallback(async ({ quiet = false, limit = limitRef.current } = {}) => {
    const my = ++seq.current;
    limitRef.current = limit;
    setState((s) => ({ ...s, loading: quiet ? s.loading : true, error: "" }));
    try {
      const rows = (await loadRef.current(limit)) || [];
      if (my === seq.current) setState({ rows, loading: false, error: "", limit, loadingMore: false });
    } catch (err) {
      if (my === seq.current) setState((s) => ({ ...s, loading: false, loadingMore: false, error: (err?.code === "permission-denied" && err?.message) || errorText || err?.message || "" }));
    }
  }, [errorText]);
  useEffect(() => {
    limitRef.current = page;
    read({ limit: page });
    if (!entities.length || !deps[0]) return undefined;
    let timer = null;
    const off = subscribeAccount(deps[0], (ev) => {
      if (ev?.type !== "resync" && !entities.includes(ev?.entity_type)) return;
      clearTimeout(timer);
      timer = setTimeout(() => read({ quiet: true }), 300);
    });
    return () => { clearTimeout(timer); off(); };
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  const more = useCallback(() => {
    setState((s) => ({ ...s, loadingMore: true }));
    read({ quiet: true, limit: limitRef.current + page });
  }, [read, page]);
  const setRows = useCallback((fn) => setState((s) => ({ ...s, rows: typeof fn === "function" ? fn(s.rows) : fn })), []);
  return { ...state, reload: () => read({ quiet: true }), more, hasMore: state.rows.length >= state.limit, setRows };
}

/** Case-insensitive "does any of these texts contain q". */
export const matches = (q, ...texts) => {
  const s = String(q || "").trim().toLowerCase();
  return !s || texts.some((x) => String(x || "").toLowerCase().includes(s));
};
