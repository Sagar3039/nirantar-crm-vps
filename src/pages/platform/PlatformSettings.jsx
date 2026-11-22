import { useState, useEffect } from "react";
import { Save } from "lucide-react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Page, PageHeader, Section, Field, fieldClass } from "@/components/app/kit";
import { toast } from "sonner";
import { doc, getDoc, setDoc, deleteField } from "firebase/firestore";
import { db } from "@/lib/firebase";
import MetaConnectAppSettings from "@/components/settings/integrations/MetaConnectAppSettings";
import WhatsAppPlatformSettings from "@/components/settings/integrations/WhatsAppPlatformSettings";
import LeadAdsAppSettings from "@/components/settings/integrations/LeadAdsAppSettings";
import SocialAppsSettings from "@/components/settings/integrations/SocialAppsSettings";
import PlatformTaxProfile from "@/components/billing/PlatformTaxProfile";

const DEFAULTS = { allowSelfRegistration: true, maintenanceMode: false, maintenanceMessage: "" };

/**
 * SystemSettings/platform_config. Read server-side by functions/src/agency/platform.js:
 *  - allowSelfRegistration=false: the sign-up path refuses to create a new agency (invites still work).
 *  - maintenanceMode=true: sign-in/profile loading is refused for everyone but platform admins, and every
 *    layout shows a banner (public `getPlatformStatus` callable).
 */
export default function PlatformSettings() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [settings, setSettings] = useState(DEFAULTS);
  const [saved, setSaved] = useState(DEFAULTS);
  const [hasLegacySecrets, setHasLegacySecrets] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const snap = await getDoc(doc(db, "SystemSettings", "platform_config"));
        if (!alive) return;
        const d = snap.exists() ? snap.data() : {};
        const next = {
          allowSelfRegistration: d.allowSelfRegistration !== false,
          maintenanceMode: d.maintenanceMode === true,
          maintenanceMessage: d.maintenanceMessage || "",
        };
        setSettings(next);
        setSaved(next);
        setHasLegacySecrets(Boolean(d.twilioAccountSid || d.twilioAuthToken));
      } catch (err) {
        toast.error(err.message || "Could not load platform settings.");
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, []);

  const handleSave = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await setDoc(doc(db, "SystemSettings", "platform_config"), {
        allowSelfRegistration: Boolean(settings.allowSelfRegistration),
        maintenanceMode: Boolean(settings.maintenanceMode),
        maintenanceMessage: settings.maintenanceMessage.trim().slice(0, 500),
        // Older versions stored Twilio secrets here in plain text; nothing read them. Remove them on save.
        twilioAccountSid: deleteField(),
        twilioAuthToken: deleteField(),
        defaultSmsSender: deleteField(),
        platformName: deleteField(),
        supportEmail: deleteField(),
        updated_at: new Date().toISOString(),
      }, { merge: true });
      setSaved(settings);
      setHasLegacySecrets(false);
      toast.success("Platform settings saved. They apply within about 30 seconds.");
    } catch (err) {
      toast.error(err.message || "Could not save platform settings. Try again.");
    } finally {
      setSaving(false);
    }
  };

  const dirty = JSON.stringify(settings) !== JSON.stringify(saved);

  return (
    <Page width="narrow">
      <PageHeader title="Platform Settings" description="Sign-up policy, maintenance mode, the Facebook & Instagram app, the Social Planner apps and the platform's GST invoicing." />

      <form onSubmit={handleSave} className="flex flex-col gap-6" aria-busy={loading}>
        <Section title="Policies" flush>
          <div className="divide-y divide-line border-t border-line">
            <div className="flex items-center justify-between gap-6 px-5 py-4">
              <label htmlFor="ps-signup">
                <span className="block text-[13.5px] font-medium text-ink">Allow agency sign-ups</span>
                <span className="mt-0.5 block text-[12.5px] text-ink-3">
                  When off, the server refuses to create a new agency from the sign-up page. People invited to an existing agency or sub-account can still join.
                </span>
              </label>
              <Switch
                id="ps-signup"
                disabled={loading}
                checked={Boolean(settings.allowSelfRegistration)}
                onCheckedChange={(v) => setSettings({ ...settings, allowSelfRegistration: v })}
              />
            </div>
            <div className="flex items-center justify-between gap-6 px-5 py-4">
              <label htmlFor="ps-maint">
                <span className="block text-[13.5px] font-medium text-ink">Maintenance mode</span>
                <span className="mt-0.5 block text-[12.5px] text-ink-3">
                  Shows a banner in every workspace and refuses sign-in for everyone except platform admins. People already signed in see the banner; their next sign-in is refused.
                </span>
              </label>
              <Switch
                id="ps-maint"
                disabled={loading}
                checked={Boolean(settings.maintenanceMode)}
                onCheckedChange={(v) => setSettings({ ...settings, maintenanceMode: v })}
              />
            </div>
            <div className="px-5 py-4">
              <Field label="Maintenance message" hint="Shown in the banner and on refused sign-ins. Leave empty for the default message.">
                <textarea
                  rows={2}
                  maxLength={500}
                  disabled={loading}
                  value={settings.maintenanceMessage}
                  onChange={(e) => setSettings({ ...settings, maintenanceMessage: e.target.value })}
                  placeholder="The platform is down for scheduled maintenance. Please try again shortly."
                  className={`${fieldClass} py-2`}
                />
              </Field>
            </div>
          </div>
        </Section>

        <Section title="SMS for sign-in codes">
          <p className="text-[13px] text-ink-2">
            One-time sign-in codes use the platform default Twilio account. Set it in{" "}
            <Link to="/settings?tab=phone" className="text-blue-300 underline-offset-2 hover:underline">Settings → Phone Integration</Link>{" "}
            (stored encrypted and only read by Cloud Functions).
          </p>
          {hasLegacySecrets && (
            <p className="mt-2 text-[12.5px] text-amber-300">
              Old Twilio credentials are stored in plain text in this settings document. Saving this page removes them.
            </p>
          )}
        </Section>

        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" disabled={!dirty || saving} onClick={() => setSettings(saved)}>Discard</Button>
          <Button type="submit" disabled={saving || loading}>
            <Save aria-hidden="true" />
            {saving ? "Saving…" : "Save Settings"}
          </Button>
        </div>
      </form>

      {/* Own form + save (callables, server-only storage): not part of the settings document above. */}
      <div className="mt-6">
        <MetaConnectAppSettings />
      </div>
      <div className="mt-6 space-y-6">
        <WhatsAppPlatformSettings />
        <LeadAdsAppSettings />
        {/* Social Planner: LinkedIn, Google (YouTube / Business Profile), Threads, Pinterest, TikTok apps + Meta publishing switch */}
        <SocialAppsSettings />
        {/* The platform's GST registration (billing callable, BillingConfig/tax_profile): its own save button. */}
        <PlatformTaxProfile />
      </div>
    </Page>
  );
}
