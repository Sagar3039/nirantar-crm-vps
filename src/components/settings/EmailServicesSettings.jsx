import { useState, useEffect } from "react";
import { getEmailStatus, saveEmailSettings, sendEmail, validateSendGridKey } from "@/lib/emailService";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Mail, CheckCircle2, XCircle, Loader2, Send, ShieldCheck, Sparkles, PlugZap } from "lucide-react";
import { toast } from "sonner";

const DEFAULT_SUB_ACCOUNT_ID = "agency_default";
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function EmailServicesSettings({ subAccountId = DEFAULT_SUB_ACCOUNT_ID }) {
  const activeSubAccountId = subAccountId || DEFAULT_SUB_ACCOUNT_ID;
  // api_key is intentionally never populated from the server - only whether
  // one is configured (status.connected). Leaving it blank on save keeps
  // whatever key is already stored.
  const [form, setForm] = useState({ api_key: "", from_email: "", sender_name: "" });
  const [status, setStatus] = useState({ connected: false, from_email: "", sender_name: "" });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testEmail, setTestEmail] = useState("");
  const [sendingTest, setSendingTest] = useState(false);
  const [testSuccess, setTestSuccess] = useState("");
  const [testError, setTestError] = useState("");

  useEffect(() => {
    getEmailStatus(activeSubAccountId)
      .then((s) => {
        setStatus(s);
        setForm({ api_key: "", from_email: s.from_email, sender_name: s.sender_name });
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [activeSubAccountId]);

  const fromEmailInvalid = form.from_email.trim() && !EMAIL_REGEX.test(form.from_email.trim());

  const handleSave = async (e) => {
    if (e) e.preventDefault();
    if (!status.connected && !form.api_key.trim()) {
      toast.error("Please enter a SendGrid API Key");
      return;
    }
    if (fromEmailInvalid) {
      toast.error(`"${form.from_email}" isn't a valid email address`);
      return;
    }
    setSaving(true);
    try {
      const result = await saveEmailSettings(activeSubAccountId, form);
      setStatus(result);
      setForm((f) => ({ ...f, api_key: "" })); // never keep the typed key in state after save
      toast.success("Email settings saved successfully!");
    } catch (err) {
      toast.error(err.message || "Failed to save email settings");
    } finally {
      setSaving(false);
    }
  };

  // Verifies the key actually authenticates with SendGrid - without sending
  // a real email. Tests whatever's typed if you're mid-edit, otherwise
  // whatever's already saved.
  const handleTestConnection = async () => {
    setTesting(true);
    try {
      await validateSendGridKey(activeSubAccountId, form.api_key.trim() || undefined);
      toast.success("SendGrid connection verified — your API key works.");
    } catch (err) {
      toast.error(err.message || "Could not verify SendGrid connection");
    } finally {
      setTesting(false);
    }
  };

  const handleSendTest = async (e) => {
    if (e) e.preventDefault();
    if (!testEmail.trim()) {
      setTestError("Please enter a recipient email address for the test.");
      return;
    }
    if (!EMAIL_REGEX.test(testEmail.trim())) {
      setTestError(`"${testEmail}" isn't a valid email address.`);
      return;
    }
    setSendingTest(true);
    setTestError("");
    setTestSuccess("");

    try {
      const res = await sendEmail({
        to: testEmail.trim(),
        subject: `🧪 Test Email from ${status.sender_name || "Nirantar CRM"}`,
        text: `Hi there!\n\nThis is a live test email sent via Twilio SendGrid from your app.\n\nEverything is working smoothly!`,
        subAccountId: activeSubAccountId,
        transport: "sendgrid",
      });
      setTestSuccess(`Test email sent successfully to ${testEmail}! (Message ID: ${res.id || "n/a"})`);
      toast.success(`Test email sent to ${testEmail}!`);
    } catch (err) {
      setTestError(err.message || "Failed to send test email");
      toast.error(err.message || "Failed to send test email");
    } finally {
      setSendingTest(false);
    }
  };

  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h1 className="text-xl font-bold text-foreground">Email Services & Integration</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Configure transactional email delivery for your CRM using Twilio SendGrid.
        </p>
      </div>

      {/* Personal Mailbox Sync Notice */}
      <div className="p-4 bg-blue-50/70 border border-blue-200 rounded-xl flex items-start gap-3">
        <Mail className="w-5 h-5 text-blue-600 shrink-0 mt-0.5" />
        <div className="text-xs text-blue-900 space-y-1">
          <p className="font-semibold">Looking for Gmail or Outlook Synchronization?</p>
          <p className="text-slate-600 leading-relaxed">
            SendGrid handles system and transactional emails. To connect your personal Gmail or Outlook / Microsoft 365 mailbox so your sent emails show your own synchronized address as the From header, go to <span className="font-semibold text-slate-800">My Profile &rarr; Email Synchronization</span>.
          </p>
        </div>
      </div>

      {/* Provider Status Card */}
      <div className="bg-card border border-border rounded-2xl p-6 space-y-6">
        <div
          className={`flex items-center justify-between p-4 rounded-xl border ${
            status.connected ? "bg-emerald-50/80 border-emerald-200" : "bg-muted/40 border-border"
          }`}
        >
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#1A82E2] flex items-center justify-center text-white font-bold text-sm shadow-sm">
              SG
            </div>
            <div>
              <div className="flex items-center gap-2">
                <p className="text-sm font-bold text-foreground">Twilio SendGrid</p>
                {status.connected ? (
                  <span className="text-[10px] bg-emerald-100 text-emerald-800 font-semibold px-2 py-0.5 rounded-full flex items-center gap-1">
                    <CheckCircle2 className="w-3 h-3 text-emerald-600" /> Active & Connected
                  </span>
                ) : (
                  <span className="text-[10px] bg-muted text-muted-foreground font-semibold px-2 py-0.5 rounded-full">
                    Not connected
                  </span>
                )}
              </div>
              <p className="text-xs text-muted-foreground mt-0.5">100 free emails / day, forever</p>
            </div>
          </div>
        </div>

        {/* Configuration Form */}
        <form onSubmit={handleSave} className="space-y-4">
          <div>
            <Label className="text-xs font-semibold">
              SendGrid API Key {!status.connected && <span className="text-red-500">*</span>}
            </Label>
            <Input
              type="password"
              value={form.api_key}
              onChange={(e) => setForm((f) => ({ ...f, api_key: e.target.value }))}
              placeholder={status.connected ? "•••••••••••••••••••• (saved — leave blank to keep)" : "SG...."}
              className="mt-1 font-mono text-xs rounded-xl"
              disabled={loading}
            />
            <p className="text-[11px] text-muted-foreground mt-1">
              Your API key from your{" "}
              <a
                href="https://app.sendgrid.com/settings/api_keys"
                target="_blank"
                rel="noreferrer"
                className="text-primary underline"
              >
                SendGrid Dashboard
              </a>
              . Needs at least "Mail Send" permission. Stored server-side only — never shown here after saving.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <Label className="text-xs font-semibold">Sender Name</Label>
              <Input
                value={form.sender_name}
                onChange={(e) => setForm((f) => ({ ...f, sender_name: e.target.value }))}
                placeholder="Nirantar CRM"
                className="mt-1 text-xs rounded-xl"
                disabled={loading}
              />
            </div>

            <div>
              <Label className="text-xs font-semibold">Sender "From" Email</Label>
              <Input
                value={form.from_email}
                onChange={(e) => setForm((f) => ({ ...f, from_email: e.target.value }))}
                placeholder="you@yourdomain.com"
                className={`mt-1 font-mono text-xs rounded-xl ${fromEmailInvalid ? "border-red-400 focus-visible:ring-red-400" : ""}`}
                disabled={loading}
              />
              {fromEmailInvalid ? (
                <p className="text-[10px] text-red-600 mt-1">Not a valid email address.</p>
              ) : (
                <p className="text-[10px] text-muted-foreground mt-1">
                  Must be a Verified Sender or on a verified domain in SendGrid — otherwise sends will be rejected.
                </p>
              )}
            </div>
          </div>

          <div className="pt-2 flex flex-wrap items-center gap-3">
            <Button
              type="submit"
              disabled={saving || loading || fromEmailInvalid || (!status.connected && !form.api_key.trim())}
              className="rounded-xl gap-2 bg-blue-600 hover:bg-blue-700 text-white font-medium"
            >
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
              {saving ? "Saving..." : "Save Email Settings"}
            </Button>

            <Button
              type="button"
              variant="outline"
              onClick={handleTestConnection}
              disabled={testing || loading || (!status.connected && !form.api_key.trim())}
              className="rounded-xl gap-2"
            >
              {testing ? <Loader2 className="w-4 h-4 animate-spin" /> : <PlugZap className="w-4 h-4" />}
              {testing ? "Testing..." : "Test Connection"}
            </Button>
          </div>
        </form>
      </div>

      {/* Live Test Email Tool */}
      <div className="bg-card border border-border rounded-2xl p-6 space-y-4">
        <div className="flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-primary" />
          <h2 className="text-sm font-bold text-foreground">Send a Live Test Email</h2>
        </div>
        <p className="text-xs text-muted-foreground">
          Verify your SendGrid connection end-to-end by sending an instant test email to your inbox.
        </p>

        <form onSubmit={handleSendTest} className="flex flex-col sm:flex-row gap-3">
          <Input
            type="email"
            value={testEmail}
            onChange={(e) => { setTestEmail(e.target.value); setTestError(""); setTestSuccess(""); }}
            placeholder="Enter your email address (e.g. you@gmail.com)"
            className="text-xs rounded-xl flex-1 font-mono"
          />
          <Button
            type="submit"
            disabled={sendingTest || !testEmail.trim()}
            variant="outline"
            className="rounded-xl gap-1.5 flex-shrink-0"
          >
            {sendingTest ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
            {sendingTest ? "Sending Test..." : "Send Test Email"}
          </Button>
        </form>

        {testSuccess && (
          <div className="flex items-center gap-2 p-3 bg-green-50 border border-green-200 rounded-xl text-green-800 text-xs">
            <CheckCircle2 className="w-4 h-4 text-green-600 flex-shrink-0" />
            <p>{testSuccess}</p>
          </div>
        )}

        {testError && (
          <div className="flex items-center gap-2 p-3 bg-amber-50 border border-amber-200 rounded-xl text-amber-900 text-xs">
            <XCircle className="w-4 h-4 text-amber-600 flex-shrink-0" />
            <p>{testError}</p>
          </div>
        )}
      </div>
    </div>
  );
}
