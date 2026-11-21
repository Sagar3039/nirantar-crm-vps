import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Loader2, Plus, RefreshCw, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState, Field, FormDialog, NativeSelect, Section, StatusPill } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { whatsappCall } from "@/lib/whatsappApi";
import {
  TEMPLATE_LANGUAGES, categoryLabel, draftProblems, draftVariables, slugTemplateName, statusLabel, templateStatusTone, templatePreview,
} from "@/lib/whatsappModel";
import { useWhatsAppTemplates } from "@/components/whatsapp/useWhatsApp";

const EMPTY = { name: "", language: "en", category: "UTILITY", header_text: "", header_example: "", body: "", body_examples: [], footer: "", buttons: [] };
const BUTTON_TYPES = [
  { value: "QUICK_REPLY", label: "Quick reply" },
  { value: "URL", label: "Link" },
  { value: "PHONE_NUMBER", label: "Call a number" },
];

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
      toast.success(`"${res?.template?.name || "Template"}" was sent to Meta for review. Its status updates here when Meta decides.`);
      setD(EMPTY);
      onOpenChange(false);
      onCreated?.();
    } catch (err) {
      toast.error(err?.message || "Couldn't create the template.");
    } finally {
      setSaving(false);
    }
  };
  const setButton = (i, patch) => set({ buttons: d.buttons.map((b, k) => (k === i ? { ...b, ...patch } : b)) });

  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => !saving && onOpenChange(v)}
      title="New WhatsApp template"
      description="Meta reviews every template before it can be sent. Use {{1}}, {{2}}… for the parts that change per message, and give a sample for each."
      onSubmit={submit}
      submitText="Submit for Review"
      submitting={saving}
      submitDisabled={problems.length > 0}
      size="lg"
    >
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Name" hint={d.name ? `Saved as ${slugTemplateName(d.name) || "…"}` : "Lowercase letters, numbers and _"} required id="wat-name">
            <Input id="wat-name" value={d.name} maxLength={100} onChange={(e) => set({ name: e.target.value })} placeholder="order_update" />
          </Field>
          <Field label="Language" id="wat-lang">
            <NativeSelect id="wat-lang" value={d.language} onChange={(e) => set({ language: e.target.value })}>
              {TEMPLATE_LANGUAGES.map((l) => <option key={l.value} value={l.value}>{l.label} ({l.value})</option>)}
            </NativeSelect>
          </Field>
          <Field label="Category" hint="Utility: about an order or account. Marketing: offers and news." id="wat-cat">
            <NativeSelect id="wat-cat" value={d.category} onChange={(e) => set({ category: e.target.value })}>
              <option value="UTILITY">Utility</option>
              <option value="MARKETING">Marketing</option>
            </NativeSelect>
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Header (optional)" hint="Up to 60 characters, at most one variable {{1}}." id="wat-header">
            <Input id="wat-header" value={d.header_text} maxLength={60} onChange={(e) => set({ header_text: e.target.value })} placeholder="Order {{1}}" />
          </Field>
          {headerVars.length > 0 && (
            <Field label="Sample for the header {{1}}" id="wat-header-ex">
              <Input id="wat-header-ex" value={d.header_example} maxLength={60} onChange={(e) => set({ header_example: e.target.value })} placeholder="#1042" />
            </Field>
          )}
        </div>
        <Field label="Body" required hint={`${d.body.length} / 1,024 characters`} id="wat-body">
          <Textarea id="wat-body" rows={5} value={d.body} maxLength={1024} onChange={(e) => set({ body: e.target.value })} placeholder="Hi {{1}}, your order {{2}} has shipped and should reach you by {{3}}." />
        </Field>
        {vars.length > 0 && (
          <div className="grid gap-3 sm:grid-cols-2">
            {vars.map((n) => (
              <Field key={n} label={`Sample for {{${n}}}`} id={`wat-ex-${n}`}>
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
        <Field label="Footer (optional)" hint="Up to 60 characters, no variables." id="wat-footer">
          <Input id="wat-footer" value={d.footer} maxLength={60} onChange={(e) => set({ footer: e.target.value })} placeholder="Reply STOP to unsubscribe" />
        </Field>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-[12.5px] font-medium text-ink-2">Buttons (optional)</p>
            {d.buttons.length < 3 && (
              <Button type="button" variant="outline" size="sm" onClick={() => set({ buttons: [...d.buttons, { type: "QUICK_REPLY", text: "" }] })}>
                <Plus aria-hidden="true" /> Add Button
              </Button>
            )}
          </div>
          {d.buttons.map((b, i) => (
            <div key={i} className="grid gap-2 rounded-lg border border-line p-2 sm:grid-cols-[140px_1fr_1fr_auto]">
              <NativeSelect aria-label={`Button ${i + 1} type`} value={b.type} onChange={(e) => setButton(i, { type: e.target.value })}>
                {BUTTON_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
              </NativeSelect>
              <Input aria-label={`Button ${i + 1} label`} value={b.text} maxLength={25} placeholder="Label" onChange={(e) => setButton(i, { text: e.target.value })} />
              {b.type === "URL" ? (
                <div className="space-y-2">
                  <Input aria-label={`Button ${i + 1} link`} value={b.url || ""} placeholder="https://example.com/track/{{1}}" onChange={(e) => setButton(i, { url: e.target.value })} />
                  {/\{\{/.test(b.url || "") && <Input aria-label={`Button ${i + 1} link sample`} value={b.url_example || ""} placeholder="Sample end of the link, e.g. 1042" onChange={(e) => setButton(i, { url_example: e.target.value })} />}
                </div>
              ) : b.type === "PHONE_NUMBER" ? (
                <Input aria-label={`Button ${i + 1} phone number`} value={b.phone_number || ""} placeholder="+919876543210" onChange={(e) => setButton(i, { phone_number: e.target.value })} />
              ) : <span />}
              <Button type="button" variant="ghost" size="sm" aria-label={`Remove button ${i + 1}`} onClick={() => set({ buttons: d.buttons.filter((_, k) => k !== i) })}>
                <X aria-hidden="true" />
              </Button>
            </div>
          ))}
        </div>

        {d.body.trim() && (
          <div>
            <p className="mb-1 text-[12.5px] font-medium text-ink-2">Preview with your samples</p>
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
  const { loading, templates, syncedAt, error, reload } = useWhatsAppTemplates(accountId, true);
  const [syncing, setSyncing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(null);
  const sorted = useMemo(() => [...templates].sort((a, b) => String(a.name).localeCompare(String(b.name))), [templates]);

  const sync = async () => {
    setSyncing(true);
    try {
      const res = await whatsappCall("sync_templates", { accountId });
      toast.success(`${res?.count ?? 0} template${res?.count === 1 ? "" : "s"} loaded from WhatsApp`);
      await reload();
    } catch (err) {
      toast.error(err?.message || "Couldn't sync the templates.");
    } finally {
      setSyncing(false);
    }
  };

  const remove = async (t) => {
    const ok = await confirmAction({
      title: `Delete "${t.name}"?`,
      description: "It is deleted from your WhatsApp Business account too (every language of this name), and workflows or bulk sends using it will fail. Meta doesn't let you reuse the name for 30 days.",
      confirmText: "Delete Template",
      tone: "danger",
    });
    if (!ok) return;
    setBusy(t.id);
    try {
      await whatsappCall("delete_template", { accountId, templateId: t.id });
      toast.success("Template deleted");
      await reload();
    } catch (err) {
      toast.error(err?.message || "Couldn't delete the template.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <Section
      title="Message templates"
      description={`Approved templates can be sent at any time; free-form replies only within 24 hours of the customer's last message.${syncedAt ? ` Last synced ${new Date(syncedAt).toLocaleString()}.` : ""}`}
      actions={canManage ? (
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={sync} disabled={syncing}>
            {syncing ? <Loader2 aria-hidden="true" className="animate-spin" /> : <RefreshCw aria-hidden="true" />} Sync Templates
          </Button>
          <Button size="sm" onClick={() => setCreating(true)}><Plus aria-hidden="true" /> New Template</Button>
        </div>
      ) : null}
      flush
    >
      {error ? (
        <p role="alert" className="px-5 py-4 text-[13px] text-red-300">{error}</p>
      ) : loading ? (
        <p className="px-5 py-4 text-[13px] text-ink-3">Loading templates…</p>
      ) : sorted.length === 0 ? (
        <EmptyState compact title="No templates yet" body={canManage ? "Create a template, or sync the ones already in your WhatsApp Business account." : "An admin can create or sync templates here."} />
      ) : (
        <ul className="divide-y divide-line">
          {sorted.map((t) => (
            <li key={t.id} className="flex flex-wrap items-start gap-3 px-5 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[13px] text-ink">{t.name}</span>
                  <span className="text-[12px] text-ink-3">{t.language} · {categoryLabel(t.category)}</span>
                  <StatusPill tone={templateStatusTone(t.status)}>{statusLabel(t.status)}</StatusPill>
                  {t.quality_score && t.quality_score !== "UNKNOWN" && <span className="text-[11.5px] text-ink-4">Quality: {statusLabel(t.quality_score)}</span>}
                </div>
                {t.rejected_reason && <p className="mt-1 text-[12.5px] text-red-300">Rejected: {statusLabel(t.rejected_reason)}. Edit it in WhatsApp Manager or create a new one.</p>}
                {t.status === "APPROVED" && !t.sendable && t.not_sendable_reason && <p className="mt-1 text-[12.5px] text-ink-3">{t.not_sendable_reason}</p>}
                {t.needs_sync && <p className="mt-1 text-[12.5px] text-ink-3">Created outside this app: click Sync Templates to load its text.</p>}
                {t.preview && <p className="mt-1 line-clamp-2 whitespace-pre-wrap text-[12.5px] text-ink-2">{t.preview}</p>}
              </div>
              {canManage && (
                <Button variant="ghost" size="sm" aria-label={`Delete ${t.name}`} onClick={() => remove(t)} disabled={busy === t.id}>
                  {busy === t.id ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Trash2 aria-hidden="true" />}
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
