import { useState, useEffect } from "react";
import { getEmailStatus, saveEmailSettings, sendEmail, validateSendGridKey } from "@/lib/emailService";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Mail, CheckCircle2, XCircle, Loader2, Send, PlugZap, Lock } from "lucide-react";
import { PageHeader, Section, StatusPill } from "@/components/app/kit";
import RequestAccessButton from "@/components/access/RequestAccessButton";
import { toast } from "sonner";

const DEFAULT_SUB_ACCOUNT_ID = "agency_default";
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * canEdit - false for anyone who isn't an admin of this sub-account: saveEmailSettings is admin-only on the server.
 * They still see the setup (and can test the saved key); the fields and Save are disabled.
 */
export default function EmailServicesSettings({ subAccountId = DEFAULT_SUB_ACCOUNT_ID, canEdit = true }) {
  const activeSubAccountId = subAccountId || DEFAULT_SUB_ACCOUNT_ID;
  const isSubAccount = activeSubAccountId !== DEFAULT_SUB_ACCOUNT_ID;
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

  const fromEmailInvalid = (form.from_email || "").trim() && !EMAIL_REGEX.test((form.from_email || "").trim());

  const handleSave = async (e) => {
    if (e) e.preventDefault();
    if (!canEdit) return;
    if (!status.connected && !(form.api_key || "").trim()) {
      toast.error("Enter your SendGrid API key.");
      return;
    }
    if (fromEmailInvalid) {
      toast.error(`"${form.from_email}" isn't a valid email address`);
      return;
    }
    setSaving(true);
    try {
      // A blank key is never sent as a change: the server keeps the saved key, or the agency-level key this
      // sub-account inherits, so changing only the sender name / address never asks for the key again.
      const result = await saveEmailSettings(activeSubAccountId, { ...form, api_key: (form.api_key || "").trim() || undefined });
      setStatus((prev) => ({ ...prev, ...result }));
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
      await validateSendGridKey(activeSubAccountId, (form.api_key || "").trim() || undefined);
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
      setTestError("Enter the email address to send the test to.");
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
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Email Services"
        description="Send system and transactional emails through your own Twilio SendGrid account."
      />

      {!canEdit && (
        <div role="note" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-line bg-surface-1 px-3.5 py-2.5">
          <Lock aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-4" />
          <p className="min-w-0 flex-1 text-[12.5px] leading-5 text-ink-2">Only account admins can change these settings.</p>
          <RequestAccessButton
            accountId={isSubAccount ? activeSubAccountId : null}
            kind="role"
            requestKey="settings:email-services"
            label="Email Services settings"
            variant="outline"
            size="sm"
          />
        </div>
      )}

      <p className="flex items-start gap-2.5 rounded-lg border border-line bg-surface-1 px-3.5 py-3 text-[12.5px] leading-5 text-ink-3">
        <Mail aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-ink-4" />
        <span>
          Want emails to come from your own Gmail or Outlook address? Connect it under <span className="font-medium text-ink-2">My Profile → Email Sync</span>. SendGrid is for system and bulk email.
        </span>
      </p>

      <Section
        flush
        title="Twilio SendGrid"
        description="100 free emails a day on SendGrid's free plan."
        actions={loading ? null : status.connected ? <StatusPill tone="green">Connected</StatusPill> : <StatusPill>Not connected</StatusPill>}
      >
        <form onSubmit={handleSave}>
          <div className="space-y-4 border-t border-line px-5 py-5">
            <div>
              <label htmlFor="sg-api-key" className="mb-1.5 block text-[12.5px] font-medium text-ink-2">
                API key {!status.connected && <span aria-hidden="true" className="text-ink-4">*</span>}
              </label>
              <Input
                id="sg-api-key"
                type="password"
                autoComplete="off"
                value={form.api_key}
                onChange={(e) => setForm((f) => ({ ...f, api_key: e.target.value }))}
                placeholder={!canEdit
                  ? (status.connected ? (status.inherited ? "Using the agency's key." : "A key is saved.") : "No key saved yet.")
                  : status.connected ? (status.inherited ? "Using the agency's key. Leave blank to keep using it." : "Saved. Leave blank to keep it.") : "SG.…"}
                className="font-mono text-[12.5px]"
                disabled={loading || !canEdit}
                aria-describedby="sg-api-key-hint"
              />
              <p id="sg-api-key-hint" className="mt-1.5 text-[12px] text-ink-3">
                Create one in your{" "}
                <a
                  href="https://app.sendgrid.com/settings/api_keys"
                  target="_blank"
                  rel="noreferrer"
                  className="text-ink-2 underline underline-offset-2 hover:text-ink"
                >
                  SendGrid dashboard
                </a>{" "}
                with at least Mail Send permission. It is stored on the server and never shown again.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="sg-sender-name" className="mb-1.5 block text-[12.5px] font-medium text-ink-2">Sender name</label>
                <Input
                  id="sg-sender-name"
                  autoComplete="organization"
                  value={form.sender_name}
                  onChange={(e) => setForm((f) => ({ ...f, sender_name: e.target.value }))}
                  placeholder="Nirantar CRM"
                  disabled={loading || !canEdit}
                />
              </div>

              <div>
                <label htmlFor="sg-from-email" className="mb-1.5 block text-[12.5px] font-medium text-ink-2">From email</label>
                <Input
                  id="sg-from-email"
                  type="email"
                  autoComplete="email"
                  spellCheck={false}
                  value={form.from_email}
                  onChange={(e) => setForm((f) => ({ ...f, from_email: e.target.value }))}
                  placeholder="you@yourdomain.com"
                  className={fromEmailInvalid ? "border-red-500/60" : undefined}
                  aria-invalid={fromEmailInvalid ? true : undefined}
                  aria-describedby="sg-from-email-hint"
                  disabled={loading || !canEdit}
                />
                {fromEmailInvalid ? (
                  <p id="sg-from-email-hint" className="mt-1.5 text-[12px] text-red-300">Enter a full email address, like you@yourdomain.com.</p>
                ) : (
                  <p id="sg-from-email-hint" className="mt-1.5 text-[12px] text-ink-3">
                    Must be a verified sender or on a verified domain in SendGrid, or emails are rejected.
                  </p>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-5 py-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleTestConnection}
              disabled={testing || loading || (!status.connected && !(form.api_key || "").trim())}
            >
              {testing ? <Loader2 aria-hidden="true" className="animate-spin" /> : <PlugZap aria-hidden="true" />}
              {testing ? "Testing…" : "Test Connection"}
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={!canEdit || saving || loading || fromEmailInvalid || (!status.connected && !(form.api_key || "").trim())}
            >
              {saving && <Loader2 aria-hidden="true" className="animate-spin" />}
              {saving ? "Saving…" : "Save Settings"}
            </Button>
          </div>
        </form>
      </Section>

      <Section title="Send a test email" description="Check delivery end to end by sending a test to your inbox.">
        <form onSubmit={handleSendTest} className="flex flex-col gap-2 sm:flex-row">
          <label htmlFor="sg-test-email" className="sr-only">Test recipient email</label>
          <Input
            id="sg-test-email"
            type="email"
            autoComplete="email"
            spellCheck={false}
            value={testEmail}
            onChange={(e) => { setTestEmail(e.target.value); setTestError(""); setTestSuccess(""); }}
            placeholder="you@example.com"
            className="flex-1"
            aria-invalid={testError ? true : undefined}
            aria-describedby={testError ? "sg-test-error" : undefined}
          />
          <Button type="submit" variant="outline" disabled={sendingTest || !testEmail.trim()} className="shrink-0">
            {sendingTest ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Send aria-hidden="true" />}
            {sendingTest ? "Sending…" : "Send Test Email"}
          </Button>
        </form>

        {testSuccess && (
          <p role="status" className="mt-3 flex items-start gap-2 text-[12.5px] text-emerald-300">
            <CheckCircle2 aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
            {testSuccess}
          </p>
        )}
        {testError && (
          <p id="sg-test-error" role="alert" className="mt-3 flex items-start gap-2 text-[12.5px] text-red-300">
            <XCircle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
            {testError}
          </p>
        )}
      </Section>
    </div>
  );
}
