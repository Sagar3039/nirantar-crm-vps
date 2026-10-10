import { useState, useEffect, useMemo, useRef } from "react";
import {
  Mail, X, Send, AlertCircle, CheckCircle2,
  Users, Sparkles, Loader2, Eye, EyeOff, ShieldCheck
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { sendEmail, getEmailStatus } from "@/lib/emailService";
import { useConnectedMailboxes } from "@/hooks/useConnectedMailboxes";
import { auth, db } from "@/lib/firebase";
import { collection, addDoc, query, where, getDocs } from "firebase/firestore";
import { renderTemplate } from "@/lib/templateRender";

const MERGE_TAGS = [
  { label: "First Name", tag: "first_name" },
  { label: "Last Name", tag: "last_name" },
  { label: "Full Name", tag: "full_name" },
  { label: "Email", tag: "email" },
  { label: "Phone", tag: "phone" },
  { label: "Company", tag: "company" },
  { label: "Job Title", tag: "job_title" },
];

export default function BulkEmailModal({
  open,
  onClose,
  selectedContacts = [],
  accountId,
  onComplete,
}) {
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [templates, setTemplates] = useState([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [loadingTemplates, setLoadingTemplates] = useState(false);
  const [emailStatus, setEmailStatus] = useState(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [sending, setSending] = useState(false);
  const [progress, setProgress] = useState({ current: 0, total: 0 });
  const [showPreview, setShowPreview] = useState(false);
  const [activeField, setActiveField] = useState("body"); // 'subject' | 'body'
  const mailboxHook = useConnectedMailboxes({ enabled: open });

  const subjectRef = useRef(null);
  const bodyRef = useRef(null);

  // Filter contacts with valid emails
  const validContacts = useMemo(() => {
    return selectedContacts.filter((c) => {
      const e = (c?.email || "").trim();
      return e.length > 3 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
    });
  }, [selectedContacts]);

  const skippedCount = selectedContacts.length - validContacts.length;

  // Load email configuration (sender info) and email templates
  useEffect(() => {
    if (!open || !accountId) return;

    let isMounted = true;
    setLoadingStatus(true);
    setLoadingTemplates(true);

    getEmailStatus(accountId)
      .then((status) => {
        if (isMounted) setEmailStatus(status);
      })
      .catch((err) => {
        console.warn("Could not load email configuration:", err);
      })
      .finally(() => {
        if (isMounted) setLoadingStatus(false);
      });

    const q = query(
      collection(db, "EmailTemplate"),
      where("sub_account_id", "==", accountId)
    );
    getDocs(q)
      .then((snap) => {
        if (isMounted) {
          const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
          list.sort((a, b) => (a.name || "").localeCompare(b.name || ""));
          setTemplates(list);
        }
      })
      .catch((err) => {
        console.warn("Could not load email templates for modal:", err);
      })
      .finally(() => {
        if (isMounted) setLoadingTemplates(false);
      });

    return () => {
      isMounted = false;
    };
  }, [open, accountId]);

  const handleSelectTemplate = (id) => {
    setSelectedTemplateId(id);
    if (!id) return;
    const tpl = templates.find((t) => t.id === id);
    if (tpl) {
      setSubject(tpl.subject || "");
      setBody(tpl.body || "");
      toast.info(`Loaded template "${tpl.name}"`);
    }
  };

  // Insert personalization tag at cursor
  const insertTag = (tag) => {
    const isSubject = activeField === "subject";
    const el = isSubject ? subjectRef.current : bodyRef.current;
    const tagText = `{{${tag}}}`;

    if (!el) {
      if (isSubject) setSubject((prev) => prev + tagText);
      else setBody((prev) => prev + tagText);
      return;
    }

    const start = el.selectionStart || 0;
    const end = el.selectionEnd || 0;
    const text = el.value || "";
    const next = text.slice(0, start) + tagText + text.slice(end);

    if (isSubject) setSubject(next);
    else setBody(next);

    setTimeout(() => {
      el.focus();
      el.setSelectionRange(start + tagText.length, start + tagText.length);
    }, 0);
  };

  // Preview sample for first recipient
  const previewSample = useMemo(() => {
    const target = validContacts[0] || selectedContacts[0] || {};
    const fullName = `${target.first_name || ""} ${target.last_name || ""}`.trim() || "Sample Contact";
    const replaceTags = (str) => {
      return (str || "")
        .replace(/\{\{full_name\}\}/gi, fullName)
        .replace(/\{\{first_name\}\}/gi, target.first_name || "John")
        .replace(/\{\{last_name\}\}/gi, target.last_name || "Doe")
        .replace(/\{\{company\}\}/gi, target.company || "Acme Corp")
        .replace(/\{\{email\}\}/gi, target.email || "john@example.com")
        .replace(/\{\{phone\}\}/gi, target.phone || "+1 555-0123")
        .replace(/\{\{job_title\}\}/gi, target.job_title || "Manager");
    };

    return {
      name: fullName,
      email: target.email || "no-email@example.com",
      subject: replaceTags(subject) || "(No Subject)",
      body: replaceTags(body),
    };
  }, [subject, body, validContacts, selectedContacts]);

  // Send action
  const handleSend = async () => {
    if (!subject.trim()) {
      toast.error("Please enter an email subject line.");
      return;
    }
    if (!body.trim()) {
      toast.error("Please enter email body content.");
      return;
    }
    if (!validContacts.length) {
      toast.error("None of the selected contacts have a valid email address.");
      return;
    }

    setSending(true);
    setProgress({ current: 0, total: validContacts.length });
    let sentCount = 0;
    let failedCount = 0;
    const ownerEmail = auth.currentUser?.email || "system";

    for (let i = 0; i < validContacts.length; i++) {
      const c = validContacts[i];
      setProgress({ current: i + 1, total: validContacts.length });

      const personalizedSubject = renderTemplate(subject, c);
      const personalizedBody = renderTemplate(body, c);

      try {
        const res = await sendEmail({
          to: c.email,
          subject: personalizedSubject,
          text: personalizedBody,
          subAccountId: accountId,
          mailboxProvider: mailboxHook.selectedProvider || undefined,
        });
        sentCount++;

        const actualFrom = res?.from || ownerEmail;
        // Log Activity for this contact
        await addDoc(collection(db, "Activity"), {
          type: "email",
          title: `Email: ${personalizedSubject}`,
          description: personalizedBody,
          contact_id: c.id,
          contact_name: `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.email,
          sub_account_id: accountId,
          owner_email: actualFrom,
          email_provider: res?.provider || null,
          status: "completed",
          created_date: new Date().toISOString(),
        });
      } catch (err) {
        console.error(`Bulk email failed for ${c.email}:`, err);
        failedCount++;
      }
    }

    setSending(false);
    if (sentCount > 0) {
      toast.success(
        `Successfully sent email campaign to ${sentCount} contact${sentCount > 1 ? "s" : ""}!`,
        { duration: 5000 }
      );
      if (failedCount > 0) {
        toast.warning(`${failedCount} email${failedCount > 1 ? "s" : ""} failed to send.`);
      }
      onComplete?.();
      onClose();
    } else {
      toast.error("Failed to send email broadcast. Please verify your Email Settings in Settings → Email.");
    }
  };

  if (!open) return null;

  const senderDisplay = emailStatus?.from_email
    ? `${emailStatus.sender_name ? `${emailStatus.sender_name} <${emailStatus.from_email}>` : emailStatus.from_email}`
    : "System Default Sender";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4">
      <div className="bg-card text-foreground rounded-2xl w-full max-w-2xl shadow-2xl border border-border flex flex-col max-h-[92vh] overflow-hidden animate-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-border bg-muted/40 flex-shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-100 flex items-center justify-center text-blue-600 flex-shrink-0">
              <Mail className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-foreground">Send Bulk Email</h2>
              <p className="text-xs text-muted-foreground">
                Broadcast an email campaign to {selectedContacts.length} selected contact{selectedContacts.length > 1 ? "s" : ""}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={sending}
            className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors disabled:opacity-50"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {/* Recipient stats */}
          <div className="grid grid-cols-2 gap-3">
            <div className="p-3 bg-muted/40 border border-border rounded-xl">
              <span className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wide flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5 text-blue-600" /> Selected Contacts
              </span>
              <p className="text-lg font-bold text-foreground mt-0.5">
                {selectedContacts.length} <span className="text-xs font-normal text-muted-foreground">total</span>
              </p>
            </div>
            <div className="p-3 bg-blue-500/10 border border-blue-500/20 rounded-xl">
              <span className="text-[11px] font-semibold text-blue-400 uppercase tracking-wide flex items-center gap-1.5">
                <Mail className="w-3.5 h-3.5 text-blue-400" /> Deliverable Emails
              </span>
              <p className="text-lg font-bold text-blue-400 mt-0.5">
                {validContacts.length} <span className="text-xs font-normal text-blue-300">contacts</span>
              </p>
            </div>
          </div>

          {/* Warning banner if any contacts lack email */}
          {skippedCount > 0 && (
            <div className="flex items-start gap-2.5 p-3 bg-amber-500/10 border border-amber-500/20 rounded-xl text-xs text-amber-200">
              <AlertCircle className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold">
                  {skippedCount} contact{skippedCount > 1 ? "s do" : " does"} not have a valid email address.
                </p>
                <p className="text-[11px] text-amber-300 mt-0.5">
                  Only the {validContacts.length} contact{validContacts.length > 1 ? "s" : ""} with an email will receive this broadcast.
                </p>
              </div>
            </div>
          )}

          {/* Sender Identity Info */}
          {mailboxHook.connections.length > 1 ? (
            <div className="p-3 bg-blue-50/40 border border-blue-200/60 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-blue-600 flex-shrink-0" />
                <div>
                  <p className="text-[10px] uppercase font-semibold text-muted-foreground tracking-wide">Sending From (Synchronized Mailbox)</p>
                  <div className="flex items-center gap-1.5 mt-0.5">
                    <select
                      value={mailboxHook.selectedProvider || ""}
                      onChange={(e) => mailboxHook.setSelectedProvider(e.target.value)}
                      className="text-xs font-mono font-medium bg-background text-foreground border border-border rounded px-2 py-0.5 outline-none cursor-pointer"
                    >
                      {mailboxHook.connections.map((c) => (
                        <option key={c.provider} value={c.provider}>
                          {c.email} ({c.label})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>
              <span className="text-[10px] bg-blue-100 text-blue-800 px-2 py-0.5 rounded-full font-semibold self-start sm:self-auto">
                Synchronized Mailbox
              </span>
            </div>
          ) : mailboxHook.connections.length === 1 ? (
            <div className="p-3 bg-emerald-50/40 border border-emerald-200/60 rounded-xl flex items-center justify-between text-xs">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                <div>
                  <p className="text-[10px] uppercase font-semibold text-muted-foreground tracking-wide">Sending From (Synchronized Mailbox)</p>
                  <p className="font-medium font-mono text-foreground mt-0.5">
                    {mailboxHook.connections[0].email}
                    <span className="ml-1.5 text-[10px] font-sans font-semibold text-emerald-700 bg-emerald-100/80 px-1.5 py-0.2 rounded">
                      {mailboxHook.connections[0].label}
                    </span>
                  </p>
                </div>
              </div>
              <span className="text-[10px] bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded-full font-semibold">
                Synchronized Mailbox
              </span>
            </div>
          ) : (
            <div className="p-3 bg-slate-50 border border-border rounded-xl flex items-center justify-between text-xs">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                <div>
                  <p className="text-[10px] uppercase font-semibold text-muted-foreground tracking-wide">Sending From</p>
                  <p className="font-medium text-foreground">{senderDisplay}</p>
                </div>
              </div>
              {emailStatus?.configured && (
                <span className="text-[10px] bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded-full font-semibold">
                  Verified Sender
                </span>
              )}
            </div>
          )}

          {/* Template Selector */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <Label className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-blue-600" /> Use Saved Email Template
              </Label>
              {selectedTemplateId && (
                <button
                  type="button"
                  onClick={() => setSelectedTemplateId("")}
                  className="text-[11px] text-muted-foreground hover:text-foreground font-medium"
                >
                  Clear Selection
                </button>
              )}
            </div>
            <select
              value={selectedTemplateId}
              onChange={(e) => handleSelectTemplate(e.target.value)}
              disabled={sending}
              className="w-full border border-input rounded-xl px-3 py-2 text-xs bg-white text-foreground outline-none focus:ring-1 focus:ring-primary font-medium"
            >
              <option value="">-- Choose an Email Template (Optional) --</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} (Sub: {t.subject})
                </option>
              ))}
            </select>
          </div>

          {/* Subject Line */}
          <div>
            <Label className="text-xs font-semibold text-foreground mb-1.5 block">Subject Line</Label>
            <Input
              ref={subjectRef}
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              onFocus={() => setActiveField("subject")}
              disabled={sending}
              placeholder="e.g. Exclusive Update for {{first_name}} — Nirantar CRM"
              className="rounded-xl text-xs"
            />
          </div>

          {/* Email Body & Preview */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label className="text-xs font-semibold text-foreground">Message Body</Label>
              <button
                type="button"
                onClick={() => setShowPreview(!showPreview)}
                className="text-[11px] text-blue-600 hover:text-blue-700 font-medium flex items-center gap-1"
              >
                {showPreview ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                {showPreview ? "Edit Content" : "Live Preview"}
              </button>
            </div>

            {showPreview ? (
              <div className="border border-border rounded-xl p-4 bg-muted/40 space-y-3">
                <div className="flex items-center justify-between text-[11px] text-muted-foreground border-b border-border/70 pb-2">
                  <div>
                    <p className="font-semibold text-foreground">{previewSample.subject}</p>
                    <p className="text-[10px] text-muted-foreground mt-0.5">
                      To: {previewSample.name} &lt;{previewSample.email}&gt;
                    </p>
                  </div>
                  <span className="text-[10px] bg-primary/10 text-primary px-2 py-0.5 rounded-md font-semibold">
                    Preview
                  </span>
                </div>
                <div className="p-4 bg-background border border-border rounded-xl text-xs text-foreground whitespace-pre-wrap leading-relaxed min-h-[160px]">
                  {previewSample.body || <span className="text-muted-foreground italic">Email body is empty...</span>}
                </div>
              </div>
            ) : (
              <Textarea
                ref={bodyRef}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                onFocus={() => setActiveField("body")}
                disabled={sending}
                rows={8}
                placeholder={`Hi {{first_name}},\n\nWe wanted to share an exciting update regarding {{company}}...\n\nBest regards,\nYour Team`}
                className="rounded-xl text-xs resize-none focus:ring-1 focus:ring-primary leading-relaxed font-sans"
              />
            )}

            {/* Merge Tags Toolbar */}
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <span className="text-[11px] text-muted-foreground flex items-center gap-1 mr-1">
                <Sparkles className="w-3 h-3 text-blue-600" /> Insert tag into {activeField === "subject" ? "Subject" : "Body"}:
              </span>
              {MERGE_TAGS.map((t) => (
                <button
                  key={t.tag}
                  type="button"
                  onClick={() => insertTag(t.tag)}
                  disabled={sending}
                  className="px-2 py-0.5 rounded-md text-[10px] font-medium bg-muted hover:bg-muted/80 text-muted-foreground hover:text-foreground transition-colors border border-border"
                >
                  +{t.label}
                </button>
              ))}
            </div>
          </div>

          {/* Sending Progress Bar */}
          {sending && (
            <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl space-y-2">
              <div className="flex items-center justify-between text-xs font-semibold text-blue-900">
                <span className="flex items-center gap-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
                  Broadcasting emails...
                </span>
                <span>
                  {progress.current} of {progress.total}
                </span>
              </div>
              <div className="w-full bg-blue-200 rounded-full h-1.5 overflow-hidden">
                <div
                  className="bg-blue-600 h-1.5 transition-all duration-200"
                  style={{ width: `${(progress.current / Math.max(progress.total, 1)) * 100}%` }}
                />
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-6 py-3.5 border-t border-border bg-slate-50 flex-shrink-0">
          <button
            type="button"
            onClick={onClose}
            disabled={sending}
            className="px-4 py-2 text-xs font-semibold border border-border rounded-xl hover:bg-white transition-colors disabled:opacity-50"
          >
            Cancel
          </button>
          <Button
            type="button"
            onClick={handleSend}
            disabled={sending || !subject.trim() || !body.trim() || validContacts.length === 0}
            className="rounded-xl text-xs gap-1.5 bg-blue-600 hover:bg-blue-700 text-white font-semibold px-5"
          >
            {sending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
            {sending
              ? `Sending (${progress.current}/${progress.total})...`
              : `Send to ${validContacts.length} Contact${validContacts.length > 1 ? "s" : ""}`}
          </Button>
        </div>
      </div>
    </div>
  );
}
