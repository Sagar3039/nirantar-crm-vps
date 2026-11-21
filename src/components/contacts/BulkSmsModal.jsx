import { useState, useEffect, useMemo, useRef } from "react";
import { useParams } from "react-router-dom";
import { Send, Loader2, Eye, EyeOff, AlertTriangle, Link2 } from "lucide-react";
import { toast } from "sonner";
import { collection, query, where, getDocs } from "firebase/firestore";
import { httpsCallable } from "@/lib/callable";
import { functions, db } from "@/lib/firebase";
import { renderTemplate } from "@/lib/templateRender";
import { startBulkMessage } from "@/lib/bulkMessagingApi";
import { SKIP_LABELS, buildDeliveryPayload, defaultDelivery, smsSegments, summarizeRecipients, validateDelivery, MAX_RECIPIENTS } from "@/lib/bulkMessagingModel";
import BulkDeliveryOptions, { RecipientSummary } from "./BulkDeliveryOptions";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, NativeSelect, fieldClass } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { cn } from "@/lib/utils";
import DltAssist from "@/components/sms/DltAssist";
import { useSmsProvider } from "@/lib/smsProviderApi";
import { findTemplate } from "@/lib/smsDlt";

const MERGE_TAGS = [
  { label: "First Name", tag: "first_name" }, { label: "Last Name", tag: "last_name" }, { label: "Full Name", tag: "full_name" },
  { label: "Email", tag: "email" }, { label: "Phone", tag: "phone" }, { label: "Company", tag: "company" }, { label: "Job Title", tag: "job_title" },
];
const MAX_LEN = 1600;

/**
 * Contacts → select → Send SMS. Creates a bulk job that the SERVER runs (so closing this window or the tab is safe):
 * all at once, scheduled, or drip. Contacts with SMS Do Not Disturb, no phone, or duplicate numbers are skipped.
 */
export default function BulkSmsModal({ open, onClose, selectedContacts = [], accountId: propAccountId, onComplete, onViewActions }) {
  const { accountId: urlAccountId } = useParams();
  const accountId = useMemo(() => propAccountId || urlAccountId || selectedContacts.find((c) => c?.sub_account_id)?.sub_account_id || localStorage.getItem("currentAccountId") || "", [propAccountId, urlAccountId, selectedContacts]);

  const [actionName, setActionName] = useState("");
  const [message, setMessage] = useState("");
  const [templates, setTemplates] = useState([]);
  const [triggerLinks, setTriggerLinks] = useState([]);
  const [templateId, setTemplateId] = useState("");
  const [senderNumber, setSenderNumber] = useState("");
  const [numbers, setNumbers] = useState([]);
  const [numbersError, setNumbersError] = useState("");
  const [delivery, setDelivery] = useState(defaultDelivery);
  const [showPreview, setShowPreview] = useState(true);
  const [sending, setSending] = useState(false);
  const textareaRef = useRef(null);

  const summary = useMemo(() => summarizeRecipients("sms", selectedContacts), [selectedContacts]);
  const seg = useMemo(() => smsSegments(message), [message]);
  // India DLT: sub-accounts that send SMS through MSG91 need no Twilio number, but the text must fit an approved template.
  const sms = useSmsProvider(open ? accountId : null);
  const dltCheck = useMemo(() => (sms.isMsg91 && message.trim() ? findTemplate(message, sms.templates, { draft: true }) : null), [sms.isMsg91, sms.templates, message]);
  const dltProblem = dltCheck && !dltCheck.ok ? dltCheck.message : dltCheck?.ok && !dltCheck.template.msg91_template_id ? "The matching DLT template is not linked to an MSG91 template yet." : "";

  useEffect(() => {
    if (!open) return undefined;
    setActionName(""); setMessage(""); setTemplateId(""); setDelivery(defaultDelivery()); setSending(false);
    let alive = true;
    if (accountId) {
      httpsCallable(functions, "getTwilioNumbers")({ accountId })
        .then((res) => {
          if (!alive) return;
          const d = res?.data || {};
          const list = d.all || [];
          setNumbers(list);
          setSenderNumber(d.defaultNumber || list[0]?.phone_number || "");
          setNumbersError(list.length ? "" : "No phone number is assigned to this sub-account yet (Settings → Phone Numbers).");
        })
        .catch(() => { if (alive) setNumbersError("Could not load your phone numbers. Twilio may not be set up."); });
      const scoped = (c) => getDocs(query(collection(db, c), where("sub_account_id", "==", accountId))).then((s) => s.docs.map((d) => ({ id: d.id, ...d.data() }))).catch(() => []);
      Promise.all([scoped("Snippet"), scoped("SmsTemplate"), scoped("TriggerLink")]).then(([snips, sms, links]) => {
        if (!alive) return;
        const map = new Map();
        sms.filter((t) => !t.migrated_to_snippet).forEach((t) => map.set(t.id, t));
        snips.filter((s) => s.type !== "email").forEach((t) => map.set(t.id, t));
        setTemplates(Array.from(map.values()).sort((a, b) => (a.name || "").localeCompare(b.name || "")));
        setTriggerLinks(links);
      });
    }
    return () => { alive = false; };
  }, [open, accountId]);

  const insertTag = (tag) => {
    const el = textareaRef.current;
    const text = `{{${tag}}}`;
    if (!el) return setMessage((m) => m + text);
    const start = el.selectionStart ?? message.length;
    const end = el.selectionEnd ?? message.length;
    setMessage(message.slice(0, start) + text + message.slice(end));
    setTimeout(() => { el.focus(); el.setSelectionRange(start + text.length, start + text.length); }, 0);
  };

  const sample = summary.eligible[0] || selectedContacts[0] || {};
  const preview = renderTemplate(message, sample) || "(empty message)";

  const deliveryErrors = validateDelivery(delivery);
  const problems = [
    !message.trim() && "Write the message.",
    message.length > MAX_LEN && `The message is over ${MAX_LEN} characters.`,
    summary.eligible.length === 0 && "None of the selected contacts can receive an SMS.",
    selectedContacts.length > MAX_RECIPIENTS && `Select at most ${MAX_RECIPIENTS} contacts per bulk action.`,
    sms.isMsg91 ? dltProblem : numbersError,
    ...deliveryErrors,
  ].filter(Boolean);

  const handleSend = async () => {
    if (problems.length) return toast.error(problems[0]);
    const n = summary.eligible.length;
    const when = delivery.mode === "scheduled" ? `on ${new Date(delivery.scheduledAt).toLocaleString()}` : delivery.mode === "drip" ? `in batches of ${delivery.batchQuantity}` : "now";
    const ok = await confirmAction({
      title: `Send SMS to ${n} Contact${n === 1 ? "" : "s"}?`,
      description: `The SMS goes out ${when}.${summary.skipped.length ? `\n${summary.skipped.length} will be skipped (Do Not Disturb, no number or duplicates).` : ""}`,
      confirmText: "Send SMS",
      tone: "default",
    });
    if (!ok) return;
    setSending(true);
    try {
      const res = await startBulkMessage({
        accountId, channel: "sms", action_name: actionName.trim(), message, from_number: (!sms.isMsg91 && senderNumber) || undefined,
        contactIds: selectedContacts.map((c) => c.id), delivery: buildDeliveryPayload(delivery),
      });
      toast.success(
        res.status === "scheduled" ? `Scheduled for ${res.eligible} contact${res.eligible === 1 ? "" : "s"}. It sends on the server - no need to keep this page open.`
          : `Sending to ${res.eligible} contact${res.eligible === 1 ? "" : "s"}${res.skipped ? ` (${res.skipped} skipped)` : ""}. Follow progress under Bulk Actions.`,
        { duration: 8000, ...(onViewActions ? { action: { label: "View", onClick: onViewActions } } : {}) }
      );
      onComplete?.(res);
      onClose();
    } catch (err) {
      console.error("Bulk SMS failed to start:", err);
      toast.error(err?.message || "Could not start the bulk SMS.");
      setSending(false);
    }
  };

  const close = () => { if (!sending) onClose(); };
  const sendLabel = `${delivery.mode === "scheduled" ? "Schedule SMS" : delivery.mode === "drip" ? "Start Drip" : "Send SMS"}${summary.eligible.length ? ` to ${summary.eligible.length}` : ""}`;
  const tagChip = "inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[12px] transition-colors";

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) close(); }}>
      <DialogContent className="flex max-h-[88vh] max-w-2xl flex-col gap-0 p-0">
        <div className="border-b border-line px-5 py-4 pr-12">
          <DialogTitle className="text-[15px] font-semibold text-ink">Send Bulk SMS</DialogTitle>
          <DialogDescription className="mt-0.5 text-[12.5px] text-ink-3">
            Text {selectedContacts.length} selected contact{selectedContacts.length === 1 ? "" : "s"}. The server sends it, so you can close this window.
          </DialogDescription>
        </div>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
          <RecipientSummary selected={selectedContacts.length} eligible={summary.eligible.length} counts={summary.counts} labels={SKIP_LABELS} channelLabel="SMS" />

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Action Name" hint="Shows in the Bulk Actions log.">
              <Input value={actionName} maxLength={100} autoComplete="off" placeholder="e.g. October promo" onChange={(e) => setActionName(e.target.value)} />
            </Field>
            {sms.isMsg91 ? (
              <Field label="Sent Through" hint="From the DLT sender header of the matching template.">
                <Input value="MSG91 (India, DLT templates)" readOnly />
              </Field>
            ) : (
              <Field label="From Phone Number">
                <NativeSelect value={senderNumber} onChange={(e) => setSenderNumber(e.target.value)} disabled={!numbers.length}>
                  {numbers.length === 0 && <option value="">No number available</option>}
                  {numbers.map((n) => <option key={n.phone_number || n} value={n.phone_number || n}>{n.friendly_name && n.friendly_name !== n.phone_number ? `${n.friendly_name} (${n.phone_number})` : n.phone_number || n}</option>)}
                </NativeSelect>
              </Field>
            )}
          </div>
          {numbersError && !sms.isMsg91 && <p role="alert" className="flex items-center gap-1.5 text-[12px] text-amber-300"><AlertTriangle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" /> {numbersError}</p>}

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-3">
              <label htmlFor="bulk-sms-message" className="text-[12.5px] font-medium text-ink-2">Message<span aria-hidden="true" className="ml-0.5 text-red-400">*</span></label>
              <NativeSelect size="sm" aria-label="Insert a snippet" className="w-[200px]" value={templateId} onChange={(e) => { const t = templates.find((x) => x.id === e.target.value); setTemplateId(e.target.value); if (t) setMessage(t.body || ""); }}>
                <option value="">Use a snippet…</option>
                {templates.map((t) => <option key={t.id} value={t.id}>{t.name || "Untitled"}</option>)}
              </NativeSelect>
            </div>
            <textarea id="bulk-sms-message" ref={textareaRef} rows={5} aria-describedby="bulk-sms-count" aria-invalid={message.length > MAX_LEN || undefined} className={cn(fieldClass, "resize-y py-2")} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Hi {{first_name}}, …" />
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Insert merge tag">
              {MERGE_TAGS.map((t) => <button key={t.tag} type="button" onClick={() => insertTag(t.tag)} className={cn(tagChip, "border-line bg-surface-2 text-ink-2 hover:bg-surface-3 hover:text-ink")}>+ {t.label}</button>)}
              {triggerLinks.map((l) => <button key={l.id} type="button" onClick={() => insertTag(`trigger_link.${l.key}`)} className={cn(tagChip, "border-primary/30 bg-primary/10 text-blue-300 hover:bg-primary/15")}><Link2 aria-hidden="true" className="h-3 w-3" />{l.name}</button>)}
            </div>
            <p id="bulk-sms-count" className={cn("text-[12px] tabular-nums", message.length > MAX_LEN ? "text-red-400" : "text-ink-3")} aria-live="polite">
              {seg.characters} character{seg.characters === 1 ? "" : "s"} · {seg.segments} message segment{seg.segments === 1 ? "" : "s"} ({seg.encoding}, {seg.perSegment} per segment)
              {seg.encoding === "Unicode" && " - an emoji or special character makes every segment hold fewer characters and costs more"}
              {summary.eligible.length > 0 && seg.segments > 0 && ` · about ${seg.segments * summary.eligible.length} segments in total (before merge tags are filled in)`}
            </p>
            <DltAssist accountId={accountId} text={message} onUseTemplate={(v) => { setTemplateId(""); setMessage(v); }} />
          </div>

          <div className="overflow-hidden rounded-xl border border-line">
            <button type="button" aria-expanded={showPreview} onClick={() => setShowPreview((v) => !v)} className="flex w-full items-center justify-between px-3.5 py-2.5 text-left text-[13px] font-medium text-ink transition-colors hover:bg-surface-2">
              <span>Preview for {`${sample.first_name || ""} ${sample.last_name || ""}`.trim() || sample.phone || "the first contact"}</span>
              {showPreview ? <EyeOff aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" /> : <Eye aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />}
            </button>
            {showPreview && <p className="whitespace-pre-wrap break-words border-t border-line bg-surface-2 px-3.5 py-2.5 text-[13.5px] text-ink-2">{preview}</p>}
          </div>

          <div className="border-t border-line pt-4">
            <BulkDeliveryOptions value={delivery} onChange={setDelivery} recipientCount={summary.eligible.length} disabled={sending} />
          </div>
        </div>

        <div className="flex items-center gap-2 border-t border-line px-5 py-3">
          <p role="status" className="mr-auto min-w-0 truncate text-[12px] text-red-400">{problems[0] && message.trim() ? problems[0] : ""}</p>
          <Button type="button" variant="outline" onClick={close} disabled={sending} className="shrink-0">Cancel</Button>
          <Button type="button" onClick={handleSend} disabled={sending || problems.length > 0} className="shrink-0">
            {sending ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Send aria-hidden="true" />}
            {sendLabel}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
