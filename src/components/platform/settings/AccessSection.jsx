import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Field, Section, StatusPill, fieldClass } from "@/components/app/kit";
import { Notice } from "@/components/settings/email/parts";
import { SaveBar, SwitchRow, useReportDirty } from "./parts";
import { accessForm, accessToSave, MAINTENANCE_MAX } from "@/lib/platformSettingsModel";
import { useTranslation } from "@/i18n/react";

/**
 * Sign-ups & Maintenance (SystemSettings/platform_config). Enforced on the server (functions/src/agency/platform.js):
 *   allowSelfRegistration=false  sign-up refuses to create a new agency; invited people still join
 *   maintenanceMode=true         sign-in is refused for all but platform admins, browser writes are blocked
 *                                (firestore.rules writesAllowed), every workspace shows the banner
 */
export default function AccessSection({ config }) {
  const { t } = useTranslation("platform");
  const stored = accessForm(config.data);
  const [form, setForm] = useState(stored);
  const [saving, setSaving] = useState(false);
  const storedKey = JSON.stringify(stored);
  useEffect(() => { setForm(JSON.parse(storedKey)); }, [storedKey]);
  const dirty = JSON.stringify(form) !== storedKey;
  useReportDirty("access", dirty);
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));

  const submit = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await config.save(accessToSave(form));
      toast.success(form.maintenanceMode ? t("settings.access.saved_maintenance") : t("settings.access.saved"));
    } catch (err) {
      toast.error(err?.message || t("settings.save_failed"));
    } finally {
      setSaving(false);
    }
  };

  const turningOn = form.maintenanceMode && !stored.maintenanceMode;
  return (
    <Section
      title={t("settings.access.title")}
      description={t("settings.access.description")}
      actions={stored.maintenanceMode ? <StatusPill tone="amber">{t("settings.access.maintenance_on")}</StatusPill> : <StatusPill tone="green">{t("settings.access.open")}</StatusPill>}
      flush
    >
      <form onSubmit={submit} noValidate aria-label={t("settings.access.form_label")}>
        <div className="divide-y divide-line border-t border-line">
          <SwitchRow
            id="ps-signup"
            label={t("settings.access.signups_label")}
            description={t("settings.access.signups_description")}
            checked={form.allowSelfRegistration}
            onChange={(v) => set({ allowSelfRegistration: v })}
            disabled={saving}
          />
          <SwitchRow
            id="ps-maint"
            label={t("settings.access.maintenance_label")}
            description={t("settings.access.maintenance_description")}
            checked={form.maintenanceMode}
            onChange={(v) => set({ maintenanceMode: v })}
            disabled={saving}
          >
            {turningOn && (
              <div className="mt-3"><Notice tone="amber"><p>{t("settings.access.lockout_warning")}</p></Notice></div>
            )}
          </SwitchRow>
          <div className="px-5 py-4">
            <Field id="ps-maint-msg" label={t("settings.access.message_label")} hint={t("settings.access.message_hint", { length: form.maintenanceMessage.length, max: MAINTENANCE_MAX })}>
              <textarea
                rows={3}
                maxLength={MAINTENANCE_MAX}
                disabled={saving}
                value={form.maintenanceMessage}
                onChange={(e) => set({ maintenanceMessage: e.target.value })}
                placeholder={t("settings.access.message_placeholder")}
                className={`${fieldClass} resize-y py-2 leading-5`}
              />
            </Field>
          </div>
        </div>
        <SaveBar dirty={dirty} saving={saving} onDiscard={() => setForm(stored)} />
      </form>
    </Section>
  );
}
