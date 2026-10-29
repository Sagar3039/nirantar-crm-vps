import { useState, useEffect, useMemo, useRef } from "react";
import {
  Mail, Plus, Search, Edit2, Copy, Trash2, Eye,
  Sparkles, Loader2, Calendar, AlertCircle, X, Folder, Send, Link2
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { db, functions } from "@/lib/firebase";
import { MERGE_TAGS, renderTemplate } from "@/lib/templateRender";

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
  const [templates, setTemplates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");

  // Create / Edit modal state
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState(null);
  const [formData, setFormData] = useState({ name: "", subject: "", body: "", folder: "" });
  const [folderFilter, setFolderFilter] = useState("all"); // "all" | "" (no folder) | folder name
  const [triggerLinks, setTriggerLinks] = useState([]);
  const [usage, setUsage] = useState(null); // workflows using the template that is about to be deleted
  const [testingId, setTestingId] = useState(null);
  const [formErrors, setFormErrors] = useState({});
  const [saving, setSaving] = useState(false);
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
      const q = query(
        collection(db, "EmailTemplate"),
        where("sub_account_id", "==", accountId)
      );
      const snap = await getDocs(q);
      getDocs(query(collection(db, "TriggerLink"), where("sub_account_id", "==", accountId)))
        .then((s) => setTriggerLinks(s.docs.map((d) => ({ id: d.id, ...d.data() }))))
        .catch(() => {});
      const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      list.sort((a, b) => new Date(b.updated_at || b.created_at || 0) - new Date(a.updated_at || a.created_at || 0));
      setTemplates(list);
    } catch (err) {
      console.error("Failed to load email templates:", err);
      toast.error("Failed to load email templates.");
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
    setFormData({ name: "", subject: "", body: "", folder: folderFilter !== "all" ? folderFilter : "" });
    setFormErrors({});
    setIsModalOpen(true);
  };

  const handleOpenEdit = (template) => {
    setEditingTemplate(template);
    setFormData({
      name: template.name || "",
      subject: template.subject || "",
      body: template.body || "",
      folder: template.folder || "",
    });
    setFormErrors({});
    setIsModalOpen(true);
  };

  // Which workflows send this template? Deleting it would make their "Send email" step fail.
  useEffect(() => {
    if (!deletingTemplate) { setUsage(null); return undefined; }
    let cancelled = false;
    getDocs(query(collection(db, "Automation"), where("sub_account_id", "==", accountId)))
      .then((snap) => {
        const uses = [];
        const walk = (steps) => (steps || []).some((st) => (st.type === "send_email" && st.config?.template_id === deletingTemplate.id) || (st.kind === "if_else" && ((st.branches || []).some((b) => walk(b.steps)) || walk(st.else_steps))));
        snap.docs.forEach((d) => {
          const w = d.data();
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
      const res = await httpsCallable(functions, "sendTemplateTest")({ accountId, templateId: template.id });
      toast.success(`Test email sent to ${res.data?.to}`);
    } catch (err) {
      toast.error(err?.message || "Could not send the test email.");
    } finally {
      setTestingId(null);
    }
  };

  const handleDuplicate = async (template) => {
    try {
      const newName = `${template.name || "Email Template"} (Copy)`;
      const docRef = await addDoc(collection(db, "EmailTemplate"), {
        sub_account_id: accountId,
        name: newName,
        subject: template.subject || "",
        body: template.body || "",
        folder: template.folder || "",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
      toast.success(`Duplicated "${newName}"`);
      fetchTemplates();
    } catch (err) {
      console.error("Failed to duplicate email template:", err);
      toast.error("Failed to duplicate template.");
    }
  };

  const handleDelete = async () => {
    if (!deletingTemplate) return;
    setDeleting(true);
    try {
      await deleteDoc(doc(db, "EmailTemplate", deletingTemplate.id));
      toast.success(`Deleted template "${deletingTemplate.name}"`);
      setDeletingTemplate(null);
      fetchTemplates();
    } catch (err) {
      console.error("Failed to delete email template:", err);
      toast.error("Failed to delete template.");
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
    if (!formData.body.trim()) errors.body = "Email body is required";

    if (Object.keys(errors).length > 0) {
      setFormErrors(errors);
      return;
    }

    setSaving(true);
    try {
      if (editingTemplate) {
        await updateDoc(doc(db, "EmailTemplate", editingTemplate.id), {
          name: formData.name.trim(),
          subject: formData.subject.trim(),
          body: formData.body,
          folder: formData.folder.trim(),
          updated_at: new Date().toISOString(),
        });
        toast.success("Email template updated successfully");
      } else {
        await addDoc(collection(db, "EmailTemplate"), {
          sub_account_id: accountId,
          name: formData.name.trim(),
          subject: formData.subject.trim(),
          body: formData.body,
          folder: formData.folder.trim(),
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        });
        toast.success("Email template created successfully");
      }
      setIsModalOpen(false);
      fetchTemplates();
    } catch (err) {
      console.error("Failed to save email template:", err);
      toast.error("Failed to save template.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Search and Action Bar */}
      <div className="flex flex-col sm:flex-row items-center justify-between gap-3">
        <div className="relative w-full sm:w-80">
          <Search className="w-4 h-4 absolute left-3 top-2.5 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search email templates..."
            className="pl-9 rounded-xl text-xs"
          />
        </div>
        <Button
          onClick={handleOpenCreate}
          className="w-full sm:w-auto rounded-xl text-xs gap-1.5 bg-primary text-primary-foreground font-semibold px-4"
        >
          <Plus className="w-4 h-4" /> Create Email Template
        </Button>
      </div>

      {/* Folders */}
      {(folders.length > 0 || folderFilter !== "all") && !search.trim() && (
        <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Template folders">
          {[["all", "All templates"], ["", "No folder"], ...folders.map((f) => [f, f])].map(([value, label]) => (
            <button key={`f-${value}`} type="button" onClick={() => setFolderFilter(value)} aria-pressed={folderFilter === value}
              className={`flex items-center gap-1.5 px-3 py-1 rounded-full text-xs border transition-colors ${folderFilter === value ? "bg-primary text-primary-foreground border-primary" : "bg-card text-muted-foreground border-border hover:bg-muted"}`}>
              {value !== "all" && <Folder className="w-3 h-3" />}{label}
            </button>
          ))}
        </div>
      )}

      {/* Templates List */}
      {loading ? (
        <div className="flex items-center justify-center py-16 text-muted-foreground text-sm">
          <Loader2 className="w-5 h-5 animate-spin mr-2 text-primary" /> Loading templates...
        </div>
      ) : filteredTemplates.length === 0 ? (
        <div className="text-center py-16 text-muted-foreground bg-card border border-border rounded-2xl p-8">
          <Mail className="w-12 h-12 mx-auto opacity-20 mb-3" />
          <p className="font-semibold text-foreground text-sm">
            {search ? "No email templates match your search" : "No email templates created yet"}
          </p>
          <p className="text-xs text-muted-foreground mt-1 max-w-sm mx-auto">
            Create reusable email templates here to use across Marketing, Bulk Email sending, and Workflows.
          </p>
          {!search && (
            <Button
              onClick={handleOpenCreate}
              variant="outline"
              className="mt-4 rounded-xl text-xs gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" /> Create First Template
            </Button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredTemplates.map((template) => (
            <div
              key={template.id}
              className="bg-card border border-border rounded-xl p-4 flex flex-col justify-between hover:shadow-md transition-shadow group relative"
            >
              <div>
                <div className="flex items-start justify-between gap-2 mb-2">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center flex-shrink-0">
                      <Mail className="w-4 h-4" />
                    </div>
                    <div>
                      <h3 className="font-semibold text-sm text-foreground line-clamp-1">{template.name}</h3>
                      <p className="text-[11px] text-muted-foreground line-clamp-1">Sub: {template.subject}</p>
                      {template.folder && <p className="text-[10px] text-muted-foreground flex items-center gap-1 mt-0.5"><Folder className="w-3 h-3" />{template.folder}</p>}
                    </div>
                  </div>
                </div>

                <div className="p-3 bg-muted/40 rounded-lg text-xs text-muted-foreground line-clamp-3 mb-3 border border-border/50 font-mono">
                  {template.body || <span className="italic">No content</span>}
                </div>
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-border/60 text-xs">
                <span className="text-[10px] text-muted-foreground flex items-center gap-1">
                  <Calendar className="w-3 h-3" />
                  {template.updated_at
                    ? new Date(template.updated_at).toLocaleDateString()
                    : "Recently"}
                </span>

                <div className="flex items-center gap-1">
                  <button
                    onClick={() => setPreviewingTemplate(template)}
                    className="p-1.5 rounded-md text-muted-foreground hover:text-blue-600 hover:bg-blue-50 transition-colors"
                    title="Live Preview"
                  >
                    <Eye className="w-3.5 h-3.5" />
                  </button>
                  <button
                    onClick={() => handleSendTest(template)}
                    disabled={testingId === template.id}
                    className="p-1.5 rounded-md text-muted-foreground hover:text-emerald-600 hover:bg-emerald-50 transition-colors disabled:opacity-50"
                    title="Send a test email to yourself"
                    aria-label="Send test email"
                  >
                    {testingId === template.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                  </button>
                  <button
                    onClick={() => handleDuplicate(template)}
                    className="p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                    title="Duplicate"
                  >
                    <Copy className="w-3.5 h-3.5" />
                  </button>
                  <button
                    onClick={() => handleOpenEdit(template)}
                    className="p-1.5 rounded-md text-muted-foreground hover:text-primary hover:bg-primary/10 transition-colors"
                    title="Edit"
                  >
                    <Edit2 className="w-3.5 h-3.5" />
                  </button>
                  <button
                    onClick={() => setDeletingTemplate(template)}
                    className="p-1.5 rounded-md text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
                    title="Delete"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Create / Edit Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4">
          <div className="bg-card text-foreground rounded-2xl w-full max-w-2xl shadow-2xl border border-border flex flex-col max-h-[92vh] overflow-hidden animate-in zoom-in-95 duration-150">
            {/* Header */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-border bg-muted/40">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-blue-100 dark:bg-blue-900/40 text-blue-600 dark:text-blue-400 flex items-center justify-center">
                  <Mail className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-bold">
                    {editingTemplate ? "Edit Email Template" : "New Email Template"}
                  </h2>
                  <p className="text-xs text-muted-foreground">
                    Plain-text email for campaigns, bulk email and workflow “Send email” steps. Reusable short replies live under Marketing → Snippets.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Form */}
            <form onSubmit={handleSave} className="flex-1 overflow-y-auto p-6 space-y-4">
              <div>
                <Label className="text-xs font-semibold block mb-1">Template Name *</Label>
                <Input
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  placeholder="e.g. Welcome New Lead"
                  className="rounded-xl text-xs"
                />
                {formErrors.name && <p className="text-[11px] text-destructive mt-1">{formErrors.name}</p>}
              </div>

              <div>
                <Label className="text-xs font-semibold block mb-1">Folder (optional)</Label>
                <Input
                  list="email-template-folders"
                  value={formData.folder}
                  onChange={(e) => setFormData({ ...formData, folder: e.target.value })}
                  placeholder="e.g. Onboarding"
                  className="rounded-xl text-xs"
                  maxLength={60}
                />
                <datalist id="email-template-folders">{folders.map((f) => <option key={f} value={f} />)}</datalist>
              </div>

              <div>
                <Label className="text-xs font-semibold block mb-1">Email Subject *</Label>
                <Input
                  ref={subjectRef}
                  value={formData.subject}
                  onChange={(e) => setFormData({ ...formData, subject: e.target.value })}
                  onFocus={() => setActiveField("subject")}
                  placeholder="e.g. Hello {{first_name}}, welcome to Nirantar CRM!"
                  className="rounded-xl text-xs"
                />
                {formErrors.subject && <p className="text-[11px] text-destructive mt-1">{formErrors.subject}</p>}
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label className="text-xs font-semibold">Email Body *</Label>
                  <span className="text-[11px] text-muted-foreground">Supports merge tags</span>
                </div>
                <Textarea
                  ref={bodyRef}
                  value={formData.body}
                  onChange={(e) => setFormData({ ...formData, body: e.target.value })}
                  onFocus={() => setActiveField("body")}
                  rows={8}
                  placeholder={`Hi {{first_name}},\n\nThank you for reaching out to us. We are thrilled to welcome {{company}} aboard.\n\nBest regards,\nThe Team`}
                  className="rounded-xl text-xs resize-none font-sans leading-relaxed"
                />
                {formErrors.body && <p className="text-[11px] text-destructive mt-1">{formErrors.body}</p>}
              </div>

              {/* Merge Tags Helper */}
              <div className="p-3 bg-muted/40 border border-border/60 rounded-xl space-y-2">
                <span className="text-[11px] font-semibold text-muted-foreground flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-blue-600" /> Insert Merge Tag into {activeField === "subject" ? "Subject" : "Body"}:
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {MERGE_TAGS.map((t) => (
                    <button
                      key={t.tag}
                      type="button"
                      onClick={() => insertTag(t.tag)}
                      className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-background border border-border hover:bg-muted hover:border-primary/40 text-foreground transition-all shadow-2xs"
                    >
                      +{t.label} <span className="text-[10px] text-muted-foreground">({`{{${t.tag}}}`})</span>
                    </button>
                  ))}
                  {triggerLinks.map((l) => (
                    <button key={l.id} type="button" onClick={() => insertTag(`trigger_link.${l.key}`)} className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-background border border-border hover:bg-muted hover:border-primary/40 text-foreground transition-all shadow-2xs flex items-center gap-1">
                      <Link2 className="w-3 h-3" />{l.name} <span className="text-[10px] text-muted-foreground">(trigger link)</span>
                    </button>
                  ))}
                </div>
              </div>
            </form>

            {/* Footer */}
            <div className="flex items-center justify-between px-6 py-3.5 border-t border-border bg-muted/30">
              <Button
                type="button"
                variant="outline"
                onClick={() => setIsModalOpen(false)}
                className="rounded-xl text-xs"
              >
                Cancel
              </Button>
              <Button
                onClick={handleSave}
                disabled={saving}
                className="rounded-xl text-xs gap-1.5 font-semibold px-5"
              >
                {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {editingTemplate ? "Save Changes" : "Create Template"}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Standalone Live Preview Modal */}
      {previewingTemplate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4">
          <div className="bg-card text-foreground rounded-2xl w-full max-w-lg shadow-2xl border border-border flex flex-col max-h-[85vh] overflow-hidden animate-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-border bg-muted/30">
              <div>
                <h3 className="font-bold text-sm">Template Preview</h3>
                <p className="text-[11px] text-muted-foreground">
                  Simulated with sample contact: <strong>{SAMPLE_CONTACT.full_name}</strong> ({SAMPLE_CONTACT.company})
                </p>
              </div>
              <button
                onClick={() => setPreviewingTemplate(null)}
                className="p-1 rounded-md text-muted-foreground hover:text-foreground"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3 overflow-y-auto">
              <div className="p-3 bg-muted/40 rounded-xl border border-border/70 space-y-1 text-xs">
                <div className="flex items-center gap-2 text-muted-foreground">
                  <span className="font-semibold text-foreground w-16">Subject:</span>
                  <span className="text-foreground font-medium">
                    {renderTemplate(previewingTemplate.subject, SAMPLE_CONTACT) || "(No Subject)"}
                  </span>
                </div>
                <div className="flex items-center gap-2 text-muted-foreground text-[11px]">
                  <span className="font-semibold w-16">To:</span>
                  <span>{SAMPLE_CONTACT.full_name} &lt;{SAMPLE_CONTACT.email}&gt;</span>
                </div>
              </div>

              <div className="p-4 bg-background border border-border rounded-xl text-xs whitespace-pre-wrap leading-relaxed shadow-xs min-h-[160px]">
                {renderTemplate(previewingTemplate.body, SAMPLE_CONTACT) || (
                  <span className="italic text-muted-foreground">Empty body</span>
                )}
              </div>
            </div>

            <div className="flex justify-end px-5 py-3 border-t border-border bg-muted/30">
              <Button
                variant="outline"
                onClick={() => setPreviewingTemplate(null)}
                className="rounded-xl text-xs"
              >
                Close Preview
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deletingTemplate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4">
          <div className="bg-card text-foreground rounded-2xl w-full max-w-sm shadow-2xl border border-border p-5 space-y-4 animate-in zoom-in-95 duration-150">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-destructive/10 text-destructive flex items-center justify-center flex-shrink-0">
                <AlertCircle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-bold text-sm">Delete Email Template?</h3>
                <p className="text-xs text-muted-foreground">
                  Are you sure you want to delete &quot;{deletingTemplate.name}&quot;? This cannot be undone.
                </p>
              </div>
            </div>
            {usage && usage.length > 0 && (
              <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
                <p className="font-semibold">Used by {usage.length} workflow{usage.length > 1 ? "s" : ""}:</p>
                <ul className="mt-1 list-disc pl-4">{usage.slice(0, 6).map((u) => <li key={u.id}>{u.name}{u.published ? " (published)" : ""}</li>)}</ul>
                <p className="mt-1">Their “Send email” step will fail until you pick another template.</p>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <Button
                variant="outline"
                onClick={() => setDeletingTemplate(null)}
                disabled={deleting}
                className="rounded-xl text-xs"
              >
                Cancel
              </Button>
              <Button
                variant="destructive"
                onClick={handleDelete}
                disabled={deleting}
                className="rounded-xl text-xs gap-1.5"
              >
                {deleting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Delete
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
