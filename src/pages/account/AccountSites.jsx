/**
 * Sites: funnels, websites and forms for one sub-account (GoHighLevel-style).
 *   ?tab=funnels|websites|forms   list views
 *   ?site=<id>                    funnel / website editor
 *   ?form=<id>[&view=submissions] form builder
 * Legacy `Site` docs (name + url bookmarks, no `type`) are listed as External Links under Websites.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { BarChart3, Copy, Edit2, ExternalLink, FileText, Globe, Inbox, Layers, Link2, MousePointerClick, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { auth } from "@/lib/firebase";
import { Button } from "@/components/ui/button";
import { EmptyState, Field, FormDialog, NativeSelect, Page, PageHeader, PageTabs, SearchInput, Section, StatCard, StatGrid, StatusPill, Toolbar, fieldClass } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { cn } from "@/lib/utils";
import FormBuilder from "@/components/sites/FormBuilder";
import SiteEditor from "@/components/sites/SiteEditor";
import { defaultSite, templateSite, SITE_TEMPLATES, isExternalLink, sitePath } from "@/components/sites/blockLibrary";
import { defaultForm, newStep, newField } from "@/components/sites/formModel";
import { copyText } from "@/components/sites/editorControls";
import ChatWidgetSettings from "@/components/settings/subaccount/ChatWidgetSettings";
import * as sitesPg from "@/lib/sitesApi";
import { useLiveReload } from "@/lib/liveUpdates";
import { useTranslation, Trans } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";

const inputCls = cn(fieldClass, "h-9");
const nowIso = () => new Date().toISOString();

function normalizeUrl(input) {
  let v = String(input || "").trim();
  if (!v) return { error: "url_required" };
  if (!/^[a-z][a-z0-9+.-]*:/i.test(v)) v = `https://${v}`;
  try {
    const u = new URL(v);
    if (u.protocol !== "http:" && u.protocol !== "https:") return { error: "url_protocol" };
    if (!u.hostname.includes(".")) return { error: "url_no_host" };
    return { url: u.toString() };
  } catch {
    return { error: "url_invalid" };
  }
}

// The starter questions are saved into the customer's form (shown to their visitors), so they stay as written.
function surveyStarter(name) {
  const f = defaultForm(name);
  // i18n-ignore
  const kind = { ...newField("radio"), label: "What are you looking for?", options: ["New project", "Ongoing support"], required: true };
  // i18n-ignore
  const details = { ...newField("textarea"), label: "Tell us a bit more", required: false };
  f.steps = [
    { ...newStep("What do you need?"), fields: [kind, details] },
    { ...newStep("Your details"), fields: f.steps[0].fields },
  ];
  return f;
}

export default function AccountSites() {
  const { t } = useTranslation("sites");
  const { accountId } = useParams();
  const [params, setParams] = useSearchParams();
  const formParam = params.get("form");
  const siteParam = params.get("site");
  const tab = ["funnels", "websites", "forms"].includes(params.get("tab")) ? params.get("tab") : "funnels";

  const [sites, setSites] = useState(null);
  const [forms, setForms] = useState(null);
  const [stats, setStats] = useState({});
  const [loadError, setLoadError] = useState("");
  const [search, setSearch] = useState("");
  const [createOpen, setCreateOpen] = useState(null); // "funnel" | "website" | "form"
  const [createName, setCreateName] = useState("");
  const [createKind, setCreateKind] = useState("form");
  const [selectedSiteTemplate, setSelectedSiteTemplate] = useState("blank");
  const [creating, setCreating] = useState(false);
  const [linkDialog, setLinkDialog] = useState(null); // { id?, name, url }
  const [linkError, setLinkError] = useState("");

  const load = useCallback(async () => {
    setLoadError("");
    // sites, page counters and forms from the VPS API
    try {
      const [s, f] = await Promise.all([sitesPg.listSites(accountId), sitesPg.listForms(accountId)]);
      setSites(s.sites || []);
      setStats(s.stats || {});
      setForms(f);
    } catch (err) {
      console.error(err);
      setSites((x) => x || []);
      setForms((x) => x || []);
      setLoadError(err?.code === "permission-denied" ? "no_access" : "load_failed");
    }
  }, [accountId]);

  useEffect(() => {
    if (!formParam && !siteParam) load();
  }, [load, formParam, siteParam]);
  // sites and forms changed elsewhere (another tab, a teammate, publish from the editor) refresh the lists.
  useLiveReload(accountId, "sites", load, { enabled: !formParam && !siteParam });

  const setTab = (key) => setParams({ tab: key });
  const openEditor = (key, id) => setParams({ [key]: id });
  const backToList = (key) => { setParams({ tab: key }); };

  const funnels = useMemo(() => (sites || []).filter((s) => s.type === "funnel"), [sites]);
  const websites = useMemo(() => (sites || []).filter((s) => s.type === "website" || isExternalLink(s)), [sites]);
  const q = search.trim().toLowerCase();
  const match = (x) => !q || String(x.name || "").toLowerCase().includes(q) || String(x.slug || x.url || "").toLowerCase().includes(q);

  if (formParam) return <FormBuilder key={formParam} accountId={accountId} formId={formParam} onBack={() => backToList("forms")} />;
  if (siteParam) {
    const listTab = (sites || []).find((s) => s.id === siteParam)?.type === "website" ? "websites" : "funnels";
    return <SiteEditor key={siteParam} accountId={accountId} siteId={siteParam} onBack={() => backToList(listTab)} />;
  }

  const openCreate = (kind) => {
    setCreateOpen(kind === "survey" ? "form" : kind);
    setCreateName("");
    setCreateKind(kind === "survey" ? "survey" : "form");
    setSelectedSiteTemplate("blank");
  };

  const create = async () => {
    const name = createName.trim();
    if (!name) return toast.error(t("list.errors.name_required"));
    setCreating(true);
    try {
      const base = { sub_account_id: accountId, created_at: nowIso(), updated_at: nowIso(), created_by: auth.currentUser?.uid || null };
      if (createOpen === "form") {
        const data = { ...(createKind === "survey" ? surveyStarter(name) : defaultForm(name)), ...base };
        const ref = await sitesPg.createForm(accountId, data);
        toast.success(createKind === "survey" ? t("list.toasts.survey_created") : t("list.toasts.form_created"));
        openEditor("form", ref.id);
      } else {
        const site = selectedSiteTemplate === "blank" ? defaultSite(createOpen, name) : templateSite(selectedSiteTemplate, name);
        const used = new Set((sites || []).map((s) => s.slug).filter(Boolean));
        let slug = site.slug;
        for (let n = 2; used.has(slug); n++) slug = `${site.slug}-${n}`;
        const ref = await sitesPg.createSite(accountId, { ...site, slug });
        toast.success(createOpen === "funnel" ? t("list.toasts.funnel_created") : t("list.toasts.website_created"));
        openEditor("site", ref.id);
      }
      setCreateOpen(null);
    } catch (err) {
      console.error(err);
      toast.error(err?.code === "permission-denied" ? t("list.toasts.create_no_permission") : t("list.toasts.create_failed"));
    } finally {
      setCreating(false);
    }
  };

  const removeSite = async (site) => {
    const external = isExternalLink(site);
    const ok = await confirmAction({
      title: t("list.confirm.delete_title", { name: site.name }),
      description: external ? t("list.confirm.delete_link_body") : site.status === "published" ? t("list.confirm.delete_site_body_published") : t("list.confirm.delete_site_body"),
      confirmText: external ? t("list.confirm.delete_link") : site.type === "funnel" ? t("list.confirm.delete_funnel") : t("list.confirm.delete_website"),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await sitesPg.deleteSite(accountId, site.id); // also takes it offline
      setSites((s) => s.filter((x) => x.id !== site.id));
      toast.success(t("list.toasts.deleted"));
    } catch (err) {
      console.error(err);
      toast.error(err?.code === "permission-denied" ? t("list.toasts.delete_no_permission") : t("list.toasts.delete_failed"));
    }
  };

  const duplicateSite = async (site) => {
    try {
      const copy = await sitesPg.duplicateSite(accountId, site.id);
      setSites((s) => [copy, ...s]);
      toast.success(t("list.toasts.copy_created"));
    } catch (err) {
      console.error(err);
      toast.error(t("list.toasts.duplicate_failed"));
    }
  };

  const removeForm = async (form) => {
    const usedOn = (sites || []).filter((s) => (s.pages || []).some((p) => (p.sections || []).some((x) => x.type === "form" && x.props?.form_id === form.id)));
    const ok = await confirmAction({
      title: t("list.confirm.delete_title", { name: form.name }),
      description: usedOn.length ? t("list.confirm.delete_form_body_used", { sites: usedOn.map((s) => s.name).join(", ") }) : t("list.confirm.delete_form_body"),
      confirmText: t("list.confirm.delete_form"),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await sitesPg.deleteForm(accountId, form.id);
      setForms((f) => f.filter((x) => x.id !== form.id));
      toast.success(t("list.toasts.form_deleted"));
    } catch (err) {
      console.error(err);
      toast.error(err?.code === "permission-denied" ? t("list.toasts.form_delete_no_permission") : t("list.toasts.form_delete_failed"));
    }
  };

  const duplicateForm = async (form) => {
    try {
      const { id: _id, submission_count: _c, last_submission_at: _l, ...rest } = form;
      const data = { ...rest, name: `${form.name} (copy)`, status: "draft", submission_count: 0, created_at: nowIso(), updated_at: nowIso(), created_by: auth.currentUser?.uid || null };
      const ref = await sitesPg.createForm(accountId, data);
      setForms((f) => [{ ...data, id: ref.id }, ...f]);
      toast.success(t("list.toasts.copy_created_draft"));
    } catch (err) {
      console.error(err);
      toast.error(t("list.toasts.duplicate_failed"));
    }
  };

  const saveLink = async () => {
    const name = linkDialog.name.trim();
    const { url, error } = normalizeUrl(linkDialog.url);
    if (!name) return setLinkError(t("list.errors.name_required"));
    if (error) return setLinkError(t(`list.errors.${error}`));
    try {
      if (linkDialog.id) {
        await sitesPg.saveSite(accountId, linkDialog.id, { name, url });
        setSites((s) => s.map((x) => (x.id === linkDialog.id ? { ...x, name, url } : x)));
      } else {
        const data = { name, url, type: "link", sub_account_id: accountId, created_at: nowIso(), updated_at: nowIso() };
        const ref = await sitesPg.createSite(accountId, { name, url, type: "link" });
        setSites((s) => [{ ...data, id: ref.id }, ...s]);
      }
      toast.success(t("list.toasts.link_saved"));
      setLinkDialog(null);
    } catch (err) {
      console.error(err);
      setLinkError(t("list.errors.link_save_failed"));
    }
  };

  const totals = Object.values(stats).reduce((a, s) => ({ views: a.views + s.views, conversions: a.conversions + s.conversions }), { views: 0, conversions: 0 });
  const submissions = (forms || []).reduce((n, f) => n + (f.submission_count || 0), 0);
  const loading = sites === null || forms === null;

  const formsOnly = (forms || []).filter((f) => f.kind !== "survey");
  const surveysOnly = (forms || []).filter((f) => f.kind === "survey");

  const listFor =
    tab === "surveys"
      ? surveysOnly.filter(match)
      : tab === "forms"
      ? formsOnly.filter(match)
      : (tab === "funnels" ? funnels : websites).filter(match);

  const primary =
    tab === "chat-widget" ? null
      : tab === "surveys" ? <Button size="sm" onClick={() => openCreate("survey")}><Plus aria-hidden="true" />{t("list.new.survey")}</Button>
      : tab === "forms" ? <Button size="sm" onClick={() => openCreate("form")}><Plus aria-hidden="true" />{t("list.new.form")}</Button>
      : tab === "funnels" ? <Button size="sm" onClick={() => openCreate("funnel")}><Plus aria-hidden="true" />{t("list.new.funnel")}</Button>
      : <Button size="sm" onClick={() => openCreate("website")}><Plus aria-hidden="true" />{t("list.new.website")}</Button>;

  return (
    <Page>
      <PageHeader
        title={t("list.title")}
        description={t("list.description")}
        actions={
          <>
            {tab === "websites" && <Button variant="outline" size="sm" onClick={() => { setLinkDialog({ name: "", url: "" }); setLinkError(""); }}><Link2 aria-hidden="true" />{t("list.link.add")}</Button>}
            {primary}
          </>
        }
      >
        <PageTabs
          value={tab}
          onChange={setTab}
          items={[
            { key: "funnels", label: t("list.tabs.funnels"), count: loading ? undefined : funnels.length },
            { key: "websites", label: t("list.tabs.websites"), count: loading ? undefined : websites.length },
            { key: "forms", label: t("list.tabs.forms"), count: loading ? undefined : formsOnly.length },
            { key: "surveys", label: t("list.tabs.surveys"), count: loading ? undefined : surveysOnly.length },
            { key: "chat-widget", label: t("list.tabs.chat_widget") },
          ]}
        />
      </PageHeader>

      <StatGrid>
        <StatCard label={t("list.stats.funnels")} value={loading ? "—" : formatNumber(funnels.length)} icon={Layers} />
        <StatCard label={t("list.stats.page_views")} value={loading ? "—" : formatNumber(totals.views)} hint={t("list.stats.page_views_hint")} icon={BarChart3} />
        <StatCard label={t("list.stats.page_optins")} value={loading ? "—" : formatNumber(totals.conversions)} hint={totals.views ? t("list.stats.pct_of_views", { pct: Math.round((totals.conversions / totals.views) * 100) }) : undefined} icon={MousePointerClick} />
        <StatCard label={t("list.stats.form_submissions")} value={loading ? "—" : formatNumber(submissions)} icon={Inbox} />
      </StatGrid>

      {tab === "chat-widget" ? (
        <ChatWidgetSettings accountId={accountId} canEdit={true} canDelete={true} />
      ) : (
        <Section
          flush
          title={tab === "surveys" ? t("list.tabs.surveys") : tab === "forms" ? t("list.tabs.forms") : tab === "funnels" ? t("list.tabs.funnels") : t("list.tabs.websites")}
          description={loading ? t("common:status.loading") : t("list.shown", { count: listFor.length })}
        >
          <Toolbar className="border-t border-line px-5 py-3">
            <SearchInput
              value={search}
              onChange={setSearch}
              placeholder={tab === "surveys" ? t("list.search.surveys") : tab === "forms" ? t("list.search.forms") : t("list.search.sites")}
              className="w-full max-w-xs"
            />
          </Toolbar>
          {loadError ? <p role="alert" className="border-t border-line px-5 py-4 text-[13px] text-red-400">{loadError === "no_access" ? t("list.errors.no_access") : t("list.errors.load_failed")}</p> : null}
          {loading ? (
            <ul className="divide-y divide-line border-t border-line">
              {[0, 1, 2].map((i) => (
                <li key={i} className="flex items-center gap-3 px-5 py-3.5"><div className="h-4 w-4 animate-pulse rounded bg-surface-3" /><div className="h-3 w-56 animate-pulse rounded bg-surface-3" /></li>
              ))}
            </ul>
          ) : listFor.length === 0 ? (
            <EmptyState
              className="border-t border-line"
              icon={tab === "forms" || tab === "surveys" ? FileText : tab === "funnels" ? Layers : Globe}
              title={q ? t("list.empty.no_match") : tab === "surveys" ? t("list.empty.surveys") : tab === "forms" ? t("list.empty.forms") : tab === "funnels" ? t("list.empty.funnels") : t("list.empty.websites")}
              body={q ? t("list.empty.no_match_body") : tab === "surveys" ? t("list.empty.surveys_body") : tab === "forms" ? t("list.empty.forms_body") : tab === "funnels" ? t("list.empty.funnels_body") : t("list.empty.websites_body")}
              action={q ? null : primary}
            />
          ) : tab === "forms" || tab === "surveys" ? (
          <ul className="divide-y divide-line border-t border-line">
            {listFor.map((f) => {
              const link = `${window.location.origin}/f/${accountId}/${f.id}`;
              const steps = (f.steps || []).length;
              return (
                <li key={f.id} className="group grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-5 py-3 transition-colors hover:bg-surface-2 sm:grid-cols-[minmax(0,1fr)_140px_120px_auto]">
                  <button type="button" onClick={() => openEditor("form", f.id)} className="flex min-w-0 items-center gap-2.5 text-left">
                    <FileText aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-4" />
                    <span className="min-w-0">
                      <span className="block truncate text-[13.5px] font-medium text-ink group-hover:text-blue-300">{f.name}</span>
                      <span className="block truncate text-[12px] text-ink-3">{steps > 1 ? t("list.forms.survey_meta", { steps }) : t("list.forms.form_meta")} · {t("list.forms.fields", { count: (f.steps || []).reduce((n, s) => n + (s.fields || []).length, 0) })}</span>
                    </span>
                  </button>
                  <span className="hidden sm:block"><StatusPill tone={f.status === "draft" ? "amber" : "green"}>{f.status === "draft" ? t("list.status.draft") : t("list.status.active")}</StatusPill></span>
                  <button type="button" onClick={() => openEditor("form", f.id)} className="hidden text-left text-[13px] tabular-nums text-ink-2 hover:text-ink sm:block">
                    {t("list.forms.submissions", { count: f.submission_count || 0, n: formatNumber(f.submission_count || 0) })}
                  </button>
                  <span className="flex justify-end gap-0.5">
                    <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={t("list.actions.copy_link", { name: f.name })} onClick={() => copyText(link, t("list.toasts.form_link_copied"))}><Link2 aria-hidden="true" /></Button>
                    <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={t("list.actions.duplicate", { name: f.name })} onClick={() => duplicateForm(f)}><Copy aria-hidden="true" /></Button>
                    <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={t("list.actions.edit", { name: f.name })} onClick={() => openEditor("form", f.id)}><Edit2 aria-hidden="true" /></Button>
                    <Button variant="ghost" size="icon" className="h-8 w-8 hover:text-red-300" aria-label={t("list.actions.delete", { name: f.name })} onClick={() => removeForm(f)}><Trash2 aria-hidden="true" /></Button>
                  </span>
                </li>
              );
            })}
          </ul>
        ) : (
          <ul className="divide-y divide-line border-t border-line">
            {listFor.map((s) => {
              if (isExternalLink(s)) {
                return (
                  <li key={s.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 px-5 py-3 transition-colors hover:bg-surface-2 sm:grid-cols-[minmax(0,1fr)_140px_120px_auto]">
                    <a href={s.url} target="_blank" rel="noopener noreferrer" className="group flex min-w-0 items-center gap-2.5">
                      <ExternalLink aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-4" />
                      <span className="min-w-0">
                        <span className="block truncate text-[13.5px] font-medium text-ink group-hover:text-blue-300">{s.name}</span>
                        <span className="block truncate text-[12px] text-ink-3">{String(s.url || "").replace(/^https?:\/\//, "")}</span>
                      </span>
                    </a>
                    <span className="hidden sm:block"><StatusPill tone="neutral" dot={false}>{t("list.link.badge")}</StatusPill></span>
                    <span className="hidden text-[13px] text-ink-4 sm:block">{t("list.link.hosted_elsewhere")}</span>
                    <span className="flex justify-end gap-0.5">
                      <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={t("list.actions.edit", { name: s.name })} onClick={() => { setLinkDialog({ id: s.id, name: s.name || "", url: s.url || "" }); setLinkError(""); }}><Edit2 aria-hidden="true" /></Button>
                      <Button variant="ghost" size="icon" className="h-8 w-8 hover:text-red-300" aria-label={t("list.actions.delete", { name: s.name })} onClick={() => removeSite(s)}><Trash2 aria-hidden="true" /></Button>
                    </span>
                  </li>
                );
              }
              const st = stats[s.id] || { views: 0, conversions: 0 };
              const live = s.status === "published" && s.published_slug ? `${window.location.origin}${sitePath(accountId, s.published_slug)}` : null;
              return (
                <li key={s.id} className="group grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 px-5 py-3 transition-colors hover:bg-surface-2 sm:grid-cols-[minmax(0,1fr)_140px_120px_auto]">
                  <button type="button" onClick={() => openEditor("site", s.id)} className="flex min-w-0 items-center gap-2.5 text-left">
                    {s.type === "funnel" ? <Layers aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-4" /> : <Globe aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-4" />}
                    <span className="min-w-0">
                      <span className="block truncate text-[13.5px] font-medium text-ink group-hover:text-blue-300">{s.name}</span>
                      <span className="block truncate text-[12px] text-ink-3">
                        {t(s.type === "funnel" ? "list.sites.steps" : "list.sites.pages", { count: (s.pages || []).length })} · <span className="font-mono">/{s.published_slug || s.slug}</span>
                        {s.domain?.name ? ` · ${s.domain.name}` : ""}
                      </span>
                    </span>
                  </button>
                  <span className="hidden sm:block"><StatusPill tone={live ? "green" : "neutral"}>{live ? t("list.status.published") : t("list.status.draft")}</StatusPill></span>
                  <span className="hidden text-[13px] tabular-nums text-ink-2 sm:block">{t("list.sites.stats", { views: formatNumber(st.views), optins: formatNumber(st.conversions) })}</span>
                  <span className="flex justify-end gap-0.5">
                    {live ? <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={t("list.actions.open", { name: s.name })} asChild><a href={live} target="_blank" rel="noopener noreferrer"><ExternalLink aria-hidden="true" /></a></Button> : null}
                    <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={t("list.actions.duplicate", { name: s.name })} onClick={() => duplicateSite(s)}><Copy aria-hidden="true" /></Button>
                    <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={t("list.actions.edit", { name: s.name })} onClick={() => openEditor("site", s.id)}><Edit2 aria-hidden="true" /></Button>
                    <Button variant="ghost" size="icon" className="h-8 w-8 hover:text-red-300" aria-label={t("list.actions.delete", { name: s.name })} onClick={() => removeSite(s)}><Trash2 aria-hidden="true" /></Button>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </Section>
      )}

      {(tab === "forms" || tab === "surveys") && (forms || []).length > 0 && (
        <p className="text-[12.5px] text-ink-3">
          <Trans t={t} i18nKey="list.workflows_hint" components={{ link: <Link to={`/account/${accountId}/automation`} className="text-ink-2 underline-offset-4 hover:text-ink hover:underline" /> }} />
        </p>
      )}

      <FormDialog
        open={Boolean(createOpen)}
        onOpenChange={(o) => !o && setCreateOpen(null)}
        title={createOpen === "form" ? t("list.new.form") : createOpen === "funnel" ? t("list.new.funnel") : t("list.new.website")}
        description={createOpen === "form" ? t("list.create.form_body") : createOpen === "funnel" ? t("list.create.funnel_body") : t("list.create.website_body")}
        onSubmit={create}
        submitting={creating}
        submitText={creating ? t("list.create.creating") : t("common:actions.create")}
        size="sm"
      >
        <div className="space-y-4">
          <Field label={t("list.fields.name")} required>
            <input type="text" autoComplete="off" className={inputCls} value={createName} onChange={(e) => setCreateName(e.target.value)} placeholder={createOpen === "form" ? t("list.create.form_placeholder") : createOpen === "funnel" ? t("list.create.funnel_placeholder") : t("list.create.website_placeholder")} autoFocus />
          </Field>
          {createOpen === "form" && (
            <Field label={t("list.create.start_with")}>
              <NativeSelect value={createKind} onChange={(e) => setCreateKind(e.target.value)}>
                <option value="form">{t("list.create.kind_form")}</option>
                <option value="survey">{t("list.create.kind_survey")}</option>
              </NativeSelect>
            </Field>
          )}
          {(createOpen === "funnel" || createOpen === "website") && (
            <Field label={t("list.create.template")}>
              <NativeSelect value={selectedSiteTemplate} onChange={(e) => setSelectedSiteTemplate(e.target.value)}>
                <option value="blank">{createOpen === "funnel" ? t("list.create.blank_funnel") : t("list.create.blank_website")}</option>
                {SITE_TEMPLATES.filter((tmpl) => tmpl.type === createOpen).map((tmpl) => (
                  <option key={tmpl.id} value={tmpl.id}>
                    {tmpl.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          )}
        </div>
      </FormDialog>

      <FormDialog
        open={Boolean(linkDialog)}
        onOpenChange={(o) => !o && setLinkDialog(null)}
        title={linkDialog?.id ? t("list.link.edit") : t("list.link.add")}
        description={t("list.link.description")}
        onSubmit={saveLink}
        submitText={t("list.link.save")}
        size="sm"
      >
        {linkDialog && (
          <div className="space-y-4">
            <Field label={t("list.fields.name")} required><input type="text" autoComplete="off" className={inputCls} value={linkDialog.name} onChange={(e) => setLinkDialog({ ...linkDialog, name: e.target.value })} placeholder={t("list.link.name_placeholder")} /></Field>
            <Field label={t("list.fields.url")} required error={linkError}><input type="url" autoComplete="off" spellCheck={false} className={inputCls} value={linkDialog.url} onChange={(e) => { setLinkDialog({ ...linkDialog, url: e.target.value }); setLinkError(""); }} placeholder="https://example.com" /></Field>
          </div>
        )}
      </FormDialog>
    </Page>
  );
}
