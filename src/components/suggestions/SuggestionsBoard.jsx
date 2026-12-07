import { BRAND } from "@/lib/brand";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { Lightbulb, Loader2, Plus, RotateCcw, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EmptyState, NativeSelect, Page, PageHeader, PageTabs, SearchInput, Section, Toolbar } from "@/components/app/kit";
import { useTranslation } from "@/i18n/react";
import { CATEGORIES, SORTS, STATUSES, VIEWS, appendPage, categoryLabel, hasFilters, listPayload, readFilters, statusMeta, withVote, writeFilters } from "@/lib/suggestionModel";
import { listSuggestions, popularKeywords, voteSuggestion } from "@/lib/suggestionsApi";
import SuggestionDetail from "./SuggestionDetail";
import SuggestionFormDialog from "./SuggestionFormDialog";
import { SkeletonRows, SuggestionRow, TagChip } from "./parts";

/** A filter that matches little may come back as an empty page with more to look through: look a few times. */
const MAX_EMPTY_PAGES = 4;

/** The posts for the filters in the address bar, page by page. */
function useList(filters, reload) {
  const [state, setState] = useState({ items: [], cursor: null, loading: true, error: null });
  const [loadingMore, setLoadingMore] = useState(false);
  const request = useRef(0);
  const key = JSON.stringify(filters);

  const fetchPage = useCallback(async (f, cursor) => {
    let next = cursor;
    let items = [];
    for (let i = 0; i <= MAX_EMPTY_PAGES; i += 1) {
      const res = await listSuggestions(listPayload(f, next));
      items = appendPage(items, res.items || []);
      next = res.nextCursor || null;
      if (items.length || !next) break;
    }
    return { items, cursor: next };
  }, []);

  useEffect(() => {
    const n = ++request.current;
    setState((s) => ({ ...s, loading: true, error: null }));
    fetchPage(JSON.parse(key), null).then(
      (page) => { if (n === request.current) setState({ ...page, loading: false, error: null }); },
      (err) => { if (n === request.current) setState({ items: [], cursor: null, loading: false, error: err }); }
    );
  }, [key, reload, fetchPage]);

  const loadMore = async () => {
    const n = request.current;
    setLoadingMore(true);
    try {
      const page = await fetchPage(JSON.parse(key), state.cursor);
      if (n === request.current) setState((s) => ({ ...s, items: appendPage(s.items, page.items), cursor: page.cursor }));
    } catch (err) {
      toast.error(err.message);
    } finally {
      setLoadingMore(false);
    }
  };
  const patchItem = useCallback((id, changes) => setState((s) => ({ ...s, items: s.items.map((i) => (i.id === id ? { ...i, ...changes } : i)) })), []);
  const dropItem = useCallback((id) => setState((s) => ({ ...s, items: s.items.filter((i) => i.id !== id) })), []);
  return { ...state, loadingMore, loadMore, patchItem, dropItem };
}

/**
 * The suggestions channel (agency /ideas, sub-account /account/:id/suggestions): post an improvement, see everybody's,
 * search by keyword, vote, comment. Filters and the opened post live in the address bar, so Back works and a filtered
 * board can be bookmarked. Everything is read and written through the `ideas` callable.
 */
export default function SuggestionsBoard({ title, actions = null }) {
  const { t } = useTranslation("suggestions");
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const openId = params.get("s") || null;
  const filters = useMemo(() => readFilters(params), [params]);
  const [typed, setTyped] = useState(filters.search);
  const [reload, setReload] = useState(0);
  const [detailRefresh, setDetailRefresh] = useState(0);
  const [popular, setPopular] = useState([]);
  const [form, setForm] = useState({ open: false, editing: null });
  // "Suggest an improvement" in the user menu arrives with { suggest: true, from: the page it was chosen on }.
  const from = useRef(location.state?.from || location.pathname);
  const list = useList(filters, reload);

  const change = useCallback((changes) => setParams((p) => writeFilters(p, changes), { replace: true }), [setParams]);
  const open = useCallback((id) => setParams((p) => { const next = new URLSearchParams(p); next.set("s", id); return next; }), [setParams]);
  const close = useCallback(() => setParams((p) => { const next = new URLSearchParams(p); next.delete("s"); return next; }), [setParams]);

  // Typing -> address bar -> list. An outside change of ?q= (Back, a cleared filter) comes back into the box.
  const lastSent = useRef(filters.search);
  const latestChange = useRef(change);
  latestChange.current = change;
  useEffect(() => {
    if (typed === lastSent.current) return undefined;
    const timer = setTimeout(() => {
      lastSent.current = typed;
      latestChange.current({ search: typed });
    }, 350);
    return () => clearTimeout(timer);
  }, [typed]);
  useEffect(() => {
    if (filters.search !== lastSent.current) {
      lastSent.current = filters.search;
      setTyped(filters.search);
    }
  }, [filters.search]);

  const loadPopular = useCallback(() => {
    popularKeywords().then((r) => setPopular(r.tags || []), () => {}); // the board works without it
  }, []);
  useEffect(() => { loadPopular(); }, [loadPopular]);

  useEffect(() => {
    if (!location.state?.suggest) return;
    from.current = location.state.from || location.pathname;
    setForm({ open: true, editing: null });
    navigate(`${location.pathname}${location.search}`, { replace: true, state: null }); // a reload must not open it again
  }, [location, navigate]);

  const vote = async (item, up) => {
    list.patchItem(item.id, withVote(item, up));
    try {
      const { idea } = await voteSuggestion(item.id, up);
      list.patchItem(item.id, { votes: idea.votes, voted: idea.voted, following: idea.following });
    } catch (err) {
      list.patchItem(item.id, { votes: item.votes, voted: item.voted, following: item.following });
      toast.error(err.message);
    }
  };
  const pickTag = (tag) => { change({ tag: filters.tag === tag && !openId ? "" : tag }); };
  const saved = (idea, { created = false, voted = false } = {}) => {
    if (voted) { list.patchItem(idea.id, { votes: idea.votes, voted: idea.voted, following: idea.following }); return; }
    setReload((n) => n + 1);
    loadPopular();
    if (created) open(idea.id);
    else { list.patchItem(idea.id, idea); setDetailRefresh((n) => n + 1); }
  };
  const suggest = () => { if (!form.open) setForm({ open: true, editing: null }); };
  const clearAll = () => { setTyped(""); lastSent.current = ""; change({ search: "", tag: "", status: "", category: "", view: "all" }); };

  const suggestButton = <Button size="sm" onClick={suggest}><Plus aria-hidden="true" /> {t("board.suggest")}</Button>;
  const filtered = hasFilters(filters);
  const emptyText = filters.view === "mine" && !filters.search && !filters.tag && !filters.status && !filters.category
    ? { title: t("board.empty.mine_title"), body: t("board.empty.mine_body", { brand: BRAND.name }) }
    : filters.view === "voted" && !filters.search && !filters.tag && !filters.status && !filters.category
      ? { title: t("board.empty.voted_title"), body: t("board.empty.voted_body") }
      : filtered
        ? { title: t("board.empty.filtered_title"), body: t("board.empty.filtered_body") }
        : { title: t("board.empty.none_title"), body: t("board.empty.none_body") };

  return (
    <Page>
      <PageHeader
        title={title || t("board.title")}
        description={t("board.description", { brand: BRAND.name })}
        actions={<>{actions}{suggestButton}</>}
      >
        {!openId && <PageTabs items={VIEWS} value={filters.view} onChange={(view) => change({ view })} />}
      </PageHeader>

      {openId ? (
        <div className="mx-auto w-full max-w-[880px]">
          <SuggestionDetail
            ideaId={openId}
            refresh={detailRefresh}
            onBack={close}
            onOpen={open}
            onTag={pickTag}
            onEdit={(idea) => setForm({ open: true, editing: idea })}
            onChanged={(row) => list.patchItem(row.id, row)}
            onRemoved={(id) => { list.dropItem(id); loadPopular(); close(); }}
          />
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_260px]">
          <Section flush className="min-w-0 self-start">
            <h2 className="sr-only">{t("board.all_heading")}</h2>
            <Toolbar className="border-b border-line px-4 py-3 sm:px-5">
              <SearchInput value={typed} onChange={setTyped} placeholder={t("board.search_placeholder")} size="sm" maxLength={120} className="w-full sm:w-64" />
              <NativeSelect size="sm" aria-label={t("board.filters.status")} className="w-[140px]" value={filters.status} onChange={(e) => change({ status: e.target.value })}>
                <option value="">{t("board.filters.any_status")}</option>
                {STATUSES.map((s) => <option key={s} value={s}>{statusMeta(s).label}</option>)}
              </NativeSelect>
              <NativeSelect size="sm" aria-label={t("board.filters.category")} className="w-[150px]" value={filters.category} onChange={(e) => change({ category: e.target.value })}>
                <option value="">{t("board.filters.any_category")}</option>
                {CATEGORIES.map((c) => <option key={c} value={c}>{categoryLabel(c)}</option>)}
              </NativeSelect>
              <NativeSelect size="sm" aria-label={t("board.filters.sort")} className="w-[170px] sm:ml-auto" value={!filters.search && filters.sort === "trending" ? "" : filters.sort} onChange={(e) => change({ sort: e.target.value })} disabled={filters.view !== "all"}>
                {/* Without a choice: best match while searching, else trending. */}
                {filters.search
                  ? [{ key: "", label: t("board.filters.best_match") }, ...SORTS].map((s) => <option key={s.key} value={s.key}>{s.label}</option>)
                  : SORTS.map((s) => <option key={s.key} value={s.key === "trending" ? "" : s.key}>{s.label}</option>)}
              </NativeSelect>
            </Toolbar>

            {filters.tag && (
              <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2 text-[12.5px] text-ink-3 sm:px-5">
                {t("board.keyword")} <TagChip tag={filters.tag} active onClick={() => change({ tag: "" })} />
              </div>
            )}

            <div aria-busy={list.loading}>
              {list.loading && list.items.length === 0 ? (
                <SkeletonRows />
              ) : list.error ? (
                <EmptyState
                  icon={Lightbulb}
                  title={t("board.error_title")}
                  body={list.error.message}
                  action={<Button size="sm" variant="outline" onClick={() => setReload((n) => n + 1)}><RotateCcw aria-hidden="true" /> {t("board.try_again")}</Button>}
                />
              ) : list.items.length === 0 ? (
                <EmptyState
                  icon={Lightbulb}
                  {...emptyText}
                  action={<>{filtered && <Button size="sm" variant="outline" onClick={clearAll}><X aria-hidden="true" /> {t("board.clear_filters")}</Button>}{suggestButton}</>}
                />
              ) : (
                <ul className={`divide-y divide-line transition-opacity ${list.loading ? "opacity-60" : ""}`} aria-label={t("board.list_label")}>
                  {list.items.map((i) => (
                    <SuggestionRow key={i.id} item={i} onVote={vote} onOpen={(x) => open(x.id)} onTag={pickTag} activeTag={filters.tag} />
                  ))}
                </ul>
              )}
            </div>
            {list.cursor && !list.error && (
              <div className="border-t border-line px-4 py-3 text-center sm:px-5">
                <Button size="sm" variant="outline" onClick={list.loadMore} disabled={list.loadingMore || list.loading}>
                  {list.loadingMore && <Loader2 aria-hidden="true" className="animate-spin" />} {t("board.load_more")}
                </Button>
              </div>
            )}
          </Section>

          <aside className="flex min-w-0 flex-col gap-4" aria-label={t("board.popular.title")}>
            <Section title={t("board.popular.title")}>
              {popular.length === 0 ? (
                <p className="text-[12.5px] text-ink-3">{t("board.popular.empty")}</p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {popular.map((p) => <TagChip key={p.tag} tag={p.tag} count={p.count} active={p.tag === filters.tag} onClick={() => pickTag(p.tag)} />)}
                </div>
              )}
            </Section>
            <Section title={t("board.how.title")}>
              <ul className="space-y-2 text-[12.5px] leading-5 text-ink-3">
                <li>{t("board.how.search")}</li>
                <li>{t("board.how.notified")}</li>
                <li>{t("board.how.everyone", { brand: BRAND.name })}</li>
              </ul>
            </Section>
          </aside>
        </div>
      )}

      <SuggestionFormDialog
        open={form.open}
        onOpenChange={(v) => setForm((f) => ({ ...f, open: v }))}
        editing={form.editing}
        popular={popular}
        fromPath={from.current}
        initial={{ tags: filters.tag ? [filters.tag] : [], category: filters.category || "other", title: filters.search && !openId ? filters.search : "" }}
        onSaved={saved}
        onOpenExisting={open}
      />
    </Page>
  );
}
