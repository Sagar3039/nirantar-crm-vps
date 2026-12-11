import { useState, useEffect, useMemo, useRef } from "react";
import AiAssistMenu from "@/components/ai/AiAssistMenu";
import { Eye, EyeOff, FolderOpen, Loader2, Paperclip, Send, ShieldCheck, Upload, X } from "lucide-react";
import { toast } from "sonner";
import { emailSummary } from "@/lib/emailModel";
import { sendBulkTestEmail, startBulkMessage } from "@/lib/bulkMessagingApi";
import { pgListEmailTemplates } from "@/lib/marketingApi";
import { useSubAccountTimeZone } from "@/lib/bulkActions";
import { MAX_SERVER_RECIPIENTS, buildBulkMessagePayload, previewText, recipientSummary, startedMessage, summarizeRecipients, toCustomValues, validateBulkMessage } from "@/lib/bulkMessagingModel";
import { vpsList } from "@/lib/vpsRecords";
import { appsRequest } from "@/lib/appsApi";

// Bulk email goes out through the sub-account's SES sender on the VPS; connected Gmail / Outlook mailboxes are not a
// bulk sender there, so the dialog has none to offer.
const NO_MAILBOXES = Object.freeze({ connections: [], loading: false, selectedProvider: null, selectedMailbox: null, setSelectedProvider: () => {} });
import { useBulkPreview } from "@/components/bulk/useBulkPreview";
import {
  LARGE_EMAIL_IMAGE_BYTES, MAX_EMAIL_ATTACHMENTS, attachmentLimitText, attachmentProblems, canAttach, emailImageHtml, emailImageProblem, toAttachment,
} from "@/lib/emailAttachmentModel";
import { defaultScheduleForm } from "@/lib/bulkScheduleModel";
import { formatBytes } from "@/lib/conversationMessaging";
import BulkScheduleFields from "@/components/bulk/BulkScheduleFields";
import { ActionNameField, ConsentCheckbox, MessageToolbar, SelectedAvatars } from "@/components/bulk/BulkDialogParts";
import MediaPicker from "@/components/marketing/MediaPicker";
import { uploadToMediaStorage } from "@/components/marketing/media/uploadToLibrary";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { SkeletonInline } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, NativeSelect } from "@/components/app/kit";
import { useTranslation } from "@/i18n/react";
import { cn } from "@/lib/utils";

const LABEL = "block text-[12.5px] font-medium text-ink-2";
const looksLikeHtml = (s) => /<\/?(?:p|div|br|a|b|i|u|strong|em|ul|ol|li|table|tr|td|span|h[1-6]|img|html|body)\b[^>]*>/i.test(s || "");
/** An Email Template's editor: block-builder ones say html, typed ones text; older ones are guessed from the body. */
const templateFormat = (t) => (t.body_format === "html" ? "html" : t.body_format === "text" ? "plain" : looksLikeHtml(t.body || t.html) ? "html" : "plain");

/**
 * Contacts → select → Send Email: the same dialog as Bulk SMS for email - action name, from (the connected Gmail /
 * Outlook mailbox or the workspace's sender) and from name, an email template, subject, preview text, the body as HTML
 * or plain text with merge tags and pictures from Media Storage, files attached from Media Storage (or uploaded from the
 * computer into Media Storage), a preview for the first contact, the mode (all at once, scheduled, drip) and the consent
 * confirmation. Every email gets an unsubscribe link and open / click tracking; unsubscribed or email-DND contacts are
 * skipped. The server runs it. Attachment rules: src/lib/emailAttachmentModel.js (what AWS SES / Outlook accept).
 */
export default function BulkEmailModal({ open, onClose, selectedContacts = [], selection: given = null, accountId, onComplete, onViewActions, timeZone: knownTz = null }) {
  const { t } = useTranslation("contacts");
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
  const [attachments, setAttachments] = useState([]);
  const [picker, setPicker] = useState(null); // null | "image" (into the body) | "attach"
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [schedule, setSchedule] = useState(defaultScheduleForm);
  const [consent, setConsent] = useState(false);
  const [showPreview, setShowPreview] = useState(true);
  const [sending, setSending] = useState(false);
  const [testing, setTesting] = useState(false);
  const [tried, setTried] = useState(false);
  // A sub-account on the VPS sends through its SES sender (Gmail / Outlook sending is not on the VPS yet).
  const mailboxes = NO_MAILBOXES;
  const bodyRef = useRef(null);
  const uploadRef = useRef(null);

  const local = useMemo(() => summarizeRecipients("email", selectedContacts), [selectedContacts]);
  // VPS: "Select all N" (and any selection the dialog does not hold) is counted by the server (useBulkPreview)
  const selection = useMemo(() => given || { contactIds: selectedContacts.map((c) => c.id), spec: null, total: selectedContacts.length }, [given, selectedContacts]);
  const { preview: serverView, loading: checking } = useBulkPreview({ open, accountId, channel: "email", selection });
  const summary = recipientSummary(local, serverView, selection);
  const selectedCount = selection.total;

  useEffect(() => {
    if (!open || !accountId) return undefined;
    setActionName(""); setSubject(""); setPreviewLine(""); setFromName(""); setBody(""); setFormat("html"); setTemplateId("");
    setAttachments([]); setPicker(null); setUploading(false);
    setSchedule(defaultScheduleForm()); setConsent(false); setSending(false); setTried(false);
    let alive = true;
    // Firestore, or the VPS API for a sub-account on the VPS (src/lib/accountDocs.js)
    // the sub-account's sender (VPS: server/src/email/identities.js getEmailStatus)
    appsRequest("POST", "/v1/callables/getEmailStatus", { subAccountId: accountId }).then((s) => alive && setEmailStatus(s)).catch(() => {});
    const scoped = (c) => vpsList(accountId, c).catch(() => []);
    const templatesOf = pgListEmailTemplates(accountId).catch(() => []);
    Promise.all([templatesOf, scoped("TriggerLink"), scoped("CustomValue")]).then(([t, links, values]) => {
      if (!alive) return;
      setTemplates(t.sort((a, b) => (a.name || "").localeCompare(b.name || "")));
      setTriggerLinks(links);
      setCustomValues(toCustomValues(values));
    });
    return () => { alive = false; };
  }, [open, accountId]);

  const sample = local.eligible[0] || selectedContacts[0] || {};
  const renderedSubject = previewText(subject, sample, customValues) || "(no subject)";
  const renderedBody = previewText(body, sample, customValues);
  const hasMailbox = mailboxes.connections.length > 0;
  // Which mailbox carries it decides the attachment limit (Outlook: 3 MB); null = the workspace's email account.
  const mailboxProvider = hasMailbox ? mailboxes.selectedProvider || mailboxes.connections[0].provider : null;
  const mail = emailSummary(emailStatus);
  const senderLine = hasMailbox ? `${mailboxes.selectedMailbox?.email || mailboxes.connections[0].email}` : mail.sender;
  const providerProblem = serverView?.problem || (!mailboxes.loading && !hasMailbox && mail.known && !mail.ready ? t("bulk.email.sender_problem", { detail: mail.detail }) : "");

  const problems = validateBulkMessage({
    channel: "email", actionName, subject, body, consent, schedule, tz, providerProblem, attachments, mailboxProvider,
    selectedCount, eligibleCount: checking ? undefined : summary.eligible, maxRecipients: MAX_SERVER_RECIPIENTS,
  });

  const payload = () => buildBulkMessagePayload({
    accountId, channel: "email", actionName, subject, body, format, previewText: previewLine, fromName, templateId, consent, schedule, tz, attachments,
    mailboxProvider: hasMailbox ? mailboxes.selectedProvider : null,
    contactIds: selection.contactIds, spec: selection.spec || null,
  });

  /** Puts text in the email where the cursor was (the picker took the focus, the textarea kept its selection). */
  const insertAtCursor = (text) => {
    const el = bodyRef.current;
    const start = el && typeof el.selectionStart === "number" ? el.selectionStart : body.length;
    const end = el && typeof el.selectionEnd === "number" ? el.selectionEnd : body.length;
    setBody((cur) => `${cur.slice(0, start)}${text}${cur.slice(end)}`);
    if (el) requestAnimationFrame(() => { try { el.focus(); el.setSelectionRange(start + text.length, start + text.length); } catch { /* gone */ } });
  };

  const openImagePicker = () => {
    if (format !== "html") return toast.info(t("bulk.email.pictures_need_html"));
    setPicker("image");
  };

  const insertImage = (file) => {
    const why = emailImageProblem(file);
    if (why) return toast.error(why);
    if (Number(file.size) > LARGE_EMAIL_IMAGE_BYTES) toast.warning(t("bulk.email.large_picture", { name: file.name, size: formatBytes(file.size) }));
    insertAtCursor(emailImageHtml(file));
  };

  /** Media Storage files picked to attach: each one is checked against what is attached already. */
  const attachPicked = (picked) => {
    let list = attachments;
    for (const f of [].concat(picked || [])) {
      const why = canAttach(f, list, mailboxProvider);
      if (why) { toast.error(why); continue; }
      list = [...list, toAttachment(f)];
    }
    setAttachments(list);
  };

  /** Files from the computer: checked first, saved in Media Storage, then attached. */
  const uploadFiles = async (fileList) => {
    const files = Array.from(fileList || []);
    if (!files.length || sending) return;
    const accepted = [];
    for (const f of files) {
      const why = canAttach(f, [...attachments, ...accepted.map((a) => ({ name: a.name, size: a.size }))], mailboxProvider);
      if (why) toast.error(why);
      else accepted.push(f);
    }
    if (!accepted.length) return;
    setUploading(true);
    try {
      const { created, errors } = await uploadToMediaStorage(accountId, accepted);
      errors.forEach((e) => toast.error(e));
      if (created.length) {
        setAttachments((a) => [...a, ...created.map(toAttachment)]);
        toast.success(created.length === 1 ? t("bulk.email.saved_named", { name: created[0].name }) : t("bulk.email.saved_files", { n: created.length }));
      }
    } catch (err) {
      toast.error(err?.message || t("bulk.message.upload_failed"));
    } finally {
      setUploading(false);
    }
  };

  const handleTest = async () => {
    if (!subject.trim() || !body.trim()) return toast.error(t("bulk.email.need_subject_body"));
    const fileProblem = attachmentProblems(attachments, mailboxProvider)[0];
    if (fileProblem) return toast.error(fileProblem);
    setTesting(true);
    try {
      const p = payload();
      const res = await sendBulkTestEmail({
        accountId, subject: p.subject, body: p.body, format: p.format, preview_text: p.preview_text, from_name: p.from_name,
        ...(p.mailbox_provider ? { mailbox_provider: p.mailbox_provider } : {}), ...(p.attachments ? { attachments: p.attachments } : {}),
      });
      toast.success(t("bulk.email.test_sent", { to: res.to }));
    } catch (err) {
      toast.error(err?.message || t("bulk.email.test_failed"));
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
      toast.success(startedMessage(res, "Email"), { duration: 8000, ...(onViewActions ? { action: { label: t("bulk.message.view"), onClick: onViewActions } } : {}) });
      onComplete?.(res);
      onClose();
    } catch (err) {
      console.error("Bulk email failed to start:", err);
      toast.error(err?.message || t("bulk.email.start_failed"));
      setSending(false);
    }
  };

  const close = () => { if (!sending && !uploading) onClose(); };
  const totalBytes = attachments.reduce((n, a) => n + (Number(a.size) || 0), 0);
  const full = attachments.length >= MAX_EMAIL_ATTACHMENTS;

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) close(); }}>
      <DialogContent className="flex max-h-[92vh] max-w-3xl flex-col gap-0 p-0">
        <div className="px-6 pb-2 pt-5 pr-12">
          <DialogTitle className="text-[18px] font-semibold text-ink">{t("bulk.email.title")}</DialogTitle>
          <DialogDescription className="mt-1 text-[13px] text-ink-3">{t("bulk.email.subtitle")}</DialogDescription>
        </div>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-4">
          <SelectedAvatars contacts={selectedContacts} total={selectedCount} title={t("bulk.email.selected_title")} summary={summary} />
          {checking && <p className="text-[12px] text-ink-3">{t("bulk.message.checking")}</p>}

          <ActionNameField id="bulk-email-name" value={actionName} onChange={setActionName} disabled={sending} />

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {mailboxes.connections.length > 1 ? (
              <Field label={t("bulk.email.from_address")}>
                <NativeSelect value={mailboxes.selectedProvider || ""} onChange={(e) => mailboxes.setSelectedProvider(e.target.value)}>
                  {mailboxes.connections.map((c) => <option key={c.provider} value={c.provider}>{c.email} ({c.label || c.provider})</option>)}
                </NativeSelect>
              </Field>
            ) : (
              <div className="space-y-1.5">
                <p className={LABEL}>{t("bulk.email.from_address")}</p>
                <p className="flex h-9 items-center gap-1.5 truncate rounded-lg border border-line bg-surface-2 px-3 text-[13px] text-ink-3">
                  {mailboxes.loading ? <SkeletonInline className="w-44" /> : senderLine ? <><ShieldCheck aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-emerald-400" /><span className="truncate">{senderLine}</span></> : mail.known ? <span className="text-amber-300">{t("bulk.email.no_sender")}</span> : t("bulk.email.workspace_sender")}
                </p>
              </div>
            )}
            <Field label={t("bulk.email.from_name")} hint={t("bulk.email.optional")}>
              <Input value={fromName} maxLength={100} autoComplete="organization" placeholder={t("bulk.email.from_name_placeholder")} onChange={(e) => setFromName(e.target.value)} />
            </Field>
          </div>

          <Field label={t("bulk.email.template")}>
            <NativeSelect value={templateId} onChange={(e) => { const tpl = templates.find((x) => x.id === e.target.value); setTemplateId(e.target.value); if (tpl) { setSubject(tpl.subject || ""); setBody(tpl.body || tpl.html || ""); setFormat(templateFormat(tpl)); } }}>
              <option value="">{templates.length ? t("bulk.email.from_scratch") : t("bulk.email.no_templates")}</option>
              {templates.map((tpl) => <option key={tpl.id} value={tpl.id}>{tpl.name || t("bulk.message.untitled")}</option>)}
            </NativeSelect>
          </Field>

          <Field label={t("bulk.email.subject")} required>
            <div className="flex items-center gap-1.5">
              <Input value={subject} maxLength={300} autoComplete="off" onChange={(e) => setSubject(e.target.value)} placeholder={t("bulk.email.subject_placeholder", { tag: "{{first_name}}" })} />
              <AiAssistMenu accountId={accountId} value={subject} onChange={setSubject} surface="bulk_email" channel="email" field="subject" subjectSource={body} />
            </div>
          </Field>
          <Field label={t("bulk.email.preview_text")} hint={t("bulk.email.preview_text_hint")}>
            <Input value={previewLine} maxLength={200} autoComplete="off" onChange={(e) => setPreviewLine(e.target.value)} />
          </Field>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-3">
              <label htmlFor="bulk-email-body" className={LABEL}>{t("bulk.email.body")}<span aria-hidden="true" className="ml-0.5 text-red-400">*</span></label>
              <div className="flex items-center gap-1.5">
              <AiAssistMenu accountId={accountId} value={body} onChange={setBody} surface="bulk_email" channel="email" label="AI" />
              <div role="radiogroup" aria-label={t("bulk.email.editor")} className="flex rounded-md border border-line p-0.5 text-[12px]">
                {[["html", t("bulk.email.html_editor")], ["plain", t("bulk.email.plain_text")]].map(([v, l]) => (
                  <button key={v} type="button" role="radio" aria-checked={format === v} onClick={() => setFormat(v)} className={cn("rounded px-2 py-0.5", format === v ? "bg-surface-4 text-ink" : "text-ink-3 hover:text-ink")}>{l}</button>
                ))}
              </div>
              </div>
            </div>
            <div className="overflow-hidden rounded-lg border border-line-2 bg-surface-1 focus-within:border-primary/70 focus-within:ring-2 focus-within:ring-primary/25">
              <textarea
                id="bulk-email-body" ref={bodyRef} rows={10} value={body} onChange={(e) => setBody(e.target.value)}
                className={cn("block w-full resize-y bg-transparent px-3 py-2.5 text-[13.5px] text-ink placeholder:text-ink-4 focus-visible:outline-none", format === "html" && "font-mono text-[12.5px]")}
                placeholder={format === "html" ? t("bulk.email.body_placeholder_html", { tag: "{{first_name}}" }) : t("bulk.email.body_placeholder", { tag: "{{first_name}}" })}
              />
              <MessageToolbar
                targetRef={bodyRef} value={body} onChange={setBody} accountId={accountId} customValues={customValues} triggerLinks={triggerLinks} disabled={sending} spellcheck={format !== "html"}
                onPickMedia={openImagePicker} mediaLabel={t("bulk.email.insert_image")} mediaTitle={format === "html" ? t("bulk.email.insert_picture") : t("bulk.email.pictures_need_html_short")}
                onAttach={() => setPicker("attach")}
              />
            </div>
            <p className="text-[12px] text-ink-3">{t("bulk.email.unsubscribe_note", { tag: "{{unsubscribe_link}}" })}</p>
          </div>

          <section
            aria-labelledby="bulk-email-files-label"
            onDragOver={(e) => { e.preventDefault(); if (!sending) setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => { e.preventDefault(); setDragging(false); uploadFiles(e.dataTransfer?.files); }}
            className={cn("space-y-2 rounded-lg border border-dashed px-3.5 py-3 transition-colors", dragging ? "border-primary/70 bg-primary/5" : "border-line")}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p id="bulk-email-files-label" className={cn(LABEL, "flex items-center gap-1.5")}>
                <Paperclip aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
                {t("bulk.email.attachments")} <span className="font-normal text-ink-3">{t("bulk.email.optional_paren")}</span>
              </p>
              <div className="flex flex-wrap gap-1.5">
                <Button type="button" size="sm" variant="outline" onClick={() => setPicker("attach")} disabled={sending || uploading || full}>
                  <FolderOpen aria-hidden="true" />{t("bulk.email.add_from_media")}
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={() => uploadRef.current?.click()} disabled={sending || uploading || full}>
                  {uploading ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Upload aria-hidden="true" />}
                  {uploading ? t("bulk.email.uploading") : t("bulk.email.upload_computer")}
                </Button>
              </div>
            </div>
            <input ref={uploadRef} type="file" multiple className="sr-only" tabIndex={-1} aria-hidden="true" data-testid="bulk-email-upload" onChange={(e) => { uploadFiles(e.target.files); e.target.value = ""; }} />
            {attachments.length > 0 && (
              <ul aria-label={t("bulk.email.attached_files")} className="flex flex-wrap gap-2">
                {attachments.map((f, i) => (
                  <li key={f.media_id || `${f.url}-${i}`} className="flex max-w-[16rem] items-center gap-1.5 rounded-md border border-line bg-surface-2 py-1 pl-2 pr-1 text-[12px] text-ink-2">
                    <span className="truncate" title={f.name}>{f.name}</span>
                    {f.size ? <span className="shrink-0 tabular-nums text-ink-4">{formatBytes(f.size)}</span> : null}
                    <button type="button" aria-label={t("bulk.email.remove_file", { name: f.name })} disabled={sending} onClick={() => setAttachments((a) => a.filter((_, k) => k !== i))} className="grid h-5 w-5 shrink-0 place-items-center rounded text-ink-3 hover:bg-surface-3 hover:text-ink">
                      <X aria-hidden="true" className="h-3 w-3" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <p className="text-[12px] text-ink-3">
              {attachmentLimitText(mailboxProvider)} {t("bulk.email.uploads_saved")}
              {attachments.length > 0 && <span className="tabular-nums"> · {t("bulk.email.files_count", { n: attachments.length, max: MAX_EMAIL_ATTACHMENTS, size: formatBytes(totalBytes) })}</span>}
            </p>
          </section>

          <div className="overflow-hidden rounded-lg border border-line">
            <button type="button" aria-expanded={showPreview} onClick={() => setShowPreview((v) => !v)} className="flex w-full items-center justify-between px-3.5 py-2 text-left text-[12.5px] font-medium text-ink-2 transition-colors hover:bg-surface-2">
              <span>{t("bulk.message.preview_for", { name: `${sample.first_name || ""} ${sample.last_name || ""}`.trim() || sample.email || t("bulk.message.first_contact") })}</span>
              {showPreview ? <EyeOff aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" /> : <Eye aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />}
            </button>
            {showPreview && (
              <div className="border-t border-line" data-testid="bulk-email-preview">
                <p className="border-b border-line bg-surface-2 px-3.5 py-2 text-[12.5px]"><span className="text-ink-3">{t("bulk.email.subject_prefix")} </span><span className="font-medium text-ink">{renderedSubject}</span></p>
                {format === "html" && looksLikeHtml(renderedBody)
                  ? <iframe title={t("bulk.email.preview_title")} sandbox="" srcDoc={renderedBody} className="h-56 w-full bg-white" />
                  : <p className="max-h-56 overflow-y-auto whitespace-pre-wrap break-words px-3.5 py-2.5 text-[13.5px] text-ink-2">{renderedBody || t("bulk.email.empty_preview")}</p>}
                {attachments.length > 0 && (
                  <p className="flex flex-wrap items-center gap-1.5 border-t border-line bg-surface-2 px-3.5 py-2 text-[12px] text-ink-3">
                    <Paperclip aria-hidden="true" className="h-3.5 w-3.5" />{attachments.map((a) => a.name).join(", ")}
                  </p>
                )}
              </div>
            )}
          </div>

          <BulkScheduleFields value={schedule} onChange={setSchedule} timeZone={tz} recipientCount={summary.eligible} disabled={sending} idPrefix="bulk-email" />

          <ConsentCheckbox id="bulk-email-consent" checked={consent} onChange={setConsent} disabled={sending} />
        </div>

        <div className="flex items-center gap-2 border-t border-line px-6 py-3">
          <Button type="button" variant="ghost" onClick={handleTest} disabled={testing || sending || uploading} className="shrink-0">
            {testing ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Send aria-hidden="true" />}
            {testing ? t("bulk.email.sending_test") : t("bulk.email.send_test_me")}
          </Button>
          <p role="status" className="mr-auto min-w-0 truncate text-[12px] text-red-400" title={problems[0] || ""}>{tried || (subject.trim() && body.trim() && actionName.trim()) ? problems[0] || "" : ""}</p>
          <Button type="button" variant="outline" onClick={close} disabled={sending} className="shrink-0">{t("common:actions.cancel")}</Button>
          <Button type="button" onClick={handleSend} disabled={sending || uploading || problems.length > 0} className="shrink-0">
            {sending && <Loader2 aria-hidden="true" className="animate-spin" />}
            {t("bulk.email.send")}
          </Button>
        </div>
      </DialogContent>
      <MediaPicker
        open={Boolean(picker)} onOpenChange={(o) => { if (!o) setPicker(null); }} accountId={accountId}
        accept={picker === "image" ? "image" : "any"} multiple={picker === "attach"}
        onSelect={(picked) => (picker === "image" ? insertImage(picked) : attachPicked(picked))}
      />
    </Dialog>
  );
}
