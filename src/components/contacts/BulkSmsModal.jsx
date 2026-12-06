import { useState, useEffect, useMemo, useRef } from "react";
import AiAssistMenu from "@/components/ai/AiAssistMenu";
import { useParams } from "react-router-dom";
import { Eye, EyeOff, Info, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { vpsList } from "@/lib/vpsRecords";
import { pgRequest } from "@/lib/contactsApi";
import { sendBulkTestSms, startBulkMessage, uploadBulkAttachment } from "@/lib/bulkMessagingApi";
import { useBulkPreview } from "@/components/bulk/useBulkPreview";
import { useSubAccountTimeZone } from "@/lib/bulkActions";
import {
  MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, OPT_OUT_FOOTER_TEXT, MAX_SERVER_RECIPIENTS, MAX_SMS_LENGTH, buildBulkMessagePayload, previewText, recipientSummary, smsSegments, startedMessage,
  summarizeRecipients, toCustomValues, validateBulkMessage,
} from "@/lib/bulkMessagingModel";
import { defaultScheduleForm } from "@/lib/bulkScheduleModel";
import BulkScheduleFields from "@/components/bulk/BulkScheduleFields";
import { ActionNameField, AttachFiles, ConsentCheckbox, MessageToolbar, SelectedAvatars } from "@/components/bulk/BulkDialogParts";
import MediaPicker from "@/components/marketing/MediaPicker";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/app/kit";
import DltAssist from "@/components/sms/DltAssist";
import { useSmsProvider } from "@/lib/smsProviderApi";
import { findTemplate } from "@/lib/smsDlt";
import { defaultSenderOf, senderLabel, senderOptions } from "@/lib/senderNumbers";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";

const LABEL = "block text-[12.5px] font-medium text-ink-2";

/**
 * Contacts → select → Send SMS: the GoHighLevel "Bulk SMS" dialog. Action name, from number (the sub-account's Twilio
 * numbers, or its DLT sender headers on MSG91), SMS template, the message with media / emoji / merge tags / trigger
 * links, files (max 5 MB each), a preview for the first contact, the mode (all at once, scheduled, drip - in the
 * sub-account's time zone) and the consent confirmation. The SERVER runs the job (closing this window is safe) and
 * skips Do Not Disturb, STOP opt-outs, invalid and duplicate numbers.
 *   selection: { contactIds, spec, total } (default: the selected contacts) - "Select all N" sends the list's filter and the server
 *   counts who can receive it (selectedContacts is then only what is on screen, for the preview); also a Test SMS.
 */
const pct = (v) => `${(Math.round((Number(v) || 0) * 1000) / 10).toLocaleString()}%`;

export default function BulkSmsModal({ open, onClose, selectedContacts = [], selection: given = null, accountId: propAccountId, onComplete, onViewActions, timeZone: knownTz = null }) {
  const { t } = useTranslation("contacts");
  const { accountId: urlAccountId } = useParams();
  const accountId = useMemo(() => propAccountId || urlAccountId || selectedContacts.find((c) => c?.sub_account_id)?.sub_account_id || localStorage.getItem("currentAccountId") || "", [propAccountId, urlAccountId, selectedContacts]);
  const tz = useSubAccountTimeZone(open ? accountId : null, knownTz);

  const [actionName, setActionName] = useState("");
  const [message, setMessage] = useState("");
  const [templates, setTemplates] = useState([]);
  const [triggerLinks, setTriggerLinks] = useState([]);
  const [customValues, setCustomValues] = useState([]);
  const [templateId, setTemplateId] = useState("");
  const [senderNumber, setSenderNumber] = useState("");
  const [senderHeader, setSenderHeader] = useState("");
  const [numbers, setNumbers] = useState([]);
  const [numbersError, setNumbersError] = useState("");
  const [attachments, setAttachments] = useState([]);
  const [uploading, setUploading] = useState(false);
  const [mediaOpen, setMediaOpen] = useState(false);
  const [schedule, setSchedule] = useState(defaultScheduleForm);
  const [consent, setConsent] = useState(false);
  const [showPreview, setShowPreview] = useState(true);
  const [sending, setSending] = useState(false);
  const [tried, setTried] = useState(false);
  const [testTo, setTestTo] = useState("");
  const [testing, setTesting] = useState(false);
  // "Reply STOP to opt out." (server smsHygiene.js): first text to a contact by default, like GHL; MSG91 / DLT texts never
  const [optOutFooter, setOptOutFooter] = useState("first");
  const textareaRef = useRef(null);
  const fileRef = useRef(null);

  const local = useMemo(() => summarizeRecipients("sms", selectedContacts), [selectedContacts]);
  // VPS only: the server counts who can receive it and names what the sub-account is missing
  const selection = useMemo(() => given || { contactIds: selectedContacts.map((c) => c.id), spec: null, total: selectedContacts.length }, [given, selectedContacts]);
  const { preview: serverView, loading: checking } = useBulkPreview({ open, accountId, channel: "sms", selection });
  const summary = recipientSummary(local, serverView, selection);
  const stopRate = serverView?.stop_rate || null;
  const selectedCount = selection.total;
  const seg = useMemo(() => smsSegments(message), [message]);
  // India DLT: sub-accounts that send SMS through MSG91 need no Twilio number, but the text must fit an approved template.
  const sms = useSmsProvider(open ? accountId : null);
  const headers = sms.dlt?.headers || [];
  const dltCheck = useMemo(() => (sms.isMsg91 && message.trim() ? findTemplate(message, sms.templates, { draft: true }) : null), [sms.isMsg91, sms.templates, message]);
  const dltProblem = (() => {
    if (!dltCheck) return "";
    if (!dltCheck.ok) return dltCheck.message;
    if (!dltCheck.template.msg91_template_id) return "The matching DLT template is not linked to an MSG91 template yet.";
    const own = dltCheck.template.headers || [];
    if (senderHeader && own.length && !own.includes(senderHeader)) return `This text matches DLT template "${dltCheck.template.name || dltCheck.template.template_id}", which is sent from ${own.join(", ")}, not ${senderHeader}.`;
    return "";
  })();

  useEffect(() => {
    if (!open) return undefined;
    setActionName(""); setMessage(""); setTemplateId(""); setAttachments([]); setSchedule(defaultScheduleForm()); setConsent(false); setSending(false); setTried(false);
    let alive = true;
    if (accountId) {
      pgRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}/phone/numbers`)
        .then((res) => {
          if (!alive) return;
          // Only the numbers assigned to this sub-account (Settings → Phone System), default first: never every
          // number of a Twilio account shared with other sub-accounts (the server refuses those too).
          const d = res || {};
          const list = senderOptions(d);
          setNumbers(list);
          setSenderNumber(defaultSenderOf(d, list));
          setNumbersError(list.length ? "" : "No phone number is assigned to this sub-account yet (Settings → Phone System).");
        })
        .catch(() => { if (alive) setNumbersError("Could not load your phone numbers. Twilio may not be set up."); });
      // Firestore, or the VPS API for a sub-account on the VPS (src/lib/accountDocs.js)
      const scoped = (c) => vpsList(accountId, c).catch(() => []);
      Promise.all([scoped("Snippet"), scoped("SmsTemplate"), scoped("TriggerLink"), scoped("CustomValue")]).then(([snips, smsT, links, values]) => {
        if (!alive) return;
        const map = new Map();
        smsT.filter((t) => !t.migrated_to_snippet).forEach((t) => map.set(t.id, t));
        snips.filter((s) => s.type !== "email").forEach((t) => map.set(t.id, t));
        setTemplates(Array.from(map.values()).sort((a, b) => (a.name || "").localeCompare(b.name || "")));
        setTriggerLinks(links);
        setCustomValues(toCustomValues(values));
      });
    }
    return () => { alive = false; };
  }, [open, accountId]);

  useEffect(() => { if (sms.isMsg91 && !senderHeader && headers.length) setSenderHeader(headers[0]); }, [sms.isMsg91, headers, senderHeader]);

  const addFiles = async (fileList) => {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    if (attachments.length + files.length > MAX_ATTACHMENTS) return toast.error(t("bulk.message.attach_max", { max: MAX_ATTACHMENTS }));
    const big = files.find((f) => f.size > MAX_ATTACHMENT_BYTES);
    if (big) return toast.error(t("bulk.message.too_large", { name: big.name }));
    setUploading(true);
    try {
      const done = [];
      for (const f of files) done.push(await uploadBulkAttachment(accountId, f));
      setAttachments((a) => [...a, ...done]);
    } catch (err) {
      toast.error(err?.message || t("bulk.message.upload_failed"));
    } finally {
      setUploading(false);
    }
  };

  const sample = local.eligible[0] || selectedContacts[0] || {};
  const preview = previewText(message, sample, customValues) || t("bulk.message.empty_preview");
  // the server's word on what this sub-account is missing (a brand-new one: "No SMS number assigned ...") wins
  const providerProblem = sms.isMsg91 ? (dltProblem || (attachments.length ? t("bulk.sms.msg91_text_only") : "")) : (serverView?.problem || numbersError);
  const problems = validateBulkMessage({
    channel: "sms", actionName, message, attachments, consent, schedule, tz, providerProblem,
    selectedCount, eligibleCount: checking ? undefined : summary.eligible, maxRecipients: MAX_SERVER_RECIPIENTS,
  });

  const sendTest = async () => {
    if (!message.trim()) return toast.error(t("bulk.message.write_first"));
    if (!testTo.trim()) return toast.error(t("bulk.sms.test_to_needed"));
    setTesting(true);
    try {
      const res = await sendBulkTestSms({ accountId, to: testTo.trim(), message, opt_out_footer: optOutFooter, from_number: !sms.isMsg91 ? senderNumber : "", contactId: sample.id || null, attachments: attachments.map((a) => (a.media_id ? { media_id: a.media_id } : { path: a.path, url: a.url, name: a.name, content_type: a.content_type, size: a.size })) });
      toast.success(t("bulk.sms.test_sent", { to: res.to }));
    } catch (err) {
      toast.error(err?.message || t("bulk.sms.test_failed"));
    } finally {
      setTesting(false);
    }
  };

  const handleSend = async () => {
    setTried(true);
    if (problems.length) return toast.error(problems[0]);
    setSending(true);
    try {
      const res = await startBulkMessage(buildBulkMessagePayload({
        accountId, channel: "sms", actionName, message, consent, schedule, tz, templateId, attachments,
        fromNumber: !sms.isMsg91 ? senderNumber : "", senderHeader: sms.isMsg91 ? senderHeader : "",
        optOutFooter: sms.isMsg91 ? "" : optOutFooter,
        contactIds: selection.contactIds, spec: selection.spec || null,
      }));
      toast.success(startedMessage(res, "SMS"), { duration: 8000, ...(onViewActions ? { action: { label: t("bulk.message.view"), onClick: onViewActions } } : {}) });
      onComplete?.(res);
      onClose();
    } catch (err) {
      console.error("Bulk SMS failed to start:", err);
      toast.error(err?.message || t("bulk.sms.start_failed"));
      setSending(false);
    }
  };

  const close = () => { if (!sending) onClose(); };

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) close(); }}>
      <DialogContent className="flex max-h-[92vh] max-w-2xl flex-col gap-0 p-0">
        <div className="px-6 pb-2 pt-5 pr-12">
          <DialogTitle className="text-[18px] font-semibold text-ink">{t("bulk.sms.title")}</DialogTitle>
          <DialogDescription className="mt-1 text-[13px] text-ink-3">{t("bulk.message.subtitle")}</DialogDescription>
        </div>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-4">
          <SelectedAvatars contacts={selectedContacts} total={selectedCount} title={t("bulk.sms.selected_title")} summary={summary} />
          {checking && <p className="text-[12px] text-ink-3">{t("bulk.message.checking")}</p>}

          <ActionNameField id="bulk-sms-name" value={actionName} onChange={setActionName} disabled={sending} />

          <div className="space-y-1.5">
            <label htmlFor="bulk-sms-from" className={cn(LABEL, "flex items-center gap-1.5")}>
              {t("bulk.sms.from")}
              <span title={sms.isMsg91 ? t("bulk.sms.from_hint_msg91") : t("bulk.sms.from_hint")} className="text-ink-3">
                <Info aria-hidden="true" className="h-3.5 w-3.5" />
                <span className="sr-only">{sms.isMsg91 ? t("bulk.sms.from_sr_msg91") : t("bulk.sms.from_sr")}</span>
              </span>
            </label>
            {sms.isMsg91 ? (
              <NativeSelect id="bulk-sms-from" value={senderHeader} onChange={(e) => setSenderHeader(e.target.value)} disabled={!headers.length}>
                {headers.length === 0 && <option value="">{t("bulk.sms.no_header")}</option>}
                {headers.map((h) => <option key={h} value={h}>{t("bulk.sms.header_option", { header: h })}</option>)}
              </NativeSelect>
            ) : (
              <NativeSelect id="bulk-sms-from" value={senderNumber} onChange={(e) => setSenderNumber(e.target.value)} disabled={!numbers.length}>
                {numbers.length === 0 && <option value="">{t("bulk.sms.no_number")}</option>}
                {numbers.map((n) => <option key={n.phone_number} value={n.phone_number}>{senderLabel(n)}</option>)}
              </NativeSelect>
            )}
            {(serverView?.problem || numbersError) && !sms.isMsg91 && <p role="alert" className="text-[12px] text-amber-300">{serverView?.problem || numbersError}</p>}
          </div>

          <div className="space-y-1.5">
            <label htmlFor="bulk-sms-template" className={LABEL}>{t("bulk.sms.template")}</label>
            <NativeSelect id="bulk-sms-template" value={templateId} onChange={(e) => { const tpl = templates.find((x) => x.id === e.target.value); setTemplateId(e.target.value); if (tpl) setMessage(tpl.body || tpl.content || ""); }}>
              <option value="">{templates.length ? t("bulk.message.choose_template") : t("bulk.sms.no_templates")}</option>
              {templates.map((tpl) => <option key={tpl.id} value={tpl.id}>{tpl.name || t("bulk.message.untitled")}</option>)}
            </NativeSelect>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="bulk-sms-message" className={LABEL}>{t("bulk.sms.message")}<span aria-hidden="true" className="ml-0.5 text-red-400">*</span></label>
              <AiAssistMenu accountId={accountId} value={message} onChange={setMessage} surface="bulk_sms" channel="sms" label="AI" />
            </div>
            <div className="overflow-hidden rounded-lg border border-line-2 bg-surface-1 focus-within:border-primary/70 focus-within:ring-2 focus-within:ring-primary/25">
              <textarea
                id="bulk-sms-message" ref={textareaRef} rows={7} aria-describedby="bulk-sms-count" aria-invalid={message.length > MAX_SMS_LENGTH || undefined}
                className="block w-full resize-y bg-transparent px-3 py-2.5 text-[13.5px] text-ink placeholder:text-ink-4 focus-visible:outline-none"
                value={message} onChange={(e) => setMessage(e.target.value)} placeholder={t("bulk.message.placeholder")}
              />
              <MessageToolbar
                targetRef={textareaRef} value={message} onChange={setMessage} accountId={accountId} customValues={customValues} triggerLinks={triggerLinks}
                onPickMedia={() => setMediaOpen(true)} onAttach={() => fileRef.current?.click()} allowMedia={!sms.isMsg91} disabled={sending}
              />
            </div>
            <p id="bulk-sms-count" className={cn("text-[12px] tabular-nums", message.length > MAX_SMS_LENGTH ? "text-red-400" : "text-ink-3")} aria-live="polite">
              {t("bulk.sms.counter", { characters: t("bulk.sms.n_characters", { count: seg.characters }), segments: t("bulk.sms.n_segments", { count: seg.segments }), encoding: seg.encoding, perSegment: seg.perSegment })}
              {summary.eligible > 0 && seg.segments > 0 && t("bulk.sms.total_segments", { n: formatNumber(seg.segments * summary.eligible) })}
            </p>
            <DltAssist accountId={accountId} text={message} onUseTemplate={(v) => { setTemplateId(""); setMessage(v); }} />
          </div>

          {!sms.isMsg91 && (
            <div className="space-y-1.5">
              <label htmlFor="bulk-sms-footer" className={LABEL}>{t("bulk.sms.footer_label")}</label>
              <NativeSelect id="bulk-sms-footer" value={optOutFooter} onChange={(e) => setOptOutFooter(e.target.value)} disabled={sending}>
                <option value="first">{t("bulk.sms.footer_first")}</option>
                <option value="always">{t("bulk.sms.footer_always")}</option>
                <option value="off">{t("bulk.sms.footer_off")}</option>
              </NativeSelect>
              <p className="text-[11.5px] text-ink-3">{t("bulk.sms.footer_hint", { text: serverView?.opt_out_footer_text || OPT_OUT_FOOTER_TEXT })}</p>
            </div>
          )}

          {stopRate?.high && (
            <div role="alert" data-testid="bulk-sms-stop-rate" className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-[12.5px] text-ink-2">
              <p className="font-medium text-ink">{t("bulk.sms.stop_rate_title", { rate: pct(stopRate.rate), limit: pct(stopRate.warn_at) })}</p>
              <p className="mt-0.5">{t("bulk.sms.stop_rate_body", { stops: formatNumber(stopRate.stops), delivered: formatNumber(stopRate.delivered) })}</p>
            </div>
          )}

          {!sms.isMsg91 && (
            <div>
              <input ref={fileRef} type="file" multiple className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} />
              <AttachFiles files={attachments} onFiles={addFiles} uploading={uploading} disabled={sending} onRemove={(i) => setAttachments((a) => a.filter((_, k) => k !== i))} />
            </div>
          )}

          <div className="overflow-hidden rounded-lg border border-line">
            <button type="button" aria-expanded={showPreview} onClick={() => setShowPreview((v) => !v)} className="flex w-full items-center justify-between px-3.5 py-2 text-left text-[12.5px] font-medium text-ink-2 transition-colors hover:bg-surface-2">
              <span>{t("bulk.message.preview_for", { name: `${sample.first_name || ""} ${sample.last_name || ""}`.trim() || sample.phone || t("bulk.message.first_contact") })}</span>
              {showPreview ? <EyeOff aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" /> : <Eye aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />}
            </button>
            {showPreview && <p data-testid="bulk-sms-preview" className="whitespace-pre-wrap break-words border-t border-line bg-surface-2 px-3.5 py-2.5 text-[13.5px] text-ink-2">{preview}</p>}
          </div>

          {accountId && (
            <div className="space-y-1.5">
              <label htmlFor="bulk-sms-test" className={LABEL}>{t("bulk.sms.test_label")}</label>
              <div className="flex gap-2">
                <input id="bulk-sms-test" type="tel" value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="+91 98765 43210" className="h-9 min-w-0 flex-1 rounded-lg border border-line-2 bg-surface-1 px-3 text-[13px] text-ink placeholder:text-ink-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25" />
                <Button type="button" variant="outline" onClick={sendTest} disabled={testing || sending || !message.trim() || !testTo.trim()} className="shrink-0">
                  {testing && <Loader2 aria-hidden="true" className="animate-spin" />}
                  {t("bulk.message.send_test")}
                </Button>
              </div>
              <p className="text-[11.5px] text-ink-3">{t("bulk.message.test_note", { name: `${sample.first_name || ""} ${sample.last_name || ""}`.trim() || t("bulk.message.first_contact") })}</p>
            </div>
          )}

          <BulkScheduleFields value={schedule} onChange={setSchedule} timeZone={tz} recipientCount={summary.eligible} disabled={sending} idPrefix="bulk-sms" />

          <ConsentCheckbox id="bulk-sms-consent" checked={consent} onChange={setConsent} disabled={sending} />
        </div>

        <div className="flex items-center gap-2 border-t border-line px-6 py-3">
          <p role="status" className="mr-auto min-w-0 truncate text-[12px] text-red-400">{tried || (message.trim() && actionName.trim()) ? problems[0] || "" : ""}</p>
          <Button type="button" variant="outline" onClick={close} disabled={sending} className="shrink-0">{t("common:actions.cancel")}</Button>
          <Button type="button" onClick={handleSend} disabled={sending || uploading || problems.length > 0} className="shrink-0">
            {sending && <Loader2 aria-hidden="true" className="animate-spin" />}
            {t("bulk.sms.send")}
          </Button>
        </div>
      </DialogContent>
      <MediaPicker
        open={mediaOpen} onOpenChange={setMediaOpen} accountId={accountId} accept="any"
        onSelect={(f) => {
          if (attachments.length >= MAX_ATTACHMENTS) return toast.error(t("bulk.message.attach_max", { max: MAX_ATTACHMENTS }));
          if (Number(f.size) > MAX_ATTACHMENT_BYTES) return toast.error(t("bulk.message.too_large", { name: f.name }));
          setAttachments((a) => [...a, { media_id: f.id, url: f.url, name: f.name, content_type: f.content_type, size: f.size }]);
        }}
      />
    </Dialog>
  );
}
