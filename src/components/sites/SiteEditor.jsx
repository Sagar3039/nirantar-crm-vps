/**
 * Funnel / website editor: pages (funnel steps), a section library, drag-to-reorder layers, a side-panel
 * inspector for content + style, desktop/mobile canvas, page SEO, site settings + custom domain, publish.
 * Edits the `Site` doc; publishing calls the publishSite callable which writes the public SitePage snapshots.
 */
import AiAssistMenu from "@/components/ai/AiAssistMenu";
import { bookingCalendars } from "@/lib/appointmentsStore";
import { useCallback, useEffect, useMemo, useState } from "react";
import { collection, doc, getDoc, getDocs, query, updateDoc, where } from "firebase/firestore";
import { httpsCallable } from "@/lib/callable";
import { ArrowDown, ArrowLeft, ArrowUp, Copy, ExternalLink, GripVertical, Loader2, Monitor, Plus, Rocket, Save, Settings2, Smartphone, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { db, functions } from "@/lib/firebase";
import { Button } from "@/components/ui/button";
import { EmptyState, Field, FormDialog, NativeSelect, Page, PageHeader, Segmented, StatusPill } from "@/components/app/kit";
import { confirmAction, promptText } from "@/components/app/confirm";
import { cn } from "@/lib/utils";
import { DateTimePicker } from "@/components/ui/date-time-picker";
import SiteRenderer from "./SiteRenderer";
import * as sitesPg from "@/lib/sitesApi";
import { vpsDnsRecords } from "@/lib/sitesApiModel";
import { FONTS, PADDINGS, SECTION_LIBRARY, WIDTHS, duplicateSection, newPage, newSection, sectionDef, sitePath, slugify, videoEmbedUrl } from "./blockLibrary";
import { uid } from "./formModel";
import { ColorInput, ImageInput, ItemsInput, LinkInput, TextArea, TextInput, Toggle, copyText, inputCls, isoToLocalInput, localInputToIso } from "./editorControls";

const clone = (v) => JSON.parse(JSON.stringify(v));
const MAX_DOC_BYTES = 900_000;
const HOSTING_SITE = "nirantarcrm";
const HOSTING_IP = "199.36.158.100";

function editable(site) {
  const { name, slug, type, theme, pages, domain } = site || {};
  return { name, slug, type, theme, pages, domain };
}

function DomainPanel({ value, onChange, accountId, siteSlug, siteId }) {
  const domain = String(value || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  const valid = !domain || /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain);
  const apex = domain && domain.split(".").length === 2;
  const host = apex ? "@" : domain.split(".").slice(0, -2).join(".");
  const [status, setStatus] = useState(null);
  const vps = sitesPg.usesPgSites(accountId);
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
    if (vps) {
      sitesPg.siteDomainInfo(accountId, domain)
        .then(({ domain: d, targets }) => { if (off) return; setVpsInfo((v) => ({ ...v, targets })); applyClaim(d); })
        .catch(() => !off && setStatus("unknown"));
      return () => { off = true; };
    }
    getDoc(doc(db, "SiteDomain", domain)).then((s) => (s.exists() ? (s.data().verified ? "connected" : "pending") : "unsaved"))
      .then((st) => !off && setStatus(st))
      .catch(() => !off && setStatus("unknown"));
    return () => { off = true; };
  }, [domain, valid]);
  const checkNow = async () => {
    setVpsInfo((v) => ({ ...v, checking: true }));
    try { applyClaim((await sitesPg.verifySiteDomain(accountId, siteId)).domain); } catch (err) { setVpsInfo((v) => ({ ...v, error: err?.message || "The check did not run. Try again." })); }
    setVpsInfo((v) => ({ ...v, checking: false }));
  };
  const vpsRecords = vps ? vpsDnsRecords(domain, vpsInfo.targets) : [];
  return (
    <div className="space-y-3">
      <Field label="Custom domain" hint="Optional. Your published site stays available at its default address either way." error={valid ? null : "Enter a domain like www.example.com (no https:// or path)."}>
        <input type="text" className={inputCls} spellCheck={false} autoComplete="off" value={value || ""} onChange={(e) => onChange(e.target.value.trim().toLowerCase())} placeholder="www.example.com" />
      </Field>
      {domain && valid && vps ? (
        <div className="rounded-lg border border-line bg-surface-2 p-3 text-[12.5px] text-ink-2">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="font-medium text-ink">DNS records</span>
            {status === "connected" ? <StatusPill tone="green">Connected</StatusPill> : status === "pending" ? <StatusPill tone="amber">Waiting for DNS</StatusPill> : <StatusPill tone="neutral">Not requested yet</StatusPill>}
          </div>
          <p className="mb-2 text-ink-3">Add these at your domain registrar and remove any other A, AAAA or CNAME record for this name. Publishing the site requests the domain. We check the DNS every 15 minutes: once it points here the domain connects by itself and gets its SSL certificate on the first visit.</p>
          {vpsRecords.length ? (
            <table className="w-full font-mono text-[12px]">
              <thead><tr className="text-left text-ink-3"><th className="py-1 font-normal">Type</th><th className="py-1 font-normal">Host</th><th className="py-1 font-normal">Value</th></tr></thead>
              <tbody>
                {vpsRecords.map((r) => <tr key={`${r.type}${r.value}`}><td className="py-1">{r.type}</td><td className="py-1">{r.host}</td><td className="py-1 break-all">{r.value}</td></tr>)}
              </tbody>
            </table>
          ) : <p className="text-ink-3">Your agency has not set up custom domains on this server yet. Ask them for the address to point the domain at.</p>}
          {status === "pending" && vpsInfo.error ? <p className="mt-2 text-amber-300">Last check: {vpsInfo.error}</p> : null}
          {status === "pending" && siteId ? (
            <button type="button" className="mt-2 text-[12px] font-medium text-blue-300 underline-offset-4 hover:underline disabled:opacity-60" onClick={checkNow} disabled={vpsInfo.checking}>{vpsInfo.checking ? "Checking..." : "Check now"}</button>
          ) : null}
          <p className="mt-2 text-ink-3">DNS changes can take up to a few hours. Until then visitors use <span className="font-mono text-ink-2">{window.location.origin}{sitePath(accountId, siteSlug)}</span>.</p>
        </div>
      ) : domain && valid ? (
        <div className="rounded-lg border border-line bg-surface-2 p-3 text-[12.5px] text-ink-2">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="font-medium text-ink">DNS records</span>
            {status === "connected" ? <StatusPill tone="green">Connected</StatusPill> : status === "pending" ? <StatusPill tone="amber">Waiting for setup</StatusPill> : <StatusPill tone="neutral">Not requested yet</StatusPill>}
          </div>
          <p className="mb-2 text-ink-3">Add these at your domain registrar. Publishing the site requests the domain; your agency then connects it in hosting, which issues the SSL certificate. It shows as Connected only after that check passes.</p>
          <table className="w-full font-mono text-[12px]">
            <thead><tr className="text-left text-ink-3"><th className="py-1 font-normal">Type</th><th className="py-1 font-normal">Host</th><th className="py-1 font-normal">Value</th></tr></thead>
            <tbody>
              {apex ? (
                <tr><td className="py-1">A</td><td className="py-1">@</td><td className="py-1 break-all">{HOSTING_IP}</td></tr>
              ) : (
                <tr><td className="py-1">CNAME</td><td className="py-1">{host}</td><td className="py-1 break-all">{HOSTING_SITE}.web.app</td></tr>
              )}
              <tr><td className="py-1">TXT</td><td className="py-1">{apex ? "@" : host}</td><td className="py-1 break-all">hosting-site={HOSTING_SITE}</td></tr>
            </tbody>
          </table>
          <p className="mt-2 text-ink-3">Hosting may ask for one more TXT record to prove ownership; your agency will send it if so. Until then visitors use <span className="font-mono text-ink-2">{window.location.origin}{sitePath(accountId, siteSlug)}</span>.</p>
        </div>
      ) : null}
    </div>
  );
}

export default function SiteEditor({ accountId, siteId, onBack }) {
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
    if (sitesPg.usesPgSites(accountId)) {
      sitesPg.sitePages(accountId, siteId).then((pages) => setStats(Object.fromEntries(pages.map((p) => [p.page_id, p])))).catch(() => {});
      return;
    }
    getDocs(query(collection(db, "SitePage"), where("sub_account_id", "==", accountId), where("site_id", "==", siteId)))
      .then((s) => setStats(Object.fromEntries(s.docs.map((d) => [d.data().page_id, d.data()]))))
      .catch(() => {});
  }, [accountId, siteId]);

  useEffect(() => {
    let off = false;
    (async () => {
      try {
        let data;
        if (sitesPg.usesPgSites(accountId)) data = (await sitesPg.getSite(accountId, siteId).catch((e) => (e.status === 404 ? { site: null } : Promise.reject(e)))).site;
        else {
          const snap = await getDoc(doc(db, "Site", siteId));
          data = snap.exists() ? { id: snap.id, ...snap.data() } : null;
        }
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
    (sitesPg.usesPgSites(accountId) ? sitesPg.listForms(accountId) : getDocs(query(collection(db, "Form"), where("sub_account_id", "==", accountId))).then((s) => s.docs.map((d) => ({ id: d.id, ...d.data() }))))
      .then((list) => !off && setForms(list)).catch(() => {});
    bookingCalendars(accountId, () => getDocs(query(collection(db, "BookingCalendar"), where("sub_account_id", "==", accountId))).then((s) => s.docs.map((d) => ({ id: d.id, ...d.data() })))).then((list) => !off && setCalendars(list)).catch(() => {});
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
    return <Page><EmptyState title="Site not found" body="It may have been deleted, or it belongs to another sub-account." action={<Button variant="outline" size="sm" onClick={onBack}>Back to Sites</Button>} /></Page>;
  }
  if (!draft) return <Page width="full"><div className="h-[600px] animate-pulse rounded-xl bg-surface-1" aria-label="Loading editor…" /></Page>;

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
    toast("Section removed", { action: { label: "Undo", onClick: () => setDraft(clone(draft)) } });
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
    const name = await promptText({ title: isFunnel ? "Add Step" : "Add Page", label: "Name", placeholder: isFunnel ? "Order Form" : "About", confirmText: isFunnel ? "Add Step" : "Add Page" });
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
    if (draft.pages.length <= 1) return toast.error("A site needs at least one page.");
    const p = draft.pages.find((x) => x.id === id);
    if (!(await confirmAction({ title: `Delete “${p.name}”?`, description: "The page and its sections are removed when you save. If the site is published, the page goes offline at the next publish.", confirmText: "Delete Page", tone: "danger" }))) return;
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
    if (!draft.name?.trim()) return "Give the site a name in Settings.";
    if (!slugify(draft.slug)) return "Give the site a URL slug in Settings.";
    const slugs = draft.pages.map((p) => slugify(p.slug || p.name, "page"));
    const dup = slugs.find((s, i) => slugs.indexOf(s) !== i);
    if (dup) return `Two pages use the URL “${dup}”. Rename one in Page Settings.`;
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
    if (JSON.stringify(payload).length > MAX_DOC_BYTES) { toast.error("This site is too large to save. Split long pages or remove some sections."); return false; }
    setSaving(true);
    try {
      let next;
      if (sitesPg.usesPgSites(accountId)) {
        const { updated_at: _u, ...body } = payload;
        const site = await sitesPg.saveSite(accountId, siteId, body);
        next = { ...draft, ...payload, version: site.version, updated_at: site.updated_at };
      } else {
        await updateDoc(doc(db, "Site", siteId), payload);
        next = { ...draft, ...payload };
      }
      setSaved(clone(next));
      setDraft(next);
      if (!quiet) toast.success("Site saved");
      return true;
    } catch (err) {
      console.error(err);
      toast.error(err?.code === "permission-denied" ? "You do not have permission to edit sites in this sub-account." : "Could not save the site. Try again.");
      return false;
    } finally {
      setSaving(false);
    }
  };

  const publish = async () => {
    if (dirty && !(await save({ quiet: true }))) return;
    setPublishing(true);
    try {
      const res = sitesPg.usesPgSites(accountId) ? { data: await sitesPg.publishSite(accountId, siteId) } : await httpsCallable(functions, "publishSite")({ accountId, siteId });
      const url = `${window.location.origin}${res.data.path}`;
      setSaved((s) => ({ ...s, status: "published", published_slug: res.data.slug, published_at: new Date().toISOString() }));
      setDraft((d) => ({ ...d, status: "published", published_slug: res.data.slug }));
      toast.success("Published", { description: url, action: { label: "Open", onClick: () => window.open(url, "_blank", "noopener") } });
      if (res.data.domain_warning) toast.warning(res.data.domain_warning);
      loadStats();
    } catch (err) {
      console.error(err);
      toast.error(err?.message?.replace(/^FirebaseError:\s*/, "") || "Could not publish. Try again.");
    } finally {
      setPublishing(false);
    }
  };

  const unpublish = async () => {
    if (!(await confirmAction({ title: `Unpublish “${draft.name}”?`, description: "Visitors see “Page not found” until you publish again. Your pages and stats are kept.", confirmText: "Unpublish Site", tone: "danger" }))) return;
    try {
      if (sitesPg.usesPgSites(accountId)) await sitesPg.unpublishSite(accountId, siteId);
      else await httpsCallable(functions, "unpublishSite")({ accountId, siteId });
      setSaved((s) => ({ ...s, status: "draft" }));
      setDraft((d) => ({ ...d, status: "draft" }));
      toast.success("Site unpublished");
    } catch (err) {
      toast.error(err?.message || "Could not unpublish. Try again.");
    }
  };

  const back = async () => {
    if (dirty && !(await confirmAction({ title: "Leave without saving?", description: "Your changes to this site will be lost.", confirmText: "Discard Changes", tone: "danger" }))) return;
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
          {value && !videoEmbedUrl(value) ? <p className="text-[12px] text-amber-300">Only YouTube, Vimeo, Loom and Wistia links can be embedded.</p> : null}
        </div>
      );
      case "datetime": return <DateTimePicker aria-label={f.label} value={isoToLocalInput(value)} onChange={(v) => onChange(localInputToIso(v))} />;
      case "select": return <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value)}>{f.options.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}</NativeSelect>;
      case "toggle": return <Toggle checked={value} onChange={onChange} label="Yes" />;
      case "form": return (
        <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value)}>
          <option value="">Choose a form…</option>
          {forms.map((x) => <option key={x.id} value={x.id}>{x.name}{x.status === "draft" ? " (draft)" : ""}</option>)}
        </NativeSelect>
      );
      case "calendar": return (
        <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value)}>
          <option value="">Choose a calendar…</option>
          {calendars.map((c) => <option key={c.id} value={c.slug || c.id}>{c.name}{c.active === false ? " (inactive)" : ""}</option>)}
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
        eyebrow={<button type="button" onClick={back} className="inline-flex items-center gap-1 text-ink-3 transition-colors hover:text-ink"><ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />{isFunnel ? "Funnels" : "Websites"}</button>}
        title={draft.name || "Untitled"}
        description={`${isFunnel ? "Funnel" : "Website"} · ${draft.pages.length} ${isFunnel ? "step" : "page"}${draft.pages.length === 1 ? "" : "s"} · /s/…/${slugify(draft.slug) || "slug"}`}
        actions={
          <>
            <StatusPill tone={published ? "green" : "neutral"}>{published ? "Published" : "Draft"}</StatusPill>
            <Segmented aria-label="Preview device" value={device} onChange={setDevice} items={[{ key: "desktop", label: <span className="inline-flex items-center gap-1.5"><Monitor aria-hidden="true" className="h-3.5 w-3.5" />Desktop</span> }, { key: "mobile", label: <span className="inline-flex items-center gap-1.5"><Smartphone aria-hidden="true" className="h-3.5 w-3.5" />Mobile</span> }]} />
            <Button variant="outline" size="sm" onClick={() => setSettingsOpen(true)}><Settings2 aria-hidden="true" />Settings</Button>
            {liveUrl ? <Button variant="outline" size="sm" asChild><a href={liveUrl} target="_blank" rel="noopener noreferrer"><ExternalLink aria-hidden="true" />View Live</a></Button> : null}
            <Button variant="outline" size="sm" onClick={() => save()} disabled={saving || !dirty}>
              {saving ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Save aria-hidden="true" />}
              {saving ? "Saving…" : dirty ? "Save" : "Saved"}
            </Button>
            <Button size="sm" onClick={publish} disabled={publishing || saving}>
              {publishing ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Rocket aria-hidden="true" />}
              {publishing ? "Publishing…" : published ? "Publish Changes" : "Publish"}
            </Button>
          </>
        }
      />

      <div className="grid gap-4 xl:grid-cols-[260px_minmax(0,1fr)_340px]">
        {/* Left: pages, layers, library */}
        <aside className="panel flex max-h-[calc(100vh-190px)] min-h-[420px] flex-col overflow-hidden">
          <div className="border-b border-line p-2">
            <Segmented aria-label="Left panel" className="w-full [&>button]:flex-1" value={leftTab} onChange={setLeftTab} items={[{ key: "pages", label: isFunnel ? "Steps" : "Pages" }, { key: "layers", label: "Sections" }, { key: "add", label: "Add" }]} />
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
                            {st.views || st.conversions ? <span className="block text-[11.5px] tabular-nums text-ink-3">{st.views || 0} views · {st.conversions || 0} opt-ins</span> : null}
                          </button>
                          <span className="flex flex-col opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
                            <Button variant="ghost" size="icon" className="h-6 w-6" aria-label={`Move ${p.name} up`} disabled={i === 0} onClick={() => movePage(p.id, -1)}><ArrowUp aria-hidden="true" /></Button>
                            <Button variant="ghost" size="icon" className="h-6 w-6" aria-label={`Move ${p.name} down`} disabled={i === draft.pages.length - 1} onClick={() => movePage(p.id, 1)}><ArrowDown aria-hidden="true" /></Button>
                          </span>
                          <span className="flex flex-col opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
                            <Button variant="ghost" size="icon" className="h-6 w-6" aria-label={`Duplicate ${p.name}`} onClick={() => duplicatePage(p.id)}><Copy aria-hidden="true" /></Button>
                            <Button variant="ghost" size="icon" className="h-6 w-6 hover:text-red-300" aria-label={`Delete ${p.name}`} onClick={() => removePage(p.id)}><Trash2 aria-hidden="true" /></Button>
                          </span>
                        </div>
                      </li>
                    );
                  })}
                </ol>
                <Button variant="outline" size="sm" className="mt-2 w-full" onClick={addPage}><Plus aria-hidden="true" />{isFunnel ? "Add Step" : "Add Page"}</Button>
              </>
            )}
            {leftTab === "layers" && (
              <>
                <p className="px-1 pb-2 text-[12px] text-ink-3">{page.name}: drag to reorder.</p>
                {page.sections.length === 0 ? (
                  <p className="px-1 py-6 text-center text-[12.5px] text-ink-3">No sections yet. Open “Add” to insert one.</p>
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
                          <Button variant="ghost" size="icon" className="h-6 w-6" aria-label={`Move ${sectionDef(s.type)?.label} up`} disabled={i === 0} onClick={() => moveSection(s.id, -1)}><ArrowUp aria-hidden="true" /></Button>
                          <Button variant="ghost" size="icon" className="h-6 w-6" aria-label={`Move ${sectionDef(s.type)?.label} down`} disabled={i === page.sections.length - 1} onClick={() => moveSection(s.id, 1)}><ArrowDown aria-hidden="true" /></Button>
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
                  <Button variant="ghost" size="icon" className="h-7 w-7" aria-label="Move section up" onClick={() => moveSection(section.id, -1)}><ArrowUp aria-hidden="true" /></Button>
                  <Button variant="ghost" size="icon" className="h-7 w-7" aria-label="Move section down" onClick={() => moveSection(section.id, 1)}><ArrowDown aria-hidden="true" /></Button>
                  <Button variant="ghost" size="icon" className="h-7 w-7" aria-label="Duplicate section" onClick={() => duplicate(section.id)}><Copy aria-hidden="true" /></Button>
                  <Button variant="ghost" size="icon" className="h-7 w-7 hover:text-red-300" aria-label="Delete section" onClick={() => removeSection(section.id)}><Trash2 aria-hidden="true" /></Button>
                </span>
              </div>
              <div className="space-y-4 p-4">
                <p className="eyebrow">Content</p>
                {def?.fields.map((f) => (
                  <Field key={`${section.id}-${f.key}`} label={f.label} hint={f.hint}>
                    {renderField(f, section.props?.[f.key], (v) => setProp(f.key, v))}
                  </Field>
                ))}
                {section.type === "form" && section.props?.after_submit === "next" && !draft.pages[pageIdx + 1] ? <p className="text-[12px] text-amber-300">This is the last {isFunnel ? "step" : "page"}, so there is no next step. Add one or use the form's own setting.</p> : null}
                {section.type === "form" && !forms.length ? <p className="text-[12px] text-ink-3">Create a form on the Forms tab first.</p> : null}
                <div className="border-t border-line pt-4"><p className="eyebrow">Style</p></div>
                <Field label="Background"><ColorInput allowEmpty value={section.style?.background} onChange={(v) => setStyle("background", v)} /></Field>
                <Field label="Background image"><ImageInput value={section.style?.background_image} onChange={(v) => setStyle("background_image", v)} accountId={accountId} folder={siteId} /></Field>
                <Field label="Text colour"><ColorInput allowEmpty value={section.style?.text} onChange={(v) => setStyle("text", v)} /></Field>
                <Field label="Button / accent colour"><ColorInput allowEmpty value={section.style?.accent} onChange={(v) => setStyle("accent", v)} /></Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Spacing"><NativeSelect value={section.style?.padding || "lg"} onChange={(e) => setStyle("padding", e.target.value)}>{PADDINGS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}</NativeSelect></Field>
                  <Field label="Width"><NativeSelect value={section.style?.width || "normal"} onChange={(e) => setStyle("width", e.target.value)}>{WIDTHS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}</NativeSelect></Field>
                  <Field label="Alignment"><NativeSelect value={section.style?.align || "center"} onChange={(e) => setStyle("align", e.target.value)}><option value="center">Center</option><option value="left">Left</option></NativeSelect></Field>
                  <Field label="Font"><NativeSelect value={section.style?.font || ""} onChange={(e) => setStyle("font", e.target.value)}><option value="">Site font</option>{FONTS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}</NativeSelect></Field>
                </div>
              </div>
            </div>
          ) : (
            <div>
              <div className="border-b border-line px-4 py-3"><h2 className="text-[14px] font-semibold text-ink">{isFunnel ? "Step" : "Page"} Settings</h2></div>
              <div className="space-y-4 p-4">
                <Field label="Name"><TextInput value={page.name} onChange={(v) => withPage((p) => { p.name = v; })} /></Field>
                <Field label="URL slug" hint={`/s/…/${slugify(draft.slug) || "site"}/${slugify(page.slug || page.name, "page")}`}>
                  <TextInput spellCheck={false} value={page.slug} onChange={(v) => withPage((p) => { p.slug = v.toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 60); })} />
                </Field>
                <div className="border-t border-line pt-4"><p className="eyebrow">Search & sharing</p></div>
                <Field label="Page title" hint={`${(page.seo?.title || "").length}/60 characters recommended`}><TextInput value={page.seo?.title} onChange={(v) => withPage((p) => { p.seo = { ...(p.seo || {}), title: v.slice(0, 120) }; })} placeholder={page.name} /></Field>
                <Field label="Meta description" hint={`${(page.seo?.description || "").length}/160 characters recommended`}><TextArea value={page.seo?.description} onChange={(v) => withPage((p) => { p.seo = { ...(p.seo || {}), description: v.slice(0, 300) }; })} /></Field>
                <Field label="Social share image" hint="1200 × 630 works best."><ImageInput value={page.seo?.og_image} onChange={(v) => withPage((p) => { p.seo = { ...(p.seo || {}), og_image: v }; })} accountId={accountId} folder={siteId} /></Field>
                <Field label="Search engines" hint="Hidden pages get a noindex tag and are left out of the sitemap. Use it for thank-you and members-only steps.">
                  <Toggle id="page-noindex" checked={page.seo?.noindex === true} onChange={(v) => withPage((p) => { p.seo = { ...(p.seo || {}), noindex: v }; })} label="Hide this page from search engines" />
                </Field>
                {published ? (
                  <p className="text-[12px] text-ink-3">
                    Sitemap for Google Search Console:{" "}
                    <a className="break-all font-mono text-ink-2 underline underline-offset-2" href={sitemapUrl} target="_blank" rel="noopener noreferrer">{sitemapUrl}</a>
                  </p>
                ) : null}
                <div className="border-t border-line pt-4"><p className="eyebrow">Stats</p></div>
                <dl className="grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-lg border border-line p-2"><dt className="text-[11.5px] text-ink-3">Views</dt><dd className="text-[18px] font-semibold tabular-nums text-ink">{pageStats.views || 0}</dd></div>
                  <div className="rounded-lg border border-line p-2"><dt className="text-[11.5px] text-ink-3">Opt-ins</dt><dd className="text-[18px] font-semibold tabular-nums text-ink">{pageStats.conversions || 0}</dd></div>
                  <div className="rounded-lg border border-line p-2"><dt className="text-[11.5px] text-ink-3">Rate</dt><dd className="text-[18px] font-semibold tabular-nums text-ink">{pageStats.views ? `${Math.round(((pageStats.conversions || 0) / pageStats.views) * 100)}%` : "—"}</dd></div>
                </dl>
                <p className="text-[12px] text-ink-3">Unique visitors per browser session on the published page. Opt-ins count form submissions made on this page.</p>
                {liveUrl ? <Button variant="outline" size="sm" className="w-full" onClick={() => copyText(liveUrl, "Page link copied")}><Copy aria-hidden="true" />Copy Page Link</Button> : null}
              </div>
            </div>
          )}
        </aside>
      </div>

      <FormDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        title={`${isFunnel ? "Funnel" : "Website"} Settings`}
        description="Changes apply when you save."
        size="lg"
        onSubmit={() => setSettingsOpen(false)}
        submitText="Done"
        footerStart={published ? <Button type="button" variant="ghost" className="text-red-300 hover:text-red-200" onClick={unpublish}>Unpublish</Button> : null}
      >
        <div className="space-y-4">
          <Field label="Name" required><TextInput value={draft.name} onChange={(v) => mutate((d) => { d.name = v; })} /></Field>
          <Field label="URL slug" required hint={`${window.location.origin}/s/${accountId}/${slugify(draft.slug) || "…"}`}>
            <TextInput spellCheck={false} value={draft.slug} onChange={(v) => mutate((d) => { d.slug = v.toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 60); })} />
          </Field>
          <Field label="Type" hint="Funnels show steps in order and “Next step” buttons move forward. Websites show a menu of pages.">
            <NativeSelect value={draft.type} onChange={(e) => mutate((d) => { d.type = e.target.value; })}>
              <option value="funnel">Funnel</option>
              <option value="website">Website</option>
            </NativeSelect>
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Font"><NativeSelect value={draft.theme.font || "sans"} onChange={(e) => mutate((d) => { d.theme.font = e.target.value; })}>{FONTS.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</NativeSelect></Field>
            <Field label="Brand colour"><ColorInput value={draft.theme.primary} onChange={(v) => mutate((d) => { d.theme.primary = v; })} /></Field>
            <Field label="Page background"><ColorInput value={draft.theme.background} onChange={(v) => mutate((d) => { d.theme.background = v; })} /></Field>
            <Field label="Text colour"><ColorInput value={draft.theme.text} onChange={(v) => mutate((d) => { d.theme.text = v; })} /></Field>
          </div>
          <div className="border-t border-line pt-4">
            <DomainPanel value={draft.domain?.name} onChange={(v) => mutate((d) => { d.domain = { ...(d.domain || {}), name: v, requested_at: d.domain?.requested_at || new Date().toISOString() }; })} accountId={accountId} siteSlug={slugify(draft.slug)} siteId={siteId} />
          </div>
        </div>
      </FormDialog>
    </Page>
  );
}
