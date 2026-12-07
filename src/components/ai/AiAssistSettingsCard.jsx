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
import { useTranslation } from "@/i18n/react";

export default function AiAssistSettingsCard({ accountId }) {
  const { t } = useTranslation("ai");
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
      toast.success(t("assist.settings.saved"));
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setSaving(false);
    }
  };
  const notReady = !status.configured || !status.plan?.included ? unavailableReason({ ...status, enabled: true }) : null;
  return (
    <Section title={t("assist.settings.title")} description={t("assist.settings.description")}>
      <div className="space-y-4">
        {notReady ? <p className="text-[12.5px] text-amber-300">{notReady}</p> : null}
        <Field label={t("assist.settings.enabled_label")} hint={t("assist.settings.enabled_hint")} layout="row">
          <Switch checked={form.enabled !== false} disabled={saving} onCheckedChange={(v) => { const next = { ...form, enabled: v }; setForm(next); save(next); }} aria-label={t("assist.settings.enabled_aria")} />
        </Field>
        <Field label={t("assist.settings.brand_voice")} hint={t("assist.settings.brand_voice_hint")}>
          <Textarea rows={3} maxLength={2000} value={form.brand_voice || ""} onChange={(e) => set({ brand_voice: e.target.value })} />
        </Field>
        <Field label={t("assist.settings.business")} hint={t("assist.settings.business_hint")}>
          <Textarea rows={2} maxLength={1500} value={form.business_description || ""} onChange={(e) => set({ business_description: e.target.value })} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t("assist.settings.language")} hint={t("assist.settings.language_hint")}>
            <Input maxLength={40} value={form.default_language || ""} onChange={(e) => set({ default_language: e.target.value })} placeholder={t("assist.settings.language_placeholder")} />
          </Field>
          <Field label={t("assist.settings.signature")} hint={t("assist.settings.signature_hint")}>
            {/* i18n-ignore: sample value */}
            <Input maxLength={300} value={form.signature || ""} onChange={(e) => set({ signature: e.target.value })} placeholder="Team Glow Salon" />
          </Field>
        </div>
        <div><Button onClick={() => save()} disabled={saving}>{saving ? t("common:status.saving") : t("assist.settings.save")}</Button></div>
      </div>
    </Section>
  );
}
