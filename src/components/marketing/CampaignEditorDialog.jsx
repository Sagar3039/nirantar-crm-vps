/**
 * Create / edit an email campaign (a text message campaign from before opens too, but cannot be sent: texts go out
 * from Contacts > Send SMS). Drafts, scheduled and paused (and failed) campaigns can be edited;
 * sent campaigns open read-only (duplicate them to send again).
 *
 * Email content is either the block builder (content_blocks + design, generated HTML in `content`) or
 * raw HTML / plain text. Email campaigns can run an A/B subject test (ab_test, see functions/src/growth/abTest.js).
 */
import AiAssistMenu from "@/components/ai/AiAssistMenu";
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { getEmailStatus } from "@/lib/emailService";
import { emailSummary } from "@/lib/emailModel";
import { pgCreateCampaign, pgUpdateCampaign } from "@/lib/marketingApi";
import { FormDialog, Field, NativeSelect, Segmented, fieldClass } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import { DateTimePicker } from "@/components/ui/date-time-picker";
import AsyncContactPicker from "./AsyncContactPicker";
import { SingleTagInput } from "@/components/common/TagSuggestInput";
import useAccountTags from "@/hooks/useAccountTags";
import EmailBuilder from "./EmailBuilder";
import { renderBlocksToHtml, starterBlocks } from "./emailBlocks";
import { useTranslation } from "@/i18n/react";

export const EDITABLE_STATUSES = ["draft", "scheduled", "paused", "failed"];

const inputCls = cn(fieldClass, "h-9");

function toLocalInput(iso) {
  const t = Date.parse(iso || "");
  if (!Number.isFinite(t)) return "";
  const d = new Date(t);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function initialState(campaign) {
  const c = campaign || {};
  return {
    name: c.name || "",
    type: c.type === "sms" ? "sms" : "email",
    subject: c.subject || "",
    preview_text: c.preview_text || "",
    from_name: c.from_name || "",
    from_email: c.from_email || "",
    editor: c.editor === "blocks" ? "blocks" : "html",
    content: c.editor === "blocks" ? "" : c.content || "",
    blocks: Array.isArray(c.content_blocks) ? c.content_blocks : [],
    design: c.design || null,
    html: c.editor === "blocks" ? c.content || "" : "",
    scheduled: c.scheduled_at && c.status !== "draft" ? toLocalInput(c.scheduled_at) : "",
    targetMode: c.target?.mode || "all",
    targetTag: c.target?.tag || "",
    targetContacts: (c.target?.contactIds || []).map((id) => ({ id, label: id })),
    ab: {
      enabled: Boolean(c.ab_test?.enabled),
      subject_b: c.ab_test?.subject_b || "",
      split_percent: c.ab_test?.split_percent || 20,
      winner_after_hours: c.ab_test?.winner_after_hours || 4,
    },
  };
}

export default function CampaignEditorDialog({ open, onOpenChange, accountId, campaign, templates = [], onSaved, onNavigateToTemplates }) {
  const { t } = useTranslation("marketing");
  const editing = Boolean(campaign?.id);
  const readOnly = editing && !EDITABLE_STATUSES.includes(campaign.status || "draft");
  const [f, setF] = useState(() => initialState(campaign));
  const { tags: knownTags } = useAccountTags(open ? accountId : null);
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [emailStatus, setEmailStatus] = useState(null);

  useEffect(() => {
    if (open) {
      setF(initialState(campaign));
      setErrors({});
    }
  }, [open, campaign]);

  useEffect(() => {
    if (!open || !accountId) return undefined;
    let alive = true;
    getEmailStatus(accountId).then((s) => alive && setEmailStatus(s)).catch(() => alive && setEmailStatus(null));
    return () => { alive = false; };
  }, [open, accountId]);
  const mail = emailSummary(emailStatus);

  const set = (patch) => setF((prev) => ({ ...prev, ...patch }));
  const setAb = (patch) => setF((prev) => ({ ...prev, ab: { ...prev.ab, ...patch } }));

  const loadTemplate = (id) => {
    const tpl = templates.find((x) => x.id === id);
    if (!tpl) return;
    if (tpl.editor === "blocks" && Array.isArray(tpl.content_blocks)) {
      set({ subject: tpl.subject || f.subject, editor: "blocks", blocks: tpl.content_blocks, design: tpl.design || null, html: tpl.body || "" });
    } else {
      set({ subject: tpl.subject || f.subject, editor: "html", content: tpl.body || tpl.content || "" });
    }
    toast.info(t("campaigns.editor.templateLoaded", { name: tpl.name }));
  };

  const recipientsLabel = useMemo(() => {
    if (f.targetMode === "tagged") return f.targetTag ? t("campaigns.editor.recipients.taggedWith", { tag: f.targetTag }) : t("campaigns.editor.recipients.tagged");
    if (f.targetMode === "ids") return t("campaigns.editor.recipients.selected", { count: f.targetContacts.length });
    return t("campaigns.editor.recipients.all");
  }, [f.targetMode, f.targetTag, f.targetContacts.length, t]);

  const save = async () => {
    const errs = {};
    if (!f.name.trim()) errs.name = t("campaigns.editor.errors.name");
    const isEmail = f.type === "email";
    const isBlocks = isEmail && f.editor === "blocks";
    if (isBlocks ? !f.blocks.length : !f.content.trim()) errs.content = isBlocks ? t("campaigns.editor.errors.blocks") : t("campaigns.editor.errors.message");
    if (f.targetMode === "tagged" && !f.targetTag.trim()) errs.target = t("campaigns.editor.errors.tag");
    if (f.targetMode === "ids" && !f.targetContacts.length) errs.target = t("campaigns.editor.errors.contacts");
    let scheduledIso = null;
    if (isEmail && f.scheduled) {
      const when = new Date(f.scheduled); // datetime-local is in the browser's time zone
      if (Number.isNaN(when.getTime()) || when.getTime() < Date.now() + 60000) errs.scheduled = t("campaigns.editor.errors.scheduled");
      else scheduledIso = when.toISOString();
    }
    if (isEmail && f.ab.enabled) {
      if (!f.ab.subject_b.trim()) errs.subject_b = t("campaigns.editor.errors.subjectB");
      else if (f.ab.subject_b.trim() === (f.subject.trim() || f.name.trim())) errs.subject_b = t("campaigns.editor.errors.subjectBSame");
    }
    setErrors(errs);
    if (Object.keys(errs).length) return;

    const target = f.targetMode === "tagged" ? { mode: "tagged", tag: f.targetTag.trim() }
      : f.targetMode === "ids" ? { mode: "ids", contactIds: f.targetContacts.map((c) => c.id) }
      : { mode: "all" };
    const fields = {
      name: f.name.trim(),
      type: f.type,
      subject: isEmail ? f.subject.trim() || f.name.trim() : "",
      preview_text: isEmail ? f.preview_text.trim() : "",
      from_name: isEmail ? f.from_name.trim() : "",
      from_email: isEmail ? f.from_email.trim() : "",
      editor: isBlocks ? "blocks" : "html",
      content: isBlocks ? f.html || renderBlocksToHtml(f.blocks, f.design) : f.content.trim(),
      content_blocks: isBlocks ? f.blocks : [],
      design: isBlocks ? f.design || null : null,
      scheduled_at: scheduledIso,
      status: scheduledIso ? "scheduled" : "draft",
      target,
      ab_test: isEmail && f.ab.enabled
        ? { enabled: true, subject_b: f.ab.subject_b.trim(), split_percent: Number(f.ab.split_percent) || 20, winner_after_hours: Number(f.ab.winner_after_hours) || 4, metric: "opens", status: "pending" }
        : { enabled: false },
      updated_at: new Date().toISOString(),
    };

    setSaving(true);
    try {
      // the VPS (src/lib/marketingApi.js) keeps the owner and the counters; a failed campaign that is edited
      // becomes a draft again (or scheduled), its error is cleared
      const saved = editing ? await pgUpdateCampaign(accountId, campaign.id, { ...fields, last_error: null }) : await pgCreateCampaign(accountId, fields);
      toast.success(editing ? t("campaigns.editor.toasts.saved") : scheduledIso ? t("campaigns.editor.toasts.scheduled") : t("campaigns.editor.toasts.draft"));
      onSaved?.(saved, !editing);
      onOpenChange(false);
    } catch (err) {
      console.error("Failed to save campaign:", err);
      toast.error(err?.message || t("campaigns.editor.toasts.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  const wide = f.type === "email" && f.editor === "blocks";

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      size={wide ? "xl" : "lg"}
      className={wide ? "max-w-6xl" : undefined}
      title={readOnly ? t("campaigns.editor.titleSent", { name: campaign?.name || t("campaigns.stats.campaign") }) : editing ? t("campaigns.editor.titleEdit") : t("campaigns.list.create")}
      description={readOnly ? t("campaigns.editor.descSent") : t("campaigns.editor.desc")}
      onSubmit={readOnly ? undefined : save}
      submitText={f.scheduled && f.type === "email" ? t("campaigns.editor.saveSchedule") : editing ? t("common:actions.save_changes") : t("campaigns.editor.saveDraft")}
      submitting={saving}
      cancelText={readOnly ? t("common:actions.close") : t("common:actions.cancel")}
    >
      <fieldset disabled={readOnly} className="space-y-4">
        <Field label={t("campaigns.editor.fields.name")} required error={errors.name}>
          <input type="text" className={inputCls} value={f.name} onChange={(e) => set({ name: e.target.value })} placeholder={t("campaigns.editor.fields.namePlaceholder")} />
        </Field>

        {f.type === "sms" ? (
          <p role="note" className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-200">
            {t("campaigns.editor.smsNotice")} <Link to={`/account/${accountId}/contacts`} className="font-medium underline">{t("campaigns.editor.openContacts")}</Link>
          </p>
        ) : !editing ? (
          <p className="text-[12.5px] text-ink-3">
            {t("campaigns.editor.textHint")} <Link to={`/account/${accountId}/contacts`} className="font-medium text-primary hover:underline">{t("campaigns.editor.openContacts")}</Link>
          </p>
        ) : null}

        {f.type === "email" && templates.length > 0 && !readOnly ? (
          <Field label={t("campaigns.editor.fields.template")} hint={onNavigateToTemplates ? undefined : t("campaigns.editor.fields.templateHint")}>
            <NativeSelect value="" onChange={(e) => loadTemplate(e.target.value)}>
              <option value="">{t("campaigns.editor.fields.templateChoose")}</option>
              {templates.map((tpl) => <option key={tpl.id} value={tpl.id}>{tpl.name}</option>)}
            </NativeSelect>
          </Field>
        ) : null}

        {f.type === "email" ? (
          <>
            <Field label={t("campaigns.editor.fields.subject")}>
              <div className="flex items-center gap-1.5">
                <input type="text" className={inputCls} value={f.subject} onChange={(e) => set({ subject: e.target.value })} placeholder={t("campaigns.editor.fields.subjectPlaceholder", { firstName: "{{first_name}}" })} />
                {!readOnly && <AiAssistMenu accountId={accountId} value={f.subject || ""} onChange={(v) => set({ subject: v })} surface="campaigns" channel="email" field="subject" subjectSource={f.html || f.content || ""} />}
              </div>
            </Field>
            <Field label={t("campaigns.editor.fields.preview")} hint={t("campaigns.editor.fields.previewHint")}>
              <input type="text" className={inputCls} value={f.preview_text} onChange={(e) => set({ preview_text: e.target.value })} maxLength={150} />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t("campaigns.editor.fields.senderName")}><input type="text" className={inputCls} value={f.from_name} onChange={(e) => set({ from_name: e.target.value })} placeholder={t("campaigns.editor.fields.senderNamePlaceholder")} /></Field>
              <Field label={t("campaigns.editor.fields.senderEmail")} hint={mail.from ? t("campaigns.editor.fields.senderEmailHintFrom", { from: mail.from }) : t("campaigns.editor.fields.senderEmailHint")}>
                <input type="email" spellCheck={false} className={inputCls} value={f.from_email} onChange={(e) => set({ from_email: e.target.value })} placeholder={mail.from || "news@yourdomain.com"} />
              </Field>
            </div>

            {mail.known && mail.tone !== "green" && !readOnly ? (
              <p role="note" className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-200">{mail.detail} {t("campaigns.editor.seeEmailSettings")}</p>
            ) : null}

            <div className="rounded-xl border border-line p-4 space-y-3">
              <label className="flex items-center gap-2 text-[13px] font-medium text-ink">
                <input type="checkbox" className="accent-primary" checked={f.ab.enabled} onChange={(e) => setAb({ enabled: e.target.checked })} />
                {t("campaigns.editor.ab.toggle")}
              </label>
              {f.ab.enabled ? (
                <>
                  <Field label={t("campaigns.editor.ab.subjectB")} error={errors.subject_b}>
                    <div className="flex items-center gap-1.5">
                      <input type="text" className={inputCls} value={f.ab.subject_b} onChange={(e) => setAb({ subject_b: e.target.value })} />
                      {!readOnly && <AiAssistMenu accountId={accountId} value={f.ab.subject_b || ""} onChange={(v) => setAb({ subject_b: v })} surface="campaigns" channel="email" field="subject" subjectSource={f.html || f.content || ""} />}
                    </div>
                  </Field>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label={t("campaigns.editor.ab.group")} hint={t("campaigns.editor.ab.groupHint", { percent: f.ab.split_percent, rest: Math.max(0, 100 - 2 * f.ab.split_percent) })}>
                      <NativeSelect value={f.ab.split_percent} onChange={(e) => setAb({ split_percent: Number(e.target.value) })}>
                        {[10, 15, 20, 25, 30, 40, 50].map((n) => <option key={n} value={n}>{t("campaigns.list.percent", { value: n })}</option>)}
                      </NativeSelect>
                    </Field>
                    <Field label={t("campaigns.editor.ab.winnerAfter")} hint={t("campaigns.editor.ab.winnerHint")}>
                      <NativeSelect value={f.ab.winner_after_hours} onChange={(e) => setAb({ winner_after_hours: Number(e.target.value) })}>
                        {[1, 2, 4, 8, 12, 24, 48].map((n) => <option key={n} value={n}>{t("campaigns.editor.ab.hours", { count: n })}</option>)}
                      </NativeSelect>
                    </Field>
                  </div>
                </>
              ) : (
                <p className="text-[12.5px] text-ink-3">{t("campaigns.editor.ab.off")}</p>
              )}
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-[12.5px] font-medium text-ink-2">{t("campaigns.editor.content")}</span>
              <Segmented
                aria-label={t("campaigns.editor.editor")}
                items={[{ key: "blocks", label: t("campaigns.editor.blocks") }, { key: "html", label: t("campaigns.editor.html") }]}
                value={f.editor}
                onChange={(editor) => set({ editor, blocks: editor === "blocks" && !f.blocks.length ? starterBlocks() : f.blocks })}
              />
            </div>
            {f.editor === "blocks" ? (
              <div className="space-y-1.5">
                <EmailBuilder accountId={accountId} value={{ blocks: f.blocks, design: f.design }} onChange={({ blocks, design, html }) => set({ blocks, design, html })} />
                {errors.content ? <p role="alert" className="text-[12px] text-red-400">{errors.content}</p> : null}
              </div>
            ) : (
              <Field label={t("campaigns.editor.message")} error={errors.content} hint={t("campaigns.editor.messageHintEmail", { firstName: "{{first_name}}", unsubscribeLink: "{{unsubscribe_link}}" })}>
                <div>
                  {!readOnly && <div className="mb-1 flex justify-end"><AiAssistMenu accountId={accountId} value={f.content || ""} onChange={(v) => set({ content: v })} surface="campaigns" channel="email" label="AI" /></div>}
                  <textarea rows={8} className={cn(fieldClass, "py-2 font-mono text-[12.5px]")} value={f.content} onChange={(e) => set({ content: e.target.value })} />
                </div>
              </Field>
            )}
          </>
        ) : (
          <Field label={t("campaigns.editor.message")} error={errors.content} hint={t("campaigns.editor.messageHintSms", { length: f.content.length, firstName: "{{first_name}}" })}>
            <div>
              {!readOnly && <div className="mb-1 flex justify-end"><AiAssistMenu accountId={accountId} value={f.content || ""} onChange={(v) => set({ content: v.slice(0, 1600) })} surface="campaigns" channel="sms" label="AI" /></div>}
              <textarea rows={5} maxLength={1600} className={cn(fieldClass, "py-2")} value={f.content} onChange={(e) => set({ content: e.target.value })} />
            </div>
          </Field>
        )}

        <div className="rounded-xl border border-line p-4 space-y-3">
          <Field label={t("campaigns.editor.recipients.label")} error={errors.target} hint={recipientsLabel}>
            <NativeSelect value={f.targetMode} onChange={(e) => set({ targetMode: e.target.value })}>
              <option value="all">{t("campaigns.editor.recipients.all")}</option>
              <option value="tagged">{t("campaigns.editor.recipients.tagged")}</option>
              <option value="ids">{t("campaigns.editor.recipients.specific")}</option>
            </NativeSelect>
          </Field>
          {f.targetMode === "tagged" ? (
            <Field label={t("campaigns.editor.recipients.tag")}><SingleTagInput inputClassName={inputCls} value={f.targetTag} onChange={(targetTag) => set({ targetTag })} tags={knownTags} placeholder={t("campaigns.editor.recipients.tagPlaceholder")} /></Field>
          ) : null}
          {f.targetMode === "ids" ? (
            <AsyncContactPicker accountId={accountId} selected={f.targetContacts} onChange={(targetContacts) => set({ targetContacts })} />
          ) : null}
        </div>

        {f.type === "email" ? (
          <Field label={t("campaigns.editor.sendTime")} error={errors.scheduled} hint={t("campaigns.editor.sendTimeHint")}>
            <DateTimePicker aria-label={t("campaigns.editor.sendTimeAria")} value={f.scheduled} placeholder={t("campaigns.editor.notScheduled")} onChange={(scheduled) => set({ scheduled })} />
          </Field>
        ) : null}
      </fieldset>
    </FormDialog>
  );
}
