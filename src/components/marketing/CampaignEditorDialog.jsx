/**
 * Create / edit an email or SMS campaign. Drafts, scheduled and paused (and failed) campaigns can be edited;
 * sent campaigns open read-only (duplicate them to send again).
 *
 * Email content is either the block builder (content_blocks + design, generated HTML in `content`) or
 * raw HTML / plain text. Email campaigns can run an A/B subject test (ab_test, see functions/src/growth/abTest.js).
 */
import AiAssistMenu from "@/components/ai/AiAssistMenu";
import { useEffect, useMemo, useState } from "react";
import { addDoc, collection, doc, updateDoc } from "firebase/firestore";
import { toast } from "sonner";
import { auth, db } from "@/lib/firebase";
import { getEmailStatus } from "@/lib/emailService";
import { emailSummary } from "@/lib/emailModel";
import { pgCreateCampaign, pgUpdateCampaign, usesPgMarketing } from "@/lib/marketingApi";
import { FormDialog, Field, NativeSelect, Segmented, fieldClass } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import { DateTimePicker } from "@/components/ui/date-time-picker";
import AsyncContactPicker from "./AsyncContactPicker";
import { SingleTagInput } from "@/components/common/TagSuggestInput";
import useAccountTags from "@/hooks/useAccountTags";
import EmailBuilder from "./EmailBuilder";
import { renderBlocksToHtml, starterBlocks } from "./emailBlocks";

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
    const t = templates.find((x) => x.id === id);
    if (!t) return;
    if (t.editor === "blocks" && Array.isArray(t.content_blocks)) {
      set({ subject: t.subject || f.subject, editor: "blocks", blocks: t.content_blocks, design: t.design || null, html: t.body || "" });
    } else {
      set({ subject: t.subject || f.subject, editor: "html", content: t.body || t.content || "" });
    }
    toast.info(`Loaded template "${t.name}"`);
  };

  const recipientsLabel = useMemo(() => {
    if (f.targetMode === "tagged") return f.targetTag ? `Contacts tagged "${f.targetTag}"` : "Contacts with a tag";
    if (f.targetMode === "ids") return `${f.targetContacts.length} selected contacts`;
    return "All contacts";
  }, [f.targetMode, f.targetTag, f.targetContacts.length]);

  const save = async () => {
    const errs = {};
    if (!f.name.trim()) errs.name = "Enter a campaign name.";
    const isEmail = f.type === "email";
    const isBlocks = isEmail && f.editor === "blocks";
    if (isBlocks ? !f.blocks.length : !f.content.trim()) errs.content = isBlocks ? "Add at least one block." : "Write the message.";
    if (f.targetMode === "tagged" && !f.targetTag.trim()) errs.target = "Enter the tag to send to.";
    if (f.targetMode === "ids" && !f.targetContacts.length) errs.target = "Select at least one contact.";
    let scheduledIso = null;
    if (f.scheduled) {
      const when = new Date(f.scheduled); // datetime-local is in the browser's time zone
      if (Number.isNaN(when.getTime()) || when.getTime() < Date.now() + 60000) errs.scheduled = "Pick a time at least a minute from now, or clear it to save a draft.";
      else scheduledIso = when.toISOString();
    }
    if (isEmail && f.ab.enabled) {
      if (!f.ab.subject_b.trim()) errs.subject_b = "Enter the second subject line.";
      else if (f.ab.subject_b.trim() === (f.subject.trim() || f.name.trim())) errs.subject_b = "Subject B must differ from subject A.";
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
      if (usesPgMarketing(accountId)) {
        // Sub-account on the VPS (src/lib/marketingApi.js): the server keeps the owner and the counters.
        const saved = editing ? await pgUpdateCampaign(accountId, campaign.id, { ...fields, last_error: null }) : await pgCreateCampaign(accountId, fields);
        toast.success(editing ? "Campaign saved" : scheduledIso ? "Campaign scheduled" : "Campaign saved as a draft");
        onSaved?.(saved, !editing);
      } else if (editing) {
        // a failed campaign that is edited becomes a draft again (or scheduled), its error is cleared
        await updateDoc(doc(db, "Campaign", campaign.id), { ...fields, last_error: null, owner_uid: campaign.owner_uid || auth.currentUser?.uid || null });
        toast.success("Campaign saved");
        onSaved?.({ ...campaign, ...fields, last_error: null });
      } else {
        const data = {
          ...fields,
          sub_account_id: accountId,
          owner_uid: auth.currentUser?.uid || null,
          sent_count: 0, delivered_count: 0, open_count: 0, click_count: 0, unsubscribe_count: 0, bounce_count: 0, spam_count: 0, failed_count: 0, total_recipients: 0,
          created_at: new Date().toISOString(),
          created_date: new Date().toISOString(),
        };
        const ref = await addDoc(collection(db, "Campaign"), data);
        toast.success(scheduledIso ? "Campaign scheduled" : "Campaign saved as a draft");
        onSaved?.({ id: ref.id, ...data }, true);
      }
      onOpenChange(false);
    } catch (err) {
      console.error("Failed to save campaign:", err);
      toast.error(err?.message || "Could not save the campaign.");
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
      title={readOnly ? `${campaign?.name || "Campaign"} (sent)` : editing ? "Edit Campaign" : "Create Campaign"}
      description={readOnly ? "Sent campaigns can't be changed. Duplicate it to send it again." : "Save as a draft, or pick a send time to schedule it."}
      onSubmit={readOnly ? undefined : save}
      submitText={f.scheduled ? "Save and Schedule" : editing ? "Save Changes" : "Save Draft"}
      submitting={saving}
      cancelText={readOnly ? "Close" : "Cancel"}
    >
      <fieldset disabled={readOnly} className="space-y-4">
        <Field label="Campaign name" required error={errors.name}>
          <input type="text" className={inputCls} value={f.name} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Autumn Product Update" />
        </Field>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Channel">
            <NativeSelect value={f.type} onChange={(e) => set({ type: e.target.value })} disabled={editing}>
              <option value="email">Email</option>
              <option value="sms">SMS</option>
            </NativeSelect>
          </Field>
          {f.type === "email" && templates.length > 0 && !readOnly ? (
            <Field label="Start from a template" hint={onNavigateToTemplates ? undefined : "Replaces the subject and content."}>
              <NativeSelect value="" onChange={(e) => loadTemplate(e.target.value)}>
                <option value="">Choose a template…</option>
                {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </NativeSelect>
            </Field>
          ) : null}
        </div>

        {f.type === "email" ? (
          <>
            <Field label="Subject line">
              <div className="flex items-center gap-1.5">
                <input type="text" className={inputCls} value={f.subject} onChange={(e) => set({ subject: e.target.value })} placeholder="e.g. {{first_name}}, your update is inside" />
                {!readOnly && <AiAssistMenu accountId={accountId} value={f.subject || ""} onChange={(v) => set({ subject: v })} surface="campaigns" channel="email" field="subject" subjectSource={f.html || f.content || ""} />}
              </div>
            </Field>
            <Field label="Preview text" hint="The short line inboxes show after the subject.">
              <input type="text" className={inputCls} value={f.preview_text} onChange={(e) => set({ preview_text: e.target.value })} maxLength={150} />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Sender name"><input type="text" className={inputCls} value={f.from_name} onChange={(e) => set({ from_name: e.target.value })} placeholder="Your business" /></Field>
              <Field label="Sender email" hint={mail.from ? `Leave empty to send from ${mail.from}. Another address must be on your verified domain. A connected mailbox always sends from its own address.` : "Must be on your verified domain. A connected mailbox always sends from its own address."}>
                <input type="email" spellCheck={false} className={inputCls} value={f.from_email} onChange={(e) => set({ from_email: e.target.value })} placeholder={mail.from || "news@yourdomain.com"} />
              </Field>
            </div>

            {mail.known && mail.tone !== "green" && !readOnly ? (
              <p role="note" className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-200">{mail.detail} See Settings → Email Services.</p>
            ) : null}

            <div className="rounded-xl border border-line p-4 space-y-3">
              <label className="flex items-center gap-2 text-[13px] font-medium text-ink">
                <input type="checkbox" className="accent-primary" checked={f.ab.enabled} onChange={(e) => setAb({ enabled: e.target.checked })} />
                A/B test the subject line
              </label>
              {f.ab.enabled ? (
                <>
                  <Field label="Subject B" error={errors.subject_b}>
                    <div className="flex items-center gap-1.5">
                      <input type="text" className={inputCls} value={f.ab.subject_b} onChange={(e) => setAb({ subject_b: e.target.value })} />
                      {!readOnly && <AiAssistMenu accountId={accountId} value={f.ab.subject_b || ""} onChange={(v) => setAb({ subject_b: v })} surface="campaigns" channel="email" field="subject" subjectSource={f.html || f.content || ""} />}
                    </div>
                  </Field>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Test group per subject" hint={`${f.ab.split_percent}% get A, ${f.ab.split_percent}% get B, ${Math.max(0, 100 - 2 * f.ab.split_percent)}% get the winner.`}>
                      <NativeSelect value={f.ab.split_percent} onChange={(e) => setAb({ split_percent: Number(e.target.value) })}>
                        {[10, 15, 20, 25, 30, 40, 50].map((n) => <option key={n} value={n}>{n}%</option>)}
                      </NativeSelect>
                    </Field>
                    <Field label="Pick the winner after" hint="Winner = higher unique open rate.">
                      <NativeSelect value={f.ab.winner_after_hours} onChange={(e) => setAb({ winner_after_hours: Number(e.target.value) })}>
                        {[1, 2, 4, 8, 12, 24, 48].map((n) => <option key={n} value={n}>{n} hour{n > 1 ? "s" : ""}</option>)}
                      </NativeSelect>
                    </Field>
                  </div>
                </>
              ) : (
                <p className="text-[12.5px] text-ink-3">Send two subject lines to a test group and the one with more opens to everyone else.</p>
              )}
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-[12.5px] font-medium text-ink-2">Content</span>
              <Segmented
                aria-label="Email editor"
                items={[{ key: "blocks", label: "Block Builder" }, { key: "html", label: "HTML / Plain Text" }]}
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
              <Field label="Message" error={errors.content} hint="HTML or plain text. Merge tags such as {{first_name}} and {{unsubscribe_link}} work.">
                <div>
                  {!readOnly && <div className="mb-1 flex justify-end"><AiAssistMenu accountId={accountId} value={f.content || ""} onChange={(v) => set({ content: v })} surface="campaigns" channel="email" label="AI" /></div>}
                  <textarea rows={8} className={cn(fieldClass, "py-2 font-mono text-[12.5px]")} value={f.content} onChange={(e) => set({ content: e.target.value })} />
                </div>
              </Field>
            )}
          </>
        ) : (
          <Field label="Message" error={errors.content} hint={`${f.content.length}/1600 characters. Merge tags such as {{first_name}} work.`}>
            <div>
              {!readOnly && <div className="mb-1 flex justify-end"><AiAssistMenu accountId={accountId} value={f.content || ""} onChange={(v) => set({ content: v.slice(0, 1600) })} surface="campaigns" channel="sms" label="AI" /></div>}
              <textarea rows={5} maxLength={1600} className={cn(fieldClass, "py-2")} value={f.content} onChange={(e) => set({ content: e.target.value })} />
            </div>
          </Field>
        )}

        <div className="rounded-xl border border-line p-4 space-y-3">
          <Field label="Recipients" error={errors.target} hint={recipientsLabel}>
            <NativeSelect value={f.targetMode} onChange={(e) => set({ targetMode: e.target.value })}>
              <option value="all">All contacts</option>
              <option value="tagged">Contacts with a tag</option>
              <option value="ids">Specific contacts</option>
            </NativeSelect>
          </Field>
          {f.targetMode === "tagged" ? (
            <Field label="Tag"><SingleTagInput inputClassName={inputCls} value={f.targetTag} onChange={(targetTag) => set({ targetTag })} tags={knownTags} placeholder="e.g. customer" /></Field>
          ) : null}
          {f.targetMode === "ids" ? (
            <AsyncContactPicker accountId={accountId} selected={f.targetContacts} onChange={(targetContacts) => set({ targetContacts })} />
          ) : null}
        </div>

        <Field label="Send time (optional)" error={errors.scheduled} hint="Leave empty to save a draft you send manually.">
          <DateTimePicker aria-label="Send time" value={f.scheduled} placeholder="Not scheduled" onChange={(scheduled) => set({ scheduled })} />
        </Field>
      </fieldset>
    </FormDialog>
  );
}
