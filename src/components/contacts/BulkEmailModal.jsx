import { useState, useEffect, useMemo, useRef } from "react";
import { Mail, X, Send, Loader2, Eye, EyeOff, AlertTriangle, Link2, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { collection, query, where, getDocs } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { renderTemplate } from "@/lib/templateRender";
import { getEmailStatus } from "@/lib/emailService";
import { useConnectedMailboxes } from "@/hooks/useConnectedMailboxes";
import { sendBulkTestEmail, startBulkMessage } from "@/lib/bulkMessagingApi";
import { SKIP_LABELS, buildDeliveryPayload, defaultDelivery, summarizeRecipients, validateDelivery, MAX_RECIPIENTS } from "@/lib/bulkMessagingModel";
import BulkDeliveryOptions, { RecipientSummary } from "./BulkDeliveryOptions";

const MERGE_TAGS = [
  { label: "First Name", tag: "first_name" }, { label: "Last Name", tag: "last_name" }, { label: "Full Name", tag: "full_name" },
  { label: "Email", tag: "email" }, { label: "Phone", tag: "phone" }, { label: "Company", tag: "company" }, { label: "Job Title", tag: "job_title" },
];
const control = "w-full rounded-lg border border-line bg-surface-1 px-3 py-2 text-sm focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25 focus-visible:ring-1 focus-visible:ring-primary/30";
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
    if (!window.confirm(`Send this email to ${n} contact${n === 1 ? "" : "s"} ${when}?${summary.skipped.length ? `\n${summary.skipped.length} will be skipped (unsubscribed, no email or duplicates).` : ""}`)) return;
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

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-label="Send bulk email">
      <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-line bg-surface-1 shadow-2xl">
        <div className="flex items-center justify-between border-b border-line bg-surface-2 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-500/15 text-blue-400"><Mail aria-hidden="true" className="h-5 w-5" /></div>
            <div><h2 className="text-base font-semibold text-ink">Send Bulk Email</h2><p className="text-xs text-ink-3">Email {selectedContacts.length} selected contact{selectedContacts.length === 1 ? "" : "s"}</p></div>
          </div>
          <button type="button" onClick={onClose} disabled={sending} aria-label="Close" className="rounded-lg p-1.5 text-ink-3 hover:bg-surface-4 disabled:opacity-50"><X aria-hidden="true" className="h-4 w-4" /></button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-6">
          <RecipientSummary selected={selectedContacts.length} eligible={summary.eligible.length} counts={summary.counts} labels={SKIP_LABELS} channelLabel="email" />

          <div className="grid grid-cols-2 gap-3">
            <label className="text-xs font-semibold text-ink">Action name
              <input className={`${control} mt-1`} value={actionName} maxLength={100} placeholder="e.g. October newsletter" onChange={(e) => setActionName(e.target.value)} />
            </label>
            <label className="text-xs font-semibold text-ink">Send from
              {mailboxes.connections.length > 1 ? (
                <select className={`${control} mt-1`} value={mailboxes.selectedProvider || ""} onChange={(e) => mailboxes.setSelectedProvider(e.target.value)}>
                  {mailboxes.connections.map((c) => <option key={c.provider} value={c.provider}>{c.email} ({c.label || c.provider})</option>)}
                </select>
              ) : (
                <p className={`${control} mt-1 flex items-center gap-1.5 bg-surface-2 text-ink-3`}>{mailboxes.loading ? "Loading…" : senderLine ? <><ShieldCheck aria-hidden="true" className="h-3.5 w-3.5 text-emerald-400" />{senderLine}</> : <span className="text-amber-300">No mailbox connected</span>}</p>
              )}
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="text-xs font-semibold text-ink">From name <span className="font-normal text-ink-3">(optional)</span>
              <input className={`${control} mt-1`} value={fromName} maxLength={100} placeholder="Your name or company" onChange={(e) => setFromName(e.target.value)} />
            </label>
            <label className="text-xs font-semibold text-ink">Template
              <select className={`${control} mt-1`} value={templateId} onChange={(e) => { const t = templates.find((x) => x.id === e.target.value); setTemplateId(e.target.value); if (t) { setSubject(t.subject || ""); setBody(t.body || ""); } }}>
                <option value="">Start from scratch…</option>
                {templates.map((t) => <option key={t.id} value={t.id}>{t.name || "Untitled"}</option>)}
              </select>
            </label>
          </div>

          <label className="block text-xs font-semibold text-ink">Subject
            <input ref={subjectRef} className={`${control} mt-1`} value={subject} maxLength={300} onFocus={() => setActiveField("subject")} onChange={(e) => setSubject(e.target.value)} placeholder="Hello {{first_name}}" />
          </label>
          <label className="block text-xs font-semibold text-ink">Preview text <span className="font-normal text-ink-3">(optional - the grey line after the subject in the inbox)</span>
            <input className={`${control} mt-1`} value={previewText} maxLength={200} onChange={(e) => setPreviewText(e.target.value)} />
          </label>

          <div>
            <label htmlFor="bulk-email-body" className="mb-1 block text-xs font-semibold text-ink">Email</label>
            <textarea id="bulk-email-body" ref={bodyRef} rows={9} className={`${control} resize-y font-mono text-[13px]`} value={body} onFocus={() => setActiveField("body")} onChange={(e) => setBody(e.target.value)} placeholder="Write plain text, or paste HTML." />
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {MERGE_TAGS.map((t) => <button key={t.tag} type="button" onClick={() => insertTag(t.tag)} className="rounded-md border border-line bg-surface-2 px-2 py-0.5 text-[11px] hover:bg-surface-3">+ {t.label}</button>)}
              {triggerLinks.map((l) => <button key={l.id} type="button" onClick={() => insertTag(`trigger_link.${l.key}`)} className="flex items-center gap-1 rounded-md border border-blue-500/30 bg-blue-500/10 px-2 py-0.5 text-[11px] text-blue-300 hover:bg-blue-500/15"><Link2 aria-hidden="true" className="h-3 w-3" />{l.name}</button>)}
            </div>
            <p className="mt-2 text-[11px] text-ink-3">An unsubscribe link is added to every email (or use {"{{unsubscribe_link}}"} where you want it), and opens and clicks are tracked.</p>
          </div>

          <div className="rounded-xl border border-line">
            <button type="button" onClick={() => setShowPreview((v) => !v)} className="flex w-full items-center justify-between px-3 py-2 text-xs font-semibold text-ink">
              <span>Preview for {`${sample.first_name || ""} ${sample.last_name || ""}`.trim() || sample.email || "the first contact"}</span>
              {showPreview ? <EyeOff aria-hidden="true" className="h-3.5 w-3.5" /> : <Eye aria-hidden="true" className="h-3.5 w-3.5" />}
            </button>
            {showPreview && (
              <div className="border-t border-line">
                <p className="border-b border-line bg-surface-2 px-3 py-1.5 text-xs"><span className="text-ink-3">Subject: </span><strong>{renderedSubject}</strong></p>
                {looksLikeHtml(renderedBody)
                  ? <iframe title="Email preview" sandbox="" srcDoc={renderedBody} className="h-56 w-full bg-surface-1" />
                  : <p className="max-h-56 overflow-y-auto whitespace-pre-wrap break-words px-3 py-2.5 text-sm">{renderedBody || "(empty email)"}</p>}
              </div>
            )}
          </div>

          <BulkDeliveryOptions value={delivery} onChange={setDelivery} recipientCount={summary.eligible.length} disabled={sending} />
          {problems[0] && subject.trim() && body.trim() && <p className="flex items-center gap-1.5 text-xs text-amber-300"><AlertTriangle aria-hidden="true" className="h-3.5 w-3.5" />{problems[0]}</p>}
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-line bg-surface-2 px-6 py-3">
          <button type="button" onClick={handleTest} disabled={testing || sending} className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface-1 px-3 py-2 text-sm font-medium text-ink hover:bg-surface-2 disabled:opacity-50">
            {testing ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : <Send aria-hidden="true" className="h-4 w-4" />} Send test to me
          </button>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} disabled={sending} className="rounded-lg px-3.5 py-2 text-sm font-medium text-ink hover:bg-surface-4 disabled:opacity-50">Cancel</button>
            <button type="button" onClick={handleSend} disabled={sending || problems.length > 0} className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-white hover:bg-[#3b76f6] disabled:opacity-50">
              {sending ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : <Mail aria-hidden="true" className="h-4 w-4" />}
              {delivery.mode === "scheduled" ? "Schedule email" : delivery.mode === "drip" ? "Start drip" : "Send email"}{summary.eligible.length ? ` to ${summary.eligible.length}` : ""}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
