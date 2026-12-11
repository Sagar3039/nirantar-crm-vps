/**
 * Funnel / website editor: pages (funnel steps), a section library, drag-to-reorder layers, a side-panel
 * inspector for content + style, desktop/mobile canvas, page SEO, site settings + custom domain, publish.
 * Edits the `Site` doc; publishing calls the publishSite callable which writes the public SitePage snapshots.
 */
import AiAssistMenu from "@/components/ai/AiAssistMenu";
import { bookingCalendars } from "@/lib/appointmentsStore";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowLeft, ArrowUp, Copy, ExternalLink, GripVertical, Loader2, Monitor, Plus, Rocket, Save, Settings2, Smartphone, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EmptyState, Field, FormDialog, NativeSelect, Page, PageHeader, Segmented, StatusPill } from "@/components/app/kit";
import { confirmAction, promptText } from "@/components/app/confirm";
import { cn } from "@/lib/utils";
import { DateTimePicker } from "@/components/ui/date-time-picker";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import SiteRenderer from "./SiteRenderer";
import * as sitesPg from "@/lib/sitesApi";
import { vpsDnsRecords } from "@/lib/sitesApiModel";
import { FONTS, PADDINGS, SECTION_LIBRARY, WIDTHS, duplicateSection, newPage, newSection, sectionDef, sitePath, slugify, videoEmbedUrl } from "./blockLibrary";
import { uid } from "./formModel";
import { useTranslation, Trans } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";
import { ColorInput, ImageInput, ItemsInput, LinkInput, TextArea, TextInput, Toggle, copyText, inputCls, isoToLocalInput, localInputToIso } from "./editorControls";

const clone = (v) => JSON.parse(JSON.stringify(v));
const MAX_DOC_BYTES = 900_000;

function editable(site) {
  const { name, slug, type, theme, pages, domain } = site || {};
  return { name, slug, type, theme, pages, domain };
}

function DomainPanel({ value, onChange, accountId, siteSlug, siteId }) {
  const { t } = useTranslation("sites");
  const domain = String(value || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  const valid = !domain || /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain);
  const [status, setStatus] = useState(null);
  // Firebase-zero: custom domains point at the VPS (Caddy on-demand TLS); Firebase Hosting is retired.
  // VPS: the records point at this server (targets from the API); the last check's problem, and a "Check now".
  const [vpsInfo, setVpsInfo] = useState({ targets: [], error: null, checking: false });
  const applyClaim = (d) => {
    setStatus(d && !d.taken ? (d.verified ? "connected" : "pending") : "unsaved");
    setVpsInfo((v) => ({ ...v, error: d && !d.taken && !d.verified ? d.last_check_error || null : null }));
  };
  useEffect(() => {
    let off = false;
    setStatus(null);
    if (!domain || !valid) return undefined;
    sitesPg.siteDomainInfo(accountId, domain)
      .then(({ domain: d, targets }) => { if (off) return; setVpsInfo((v) => ({ ...v, targets })); applyClaim(d); })
      .catch(() => !off && setStatus("unknown"));
    return () => { off = true; };
  }, [domain, valid]);
  const checkNow = async () => {
    setVpsInfo((v) => ({ ...v, checking: true }));
    try { applyClaim((await sitesPg.verifySiteDomain(accountId, siteId)).domain); } catch (err) { setVpsInfo((v) => ({ ...v, error: err?.message || t("editor.domain.check_failed") })); }
    setVpsInfo((v) => ({ ...v, checking: false }));
  };
  const vpsRecords = vpsDnsRecords(domain, vpsInfo.targets);
  return (
    <div className="space-y-3">
      <Field label={t("editor.domain.label")} hint={t("editor.domain.hint")} error={valid ? null : t("editor.domain.invalid")}>
        <input type="text" className={inputCls} spellCheck={false} autoComplete="off" value={value || ""} onChange={(e) => onChange(e.target.value.trim().toLowerCase())} placeholder="www.example.com" />
      </Field>
      {domain && valid ? (
        <div className="rounded-lg border border-line bg-surface-2 p-3 text-[12.5px] text-ink-2">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="font-medium text-ink">{t("editor.domain.dns_records")}</span>
            {status === "connected" ? <StatusPill tone="green">{t("editor.domain.status.connected")}</StatusPill> : status === "pending" ? <StatusPill tone="amber">{t("editor.domain.status.pending")}</StatusPill> : <StatusPill tone="neutral">{t("editor.domain.status.not_requested")}</StatusPill>}
          </div>
          <p className="mb-2 text-ink-3">{t("editor.domain.instructions")}</p>
          {vpsRecords.length ? (
            <table className="w-full font-mono text-[12px]">
              <thead><tr className="text-left text-ink-3"><th className="py-1 font-normal">{t("editor.domain.columns.type")}</th><th className="py-1 font-normal">{t("editor.domain.columns.host")}</th><th className="py-1 font-normal">{t("editor.domain.columns.value")}</th></tr></thead>
              <tbody>
                {vpsRecords.map((r) => <tr key={`${r.type}${r.value}`}><td className="py-1">{r.type}</td><td className="py-1">{r.host}</td><td className="py-1 break-all">{r.value}</td></tr>)}
              </tbody>
            </table>
          ) : <p className="text-ink-3">{t("editor.domain.not_set_up")}</p>}
          {status === "pending" && vpsInfo.error ? <p className="mt-2 text-amber-300">{t("editor.domain.last_check", { error: vpsInfo.error })}</p> : null}
          {status === "pending" && siteId ? (
            <button type="button" className="mt-2 text-[12px] font-medium text-blue-300 underline-offset-4 hover:underline disabled:opacity-60" onClick={checkNow} disabled={vpsInfo.checking}>{vpsInfo.checking ? t("editor.domain.checking") : t("editor.domain.check_now")}</button>
          ) : null}
          <p className="mt-2 text-ink-3"><Trans t={t} i18nKey="editor.domain.until_then" values={{ url: `${window.location.origin}${sitePath(accountId, siteSlug)}` }} components={{ code: <span className="font-mono text-ink-2" /> }} /></p>
        </div>
      ) : null}
    </div>
  );
}

export default function SiteEditor({ accountId, siteId, onBack }) {
  const { t } = useTranslation("sites");
  const [saved, setSaved] = useState(null);
  const [draft, setDraft] = useState(null);
  const [missing, setMissing] = useState(false);
  const [pageId, setPageId] = useState(null);
  const [selId, setSelId] = useState(null);
  const [leftTab, setLeftTab] = useState("layers");
  const [device, setDevice] = useState("desktop");
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [forms, setForms] = useState([]);
  const [calendars, setCalendars] = useState([]);
  const [stats, setStats] = useState({});
  const [drag, setDrag] = useState(null);

  const loadStats = useCallback(() => {
    sitesPg.sitePages(accountId, siteId).then((pages) => setStats(Object.fromEntries(pages.map((p) => [p.page_id, p])))).catch(() => {});
  }, [accountId, siteId]);

  useEffect(() => {
    let off = false;
    (async () => {
      try {
        const data = (await sitesPg.getSite(accountId, siteId).catch((e) => (e.status === 404 ? { site: null } : Promise.reject(e)))).site;
        if (off) return;
        if (!data || data.sub_account_id !== accountId || !["funnel", "website"].includes(data.type)) { setMissing(true); return; }
        data.pages = Array.isArray(data.pages) && data.pages.length ? data.pages : [newPage("Home")];
        data.theme = data.theme || { font: "sans", primary: "#2563eb", background: "#ffffff", text: "#0f172a" };
        data.domain = data.domain || { name: "" };
        setSaved(data);
        setDraft(clone(data));
        setPageId(data.pages[0].id);
      } catch (err) {
        console.error(err);
        if (!off) setMissing(true);
      }
    })();
    sitesPg.listForms(accountId)
      .then((list) => !off && setForms(list)).catch(() => {});
    bookingCalendars(accountId).then((list) => !off && setCalendars(list)).catch(() => {});
    loadStats();
    return () => { off = true; };
  }, [accountId, siteId, loadStats]);

  const dirty = useMemo(() => saved && draft && JSON.stringify(editable(saved)) !== JSON.stringify(editable(draft)), [saved, draft]);
  const formsById = useMemo(() => Object.fromEntries(forms.map((f) => [f.id, f])), [forms]);

  useEffect(() => {
    if (!dirty) return undefined;
    const h = (e) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  const mutate = useCallback((fn) => setDraft((d) => { const n = clone(d); fn(n); return n; }), []);

  if (missing) {
    return <Page><EmptyState title={t("editor.not_found.title")} body={t("editor.not_found.body")} action={<Button variant="outline" size="sm" onClick={onBack}>{t("editor.not_found.back")}</Button>} /></Page>;
  }
  if (!draft) {
    return (
      <Page width="full" className="gap-4">
        <SkeletonGroup label={t("editor.loading")} className="flex flex-col gap-4">
          <div className="flex items-end justify-between gap-6">
            <div className="space-y-2.5"><Skeleton className="h-2.5 w-24" /><Skeleton className="h-6 w-56" /><Skeleton className="h-2.5 w-40 opacity-60" /></div>
            <Skeleton className="h-8 w-40 rounded-lg" />
          </div>
          <div className="grid gap-4 xl:grid-cols-[260px_minmax(0,1fr)_340px]">
            <div className="panel hidden space-y-3 p-3 xl:block">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-10 w-full rounded-lg" />)}</div>
            <div className="panel space-y-6 p-6">
              <Skeleton className="mx-auto h-7 w-1/2" />
              <Skeleton className="mx-auto h-3 w-2/3 opacity-60" />
              <Skeleton className="h-64 w-full rounded-xl" />
              <div className="grid grid-cols-3 gap-4">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-28 rounded-xl" />)}</div>
            </div>
            <div className="panel hidden space-y-5 p-5 xl:block">{[0, 1, 2, 3].map((i) => <div key={i} className="space-y-2"><Skeleton className="h-2.5 w-20" /><Skeleton className="h-9 w-full rounded-lg" /></div>)}</div>
          </div>
        </SkeletonGroup>
      </Page>
    );
  }

  const page = draft.pages.find((p) => p.id === pageId) || draft.pages[0];
  const pageIdx = draft.pages.findIndex((p) => p.id === page.id);
  const section = page.sections.find((s) => s.id === selId) || null;
  const def = section ? sectionDef(section.type) : null;
  const isFunnel = draft.type === "funnel";
  const pagesForLinks = draft.pages.map((p) => ({ id: p.id, name: p.name, slug: slugify(p.slug || p.name, "page") }));

  const withPage = (fn) => mutate((d) => { const p = d.pages.find((x) => x.id === page.id); fn(p, d); });
  const updateSection = (patch) => withPage((p) => { p.sections = p.sections.map((s) => (s.id === selId ? { ...s, ...patch } : s)); });
  const setProp = (k, v) => updateSection({ props: { ...section.props, [k]: v } });
  const setStyle = (k, v) => updateSection({ style: { ...section.style, [k]: v } });

  const addSection = (type) => {
    const sec = newSection(type);
    withPage((p) => {
      const i = selId ? p.sections.findIndex((s) => s.id === selId) + 1 : p.sections.length;
      p.sections.splice(i > 0 ? i : p.sections.length, 0, sec);
    });
    setSelId(sec.id);
    setLeftTab("layers");
  };
  const moveSection = (id, delta) => withPage((p) => {
    const i = p.sections.findIndex((s) => s.id === id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= p.sections.length) return;
    const [x] = p.sections.splice(i, 1);
    p.sections.splice(j, 0, x);
  });
  const duplicate = (id) => {
    const src = page.sections.find((s) => s.id === id);
    const copy = duplicateSection(src);
    withPage((p) => { p.sections.splice(p.sections.findIndex((s) => s.id === id) + 1, 0, copy); });
    setSelId(copy.id);
  };
  const removeSection = (id) => {
    withPage((p) => { p.sections = p.sections.filter((s) => s.id !== id); });
    if (selId === id) setSelId(null);
    toast(t("editor.toasts.section_removed"), { action: { label: t("common:actions.undo"), onClick: () => setDraft(clone(draft)) } });
  };
  const dropSection = (beforeId) => {
    if (!drag) return;
    withPage((p) => {
      const i = p.sections.findIndex((s) => s.id === drag);
      if (i < 0) return;
      const [x] = p.sections.splice(i, 1);
      const j = beforeId ? p.sections.findIndex((s) => s.id === beforeId) : p.sections.length;
      p.sections.splice(j < 0 ? p.sections.length : j, 0, x);
    });
    setDrag(null);
  };

  const addPage = async () => {
    const name = await promptText({ title: isFunnel ? t("editor.pages.add_step") : t("editor.pages.add_page"), label: t("editor.fields.name"), placeholder: isFunnel ? t("editor.pages.step_placeholder") : t("editor.pages.page_placeholder"), confirmText: isFunnel ? t("editor.pages.add_step") : t("editor.pages.add_page") });
    if (!name) return;
    const used = new Set(draft.pages.map((p) => slugify(p.slug || p.name)));
    let slug = slugify(name, "page");
    for (let n = 2; used.has(slug); n++) slug = `${slugify(name, "page")}-${n}`;
    const p = { ...newPage(name, [newSection("hero"), newSection("footer")]), slug };
    mutate((d) => { d.pages.push(p); });
    setPageId(p.id);
    setSelId(null);
  };
  const duplicatePage = (id) => {
    const src = draft.pages.find((p) => p.id === id);
    const copy = { ...clone(src), id: uid("p"), name: `${src.name} (copy)`, slug: `${slugify(src.slug || src.name, "page")}-copy` };
    copy.sections = copy.sections.map((s) => ({ ...s, id: uid("s") }));
    mutate((d) => { d.pages.splice(d.pages.findIndex((p) => p.id === id) + 1, 0, copy); });
    setPageId(copy.id);
    setSelId(null);
  };
  const removePage = async (id) => {
    if (draft.pages.length <= 1) return toast.error(t("editor.toasts.need_one_page"));
    const p = draft.pages.find((x) => x.id === id);
    if (!(await confirmAction({ title: t("editor.confirm.delete_page.title", { name: p.name }), description: t("editor.confirm.delete_page.body"), confirmText: t("editor.confirm.delete_page.confirm"), tone: "danger" }))) return;
    mutate((d) => { d.pages = d.pages.filter((x) => x.id !== id); });
    if (pageId === id) { setPageId(draft.pages.find((x) => x.id !== id).id); setSelId(null); }
  };
  const movePage = (id, delta) => mutate((d) => {
    const i = d.pages.findIndex((p) => p.id === id);
    const j = i + delta;
    if (j < 0 || j >= d.pages.length) return;
    const [x] = d.pages.splice(i, 1);
    d.pages.splice(j, 0, x);
  });

  const validate = () => {
    if (!draft.name?.trim()) return t("editor.validation.name");
    if (!slugify(draft.slug)) return t("editor.validation.slug");
    const slugs = draft.pages.map((p) => slugify(p.slug || p.name, "page"));
    const dup = slugs.find((s, i) => slugs.indexOf(s) !== i);
    if (dup) return t("editor.validation.duplicate_slug", { slug: dup });
    return null;
  };

  const save = async ({ quiet = false } = {}) => {
    const problem = validate();
    if (problem) { toast.error(problem); return false; }
    const payload = {
      ...editable(draft),
      slug: slugify(draft.slug),
      pages: draft.pages.map((p) => ({ ...p, slug: slugify(p.slug || p.name, "page") })),
      domain: { ...(draft.domain || {}), name: String(draft.domain?.name || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "") },
      updated_at: new Date().toISOString(),
    };
    if (JSON.stringify(payload).length > MAX_DOC_BYTES) { toast.error(t("editor.toasts.too_large")); return false; }
    setSaving(true);
    try {
      const { updated_at: _u, ...body } = payload;
      const site = await sitesPg.saveSite(accountId, siteId, body);
      const next = { ...draft, ...payload, version: site.version, updated_at: site.updated_at };
      setSaved(clone(next));
      setDraft(next);
      if (!quiet) toast.success(t("editor.toasts.saved"));
      return true;
    } catch (err) {
      console.error(err);
      toast.error(err?.code === "permission-denied" ? t("editor.toasts.save_no_permission") : t("editor.toasts.save_failed"));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const publish = async () => {
    if (dirty && !(await save({ quiet: true }))) return;
    setPublishing(true);
    try {
      const res = { data: await sitesPg.publishSite(accountId, siteId) }; // the VPS (no publishSite function)
      const url = `${window.location.origin}${res.data.path}`;
      setSaved((s) => ({ ...s, status: "published", published_slug: res.data.slug, published_at: new Date().toISOString() }));
      setDraft((d) => ({ ...d, status: "published", published_slug: res.data.slug }));
      toast.success(t("editor.toasts.published"), { description: url, action: { label: t("common:actions.open"), onClick: () => window.open(url, "_blank", "noopener") } });
      if (res.data.domain_warning) toast.warning(res.data.domain_warning);
      loadStats();
    } catch (err) {
      console.error(err);
      toast.error(err?.message?.replace(/^FirebaseError:\s*/, "") || t("editor.toasts.publish_failed"));
    } finally {
      setPublishing(false);
    }
  };

  const unpublish = async () => {
    if (!(await confirmAction({ title: t("editor.confirm.unpublish.title", { name: draft.name }), description: t("editor.confirm.unpublish.body"), confirmText: t("editor.confirm.unpublish.confirm"), tone: "danger" }))) return;
    try {
      await sitesPg.unpublishSite(accountId, siteId); // the VPS (no unpublishSite function)
      setSaved((s) => ({ ...s, status: "draft" }));
      setDraft((d) => ({ ...d, status: "draft" }));
      toast.success(t("editor.toasts.unpublished"));
    } catch (err) {
      toast.error(err?.message || t("editor.toasts.unpublish_failed"));
    }
  };

  const back = async () => {
    if (dirty && !(await confirmAction({ title: t("editor.confirm.leave.title"), description: t("editor.confirm.leave.body"), confirmText: t("editor.confirm.leave.confirm"), tone: "danger" }))) return;
    onBack();
  };

  const published = saved.status === "published" && saved.published_slug;
  const liveUrl = published ? `${window.location.origin}${sitePath(accountId, saved.published_slug, slugify(page.slug || page.name, "page"))}` : null;
  // The site's sitemap: on its connected domain once one is set, else under its /s/ link (functions/src/sites/api.js).
  const siteDomain = String(saved.domain?.name || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  const sitemapUrl = published ? (siteDomain ? `https://${siteDomain}/api/sitesPublic/sitemap.xml` : `${window.location.origin}${sitePath(accountId, saved.published_slug)}/sitemap.xml`) : "";
  const pageStats = stats[page.id] || {};

  const renderField = (f, value, onChange) => {
    switch (f.kind) {
      case "textarea": return (
        <div className="space-y-1">
          <div className="flex justify-end"><AiAssistMenu accountId={accountId} value={value || ""} onChange={onChange} surface="sites" channel="general" label="AI" /></div>
          <TextArea value={value} onChange={onChange} rows={f.rows || 3} />
        </div>
      );
      case "link": return <LinkInput value={value} onChange={onChange} pages={pagesForLinks} />;
      case "image": return <ImageInput value={value} onChange={onChange} accountId={accountId} folder={siteId} />;
      case "video": return (
        <div className="space-y-1">
          <input type="url" className={inputCls} value={value || ""} onChange={(e) => onChange(e.target.value.trim())} placeholder="https://www.youtube.com/watch?v=…" />
          {value && !videoEmbedUrl(value) ? <p className="text-[12px] text-amber-300">{t("editor.inspector.video_unsupported")}</p> : null}
        </div>
      );
      case "datetime": return <DateTimePicker aria-label={f.label} value={isoToLocalInput(value)} onChange={(v) => onChange(localInputToIso(v))} />;
      case "select": return <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value)}>{f.options.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}</NativeSelect>;
      case "toggle": return <Toggle checked={value} onChange={onChange} label={t("common:actions.yes")} />;
      case "form": return (
        <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value)}>
          <option value="">{t("editor.inspector.choose_form")}</option>
          {forms.map((x) => <option key={x.id} value={x.id}>{x.status === "draft" ? t("editor.inspector.draft_suffix", { name: x.name }) : x.name}</option>)}
        </NativeSelect>
      );
      case "calendar": return (
        <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value)}>
          <option value="">{t("editor.inspector.choose_calendar")}</option>
          {calendars.map((c) => <option key={c.id} value={c.slug || c.id}>{c.active === false ? t("editor.inspector.inactive_suffix", { name: c.name }) : c.name}</option>)}
        </NativeSelect>
      );
      case "items": return <ItemsInput items={value || []} onChange={onChange} itemFields={f.itemFields} itemLabel={f.itemLabel} newItem={f.newItem} renderField={renderField} />;
      default: return (
        <div className="flex items-center gap-1">
          <TextInput value={value} onChange={onChange} />
          <AiAssistMenu accountId={accountId} value={value || ""} onChange={onChange} surface="sites" channel="general" />
        </div>
      );
    }
  };

  return (
    <Page width="full" className="gap-4">
      <PageHeader
        eyebrow={<button type="button" onClick={back} className="inline-flex items-center gap-1 text-ink-3 transition-colors hover:text-ink"><ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />{isFunnel ? t("editor.header.back_funnels") : t("editor.header.back_websites")}</button>}
        title={draft.name || t("editor.header.untitled")}
        description={t(isFunnel ? "editor.header.funnel_summary" : "editor.header.website_summary", { count: draft.pages.length, slug: slugify(draft.slug) || "slug" })}
        actions={
          <>
            <StatusPill tone={published ? "green" : "neutral"}>{published ? t("editor.status.published") : t("editor.status.draft")}</StatusPill>
            <Segmented aria-label={t("editor.header.preview_device")} value={device} onChange={setDevice} items={[{ key: "desktop", label: <span className="inline-flex items-center gap-1.5"><Monitor aria-hidden="true" className="h-3.5 w-3.5" />{t("editor.header.desktop")}</span> }, { key: "mobile", label: <span className="inline-flex items-center gap-1.5"><Smartphone aria-hidden="true" className="h-3.5 w-3.5" />{t("editor.header.mobile")}</span> }]} />
            <Button variant="outline" size="sm" onClick={() => setSettingsOpen(true)}><Settings2 aria-hidden="true" />{t("editor.header.settings")}</Button>
            {liveUrl ? <Button variant="outline" size="sm" asChild><a href={liveUrl} target="_blank" rel="noopener noreferrer"><ExternalLink aria-hidden="true" />{t("editor.header.view_live")}</a></Button> : null}
            <Button variant="outline" size="sm" onClick={() => save()} disabled={saving || !dirty}>
              {saving ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Save aria-hidden="true" />}
              {saving ? t("common:status.saving") : dirty ? t("common:actions.save") : t("common:status.saved")}
            </Button>
            <Button size="sm" onClick={publish} disabled={publishing || saving}>
              {publishing ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Rocket aria-hidden="true" />}
              {publishing ? t("editor.header.publishing") : published ? t("editor.header.publish_changes") : t("editor.header.publish")}
            </Button>
          </>
        }
      />

      <div className="grid gap-4 xl:grid-cols-[260px_minmax(0,1fr)_340px]">
        {/* Left: pages, layers, library */}
        <aside className="panel flex max-h-[calc(100vh-190px)] min-h-[420px] flex-col overflow-hidden">
          <div className="border-b border-line p-2">
            <Segmented aria-label={t("editor.left.label")} className="w-full [&>button]:flex-1" value={leftTab} onChange={setLeftTab} items={[{ key: "pages", label: isFunnel ? t("editor.left.steps") : t("editor.left.pages") }, { key: "layers", label: t("editor.left.sections") }, { key: "add", label: t("editor.left.add") }]} />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            {leftTab === "pages" && (
              <>
                <ol className="space-y-1">
                  {draft.pages.map((p, i) => {
                    const st = stats[p.id] || {};
                    return (
                      <li key={p.id} className={cn("group rounded-lg border px-2 py-1.5 transition-colors", p.id === page.id ? "border-primary/40 bg-surface-3" : "border-transparent hover:bg-surface-2")}>
                        <div className="flex items-center gap-1">
                          <button type="button" onClick={() => { setPageId(p.id); setSelId(null); }} className="min-w-0 flex-1 text-left">
                            <span className="block truncate text-[13px] font-medium text-ink">{isFunnel ? `${i + 1}. ` : ""}{p.name}</span>
                            <span className="block truncate font-mono text-[11.5px] text-ink-3">/{slugify(p.slug || p.name, "page")}</span>
                            {st.views || st.conversions ? <span className="block text-[11.5px] tabular-nums text-ink-3">{t("editor.pages.stats", { views: formatNumber(st.views || 0), optins: formatNumber(st.conversions || 0) })}</span> : null}
                          </button>
                          <span className="flex flex-col opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
                            <Button variant="ghost" size="icon" className="h-6 w-6" aria-label={t("editor.pages.move_up", { name: p.name })} disabled={i === 0} onClick={() => movePage(p.id, -1)}><ArrowUp aria-hidden="true" /></Button>
                            <Button variant="ghost" size="icon" className="h-6 w-6" aria-label={t("editor.pages.move_down", { name: p.name })} disabled={i === draft.pages.length - 1} onClick={() => movePage(p.id, 1)}><ArrowDown aria-hidden="true" /></Button>
                          </span>
                          <span className="flex flex-col opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
                            <Button variant="ghost" size="icon" className="h-6 w-6" aria-label={t("editor.pages.duplicate", { name: p.name })} onClick={() => duplicatePage(p.id)}><Copy aria-hidden="true" /></Button>
                            <Button variant="ghost" size="icon" className="h-6 w-6 hover:text-red-300" aria-label={t("editor.pages.delete", { name: p.name })} onClick={() => removePage(p.id)}><Trash2 aria-hidden="true" /></Button>
                          </span>
                        </div>
                      </li>
                    );
                  })}
                </ol>
                <Button variant="outline" size="sm" className="mt-2 w-full" onClick={addPage}><Plus aria-hidden="true" />{isFunnel ? t("editor.pages.add_step") : t("editor.pages.add_page")}</Button>
              </>
            )}
            {leftTab === "layers" && (
              <>
                <p className="px-1 pb-2 text-[12px] text-ink-3">{t("editor.layers.drag_hint", { name: page.name })}</p>
                {page.sections.length === 0 ? (
                  <p className="px-1 py-6 text-center text-[12.5px] text-ink-3">{t("editor.layers.empty")}</p>
                ) : (
                  <ul className="space-y-1" onDragOver={(e) => drag && e.preventDefault()} onDrop={(e) => { e.preventDefault(); dropSection(null); }}>
                    {page.sections.map((s, i) => (
                      <li
                        key={s.id}
                        draggable
                        onDragStart={(e) => { setDrag(s.id); e.dataTransfer.effectAllowed = "move"; }}
                        onDragEnd={() => setDrag(null)}
                        onDragOver={(e) => { if (drag) { e.preventDefault(); e.stopPropagation(); } }}
                        onDrop={(e) => { e.preventDefault(); e.stopPropagation(); dropSection(s.id); }}
                        className={cn("group flex items-center gap-1.5 rounded-lg px-1.5 py-1.5 transition-colors", s.id === selId ? "bg-surface-3" : "hover:bg-surface-2", drag === s.id && "opacity-50")}
                      >
                        <GripVertical aria-hidden="true" className="h-4 w-4 shrink-0 cursor-grab text-ink-4" />
                        <button type="button" onClick={() => setSelId(s.id)} className="min-w-0 flex-1 truncate text-left text-[13px] text-ink-2 hover:text-ink">
                          {sectionDef(s.type)?.label}
                          <span className="ml-1.5 text-ink-4">{String(s.props?.heading || s.props?.text || "").slice(0, 24)}</span>
                        </button>
                        <span className="flex opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
                          <Button variant="ghost" size="icon" className="h-6 w-6" aria-label={t("editor.pages.move_up", { name: sectionDef(s.type)?.label })} disabled={i === 0} onClick={() => moveSection(s.id, -1)}><ArrowUp aria-hidden="true" /></Button>
                          <Button variant="ghost" size="icon" className="h-6 w-6" aria-label={t("editor.pages.move_down", { name: sectionDef(s.type)?.label })} disabled={i === page.sections.length - 1} onClick={() => moveSection(s.id, 1)}><ArrowDown aria-hidden="true" /></Button>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
            {leftTab === "add" && (
              <ul className="space-y-1">
                {SECTION_LIBRARY.map((d) => (
                  <li key={d.type}>
                    <button type="button" onClick={() => addSection(d.type)} className="flex w-full items-start gap-2 rounded-lg px-2 py-2 text-left transition-colors hover:bg-surface-3">
                      <Plus aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-4" />
                      <span className="min-w-0">
                        <span className="block text-[13px] font-medium text-ink">{d.label}</span>
                        <span className="block text-[12px] text-ink-3">{d.description}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </aside>

        {/* Canvas */}
        <div className="panel max-h-[calc(100vh-190px)] min-h-[420px] overflow-y-auto bg-surface-2 p-4">
          <div className={cn("mx-auto overflow-hidden rounded-lg border border-line-2 bg-white transition-[max-width] duration-200", device === "mobile" ? "max-w-[390px]" : "max-w-none")}>
            <SiteRenderer
              sections={page.sections}
              theme={draft.theme}
              accountId={accountId}
              device={device === "mobile" ? "mobile" : "auto"}
              forms={formsById}
              ctx={{ preview: true, basePath: "", nextSlug: draft.pages[pageIdx + 1] ? slugify(draft.pages[pageIdx + 1].slug || draft.pages[pageIdx + 1].name) : "" }}
              editor={{ selectedId: selId, onSelect: setSelId }}
            />
          </div>
        </div>

        {/* Inspector */}
        <aside className="panel max-h-[calc(100vh-190px)] min-h-[420px] overflow-y-auto">
          {section ? (
            <div>
              <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-line bg-surface-1 px-4 py-3">
                <h2 className="text-[14px] font-semibold text-ink">{def?.label}</h2>
                <span className="flex items-center">
                  <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={t("editor.inspector.move_up")} onClick={() => moveSection(section.id, -1)}><ArrowUp aria-hidden="true" /></Button>
                  <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={t("editor.inspector.move_down")} onClick={() => moveSection(section.id, 1)}><ArrowDown aria-hidden="true" /></Button>
                  <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={t("editor.inspector.duplicate")} onClick={() => duplicate(section.id)}><Copy aria-hidden="true" /></Button>
                  <Button variant="ghost" size="icon" className="h-7 w-7 hover:text-red-300" aria-label={t("editor.inspector.delete")} onClick={() => removeSection(section.id)}><Trash2 aria-hidden="true" /></Button>
                </span>
              </div>
              <div className="space-y-4 p-4">
                <p className="eyebrow">{t("editor.inspector.content")}</p>
                {def?.fields.map((f) => (
                  <Field key={`${section.id}-${f.key}`} label={f.label} hint={f.hint}>
                    {renderField(f, section.props?.[f.key], (v) => setProp(f.key, v))}
                  </Field>
                ))}
                {section.type === "form" && section.props?.after_submit === "next" && !draft.pages[pageIdx + 1] ? <p className="text-[12px] text-amber-300">{isFunnel ? t("editor.inspector.last_step") : t("editor.inspector.last_page")}</p> : null}
                {section.type === "form" && !forms.length ? <p className="text-[12px] text-ink-3">{t("editor.inspector.no_forms")}</p> : null}
                <div className="border-t border-line pt-4"><p className="eyebrow">{t("editor.inspector.style")}</p></div>
                <Field label={t("editor.style.background")}><ColorInput allowEmpty value={section.style?.background} onChange={(v) => setStyle("background", v)} /></Field>
                <Field label={t("editor.style.background_image")}><ImageInput value={section.style?.background_image} onChange={(v) => setStyle("background_image", v)} accountId={accountId} folder={siteId} /></Field>
                <Field label={t("editor.style.text_color")}><ColorInput allowEmpty value={section.style?.text} onChange={(v) => setStyle("text", v)} /></Field>
                <Field label={t("editor.style.accent_color")}><ColorInput allowEmpty value={section.style?.accent} onChange={(v) => setStyle("accent", v)} /></Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label={t("editor.style.spacing")}><NativeSelect value={section.style?.padding || "lg"} onChange={(e) => setStyle("padding", e.target.value)}>{PADDINGS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}</NativeSelect></Field>
                  <Field label={t("editor.style.width")}><NativeSelect value={section.style?.width || "normal"} onChange={(e) => setStyle("width", e.target.value)}>{WIDTHS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}</NativeSelect></Field>
                  <Field label={t("editor.style.alignment")}><NativeSelect value={section.style?.align || "center"} onChange={(e) => setStyle("align", e.target.value)}><option value="center">{t("editor.style.center")}</option><option value="left">{t("editor.style.left")}</option></NativeSelect></Field>
                  <Field label={t("editor.style.font")}><NativeSelect value={section.style?.font || ""} onChange={(e) => setStyle("font", e.target.value)}><option value="">{t("editor.style.site_font")}</option>{FONTS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}</NativeSelect></Field>
                </div>
              </div>
            </div>
          ) : (
            <div>
              <div className="border-b border-line px-4 py-3"><h2 className="text-[14px] font-semibold text-ink">{isFunnel ? t("editor.page_settings.step_title") : t("editor.page_settings.page_title")}</h2></div>
              <div className="space-y-4 p-4">
                <Field label={t("editor.fields.name")}><TextInput value={page.name} onChange={(v) => withPage((p) => { p.name = v; })} /></Field>
                <Field label={t("editor.fields.slug")} hint={`/s/…/${slugify(draft.slug) || "site"}/${slugify(page.slug || page.name, "page")}`}>
                  <TextInput spellCheck={false} value={page.slug} onChange={(v) => withPage((p) => { p.slug = v.toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 60); })} />
                </Field>
                <div className="border-t border-line pt-4"><p className="eyebrow">{t("editor.page_settings.seo")}</p></div>
                <Field label={t("editor.page_settings.seo_title")} hint={t("editor.page_settings.chars_recommended", { used: (page.seo?.title || "").length, max: 60 })}><TextInput value={page.seo?.title} onChange={(v) => withPage((p) => { p.seo = { ...(p.seo || {}), title: v.slice(0, 120) }; })} placeholder={page.name} /></Field>
                <Field label={t("editor.page_settings.seo_description")} hint={t("editor.page_settings.chars_recommended", { used: (page.seo?.description || "").length, max: 160 })}><TextArea value={page.seo?.description} onChange={(v) => withPage((p) => { p.seo = { ...(p.seo || {}), description: v.slice(0, 300) }; })} /></Field>
                <Field label={t("editor.page_settings.og_image")} hint={t("editor.page_settings.og_image_hint")}><ImageInput value={page.seo?.og_image} onChange={(v) => withPage((p) => { p.seo = { ...(p.seo || {}), og_image: v }; })} accountId={accountId} folder={siteId} /></Field>
                <Field label={t("editor.page_settings.search_engines")} hint={t("editor.page_settings.search_engines_hint")}>
                  <Toggle id="page-noindex" checked={page.seo?.noindex === true} onChange={(v) => withPage((p) => { p.seo = { ...(p.seo || {}), noindex: v }; })} label={t("editor.page_settings.noindex")} />
                </Field>
                {published ? (
                  <p className="text-[12px] text-ink-3">
                    {t("editor.page_settings.sitemap")}{" "}
                    <a className="break-all font-mono text-ink-2 underline underline-offset-2" href={sitemapUrl} target="_blank" rel="noopener noreferrer">{sitemapUrl}</a>
                  </p>
                ) : null}
                <div className="border-t border-line pt-4"><p className="eyebrow">{t("editor.stats.title")}</p></div>
                <dl className="grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-lg border border-line p-2"><dt className="text-[11.5px] text-ink-3">{t("editor.stats.views")}</dt><dd className="text-[18px] font-semibold tabular-nums text-ink">{formatNumber(pageStats.views || 0)}</dd></div>
                  <div className="rounded-lg border border-line p-2"><dt className="text-[11.5px] text-ink-3">{t("editor.stats.optins")}</dt><dd className="text-[18px] font-semibold tabular-nums text-ink">{formatNumber(pageStats.conversions || 0)}</dd></div>
                  <div className="rounded-lg border border-line p-2"><dt className="text-[11.5px] text-ink-3">{t("editor.stats.rate")}</dt><dd className="text-[18px] font-semibold tabular-nums text-ink">{pageStats.views ? `${Math.round(((pageStats.conversions || 0) / pageStats.views) * 100)}%` : "—"}</dd></div>
                </dl>
                <p className="text-[12px] text-ink-3">{t("editor.stats.explainer")}</p>
                {liveUrl ? <Button variant="outline" size="sm" className="w-full" onClick={() => copyText(liveUrl, t("editor.stats.link_copied"))}><Copy aria-hidden="true" />{t("editor.stats.copy_link")}</Button> : null}
              </div>
            </div>
          )}
        </aside>
      </div>

      <FormDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        title={isFunnel ? t("editor.settings.funnel_title") : t("editor.settings.website_title")}
        description={t("editor.settings.description")}
        size="lg"
        onSubmit={() => setSettingsOpen(false)}
        submitText={t("common:actions.done")}
        footerStart={published ? <Button type="button" variant="ghost" className="text-red-300 hover:text-red-200" onClick={unpublish}>{t("editor.settings.unpublish")}</Button> : null}
      >
        <div className="space-y-4">
          <Field label={t("editor.fields.name")} required><TextInput value={draft.name} onChange={(v) => mutate((d) => { d.name = v; })} /></Field>
          <Field label={t("editor.fields.slug")} required hint={`${window.location.origin}/s/${accountId}/${slugify(draft.slug) || "…"}`}>
            <TextInput spellCheck={false} value={draft.slug} onChange={(v) => mutate((d) => { d.slug = v.toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 60); })} />
          </Field>
          <Field label={t("editor.settings.type")} hint={t("editor.settings.type_hint")}>
            <NativeSelect value={draft.type} onChange={(e) => mutate((d) => { d.type = e.target.value; })}>
              <option value="funnel">{t("editor.settings.funnel")}</option>
              <option value="website">{t("editor.settings.website")}</option>
            </NativeSelect>
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("editor.style.font")}><NativeSelect value={draft.theme.font || "sans"} onChange={(e) => mutate((d) => { d.theme.font = e.target.value; })}>{FONTS.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</NativeSelect></Field>
            <Field label={t("editor.settings.brand_color")}><ColorInput value={draft.theme.primary} onChange={(v) => mutate((d) => { d.theme.primary = v; })} /></Field>
            <Field label={t("editor.settings.page_background")}><ColorInput value={draft.theme.background} onChange={(v) => mutate((d) => { d.theme.background = v; })} /></Field>
            <Field label={t("editor.style.text_color")}><ColorInput value={draft.theme.text} onChange={(v) => mutate((d) => { d.theme.text = v; })} /></Field>
          </div>
          <div className="border-t border-line pt-4">
            <DomainPanel value={draft.domain?.name} onChange={(v) => mutate((d) => { d.domain = { ...(d.domain || {}), name: v, requested_at: d.domain?.requested_at || new Date().toISOString() }; })} accountId={accountId} siteSlug={slugify(draft.slug)} siteId={siteId} />
          </div>
        </div>
      </FormDialog>
    </Page>
  );
}
