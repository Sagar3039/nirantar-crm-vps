import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Field, Section, StatusPill, fieldClass } from "@/components/app/kit";
import { Notice } from "@/components/settings/email/parts";
import { SaveBar, SwitchRow, useReportDirty } from "./parts";
import { accessForm, accessToSave, MAINTENANCE_MAX } from "@/lib/platformSettingsModel";

/**
 * Sign-ups & Maintenance (SystemSettings/platform_config). Enforced on the server (functions/src/agency/platform.js):
 *   allowSelfRegistration=false  sign-up refuses to create a new agency; invited people still join
 *   maintenanceMode=true         sign-in is refused for all but platform admins, browser writes are blocked
 *                                (firestore.rules writesAllowed), every workspace shows the banner
 */
export default function AccessSection({ config }) {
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
      toast.success(form.maintenanceMode ? "Saved. Maintenance mode is on within about 30 seconds." : "Saved. It applies within about 30 seconds.");
    } catch (err) {
      toast.error(err?.message || "Could not save. Try again.");
    } finally {
      setSaving(false);
    }
  };

  const turningOn = form.maintenanceMode && !stored.maintenanceMode;
  return (
    <Section
      title="Sign-ups & Maintenance"
      description="Who can create a new agency, and whether the platform is open. Both are checked on the server, whatever page someone uses."
      actions={stored.maintenanceMode ? <StatusPill tone="amber">Maintenance on</StatusPill> : <StatusPill tone="green">Open</StatusPill>}
      flush
    >
      <form onSubmit={submit} noValidate aria-label="Sign-ups and maintenance">
        <div className="divide-y divide-line border-t border-line">
          <SwitchRow
            id="ps-signup"
            label="Allow agency sign-ups"
            description="When off, the sign-up page can't create a new agency. People invited to an existing agency or sub-account can still join."
            checked={form.allowSelfRegistration}
            onChange={(v) => set({ allowSelfRegistration: v })}
            disabled={saving}
          />
          <SwitchRow
            id="ps-maint"
            label="Maintenance mode"
            description="Shows a banner in every workspace and refuses sign-in for everyone except platform admins. People already signed in see the banner, can't save changes, and their next sign-in is refused."
            checked={form.maintenanceMode}
            onChange={(v) => set({ maintenanceMode: v })}
            disabled={saving}
          >
            {turningOn && (
              <div className="mt-3"><Notice tone="amber"><p>Every agency and sub-account is locked out when you save. Platform admins keep working.</p></Notice></div>
            )}
          </SwitchRow>
          <div className="px-5 py-4">
            <Field id="ps-maint-msg" label="Maintenance message" hint={`Shown in the banner and on refused sign-ins. Leave empty for the default message. ${form.maintenanceMessage.length}/${MAINTENANCE_MAX}`}>
              <textarea
                rows={3}
                maxLength={MAINTENANCE_MAX}
                disabled={saving}
                value={form.maintenanceMessage}
                onChange={(e) => set({ maintenanceMessage: e.target.value })}
                placeholder="The platform is down for scheduled maintenance. Please try again shortly…"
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
