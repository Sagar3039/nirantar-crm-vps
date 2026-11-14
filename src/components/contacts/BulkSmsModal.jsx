import { useState, useEffect, useMemo, useRef } from "react";
import { useParams } from "react-router-dom";
import { MessageSquare, X, Send, Loader2, Eye, EyeOff, AlertTriangle, Link2 } from "lucide-react";
import { toast } from "sonner";
import { collection, query, where, getDocs } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { functions, db } from "@/lib/firebase";
import { renderTemplate } from "@/lib/templateRender";
import { startBulkMessage } from "@/lib/bulkMessagingApi";
import { SKIP_LABELS, buildDeliveryPayload, defaultDelivery, smsSegments, summarizeRecipients, validateDelivery, MAX_RECIPIENTS } from "@/lib/bulkMessagingModel";
import BulkDeliveryOptions, { RecipientSummary } from "./BulkDeliveryOptions";

const MERGE_TAGS = [
  { label: "First Name", tag: "first_name" }, { label: "Last Name", tag: "last_name" }, { label: "Full Name", tag: "full_name" },
  { label: "Email", tag: "email" }, { label: "Phone", tag: "phone" }, { label: "Company", tag: "company" }, { label: "Job Title", tag: "job_title" },
];
const MAX_LEN = 1600;
const control = "w-full rounded-lg border border-line bg-surface-1 px-3 py-2 text-sm focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25 focus-visible:ring-1 focus-visible:ring-primary/30";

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
    numbersError,
    ...deliveryErrors,
  ].filter(Boolean);

  const handleSend = async () => {
    if (problems.length) return toast.error(problems[0]);
    const n = summary.eligible.length;
    const when = delivery.mode === "scheduled" ? `on ${new Date(delivery.scheduledAt).toLocaleString()}` : delivery.mode === "drip" ? `in batches of ${delivery.batchQuantity}` : "now";
    if (!window.confirm(`Send this SMS to ${n} contact${n === 1 ? "" : "s"} ${when}?${summary.skipped.length ? `\n${summary.skipped.length} will be skipped (Do Not Disturb, no number or duplicates).` : ""}`)) return;
    setSending(true);
    try {
      const res = await startBulkMessage({
        accountId, channel: "sms", action_name: actionName.trim(), message, from_number: senderNumber || undefined,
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

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-label="Send bulk SMS">
      <div className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-line bg-surface-1 shadow-2xl">
        <div className="flex items-center justify-between border-b border-line bg-surface-2 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-500/15 text-blue-400"><MessageSquare aria-hidden="true" className="h-5 w-5" /></div>
            <div><h2 className="text-base font-semibold text-ink">Send Bulk SMS</h2><p className="text-xs text-ink-3">Text {selectedContacts.length} selected contact{selectedContacts.length === 1 ? "" : "s"}</p></div>
          </div>
          <button type="button" onClick={onClose} disabled={sending} aria-label="Close" className="rounded-lg p-1.5 text-ink-3 hover:bg-surface-4 disabled:opacity-50"><X aria-hidden="true" className="h-4 w-4" /></button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-6">
          <RecipientSummary selected={selectedContacts.length} eligible={summary.eligible.length} counts={summary.counts} labels={SKIP_LABELS} channelLabel="SMS" />

          <div className="grid grid-cols-2 gap-3">
            <label className="text-xs font-semibold text-ink">Action name
              <input className={`${control} mt-1`} value={actionName} maxLength={100} placeholder="e.g. October promo" onChange={(e) => setActionName(e.target.value)} />
              <span className="mt-0.5 block text-[11px] font-normal text-ink-3">Shows in the Bulk Actions log.</span>
            </label>
            <label className="text-xs font-semibold text-ink">From phone number
              <select className={`${control} mt-1`} value={senderNumber} onChange={(e) => setSenderNumber(e.target.value)} disabled={!numbers.length}>
                {numbers.length === 0 && <option value="">No number available</option>}
                {numbers.map((n) => <option key={n.phone_number || n} value={n.phone_number || n}>{n.friendly_name && n.friendly_name !== n.phone_number ? `${n.friendly_name} (${n.phone_number})` : n.phone_number || n}</option>)}
              </select>
            </label>
          </div>
          {numbersError && <p className="flex items-center gap-1.5 text-xs text-amber-300"><AlertTriangle aria-hidden="true" className="h-3.5 w-3.5" /> {numbersError}</p>}

          <div>
            <div className="mb-1 flex items-center justify-between">
              <label htmlFor="bulk-sms-message" className="text-xs font-semibold text-ink">Message</label>
              <select aria-label="Insert a snippet" className="rounded-md border border-line bg-surface-1 px-2 py-1 text-xs" value={templateId} onChange={(e) => { const t = templates.find((x) => x.id === e.target.value); setTemplateId(e.target.value); if (t) setMessage(t.body || ""); }}>
                <option value="">Use a snippet…</option>
                {templates.map((t) => <option key={t.id} value={t.id}>{t.name || "Untitled"}</option>)}
              </select>
            </div>
            <textarea id="bulk-sms-message" ref={textareaRef} rows={5} className={`${control} resize-y`} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Hi {{first_name}}, …" />
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {MERGE_TAGS.map((t) => <button key={t.tag} type="button" onClick={() => insertTag(t.tag)} className="rounded-md border border-line bg-surface-2 px-2 py-0.5 text-[11px] hover:bg-surface-3">+ {t.label}</button>)}
              {triggerLinks.map((l) => <button key={l.id} type="button" onClick={() => insertTag(`trigger_link.${l.key}`)} className="flex items-center gap-1 rounded-md border border-blue-500/30 bg-blue-500/10 px-2 py-0.5 text-[11px] text-blue-300 hover:bg-blue-500/15"><Link2 aria-hidden="true" className="h-3 w-3" />{l.name}</button>)}
            </div>
            <p className={`mt-2 text-xs ${message.length > MAX_LEN ? "text-red-400" : "text-ink-3"}`} aria-live="polite">
              {seg.characters} character{seg.characters === 1 ? "" : "s"} · {seg.segments} message segment{seg.segments === 1 ? "" : "s"} ({seg.encoding}, {seg.perSegment} per segment)
              {seg.encoding === "Unicode" && " - an emoji or special character makes every segment hold fewer characters and costs more"}
              {summary.eligible.length > 0 && seg.segments > 0 && ` · about ${seg.segments * summary.eligible.length} segments in total (before merge tags are filled in)`}
            </p>
          </div>

          <div className="rounded-xl border border-line">
            <button type="button" onClick={() => setShowPreview((v) => !v)} className="flex w-full items-center justify-between px-3 py-2 text-xs font-semibold text-ink">
              <span>Preview for {`${sample.first_name || ""} ${sample.last_name || ""}`.trim() || sample.phone || "the first contact"}</span>
              {showPreview ? <EyeOff aria-hidden="true" className="h-3.5 w-3.5" /> : <Eye aria-hidden="true" className="h-3.5 w-3.5" />}
            </button>
            {showPreview && <p className="whitespace-pre-wrap break-words border-t border-line bg-blue-500/5 px-3 py-2.5 text-sm text-ink">{preview}</p>}
          </div>

          <BulkDeliveryOptions value={delivery} onChange={setDelivery} recipientCount={summary.eligible.length} disabled={sending} />
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-line bg-surface-2 px-6 py-3">
          <p className="min-w-0 truncate text-xs text-red-400">{problems[0] && message.trim() ? problems[0] : ""}</p>
          <div className="flex shrink-0 items-center gap-2">
            <button type="button" onClick={onClose} disabled={sending} className="rounded-lg px-3.5 py-2 text-sm font-medium text-ink hover:bg-surface-4 disabled:opacity-50">Cancel</button>
            <button type="button" onClick={handleSend} disabled={sending || problems.length > 0} className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-white hover:bg-[#3b76f6] disabled:opacity-50">
              {sending ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : <Send aria-hidden="true" className="h-4 w-4" />}
              {delivery.mode === "scheduled" ? "Schedule SMS" : delivery.mode === "drip" ? "Start drip" : "Send SMS"}{summary.eligible.length ? ` to ${summary.eligible.length}` : ""}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
