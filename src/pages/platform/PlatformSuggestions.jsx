import { BRAND } from "@/lib/brand";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Download, ExternalLink, Lightbulb, Loader2, Pin, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EmptyState, NativeSelect, Page, PageHeader, PageTabs, SearchInput, Section, Toolbar, fieldClass } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import { toCsv } from "@/lib/csv";
import { downloadCsvFile } from "@/utils/csvHelper";
import { BOARDS, CATEGORIES, PRIORITIES, SORTS, STATUSES, appendPage, labelOf, relativeTime, statusMeta, suggestionCsvRows } from "@/lib/suggestionModel";
import { popularKeywords, team } from "@/lib/suggestionsApi";
import { SkeletonRows } from "@/components/suggestions/parts";
import TeamSuggestionDrawer from "@/components/suggestions/team/TeamSuggestionDrawer";
import { useTranslation } from "@/i18n/react";

const EMPTY = { search: "", status: "", category: "", priority: "", assignee: "", board: "live", sort: "" };

const payloadOf = (f, cursor = null) => ({
  ...Object.fromEntries(Object.entries(f).filter(([, v]) => v)),
  limit: 50,
  ...(cursor ? { cursor } : {}),
});

/** Small select inside a table cell: saves on change. */
function CellSelect({ value, onChange, children, ...props }) {
  return (
    <select className={cn(fieldClass, "h-7 w-auto min-w-[110px] appearance-auto px-1.5 text-[12.5px]")} value={value} onChange={(e) => onChange(e.target.value)} {...props}>
      {children}
    </select>
  );
}

/**
 * The development team's console for the suggestions board (platform admins; the server checks every call): counts by
 * status, table with filters, quick status / priority changes, CSV export. Opening a row shows everything else.
 */
export default function PlatformSuggestions() {
  const { t } = useTranslation("platform");
  const [params, setParams] = useSearchParams();
  const openId = params.get("s") || null;
  const [filters, setFilters] = useState(EMPTY);
  const [typed, setTyped] = useState("");
  const [state, setState] = useState({ items: [], cursor: null, loading: true, error: null });
  const [loadingMore, setLoadingMore] = useState(false);
  const [counts, setCounts] = useState(null);
  const [people, setPeople] = useState([]);
  const [popular, setPopular] = useState([]);
  const [exporting, setExporting] = useState(false);
  const [saving, setSaving] = useState("");
  const request = useRef(0);

  const loadCounts = useCallback(() => { team.counts().then(setCounts, () => {}); }, []);
  const load = useCallback(async () => {
    const n = ++request.current;
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const res = await team.list(payloadOf(filters));
      if (n === request.current) setState({ items: res.items || [], cursor: res.nextCursor || null, loading: false, error: null });
    } catch (err) {
      if (n === request.current) setState({ items: [], cursor: null, loading: false, error: err });
    }
  }, [filters]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    loadCounts();
    team.people().then((r) => setPeople(r.people || []), () => {});
    popularKeywords().then((r) => setPopular(r.tags || []), () => {});
  }, [loadCounts]);
  useEffect(() => {
    const t = setTimeout(() => setFilters((f) => (f.search === typed.trim() ? f : { ...f, search: typed.trim() })), 350);
    return () => clearTimeout(t);
  }, [typed]);

  const set = (patch) => setFilters((f) => ({ ...f, ...patch }));
  const open = (id) => setParams((p) => { const next = new URLSearchParams(p); if (id) next.set("s", id); else next.delete("s"); return next; }, { replace: !id });

  const loadMore = async () => {
    const n = request.current;
    setLoadingMore(true);
    try {
      const res = await team.list(payloadOf(filters, state.cursor));
      if (n === request.current) setState((s) => ({ ...s, items: appendPage(s.items, res.items || []), cursor: res.nextCursor || null }));
    } catch (err) {
      toast.error(err.message);
    } finally {
      setLoadingMore(false);
    }
  };

  /** A changed row stays where it is until the next load; one that left this place (hidden, merged, deleted) goes. */
  const rowSaved = useCallback((row) => {
    setState((s) => ({
      ...s,
      items: row.board && row.board !== filters.board ? s.items.filter((i) => i.id !== row.id) : s.items.map((i) => (i.id === row.id ? { ...i, ...row } : i)),
    }));
    loadCounts();
  }, [filters.board, loadCounts]);

  const quick = async (item, changes) => {
    setSaving(item.id);
    try {
      const res = await team.update(item.id, changes);
      rowSaved(res.idea);
      toast.success(changes.status
        ? (res.notified ? t("suggestions.toasts.moved_notified", { status: statusMeta(changes.status).label, count: res.notified }) : t("suggestions.toasts.moved", { status: statusMeta(changes.status).label }))
        : t("suggestions.toasts.saved"));
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving("");
    }
  };

  const exportCsv = async () => {
    setExporting(true);
    try {
      const { search, status, category, priority, assignee, board, sort } = filters;
      const res = await team.exportRows(payloadOf({ search, status, category, priority, assignee, board, sort }));
      downloadCsvFile(`\uFEFF${toCsv(suggestionCsvRows(res.items))}`, `suggestions-${new Date().toISOString().slice(0, 10)}.csv`);
      toast.success(t(res.truncated ? "suggestions.toasts.exported_truncated" : "suggestions.toasts.exported", { count: res.items.length }));
    } catch (err) {
      toast.error(err.message);
    } finally {
      setExporting(false);
    }
  };

  const tabs = [
    { key: "", label: t("common:status.all"), count: counts ? counts.boards[filters.board] : undefined },
    ...STATUSES.map((s) => ({ key: s, label: statusMeta(s).label, count: counts && filters.board === "live" ? counts.statuses[s] : undefined })),
  ];
  const filtered = Boolean(filters.search || filters.status || filters.category || filters.priority || filters.assignee);

  return (
    <Page>
      <PageHeader
        title={t("suggestions.title")}
        description={t("suggestions.description", { brand: BRAND.name })}
        actions={(
          <>
            <Button asChild size="sm" variant="outline"><Link to="/ideas"><ExternalLink aria-hidden="true" /> {t("suggestions.open_board")}</Link></Button>
            <Button size="sm" variant="outline" onClick={exportCsv} disabled={exporting}>{exporting ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Download aria-hidden="true" />} {t("suggestions.export_csv")}</Button>
          </>
        )}
      >
        <PageTabs items={tabs} value={filters.status} onChange={(status) => set({ status })} />
      </PageHeader>

      <Section flush>
        <Toolbar className="border-b border-line px-4 py-3 sm:px-5">
          <SearchInput value={typed} onChange={setTyped} placeholder={t("suggestions.search_placeholder")} className="w-full sm:w-64" maxLength={120} />
          <NativeSelect size="sm" aria-label={t("suggestions.filters.place")} className="w-[175px]" value={filters.board} onChange={(e) => set({ board: e.target.value })}>
            {Object.entries(BOARDS).map(([k, label]) => <option key={k} value={k}>{label}{counts ? ` (${counts.boards[k]})` : ""}</option>)}
          </NativeSelect>
          <NativeSelect size="sm" aria-label={t("suggestions.filters.category")} className="w-[150px]" value={filters.category} onChange={(e) => set({ category: e.target.value })}>
            <option value="">{t("suggestions.filters.any_category")}</option>
            {CATEGORIES.map((c) => <option key={c} value={c}>{labelOf(c)}</option>)}
          </NativeSelect>
          <NativeSelect size="sm" aria-label={t("suggestions.filters.priority")} className="w-[130px]" value={filters.priority} onChange={(e) => set({ priority: e.target.value })}>
            <option value="">{t("suggestions.filters.any_priority")}</option>
            {PRIORITIES.map((p) => <option key={p} value={p}>{labelOf(p)}</option>)}
            <option value="none">{t("suggestions.filters.no_priority")}</option>
          </NativeSelect>
          <NativeSelect size="sm" aria-label={t("suggestions.filters.assignee")} className="w-[150px]" value={filters.assignee} onChange={(e) => set({ assignee: e.target.value })}>
            <option value="">{t("suggestions.filters.anyone")}</option>
            {[...new Set([...people, ...state.items.map((i) => i.assignee).filter(Boolean), ...(filters.assignee ? [filters.assignee] : [])])].map((p) => <option key={p} value={p}>{p}</option>)}
          </NativeSelect>
          <NativeSelect size="sm" aria-label={t("suggestions.filters.sort")} className="w-[170px] sm:ml-auto" value={filters.sort} onChange={(e) => set({ sort: e.target.value })}>
            <option value="">{filters.search ? t("suggestions.filters.best_match") : t("suggestions.filters.trending")}</option>
            {SORTS.filter((s) => filters.search || s.key !== "trending").map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
          </NativeSelect>
        </Toolbar>

        <div aria-busy={state.loading}>
          {state.loading && state.items.length === 0 ? (
            <SkeletonRows />
          ) : state.error ? (
            <EmptyState icon={Lightbulb} title={t("suggestions.load_failed")} body={state.error.message} action={<Button size="sm" variant="outline" onClick={load}><RotateCcw aria-hidden="true" /> {t("suggestions.try_again")}</Button>} />
          ) : state.items.length === 0 ? (
            <EmptyState
              icon={Lightbulb}
              title={filtered ? t("suggestions.empty.no_match") : t("suggestions.empty.nothing_here", { board: BOARDS[filters.board].toLowerCase() })}
              body={filtered ? t("suggestions.empty.no_match_body") : t("suggestions.empty.nothing_body")}
              action={filtered ? <Button size="sm" variant="outline" onClick={() => { setTyped(""); setFilters({ ...EMPTY, board: filters.board }); }}>{t("suggestions.empty.clear_filters")}</Button> : null}
            />
          ) : (
            <div className={cn("overflow-x-auto transition-opacity", state.loading && "opacity-60")}>
              <table className="w-full min-w-[920px] border-collapse text-left text-[13px]">
                <caption className="sr-only">{t("suggestions.title")}</caption>
                <thead>
                  <tr className="border-b border-line text-[12px] font-medium text-ink-3">
                    <th scope="col" className="px-5 py-2.5 font-medium">{t("suggestions.table.suggestion")}</th>
                    <th scope="col" className="px-3 py-2.5 font-medium">{t("suggestions.table.status")}</th>
                    <th scope="col" className="px-3 py-2.5 font-medium">{t("suggestions.table.priority")}</th>
                    <th scope="col" className="px-3 py-2.5 text-right font-medium">{t("suggestions.table.votes")}</th>
                    <th scope="col" className="px-3 py-2.5 text-right font-medium">{t("suggestions.table.comments")}</th>
                    <th scope="col" className="px-3 py-2.5 font-medium">{t("suggestions.table.assignee")}</th>
                    <th scope="col" className="px-5 py-2.5 font-medium">{t("suggestions.table.updated")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {state.items.map((i) => (
                    <tr key={i.id} className="hover:bg-surface-2">
                      <td className="max-w-[380px] px-5 py-2.5">
                        <div className="flex items-center gap-1.5">
                          {i.pinned && <Pin aria-label={t("suggestions.pinned")} className="h-3 w-3 flex-shrink-0 text-ink-4" />}
                          <button type="button" onClick={() => open(i.id)} className="truncate text-left font-medium text-ink hover:text-blue-300">{i.title}</button>
                        </div>
                        <p className="truncate text-[12px] text-ink-3">{labelOf(i.category)} · {i.author} · {relativeTime(i.created_at)}{i.tags.length ? ` · ${i.tags.join(", ")}` : ""}</p>
                      </td>
                      <td className="px-3">
                        <CellSelect aria-label={t("suggestions.status_of", { title: i.title })} value={i.status} disabled={saving === i.id} onChange={(status) => quick(i, { status })}>
                          {STATUSES.map((s) => <option key={s} value={s}>{statusMeta(s).label}</option>)}
                        </CellSelect>
                      </td>
                      <td className="px-3">
                        <CellSelect aria-label={t("suggestions.priority_of", { title: i.title })} value={i.priority || ""} disabled={saving === i.id} onChange={(priority) => quick(i, { priority: priority || null })}>
                          <option value="">{t("suggestions.none")}</option>
                          {PRIORITIES.map((p) => <option key={p} value={p}>{labelOf(p)}</option>)}
                        </CellSelect>
                      </td>
                      <td className="px-3 text-right tabular-nums text-ink-2">{i.votes}</td>
                      <td className="px-3 text-right tabular-nums text-ink-2">{i.comment_count}</td>
                      <td className="max-w-[140px] truncate px-3 text-ink-2">{i.assignee || <span className="text-ink-4">{t("suggestions.none")}</span>}</td>
                      <td className="whitespace-nowrap px-5 text-ink-3">{relativeTime(i.updated_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        {state.cursor && !state.error && (
          <div className="border-t border-line px-5 py-3 text-center">
            <Button size="sm" variant="outline" onClick={loadMore} disabled={loadingMore || state.loading}>{loadingMore && <Loader2 aria-hidden="true" className="animate-spin" />} {t("suggestions.load_more")}</Button>
          </div>
        )}
      </Section>

      <TeamSuggestionDrawer ideaId={openId} people={people} popular={popular} onClose={() => open(null)} onSaved={rowSaved} onOpen={open} />
    </Page>
  );
}
