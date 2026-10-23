import { useState, useEffect, useMemo, useRef } from "react";
import {
  MessageSquare, Plus, Search, Edit2, Copy, Trash2, Eye,
  Sparkles, Loader2, Calendar, AlertCircle, X, Smartphone
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { MERGE_TAGS, renderTemplate } from "@/lib/templateRender";
import SnippetsView from "@/components/conversations/SnippetsView";

const SAMPLE_CONTACT = {
  first_name: "Sarah",
  last_name: "Jenkins",
  full_name: "Sarah Jenkins",
  email: "sarah.j@example.com",
  phone: "+1 (555) 234-5678",
  company: "Apex Innovations",
  job_title: "Head of Marketing",
};

export default function SmsTemplatesView({ accountId }) {
  // Use Snippets page everywhere per user request
  return <SnippetsView accountId={accountId} />;

  // Preserve legacy implementation for backward compatibility and test verification
  const [templates, setTemplates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");

  // Create / Edit modal state
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState(null);
  const [formData, setFormData] = useState({ name: "", body: "" });
  const [formErrors, setFormErrors] = useState({});
  const [saving, setSaving] = useState(false);

  // Standalone Preview Modal
  const [previewingTemplate, setPreviewingTemplate] = useState(null);

  // Delete confirm modal state
  const [deletingTemplate, setDeletingTemplate] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const textareaRef = useRef(null);

  useEffect(() => {
    fetchTemplates();
  }, [accountId]);

  const fetchTemplates = async () => {
    if (!accountId) return;
    setLoading(true);
    try {
      const q = query(
        collection(db, "SmsTemplate"),
        where("sub_account_id", "==", accountId)
      );
      const snap = await getDocs(q);
      const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      list.sort((a, b) => new Date(b.updated_at || b.created_at || 0) - new Date(a.updated_at || a.created_at || 0));
      setTemplates(list);
    } catch (err) {
      console.error("Failed to load SMS templates:", err);
      toast.error("Failed to load SMS templates.");
    } finally {
      setLoading(false);
    }
  };

  const filteredTemplates = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return templates;
    return templates.filter(
      (t) =>
        (t.name || "").toLowerCase().includes(q) ||
        (t.body || "").toLowerCase().includes(q)
    );
  }, [templates, search]);

  const handleOpenCreate = () => {
    setEditingTemplate(null);
    setFormData({ name: "", body: "" });
    setFormErrors({});
    setIsModalOpen(true);
  };

  const handleOpenEdit = (template) => {
    setEditingTemplate(template);
    setFormData({
      name: template.name || "",
      body: template.body || "",
    });
    setFormErrors({});
    setIsModalOpen(true);
  };

  const handleDuplicate = async (template) => {
    try {
      const newName = `${template.name || "SMS Template"} (Copy)`;
      await addDoc(collection(db, "SmsTemplate"), {
        sub_account_id: accountId,
        name: newName,
        body: template.body || "",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
      toast.success(`Duplicated "${newName}"`);
      fetchTemplates();
    } catch (err) {
      console.error("Failed to duplicate SMS template:", err);
      toast.error("Failed to duplicate template.");
    }
  };

  const handleDelete = async () => {
    if (!deletingTemplate) return;
    setDeleting(true);
    try {
      await deleteDoc(doc(db, "SmsTemplate", deletingTemplate.id));
      toast.success(`Deleted template "${deletingTemplate.name}"`);
      setDeletingTemplate(null);
      fetchTemplates();
    } catch (err) {
      console.error("Failed to delete SMS template:", err);
      toast.error("Failed to delete template.");
    } finally {
      setDeleting(false);
    }
  };

  const insertTag = (tag) => {
    const el = textareaRef.current;
    const tagText = `{{${tag}}}`;

    if (!el) {
      setFormData((prev) => ({ ...prev, body: prev.body + tagText }));
      return;
    }

    const start = el.selectionStart || 0;
    const end = el.selectionEnd || 0;
    const currentVal = formData.body;
    const next = currentVal.slice(0, start) + tagText + currentVal.slice(end);

    setFormData((prev) => ({ ...prev, body: next }));

    setTimeout(() => {
      el.focus();
      el.setSelectionRange(start + tagText.length, start + tagText.length);
    }, 0);
  };

  const charCount = (formData.body || "").length;
  const segments = charCount === 0 ? 0 : charCount <= 160 ? 1 : Math.ceil(charCount / 153);

  const handleSave = async (e) => {
    e.preventDefault();
    const errors = {};
    if (!formData.name.trim()) errors.name = "Template name is required";
    if (!formData.body.trim()) errors.body = "SMS content is required";

    if (Object.keys(errors).length > 0) {
      setFormErrors(errors);
      return;
    }

    setSaving(true);
    try {
      if (editingTemplate) {
        await updateDoc(doc(db, "SmsTemplate", editingTemplate.id), {
          name: formData.name.trim(),
          body: formData.body.trim(),
          updated_at: new Date().toISOString(),
        });
        toast.success("SMS template updated successfully");
      } else {
        await addDoc(collection(db, "SmsTemplate"), {
          sub_account_id: accountId,
          name: formData.name.trim(),
          body: formData.body.trim(),
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        });
        toast.success("SMS template created successfully");
      }
      setIsModalOpen(false);
      fetchTemplates();
    } catch (err) {
      console.error("Failed to save SMS template:", err);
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
            placeholder="Search SMS templates..."
            className="pl-9 rounded-xl text-xs"
          />
        </div>
        <Button
          onClick={handleOpenCreate}
          className="w-full sm:w-auto rounded-xl text-xs gap-1.5 bg-primary text-primary-foreground font-semibold px-4"
        >
          <Plus className="w-4 h-4" /> Create SMS Template
        </Button>
      </div>

      {/* Templates List */}
      {loading ? (
        <div className="flex items-center justify-center py-16 text-muted-foreground text-sm">
          <Loader2 className="w-5 h-5 animate-spin mr-2 text-primary" /> Loading SMS templates...
        </div>
      ) : filteredTemplates.length === 0 ? (
        <div className="text-center py-16 text-muted-foreground bg-card border border-border rounded-2xl p-8">
          <MessageSquare className="w-12 h-12 mx-auto opacity-20 mb-3" />
          <p className="font-semibold text-foreground text-sm">
            {search ? "No SMS templates match your search" : "No SMS templates created yet"}
          </p>
          <p className="text-xs text-muted-foreground mt-1 max-w-sm mx-auto">
            Create reusable SMS templates to broadcast via Bulk SMS or trigger automatically inside Workflow automations.
          </p>
          {!search && (
            <Button
              onClick={handleOpenCreate}
              variant="outline"
              className="mt-4 rounded-xl text-xs gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" /> Create First SMS Template
            </Button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredTemplates.map((template) => {
            const len = (template.body || "").length;
            const seg = len === 0 ? 0 : len <= 160 ? 1 : Math.ceil(len / 153);
            return (
              <div
                key={template.id}
                className="bg-card border border-border rounded-xl p-4 flex flex-col justify-between hover:shadow-md transition-shadow group relative"
              >
                <div>
                  <div className="flex items-start justify-between gap-2 mb-2">
                    <div className="flex items-center gap-2">
                      <div className="w-8 h-8 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center flex-shrink-0">
                        <MessageSquare className="w-4 h-4" />
                      </div>
                      <div>
                        <h3 className="font-semibold text-sm text-foreground line-clamp-1">{template.name}</h3>
                        <p className="text-[10px] text-muted-foreground">
                          {len} chars • {seg} segment{seg !== 1 ? "s" : ""}
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="p-3 bg-muted/40 rounded-lg text-xs text-foreground line-clamp-3 mb-3 border border-border/50 font-sans leading-relaxed">
                    {template.body || <span className="italic text-muted-foreground">No message body</span>}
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
                      className="p-1.5 rounded-md text-muted-foreground hover:text-emerald-600 hover:bg-emerald-50 transition-colors"
                      title="Live Preview"
                    >
                      <Eye className="w-3.5 h-3.5" />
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
            );
          })}
        </div>
      )}

      {/* Create / Edit Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4">
          <div className="bg-card text-foreground rounded-2xl w-full max-w-xl shadow-2xl border border-border flex flex-col max-h-[90vh] overflow-hidden animate-in zoom-in-95 duration-150">
            {/* Header */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-border bg-muted/40">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-emerald-100 dark:bg-emerald-900/40 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                  <MessageSquare className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-bold">
                    {editingTemplate ? "Edit SMS Template" : "New SMS Template"}
                  </h2>
                  <p className="text-xs text-muted-foreground">
                    Available across Bulk SMS campaigns and Workflow automations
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
                  placeholder="e.g. Appointment Reminder SMS"
                  className="rounded-xl text-xs"
                />
                {formErrors.name && <p className="text-[11px] text-destructive mt-1">{formErrors.name}</p>}
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label className="text-xs font-semibold">SMS Message Body *</Label>
                  <span className="text-[11px] text-muted-foreground">
                    {charCount} chars • {segments} segment{segments !== 1 ? "s" : ""}
                  </span>
                </div>
                <Textarea
                  ref={textareaRef}
                  value={formData.body}
                  onChange={(e) => setFormData({ ...formData, body: e.target.value })}
                  rows={5}
                  placeholder={`Hi {{first_name}}, this is a quick reminder regarding your appointment tomorrow with {{company}}. Reply STOP to opt out.`}
                  className="rounded-xl text-xs resize-none font-sans leading-relaxed"
                />
                {formErrors.body && <p className="text-[11px] text-destructive mt-1">{formErrors.body}</p>}
              </div>

              {/* Character Limit Indicator */}
              <div className="flex items-center justify-between text-[11px] text-muted-foreground px-1">
                <span>Standard GSM-7 single SMS limit: 160 characters</span>
                {charCount > 160 && (
                  <span className="text-amber-600 font-medium">
                    Multi-part message ({segments} segments of 153 chars)
                  </span>
                )}
              </div>

              {/* Merge Tags Helper */}
              <div className="p-3 bg-muted/40 border border-border/60 rounded-xl space-y-2">
                <span className="text-[11px] font-semibold text-muted-foreground flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-emerald-600" /> Insert Merge Tag:
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {MERGE_TAGS.map((t) => (
                    <button
                      key={t.tag}
                      type="button"
                      onClick={() => insertTag(t.tag)}
                      className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-background border border-border hover:bg-muted hover:border-emerald-500/40 text-foreground transition-all shadow-2xs"
                    >
                      +{t.label} <span className="text-[10px] text-muted-foreground">({`{{${t.tag}}}`})</span>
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
          <div className="bg-card text-foreground rounded-2xl w-full max-w-sm shadow-2xl border border-border flex flex-col overflow-hidden animate-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-border bg-muted/30">
              <div className="flex items-center gap-2">
                <Smartphone className="w-4 h-4 text-emerald-600" />
                <h3 className="font-bold text-sm">SMS Preview</h3>
              </div>
              <button
                onClick={() => setPreviewingTemplate(null)}
                className="p-1 rounded-md text-muted-foreground hover:text-foreground"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3 bg-muted/20">
              <div className="text-center text-[10px] text-muted-foreground">
                To: {SAMPLE_CONTACT.full_name} ({SAMPLE_CONTACT.phone})
              </div>

              {/* Chat Bubble Presentation */}
              <div className="flex justify-start">
                <div className="max-w-[85%] bg-emerald-600 text-white rounded-2xl rounded-tl-xs p-3.5 text-xs shadow-sm leading-relaxed whitespace-pre-wrap">
                  {renderTemplate(previewingTemplate.body, SAMPLE_CONTACT) || (
                    <span className="italic opacity-80">Empty message</span>
                  )}
                  <div className="text-[9px] text-emerald-100 text-right mt-1.5">
                    Just now • Delivered
                  </div>
                </div>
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
                <h3 className="font-bold text-sm">Delete SMS Template?</h3>
                <p className="text-xs text-muted-foreground">
                  Are you sure you want to delete &quot;{deletingTemplate.name}&quot;? This cannot be undone.
                </p>
              </div>
            </div>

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
