import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Loader2, Plus, RefreshCw, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SkeletonList } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState, Field, FormDialog, NativeSelect, Section, StatusPill } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { whatsappCall } from "@/lib/whatsappApi";
import {
  TEMPLATE_LANGUAGES, categoryLabel, draftProblems, draftVariables, slugTemplateName, statusLabel, templateStatusTone, templatePreview,
} from "@/lib/whatsappModel";
import { useWhatsAppTemplates } from "@/components/whatsapp/useWhatsApp";
import { useTranslation } from "@/i18n/react";
import { formatDateTime, formatNumber } from "@/i18n/format";

const EMPTY = { name: "", language: "en", category: "UTILITY", header_text: "", header_example: "", body: "", body_examples: [], footer: "", buttons: [] };
// Labels: settings:whatsapp.templates.button_types.<value>.
const BUTTON_TYPES = [
  { value: "QUICK_REPLY" },
  { value: "URL" },
  { value: "PHONE_NUMBER" },
];
// {{1}}-style template variables shown inside translated text.
const V = { v1: "{{1}}", v2: "{{2}}", v3: "{{3}}" };

/** The draft as the template will read (header / body / footer / buttons) with the samples filled in. */
function draftPreview(d) {
  const values = {};
  draftVariables(d.body).forEach((n) => { values[`body.${n}`] = d.body_examples[n - 1] || `{{${n}}}`; });
  if (d.header_example) values["header.1"] = d.header_example;
  return templatePreview({
    components: [
      ...(d.header_text ? [{ type: "HEADER", format: "TEXT", text: d.header_text }] : []),
      { type: "BODY", text: d.body },
      ...(d.footer ? [{ type: "FOOTER", text: d.footer }] : []),
      ...(d.buttons.length ? [{ type: "BUTTONS", buttons: d.buttons }] : []),
    ],
  }, values);
}

function CreateTemplateDialog({ open, onOpenChange, accountId, onCreated }) {
  const { t } = useTranslation("settings");
  const [d, setD] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const set = (patch) => setD((x) => ({ ...x, ...patch }));
  const vars = draftVariables(d.body);
  const headerVars = draftVariables(d.header_text);
  const problems = draftProblems(d);
  const touched = Boolean(d.name || d.body);

  const submit = async () => {
    setSaving(true);
    try {
      const res = await whatsappCall("create_template", { accountId, draft: { ...d, name: slugTemplateName(d.name) } });
      toast.success(t("whatsapp.templates.submitted", { name: res?.template?.name || t("whatsapp.templates.template") }));
      setD(EMPTY);
      onOpenChange(false);
      onCreated?.();
    } catch (err) {
      toast.error(err?.message || t("whatsapp.templates.create_failed"));
    } finally {
      setSaving(false);
    }
  };
  const setButton = (i, patch) => set({ buttons: d.buttons.map((b, k) => (k === i ? { ...b, ...patch } : b)) });

  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => !saving && onOpenChange(v)}
      title={t("whatsapp.templates.new_title")}
      description={t("whatsapp.templates.new_description", V)}
      onSubmit={submit}
      submitText={t("whatsapp.templates.submit")}
      submitting={saving}
      submitDisabled={problems.length > 0}
      size="lg"
    >
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label={t("whatsapp.templates.name")} hint={d.name ? t("whatsapp.templates.saved_as", { name: slugTemplateName(d.name) || "…" }) : t("whatsapp.templates.name_hint")} required id="wat-name">
            <Input id="wat-name" value={d.name} maxLength={100} onChange={(e) => set({ name: e.target.value })} placeholder="order_update" />
          </Field>
          <Field label={t("whatsapp.templates.language")} id="wat-lang">
            <NativeSelect id="wat-lang" value={d.language} onChange={(e) => set({ language: e.target.value })}>
              {TEMPLATE_LANGUAGES.map((l) => <option key={l.value} value={l.value}>{l.label} ({l.value})</option>)}
            </NativeSelect>
          </Field>
          <Field label={t("whatsapp.templates.category")} hint={t("whatsapp.templates.category_hint")} id="wat-cat">
            <NativeSelect id="wat-cat" value={d.category} onChange={(e) => set({ category: e.target.value })}>
              <option value="UTILITY">{t("whatsapp.templates.utility")}</option>
              <option value="MARKETING">{t("whatsapp.templates.marketing")}</option>
            </NativeSelect>
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t("whatsapp.templates.header")} hint={t("whatsapp.templates.header_hint", V)} id="wat-header">
            <Input id="wat-header" value={d.header_text} maxLength={60} onChange={(e) => set({ header_text: e.target.value })} placeholder={t("whatsapp.templates.header_placeholder", V)} />
          </Field>
          {headerVars.length > 0 && (
            <Field label={t("whatsapp.templates.header_sample", V)} id="wat-header-ex">
              <Input id="wat-header-ex" value={d.header_example} maxLength={60} onChange={(e) => set({ header_example: e.target.value })} placeholder="#1042" />
            </Field>
          )}
        </div>
        <Field label={t("whatsapp.templates.body")} required hint={t("whatsapp.templates.body_hint", { used: formatNumber(d.body.length), max: formatNumber(1024) })} id="wat-body">
          <Textarea id="wat-body" rows={5} value={d.body} maxLength={1024} onChange={(e) => set({ body: e.target.value })} placeholder={t("whatsapp.templates.body_placeholder", V)} />
        </Field>
        {vars.length > 0 && (
          <div className="grid gap-3 sm:grid-cols-2">
            {vars.map((n) => (
              <Field key={n} label={t("whatsapp.templates.sample_for", { variable: `{{${n}}}` })} id={`wat-ex-${n}`}>
                <Input
                  id={`wat-ex-${n}`}
                  value={d.body_examples[n - 1] || ""}
                  maxLength={200}
                  onChange={(e) => { const ex = [...d.body_examples]; ex[n - 1] = e.target.value; set({ body_examples: ex }); }}
                />
              </Field>
            ))}
          </div>
        )}
        <Field label={t("whatsapp.templates.footer")} hint={t("whatsapp.templates.footer_hint")} id="wat-footer">
          <Input id="wat-footer" value={d.footer} maxLength={60} onChange={(e) => set({ footer: e.target.value })} placeholder={t("whatsapp.templates.footer_placeholder")} />
        </Field>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-[12.5px] font-medium text-ink-2">{t("whatsapp.templates.buttons")}</p>
            {d.buttons.length < 3 && (
              <Button type="button" variant="outline" size="sm" onClick={() => set({ buttons: [...d.buttons, { type: "QUICK_REPLY", text: "" }] })}>
                <Plus aria-hidden="true" /> {t("whatsapp.templates.add_button")}
              </Button>
            )}
          </div>
          {d.buttons.map((b, i) => (
            <div key={i} className="grid gap-2 rounded-lg border border-line p-2 sm:grid-cols-[140px_1fr_1fr_auto]">
              <NativeSelect aria-label={t("whatsapp.templates.button_type", { n: i + 1 })} value={b.type} onChange={(e) => setButton(i, { type: e.target.value })}>
                {BUTTON_TYPES.map((bt) => <option key={bt.value} value={bt.value}>{t(`whatsapp.templates.button_types.${bt.value}`)}</option>)}
              </NativeSelect>
              <Input aria-label={t("whatsapp.templates.button_label", { n: i + 1 })} value={b.text} maxLength={25} placeholder={t("whatsapp.templates.label")} onChange={(e) => setButton(i, { text: e.target.value })} />
              {b.type === "URL" ? (
                <div className="space-y-2">
                  <Input aria-label={t("whatsapp.templates.button_link", { n: i + 1 })} value={b.url || ""} placeholder="https://example.com/track/{{1}}" onChange={(e) => setButton(i, { url: e.target.value })} />
                  {/\{\{/.test(b.url || "") && <Input aria-label={t("whatsapp.templates.button_link_sample", { n: i + 1 })} value={b.url_example || ""} placeholder={t("whatsapp.templates.link_sample_placeholder")} onChange={(e) => setButton(i, { url_example: e.target.value })} />}
                </div>
              ) : b.type === "PHONE_NUMBER" ? (
                <Input aria-label={t("whatsapp.templates.button_phone", { n: i + 1 })} value={b.phone_number || ""} placeholder="+919876543210" onChange={(e) => setButton(i, { phone_number: e.target.value })} />
              ) : <span />}
              <Button type="button" variant="ghost" size="sm" aria-label={t("whatsapp.templates.remove_button", { n: i + 1 })} onClick={() => set({ buttons: d.buttons.filter((_, k) => k !== i) })}>
                <X aria-hidden="true" />
              </Button>
            </div>
          ))}
        </div>

        {d.body.trim() && (
          <div>
            <p className="mb-1 text-[12.5px] font-medium text-ink-2">{t("whatsapp.templates.preview")}</p>
            <div className="whitespace-pre-wrap rounded-lg border border-emerald-500/20 bg-emerald-500/[0.06] px-3 py-2 text-[13px] text-ink">{draftPreview(d)}</div>
          </div>
        )}
        {touched && problems.length > 0 && (
          <ul className="list-disc space-y-0.5 pl-5 text-[12.5px] text-amber-300">
            {problems.map((p) => <li key={p}>{p}</li>)}
          </ul>
        )}
      </div>
    </FormDialog>
  );
}

/** Settings → WhatsApp → Templates: the connected WhatsApp Business account's message templates. */
export default function WhatsAppTemplatesManager({ accountId, canManage }) {
  const { t } = useTranslation("settings");
  const { loading, templates, syncedAt, error, reload } = useWhatsAppTemplates(accountId, true);
  const [syncing, setSyncing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(null);
  const sorted = useMemo(() => [...templates].sort((a, b) => String(a.name).localeCompare(String(b.name))), [templates]);

  const sync = async () => {
    setSyncing(true);
    try {
      const res = await whatsappCall("sync_templates", { accountId });
      toast.success(t("whatsapp.templates.synced", { count: res?.count ?? 0 }));
      await reload();
    } catch (err) {
      toast.error(err?.message || t("whatsapp.templates.sync_failed"));
    } finally {
      setSyncing(false);
    }
  };

  const remove = async (tpl) => {
    const ok = await confirmAction({
      title: t("whatsapp.templates.delete_title", { name: tpl.name }),
      description: t("whatsapp.templates.delete_body"),
      confirmText: t("whatsapp.templates.delete"),
      tone: "danger",
    });
    if (!ok) return;
    setBusy(tpl.id);
    try {
      await whatsappCall("delete_template", { accountId, templateId: tpl.id });
      toast.success(t("whatsapp.templates.deleted"));
      await reload();
    } catch (err) {
      toast.error(err?.message || t("whatsapp.templates.delete_failed"));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Section
      title={t("whatsapp.templates.title")}
      description={`${t("whatsapp.templates.description")}${syncedAt ? ` ${t("whatsapp.templates.last_synced", { when: formatDateTime(syncedAt) })}` : ""}`}
      actions={canManage ? (
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={sync} disabled={syncing}>
            {syncing ? <Loader2 aria-hidden="true" className="animate-spin" /> : <RefreshCw aria-hidden="true" />} {t("whatsapp.templates.sync")}
          </Button>
          <Button size="sm" onClick={() => setCreating(true)}><Plus aria-hidden="true" /> {t("whatsapp.templates.new")}</Button>
        </div>
      ) : null}
      flush
    >
      {error ? (
        <p role="alert" className="px-5 py-4 text-[13px] text-red-300">{error}</p>
      ) : loading ? (
        <SkeletonList rows={3} avatar={false} label={t("whatsapp.templates.loading")} />
      ) : sorted.length === 0 ? (
        <EmptyState compact title={t("whatsapp.templates.empty_title")} body={canManage ? t("whatsapp.templates.empty_body_admin") : t("whatsapp.templates.empty_body")} />
      ) : (
        <ul className="divide-y divide-line">
          {sorted.map((tpl) => (
            <li key={tpl.id} className="flex flex-wrap items-start gap-3 px-5 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[13px] text-ink">{tpl.name}</span>
                  <span className="text-[12px] text-ink-3">{tpl.language} · {categoryLabel(tpl.category)}</span>
                  <StatusPill tone={templateStatusTone(tpl.status)}>{statusLabel(tpl.status)}</StatusPill>
                  {tpl.quality_score && tpl.quality_score !== "UNKNOWN" && <span className="text-[11.5px] text-ink-4">{t("whatsapp.templates.quality", { quality: statusLabel(tpl.quality_score) })}</span>}
                </div>
                {tpl.rejected_reason && <p className="mt-1 text-[12.5px] text-red-300">{t("whatsapp.templates.rejected", { reason: statusLabel(tpl.rejected_reason) })}</p>}
                {tpl.status === "APPROVED" && !tpl.sendable && tpl.not_sendable_reason && <p className="mt-1 text-[12.5px] text-ink-3">{tpl.not_sendable_reason}</p>}
                {tpl.needs_sync && <p className="mt-1 text-[12.5px] text-ink-3">{t("whatsapp.templates.needs_sync")}</p>}
                {tpl.preview && <p className="mt-1 line-clamp-2 whitespace-pre-wrap text-[12.5px] text-ink-2">{tpl.preview}</p>}
              </div>
              {canManage && (
                <Button variant="ghost" size="sm" aria-label={t("whatsapp.templates.delete_label", { name: tpl.name })} onClick={() => remove(tpl)} disabled={busy === tpl.id}>
                  {busy === tpl.id ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Trash2 aria-hidden="true" />}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {canManage && <CreateTemplateDialog open={creating} onOpenChange={setCreating} accountId={accountId} onCreated={reload} />}
    </Section>
  );
}
