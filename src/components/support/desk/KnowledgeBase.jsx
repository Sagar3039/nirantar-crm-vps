import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ArrowLeft, BookOpen, Download, Eye, FolderTree, Loader2, Plus, RotateCcw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState, Field, NativeSelect, PageTabs, SearchInput, Section, StatusPill, Toolbar } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { kbDesk } from "@/lib/supportApi";
import { MODULES, MODULE_LABELS } from "@/lib/supportDeskModel";
import { PLAN_LABELS, STATUS_LABELS, articlePath, audienceLabel, parseTags, pct, slugify, statusTone } from "@/lib/helpCenterModel";
import ArticleContent from "@/components/support/kb/ArticleContent";
import KbEditor from "@/components/support/kb/KbEditor";
import { When } from "../parts";
import { SkeletonForm, SkeletonTable } from "@/components/ui/skeleton";
import { useTranslation } from "@/i18n/react";

const VIEWS = [
  { key: "", labelKey: "all" }, { key: "draft", labelKey: "draft" }, { key: "in_review", labelKey: "in_review" },
  { key: "published", labelKey: "published" }, { key: "stale", labelKey: "stale" }, { key: "retired", labelKey: "retired" },
];

/**
 * Platform > Support Desk > Knowledge Base (docs/vps/HELP_CENTER.md): the help center's articles. Draft -> In Review ->
 * Published -> (Needs Review after 180 days) -> Retired, with versions, who can read each article (everyone, some
 * plans, the support team only), categories and sections, tags and related articles. ?article=<id> | new opens the editor.
 */
export default function KnowledgeBase() {
  const [params, setParams] = useSearchParams();
  const open = params.get("article");
  const [taxonomy, setTaxonomy] = useState([]);
  const [showCats, setShowCats] = useState(false);
  const loadTaxonomy = useCallback(() => kbDesk.taxonomy().then((r) => setTaxonomy(r.categories || []), () => {}), []);
  useEffect(() => { loadTaxonomy(); }, [loadTaxonomy]);
  const go = (id) => setParams(id ? { article: id } : {});
  if (open) return <ArticleEditor key={open} articleId={open === "new" ? null : open} categories={taxonomy} onBack={() => go(null)} onSaved={(a) => { if (open === "new") go(a.id); }} />;
  return (
    <div className="space-y-4">
      {showCats && <Categories categories={taxonomy} onChanged={loadTaxonomy} onClose={() => setShowCats(false)} />}
      <ArticleList categories={taxonomy} onOpen={go} onCategories={() => setShowCats((v) => !v)} />
    </div>
  );
}

function ArticleList({ categories, onOpen, onCategories }) {
  const { t } = useTranslation("support");
  const [view, setView] = useState("");
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [state, setState] = useState({ items: [], counts: {}, cursor: null, loading: true, error: null });
  const [importing, setImporting] = useState(false);
  const load = useCallback(async (cursor = null) => {
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const r = await kbDesk.list({ ...(view === "stale" ? { stale: true } : view ? { status: view } : {}), ...(search ? { search } : {}), ...(category ? { category_id: category } : {}), ...(cursor ? { cursor } : {}) });
      setState((s) => ({ items: cursor ? [...s.items, ...r.items] : r.items, counts: r.counts || {}, cursor: r.nextCursor, loading: false, error: null }));
    } catch (error) {
      setState((s) => ({ ...s, loading: false, error }));
    }
  }, [view, search, category]);
  useEffect(() => { load(); }, [load]);
  const catName = (id) => categories.find((c) => c.id === id)?.name || t("knowledgeBase.none");
  const tabs = VIEWS.map((v) => ({ key: v.key || "all", label: t(`knowledgeBase.views.${v.labelKey}`), count: v.key === "" ? undefined : state.counts[v.key] }));

  const importDocs = async () => {
    const publish = await confirmAction({
      title: t("knowledgeBase.import.title"),
      description: t("knowledgeBase.import.description"),
      confirmText: t("knowledgeBase.import.confirm"), tone: "default",
    });
    if (!publish) return;
    setImporting(true);
    try {
      const r = await kbDesk.importDocs(false);
      toast.success(t("knowledgeBase.import.done", { created: r.created, skipped: r.skipped }));
      load();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setImporting(false);
    }
  };

  return (
    <Section flush>
      <div className="px-5 pt-3"><PageTabs size="sm" items={tabs} value={view || "all"} onChange={(k) => setView(k === "all" ? "" : k)} /></div>
      <Toolbar className="px-5 py-3">
        <SearchInput value={search} onChange={(v) => setSearch(v)} placeholder={t("knowledgeBase.list.search_placeholder")} aria-label={t("knowledgeBase.list.search_label")} className="w-[260px]" />
        <NativeSelect size="sm" aria-label={t("knowledgeBase.list.category")} className="w-[180px]" value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">{t("knowledgeBase.list.all_categories")}</option>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </NativeSelect>
        <div className="ml-auto flex flex-wrap gap-2">
          <Button size="sm" variant="outline" asChild><a href="/help-desk" target="_blank" rel="noopener noreferrer"><Eye aria-hidden="true" /> {t("knowledgeBase.list.view_help_center")}</a></Button>
          <Button size="sm" variant="outline" onClick={onCategories}><FolderTree aria-hidden="true" /> {t("knowledgeBase.list.categories")}</Button>
          <Button size="sm" variant="outline" onClick={importDocs} disabled={importing}>{importing ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Download aria-hidden="true" />} {t("knowledgeBase.list.import")}</Button>
          <Button size="sm" onClick={() => onOpen("new")}><Plus aria-hidden="true" /> {t("knowledgeBase.list.new")}</Button>
        </div>
      </Toolbar>
      <div className="border-t border-line">
        {state.loading && !state.items.length ? <SkeletonTable rows={8} cols={6} label={t("knowledgeBase.list.loading")} /> : state.error ? (
          <EmptyState icon={BookOpen} title={t("knowledgeBase.list.load_failed")} body={state.error.message} action={<Button size="sm" variant="outline" onClick={() => load()}><RotateCcw aria-hidden="true" /> {t("knowledgeBase.list.try_again")}</Button>} />
        ) : !state.items.length ? (
          <EmptyState icon={BookOpen} title={t("knowledgeBase.list.empty_title")} body={t("knowledgeBase.list.empty_body")} action={<Button size="sm" onClick={() => onOpen("new")}><Plus aria-hidden="true" /> {t("knowledgeBase.list.new")}</Button>} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] border-collapse text-left text-[13px]" aria-label={t("knowledgeBase.list.table")}>
              <thead><tr className="border-b border-line text-[12px] text-ink-3">
                <th scope="col" className="px-5 py-2 font-medium">{t("knowledgeBase.list.cols.article")}</th><th scope="col" className="px-3 py-2 font-medium">{t("knowledgeBase.list.cols.status")}</th><th scope="col" className="px-3 py-2 font-medium">{t("knowledgeBase.list.cols.category")}</th>
                <th scope="col" className="px-3 py-2 font-medium">{t("knowledgeBase.list.cols.audience")}</th><th scope="col" className="px-3 py-2 font-medium">{t("knowledgeBase.list.cols.views")}</th><th scope="col" className="px-3 py-2 font-medium">{t("knowledgeBase.list.cols.helpful")}</th><th scope="col" className="px-5 py-2 font-medium">{t("knowledgeBase.list.cols.updated")}</th>
              </tr></thead>
              <tbody className="divide-y divide-line">
                {state.items.map((a) => (
                  <tr key={a.id} className="cursor-pointer hover:bg-surface-2" onClick={() => onOpen(a.id)}>
                    <td className="px-5 py-2.5"><button type="button" className="text-left font-medium text-ink hover:underline" onClick={(e) => { e.stopPropagation(); onOpen(a.id); }}>{a.title}</button><span className="block text-[11.5px] text-ink-4">/{a.slug}</span></td>
                    <td className="px-3">
                      <StatusPill tone={statusTone(a.status)}>{STATUS_LABELS[a.status]}</StatusPill>
                      {a.stale && <span className="mt-1 block text-[11px] text-amber-300">{t("knowledgeBase.list.needs_review")}</span>}
                      {a.status === "published" && a.has_changes && <span className="mt-1 block text-[11px] text-ink-3">{t("knowledgeBase.list.unpublished_changes")}</span>}
                    </td>
                    <td className="px-3 text-ink-2">{catName(a.category_id)}</td>
                    <td className="px-3 text-ink-2">{audienceLabel(a)}</td>
                    <td className="px-3 text-ink-2">{a.views}</td>
                    <td className="px-3 text-ink-2">{a.helpful_yes + a.helpful_no ? pct(Math.round((a.helpful_yes / (a.helpful_yes + a.helpful_no)) * 100)) : "–"}</td>
                    <td className="px-5 text-ink-3"><When at={a.updated_at} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {state.cursor && <div className="border-t border-line px-5 py-3 text-center"><Button size="sm" variant="outline" onClick={() => load(state.cursor)} disabled={state.loading}>{t("knowledgeBase.list.load_more")}</Button></div>}
    </Section>
  );
}

const EMPTY = { title: "", slug: "", summary: "", body_html: "", category_id: "", section_id: "", tags: [], plans: [], internal: false, related_ids: [], module: "other" };

function ArticleEditor({ articleId, categories, onBack, onSaved }) {
  const { t } = useTranslation("support");
  const [a, setA] = useState(articleId ? null : { ...EMPTY });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState("");
  const [dirty, setDirty] = useState(false);
  const [preview, setPreview] = useState(false);
  const [tagText, setTagText] = useState("");
  const [slugTouched, setSlugTouched] = useState(Boolean(articleId));
  const [related, setRelated] = useState({ q: "", results: [], titles: {} });

  const load = useCallback(async () => {
    try {
      const r = await kbDesk.get(articleId);
      setA(r.article);
      setTagText((r.article.tags || []).join(", "));
      setDirty(false);
    } catch (err) {
      setError(err);
    }
  }, [articleId]);
  useEffect(() => { if (articleId) load(); }, [articleId, load]);
  useEffect(() => {
    const q = related.q.trim();
    if (q.length < 2) return undefined;
    const timer = setTimeout(() => kbDesk.list({ search: q, status: "published" }).then((r) => setRelated((s) => ({ ...s, results: r.items.filter((x) => x.id !== a?.id) })), () => {}), 300);
    return () => clearTimeout(timer);
  }, [related.q, a?.id]);

  const set = (patch) => { setA((x) => ({ ...x, ...patch })); setDirty(true); };
  const sections = useMemo(() => categories.find((c) => c.id === a?.category_id)?.sections || [], [categories, a?.category_id]);
  const audience = a?.internal ? "internal" : a?.plans?.length ? "plans" : "everyone";

  const payload = () => ({
    ...(a.id ? { id: a.id, version: a.version } : {}),
    title: a.title, slug: a.slug || slugify(a.title), summary: a.summary, body_html: a.body_html, category_id: a.category_id || null, section_id: a.section_id || null,
    tags: parseTags(tagText), plans: a.internal ? [] : a.plans, internal: a.internal, related_ids: a.related_ids, module: a.module,
  });
  const run = async (what, fn, done) => {
    setBusy(what);
    try {
      const r = await fn();
      if (r?.article) { setA(r.article); setTagText((r.article.tags || []).join(", ")); setDirty(false); onSaved(r.article); }
      if (done) toast.success(done);
      return r;
    } catch (err) {
      toast.error(err.message);
      return null;
    } finally {
      setBusy("");
    }
  };
  const save = () => run("save", () => kbDesk.save(payload()), t("knowledgeBase.toasts.draft_saved"));
  const saveThen = async (what, fn, done) => {
    if (dirty || !a.id) {
      const r = await run("save", () => kbDesk.save(payload()));
      if (!r) return;
      return run(what, () => fn(r.article.id), done);
    }
    return run(what, () => fn(a.id), done);
  };

  if (error) return <Section><EmptyState icon={BookOpen} title={t("knowledgeBase.editor.load_failed")} body={error.message} action={<Button size="sm" variant="outline" onClick={onBack}><ArrowLeft aria-hidden="true" /> {t("knowledgeBase.editor.back")}</Button>} /></Section>;
  if (!a) {
    return (
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
        <Section title={t("knowledgeBase.editor.edit_title")} actions={<Button size="sm" variant="ghost" onClick={onBack}><ArrowLeft aria-hidden="true" /> {t("knowledgeBase.editor.back")}</Button>}>
          <SkeletonForm fields={5} label={t("knowledgeBase.editor.loading")} />
        </Section>
        <Section title={t("knowledgeBase.placement.title")}><SkeletonForm fields={4} button={false} label={t("knowledgeBase.editor.loading")} /></Section>
      </div>
    );
  }

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
      <Section
        title={a.id ? t("knowledgeBase.editor.edit_title") : t("knowledgeBase.editor.new_title")}
        description={a.id ? `${STATUS_LABELS[a.status]} · ${t("knowledgeBase.editor.version", { version: a.version })}${a.published_version ? ` · ${t("knowledgeBase.editor.live_version", { version: a.published_version })}` : ""}${a.status === "published" && a.has_changes ? ` · ${t("knowledgeBase.editor.unpublished_changes")}` : ""}` : t("knowledgeBase.editor.new_description")}
        actions={<Button size="sm" variant="ghost" onClick={onBack}><ArrowLeft aria-hidden="true" /> {t("knowledgeBase.editor.back")}</Button>}
      >
        <form className="space-y-4" aria-label={t("knowledgeBase.editor.form")} onSubmit={(e) => { e.preventDefault(); save(); }}>
          <Field label={t("knowledgeBase.editor.title")} required>
            <Input value={a.title} maxLength={200} onChange={(e) => set({ title: e.target.value, ...(slugTouched ? {} : { slug: slugify(e.target.value) }) })} placeholder={t("knowledgeBase.editor.title_placeholder")} />
          </Field>
          <Field label={t("knowledgeBase.editor.address")} hint={t("knowledgeBase.editor.address_hint", { path: articlePath(a.slug || slugify(a.title) || "…") })}>
            <Input value={a.slug} maxLength={80} onChange={(e) => { setSlugTouched(true); set({ slug: slugify(e.target.value) }); }} />
          </Field>
          <Field label={t("knowledgeBase.editor.summary")} hint={t("knowledgeBase.editor.summary_hint")}>
            <Textarea rows={2} maxLength={300} value={a.summary} onChange={(e) => set({ summary: e.target.value })} />
          </Field>
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-medium text-ink-2">{t("knowledgeBase.editor.text")}</span>
            <Button type="button" size="sm" variant="ghost" onClick={() => setPreview((p) => !p)}><Eye aria-hidden="true" /> {preview ? t("knowledgeBase.editor.edit") : t("knowledgeBase.editor.preview")}</Button>
          </div>
          {preview ? <div className="rounded-lg border border-line px-4 py-3"><ArticleContent html={a.body_html} /></div> : <KbEditor value={a.body_html} onChange={(html) => set({ body_html: html })} />}
          <div className="flex flex-wrap gap-2 border-t border-line pt-4">
            <Button type="submit" disabled={Boolean(busy)}>{busy === "save" && <Loader2 aria-hidden="true" className="animate-spin" />} {t("knowledgeBase.editor.save_draft")}</Button>
            <Button type="button" variant="outline" disabled={Boolean(busy)} onClick={() => saveThen("publish", (id) => kbDesk.publish(id), t("knowledgeBase.toasts.published"))}>{busy === "publish" && <Loader2 aria-hidden="true" className="animate-spin" />} {t("knowledgeBase.editor.publish")}</Button>
            {a.id && a.status === "draft" && <Button type="button" variant="ghost" disabled={Boolean(busy)} onClick={() => saveThen("review", (id) => kbDesk.setStatus(id, "in_review"), t("knowledgeBase.toasts.submitted"))}>{t("knowledgeBase.editor.submit_review")}</Button>}
            {a.id && a.status === "published" && a.stale && <Button type="button" variant="ghost" disabled={Boolean(busy)} onClick={() => run("reviewed", () => kbDesk.reviewed(a.id), t("knowledgeBase.toasts.reviewed"))}>{t("knowledgeBase.editor.mark_reviewed")}</Button>}
            {a.id && a.status === "published" && (
              <Button type="button" variant="ghost" disabled={Boolean(busy)} onClick={async () => { if (await confirmAction({ title: t("knowledgeBase.unpublish.title"), description: t("knowledgeBase.unpublish.description"), confirmText: t("knowledgeBase.unpublish.confirm"), tone: "default" })) run("unpublish", () => kbDesk.setStatus(a.id, "draft"), t("knowledgeBase.toasts.unpublished")); }}>{t("knowledgeBase.unpublish.confirm")}</Button>
            )}
            {a.id && a.status !== "retired" && a.published_version && (
              <Button type="button" variant="ghost" disabled={Boolean(busy)} onClick={async () => { if (await confirmAction({ title: t("knowledgeBase.retire.title"), description: t("knowledgeBase.retire.description"), confirmText: t("knowledgeBase.retire.confirm"), tone: "default" })) run("retire", () => kbDesk.setStatus(a.id, "retired"), t("knowledgeBase.toasts.retired")); }}>{t("knowledgeBase.retire.confirm")}</Button>
            )}
            {a.id && !a.published_version && (
              <Button type="button" variant="ghost" className="text-red-300" disabled={Boolean(busy)} onClick={async () => { if (await confirmAction({ title: t("knowledgeBase.delete_draft.title"), description: t("knowledgeBase.delete_draft.description"), confirmText: t("common:actions.delete"), tone: "danger" })) { const r = await run("delete", () => kbDesk.remove(a.id), t("knowledgeBase.toasts.draft_deleted")); if (r) onBack(); } }}><Trash2 aria-hidden="true" /> {t("common:actions.delete")}</Button>
            )}
            {a.status === "published" && <a className="ml-auto self-center text-[12.5px] text-ink-3 hover:text-ink" href={articlePath(a.slug)} target="_blank" rel="noopener noreferrer">{t("knowledgeBase.editor.view_live")}</a>}
          </div>
        </form>
      </Section>

      <div className="space-y-4">
        <Section title={t("knowledgeBase.placement.title")}>
          <div className="space-y-3">
            <Field label={t("knowledgeBase.placement.category")}>
              <NativeSelect value={a.category_id || ""} onChange={(e) => set({ category_id: e.target.value, section_id: "" })}>
                <option value="">{t("knowledgeBase.none")}</option>
                {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </NativeSelect>
            </Field>
            <Field label={t("knowledgeBase.placement.section")}>
              <NativeSelect value={a.section_id || ""} onChange={(e) => set({ section_id: e.target.value })} disabled={!sections.length}>
                <option value="">{t("knowledgeBase.none")}</option>
                {sections.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </NativeSelect>
            </Field>
            <Field label={t("knowledgeBase.placement.module")} hint={t("knowledgeBase.placement.module_hint")}>
              <NativeSelect value={a.module || "other"} onChange={(e) => set({ module: e.target.value })}>
                {MODULES.map((m) => <option key={m} value={m}>{MODULE_LABELS[m]}</option>)}
              </NativeSelect>
            </Field>
            <Field label={t("knowledgeBase.placement.tags")} hint={t("knowledgeBase.placement.tags_hint")}>
              {/* i18n-ignore: sample tag values */}
              <Input value={tagText} onChange={(e) => { setTagText(e.target.value); setDirty(true); }} placeholder="import, csv" />
            </Field>
          </div>
        </Section>
        <Section title={t("knowledgeBase.audience.title")}>
          <fieldset className="space-y-2 text-[13px]" aria-label={t("knowledgeBase.audience.title")}>
            {["everyone", "plans", "internal"].map((k) => (
              <label key={k} className="flex items-start gap-2">
                <input type="radio" name="kb-audience" className="mt-1" checked={audience === k} onChange={() => set(k === "internal" ? { internal: true, plans: [] } : k === "plans" ? { internal: false, plans: a.plans?.length ? a.plans : ["gold", "platinum"] } : { internal: false, plans: [] })} />
                <span><span className="font-medium text-ink">{t(`knowledgeBase.audience.${k}`)}</span><span className="block text-[12px] text-ink-3">{t(`knowledgeBase.audience.${k}_hint`)}</span></span>
              </label>
            ))}
            {audience === "plans" && (
              <div className="flex flex-wrap gap-3 pl-6">
                {Object.entries(PLAN_LABELS).map(([p, l]) => (
                  <label key={p} className="flex items-center gap-1.5">
                    <input type="checkbox" checked={a.plans.includes(p)} onChange={(e) => set({ plans: e.target.checked ? [...a.plans, p] : a.plans.filter((x) => x !== p) })} /> {l}
                  </label>
                ))}
              </div>
            )}
          </fieldset>
        </Section>
        <Section title={t("knowledgeBase.related.title")}>
          <ul className="space-y-1 text-[13px]" aria-label={t("knowledgeBase.related.title")}>
            {(a.related_ids || []).map((id) => (
              <li key={id} className="flex items-center gap-2"><span className="min-w-0 flex-1 truncate text-ink-2">{related.titles[id] || id}</span><Button size="sm" variant="ghost" aria-label={t("knowledgeBase.related.remove_label")} onClick={() => set({ related_ids: a.related_ids.filter((x) => x !== id) })}>{t("common:actions.remove")}</Button></li>
            ))}
          </ul>
          <Input className="mt-2" value={related.q} onChange={(e) => setRelated((s) => ({ ...s, q: e.target.value }))} placeholder={t("knowledgeBase.related.find_placeholder")} aria-label={t("knowledgeBase.related.find_label")} />
          {related.q.trim().length >= 2 && related.results.length > 0 && (
            <ul className="mt-1 space-y-1 text-[13px]">
              {related.results.slice(0, 6).map((r) => (
                <li key={r.id}><button type="button" className="text-left text-primary hover:underline" disabled={(a.related_ids || []).includes(r.id) || (a.related_ids || []).length >= 8} onClick={() => { set({ related_ids: [...(a.related_ids || []), r.id] }); setRelated((s) => ({ q: "", results: [], titles: { ...s.titles, [r.id]: r.title } })); }}>{r.title}</button></li>
              ))}
            </ul>
          )}
        </Section>
        {a.versions?.length > 0 && (
          <Section title={t("knowledgeBase.versions.title")} flush>
            <ul className="divide-y divide-line text-[12.5px]" aria-label={t("knowledgeBase.versions.title")}>
              {a.versions.map((v) => (
                <li key={v.version} className="flex items-center gap-2 px-5 py-2">
                  <span className="min-w-0 flex-1">
                    <span className="font-medium text-ink">{t("knowledgeBase.versions.version", { version: v.version })}</span>{v.published && <StatusPill tone="green" dot={false} className="ml-2">{t("knowledgeBase.versions.published")}</StatusPill>}
                    <span className="block text-ink-3">{v.saved_name || t("knowledgeBase.versions.someone")} · <When at={v.saved_at} />{v.note ? ` · ${v.note}` : ""}</span>
                  </span>
                  {v.version !== a.version && <Button size="sm" variant="ghost" disabled={Boolean(busy)} onClick={() => run("restore", () => kbDesk.restore(a.id, v.version), t("knowledgeBase.toasts.restored", { version: v.version }))}>{t("common:actions.restore")}</Button>}
                </li>
              ))}
            </ul>
          </Section>
        )}
      </div>
    </div>
  );
}

function Categories({ categories, onChanged, onClose }) {
  const { t } = useTranslation("support");
  const [form, setForm] = useState({ kind: "category", name: "", description: "", category_id: "" });
  const [busy, setBusy] = useState(false);
  const act = async (fn, done) => {
    setBusy(true);
    try { await fn(); toast.success(done); await onChanged(); return true; } catch (err) { toast.error(err.message); return false; } finally { setBusy(false); }
  };
  const add = async (e) => {
    e.preventDefault();
    const okay = form.kind === "category"
      ? await act(() => kbDesk.saveCategory({ name: form.name, description: form.description, position: categories.length + 1 }), t("knowledgeBase.toasts.category_added"))
      : await act(() => kbDesk.saveSection({ name: form.name, description: form.description, category_id: form.category_id }), t("knowledgeBase.toasts.section_added"));
    if (okay) setForm((f) => ({ ...f, name: "", description: "" }));
  };
  return (
    <Section title={t("knowledgeBase.categories.title")} description={t("knowledgeBase.categories.description")} actions={<Button size="sm" variant="ghost" onClick={onClose}>{t("common:actions.close")}</Button>}>
      <ul className="space-y-2" aria-label={t("knowledgeBase.list.categories")}>
        {categories.map((c) => (
          <li key={c.id} className="rounded-lg border border-line px-3 py-2">
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1"><span className="text-[13.5px] font-medium text-ink">{c.name}</span><span className="ml-2 text-[11.5px] text-ink-4">/{c.slug}</span></span>
              <Button size="sm" variant="ghost" disabled={busy} aria-label={t("knowledgeBase.categories.delete_category", { name: c.name })} onClick={async () => { if (await confirmAction({ title: t("knowledgeBase.categories.delete_title", { name: c.name }), description: t("knowledgeBase.categories.delete_description"), confirmText: t("common:actions.delete"), tone: "danger" })) act(() => kbDesk.deleteCategory(c.id), t("knowledgeBase.toasts.category_deleted")); }}><Trash2 aria-hidden="true" /></Button>
            </div>
            {c.sections.length > 0 && (
              <ul className="mt-1 space-y-1 pl-4 text-[12.5px]">
                {c.sections.map((s) => (
                  <li key={s.id} className="flex items-center gap-2"><span className="flex-1 text-ink-2">{s.name}</span><Button size="sm" variant="ghost" disabled={busy} aria-label={t("knowledgeBase.categories.delete_section", { name: s.name })} onClick={() => act(() => kbDesk.deleteSection(s.id), t("knowledgeBase.toasts.section_deleted"))}><Trash2 aria-hidden="true" /></Button></li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
      <form onSubmit={add} className="mt-4 grid gap-3 border-t border-line pt-4 sm:grid-cols-[150px_1fr_1fr_auto] sm:items-end" aria-label={t("knowledgeBase.categories.add_form")}>
        <Field label={t("common:actions.add")}>
          <NativeSelect value={form.kind} onChange={(e) => setForm((f) => ({ ...f, kind: e.target.value }))}>
            <option value="category">{t("knowledgeBase.categories.kind_category")}</option>
            <option value="section">{t("knowledgeBase.categories.kind_section")}</option>
          </NativeSelect>
        </Field>
        {form.kind === "section" && (
          <Field label={t("knowledgeBase.categories.in_category")}>
            <NativeSelect value={form.category_id} onChange={(e) => setForm((f) => ({ ...f, category_id: e.target.value }))}>
              <option value="">{t("knowledgeBase.categories.choose")}</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </NativeSelect>
          </Field>
        )}
        <Field label={t("knowledgeBase.categories.name")}><Input value={form.name} maxLength={80} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} /></Field>
        {form.kind === "category" && <Field label={t("knowledgeBase.categories.description_label")}><Input value={form.description} maxLength={300} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} /></Field>}
        <Button type="submit" disabled={busy || form.name.trim().length < 2 || (form.kind === "section" && !form.category_id)}>{t("common:actions.add")}</Button>
      </form>
    </Section>
  );
}
