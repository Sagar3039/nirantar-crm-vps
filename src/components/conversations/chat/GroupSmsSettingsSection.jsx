import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { Section } from "@/components/app/kit";
import { getGroupSmsSettings, saveGroupSmsSettings } from "@/lib/groupSmsApi";
import { useTranslation } from "@/i18n/react";

/** Conversations > Settings: group text messages on / off (admins). Left out when the server has none. */
export default function GroupSmsSettingsSection({ accountId }) {
  const { t } = useTranslation("conversations");
  const [s, setS] = useState(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let live = true;
    setS(null);
    getGroupSmsSettings(accountId).then((r) => { if (live) setS(r); }).catch(() => {});
    return () => { live = false; };
  }, [accountId]);
  if (!s) return null;
  const toggle = async (on) => {
    setSaving(true);
    try {
      setS(await saveGroupSmsSettings(accountId, on));
    } catch (err) {
      toast.error(err?.message || t("teamChat.errors.save"));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Section title={t("groupSms.title")} description={t("groupSms.settings_hint")}>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <label htmlFor="conv-group-sms" className="text-[13px] font-medium text-ink-2">{t("groupSms.settings_label")}</label>
          <p id="conv-group-sms-hint" className="mt-0.5 text-[12px] text-ink-3">
            {s.numbers.length ? t("groupSms.settings_numbers", { numbers: s.numbers.join(", ") }) : t("groupSms.no_numbers")}
            {!s.can_edit && ` ${t("groupSms.settings_admin")}`}
          </p>
        </div>
        <Switch id="conv-group-sms" aria-describedby="conv-group-sms-hint" checked={s.enabled} disabled={!s.can_edit || saving} onCheckedChange={toggle} />
      </div>
    </Section>
  );
}
