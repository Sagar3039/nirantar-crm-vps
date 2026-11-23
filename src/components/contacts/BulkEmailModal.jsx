import { useState, useEffect, useMemo, useRef } from "react";
import { Eye, EyeOff, Loader2, Send, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { collection, query, where, getDocs } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { getEmailStatus } from "@/lib/emailService";
import { useConnectedMailboxes } from "@/hooks/useConnectedMailboxes";
import { sendBulkTestEmail, startBulkMessage } from "@/lib/bulkMessagingApi";
import { useSubAccountTimeZone } from "@/lib/bulkActions";
import { buildBulkMessagePayload, previewText, startedMessage, summarizeRecipients, toCustomValues, validateBulkMessage } from "@/lib/bulkMessagingModel";
import { defaultScheduleForm } from "@/lib/bulkScheduleModel";
import BulkScheduleFields from "@/components/bulk/BulkScheduleFields";
import { ActionNameField, ConsentCheckbox, MessageToolbar, SelectedAvatars } from "@/components/bulk/BulkDialogParts";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, NativeSelect } from "@/components/app/kit";
import { cn } from "@/lib/utils";

const LABEL = "block text-[12.5px] font-medium text-ink-2";
const looksLikeHtml = (s) => /<\/?(?:p|div|br|a|b|i|u|strong|em|ul|ol|li|table|tr|td|span|h[1-6]|img|html|body)\b[^>]*>/i.test(s || "");

/**
 * Contacts → select → Send Email: the same dialog as Bulk SMS for email - action name, from (the connected Gmail /
 * Outlook mailbox or the SendGrid sender) and from name, an email template, subject, preview text, the body as HTML
 * or plain text with merge tags, a preview for the first contact, the mode (all at once, scheduled, drip) and the
 * consent confirmation. Every email gets an unsubscribe link and open / click tracking; unsubscribed or email-DND
 * contacts are skipped. The server runs it.
 */
export default function BulkEmailModal({ open, onClose, selectedContacts = [], accountId, onComplete, onViewActions, timeZone: knownTz = null }) {
  const tz = useSubAccountTimeZone(open ? accountId : null, knownTz);
  const [actionName, setActionName] = useState("");
  const [subject, setSubject] = useState("");
  const [previewLine, setPreviewLine] = useState("");
  const [fromName, setFromName] = useState("");
  const [body, setBody] = useState("");
  const [format, setFormat] = useState("html");
  const [templates, setTemplates] = useState([]);
  const [triggerLinks, setTriggerLinks] = useState([]);
  const [customValues, setCustomValues] = useState([]);
  const [templateId, setTemplateId] = useState("");
  const [emailStatus, setEmailStatus] = useState(null);
  const [schedule, setSchedule] = useState(defaultScheduleForm);
  const [consent, setConsent] = useState(false);
  const [showPreview, setShowPreview] = useState(true);
  const [sending, setSending] = useState(false);
  const [testing, setTesting] = useState(false);
  const [tried, setTried] = useState(false);
  const mailboxes = useConnectedMailboxes({ enabled: open });
  const bodyRef = useRef(null);

  const summary = useMemo(() => summarizeRecipients("email", selectedContacts), [selectedContacts]);

  useEffect(() => {
    if (!open || !accountId) return undefined;
    setActionName(""); setSubject(""); setPreviewLine(""); setFromName(""); setBody(""); setFormat("html"); setTemplateId("");
    setSchedule(defaultScheduleForm()); setConsent(false); setSending(false); setTried(false);
    let alive = true;
    getEmailStatus(accountId).then((s) => alive && setEmailStatus(s)).catch(() => {});
    const scoped = (c) => getDocs(query(collection(db, c), where("sub_account_id", "==", accountId))).then((s) => s.docs.map((d) => ({ id: d.id, ...d.data() }))).catch(() => []);
    Promise.all([scoped("EmailTemplate"), scoped("TriggerLink"), scoped("CustomValue")]).then(([t, links, values]) => {
      if (!alive) return;
      setTemplates(t.sort((a, b) => (a.name || "").localeCompare(b.name || "")));
      setTriggerLinks(links);
      setCustomValues(toCustomValues(values));
    });
    return () => { alive = false; };
  }, [open, accountId]);

  const sample = summary.eligible[0] || selectedContacts[0] || {};
  const renderedSubject = previewText(subject, sample, customValues) || "(no subject)";
  const renderedBody = previewText(body, sample, customValues);
  const hasMailbox = mailboxes.connections.length > 0;
  const hasSendGrid = Boolean(emailStatus?.from_email);
  const senderLine = hasMailbox ? `${mailboxes.selectedMailbox?.email || mailboxes.connections[0].email}` : hasSendGrid ? `${emailStatus.sender_name ? `${emailStatus.sender_name} <${emailStatus.from_email}>` : emailStatus.from_email}` : "";
  const providerProblem = !mailboxes.loading && !hasMailbox && emailStatus && !hasSendGrid ? "No sending mailbox. Connect Gmail or Outlook in Settings → Email Synchronization." : "";

  const problems = validateBulkMessage({
    channel: "email", actionName, subject, body, consent, schedule, tz, providerProblem,
    selectedCount: selectedContacts.length, eligibleCount: summary.eligible.length,
  });

  const payload = () => buildBulkMessagePayload({
    accountId, channel: "email", actionName, subject, body, format, previewText: previewLine, fromName, templateId, consent, schedule, tz,
    mailboxProvider: hasMailbox ? mailboxes.selectedProvider : null, contactIds: selectedContacts.map((c) => c.id),
  });

  const handleTest = async () => {
    if (!subject.trim() || !body.trim()) return toast.error("Add a subject and the email first.");
    setTesting(true);
    try {
      const p = payload();
      const res = await sendBulkTestEmail({ accountId, subject: p.subject, body: p.body, preview_text: p.preview_text, from_name: p.from_name, ...(p.mailbox_provider ? { mailbox_provider: p.mailbox_provider } : {}) });
      toast.success(`Test email sent to ${res.to}`);
    } catch (err) {
      toast.error(err?.message || "Could not send the test email.");
    } finally {
      setTesting(false);
    }
  };

  const handleSend = async () => {
    setTried(true);
    if (problems.length) return toast.error(problems[0]);
    setSending(true);
    try {
      const res = await startBulkMessage(payload());
      toast.success(startedMessage(res, "Email"), { duration: 8000, ...(onViewActions ? { action: { label: "View", onClick: onViewActions } } : {}) });
      onComplete?.(res);
      onClose();
    } catch (err) {
      console.error("Bulk email failed to start:", err);
      toast.error(err?.message || "Could not start the bulk email.");
      setSending(false);
    }
  };

  const close = () => { if (!sending) onClose(); };

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) close(); }}>
      <DialogContent className="flex max-h-[92vh] max-w-3xl flex-col gap-0 p-0">
        <div className="px-6 pb-2 pt-5 pr-12">
          <DialogTitle className="text-[18px] font-semibold text-ink">Bulk Email</DialogTitle>
          <DialogDescription className="mt-1 text-[13px] text-ink-3">Send emails to multiple contacts</DialogDescription>
        </div>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-4">
          <SelectedAvatars contacts={selectedContacts} title="Send email to selected contacts" summary={{ eligible: summary.eligible.length, skipped: summary.skipped.length, counts: summary.counts }} />

          <ActionNameField id="bulk-email-name" value={actionName} onChange={setActionName} disabled={sending} />

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {mailboxes.connections.length > 1 ? (
              <Field label="From address">
                <NativeSelect value={mailboxes.selectedProvider || ""} onChange={(e) => mailboxes.setSelectedProvider(e.target.value)}>
                  {mailboxes.connections.map((c) => <option key={c.provider} value={c.provider}>{c.email} ({c.label || c.provider})</option>)}
                </NativeSelect>
              </Field>
            ) : (
              <div className="space-y-1.5">
                <p className={LABEL}>From address</p>
                <p className="flex h-9 items-center gap-1.5 truncate rounded-lg border border-line bg-surface-2 px-3 text-[13px] text-ink-3">
                  {mailboxes.loading ? "Loading…" : senderLine ? <><ShieldCheck aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-emerald-400" /><span className="truncate">{senderLine}</span></> : <span className="text-amber-300">No mailbox connected</span>}
                </p>
              </div>
            )}
            <Field label="From name" hint="Optional.">
              <Input value={fromName} maxLength={100} autoComplete="organization" placeholder="Your name or company" onChange={(e) => setFromName(e.target.value)} />
            </Field>
          </div>

          <Field label="Pick an email template">
            <NativeSelect value={templateId} onChange={(e) => { const t = templates.find((x) => x.id === e.target.value); setTemplateId(e.target.value); if (t) { setSubject(t.subject || ""); setBody(t.body || t.html || ""); setFormat(looksLikeHtml(t.body || t.html) ? "html" : "plain"); } }}>
              <option value="">{templates.length ? "Start from scratch…" : "No email templates yet"}</option>
              {templates.map((t) => <option key={t.id} value={t.id}>{t.name || "Untitled"}</option>)}
            </NativeSelect>
          </Field>

          <Field label="Subject" required>
            <Input value={subject} maxLength={300} autoComplete="off" onChange={(e) => setSubject(e.target.value)} placeholder="Hello {{first_name}}" />
          </Field>
          <Field label="Preview text" hint="Optional. The grey line after the subject in the inbox.">
            <Input value={previewLine} maxLength={200} autoComplete="off" onChange={(e) => setPreviewLine(e.target.value)} />
          </Field>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-3">
              <label htmlFor="bulk-email-body" className={LABEL}>Email<span aria-hidden="true" className="ml-0.5 text-red-400">*</span></label>
              <div role="radiogroup" aria-label="Editor" className="flex rounded-md border border-line p-0.5 text-[12px]">
                {[["html", "HTML editor"], ["plain", "Plain text"]].map(([v, l]) => (
                  <button key={v} type="button" role="radio" aria-checked={format === v} onClick={() => setFormat(v)} className={cn("rounded px-2 py-0.5", format === v ? "bg-surface-4 text-ink" : "text-ink-3 hover:text-ink")}>{l}</button>
                ))}
              </div>
            </div>
            <div className="overflow-hidden rounded-lg border border-line-2 bg-surface-1 focus-within:border-primary/70 focus-within:ring-2 focus-within:ring-primary/25">
              <textarea
                id="bulk-email-body" ref={bodyRef} rows={10} value={body} onChange={(e) => setBody(e.target.value)}
                className={cn("block w-full resize-y bg-transparent px-3 py-2.5 text-[13.5px] text-ink placeholder:text-ink-4 focus-visible:outline-none", format === "html" && "font-mono text-[12.5px]")}
                placeholder={format === "html" ? "<p>Hi {{first_name}},</p>" : "Hi {{first_name}},"}
              />
              <MessageToolbar targetRef={bodyRef} value={body} onChange={setBody} accountId={accountId} customValues={customValues} triggerLinks={triggerLinks} allowMedia={false} disabled={sending} />
            </div>
            <p className="text-[12px] text-ink-3">An unsubscribe link is added to every email (or put {"{{unsubscribe_link}}"} where you want it); opens and clicks are tracked.</p>
          </div>

          <div className="overflow-hidden rounded-lg border border-line">
            <button type="button" aria-expanded={showPreview} onClick={() => setShowPreview((v) => !v)} className="flex w-full items-center justify-between px-3.5 py-2 text-left text-[12.5px] font-medium text-ink-2 transition-colors hover:bg-surface-2">
              <span>Preview for {`${sample.first_name || ""} ${sample.last_name || ""}`.trim() || sample.email || "the first contact"}</span>
              {showPreview ? <EyeOff aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" /> : <Eye aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />}
            </button>
            {showPreview && (
              <div className="border-t border-line">
                <p className="border-b border-line bg-surface-2 px-3.5 py-2 text-[12.5px]"><span className="text-ink-3">Subject: </span><span className="font-medium text-ink">{renderedSubject}</span></p>
                {format === "html" && looksLikeHtml(renderedBody)
                  ? <iframe title="Email preview" sandbox="" srcDoc={renderedBody} className="h-56 w-full bg-white" />
                  : <p className="max-h-56 overflow-y-auto whitespace-pre-wrap break-words px-3.5 py-2.5 text-[13.5px] text-ink-2">{renderedBody || "(empty email)"}</p>}
              </div>
            )}
          </div>

          <BulkScheduleFields value={schedule} onChange={setSchedule} timeZone={tz} recipientCount={summary.eligible.length} disabled={sending} idPrefix="bulk-email" />

          <ConsentCheckbox id="bulk-email-consent" checked={consent} onChange={setConsent} disabled={sending} />
        </div>

        <div className="flex items-center gap-2 border-t border-line px-6 py-3">
          <Button type="button" variant="ghost" onClick={handleTest} disabled={testing || sending} className="shrink-0">
            {testing ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Send aria-hidden="true" />}
            {testing ? "Sending Test…" : "Send Test to Me"}
          </Button>
          <p role="status" className="mr-auto min-w-0 truncate text-[12px] text-red-400">{tried || (subject.trim() && body.trim() && actionName.trim()) ? problems[0] || "" : ""}</p>
          <Button type="button" variant="outline" onClick={close} disabled={sending} className="shrink-0">Cancel</Button>
          <Button type="button" onClick={handleSend} disabled={sending || problems.length > 0} className="shrink-0">
            {sending && <Loader2 aria-hidden="true" className="animate-spin" />}
            Send Email
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
