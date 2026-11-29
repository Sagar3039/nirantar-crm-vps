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
import { isInlineMessage } from "../workflowModel";
import { Field, NativeSelect, TextInput } from "../ui";
import { Group, MergeTagPicker, Note, TriggerTagsHint, useAccountId } from "./shared";
import DltAssist from "@/components/sms/DltAssist";
import { useSmsProvider } from "@/lib/smsProviderApi";

const MODE_ITEMS = [{ key: "inline", label: "Write the message" }, { key: "template", label: "Use a template" }];
const SAMPLE = { contact: { first_name: "Jane", last_name: "Doe", email: "jane@example.com", phone: "+15550100", company: "Acme" } };
const MAX_EMAIL_BYTES = 10 * 1024 * 1024;

const formatBytes = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} kB`);

/** Media Storage files attached to the step: [{ media_id, url, name, content_type, size }]. */
function Attachments({ value, onChange, accept, max = 10, hint }) {
  const accountId = useAccountId();
  const [open, setOpen] = useState(false);
  const list = Array.isArray(value) ? value : [];
  const total = list.reduce((n, f) => n + (Number(f.size) || 0), 0);
  return (
    <Group label="Attachments" hint={hint}>
      {list.length > 0 && (
        <ul className="mb-2 space-y-1">
          {list.map((f) => (
            <li key={f.media_id} className="flex items-center gap-2 rounded-md border border-line bg-surface-2 px-2 py-1.5 text-xs text-ink-2">
              <Paperclip aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-3" />
              <span className="min-w-0 flex-1 truncate">{f.name}</span>
              {f.size ? <span className="text-ink-4">{formatBytes(f.size)}</span> : null}
              <button type="button" aria-label={`Remove ${f.name}`} onClick={() => onChange(list.filter((x) => x.media_id !== f.media_id))} className="rounded p-0.5 text-ink-3 hover:bg-red-500/10 hover:text-red-400"><X aria-hidden="true" className="h-3.5 w-3.5" /></button>
            </li>
          ))}
        </ul>
      )}
      {list.length < max && (
        <button type="button" onClick={() => setOpen(true)} className="inline-flex items-center gap-1.5 text-sm font-medium text-blue-400 hover:text-blue-300">
          <Paperclip aria-hidden="true" className="h-4 w-4" /> Add from Media Storage
        </button>
      )}
      {accept === "any" && total > MAX_EMAIL_BYTES && <p className="mt-1 text-xs text-red-300">Attachments add up to {formatBytes(total)} - the limit is 10 MB.</p>}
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
  const accountId = useAccountId();
  const { numbers, defaultNumber, loading } = useTwilioNumbers(accountId);
  const known = !value || numbers.includes(value);
  return (
    <Field label="Send from" hint="A number assigned to this sub-account. If it is unassigned later, the default number is used.">
      <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value)} disabled={loading && !numbers.length}>
        <option value="">{defaultNumber ? `Default number (${defaultNumber})` : "Default number"}</option>
        {!known && <option value={value}>{value} (no longer assigned)</option>}
        {numbers.map((n) => <option key={n} value={n}>{n}</option>)}
      </NativeSelect>
    </Field>
  );
}

function TemplatePicker({ value, onChange, templates, emptyHint, label, placeholder }) {
  const picked = templates.find((t) => t.id === value);
  return (
    <div className="space-y-2">
      <Field label={label} hint={templates.length ? "Merge tags in the template are filled in per contact." : emptyHint}>
        <NativeSelect value={value || ""} onChange={(e) => onChange(e.target.value)}>
          <option value="">{placeholder}</option>
          {value && !picked && <option value={value}>Deleted template</option>}
          {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </NativeSelect>
      </Field>
      {picked?.body !== undefined && <p className="whitespace-pre-wrap rounded-md bg-surface-2 p-3 text-xs text-ink-2">{picked.body || "(empty message)"}</p>}
      {picked?.subject && <p className="rounded-md bg-surface-2 p-3 text-xs text-ink-2">Subject: {picked.subject}</p>}
    </div>
  );
}

/** Send SMS / Send WhatsApp. */
export function TextMessageFields({ config, setConfig, lookups, channel = "sms" }) {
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
      <Segmented aria-label="Message source" items={MODE_ITEMS} value={inline ? "inline" : "template"} onChange={setMode} />
      {inline ? (
        <Group label="Message">
          <div className="mb-1.5 flex items-center justify-end gap-1.5">
            <AiAssistMenu value={body} onChange={(v) => setConfig({ body: v.slice(0, 1600) })} surface="workflows" channel={whatsapp ? "whatsapp" : "sms"} label="AI" />
            <MergeTagPicker targetRef={ref} value={body} onChange={(v) => setConfig({ body: v })} customFields={lookups.customFields} />
          </div>
          <textarea
            ref={ref}
            aria-label="Message"
            rows={5}
            maxLength={1600}
            value={body}
            placeholder="Hi {{first_name}}, ..."
            onChange={(e) => setConfig({ body: e.target.value })}
            className="w-full resize-y rounded-lg border border-line-2 bg-surface-1 px-3 py-2 text-[13.5px] text-ink placeholder:text-ink-4 focus:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
          />
          <div className="mt-1 flex items-center justify-between text-[11px] tabular-nums text-ink-4">
            <span>{whatsapp ? "WhatsApp has no segments" : `${seg.segments || 0} segment${seg.segments === 1 ? "" : "s"} · ${seg.encoding}`}</span>
            <span className={body.length > 1600 ? "text-red-300" : ""}>{seg.characters} / 1600</span>
          </div>
          {!whatsapp && seg.encoding === "Unicode" && body && <p className="mt-1 text-[11px] text-amber-300">Emoji or special characters make every segment shorter (70 characters).</p>}
          {!whatsapp && <DltAssist accountId={accountId} text={body} onUseTemplate={(v) => setConfig({ body: v })} className="mt-1.5" />}
          <div className="mt-1.5"><TriggerTagsHint /></div>
        </Group>
      ) : (
        <TemplatePicker
          label="Message"
          placeholder="Select a message…"
          value={config.template_id}
          onChange={(v) => setConfig({ template_id: v })}
          templates={lookups.smsTemplates}
          emptyHint="No SMS snippets yet. Create one under Conversations → Snippets or Marketing → Templates."
        />
      )}
      {!dltSms && (
        <Attachments
          value={config.attachments}
          onChange={(attachments) => setConfig({ attachments })}
          accept={whatsapp ? "any" : "image"}
          hint={whatsapp ? "Pictures, PDFs, audio or video, sent by URL from Media Storage." : "Pictures turn the text into an MMS (supported in the US and Canada)."}
        />
      )}
      {!whatsapp && !dltSms && <FromNumber value={config.from} onChange={(v) => setConfig({ from: v })} />}
      {dltSms && <Note>Sent through MSG91 from the DLT sender header of the matching template, as text only. If the message (after merge tags are filled in) matches no approved DLT template, the step fails and nothing is sent.</Note>}
      {whatsapp
        ? <Note>Sent through the WhatsApp provider in Settings → WhatsApp (Twilio or the WhatsApp Business Platform). WhatsApp only delivers free-form messages within 24 hours of the contact's last message; use “Send WhatsApp template” to reach contacts outside that window. Skipped for contacts with WhatsApp Do Not Disturb.</Note>
        : <p className="text-xs text-ink-3">Skipped for contacts with SMS Do Not Disturb turned on.</p>}
    </div>
  );
}

/** Send email. */
export function EmailFields({ config, setConfig, lookups }) {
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
      <Segmented aria-label="Email source" items={MODE_ITEMS} value={inline ? "inline" : "template"} onChange={(k) => setConfig({ mode: k })} />
      {inline ? (
        <>
          <Group label="Subject">
            <div className="flex gap-2">
              <input
                ref={subjectRef}
                aria-label="Subject"
                maxLength={300}
                value={config.subject || ""}
                placeholder="Welcome, {{first_name}}!"
                onChange={(e) => setConfig({ subject: e.target.value })}
                className="h-9 w-full min-w-0 rounded-lg border border-line-2 bg-surface-1 px-3 text-[13.5px] text-ink placeholder:text-ink-4 focus:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
              />
              <AiAssistMenu value={config.subject || ""} onChange={(v) => setConfig({ subject: v })} surface="workflows" channel="email" field="subject" subjectSource={body} />
              <MergeTagPicker targetRef={subjectRef} value={config.subject} onChange={(v) => setConfig({ subject: v })} customFields={lookups.customFields} label="Tag" />
            </div>
          </Group>
          <Group label="Email" hint={html ? "HTML is sent as written; merge tag values are escaped. {{unsubscribe_link}} adds the unsubscribe link (one is added at the bottom otherwise)." : "Plain text; line breaks are kept. {{unsubscribe_link}} adds the unsubscribe link."}>
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
              <Segmented aria-label="Email format" items={[{ key: "text", label: "Text" }, { key: "html", label: "HTML" }]} value={html ? "html" : "text"} onChange={(k) => setConfig({ body_format: k })} />
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => setPreview((p) => !p)} className="text-xs font-medium text-blue-400 hover:text-blue-300">{preview ? "Edit" : "Preview"}</button>
                <AiAssistMenu value={body} onChange={(v) => setConfig({ body: v })} surface="workflows" channel="email" label="AI" />
                <MergeTagPicker targetRef={bodyRef} value={body} onChange={(v) => setConfig({ body: v })} customFields={lookups.customFields} label="Tag" />
              </div>
            </div>
            {preview ? (
              <iframe title="Email preview (sample contact Jane Doe)" sandbox="" srcDoc={previewDoc} className="h-64 w-full rounded-lg border border-line bg-white" />
            ) : (
              <textarea
                ref={bodyRef}
                aria-label="Email body"
                rows={html ? 10 : 8}
                spellCheck={!html}
                value={body}
                placeholder={html ? "<p>Hi {{first_name}},</p>" : "Hi {{first_name}},\n\n..."}
                onChange={(e) => setConfig({ body: e.target.value })}
                className={`w-full resize-y rounded-lg border border-line-2 bg-surface-1 px-3 py-2 text-[13.5px] text-ink placeholder:text-ink-4 focus:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 ${html ? "font-mono text-xs" : ""}`}
              />
            )}
            <div className="mt-1.5"><TriggerTagsHint /></div>
          </Group>
        </>
      ) : (
        <TemplatePicker
          label="Email template"
          placeholder="Select a template…"
          value={config.template_id}
          onChange={(v) => setConfig({ template_id: v })}
          templates={lookups.emailTemplates.map((t) => ({ ...t, body: undefined }))}
          emptyHint="No email templates yet. Create one under Marketing → Templates."
        />
      )}
      <Attachments value={config.attachments} onChange={(attachments) => setConfig({ attachments })} accept="any" hint="Files from Media Storage, up to 10 MB in total (Outlook mailboxes: 3 MB)." />
      <Field label="From name (optional)" hint="Blank: the sub-account's sender name from Email Settings, else the agency default.">
        <TextInput maxLength={100} placeholder="e.g. Acme Support" value={config.from_name || ""} onChange={(e) => setConfig({ from_name: e.target.value })} />
      </Field>
      <Field label="From email (optional)" hint="Used when the email goes through the sub-account's email service (no connected mailbox). Must be on the verified sending domain.">
        <TextInput type="email" spellCheck={false} maxLength={200} placeholder="e.g. hello@yourdomain.com" value={config.from_email || ""} onChange={(e) => setConfig({ from_email: e.target.value.trim() })} />
      </Field>
      <p className="text-xs text-ink-3">Sent from the workflow owner's connected Gmail / Outlook mailbox; without one, through the sub-account's (or agency's) email service. Skipped for contacts with email Do Not Disturb turned on.</p>
    </div>
  );
}
