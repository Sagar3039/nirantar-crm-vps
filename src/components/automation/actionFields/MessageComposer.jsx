/**
 * Inline composer of the Send SMS / Send WhatsApp / Send email steps: "Write the message" (with merge tags, SMS segment
 * counter, Media Storage attachments, sender number) or "Use a template". Steps saved before the composer only have
 * template_id and open in template mode (workflowModel.isInlineMessage - the same rule as the backend).
 */
import AiAssistMenu from "@/components/ai/AiAssistMenu";
import { useMemo, useRef, useState } from "react";
import { Paperclip, X } from "lucide-react";
import { Segmented } from "@/components/app/kit";
import MediaPicker from "@/components/marketing/MediaPicker";
import useTwilioNumbers from "@/hooks/useTwilioNumbers";
import { smsSegments } from "@/lib/bulkMessagingModel";
import { renderTemplate } from "@/lib/templateRender";
import { MAX_ATTACHMENTS, isInlineMessage } from "../workflowModel";
import { Field, NativeSelect, TextInput } from "../ui";
import { Group, MergeTagPicker, Note, TriggerTagsHint, useAccountId } from "./shared";
import DltAssist from "@/components/sms/DltAssist";
import { useSmsProvider } from "@/lib/smsProviderApi";
import { useTranslation } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";

/** Message source switch; labels come from automation:actions.msg.mode.<key>. */
const modeItems = (t) => [{ key: "inline", label: t("actions.msg.mode.inline") }, { key: "template", label: t("actions.msg.mode.template") }];
const SAMPLE = { contact: { first_name: "Jane", last_name: "Doe", email: "jane@example.com", phone: "+15550100", company: "Acme" } };
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_EMAIL_BYTES = 10 * 1024 * 1024;

const formatBytes = (n) => (n >= 1048576 ? `${formatNumber(n / 1048576, { maximumFractionDigits: 1, minimumFractionDigits: 1 })} MB` : `${formatNumber(Math.max(1, Math.round(n / 1024)))} kB`);

/** Media Storage files attached to the step: [{ media_id, url, name, content_type, size }]. */
function Attachments({ value, onChange, accept, max = MAX_ATTACHMENTS, hint }) {
  const { t } = useTranslation("automation");
  const accountId = useAccountId();
  const [open, setOpen] = useState(false);
  const list = Array.isArray(value) ? value : [];
  const total = list.reduce((n, f) => n + (Number(f.size) || 0), 0);
  const tooBig = list.find((f) => Number(f.size) > MAX_FILE_BYTES);
  return (
    <Group label={t("actions.msg.attachments")} hint={hint}>
      {list.length > 0 && (
        <ul className="mb-2 space-y-1">
          {list.map((f) => (
            <li key={f.media_id} className="flex items-center gap-2 rounded-md border border-line bg-surface-2 px-2 py-1.5 text-xs text-ink-2">
              <Paperclip aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-3" />
              <span className="min-w-0 flex-1 truncate">{f.name}</span>
              {f.size ? <span className="text-ink-4">{formatBytes(f.size)}</span> : null}
              <button type="button" aria-label={t("actions.msg.removeFile", { name: f.name })} onClick={() => onChange(list.filter((x) => x.media_id !== f.media_id))} className="rounded p-0.5 text-ink-3 hover:bg-red-500/10 hover:text-red-400"><X aria-hidden="true" className="h-3.5 w-3.5" /></button>
            </li>
          ))}
        </ul>
      )}
      {list.length < max && (
        <button type="button" onClick={() => setOpen(true)} className="inline-flex items-center gap-1.5 text-sm font-medium text-blue-400 hover:text-blue-300">
          <Paperclip aria-hidden="true" className="h-4 w-4" /> {t("actions.msg.addMedia")}
        </button>
      )}
      {tooBig && <p className="mt-1 text-xs text-red-300">{t("actions.msg.fileTooBig", { name: tooBig.name, max: "5 MB" })}</p>}
      {accept === "any" && total > MAX_EMAIL_BYTES && <p className="mt-1 text-xs text-red-300">{t("actions.msg.tooBig", { size: formatBytes(total), max: "10 MB" })}</p>}
      {open && (
        <MediaPicker
          open={open}
          onOpenChange={setOpen}
          accountId={accountId}
          accept={accept}
          onSelect={(file) => {
            if (!file?.id || list.some((x) => x.media_id === file.id)) return;
            onChange([...list, { media_id: file.id, url: file.url, name: file.name, content_type: file.content_type || "", size: Number(file.size) || 0 }]);
          }}
        />
      )}
    </Group>
  );
}

/** The sub-account's Twilio numbers ("" = the default number). */
function FromNumber({ value, onChange }) {
  const { t } = useTranslation("automation");
  const accountId = useAccountId();
  const { numbers, defaultNumber, loading } = useTwilioNumbers(accountId);
  const known = !value || numbers.includes(value);
  return (
    <Field label={t("actions.msg.sendFrom")} hint={t("actions.msg.sendFromHint")}>
      <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value)} disabled={loading && !numbers.length}>
        <option value="">{defaultNumber ? t("actions.msg.defaultNumberIs", { number: defaultNumber }) : t("actions.msg.defaultNumber")}</option>
        {!known && <option value={value}>{t("actions.msg.unassigned", { number: value })}</option>}
        {numbers.map((n) => <option key={n} value={n}>{n}</option>)}
      </NativeSelect>
    </Field>
  );
}

function TemplatePicker({ value, onChange, templates, emptyHint, label, placeholder }) {
  const { t } = useTranslation("automation");
  const picked = templates.find((tpl) => tpl.id === value);
  return (
    <div className="space-y-2">
      <Field label={label} hint={templates.length ? t("actions.msg.tagsFilled") : emptyHint}>
        <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value)}>
          <option value="">{placeholder}</option>
          {value && !picked && <option value={value}>{t("actions.msg.deletedTemplate")}</option>}
          {templates.map((tpl) => <option key={tpl.id} value={tpl.id}>{tpl.name}</option>)}
        </NativeSelect>
      </Field>
      {picked?.body !== undefined && <p className="whitespace-pre-wrap rounded-md bg-surface-2 p-3 text-xs text-ink-2">{picked.body || t("actions.msg.emptyMessage")}</p>}
      {picked?.subject && <p className="rounded-md bg-surface-2 p-3 text-xs text-ink-2">{t("actions.msg.subjectIs", { subject: picked.subject })}</p>}
    </div>
  );
}

/** Send SMS / Send WhatsApp. */
export function TextMessageFields({ config, setConfig, lookups, channel = "sms" }) {
  const { t } = useTranslation("automation");
  const ref = useRef(null);
  const inline = isInlineMessage(config) || (!config.template_id && config.mode !== "template");
  const body = String(config.body || "");
  const seg = useMemo(() => smsSegments(body), [body]);
  const whatsapp = channel === "whatsapp";
  const accountId = useAccountId();
  // India DLT: a sub-account that sends SMS through MSG91 sends text only, from the template's DLT header.
  const { isMsg91 } = useSmsProvider(whatsapp ? null : accountId);
  const dltSms = !whatsapp && isMsg91;
  const setMode = (k) => setConfig({ mode: k });
  return (
    <div className="space-y-4">
      <Segmented aria-label={t("actions.msg.source")} items={modeItems(t)} value={inline ? "inline" : "template"} onChange={setMode} />
      {inline ? (
        <Group label={t("actions.common.message")}>
          <div className="mb-1.5 flex items-center justify-end gap-1.5">
            <AiAssistMenu value={body} onChange={(v) => setConfig({ body: v.slice(0, 1600) })} surface="workflows" channel={whatsapp ? "whatsapp" : "sms"} label="AI" />
            <MergeTagPicker targetRef={ref} value={body} onChange={(v) => setConfig({ body: v })} customFields={lookups.customFields} />
          </div>
          <textarea
            ref={ref}
            aria-label={t("actions.common.message")}
            rows={5}
            maxLength={1600}
            value={body}
            placeholder={t("actions.msg.smsPlaceholder", { tag: "{{first_name}}" })}
            onChange={(e) => setConfig({ body: e.target.value })}
            className="w-full resize-y rounded-lg border border-line-2 bg-surface-1 px-3 py-2 text-[13.5px] text-ink placeholder:text-ink-4 focus:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
          />
          <div className="mt-1 flex items-center justify-between text-[11px] tabular-nums text-ink-4">
            <span>{whatsapp ? t("actions.msg.noSegments") : `${t("actions.msg.segments", { count: seg.segments || 0 })} · ${seg.encoding}`}</span>
            <span className={body.length > 1600 ? "text-red-300" : ""}>{formatNumber(seg.characters)} / {formatNumber(1600)}</span>
          </div>
          {!whatsapp && seg.encoding === "Unicode" && body && <p className="mt-1 text-[11px] text-amber-300">{t("actions.msg.unicode", { n: 70 })}</p>}
          {!whatsapp && <DltAssist accountId={accountId} text={body} onUseTemplate={(v) => setConfig({ body: v })} className="mt-1.5" />}
          <div className="mt-1.5"><TriggerTagsHint /></div>
        </Group>
      ) : (
        <TemplatePicker
          label={t("actions.common.message")}
          placeholder={t("actions.msg.selectMessage")}
          value={config.template_id}
          onChange={(v) => setConfig({ template_id: v })}
          templates={lookups.smsTemplates}
          emptyHint={t("actions.msg.noSms")}
        />
      )}
      {!dltSms && (
        <Attachments
          value={config.attachments}
          onChange={(attachments) => setConfig({ attachments })}
          accept={whatsapp ? "any" : "image"}
          hint={whatsapp ? t("actions.msg.waMedia") : t("actions.msg.mms")}
        />
      )}
      {!whatsapp && !dltSms && <FromNumber value={config.from} onChange={(v) => setConfig({ from: v })} />}
      {dltSms && <Note>{t("actions.msg.dlt")}</Note>}
      {whatsapp
        ? <Note>{t("actions.msg.waNote")}</Note>
        : <p className="text-xs text-ink-3">{t("actions.msg.smsDnd")}</p>}
    </div>
  );
}

/** Send email. */
export function EmailFields({ config, setConfig, lookups }) {
  const { t } = useTranslation("automation");
  const subjectRef = useRef(null);
  const bodyRef = useRef(null);
  const [preview, setPreview] = useState(false);
  const inline = isInlineMessage(config) || (!config.template_id && config.mode !== "template");
  const html = config.body_format === "html";
  const body = String(config.body || "");
  const previewDoc = useMemo(() => {
    if (!preview) return "";
    const filled = renderTemplate(body, SAMPLE);
    return html ? filled : `<div style="font-family:sans-serif;line-height:1.6;color:#333;white-space:pre-wrap">${filled.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]))}</div>`;
  }, [preview, body, html]);
  return (
    <div className="space-y-4">
      <Segmented aria-label={t("actions.msg.emailSource")} items={modeItems(t)} value={inline ? "inline" : "template"} onChange={(k) => setConfig({ mode: k })} />
      {inline ? (
        <>
          <Group label={t("actions.msg.subject")}>
            <div className="flex gap-2">
              <input
                ref={subjectRef}
                aria-label={t("actions.msg.subject")}
                maxLength={300}
                value={config.subject || ""}
                placeholder={t("actions.msg.subjectPlaceholder", { tag: "{{first_name}}" })}
                onChange={(e) => setConfig({ subject: e.target.value })}
                className="h-9 w-full min-w-0 rounded-lg border border-line-2 bg-surface-1 px-3 text-[13.5px] text-ink placeholder:text-ink-4 focus:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
              />
              <AiAssistMenu value={config.subject || ""} onChange={(v) => setConfig({ subject: v })} surface="workflows" channel="email" field="subject" subjectSource={body} />
              <MergeTagPicker targetRef={subjectRef} value={config.subject} onChange={(v) => setConfig({ subject: v })} customFields={lookups.customFields} label={t("actions.tags.short")} />
            </div>
          </Group>
          <Group label={t("actions.msg.email")} hint={html ? t("actions.msg.htmlHint", { tag: "{{unsubscribe_link}}" }) : t("actions.msg.textHint", { tag: "{{unsubscribe_link}}" })}>
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
              <Segmented aria-label={t("actions.msg.format")} items={[{ key: "text", label: t("actions.msg.text") }, { key: "html", label: "HTML" }]} value={html ? "html" : "text"} onChange={(k) => setConfig({ body_format: k })} />
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => setPreview((p) => !p)} className="text-xs font-medium text-blue-400 hover:text-blue-300">{preview ? t("actions.msg.edit") : t("actions.msg.preview")}</button>
                <AiAssistMenu value={body} onChange={(v) => setConfig({ body: v })} surface="workflows" channel="email" label="AI" />
                <MergeTagPicker targetRef={bodyRef} value={body} onChange={(v) => setConfig({ body: v })} customFields={lookups.customFields} label={t("actions.tags.short")} />
              </div>
            </div>
            {preview ? (
              <iframe title={t("actions.msg.previewTitle")} sandbox="" srcDoc={previewDoc} className="h-64 w-full rounded-lg border border-line bg-white" />
            ) : (
              <textarea
                ref={bodyRef}
                aria-label={t("actions.msg.body")}
                rows={html ? 10 : 8}
                spellCheck={!html}
                value={body}
                placeholder={html ? t("actions.msg.htmlPlaceholder", { tag: "{{first_name}}" }) : t("actions.msg.textPlaceholder", { tag: "{{first_name}}" })}
                onChange={(e) => setConfig({ body: e.target.value })}
                className={`w-full resize-y rounded-lg border border-line-2 bg-surface-1 px-3 py-2 text-[13.5px] text-ink placeholder:text-ink-4 focus:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 ${html ? "font-mono text-xs" : ""}`}
              />
            )}
            <div className="mt-1.5"><TriggerTagsHint /></div>
          </Group>
        </>
      ) : (
        <TemplatePicker
          label={t("actions.msg.emailTemplate")}
          placeholder={t("actions.msg.selectTemplate")}
          value={config.template_id}
          onChange={(v) => setConfig({ template_id: v })}
          templates={lookups.emailTemplates.map((tpl) => ({ ...tpl, body: undefined }))}
          emptyHint={t("actions.msg.noEmailTemplates")}
        />
      )}
      <Attachments value={config.attachments} onChange={(attachments) => setConfig({ attachments })} accept="any" hint={t("actions.msg.emailFiles")} />
      <Field label={t("actions.msg.fromName")} hint={t("actions.msg.fromNameHint")}>
        <TextInput maxLength={100} placeholder={t("actions.msg.fromNamePlaceholder")} value={config.from_name || ""} onChange={(e) => setConfig({ from_name: e.target.value })} />
      </Field>
      <Field label={t("actions.msg.fromEmail")} hint={t("actions.msg.fromEmailHint")}>
        <TextInput type="email" spellCheck={false} maxLength={200} placeholder={t("actions.msg.fromEmailPlaceholder")} value={config.from_email || ""} onChange={(e) => setConfig({ from_email: e.target.value.trim() })} />
      </Field>
      <p className="text-xs text-ink-3">{t("actions.msg.emailNote")}</p>
    </div>
  );
}
