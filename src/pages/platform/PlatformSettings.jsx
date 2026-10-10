import { useState, useEffect } from "react";
import { Shield, Globe, Key, Save
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
      toast.success("Platform master settings saved successfully");
    } catch (err) {
      console.error("Error saving platform settings:", err);
      toast.error(err.message || "Failed to save platform settings");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-4xl mx-auto space-y-6 font-sans">
      {/* Header */}
      <div>
        <div className="flex items-center gap-2.5">
          <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-slate-900 leading-tight">
            Platform System Settings
          </h1>
          <span className="bg-blue-50 border border-blue-200/80 text-blue-700 text-xs font-bold px-2.5 py-0.5 rounded-full">
            Master Config
          </span>
        </div>
        <p className="text-xs sm:text-sm text-slate-500 font-medium mt-0.5">
          Configure global platform parameters, system identity, master integrations, and security policies.
        </p>
      </div>

      <form onSubmit={handleSave} className="space-y-6">
        {/* Platform Identity Section */}
        <div className="bg-white border border-slate-200/80 rounded-3xl p-6 space-y-4 shadow-xs">
          <div className="flex items-center gap-2.5 border-b border-slate-100 pb-3">
            <Globe className="w-4 h-4 text-blue-600" />
            <h2 className="text-sm font-black text-slate-900 uppercase tracking-wider">
              Platform Identity & Branding
            </h2>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700">Platform Brand Name</label>
              <Input
                value={settings.platformName}
                onChange={(e) => setSettings({ ...settings, platformName: e.target.value })}
                className="text-xs h-10 rounded-2xl bg-slate-50 border-slate-200 text-slate-900"
                placeholder="e.g. Nirantar CRM"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700">Master Support Email</label>
              <Input
                type="email"
                value={settings.supportEmail}
                onChange={(e) => setSettings({ ...settings, supportEmail: e.target.value })}
                className="text-xs h-10 rounded-2xl bg-slate-50 border-slate-200 text-slate-900"
                placeholder="support@yourdomain.com"
              />
            </div>
          </div>
        </div>

        {/* Master Telephony Section */}
        <div className="bg-white border border-slate-200/80 rounded-3xl p-6 space-y-4 shadow-xs">
          <div className="flex items-center gap-2.5 border-b border-slate-100 pb-3">
            <Key className="w-4 h-4 text-indigo-600" />
            <h2 className="text-sm font-black text-slate-900 uppercase tracking-wider">
              Master SMS & OTP Gateway
            </h2>
          </div>

          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-700">Twilio Master Account SID</label>
                <Input
                  type="password"
                  value={settings.twilioAccountSid}
                  onChange={(e) => setSettings({ ...settings, twilioAccountSid: e.target.value })}
                  className="text-xs h-10 rounded-2xl bg-slate-50 border-slate-200 text-slate-900 font-mono"
                  placeholder="ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-700">Twilio Master Auth Token</label>
                <Input
                  type="password"
                  value={settings.twilioAuthToken}
                  onChange={(e) => setSettings({ ...settings, twilioAuthToken: e.target.value })}
                  className="text-xs h-10 rounded-2xl bg-slate-50 border-slate-200 text-slate-900 font-mono"
                  placeholder="••••••••••••••••••••••••••••••••"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700">Default SMS Sender ID / Alphanumeric Tag</label>
              <Input
                value={settings.defaultSmsSender}
                onChange={(e) => setSettings({ ...settings, defaultSmsSender: e.target.value })}
                className="text-xs h-10 rounded-2xl bg-slate-50 border-slate-200 text-slate-900"
                placeholder="e.g. NIRANTAR"
              />
            </div>
          </div>
        </div>

        {/* Global Security & Governance Section */}
        <div className="bg-white border border-slate-200/80 rounded-3xl p-6 space-y-4 shadow-xs">
          <div className="flex items-center gap-2.5 border-b border-slate-100 pb-3">
            <Shield className="w-4 h-4 text-emerald-600" />
            <h2 className="text-sm font-black text-slate-900 uppercase tracking-wider">
              System Governance & Policies
            </h2>
          </div>

          <div className="space-y-3">
            <label className="flex items-center justify-between p-3.5 bg-slate-50 border border-slate-200/80 rounded-2xl cursor-pointer hover:bg-slate-100/70 transition-colors">
              <div>
                <p className="text-xs font-bold text-slate-900">Enable Open Agency Registration</p>
                <p className="text-[11px] text-slate-400">Allow new visitors to register their own new agency via login page.</p>
              </div>
              <input
                type="checkbox"
                checked={settings.allowSelfRegistration}
                onChange={(e) => setSettings({ ...settings, allowSelfRegistration: e.target.checked })}
                className="w-4 h-4 accent-blue-600 rounded"
              />
            </label>

            <label className="flex items-center justify-between p-3.5 bg-slate-50 border border-slate-200/80 rounded-2xl cursor-pointer hover:bg-slate-100/70 transition-colors">
              <div>
                <p className="text-xs font-bold text-slate-900">Platform Maintenance Mode</p>
                <p className="text-[11px] text-slate-400">Show maintenance banner and restrict non-admin logins.</p>
              </div>
              <input
                type="checkbox"
                checked={settings.maintenanceMode}
                onChange={(e) => setSettings({ ...settings, maintenanceMode: e.target.checked })}
                className="w-4 h-4 accent-red-600 rounded"
              />
            </label>
          </div>
        </div>

        {/* Save Bar */}
        <div className="flex justify-end gap-3 pt-2">
          <Button
            type="submit"
            disabled={saving}
            className="rounded-2xl text-xs bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white font-bold px-6 h-11 shadow-xs gap-2 transition-all cursor-pointer"
          >
            <Save className="w-4 h-4" />
            <span>{saving ? "Saving..." : "Save Platform Settings"}</span>
          </Button>
        </div>
      </form>
    </div>
  );
}
