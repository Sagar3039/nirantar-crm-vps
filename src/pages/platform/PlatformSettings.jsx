import { useState, useEffect } from "react";
import { Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Page, PageHeader, Section } from "@/components/app/kit";
import { toast } from "sonner";
import { doc, getDoc, setDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";

export default function PlatformSettings() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [settings, setSettings] = useState({
    platformName: "NIRANTAR CRM",
    supportEmail: "support@nirantarcrm.com",
    twilioAccountSid: "",
    twilioAuthToken: "",
    defaultSmsSender: "NIRANTAR",
    allowSelfRegistration: true,
    maintenanceMode: false,
  });

  const loadSettings = async () => {
    setLoading(true);
    try {
      const snap = await getDoc(doc(db, "SystemSettings", "platform_config")).catch(() => null);
      if (snap && snap.exists()) {
        setSettings((prev) => ({ ...prev, ...snap.data() }));
      }
    } catch (err) {
      console.error("Error loading system settings:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadSettings();
  }, []);

  const handleSave = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await setDoc(doc(db, "SystemSettings", "platform_config"), {
        ...settings,
        updated_at: new Date().toISOString(),
      });
      toast.success("Platform settings saved");
    } catch (err) {
      console.error("Error saving platform settings:", err);
      toast.error(err.message || "Failed to save platform settings");
    } finally {
      setSaving(false);
    }
  };

  const labelCls = "text-[12.5px] font-medium text-ink-3";

  return (
    <Page width="narrow">
      <PageHeader
        title="Platform Settings"
        description="Platform name, support contact, the master SMS gateway and sign-up policies."
      />

      <form onSubmit={handleSave} className="flex flex-col gap-6" aria-busy={loading}>
        <Section title="Identity" description="Shown to agencies in emails and the sign-in page.">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label htmlFor="ps-name" className={labelCls}>Platform name</label>
              <Input
                id="ps-name"
                value={settings.platformName}
                onChange={(e) => setSettings({ ...settings, platformName: e.target.value })}
                placeholder="e.g. Nirantar CRM"
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="ps-email" className={labelCls}>Support email</label>
              <Input
                id="ps-email"
                type="email"
                value={settings.supportEmail}
                onChange={(e) => setSettings({ ...settings, supportEmail: e.target.value })}
                placeholder="support@yourdomain.com"
                name="support-email"
                autoComplete="off"
                spellCheck={false}
              />
            </div>
          </div>
        </Section>

        <Section title="SMS and OTP Gateway" description="Master Twilio credentials used for one-time codes and system texts.">
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label htmlFor="ps-sid" className={labelCls}>Twilio account SID</label>
                <Input
                  id="ps-sid"
                  type="password"
                  value={settings.twilioAccountSid}
                  onChange={(e) => setSettings({ ...settings, twilioAccountSid: e.target.value })}
                  className="font-mono"
                  placeholder="ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
                  name="twilio-account-sid"
                  autoComplete="off"
                  spellCheck={false}
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="ps-token" className={labelCls}>Twilio auth token</label>
                <Input
                  id="ps-token"
                  type="password"
                  value={settings.twilioAuthToken}
                  onChange={(e) => setSettings({ ...settings, twilioAuthToken: e.target.value })}
                  className="font-mono"
                  placeholder="••••••••••••••••••••••••••••••••"
                  name="twilio-auth-token"
                  autoComplete="off"
                  spellCheck={false}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <label htmlFor="ps-sender" className={labelCls}>Default SMS sender ID</label>
              <Input
                id="ps-sender"
                value={settings.defaultSmsSender}
                onChange={(e) => setSettings({ ...settings, defaultSmsSender: e.target.value })}
                placeholder="e.g. NIRANTAR"
              />
            </div>
          </div>
        </Section>

        <Section title="Policies" flush>
          <div className="divide-y divide-line border-t border-line">
            <label className="flex cursor-pointer items-center justify-between gap-6 px-5 py-4">
              <span>
                <span className="block text-[13.5px] font-medium text-ink">Allow agency sign-ups</span>
                <span className="mt-0.5 block text-[12.5px] text-ink-3">New visitors can register their own agency from the sign-in page.</span>
              </span>
              <Switch
                checked={Boolean(settings.allowSelfRegistration)}
                onCheckedChange={(v) => setSettings({ ...settings, allowSelfRegistration: v })}
              />
            </label>
            <label className="flex cursor-pointer items-center justify-between gap-6 px-5 py-4">
              <span>
                <span className="block text-[13.5px] font-medium text-ink">Maintenance mode</span>
                <span className="mt-0.5 block text-[12.5px] text-ink-3">Shows a maintenance banner and blocks sign-in for everyone except platform admins.</span>
              </span>
              <Switch
                checked={Boolean(settings.maintenanceMode)}
                onCheckedChange={(v) => setSettings({ ...settings, maintenanceMode: v })}
              />
            </label>
          </div>
        </Section>

        <div className="flex justify-end">
          <Button type="submit" disabled={saving}>
            <Save aria-hidden="true" />
            {saving ? "Saving…" : "Save Settings"}
          </Button>
        </div>
      </form>
    </Page>
  );
}
