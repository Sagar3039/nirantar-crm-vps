import { useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Page, PageHeader, Section, StatusPill } from "@/components/app/kit";
import { toast } from "sonner";
import { getTwilioStatus, setDefaultTwilioNumber } from "@/lib/twilioCredentialsService";
import { useTranslation } from "@/i18n/react";
import GroupSmsSettingsSection from "@/components/conversations/chat/GroupSmsSettingsSection";
import SlaSettingsSection from "@/components/conversations/SlaSettingsSection";

/**
 * markReadOnOpen / onMarkReadOnOpenChange: the person's own "Mark conversations as read when I open them"
 * (Users/{uid}.conversation_prefs, off by default). The section is left out when the page does not pass the handler.
 */
export default function ConversationSettingsView({ accountId, numbers = [], markReadOnOpen = false, onMarkReadOnOpenChange }) {
  const { t } = useTranslation("conversations");
  const [status, setStatus] = useState(null);
  const [defaultNumber, setLocalDefaultNumber] = useState("");
  const [saving, setSaving] = useState(false);
  const [savingPref, setSavingPref] = useState(false);

  const changeMarkReadOnOpen = async (on) => {
    setSavingPref(true);
    try {
      await onMarkReadOnOpenChange(on);
      toast.success(on ? t("tools.settings.mark_read_on") : t("tools.settings.mark_read_off"));
    } catch (err) {
      console.warn("Saving the inbox preference failed:", err?.message || err);
      toast.error(t("tools.settings.pref_save_failed"));
    } finally {
      setSavingPref(false);
    }
  };

  useEffect(() => {
    getTwilioStatus(accountId).then((s) => {
      setStatus(s);
      setLocalDefaultNumber(s.default_number || "");
    }).catch(err => { console.error('Failed to load Twilio status:', err); });
  }, [accountId]);

  const save = async () => {
    if (!status?.connected) return toast.error(t("tools.settings.connect_provider_first"));
    setSaving(true);
    try {
      await setDefaultTwilioNumber(accountId, defaultNumber);
      toast.success(t("tools.settings.default_saved"));
    } catch (err) {
      toast.error(err.message || t("tools.settings.default_save_failed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Page width="narrow">
      <PageHeader as="h2" title={t("tools.settings.title")} description={onMarkReadOnOpenChange ? t("tools.settings.description_with_reading") : t("tools.settings.description")} />

      <Section title={t("tools.settings.sending_number")} description={t("tools.settings.sending_number_hint")}>
        <div className="space-y-4">
          <div>
            <label htmlFor="conv-default-number" className="mb-1.5 block text-[12.5px] font-medium text-ink-2">{t("tools.settings.default_sending_number")}</label>
            <select
              id="conv-default-number"
              value={defaultNumber}
              onChange={(e) => setLocalDefaultNumber(e.target.value)}
              className="h-9 w-full rounded-lg border border-line-2 bg-surface-2 px-3 text-[13px] text-ink tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
            >
              <option value="">{t("tools.settings.system_default")}</option>
              {numbers.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </div>
          <div className="flex items-center gap-2 text-[12.5px] text-ink-3">
            {t("tools.settings.provider")}
            <StatusPill tone={status?.connected ? "green" : "amber"}>{status?.connected ? t("tools.settings.connected") : t("tools.settings.not_connected")}</StatusPill>
            {status?.account_sid_masked && <span className="font-mono text-[11.5px] text-ink-4">{status.account_sid_masked}</span>}
          </div>
          <div className="flex justify-end border-t border-line pt-4">
            <Button size="sm" onClick={save} disabled={saving}>
              {saving ? t("common:status.saving") : t("tools.settings.save_settings")}
            </Button>
          </div>
        </div>
      </Section>

      <SlaSettingsSection accountId={accountId} />

      <GroupSmsSettingsSection accountId={accountId} />

      {onMarkReadOnOpenChange && (
        <Section title={t("tools.settings.reading")} description={t("tools.settings.reading_hint")}>
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <label htmlFor="conv-mark-read-on-open" className="text-[13px] font-medium text-ink-2">
                {t("tools.settings.mark_read_on_open")}
              </label>
              <p id="conv-mark-read-on-open-hint" className="mt-0.5 text-[12px] text-ink-3">
                {t("tools.settings.mark_read_on_open_hint")}
              </p>
            </div>
            <Switch
              id="conv-mark-read-on-open"
              checked={Boolean(markReadOnOpen)}
              onCheckedChange={changeMarkReadOnOpen}
              disabled={savingPref}
              aria-describedby="conv-mark-read-on-open-hint"
              className="mt-0.5"
            />
          </div>
        </Section>
      )}
    </Page>
  );
}
