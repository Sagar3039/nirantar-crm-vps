import { useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { FormDialog, Field, NativeSelect, Segmented } from "@/components/app/kit";
import { useTranslation } from "@/i18n/react";
import { formatDate } from "@/i18n/format";

const DAYS = [0, 1, 2, 3, 4, 5, 6];
/** Short weekday name, 0 = Sunday (2023-01-01 was a Sunday). */
const dayName = (i) => formatDate(Date.UTC(2023, 0, 1 + i), { weekday: "short", timeZone: "UTC" });
const CHANNELS = [
  { key: "sms", label: "SMS" },
  { key: "whatsapp", label: "WhatsApp" },
  { key: "email", label: "Email" }, // i18n-ignore: English fallback; shown through marketing:aiAgents.channel
];

const browserTz = () => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; }
};

export function emptyAgent() {
  return {
    name: "",
    status: "paused",
    channels: ["sms"],
    mode: "suggest",
    prompt: "",
    knowledge: { text: "", faqs: [], urls: [] },
    business_hours: { enabled: false, timezone: browserTz(), days: [1, 2, 3, 4, 5], start: "09:00", end: "17:00" },
    max_auto_replies_per_contact_per_day: 5,
    handoff_keywords: ["human", "agent", "person"],
  };
}

function toForm(agent) {
  const base = emptyAgent();
  if (!agent) return base;
  return {
    ...base,
    ...agent,
    knowledge: { ...base.knowledge, ...(agent.knowledge || {}) },
    business_hours: { ...base.business_hours, ...(agent.business_hours || {}) },
  };
}

/** Create / edit one Conversation AI agent. onSave(agentPayload) must persist it (via aiAgentSave). */
export default function AgentEditorDialog({ open, onOpenChange, agent, onSave }) {
  const { t } = useTranslation("marketing");
  const [form, setForm] = useState(() => toForm(agent));
  const [urlsText, setUrlsText] = useState("");
  const [keywordsText, setKeywordsText] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    const f = toForm(agent);
    setForm(f);
    setUrlsText((f.knowledge.urls || []).join("\n"));
    setKeywordsText((f.handoff_keywords || []).join(", "));
    setError("");
  }, [open, agent]);

  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const setKnowledge = (patch) => setForm((f) => ({ ...f, knowledge: { ...f.knowledge, ...patch } }));
  const setHours = (patch) => setForm((f) => ({ ...f, business_hours: { ...f.business_hours, ...patch } }));
  const toggleIn = (list, v) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  const faqs = form.knowledge.faqs || [];
  const setFaq = (i, patch) => setKnowledge({ faqs: faqs.map((f, j) => (j === i ? { ...f, ...patch } : f)) });

  const submit = async () => {
    if (!form.name.trim()) return setError(t("aiAgents.needName"));
    if (!form.channels.length) return setError(t("aiAgents.needChannel"));
    const urls = urlsText.split(/\s+/).map((u) => u.trim()).filter(Boolean);
    if (urls.length > 5) return setError(t("aiAgents.tooManyUrls", { max: 5 }));
    setSaving(true);
    setError("");
    try {
      await onSave({
        ...form,
        knowledge: { text: form.knowledge.text, faqs: faqs.filter((f) => f.q?.trim() && f.a?.trim()), urls },
        handoff_keywords: keywordsText.split(",").map((k) => k.trim()).filter(Boolean),
      });
    } catch (err) {
      setError(err?.message || t("aiAgents.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title={agent ? t("aiAgents.editTitle", { name: agent.name }) : t("aiAgents.newTitle")}
      description={t("aiAgents.description")}
      onSubmit={submit}
      submitText={agent ? t("aiAgents.save") : t("aiAgents.create")}
      submitting={saving}
      footerStart={error ? <p role="alert" className="text-[12px] text-red-400">{error}</p> : null}
    >
      <div className="space-y-5">
        <Field label={t("aiAgents.name")} required>
          <Input autoComplete="off" value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder={t("aiAgents.namePlaceholder")} />
        </Field>

        <fieldset className="space-y-2">
          <legend className="text-[12.5px] font-medium text-ink-2">{t("aiAgents.channels")}</legend>
          <div className="flex flex-wrap gap-4">
            {CHANNELS.map((c) => (
              <label key={c.key} className="flex items-center gap-2 text-[13.5px] text-ink-2">
                <input type="checkbox" className="h-4 w-4 accent-[#2563eb]" checked={form.channels.includes(c.key)} onChange={() => set({ channels: toggleIn(form.channels, c.key) })} />
                {t(`aiAgents.channel.${c.key}`, { defaultValue: c.label })}
              </label>
            ))}
          </div>
        </fieldset>

        <div className="space-y-1.5">
          <p className="text-[12.5px] font-medium text-ink-2">{t("aiAgents.replyMode")}</p>
          <Segmented
            aria-label={t("aiAgents.replyMode")}
            items={[{ key: "suggest", label: t("aiAgents.mode.suggest") }, { key: "auto", label: t("aiAgents.mode.auto") }]}
            value={form.mode}
            onChange={(mode) => set({ mode })}
          />
          <p className="text-[12px] text-ink-3">
            {form.mode === "auto"
              ? t("aiAgents.mode.autoHint")
              : t("aiAgents.mode.suggestHint")}
          </p>
        </div>

        <Field label={t("aiAgents.instructions")} hint={t("aiAgents.instructionsHint")}>
          <Textarea className="min-h-[96px]" value={form.prompt} onChange={(e) => set({ prompt: e.target.value })} placeholder={t("aiAgents.instructionsPlaceholder")} />
        </Field>

        <Field label={t("aiAgents.business")} hint={t("aiAgents.businessHint")}>
          <Textarea className="min-h-[120px]" value={form.knowledge.text} onChange={(e) => setKnowledge({ text: e.target.value })} />
        </Field>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-[12.5px] font-medium text-ink-2">{t("aiAgents.faqs")}</p>
            <Button type="button" size="sm" variant="ghost" onClick={() => setKnowledge({ faqs: [...faqs, { q: "", a: "" }] })}>
              <Plus aria-hidden="true" /> {t("aiAgents.addFaq")}
            </Button>
          </div>
          {faqs.length === 0 ? <p className="text-[12px] text-ink-3">{t("aiAgents.noFaqs")}</p> : null}
          {faqs.map((f, i) => (
            <div key={i} className="grid gap-2 rounded-lg border border-line p-3 sm:grid-cols-[1fr_1.4fr_auto]">
              <Input aria-label={t("aiAgents.questionN", { n: i + 1 })} placeholder={t("aiAgents.question")} value={f.q} onChange={(e) => setFaq(i, { q: e.target.value })} />
              <Input aria-label={t("aiAgents.answerN", { n: i + 1 })} placeholder={t("aiAgents.answer")} value={f.a} onChange={(e) => setFaq(i, { a: e.target.value })} />
              <Button type="button" size="icon" variant="ghost" aria-label={t("aiAgents.removeFaq", { n: i + 1 })} onClick={() => setKnowledge({ faqs: faqs.filter((_, j) => j !== i) })}>
                <Trash2 aria-hidden="true" />
              </Button>
            </div>
          ))}
        </div>

        <Field label={t("aiAgents.pages")} hint={t("aiAgents.pagesHint", { max: 5 })}>
          <Textarea className="min-h-[72px] font-mono text-[12.5px]" value={urlsText} onChange={(e) => setUrlsText(e.target.value)} placeholder="https://example.com/faq" />
        </Field>

        <div className="space-y-3 rounded-lg border border-line p-4">
          <label className="flex items-center gap-2 text-[13.5px] font-medium text-ink-2">
            <input type="checkbox" className="h-4 w-4 accent-[#2563eb]" checked={form.business_hours.enabled} onChange={(e) => setHours({ enabled: e.target.checked })} />
            {t("aiAgents.hoursOnly")}
          </label>
          {form.business_hours.enabled ? (
            <>
              <div className="flex flex-wrap gap-3">
                {DAYS.map((d, i) => (
                  <label key={i} className="flex items-center gap-1.5 text-[12.5px] text-ink-2">
                    <input type="checkbox" className="h-4 w-4 accent-[#2563eb]" checked={form.business_hours.days.includes(i)} onChange={() => setHours({ days: toggleIn(form.business_hours.days, i).sort() })} />
                    {dayName(d)}
                  </label>
                ))}
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label={t("aiAgents.opens")}>
                  <Input type="time" value={form.business_hours.start} onChange={(e) => setHours({ start: e.target.value })} />
                </Field>
                <Field label={t("aiAgents.closes")}>
                  <Input type="time" value={form.business_hours.end} onChange={(e) => setHours({ end: e.target.value })} />
                </Field>
                <Field label={t("aiAgents.timeZone")}>
                  <Input value={form.business_hours.timezone} onChange={(e) => setHours({ timezone: e.target.value })} placeholder="America/New_York" /> {/* i18n-ignore: time zone id */}
                </Field>
              </div>
            </>
          ) : null}
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("aiAgents.handoff")} hint={t("aiAgents.handoffHint")}>
            <Input value={keywordsText} onChange={(e) => setKeywordsText(e.target.value)} />
          </Field>
          <Field label={t("aiAgents.dailyCap")}>
            <Input type="number" min={0} max={50} value={form.max_auto_replies_per_contact_per_day} onChange={(e) => set({ max_auto_replies_per_contact_per_day: e.target.value === "" ? "" : Number(e.target.value) })} />
          </Field>
        </div>

        <Field label={t("aiAgents.status")}>
          <NativeSelect value={form.status} onChange={(e) => set({ status: e.target.value })}>
            <option value="paused">{t("aiAgents.paused")}</option>
            <option value="active">{t("aiAgents.active")}</option>
          </NativeSelect>
        </Field>
      </div>
    </FormDialog>
  );
}
