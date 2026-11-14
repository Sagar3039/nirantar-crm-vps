import { useState, useEffect, useMemo, useRef } from "react";
import { Mail, Send, Loader2, Eye, EyeOff, AlertTriangle, Link2, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { collection, query, where, getDocs } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { renderTemplate } from "@/lib/templateRender";
import { getEmailStatus } from "@/lib/emailService";
import { useConnectedMailboxes } from "@/hooks/useConnectedMailboxes";
import { sendBulkTestEmail, startBulkMessage } from "@/lib/bulkMessagingApi";
import { SKIP_LABELS, buildDeliveryPayload, defaultDelivery, summarizeRecipients, validateDelivery, MAX_RECIPIENTS } from "@/lib/bulkMessagingModel";
import BulkDeliveryOptions, { RecipientSummary } from "./BulkDeliveryOptions";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, NativeSelect, fieldClass } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { cn } from "@/lib/utils";

const MERGE_TAGS = [
  { label: "First Name", tag: "first_name" }, { label: "Last Name", tag: "last_name" }, { label: "Full Name", tag: "full_name" },
  { label: "Email", tag: "email" }, { label: "Phone", tag: "phone" }, { label: "Company", tag: "company" }, { label: "Job Title", tag: "job_title" },
];
const looksLikeHtml = (s) => /<\/?(?:p|div|br|a|b|i|u|strong|em|ul|ol|li|table|tr|td|span|h[1-6]|img|html|body)\b[^>]*>/i.test(s || "");

/**
 * Contacts → select → Send Email. A bulk job run by the server (all at once, scheduled or drip). Every email gets an
 * unsubscribe link and open / click tracking; unsubscribed or email-DND contacts are skipped.
 */
export default function BulkEmailModal({ open, onClose, selectedContacts = [], accountId, onComplete, onViewActions }) {
  const [actionName, setActionName] = useState("");
  const [subject, setSubject] = useState("");
  const [previewText, setPreviewText] = useState("");
  const [fromName, setFromName] = useState("");
  const [body, setBody] = useState("");
  const [templates, setTemplates] = useState([]);
  const [triggerLinks, setTriggerLinks] = useState([]);
  const [templateId, setTemplateId] = useState("");
  const [emailStatus, setEmailStatus] = useState(null);
  const [delivery, setDelivery] = useState(defaultDelivery);
  const [showPreview, setShowPreview] = useState(true);
  const [sending, setSending] = useState(false);
  const [testing, setTesting] = useState(false);
  const [activeField, setActiveField] = useState("body");
  const mailboxes = useConnectedMailboxes({ enabled: open });
  const subjectRef = useRef(null);
  const bodyRef = useRef(null);

  const summary = useMemo(() => summarizeRecipients("email", selectedContacts), [selectedContacts]);

  useEffect(() => {
    if (!open || !accountId) return undefined;
    setActionName(""); setSubject(""); setPreviewText(""); setFromName(""); setBody(""); setTemplateId(""); setDelivery(defaultDelivery()); setSending(false);
    let alive = true;
    getEmailStatus(accountId).then((s) => alive && setEmailStatus(s)).catch(() => {});
    const scoped = (c) => getDocs(query(collection(db, c), where("sub_account_id", "==", accountId))).then((s) => s.docs.map((d) => ({ id: d.id, ...d.data() }))).catch(() => []);
    Promise.all([scoped("EmailTemplate"), scoped("TriggerLink")]).then(([t, links]) => {
      if (!alive) return;
      setTemplates(t.sort((a, b) => (a.name || "").localeCompare(b.name || "")));
      setTriggerLinks(links);
    });
    return () => { alive = false; };
  }, [open, accountId]);

  const insertTag = (tag) => {
    const isSubject = activeField === "subject";
    const el = isSubject ? subjectRef.current : bodyRef.current;
    const value = isSubject ? subject : body;
    const text = `{{${tag}}}`;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    (isSubject ? setSubject : setBody)(value.slice(0, start) + text + value.slice(end));
    setTimeout(() => { el?.focus(); el?.setSelectionRange(start + text.length, start + text.length); }, 0);
  };

  const sample = summary.eligible[0] || selectedContacts[0] || {};
  const renderedSubject = renderTemplate(subject, sample) || "(no subject)";
  const renderedBody = renderTemplate(body, sample);
  const hasMailbox = mailboxes.connections.length > 0;
  const hasSendGrid = Boolean(emailStatus?.from_email);
  const senderLine = hasMailbox ? `${mailboxes.selectedMailbox?.email || mailboxes.connections[0].email}` : hasSendGrid ? `${emailStatus.sender_name ? `${emailStatus.sender_name} <${emailStatus.from_email}>` : emailStatus.from_email}` : "";

  const problems = [
    !subject.trim() && "Add a subject.",
    !body.trim() && "Write the email.",
    summary.eligible.length === 0 && "None of the selected contacts can receive an email.",
    selectedContacts.length > MAX_RECIPIENTS && `Select at most ${MAX_RECIPIENTS} contacts per bulk action.`,
    !mailboxes.loading && !hasMailbox && emailStatus && !hasSendGrid && "No sending mailbox. Connect Gmail or Outlook in Settings → Email Synchronization.",
    ...validateDelivery(delivery),
  ].filter(Boolean);

  const payloadBase = () => ({ accountId, subject, body, preview_text: previewText, from_name: fromName, ...(hasMailbox && mailboxes.selectedProvider ? { mailbox_provider: mailboxes.selectedProvider } : {}) });

  const handleTest = async () => {
    if (!subject.trim() || !body.trim()) return toast.error("Add a subject and the email first.");
    setTesting(true);
    try {
      const res = await sendBulkTestEmail(payloadBase());
      toast.success(`Test email sent to ${res.to}`);
    } catch (err) {
      toast.error(err?.message || "Could not send the test email.");
    } finally {
      setTesting(false);
    }
  };

  const handleSend = async () => {
    if (problems.length) return toast.error(problems[0]);
    const n = summary.eligible.length;
    const when = delivery.mode === "scheduled" ? `on ${new Date(delivery.scheduledAt).toLocaleString()}` : delivery.mode === "drip" ? `in batches of ${delivery.batchQuantity}` : "now";
    const ok = await confirmAction({
      title: `Send Email to ${n} Contact${n === 1 ? "" : "s"}?`,
      description: `The email goes out ${when}.${summary.skipped.length ? `\n${summary.skipped.length} will be skipped (unsubscribed, no email or duplicates).` : ""}`,
      confirmText: "Send Email",
      tone: "default",
    });
    if (!ok) return;
    setSending(true);
    try {
      const res = await startBulkMessage({ ...payloadBase(), channel: "email", action_name: actionName.trim(), contactIds: selectedContacts.map((c) => c.id), delivery: buildDeliveryPayload(delivery) });
      toast.success(
        res.status === "scheduled" ? `Scheduled for ${res.eligible} contact${res.eligible === 1 ? "" : "s"}. It sends on the server - no need to keep this page open.`
          : `Sending to ${res.eligible} contact${res.eligible === 1 ? "" : "s"}${res.skipped ? ` (${res.skipped} skipped)` : ""}. Follow progress under Bulk Actions.`,
        { duration: 8000, ...(onViewActions ? { action: { label: "View", onClick: onViewActions } } : {}) }
      );
      onComplete?.(res);
      onClose();
    } catch (err) {
      console.error("Bulk email failed to start:", err);
      toast.error(err?.message || "Could not start the bulk email.");
      setSending(false);
    }
  };

  const close = () => { if (!sending) onClose(); };
  const sendLabel = `${delivery.mode === "scheduled" ? "Schedule Email" : delivery.mode === "drip" ? "Start Drip" : "Send Email"}${summary.eligible.length ? ` to ${summary.eligible.length}` : ""}`;
  const tagChip = "inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[12px] transition-colors";

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) close(); }}>
      <DialogContent className="flex max-h-[88vh] max-w-3xl flex-col gap-0 p-0">
        <div className="border-b border-line px-5 py-4 pr-12">
          <DialogTitle className="text-[15px] font-semibold text-ink">Send Bulk Email</DialogTitle>
          <DialogDescription className="mt-0.5 text-[12.5px] text-ink-3">
            Email {selectedContacts.length} selected contact{selectedContacts.length === 1 ? "" : "s"}. Unsubscribed and email-DND contacts are skipped.
          </DialogDescription>
        </div>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
          <RecipientSummary selected={selectedContacts.length} eligible={summary.eligible.length} counts={summary.counts} labels={SKIP_LABELS} channelLabel="email" />

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Action Name" hint="Shows in the Bulk Actions log.">
              <Input value={actionName} maxLength={100} autoComplete="off" placeholder="e.g. October newsletter" onChange={(e) => setActionName(e.target.value)} />
            </Field>
            {mailboxes.connections.length > 1 ? (
              <Field label="Send From">
                <NativeSelect value={mailboxes.selectedProvider || ""} onChange={(e) => mailboxes.setSelectedProvider(e.target.value)}>
                  {mailboxes.connections.map((c) => <option key={c.provider} value={c.provider}>{c.email} ({c.label || c.provider})</option>)}
                </NativeSelect>
              </Field>
            ) : (
              <div className="space-y-1.5">
                <p className="text-[12.5px] font-medium text-ink-2">Send From</p>
                <p className="flex h-9 items-center gap-1.5 truncate rounded-lg border border-line bg-surface-2 px-3 text-[13px] text-ink-3">
                  {mailboxes.loading ? "Loading…" : senderLine ? <><ShieldCheck aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-emerald-400" /><span className="truncate">{senderLine}</span></> : <span className="text-amber-300">No mailbox connected</span>}
                </p>
              </div>
            )}
            <Field label="From Name" hint="Optional.">
              <Input value={fromName} maxLength={100} autoComplete="organization" placeholder="Your name or company" onChange={(e) => setFromName(e.target.value)} />
            </Field>
            <Field label="Template">
              <NativeSelect value={templateId} onChange={(e) => { const t = templates.find((x) => x.id === e.target.value); setTemplateId(e.target.value); if (t) { setSubject(t.subject || ""); setBody(t.body || ""); } }}>
                <option value="">Start from scratch…</option>
                {templates.map((t) => <option key={t.id} value={t.id}>{t.name || "Untitled"}</option>)}
              </NativeSelect>
            </Field>
          </div>

          <Field label="Subject" required>
            <Input ref={subjectRef} value={subject} maxLength={300} autoComplete="off" onFocus={() => setActiveField("subject")} onChange={(e) => setSubject(e.target.value)} placeholder="Hello {{first_name}}" />
          </Field>
          <Field label="Preview Text" hint="Optional. The grey line after the subject in the inbox.">
            <Input value={previewText} maxLength={200} autoComplete="off" onChange={(e) => setPreviewText(e.target.value)} />
          </Field>

          <div className="space-y-1.5">
            <Field label="Email" required id="bulk-email-body">
              <textarea ref={bodyRef} rows={9} className={cn(fieldClass, "resize-y py-2 font-mono text-[13px]")} value={body} onFocus={() => setActiveField("body")} onChange={(e) => setBody(e.target.value)} placeholder="Write plain text, or paste HTML." />
            </Field>
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Insert merge tag">
              {MERGE_TAGS.map((t) => <button key={t.tag} type="button" onClick={() => insertTag(t.tag)} className={cn(tagChip, "border-line bg-surface-2 text-ink-2 hover:bg-surface-3 hover:text-ink")}>+ {t.label}</button>)}
              {triggerLinks.map((l) => <button key={l.id} type="button" onClick={() => insertTag(`trigger_link.${l.key}`)} className={cn(tagChip, "border-primary/30 bg-primary/10 text-blue-300 hover:bg-primary/15")}><Link2 aria-hidden="true" className="h-3 w-3" />{l.name}</button>)}
            </div>
            <p className="text-[12px] text-ink-3">An unsubscribe link is added to every email (or use {"{{unsubscribe_link}}"} where you want it), and opens and clicks are tracked.</p>
          </div>

          <div className="overflow-hidden rounded-xl border border-line">
            <button type="button" aria-expanded={showPreview} onClick={() => setShowPreview((v) => !v)} className="flex w-full items-center justify-between px-3.5 py-2.5 text-left text-[13px] font-medium text-ink transition-colors hover:bg-surface-2">
              <span>Preview for {`${sample.first_name || ""} ${sample.last_name || ""}`.trim() || sample.email || "the first contact"}</span>
              {showPreview ? <EyeOff aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" /> : <Eye aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />}
            </button>
            {showPreview && (
              <div className="border-t border-line">
                <p className="border-b border-line bg-surface-2 px-3.5 py-2 text-[12.5px]"><span className="text-ink-3">Subject: </span><span className="font-medium text-ink">{renderedSubject}</span></p>
                {looksLikeHtml(renderedBody)
                  ? <iframe title="Email preview" sandbox="" srcDoc={renderedBody} className="h-56 w-full bg-surface-1" />
                  : <p className="max-h-56 overflow-y-auto whitespace-pre-wrap break-words px-3.5 py-2.5 text-[13.5px] text-ink-2">{renderedBody || "(empty email)"}</p>}
              </div>
            )}
          </div>

          <div className="border-t border-line pt-4">
            <BulkDeliveryOptions value={delivery} onChange={setDelivery} recipientCount={summary.eligible.length} disabled={sending} />
          </div>
          {problems[0] && subject.trim() && body.trim() && <p role="alert" className="flex items-center gap-1.5 text-[12px] text-amber-300"><AlertTriangle aria-hidden="true" className="h-3.5 w-3.5" />{problems[0]}</p>}
        </div>

        <div className="flex items-center gap-2 border-t border-line px-5 py-3">
          <Button type="button" variant="ghost" onClick={handleTest} disabled={testing || sending} className="mr-auto">
            {testing ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Send aria-hidden="true" />}
            {testing ? "Sending Test…" : "Send Test to Me"}
          </Button>
          <Button type="button" variant="outline" onClick={close} disabled={sending}>Cancel</Button>
          <Button type="button" onClick={handleSend} disabled={sending || problems.length > 0}>
            {sending ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Mail aria-hidden="true" />}
            {sendLabel}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
