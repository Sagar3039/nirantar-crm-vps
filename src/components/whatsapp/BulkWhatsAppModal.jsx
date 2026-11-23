import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { collection, getDocs, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { startBulkMessage } from "@/lib/bulkMessagingApi";
import { useSubAccountTimeZone } from "@/lib/bulkActions";
import { MAX_SMS_LENGTH, buildBulkMessagePayload, previewText, summarizeRecipients, toCustomValues, validateBulkMessage } from "@/lib/bulkMessagingModel";
import { defaultScheduleForm } from "@/lib/bulkScheduleModel";
import { templateReady } from "@/lib/whatsappModel";
import BulkScheduleFields from "@/components/bulk/BulkScheduleFields";
import { ActionNameField, ConsentCheckbox, MessageToolbar, SelectedAvatars } from "@/components/bulk/BulkDialogParts";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import TemplatePicker from "./TemplatePicker";
import { useWhatsAppStatus, useWhatsAppTemplates } from "./useWhatsApp";

/**
 * Contacts → "Send WhatsApp" (bulk), the same dialog as Bulk SMS: action name, the message - on the WhatsApp Business
 * Platform (Meta) an approved template whose variables may hold merge tags, on Twilio a text with merge tags - the mode
 * (all at once, scheduled, drip) and the consent confirmation. The server runs it (bulkMessaging.js) and skips contacts
 * with WhatsApp Do Not Disturb, no / invalid or duplicate numbers.
 *   contacts (optional): the selected contact records, for the avatars and the preview.
 */
export default function BulkWhatsAppModal({ accountId, contactIds, contacts = null, onClose, onStarted, timeZone: knownTz = null }) {
  const { status, loading: statusLoading, error: statusError } = useWhatsAppStatus(accountId);
  const meta = status?.provider === "meta";
  const { templates, loading } = useWhatsAppTemplates(accountId, meta);
  const tz = useSubAccountTimeZone(accountId, knownTz);
  const [actionName, setActionName] = useState("");
  const [text, setText] = useState("");
  const [value, setValue] = useState({ template_id: "", values: {}, header_media_url: "" });
  const [schedule, setSchedule] = useState(defaultScheduleForm);
  const [consent, setConsent] = useState(false);
  const [customValues, setCustomValues] = useState([]);
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  const textRef = useRef(null);
  const selected = templates.find((t) => t.id === value.template_id);
  const list = useMemo(() => (Array.isArray(contacts) && contacts.length ? contacts : contactIds.map((id) => ({ id }))), [contacts, contactIds]);
  const known = Array.isArray(contacts) && contacts.length > 0;
  const summary = useMemo(() => (known ? summarizeRecipients("whatsapp", list) : null), [known, list]);

  useEffect(() => {
    if (!accountId) return undefined;
    let alive = true;
    getDocs(query(collection(db, "CustomValue"), where("sub_account_id", "==", accountId)))
      .then((s) => { if (alive) setCustomValues(toCustomValues(s.docs.map((d) => ({ id: d.id, ...d.data() })))); })
      .catch(() => {});
    return () => { alive = false; };
  }, [accountId]);

  const providerProblem = statusLoading ? "Loading WhatsApp settings…" : statusError ? String(statusError) : "";
  const problems = validateBulkMessage({
    channel: "whatsapp", actionName, message: text, waTemplate: meta ? value : null, waReady: meta && templateReady(selected, value.values, value.header_media_url),
    consent, schedule, tz, providerProblem, selectedCount: contactIds.length, eligibleCount: summary ? summary.eligible.length : contactIds.length,
  });
  const sample = summary?.eligible[0] || list[0] || {};

  const submit = async () => {
    setTried(true);
    if (problems.length) return toast.error(problems[0]);
    setBusy(true);
    try {
      const res = await startBulkMessage(buildBulkMessagePayload({
        accountId, channel: "whatsapp", actionName, message: text, consent, schedule, tz, contactIds,
        ...(meta ? { waTemplate: { template_id: value.template_id, values: value.values, header_media_url: value.header_media_url } } : {}),
      }));
      onStarted?.(res);
    } catch (e) {
      toast.error(e?.message || "Could not start the WhatsApp broadcast.");
      setBusy(false);
    }
  };

  const n = contactIds.length;
  return (
    <Dialog open onOpenChange={(v) => { if (!v && !busy) onClose(); }}>
      <DialogContent className="flex max-h-[92vh] max-w-2xl flex-col gap-0 p-0">
        <div className="px-6 pb-2 pt-5 pr-12">
          <DialogTitle className="text-[18px] font-semibold text-ink">Bulk WhatsApp</DialogTitle>
          <DialogDescription className="mt-1 text-[13px] text-ink-3">{meta ? "Send an approved template" : "Send a WhatsApp message"} to {n} selected contact{n === 1 ? "" : "s"}</DialogDescription>
        </div>
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-4">
          <SelectedAvatars contacts={list} title="Send WhatsApp to selected contacts" summary={summary ? { eligible: summary.eligible.length, skipped: summary.skipped.length, counts: summary.counts } : null} />
          <ActionNameField id="bulk-wa-name" value={actionName} onChange={setActionName} disabled={busy} />
          {statusLoading ? (
            <p className="text-[13px] text-ink-3">Loading WhatsApp settings…</p>
          ) : statusError ? (
            <p role="alert" className="text-[13px] text-red-300">{statusError}</p>
          ) : meta ? (
            <TemplatePicker accountId={accountId} templates={templates} loading={loading} value={value} onChange={setValue} idPrefix="wa-bulk" />
          ) : (
            <div className="space-y-1.5">
              <label htmlFor="bulk-whatsapp" className="block text-[12.5px] font-medium text-ink-2">WhatsApp Message<span aria-hidden="true" className="ml-0.5 text-red-400">*</span></label>
              <div className="overflow-hidden rounded-lg border border-line-2 bg-surface-1 focus-within:border-primary/70 focus-within:ring-2 focus-within:ring-primary/25">
                <textarea id="bulk-whatsapp" ref={textRef} rows={5} maxLength={MAX_SMS_LENGTH} value={text} onChange={(e) => setText(e.target.value)} placeholder="Type your message here" className="block w-full resize-y bg-transparent px-3 py-2.5 text-[13.5px] text-ink placeholder:text-ink-4 focus-visible:outline-none" />
                <MessageToolbar targetRef={textRef} value={text} onChange={setText} accountId={accountId} customValues={customValues} allowMedia={false} disabled={busy} />
              </div>
              <p className="text-[12px] text-ink-3">Twilio delivers free-form WhatsApp only to contacts who wrote to you in the last 24 hours.</p>
              {text.trim() && known && <p className="rounded-lg border border-line bg-surface-2 px-3 py-2 text-[13px] text-ink-2"><span className="text-ink-3">Preview for {`${sample.first_name || ""} ${sample.last_name || ""}`.trim() || sample.phone || "the first contact"}: </span>{previewText(text, sample, customValues)}</p>}
            </div>
          )}
          <BulkScheduleFields value={schedule} onChange={setSchedule} timeZone={tz} recipientCount={summary ? summary.eligible.length : n} disabled={busy} idPrefix="bulk-wa" />
          <ConsentCheckbox id="bulk-wa-consent" checked={consent} onChange={setConsent} disabled={busy} />
        </div>
        <div className="flex items-center gap-2 border-t border-line px-6 py-3">
          <p role="status" className="mr-auto min-w-0 truncate text-[12px] text-red-400">{tried ? problems[0] || "" : ""}</p>
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="button" onClick={submit} disabled={busy || problems.length > 0}>
            {busy && <Loader2 aria-hidden="true" className="animate-spin" />}
            {meta ? "Send Template" : "Send WhatsApp"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
