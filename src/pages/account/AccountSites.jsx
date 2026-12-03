/**
 * Sites: funnels, websites and forms for one sub-account (GoHighLevel-style).
 *   ?tab=funnels|websites|forms   list views
 *   ?site=<id>                    funnel / website editor
 *   ?form=<id>[&view=submissions] form builder
 * Legacy `Site` docs (name + url bookmarks, no `type`) are listed as External Links under Websites.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { addDoc, collection, deleteDoc, doc, getDocs, query, updateDoc, where } from "firebase/firestore";
import { httpsCallable } from "@/lib/callable";
import { unpublishSite as unpublishSiteOnVps } from "@/lib/sitesApi";
import { BarChart3, Copy, Edit2, ExternalLink, FileText, Globe, Inbox, Layers, Link2, MousePointerClick, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { auth, db, functions } from "@/lib/firebase";
import { Button } from "@/components/ui/button";
import { EmptyState, Field, FormDialog, NativeSelect, Page, PageHeader, PageTabs, SearchInput, Section, StatCard, StatGrid, StatusPill, Toolbar, fieldClass } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { cn } from "@/lib/utils";
import FormBuilder from "@/components/sites/FormBuilder";
import SiteEditor from "@/components/sites/SiteEditor";
import { defaultSite, templateSite, SITE_TEMPLATES, isExternalLink, sitePath, slugify } from "@/components/sites/blockLibrary";
import { defaultForm, newStep, newField, uid } from "@/components/sites/formModel";
import { copyText } from "@/components/sites/editorControls";
import ChatWidgetSettings from "@/components/settings/subaccount/ChatWidgetSettings";
import * as sitesPg from "@/lib/sitesApi";
import { useLiveReload } from "@/lib/liveUpdates";

const inputCls = cn(fieldClass, "h-9");
const nowIso = () => new Date().toISOString();
const docsOf = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));

function normalizeUrl(input) {
  let v = String(input || "").trim();
  if (!v) return { error: "Enter the URL." };
  if (!/^[a-z][a-z0-9+.-]*:/i.test(v)) v = `https://${v}`;
  try {
    const u = new URL(v);
    if (u.protocol !== "http:" && u.protocol !== "https:") return { error: "Only http:// and https:// links are allowed." };
    if (!u.hostname.includes(".")) return { error: "That doesn't look like a web address." };
    return { url: u.toString() };
  } catch {
    return { error: "That doesn't look like a valid URL." };
  }
}

function surveyStarter(name) {
  const f = defaultForm(name);
  const kind = { ...newField("radio"), label: "What are you looking for?", options: ["New project", "Ongoing support"], required: true };
  const details = { ...newField("textarea"), label: "Tell us a bit more", required: false };
  f.steps = [
    { ...newStep("What do you need?"), fields: [kind, details] },
    { ...newStep("Your details"), fields: f.steps[0].fields },
  ];
  return f;
}

export default function AccountSites() {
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
    if (sitesPg.usesPgSites(accountId)) {
      // VITE_SITES_BACKEND=postgres: sites, page counters and forms from the VPS API.
      try {
        const [s, f] = await Promise.all([sitesPg.listSites(accountId), sitesPg.listForms(accountId)]);
        setSites(s.sites || []);
        setStats(s.stats || {});
        setForms(f);
      } catch (err) {
        console.error(err);
        setSites((x) => x || []);
        setForms((x) => x || []);
        setLoadError(err?.code === "permission-denied" ? "You do not have access to sites in this sub-account." : "Could not load sites. Refresh to try again.");
      }
      return;
    }
    try {
      const [s, f] = await Promise.all([
        getDocs(query(collection(db, "Site"), where("sub_account_id", "==", accountId))),
        getDocs(query(collection(db, "Form"), where("sub_account_id", "==", accountId))),
      ]);
      setSites(docsOf(s).sort((a, b) => String(b.updated_at || b.created_at || "").localeCompare(String(a.updated_at || a.created_at || ""))));
      setForms(docsOf(f).sort((a, b) => String(b.updated_at || b.created_at || "").localeCompare(String(a.updated_at || a.created_at || ""))));
    } catch (err) {
      console.error(err);
      setSites((x) => x || []);
      setForms((x) => x || []);
      setLoadError(err?.code === "permission-denied" ? "You do not have access to sites in this sub-account." : "Could not load sites. Refresh to try again.");
    }
    // Published-page counters (views / opt-ins) per site.
    getDocs(query(collection(db, "SitePage"), where("sub_account_id", "==", accountId)))
      .then((snap) => {
        const agg = {};
        snap.docs.forEach((d) => {
          const p = d.data();
          const a = (agg[p.site_id] ||= { views: 0, conversions: 0 });
          a.views += p.views || 0;
          a.conversions += p.conversions || 0;
        });
        setStats(agg);
      })
      .catch(() => {});
  }, [accountId]);

  useEffect(() => {
    if (!formParam && !siteParam) load();
  }, [load, formParam, siteParam]);
  // VPS: sites and forms changed elsewhere (another tab, a teammate, publish from the editor) refresh the lists.
  useLiveReload(accountId, "sites", load, { enabled: sitesPg.usesPgSites(accountId) && !formParam && !siteParam });

  const setTab = (t) => setParams({ tab: t });
  const openEditor = (key, id) => setParams({ [key]: id });
  const backToList = (t) => { setParams({ tab: t }); };

  const funnels = useMemo(() => (sites || []).filter((s) => s.type === "funnel"), [sites]);
  const websites = useMemo(() => (sites || []).filter((s) => s.type === "website" || isExternalLink(s)), [sites]);
  const q = search.trim().toLowerCase();
  const match = (x) => !q || String(x.name || "").toLowerCase().includes(q) || String(x.slug || x.url || "").toLowerCase().includes(q);

  if (formParam) return <FormBuilder key={formParam} accountId={accountId} formId={formParam} onBack={() => backToList("forms")} />;
  if (siteParam) {
    const t = (sites || []).find((s) => s.id === siteParam)?.type === "website" ? "websites" : "funnels";
    return <SiteEditor key={siteParam} accountId={accountId} siteId={siteParam} onBack={() => backToList(t)} />;
  }

  const openCreate = (kind) => {
    setCreateOpen(kind === "survey" ? "form" : kind);
    setCreateName("");
    setCreateKind(kind === "survey" ? "survey" : "form");
    setSelectedSiteTemplate("blank");
  };

  const create = async () => {
    const name = createName.trim();
    if (!name) return toast.error("Enter a name.");
    setCreating(true);
    try {
      const base = { sub_account_id: accountId, created_at: nowIso(), updated_at: nowIso(), created_by: auth.currentUser?.uid || null };
      if (createOpen === "form") {
        const data = { ...(createKind === "survey" ? surveyStarter(name) : defaultForm(name)), ...base };
        const ref = sitesPg.usesPgSites(accountId) ? await sitesPg.createForm(accountId, data) : await addDoc(collection(db, "Form"), data);
        toast.success(`${createKind === "survey" ? "Survey" : "Form"} created`);
        openEditor("form", ref.id);
      } else {
        const site = selectedSiteTemplate === "blank" ? defaultSite(createOpen, name) : templateSite(selectedSiteTemplate, name);
        const used = new Set((sites || []).map((s) => s.slug).filter(Boolean));
        let slug = site.slug;
        for (let n = 2; used.has(slug); n++) slug = `${site.slug}-${n}`;
        const ref = sitesPg.usesPgSites(accountId) ? await sitesPg.createSite(accountId, { ...site, slug }) : await addDoc(collection(db, "Site"), { ...site, slug, ...base });
        toast.success(`${createOpen === "funnel" ? "Funnel" : "Website"} created`);
        openEditor("site", ref.id);
      }
      setCreateOpen(null);
    } catch (err) {
      console.error(err);
      toast.error(err?.code === "permission-denied" ? "You do not have permission to create this here." : "Could not create it. Try again.");
    } finally {
      setCreating(false);
    }
  };

  const removeSite = async (site) => {
    const external = isExternalLink(site);
    const ok = await confirmAction({
      title: `Delete “${site.name}”?`,
      description: external ? "The link is removed from this list." : `${site.status === "published" ? "The published pages go offline and " : ""}all of its pages are deleted. This cannot be undone.`,
      confirmText: external ? "Delete Link" : `Delete ${site.type === "funnel" ? "Funnel" : "Website"}`,
      tone: "danger",
    });
    if (!ok) return;
    try {
      if (sitesPg.usesPgSites(accountId)) await sitesPg.deleteSite(accountId, site.id); // also takes it offline
      else {
        if (!external && site.status === "published") await unpublishSiteOnVps(accountId, site.id); // the VPS (no unpublishSite function)
        await deleteDoc(doc(db, "Site", site.id));
      }
      setSites((s) => s.filter((x) => x.id !== site.id));
      toast.success("Deleted");
    } catch (err) {
      console.error(err);
      toast.error(err?.code === "permission-denied" ? "You do not have permission to delete this." : "Could not delete it. Try again.");
    }
  };

  const duplicateSite = async (site) => {
    if (sitesPg.usesPgSites(accountId)) {
      try {
        const copy = await sitesPg.duplicateSite(accountId, site.id);
        setSites((s) => [copy, ...s]);
        toast.success("Copy created");
      } catch (err) {
        console.error(err);
        toast.error("Could not duplicate. Try again.");
      }
      return;
    }
    try {
      const { id: _id, status: _s, published_at: _p, published_slug: _ps, published_pages: _pp, ...rest } = site;
      const used = new Set((sites || []).map((s) => s.slug));
      let slug = `${slugify(site.slug || site.name)}-copy`;
      for (let n = 2; used.has(slug); n++) slug = `${slugify(site.slug || site.name)}-copy-${n}`;
      const pages = (rest.pages || []).map((p) => ({ ...p, id: uid("p"), sections: (p.sections || []).map((s) => ({ ...s, id: uid("s") })) }));
      const data = { ...rest, name: `${site.name} (copy)`, slug, pages, status: "draft", domain: { name: "" }, created_at: nowIso(), updated_at: nowIso(), created_by: auth.currentUser?.uid || null };
      const ref = await addDoc(collection(db, "Site"), data);
      setSites((s) => [{ id: ref.id, ...data }, ...s]);
      toast.success("Copy created");
    } catch (err) {
      console.error(err);
      toast.error("Could not duplicate. Try again.");
    }
  };

  const removeForm = async (form) => {
    const usedOn = (sites || []).filter((s) => (s.pages || []).some((p) => (p.sections || []).some((x) => x.type === "form" && x.props?.form_id === form.id)));
    const ok = await confirmAction({
      title: `Delete “${form.name}”?`,
      description: `The form stops accepting submissions. Contacts and their timeline entries are kept.${usedOn.length ? ` It is used on ${usedOn.map((s) => s.name).join(", ")}; those sections will show an error.` : ""}`,
      confirmText: "Delete Form",
      tone: "danger",
    });
    if (!ok) return;
    try {
      if (sitesPg.usesPgSites(accountId)) await sitesPg.deleteForm(accountId, form.id);
      else await deleteDoc(doc(db, "Form", form.id));
      setForms((f) => f.filter((x) => x.id !== form.id));
      toast.success("Form deleted");
    } catch (err) {
      console.error(err);
      toast.error(err?.code === "permission-denied" ? "You do not have permission to delete forms." : "Could not delete the form. Try again.");
    }
  };

  const duplicateForm = async (form) => {
    try {
      const { id: _id, submission_count: _c, last_submission_at: _l, ...rest } = form;
      const data = { ...rest, name: `${form.name} (copy)`, status: "draft", submission_count: 0, created_at: nowIso(), updated_at: nowIso(), created_by: auth.currentUser?.uid || null };
      const ref = sitesPg.usesPgSites(accountId) ? await sitesPg.createForm(accountId, data) : await addDoc(collection(db, "Form"), data);
      setForms((f) => [{ ...data, id: ref.id }, ...f]);
      toast.success("Copy created as a draft");
    } catch (err) {
      console.error(err);
      toast.error("Could not duplicate. Try again.");
    }
  };

  const saveLink = async () => {
    const name = linkDialog.name.trim();
    const { url, error } = normalizeUrl(linkDialog.url);
    if (!name) return setLinkError("Enter a name.");
    if (error) return setLinkError(error);
    try {
      if (linkDialog.id) {
        if (sitesPg.usesPgSites(accountId)) await sitesPg.saveSite(accountId, linkDialog.id, { name, url });
        else await updateDoc(doc(db, "Site", linkDialog.id), { name, url, updated_at: nowIso() });
        setSites((s) => s.map((x) => (x.id === linkDialog.id ? { ...x, name, url } : x)));
      } else {
        const data = { name, url, type: "link", sub_account_id: accountId, created_at: nowIso(), updated_at: nowIso() };
        const ref = sitesPg.usesPgSites(accountId) ? await sitesPg.createSite(accountId, { name, url, type: "link" }) : await addDoc(collection(db, "Site"), data);
        setSites((s) => [{ ...data, id: ref.id }, ...s]);
      }
      toast.success("Link saved");
      setLinkDialog(null);
    } catch (err) {
      console.error(err);
      setLinkError("Could not save the link. Try again.");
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
      : tab === "surveys" ? <Button size="sm" onClick={() => openCreate("survey")}><Plus aria-hidden="true" />New Survey</Button>
      : tab === "forms" ? <Button size="sm" onClick={() => openCreate("form")}><Plus aria-hidden="true" />New Form</Button>
      : tab === "funnels" ? <Button size="sm" onClick={() => openCreate("funnel")}><Plus aria-hidden="true" />New Funnel</Button>
      : <Button size="sm" onClick={() => openCreate("website")}><Plus aria-hidden="true" />New Website</Button>;

  return (
    <Page>
      <PageHeader
        title="Sites"
        description="Build funnels, websites and forms. Every submission creates or updates a contact in this sub-account."
        actions={
          <>
            {tab === "websites" && <Button variant="outline" size="sm" onClick={() => { setLinkDialog({ name: "", url: "" }); setLinkError(""); }}><Link2 aria-hidden="true" />Add External Link</Button>}
            {primary}
          </>
        }
      >
        <PageTabs
          value={tab}
          onChange={setTab}
          items={[
            { key: "funnels", label: "Funnels", count: loading ? undefined : funnels.length },
            { key: "websites", label: "Websites", count: loading ? undefined : websites.length },
            { key: "forms", label: "Forms", count: loading ? undefined : formsOnly.length },
            { key: "surveys", label: "Surveys", count: loading ? undefined : surveysOnly.length },
            { key: "chat-widget", label: "Chat Widget" },
          ]}
        />
      </PageHeader>

      <StatGrid>
        <StatCard label="Funnels" value={loading ? "—" : funnels.length} icon={Layers} />
        <StatCard label="Page views" value={loading ? "—" : totals.views.toLocaleString()} hint="Unique per session" icon={BarChart3} />
        <StatCard label="Page opt-ins" value={loading ? "—" : totals.conversions.toLocaleString()} hint={totals.views ? `${Math.round((totals.conversions / totals.views) * 100)}% of views` : undefined} icon={MousePointerClick} />
        <StatCard label="Form submissions" value={loading ? "—" : submissions.toLocaleString()} icon={Inbox} />
      </StatGrid>

      {tab === "chat-widget" ? (
        <ChatWidgetSettings accountId={accountId} canEdit={true} canDelete={true} />
      ) : (
        <Section
          flush
          title={tab === "surveys" ? "Surveys" : tab === "forms" ? "Forms" : tab === "funnels" ? "Funnels" : "Websites"}
          description={loading ? "Loading…" : `${listFor.length} shown`}
        >
          <Toolbar className="border-t border-line px-5 py-3">
            <SearchInput
              value={search}
              onChange={setSearch}
              placeholder={tab === "surveys" ? "Search surveys…" : tab === "forms" ? "Search forms…" : "Search sites…"}
              className="w-full max-w-xs"
            />
          </Toolbar>
          {loadError ? <p role="alert" className="border-t border-line px-5 py-4 text-[13px] text-red-400">{loadError}</p> : null}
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
              title={q ? "Nothing matches your search" : tab === "surveys" ? "No surveys yet" : tab === "forms" ? "No forms yet" : tab === "funnels" ? "No funnels yet" : "No websites yet"}
              body={q ? "Try another name." : tab === "surveys" ? "Create a multi-step survey to qualify leads or collect feedback." : tab === "forms" ? "Create a form, then share its link, embed it, or add it to a funnel page." : tab === "funnels" ? "A funnel is a sequence of pages (opt-in, thank you…) that moves visitors to one goal." : "Build a multi-page website, or add a link to a site you host elsewhere."}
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
                      <span className="block truncate text-[12px] text-ink-3">{steps > 1 ? `Survey · ${steps} steps` : "Form"} · {(f.steps || []).reduce((n, s) => n + (s.fields || []).length, 0)} fields</span>
                    </span>
                  </button>
                  <span className="hidden sm:block"><StatusPill tone={f.status === "draft" ? "amber" : "green"}>{f.status === "draft" ? "Draft" : "Active"}</StatusPill></span>
                  <button type="button" onClick={() => openEditor("form", f.id)} className="hidden text-left text-[13px] tabular-nums text-ink-2 hover:text-ink sm:block">
                    {(f.submission_count || 0).toLocaleString()} submission{f.submission_count === 1 ? "" : "s"}
                  </button>
                  <span className="flex justify-end gap-0.5">
                    <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`Copy link to ${f.name}`} onClick={() => copyText(link, "Form link copied")}><Link2 aria-hidden="true" /></Button>
                    <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`Duplicate ${f.name}`} onClick={() => duplicateForm(f)}><Copy aria-hidden="true" /></Button>
                    <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`Edit ${f.name}`} onClick={() => openEditor("form", f.id)}><Edit2 aria-hidden="true" /></Button>
                    <Button variant="ghost" size="icon" className="h-8 w-8 hover:text-red-300" aria-label={`Delete ${f.name}`} onClick={() => removeForm(f)}><Trash2 aria-hidden="true" /></Button>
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
                    <span className="hidden sm:block"><StatusPill tone="neutral" dot={false}>External link</StatusPill></span>
                    <span className="hidden text-[13px] text-ink-4 sm:block">Hosted elsewhere</span>
                    <span className="flex justify-end gap-0.5">
                      <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`Edit ${s.name}`} onClick={() => { setLinkDialog({ id: s.id, name: s.name || "", url: s.url || "" }); setLinkError(""); }}><Edit2 aria-hidden="true" /></Button>
                      <Button variant="ghost" size="icon" className="h-8 w-8 hover:text-red-300" aria-label={`Delete ${s.name}`} onClick={() => removeSite(s)}><Trash2 aria-hidden="true" /></Button>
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
                        {(s.pages || []).length} {s.type === "funnel" ? "step" : "page"}{(s.pages || []).length === 1 ? "" : "s"} · <span className="font-mono">/{s.published_slug || s.slug}</span>
                        {s.domain?.name ? ` · ${s.domain.name}` : ""}
                      </span>
                    </span>
                  </button>
                  <span className="hidden sm:block"><StatusPill tone={live ? "green" : "neutral"}>{live ? "Published" : "Draft"}</StatusPill></span>
                  <span className="hidden text-[13px] tabular-nums text-ink-2 sm:block">{st.views.toLocaleString()} views · {st.conversions.toLocaleString()} opt-ins</span>
                  <span className="flex justify-end gap-0.5">
                    {live ? <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`Open ${s.name}`} asChild><a href={live} target="_blank" rel="noopener noreferrer"><ExternalLink aria-hidden="true" /></a></Button> : null}
                    <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`Duplicate ${s.name}`} onClick={() => duplicateSite(s)}><Copy aria-hidden="true" /></Button>
                    <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`Edit ${s.name}`} onClick={() => openEditor("site", s.id)}><Edit2 aria-hidden="true" /></Button>
                    <Button variant="ghost" size="icon" className="h-8 w-8 hover:text-red-300" aria-label={`Delete ${s.name}`} onClick={() => removeSite(s)}><Trash2 aria-hidden="true" /></Button>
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
          Workflows can start when a form is submitted: open <Link to={`/account/${accountId}/automation`} className="text-ink-2 underline-offset-4 hover:text-ink hover:underline">Automations</Link> and use the “Form Submitted” trigger.
        </p>
      )}

      <FormDialog
        open={Boolean(createOpen)}
        onOpenChange={(o) => !o && setCreateOpen(null)}
        title={createOpen === "form" ? "New Form" : createOpen === "funnel" ? "New Funnel" : "New Website"}
        description={createOpen === "form" ? "You can add fields, steps and logic next." : createOpen === "funnel" ? "Starts with an opt-in page and a thank-you page." : "Starts with a home page you can edit."}
        onSubmit={create}
        submitting={creating}
        submitText={creating ? "Creating…" : "Create"}
        size="sm"
      >
        <div className="space-y-4">
          <Field label="Name" required>
            <input type="text" autoComplete="off" className={inputCls} value={createName} onChange={(e) => setCreateName(e.target.value)} placeholder={createOpen === "form" ? "Contact Us" : createOpen === "funnel" ? "Free Consultation" : "Main Website"} autoFocus />
          </Field>
          {createOpen === "form" && (
            <Field label="Start with">
              <NativeSelect value={createKind} onChange={(e) => setCreateKind(e.target.value)}>
                <option value="form">Form (one page)</option>
                <option value="survey">Survey (two steps with a choice question)</option>
              </NativeSelect>
            </Field>
          )}
          {(createOpen === "funnel" || createOpen === "website") && (
            <Field label="Template">
              <NativeSelect value={selectedSiteTemplate} onChange={(e) => setSelectedSiteTemplate(e.target.value)}>
                <option value="blank">Blank ({createOpen === "funnel" ? "Starter 2-step funnel" : "Basic 1-page site"})</option>
                {SITE_TEMPLATES.filter((t) => t.type === createOpen).map((tmpl) => (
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
        title={linkDialog?.id ? "Edit External Link" : "Add External Link"}
        description="For a site you host somewhere else. It is listed here for your team; it is not built or published here."
        onSubmit={saveLink}
        submitText="Save Link"
        size="sm"
      >
        {linkDialog && (
          <div className="space-y-4">
            <Field label="Name" required><input type="text" autoComplete="off" className={inputCls} value={linkDialog.name} onChange={(e) => setLinkDialog({ ...linkDialog, name: e.target.value })} placeholder="Main website" /></Field>
            <Field label="URL" required error={linkError}><input type="url" autoComplete="off" spellCheck={false} className={inputCls} value={linkDialog.url} onChange={(e) => { setLinkDialog({ ...linkDialog, url: e.target.value }); setLinkError(""); }} placeholder="https://example.com" /></Field>
          </div>
        )}
      </FormDialog>
    </Page>
  );
}
