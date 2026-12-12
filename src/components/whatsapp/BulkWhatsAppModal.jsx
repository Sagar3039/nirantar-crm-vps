import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { vpsList } from "@/lib/vpsRecords";
import { startBulkMessage } from "@/lib/bulkMessagingApi";
import { useSubAccountTimeZone } from "@/lib/bulkActions";
import { MAX_SERVER_RECIPIENTS, MAX_SMS_LENGTH, buildBulkMessagePayload, previewText, recipientSummary, summarizeRecipients, toCustomValues, validateBulkMessage } from "@/lib/bulkMessagingModel";
import { useBulkPreview } from "@/components/bulk/useBulkPreview";
import { defaultScheduleForm } from "@/lib/bulkScheduleModel";
import { templateReady } from "@/lib/whatsappModel";
import BulkScheduleFields from "@/components/bulk/BulkScheduleFields";
import { ActionNameField, ConsentCheckbox, MessageToolbar, SelectedAvatars } from "@/components/bulk/BulkDialogParts";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { SkeletonForm } from "@/components/ui/skeleton";
import TemplatePicker from "./TemplatePicker";
import { useTranslation } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";
import { useWhatsAppStatus, useWhatsAppTemplates } from "./useWhatsApp";

/**
 * Contacts → "Send WhatsApp" (bulk), the same dialog as Bulk SMS: action name, the message - on the WhatsApp Business
 * Platform (Meta) an approved template whose variables may hold merge tags, on Twilio a text with merge tags - the mode
 * (all at once, scheduled, drip) and the consent confirmation. The server runs it (bulkMessaging.js) and skips contacts
 * with WhatsApp Do Not Disturb, no / invalid or duplicate numbers.
 *   contacts (optional): the selected contact records, for the avatars and the preview.
 */
export default function BulkWhatsAppModal({ accountId, contactIds, contacts = null, selection: given = null, onClose, onStarted, timeZone: knownTz = null }) {
  const { t } = useTranslation("whatsapp");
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
  const selected = templates.find((tpl) => tpl.id === value.template_id);
  const list = useMemo(() => (Array.isArray(contacts) && contacts.length ? contacts : contactIds.map((id) => ({ id }))), [contacts, contactIds]);
  const known = Array.isArray(contacts) && contacts.length > 0;
  const selection = useMemo(() => given || { contactIds, spec: null, total: contactIds.length }, [given, contactIds]);
  const localSummary = useMemo(() => (known ? summarizeRecipients("whatsapp", list) : null), [known, list]);
  // VPS: the server counts a selection the dialog does not hold ("Select all N") and names a missing WhatsApp sender
  const { preview: serverView, loading: checking } = useBulkPreview({ accountId, channel: "whatsapp", selection });
  const summary = serverView || localSummary ? recipientSummary(localSummary || { eligible: [], skipped: [], counts: {} }, serverView, selection) : null;

  useEffect(() => {
    if (!accountId) return undefined;
    let alive = true;
    // Firestore, or the VPS API for a sub-account on the VPS (src/lib/accountDocs.js)
    vpsList(accountId, "CustomValue")
      .then((list) => { if (alive) setCustomValues(toCustomValues(list)); })
      .catch(() => {});
    return () => { alive = false; };
  }, [accountId]);

  const providerProblem = statusLoading ? "Loading WhatsApp settings…" : statusError ? String(statusError) : (!meta && serverView?.problem) || "";
  const problems = validateBulkMessage({
    channel: "whatsapp", actionName, message: text, waTemplate: meta ? value : null, waReady: meta && templateReady(selected, value.values, value.header_media_url),
    consent, schedule, tz, providerProblem, selectedCount: selection.total, eligibleCount: checking ? undefined : summary ? summary.eligible : contactIds.length,
    maxRecipients: MAX_SERVER_RECIPIENTS,
  });
  const sample = localSummary?.eligible[0] || list[0] || {};

  const submit = async () => {
    setTried(true);
    if (problems.length) return toast.error(problems[0]);
    setBusy(true);
    try {
      const res = await startBulkMessage(buildBulkMessagePayload({
        accountId, channel: "whatsapp", actionName, message: text, consent, schedule, tz, contactIds: selection.contactIds, spec: selection.spec || null,
        ...(meta ? { waTemplate: { template_id: value.template_id, values: value.values, header_media_url: value.header_media_url } } : {}),
      }));
      onStarted?.(res);
    } catch (e) {
      toast.error(e?.message || t("bulk.startFailed"));
      setBusy(false);
    }
  };

  const n = selection.total;
  return (
    <Dialog open onOpenChange={(v) => { if (!v && !busy) onClose(); }}>
      <DialogContent className="flex max-h-[92vh] max-w-2xl flex-col gap-0 p-0">
        <div className="px-6 pb-2 pt-5 pr-12">
          <DialogTitle className="text-[18px] font-semibold text-ink">{t("bulk.title")}</DialogTitle>
          <DialogDescription className="mt-1 text-[13px] text-ink-3">{t(meta ? "bulk.subtitleTemplate" : "bulk.subtitleMessage", { count: n, n: formatNumber(n) })}</DialogDescription>
        </div>
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-4">
          <SelectedAvatars contacts={list} total={n} title={t("bulk.avatarsTitle")} summary={summary} />
          {checking && <p className="text-[12px] text-ink-3">{t("bulk.checking")}</p>}
          <ActionNameField id="bulk-wa-name" value={actionName} onChange={setActionName} disabled={busy} />
          {statusLoading ? (
            <SkeletonForm fields={1} button={false} label={t("bulk.loadingSettings")} />
          ) : statusError ? (
            <p role="alert" className="text-[13px] text-red-300">{statusError}</p>
          ) : meta ? (
            <TemplatePicker accountId={accountId} templates={templates} loading={loading} value={value} onChange={setValue} idPrefix="wa-bulk" />
          ) : (
            <div className="space-y-1.5">
              <label htmlFor="bulk-whatsapp" className="block text-[12.5px] font-medium text-ink-2">{t("bulk.message")}<span aria-hidden="true" className="ml-0.5 text-red-400">*</span></label>
              <div className="overflow-hidden rounded-lg border border-line-2 bg-surface-1 focus-within:border-primary/70 focus-within:ring-2 focus-within:ring-primary/25">
                <textarea id="bulk-whatsapp" ref={textRef} rows={5} maxLength={MAX_SMS_LENGTH} value={text} onChange={(e) => setText(e.target.value)} placeholder={t("bulk.placeholder")} className="block w-full resize-y bg-transparent px-3 py-2.5 text-[13.5px] text-ink placeholder:text-ink-4 focus-visible:outline-none" />
                <MessageToolbar targetRef={textRef} value={text} onChange={setText} accountId={accountId} customValues={customValues} allowMedia={false} disabled={busy} />
              </div>
              <p className="text-[12px] text-ink-3">{t("bulk.twilioHint")}</p>
              {text.trim() && known && <p className="rounded-lg border border-line bg-surface-2 px-3 py-2 text-[13px] text-ink-2"><span className="text-ink-3">{t("bulk.previewFor", { name: `${sample.first_name || ""} ${sample.last_name || ""}`.trim() || sample.phone || t("bulk.firstContact") })} </span>{previewText(text, sample, customValues)}</p>}
            </div>
          )}
          <BulkScheduleFields value={schedule} onChange={setSchedule} timeZone={tz} recipientCount={summary ? summary.eligible : n} disabled={busy} idPrefix="bulk-wa" />
          <ConsentCheckbox id="bulk-wa-consent" checked={consent} onChange={setConsent} disabled={busy} />
        </div>
        <div className="flex items-center gap-2 border-t border-line px-6 py-3">
          <p role="status" className="mr-auto min-w-0 truncate text-[12px] text-red-400">{tried ? problems[0] || "" : ""}</p>
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>{t("common:actions.cancel")}</Button>
          <Button type="button" onClick={submit} disabled={busy || problems.length > 0}>
            {busy && <Loader2 aria-hidden="true" className="animate-spin" />}
            {meta ? t("bulk.sendTemplate") : t("bulk.send")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
