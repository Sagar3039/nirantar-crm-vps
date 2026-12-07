import { BRAND } from "@/lib/brand";
import { useState, useEffect, useMemo, useRef } from "react";
import AiAssistMenu from "@/components/ai/AiAssistMenu";
import {
  Mail, Plus, Search, Edit2, Copy, Trash2, Eye,
  Sparkles, Loader2, Calendar, AlertCircle, X, Folder, Send, Link2
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, Segmented } from "@/components/app/kit";
import EmailBuilder from "./EmailBuilder";
import { renderBlocksToHtml, starterBlocks } from "./emailBlocks";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { pgCreateEmailTemplate, pgDeleteEmailTemplate, pgListEmailTemplates, pgSendTemplateTest, pgUpdateEmailTemplate } from "@/lib/marketingApi";
import { scopedList } from "@/lib/accountDocs";
import { MERGE_TAGS, renderTemplate } from "@/lib/templateRender";
import { SYSTEM_EMAIL_TEMPLATES, TEMPLATE_CATEGORIES } from "./systemEmailTemplates";

/** Translation key of a built-in template category ("Welcome & Onboarding" -> welcome). */
const CATEGORY_KEYS = { "All Categories": "all", "Welcome & Onboarding": "welcome", "Promotional & Offers": "promo", "Newsletter & Digest": "newsletter", "Nurture & Follow-Up": "nurture", "Events & Webinars": "events", "Feedback & Reviews": "feedback" }; // i18n-ignore: lookup keys, labels come from marketing:templates.system.category
import { useTranslation, Trans } from "@/i18n/react";
import { formatDate } from "@/i18n/format";

const SAMPLE_CONTACT = {
  first_name: "Sarah",
  last_name: "Jenkins",
  full_name: "Sarah Jenkins",
  email: "sarah.j@example.com",
  phone: "+1 (555) 234-5678",
  company: "Apex Innovations",
  job_title: "Head of Marketing",
};

export default function EmailTemplatesView({ accountId }) {
  const { t } = useTranslation("marketing");
  const [templates, setTemplates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");

  // Create / Edit modal state
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState(null);
  const [formData, setFormData] = useState({ name: "", subject: "", body: "", folder: "", editor: "plain", blocks: [], design: null, html: "" });
  const [folderFilter, setFolderFilter] = useState("all"); // "all" | "" (no folder) | folder name
  const [triggerLinks, setTriggerLinks] = useState([]);
  const [usage, setUsage] = useState(null); // workflows using the template that is about to be deleted
  const [testingId, setTestingId] = useState(null);
  const [formErrors, setFormErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [viewTab, setViewTab] = useState("my"); // "my" | "library"
  const [selectedCategory, setSelectedCategory] = useState("All Categories");
  const [activeField, setActiveField] = useState("body"); // 'subject' | 'body'

  // Standalone Preview Modal
  const [previewingTemplate, setPreviewingTemplate] = useState(null);

  // Delete confirm modal state
  const [deletingTemplate, setDeletingTemplate] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const subjectRef = useRef(null);
  const bodyRef = useRef(null);

  useEffect(() => {
    fetchTemplates();
  }, [accountId]);

  const fetchTemplates = async () => {
    if (!accountId) return;
    setLoading(true);
    try {
      // the templates live on the VPS (src/lib/marketingApi.js)
      scopedList("TriggerLink", accountId)
        .then((links) => setTriggerLinks(links))
        .catch(() => {});
      const list = await pgListEmailTemplates(accountId);
      list.sort((a, b) => new Date(b.updated_at || b.created_at || 0) - new Date(a.updated_at || a.created_at || 0));
      setTemplates(list);
    } catch (err) {
      console.error("Failed to load email templates:", err);
      toast.error(t("templates.toasts.loadFailed"));
    } finally {
      setLoading(false);
    }
  };

  const folders = useMemo(() => Array.from(new Set(templates.map((t) => (t.folder || "").trim()).filter(Boolean))).sort(), [templates]);

  const filteredTemplates = useMemo(() => {
    const q = search.trim().toLowerCase();
    return templates.filter((t) => {
      if (!q && folderFilter !== "all" && (t.folder || "").trim() !== folderFilter) return false;
      return !q ||
        (t.name || "").toLowerCase().includes(q) ||
        (t.subject || "").toLowerCase().includes(q) ||
        (t.body || "").toLowerCase().includes(q);
    });
  }, [templates, search, folderFilter]);

  const handleOpenCreate = () => {
    setEditingTemplate(null);
    setFormData({ name: "", subject: "", body: "", folder: folderFilter !== "all" ? folderFilter : "", editor: "plain", blocks: [], design: null, html: "" });
    setFormErrors({});
    setIsModalOpen(true);
  };

  const handleOpenEdit = (template) => {
    setEditingTemplate(template);
    setFormData({
      name: template.name || "",
      subject: template.subject || "",
      body: template.editor === "blocks" ? "" : template.body || "",
      folder: template.folder || "",
      editor: template.editor === "blocks" ? "blocks" : "plain",
      blocks: Array.isArray(template.content_blocks) ? template.content_blocks : [],
      design: template.design || null,
      html: template.editor === "blocks" ? template.body || "" : "",
    });
    setFormErrors({});
    setIsModalOpen(true);
  };

  // Which workflows send this template? Deleting it would make their "Send email" step fail.
  useEffect(() => {
    if (!deletingTemplate) { setUsage(null); return undefined; }
    let cancelled = false;
    // Firestore, or the VPS API for a sub-account on the VPS (src/lib/accountDocs.js)
    scopedList("Automation", accountId)
      .then((list) => {
        const uses = [];
        const walk = (steps) => (steps || []).some((st) => (st.type === "send_email" && st.config?.template_id === deletingTemplate.id) || (st.kind === "if_else" && ((st.branches || []).some((b) => walk(b.steps)) || walk(st.else_steps))));
        list.forEach((d) => {
          const w = d;
          if (w.deleted_at) return;
          const legacy = (w.actions || []).some((a) => a.type === "send_email" && a.config?.template_id === deletingTemplate.id);
          if (legacy || walk(w.steps)) uses.push({ id: d.id, name: w.name || "Untitled workflow", published: w.status === "active" });
        });
        if (!cancelled) setUsage(uses);
      })
      .catch(() => { if (!cancelled) setUsage([]); });
    return () => { cancelled = true; };
  }, [deletingTemplate, accountId]);

  const handleSendTest = async (template) => {
    setTestingId(template.id);
    try {
      const res = { data: await pgSendTemplateTest(accountId, template.id) }; // the VPS (no sendTemplateTest function)
      toast.success(t("campaigns.list.toasts.testSent", { to: res.data?.to }));
    } catch (err) {
      toast.error(err?.message || t("campaigns.list.toasts.testFailed"));
    } finally {
      setTestingId(null);
    }
  };

  const handleDuplicate = async (template) => {
    try {
      const newName = `${template.name || "Email Template"} (Copy)`;
      const save = (data) => pgCreateEmailTemplate(accountId, data);
      await save({
        sub_account_id: accountId,
        name: newName,
        subject: template.subject || "",
        body: template.body || "",
        folder: template.folder || "",
        editor: template.editor || "plain",
        body_format: template.body_format || "text",
        ...(template.editor === "blocks" ? { content_blocks: template.content_blocks || [], design: template.design || null } : {}),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
      toast.success(t("templates.toasts.duplicated", { name: newName }));
      fetchTemplates();
    } catch (err) {
      console.error("Failed to duplicate email template:", err);
      toast.error(t("templates.toasts.duplicateFailed"));
    }
  };

  const handleDelete = async () => {
    if (!deletingTemplate) return;
    setDeleting(true);
    try {
      await pgDeleteEmailTemplate(accountId, deletingTemplate.id);
      toast.success(t("templates.toasts.deleted", { name: deletingTemplate.name }));
      setDeletingTemplate(null);
      fetchTemplates();
    } catch (err) {
      console.error("Failed to delete email template:", err);
      toast.error(t("templates.toasts.deleteFailed"));
    } finally {
      setDeleting(false);
    }
  };

  const insertTag = (tag) => {
    const isSubject = activeField === "subject";
    const el = isSubject ? subjectRef.current : bodyRef.current;
    const tagText = `{{${tag}}}`;

    if (!el) {
      if (isSubject) setFormData((prev) => ({ ...prev, subject: prev.subject + tagText }));
      else setFormData((prev) => ({ ...prev, body: prev.body + tagText }));
      return;
    }

    const start = el.selectionStart || 0;
    const end = el.selectionEnd || 0;
    const currentVal = isSubject ? formData.subject : formData.body;
    const next = currentVal.slice(0, start) + tagText + currentVal.slice(end);

    if (isSubject) setFormData((prev) => ({ ...prev, subject: next }));
    else setFormData((prev) => ({ ...prev, body: next }));

    setTimeout(() => {
      el.focus();
      el.setSelectionRange(start + tagText.length, start + tagText.length);
    }, 0);
  };

  const handleSave = async (e) => {
    e.preventDefault();
    const errors = {};
    if (!formData.name.trim()) errors.name = "Template name is required";
    if (!formData.subject.trim()) errors.subject = "Subject line is required";
    const isBlocks = formData.editor === "blocks";
    if (isBlocks ? !formData.blocks.length : !formData.body.trim()) errors.body = isBlocks ? "Add at least one block" : "Email body is required";

    if (Object.keys(errors).length > 0) {
      setFormErrors(errors);
      return;
    }

    // Block emails store the generated HTML in body (body_format "html") so campaigns, bulk email and the
    // workflow "Send email" step can send it; the blocks are kept for editing.
    const bodyFields = isBlocks
      ? { body: formData.html || renderBlocksToHtml(formData.blocks, formData.design), body_format: "html", editor: "blocks", content_blocks: formData.blocks, design: formData.design || null }
      : { body: formData.body, body_format: "text", editor: "plain", content_blocks: [], design: null };
    setSaving(true);
    try {
      if (editingTemplate) {
        await pgUpdateEmailTemplate(accountId, editingTemplate.id, {
          name: formData.name.trim(),
          subject: formData.subject.trim(),
          ...bodyFields,
          folder: formData.folder.trim(),
          updated_at: new Date().toISOString(),
        });
        toast.success(t("templates.toasts.updated"));
      } else {
        await pgCreateEmailTemplate(accountId, {
          sub_account_id: accountId,
          name: formData.name.trim(),
          subject: formData.subject.trim(),
          ...bodyFields,
          folder: formData.folder.trim(),
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        });
        toast.success(t("templates.toasts.created"));
      }
      setIsModalOpen(false);
      fetchTemplates();
    } catch (err) {
      console.error("Failed to save email template:", err);
      toast.error(t("templates.toasts.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  const handleUseSystemTemplate = (tmpl) => {
    setEditingTemplate(null);
    setFormData({
      name: `${tmpl.name}`,
      subject: tmpl.subject,
      body: "",
      folder: tmpl.category || "",
      editor: "blocks",
      blocks: tmpl.blocks || [],
      design: null,
      html: ""
    });
    setFormErrors({});
    setIsModalOpen(true);
  };

  return (
    <div className="flex flex-col gap-4">
      {/* Top Tabs: My Templates vs Template Library */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-3">
        <Segmented
          value={viewTab}
          onChange={setViewTab}
          items={[
            { key: "my", label: t("templates.tabs.mine", { count: templates.length }) },
            { key: "library", label: t("templates.tabs.library", { count: SYSTEM_EMAIL_TEMPLATES.length }) }
          ]}
        />
        {viewTab === "my" && (
          <Button onClick={handleOpenCreate} size="sm">
            <Plus aria-hidden="true" /> {t("templates.create")}
          </Button>
        )}
      </div>

      {viewTab === "library" ? (
        <div className="space-y-4">
          {/* Categories */}
          <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label={t("templates.categories")}>
            {TEMPLATE_CATEGORIES.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setSelectedCategory(cat)}
                aria-pressed={selectedCategory === cat}
                className={`px-3 py-1 rounded-full text-xs border transition-colors ${
                  selectedCategory === cat
                    ? "bg-surface-4 text-ink border-line-2 font-medium"
                    : "bg-surface-1 text-ink-3 border-line hover:bg-surface-3 hover:text-ink"
                }`}
              >
                {t(`templates.system.category.${CATEGORY_KEYS[cat]}`, { defaultValue: cat })}
              </button>
            ))}
          </div>

          {/* System Templates Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {SYSTEM_EMAIL_TEMPLATES.filter(
              (t) =>
                (selectedCategory === "All Categories" || t.category === selectedCategory) &&
                (!search.trim() ||
                  t.name.toLowerCase().includes(search.toLowerCase()) ||
                  t.subject.toLowerCase().includes(search.toLowerCase()) ||
                  t.desc.toLowerCase().includes(search.toLowerCase()))
            ).map((tmpl) => (
              <div
                key={tmpl.id}
                className="panel p-4 flex flex-col justify-between hover:border-primary/50 transition-colors border border-line"
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium uppercase tracking-wider text-blue-400 bg-blue-500/10 px-2 py-0.5 rounded">
                      {CATEGORY_KEYS[tmpl.category] ? t(`templates.system.category.${CATEGORY_KEYS[tmpl.category]}`) : tmpl.category}
                    </span>
                    <span className="text-[11px] text-ink-4">{t("templates.dragDrop")}</span>
                  </div>
                  <h4 className="text-[14px] font-semibold text-ink line-clamp-1">{t(`templates.system.${tmpl.id}.name`, { defaultValue: tmpl.name })}</h4>
                  <p className="text-[12px] text-ink-3 font-mono line-clamp-1">{tmpl.subject}</p>
                  <p className="text-[12.5px] text-ink-3 line-clamp-2 leading-relaxed">{t(`templates.system.${tmpl.id}.desc`, { defaultValue: tmpl.desc })}</p>
                </div>

                <div className="flex items-center justify-between border-t border-line/60 pt-3 mt-4 gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      setPreviewingTemplate({
                        name: tmpl.name,
                        subject: tmpl.subject,
                        body_format: "html",
                        body: renderBlocksToHtml(tmpl.blocks),
                        content_blocks: tmpl.blocks
                      })
                    }
                    className="flex-1"
                  >
                    <Eye aria-hidden="true" className="w-3.5 h-3.5" /> {t("templates.preview")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => handleUseSystemTemplate(tmpl)}
                    className="flex-1"
                  >
                    <Copy aria-hidden="true" className="w-3.5 h-3.5" /> {t("templates.use")}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <>
          {/* Search and Action Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="relative w-full sm:w-72">
              <Search aria-hidden="true" className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-4" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label={t("templates.search")}
                placeholder={t("templates.searchPlaceholder")}
                className="h-8 pl-8 text-[13px]"
              />
            </div>
          </div>

          {/* Folders */}
          {(folders.length > 0 || folderFilter !== "all") && !search.trim() && (
            <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label={t("templates.folders")}>
              {[["all", "All Templates"], ["", "No Folder"], ...folders.map((f) => [f, f])].map(([value, label]) => (
                <button key={`f-${value}`} type="button" onClick={() => setFolderFilter(value)} aria-pressed={folderFilter === value}
                  className={`flex items-center gap-1.5 px-3 py-1 rounded-full text-xs border transition-colors ${folderFilter === value ? "bg-surface-4 text-ink border-line-2" : "bg-surface-1 text-ink-3 border-line hover:bg-surface-3 hover:text-ink"}`}>
                  {value !== "all" && <Folder aria-hidden="true" className="w-3 h-3" />}{label}
                </button>
              ))}
            </div>
          )}

          {/* Templates List */}
          {loading ? (
            <div className="flex items-center justify-center py-16 text-ink-3 text-sm">
              <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin mr-2 text-ink-3" /> {t("templates.loading")}
            </div>
          ) : filteredTemplates.length === 0 ? (
            <section className="panel">
              <EmptyState
                icon={Mail}
                title={search ? t("templates.empty.noMatch") : t("templates.empty.none")}
                body={search ? "Try a different name or subject, or pick one from the Template Library." : "Create a template or choose a ready-made one from the Template Library."}
                action={
                  <div className="flex items-center gap-2">
                    <Button onClick={() => setViewTab("library")} variant="outline" size="sm">
                      <Sparkles aria-hidden="true" /> {t("templates.empty.browse")}
                    </Button>
                    <Button onClick={handleOpenCreate} size="sm">
                      <Plus aria-hidden="true" /> {t("templates.empty.blank")}
                    </Button>
                  </div>
                }
              />
            </section>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredTemplates.map((template) => (
            <div
              key={template.id}
              className="bg-surface-1 border border-line rounded-xl p-4 flex flex-col justify-between transition-shadow group relative"
            >
              <div>
                <div className="flex items-start justify-between gap-2 mb-2">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 rounded-lg bg-blue-500/10 text-blue-400 flex items-center justify-center flex-shrink-0">
                      <Mail aria-hidden="true" className="w-4 h-4" />
                    </div>
                    <div>
                      <h3 className="font-semibold text-sm text-ink line-clamp-1">{template.name}</h3>
                      <p className="text-[11px] text-ink-3 line-clamp-1">{t("templates.card.subject", { subject: template.subject })}</p>
                      {template.folder && <p className="text-[10px] text-ink-3 flex items-center gap-1 mt-0.5"><Folder aria-hidden="true" className="w-3 h-3" />{template.folder}</p>}
                    </div>
                  </div>
                </div>

                <div className="p-3 bg-surface-2 rounded-lg text-xs text-ink-3 line-clamp-3 mb-3 border border-line font-mono">
                  {template.editor === "blocks" ? <span className="font-sans">{t("templates.card.blocks", { count: (template.content_blocks || []).length })}</span> : template.body || <span className="italic">{t("templates.card.noContent")}</span>}
                </div>
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-line text-xs">
                <span className="text-[10px] text-ink-3 flex items-center gap-1">
                  <Calendar aria-hidden="true" className="w-3 h-3" />
                  {template.updated_at
                    ? formatDate(template.updated_at)
                    : t("templates.card.recently")}
                </span>

                <div className="flex items-center gap-1">
                  <button aria-label={t("templates.card.livePreview")}
                    onClick={() => setPreviewingTemplate(template)}
                    className="p-1.5 rounded-md text-ink-3 hover:text-blue-400 hover:bg-blue-500/10 transition-colors"
                    title={t("templates.card.livePreview")}
                  >
                    <Eye aria-hidden="true" className="w-3.5 h-3.5" />
                  </button>
                  <button
                    onClick={() => handleSendTest(template)}
                    disabled={testingId === template.id}
                    className="p-1.5 rounded-md text-ink-3 hover:text-emerald-400 hover:bg-emerald-500/10 transition-colors disabled:opacity-50"
                    title={t("campaigns.list.actions.testHint")}
                    aria-label={t("templates.card.sendTest")}
                  >
                    {testingId === template.id ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : <Send aria-hidden="true" className="w-3.5 h-3.5" />}
                  </button>
                  <button aria-label={t("templates.card.duplicate")}
                    onClick={() => handleDuplicate(template)}
                    className="p-1.5 rounded-md text-ink-3 hover:text-ink hover:bg-surface-3 transition-colors"
                    title={t("templates.card.duplicate")}
                  >
                    <Copy aria-hidden="true" className="w-3.5 h-3.5" />
                  </button>
                  <button aria-label={t("common:actions.edit")}
                    onClick={() => handleOpenEdit(template)}
                    className="p-1.5 rounded-md text-ink-3 hover:text-primary hover:bg-primary/10 transition-colors"
                    title={t("common:actions.edit")}
                  >
                    <Edit2 aria-hidden="true" className="w-3.5 h-3.5" />
                  </button>
                  <button aria-label={t("common:actions.delete")}
                    onClick={() => setDeletingTemplate(template)}
                    className="p-1.5 rounded-md text-ink-3 hover:text-destructive hover:bg-destructive/10 transition-colors"
                    title={t("common:actions.delete")}
                  >
                    <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
      </>
      )}

      {/* Create / Edit Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4">
          <div className={`bg-surface-1 text-ink rounded-xl w-full ${formData.editor === "blocks" ? "max-w-6xl" : "max-w-2xl"} border border-line flex flex-col max-h-[92vh] overflow-hidden animate-in zoom-in-95 duration-150`}>
            {/* Header */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-line bg-surface-2">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-lg bg-surface-3 border border-line text-ink-3 flex items-center justify-center">
                  <Mail aria-hidden="true" className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-[15px] font-semibold">
                    {editingTemplate ? t("templates.editor.titleEdit") : t("templates.editor.titleNew")}
                  </h2>
                  <p className="text-xs text-ink-3">
                    {t("templates.editor.desc")}
                  </p>
                </div>
              </div>
              <button aria-label={t("common:actions.close")}
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="p-1.5 rounded-lg text-ink-3 hover:text-ink hover:bg-surface-3 transition-colors"
              >
                <X aria-hidden="true" className="w-4 h-4" />
              </button>
            </div>

            {/* Form */}
            <form onSubmit={handleSave} className="flex-1 overflow-y-auto p-6 space-y-4">
              <div>
                <Label className="text-xs font-semibold block mb-1">{t("templates.editor.name")}</Label>
                <Input
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  placeholder={t("templates.editor.namePlaceholder")}
                  className="rounded-xl text-xs"
                />
                {formErrors.name && <p className="text-[11px] text-destructive mt-1">{formErrors.name}</p>}
              </div>

              <div>
                <Label className="text-xs font-semibold block mb-1">{t("templates.editor.folder")}</Label>
                <Input
                  list="email-template-folders"
                  value={formData.folder}
                  onChange={(e) => setFormData({ ...formData, folder: e.target.value })}
                  placeholder={t("templates.editor.folderPlaceholder")}
                  className="rounded-xl text-xs"
                  maxLength={60}
                />
                <datalist id="email-template-folders">{folders.map((f) => <option key={f} value={f} />)}</datalist>
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <Label className="text-xs font-semibold block">{t("templates.editor.subject")}</Label>
                  <AiAssistMenu accountId={accountId} value={formData.subject || ""} onChange={(v) => setFormData((prev) => ({ ...prev, subject: v }))} surface="email_templates" channel="email" field="subject" subjectSource={formData.body || ""} />
                </div>
                <Input
                  ref={subjectRef}
                  value={formData.subject}
                  onChange={(e) => setFormData({ ...formData, subject: e.target.value })}
                  onFocus={() => setActiveField("subject")}
                  placeholder={t("templates.editor.subjectPlaceholder", { firstName: "{{first_name}}", brand: BRAND.name })}
                  className="rounded-xl text-xs"
                />
                {formErrors.subject && <p className="text-[11px] text-destructive mt-1">{formErrors.subject}</p>}
              </div>

              <div className="flex items-center justify-between gap-2">
                <Label className="text-xs font-semibold">{t("templates.editor.editor")}</Label>
                <Segmented
                  aria-label={t("templates.editor.editor")}
                  items={[{ key: "plain", label: t("templates.editor.plain") }, { key: "blocks", label: t("campaigns.editor.blocks") }]}
                  value={formData.editor}
                  onChange={(editor) => setFormData((prev) => ({
                    ...prev,
                    editor,
                    blocks: editor === "blocks" && !prev.blocks.length ? starterBlocks() : prev.blocks,
                  }))}
                />
              </div>

              {formData.editor === "blocks" ? (
                <div className="space-y-1.5">
                  <EmailBuilder
                    accountId={accountId}
                    value={{ blocks: formData.blocks, design: formData.design }}
                    onChange={({ blocks, design, html }) => setFormData((prev) => ({ ...prev, blocks, design, html }))}
                  />
                  {formErrors.body && <p className="text-[11px] text-destructive mt-1">{formErrors.body}</p>}
                </div>
              ) : (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label className="text-xs font-semibold">{t("templates.editor.body")}</Label>
                  <span className="flex items-center gap-1.5 text-[11px] text-ink-3">{t("templates.editor.supportsTags")}<AiAssistMenu accountId={accountId} value={formData.body || ""} onChange={(v) => setFormData((prev) => ({ ...prev, body: v }))} surface="email_templates" channel="email" label="AI" /></span>
                </div>
                <Textarea
                  ref={bodyRef}
                  value={formData.body}
                  onChange={(e) => setFormData({ ...formData, body: e.target.value })}
                  onFocus={() => setActiveField("body")}
                  rows={8}
                  placeholder={t("templates.editor.bodyPlaceholder", { firstName: "{{first_name}}", company: "{{company}}" })}
                  className="rounded-xl text-xs resize-none font-sans leading-relaxed"
                />
                {formErrors.body && <p className="text-[11px] text-destructive mt-1">{formErrors.body}</p>}
              </div>
              )}

              {/* Merge Tags Helper */}
              <div className="p-3 bg-surface-2 border border-line rounded-xl space-y-2">
                <span className="text-[11px] font-semibold text-ink-3 flex items-center gap-1.5">
                  <Sparkles aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" /> {activeField === "subject" ? t("templates.editor.insertSubject") : t("templates.editor.insertBody")}
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {MERGE_TAGS.map((t) => (
                    <button
                      key={t.tag}
                      type="button"
                      onClick={() => insertTag(t.tag)}
                      className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-canvas border border-line hover:bg-surface-3 hover:border-primary/40 text-ink transition"
                    >
                      +{t.label} <span className="text-[10px] text-ink-3">({`{{${t.tag}}}`})</span>
                    </button>
                  ))}
                  {triggerLinks.map((l) => (
                    <button key={l.id} type="button" onClick={() => insertTag(`trigger_link.${l.key}`)} className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-canvas border border-line hover:bg-surface-3 hover:border-primary/40 text-ink transition flex items-center gap-1">
                      <Link2 aria-hidden="true" className="w-3 h-3" />{l.name} <span className="text-[10px] text-ink-3">{t("templates.editor.triggerLink")}</span>
                    </button>
                  ))}
                </div>
              </div>
            </form>

            {/* Footer */}
            <div className="flex items-center justify-between px-6 py-3.5 border-t border-line bg-surface-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setIsModalOpen(false)}
                className="rounded-xl text-xs"
              >
                {t("common:actions.cancel")}
              </Button>
              <Button
                onClick={handleSave}
                disabled={saving}
                className="rounded-xl text-xs gap-1.5 font-semibold px-5"
              >
                {saving && <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" />}
                {editingTemplate ? t("common:actions.save_changes") : t("templates.create")}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Standalone Live Preview Modal */}
      {previewingTemplate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4">
          <div className="bg-surface-1 text-ink rounded-xl w-full max-w-lg border border-line flex flex-col max-h-[85vh] overflow-hidden animate-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-line bg-surface-2">
              <div>
                <h3 className="font-semibold text-sm">{t("templates.previewDialog.title")}</h3>
                <p className="text-[11px] text-ink-3">
                  <Trans t={t} i18nKey="templates.previewDialog.sample" values={{ name: SAMPLE_CONTACT.full_name, company: SAMPLE_CONTACT.company }} components={{ b: <strong /> }} />
                </p>
              </div>
              <button aria-label={t("common:actions.close")}
                onClick={() => setPreviewingTemplate(null)}
                className="p-1 rounded-md text-ink-3 hover:text-ink"
              >
                <X aria-hidden="true" className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3 overflow-y-auto">
              <div className="p-3 bg-surface-2 rounded-xl border border-line space-y-1 text-xs">
                <div className="flex items-center gap-2 text-ink-3">
                  <span className="font-semibold text-ink w-16">{t("templates.previewDialog.subject")}</span>
                  <span className="text-ink font-medium">
                    {renderTemplate(previewingTemplate.subject, SAMPLE_CONTACT) || t("templates.previewDialog.noSubject")}
                  </span>
                </div>
                <div className="flex items-center gap-2 text-ink-3 text-[11px]">
                  <span className="font-semibold w-16">{t("templates.previewDialog.to")}</span>
                  <span>{SAMPLE_CONTACT.full_name} &lt;{SAMPLE_CONTACT.email}&gt;</span>
                </div>
              </div>

              {previewingTemplate.body_format === "html" ? (
                <iframe title={t("templates.previewDialog.frame")} sandbox="" srcDoc={renderTemplate(previewingTemplate.body, SAMPLE_CONTACT)} className="h-[420px] w-full rounded-xl border border-line bg-white" />
              ) : (
              <div className="p-4 bg-canvas border border-line rounded-xl text-xs whitespace-pre-wrap leading-relaxed min-h-[160px]">
                {renderTemplate(previewingTemplate.body, SAMPLE_CONTACT) || (
                  <span className="italic text-ink-3">{t("templates.previewDialog.empty")}</span>
                )}
              </div>
              )}
            </div>

            <div className="flex justify-end px-5 py-3 border-t border-line bg-surface-2">
              <Button
                variant="outline"
                onClick={() => setPreviewingTemplate(null)}
                className="rounded-xl text-xs"
              >
                {t("templates.previewDialog.close")}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deletingTemplate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4">
          <div className="bg-surface-1 text-ink rounded-xl w-full max-w-sm border border-line p-5 space-y-4 animate-in zoom-in-95 duration-150">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-destructive/10 text-destructive flex items-center justify-center flex-shrink-0">
                <AlertCircle aria-hidden="true" className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-semibold text-sm">{t("templates.deleteDialog.title")}</h3>
                <p className="text-xs text-ink-3">
                  {t("templates.deleteDialog.body", { name: deletingTemplate.name })}
                </p>
              </div>
            </div>
            {usage && usage.length > 0 && (
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-300">
                <p className="font-semibold">{t("templates.deleteDialog.usedBy", { count: usage.length })}</p>
                <ul className="mt-1 list-disc pl-4">{usage.slice(0, 6).map((u) => <li key={u.id}>{u.name}{u.published ? ` ${t("templates.deleteDialog.published")}` : ""}</li>)}</ul>
                <p className="mt-1">{t("templates.deleteDialog.willFail")}</p>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <Button
                variant="outline"
                onClick={() => setDeletingTemplate(null)}
                disabled={deleting}
                className="rounded-xl text-xs"
              >
                {t("common:actions.cancel")}
              </Button>
              <Button
                variant="destructive"
                onClick={handleDelete}
                disabled={deleting}
                className="rounded-xl text-xs gap-1.5"
              >
                {deleting && <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" />}
                {t("common:actions.delete")}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
