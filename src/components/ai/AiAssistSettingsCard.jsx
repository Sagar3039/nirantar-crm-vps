/**
 * AI Agents → AI Assistant (docs/vps/AI_ASSIST.md): switch the assistant on / off for this sub-account and describe the
 * brand voice the AI writes in. Admins edit; everyone else sees nothing here. Hidden unless VITE_AI_ASSIST=on.
 */
import React, { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Field, Section } from "@/components/app/kit";
import { saveAiSettings } from "@/lib/aiAssistApi";
import { errorText, unavailableReason } from "@/lib/aiAssistModel";
import { useAiAssistStatus } from "./useAiAssist";

export default function AiAssistSettingsCard({ accountId }) {
  const { flag, accountId: acc, status } = useAiAssistStatus(accountId);
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => { if (status?.can_manage && status.settings) setForm({ ...status.settings }); }, [status]);
  if (!flag || !acc || !status?.can_manage || !form) return null;
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const save = async (patch = form) => {
    setSaving(true);
    try {
      const out = await saveAiSettings(acc, { enabled: patch.enabled, brand_voice: patch.brand_voice, business_description: patch.business_description, default_language: patch.default_language, signature: patch.signature });
      setForm({ ...out.settings });
      toast.success("AI assistant settings saved");
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setSaving(false);
    }
  };
  const notReady = !status.configured || !status.plan?.included ? unavailableReason({ ...status, enabled: true }) : null;
  return (
    <Section title="AI Assistant" description="Suggests replies, rewrites text and summarises conversations across the CRM. It never sends anything: a person always reviews and clicks Send.">
      <div className="space-y-4">
        {notReady ? <p className="text-[12.5px] text-amber-300">{notReady}</p> : null}
        <Field label="AI assistant" hint="Off hides the AI buttons for everyone in this sub-account." layout="row">
          <Switch checked={form.enabled !== false} disabled={saving} onCheckedChange={(v) => { const next = { ...form, enabled: v }; setForm(next); save(next); }} aria-label="AI assistant on" />
        </Field>
        <Field label="Brand voice" hint="How your messages should sound, e.g. “Warm and short. Hinglish is fine on WhatsApp. Never use slang in email.”">
          <Textarea rows={3} maxLength={2000} value={form.brand_voice || ""} onChange={(e) => set({ brand_voice: e.target.value })} />
        </Field>
        <Field label="About the business" hint="One or two sentences: what you sell, to whom, where.">
          <Textarea rows={2} maxLength={1500} value={form.business_description || ""} onChange={(e) => set({ business_description: e.target.value })} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Default language" hint="English, Hindi, Bengali or any other.">
            <Input maxLength={40} value={form.default_language || ""} onChange={(e) => set({ default_language: e.target.value })} placeholder="English" />
          </Field>
          <Field label="Email sign-off" hint="Used when the AI writes an email.">
            <Input maxLength={300} value={form.signature || ""} onChange={(e) => set({ signature: e.target.value })} placeholder="Team Glow Salon" />
          </Field>
        </div>
        <div><Button onClick={() => save()} disabled={saving}>{saving ? "Saving…" : "Save AI Settings"}</Button></div>
      </div>
    </Section>
  );
}
