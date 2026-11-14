import { useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { FormDialog, Field, NativeSelect, Segmented } from "@/components/app/kit";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const CHANNELS = [
  { key: "sms", label: "SMS" },
  { key: "whatsapp", label: "WhatsApp" },
  { key: "email", label: "Email" },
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
    if (!form.name.trim()) return setError("Give the agent a name.");
    if (!form.channels.length) return setError("Choose at least one channel.");
    const urls = urlsText.split(/\s+/).map((u) => u.trim()).filter(Boolean);
    if (urls.length > 5) return setError("Add at most 5 knowledge URLs.");
    setSaving(true);
    setError("");
    try {
      await onSave({
        ...form,
        knowledge: { text: form.knowledge.text, faqs: faqs.filter((f) => f.q?.trim() && f.a?.trim()), urls },
        handoff_keywords: keywordsText.split(",").map((k) => k.trim()).filter(Boolean),
      });
    } catch (err) {
      setError(err?.message || "Could not save the agent.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title={agent ? `Edit ${agent.name}` : "New Agent"}
      description="The agent reads inbound messages on the channels you pick and drafts or sends replies from what you teach it here."
      onSubmit={submit}
      submitText={agent ? "Save Agent" : "Create Agent"}
      submitting={saving}
      footerStart={error ? <p role="alert" className="text-[12px] text-red-400">{error}</p> : null}
    >
      <div className="space-y-5">
        <Field label="Name" required>
          <Input autoComplete="off" value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="Front desk assistant" />
        </Field>

        <fieldset className="space-y-2">
          <legend className="text-[12.5px] font-medium text-ink-2">Channels</legend>
          <div className="flex flex-wrap gap-4">
            {CHANNELS.map((c) => (
              <label key={c.key} className="flex items-center gap-2 text-[13.5px] text-ink-2">
                <input type="checkbox" className="h-4 w-4 accent-[#2563eb]" checked={form.channels.includes(c.key)} onChange={() => set({ channels: toggleIn(form.channels, c.key) })} />
                {c.label}
              </label>
            ))}
          </div>
        </fieldset>

        <div className="space-y-1.5">
          <p className="text-[12.5px] font-medium text-ink-2">Reply mode</p>
          <Segmented
            aria-label="Reply mode"
            items={[{ key: "suggest", label: "Suggest replies" }, { key: "auto", label: "Auto-reply" }]}
            value={form.mode}
            onChange={(mode) => set({ mode })}
          />
          <p className="text-[12px] text-ink-3">
            {form.mode === "auto"
              ? "Replies are sent on their own inside business hours. Handoff keywords, Do Not Disturb and the daily limit turn a reply into a suggestion instead."
              : "Every reply waits in Suggestions for a team member to send, edit or dismiss."}
          </p>
        </div>

        <Field label="Instructions" hint="Tone, what to ask for, what never to promise. Customers never see this text.">
          <Textarea className="min-h-[96px]" value={form.prompt} onChange={(e) => set({ prompt: e.target.value })} placeholder="Be warm and brief. Ask for the patient's name and preferred day before suggesting a booking." />
        </Field>

        <Field label="Business information" hint="Hours, services, prices, policies. The agent answers only from what you write here, the FAQs and the pages below.">
          <Textarea className="min-h-[120px]" value={form.knowledge.text} onChange={(e) => setKnowledge({ text: e.target.value })} />
        </Field>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-[12.5px] font-medium text-ink-2">FAQs</p>
            <Button type="button" size="sm" variant="ghost" onClick={() => setKnowledge({ faqs: [...faqs, { q: "", a: "" }] })}>
              <Plus aria-hidden="true" /> Add FAQ
            </Button>
          </div>
          {faqs.length === 0 ? <p className="text-[12px] text-ink-3">No FAQs yet.</p> : null}
          {faqs.map((f, i) => (
            <div key={i} className="grid gap-2 rounded-lg border border-line p-3 sm:grid-cols-[1fr_1.4fr_auto]">
              <Input aria-label={`Question ${i + 1}`} placeholder="Question" value={f.q} onChange={(e) => setFaq(i, { q: e.target.value })} />
              <Input aria-label={`Answer ${i + 1}`} placeholder="Answer" value={f.a} onChange={(e) => setFaq(i, { a: e.target.value })} />
              <Button type="button" size="icon" variant="ghost" aria-label={`Remove FAQ ${i + 1}`} onClick={() => setKnowledge({ faqs: faqs.filter((_, j) => j !== i) })}>
                <Trash2 aria-hidden="true" />
              </Button>
            </div>
          ))}
        </div>

        <Field label="Knowledge pages" hint="Up to 5 public URLs, one per line. Their text is fetched when you save and when you click Refresh Pages.">
          <Textarea className="min-h-[72px] font-mono text-[12.5px]" value={urlsText} onChange={(e) => setUrlsText(e.target.value)} placeholder="https://example.com/faq" />
        </Field>

        <div className="space-y-3 rounded-lg border border-line p-4">
          <label className="flex items-center gap-2 text-[13.5px] font-medium text-ink-2">
            <input type="checkbox" className="h-4 w-4 accent-[#2563eb]" checked={form.business_hours.enabled} onChange={(e) => setHours({ enabled: e.target.checked })} />
            Only auto-reply during business hours
          </label>
          {form.business_hours.enabled ? (
            <>
              <div className="flex flex-wrap gap-3">
                {DAYS.map((d, i) => (
                  <label key={d} className="flex items-center gap-1.5 text-[12.5px] text-ink-2">
                    <input type="checkbox" className="h-4 w-4 accent-[#2563eb]" checked={form.business_hours.days.includes(i)} onChange={() => setHours({ days: toggleIn(form.business_hours.days, i).sort() })} />
                    {d}
                  </label>
                ))}
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Opens">
                  <Input type="time" value={form.business_hours.start} onChange={(e) => setHours({ start: e.target.value })} />
                </Field>
                <Field label="Closes">
                  <Input type="time" value={form.business_hours.end} onChange={(e) => setHours({ end: e.target.value })} />
                </Field>
                <Field label="Time zone">
                  <Input value={form.business_hours.timezone} onChange={(e) => setHours({ timezone: e.target.value })} placeholder="America/New_York" />
                </Field>
              </div>
            </>
          ) : null}
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Handoff keywords" hint="Comma separated. A message containing one is left for a person.">
            <Input value={keywordsText} onChange={(e) => setKeywordsText(e.target.value)} />
          </Field>
          <Field label="Auto-replies per contact per day">
            <Input type="number" min={0} max={50} value={form.max_auto_replies_per_contact_per_day} onChange={(e) => set({ max_auto_replies_per_contact_per_day: e.target.value === "" ? "" : Number(e.target.value) })} />
          </Field>
        </div>

        <Field label="Status">
          <NativeSelect value={form.status} onChange={(e) => set({ status: e.target.value })}>
            <option value="paused">Paused</option>
            <option value="active">Active</option>
          </NativeSelect>
        </Field>
      </div>
    </FormDialog>
  );
}
