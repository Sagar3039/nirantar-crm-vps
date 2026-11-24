import { useState, useEffect } from "react";
import {
  getEmailStatus,
  saveEmailSettings,
  sendEmail,
  validateSendGridKey,
  validateSesCredentials,
  createEmailIdentity,
  getEmailIdentityStatus,
} from "@/lib/emailService";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Mail,
  CheckCircle2,
  XCircle,
  Loader2,
  Send,
  PlugZap,
  Lock,
  Globe,
  Key,
  Copy,
  Check,
  ShieldCheck,
  AlertTriangle,
  RefreshCw,
} from "lucide-react";
import { PageHeader, Section, StatusPill } from "@/components/app/kit";
import RequestAccessButton from "@/components/access/RequestAccessButton";
import { toast } from "sonner";

const DEFAULT_SUB_ACCOUNT_ID = "agency_default";
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const AWS_REGIONS = [
  { value: "ap-southeast-2", label: "Asia Pacific (Sydney) — ap-southeast-2" },
  { value: "us-east-1", label: "US East (N. Virginia) — us-east-1" },
  { value: "us-west-2", label: "US West (Oregon) — us-west-2" },
  { value: "eu-west-1", label: "Europe (Ireland) — eu-west-1" },
  { value: "ap-south-1", label: "Asia Pacific (Mumbai) — ap-south-1" },
  { value: "ap-southeast-1", label: "Asia Pacific (Singapore) — ap-southeast-1" },
];

export default function EmailServicesSettings({ subAccountId = DEFAULT_SUB_ACCOUNT_ID, canEdit = true }) {
  const activeSubAccountId = subAccountId || DEFAULT_SUB_ACCOUNT_ID;
  const isSubAccount = activeSubAccountId !== DEFAULT_SUB_ACCOUNT_ID;

  const [provider, setProvider] = useState("ses"); // "ses" | "sendgrid"
  const [form, setForm] = useState({
    api_key: "",
    from_email: "",
    sender_name: "",
    ses: {
      auth_mode: "platform_managed", // "platform_managed" | "byo_keys"
      access_key_id: "",
      secret_access_key: "",
      region: "ap-southeast-2",
      identity_domain: "",
    },
  });

  const [status, setStatus] = useState({
    connected: false,
    provider: "ses",
    from_email: "",
    sender_name: "",
    inherited: false,
    ses: null,
  });

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testEmail, setTestEmail] = useState("");
  const [sendingTest, setSendingTest] = useState(false);
  const [testSuccess, setTestSuccess] = useState("");
  const [testError, setTestError] = useState("");

  // Domain verification state
  const [domainInput, setDomainInput] = useState("");
  const [dkimTokens, setDkimTokens] = useState([]);
  const [identityStatus, setIdentityStatus] = useState(null);
  const [verifyingDomain, setVerifyingDomain] = useState(false);
  const [checkingDomainStatus, setCheckingDomainStatus] = useState(false);
  const [copiedToken, setCopiedToken] = useState(null);

  useEffect(() => {
    getEmailStatus(activeSubAccountId)
      .then((s) => {
        setStatus(s);
        const activeProv = s.provider || "ses";
        setProvider(activeProv);
        setForm({
          api_key: "",
          from_email: s.from_email || "",
          sender_name: s.sender_name || "",
          ses: {
            auth_mode: s.ses?.auth_mode || "platform_managed",
            access_key_id: "",
            secret_access_key: "",
            region: s.ses?.region || "ap-southeast-2",
            identity_domain: s.ses?.identity_domain || "",
          },
        });
        if (s.ses?.identity_domain) {
          setDomainInput(s.ses.identity_domain);
          checkDomainStatus(s.ses.identity_domain);
        }
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [activeSubAccountId]);

  const fromEmailInvalid = (form.from_email || "").trim() && !EMAIL_REGEX.test((form.from_email || "").trim());

  const handleCopy = (text, id) => {
    navigator.clipboard.writeText(text);
    setCopiedToken(id);
    toast.success("Copied to clipboard");
    setTimeout(() => setCopiedToken(null), 2000);
  };

  const handleSave = async (e) => {
    if (e) e.preventDefault();
    if (!canEdit) return;

    if (fromEmailInvalid) {
      toast.error(`"${form.from_email}" isn't a valid email address`);
      return;
    }

    if (provider === "sendgrid" && !status.connected && !(form.api_key || "").trim()) {
      toast.error("Enter your SendGrid API key.");
      return;
    }

    setSaving(true);
    try {
      const payload = {
        provider,
        from_email: form.from_email.trim(),
        sender_name: form.sender_name.trim(),
      };

      if (provider === "sendgrid") {
        if ((form.api_key || "").trim()) {
          payload.api_key = form.api_key.trim();
        }
      } else {
        payload.ses = {
          auth_mode: form.ses.auth_mode,
          region: form.ses.region,
          ...(form.ses.auth_mode === "byo_keys"
            ? {
                access_key_id: form.ses.access_key_id.trim() || undefined,
                secret_access_key: form.ses.secret_access_key.trim() || undefined,
              }
            : {}),
          identity_domain: domainInput.trim().toLowerCase() || form.ses.identity_domain || undefined,
        };
      }

      const result = await saveEmailSettings(activeSubAccountId, payload);
      setStatus((prev) => ({ ...prev, ...result }));
      setForm((f) => ({
        ...f,
        api_key: "",
        ses: { ...f.ses, access_key_id: "", secret_access_key: "" },
      }));
      toast.success("Email settings saved successfully!");
    } catch (err) {
      toast.error(err.message || "Failed to save email settings");
    } finally {
      setSaving(false);
    }
  };

  const handleTestConnection = async () => {
    setTesting(true);
    try {
      if (provider === "ses") {
        const creds =
          form.ses.auth_mode === "byo_keys" && form.ses.access_key_id
            ? {
                access_key_id: form.ses.access_key_id.trim(),
                secret_access_key: form.ses.secret_access_key.trim(),
                region: form.ses.region,
              }
            : {};
        const res = await validateSesCredentials(activeSubAccountId, creds);
        if (res.productionAccess) {
          toast.success(`AWS SES verified! Production access active (Quota: ${res.max24HourSend.toLocaleString()} emails/24h)`);
        } else {
          toast.success(`AWS SES connected (Sandbox mode: ${res.max24HourSend} emails/24h). Request quota in AWS Console for production.`);
        }
      } else {
        await validateSendGridKey(activeSubAccountId, (form.api_key || "").trim() || undefined);
        toast.success("SendGrid connection verified — your API key works.");
      }
    } catch (err) {
      toast.error(err.message || "Could not verify email connection");
    } finally {
      setTesting(false);
    }
  };

  const handleStartDomainVerification = async () => {
    const domain = (domainInput || form.from_email.split("@")[1] || "").trim().toLowerCase();
    if (!domain || !domain.includes(".")) {
      toast.error("Please enter a valid domain (e.g. yourcompany.com)");
      return;
    }
    setVerifyingDomain(true);
    try {
      const res = await createEmailIdentity(activeSubAccountId, domain);
      const tokens = res.dkimAttributes?.Tokens || [];
      setDkimTokens(tokens);
      setIdentityStatus(res.verifiedForSendingStatus ? "SUCCESS" : "PENDING");
      toast.success(`Easy DKIM generated for ${domain}! Add the 3 CNAME records below to your DNS.`);
    } catch (err) {
      toast.error(err.message || "Failed to initiate domain verification");
    } finally {
      setVerifyingDomain(false);
    }
  };

  const checkDomainStatus = async (domain = null) => {
    const target = domain || domainInput || form.from_email.split("@")[1];
    if (!target) return;
    setCheckingDomainStatus(true);
    try {
      const res = await getEmailIdentityStatus(activeSubAccountId, target);
      setIdentityStatus(res.verifiedForSendingStatus ? "SUCCESS" : res.dkimAttributes?.Status || "PENDING");
      if (res.dkimAttributes?.Tokens?.length) {
        setDkimTokens(res.dkimAttributes.Tokens);
      }
      if (res.verifiedForSendingStatus) {
        toast.success(`Domain ${target} is fully verified and active for sending!`);
      } else {
        toast.info(`DNS verification is still pending for ${target}. DNS changes may take up to 24-48 hours.`);
      }
    } catch (err) {
      // Identity may not exist yet in SES
      setIdentityStatus("NOT_CONFIGURED");
    } finally {
      setCheckingDomainStatus(false);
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

    const providerLabel = provider === "ses" ? "AWS Simple Email Service (SES)" : "Twilio SendGrid";

    try {
      const res = await sendEmail({
        to: testEmail.trim(),
        subject: `🧪 Test Email from ${form.sender_name || status.sender_name || "Nirantar CRM"}`,
        text: `Hi there!\n\nThis is a live test email sent via ${providerLabel} from your CRM workspace.\n\nEverything is working smoothly!`,
        subAccountId: activeSubAccountId,
      });
      setTestSuccess(`Test email sent successfully via ${providerLabel}! (Message ID: ${res.id || "n/a"})`);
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
        description="Configure your outbound email infrastructure. Send transactional and marketing campaigns via AWS SES or Twilio SendGrid."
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

      {/* Provider Selector Card */}
      <div className="rounded-xl border border-line bg-surface-1 p-5 shadow-sm">
        <h3 className="text-sm font-semibold text-ink">Choose Outbound Email Provider</h3>
        <p className="mt-1 text-[12.5px] text-ink-3">
          Select which delivery engine carries your transactional and bulk campaign emails.
        </p>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {/* AWS SES Option */}
          <div
            onClick={() => canEdit && setProvider("ses")}
            className={`flex cursor-pointer flex-col justify-between rounded-lg border p-4 transition-all ${
              provider === "ses"
                ? "border-blue-500 bg-blue-500/10 shadow-sm"
                : "border-line bg-surface-2 hover:border-ink-4"
            } ${!canEdit ? "pointer-events-none opacity-80" : ""}`}
          >
            <div>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <ShieldCheck className={`h-5 w-5 ${provider === "ses" ? "text-blue-400" : "text-ink-3"}`} />
                  <span className="font-medium text-ink">Amazon Web Services (SES)</span>
                </div>
                <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold text-emerald-400">
                  85% Cheaper
                </span>
              </div>
              <p className="mt-2 text-[12px] text-ink-3">
                $0.10 per 1,000 emails ($0.0001/ea). High deliverability, Easy DKIM authentication, and dedicated IP options.
              </p>
            </div>
            <div className="mt-3 flex items-center gap-1.5 text-[11px] font-medium text-ink-2">
              <span className={`inline-block h-2 w-2 rounded-full ${provider === "ses" ? "bg-blue-400" : "bg-ink-4"}`} />
              {provider === "ses" ? "Active Provider" : "Click to select"}
            </div>
          </div>

          {/* Twilio SendGrid Option */}
          <div
            onClick={() => canEdit && setProvider("sendgrid")}
            className={`flex cursor-pointer flex-col justify-between rounded-lg border p-4 transition-all ${
              provider === "sendgrid"
                ? "border-blue-500 bg-blue-500/10 shadow-sm"
                : "border-line bg-surface-2 hover:border-ink-4"
            } ${!canEdit ? "pointer-events-none opacity-80" : ""}`}
          >
            <div>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Mail className={`h-5 w-5 ${provider === "sendgrid" ? "text-blue-400" : "text-ink-3"}`} />
                  <span className="font-medium text-ink">Twilio SendGrid</span>
                </div>
                <span className="rounded-full bg-surface-3 px-2 py-0.5 text-[11px] font-medium text-ink-3">
                  Legacy / BYO
                </span>
              </div>
              <p className="mt-2 text-[12px] text-ink-3">
                ~$0.75 - $0.90 per 1,000 emails. Connect your existing SendGrid API key and sub-account sending pool.
              </p>
            </div>
            <div className="mt-3 flex items-center gap-1.5 text-[11px] font-medium text-ink-2">
              <span className={`inline-block h-2 w-2 rounded-full ${provider === "sendgrid" ? "bg-blue-400" : "bg-ink-4"}`} />
              {provider === "sendgrid" ? "Active Provider" : "Click to select"}
            </div>
          </div>
        </div>
      </div>

      {/* Main Configuration Section */}
      <Section
        flush
        title={provider === "ses" ? "AWS SES Configuration" : "Twilio SendGrid Configuration"}
        description={
          provider === "ses"
            ? "Configure sending identity and AWS authentication."
            : "Connect your SendGrid account via API key."
        }
        actions={
          loading ? null : status.connected ? (
            <StatusPill tone="green">Connected ({provider === "ses" ? "AWS SES" : "SendGrid"})</StatusPill>
          ) : (
            <StatusPill>Not connected</StatusPill>
          )
        }
      >
        <form onSubmit={handleSave}>
          <div className="space-y-5 border-t border-line px-5 py-5">
            {/* AWS SES Mode & Credentials */}
            {provider === "ses" ? (
              <div className="space-y-4">
                <div>
                  <label className="mb-1.5 block text-[12.5px] font-medium text-ink-2">AWS Connection Mode</label>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <label
                      className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 ${
                        form.ses.auth_mode === "platform_managed"
                          ? "border-blue-500/60 bg-blue-500/5"
                          : "border-line bg-surface-2"
                      }`}
                    >
                      <input
                        type="radio"
                        name="auth_mode"
                        checked={form.ses.auth_mode === "platform_managed"}
                        onChange={() => setForm((f) => ({ ...f, ses: { ...f.ses, auth_mode: "platform_managed" } }))}
                        className="mt-0.5"
                        disabled={!canEdit}
                      />
                      <div>
                        <div className="text-[12.5px] font-medium text-ink">Platform Managed (Recommended)</div>
                        <div className="text-[11.5px] text-ink-3">
                          Uses high-reputation platform AWS pool. Low rate ($0.675 / 1k sends) deducted from your wallet balance.
                        </div>
                      </div>
                    </label>

                    <label
                      className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 ${
                        form.ses.auth_mode === "byo_keys"
                          ? "border-blue-500/60 bg-blue-500/5"
                          : "border-line bg-surface-2"
                      }`}
                    >
                      <input
                        type="radio"
                        name="auth_mode"
                        checked={form.ses.auth_mode === "byo_keys"}
                        onChange={() => setForm((f) => ({ ...f, ses: { ...f.ses, auth_mode: "byo_keys" } }))}
                        className="mt-0.5"
                        disabled={!canEdit}
                      />
                      <div>
                        <div className="text-[12.5px] font-medium text-ink">Custom AWS IAM Credentials (BYO)</div>
                        <div className="text-[11.5px] text-ink-3">
                          Provide your own AWS Access Key and Secret. Billed directly to your AWS account.
                        </div>
                      </div>
                    </label>
                  </div>
                </div>

                {form.ses.auth_mode === "byo_keys" && (
                  <div className="grid grid-cols-1 gap-4 rounded-lg border border-line bg-surface-2 p-4 sm:grid-cols-3">
                    <div>
                      <label className="mb-1 block text-[12px] font-medium text-ink-2">AWS Access Key ID</label>
                      <Input
                        type="text"
                        placeholder="AKIA…"
                        value={form.ses.access_key_id}
                        onChange={(e) => setForm((f) => ({ ...f, ses: { ...f.ses, access_key_id: e.target.value } }))}
                        disabled={!canEdit}
                        className="font-mono text-[12px]"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[12px] font-medium text-ink-2">AWS Secret Access Key</label>
                      <Input
                        type="password"
                        placeholder="Secret key"
                        value={form.ses.secret_access_key}
                        onChange={(e) => setForm((f) => ({ ...f, ses: { ...f.ses, secret_access_key: e.target.value } }))}
                        disabled={!canEdit}
                        className="font-mono text-[12px]"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[12px] font-medium text-ink-2">AWS Region</label>
                      <select
                        value={form.ses.region}
                        onChange={(e) => setForm((f) => ({ ...f, ses: { ...f.ses, region: e.target.value } }))}
                        disabled={!canEdit}
                        className="w-full rounded-md border border-line bg-surface-1 px-3 py-2 text-[12.5px] text-ink outline-none focus:border-blue-500"
                      >
                        {AWS_REGIONS.map((r) => (
                          <option key={r.value} value={r.value}>
                            {r.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              /* SendGrid Configuration */
              <div>
                <label htmlFor="sg-api-key" className="mb-1.5 block text-[12.5px] font-medium text-ink-2">
                  SendGrid API key {!status.connected && <span aria-hidden="true" className="text-ink-4">*</span>}
                </label>
                <Input
                  id="sg-api-key"
                  type="password"
                  autoComplete="off"
                  value={form.api_key}
                  onChange={(e) => setForm((f) => ({ ...f, api_key: e.target.value }))}
                  placeholder={
                    !canEdit
                      ? status.connected
                        ? status.inherited
                          ? "Using the agency's key."
                          : "A key is saved."
                        : "No key saved yet."
                      : status.connected
                      ? status.inherited
                        ? "Using the agency's key. Leave blank to keep using it."
                        : "Saved. Leave blank to keep it."
                      : "SG.…"
                  }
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
                  with at least Mail Send permission.
                </p>
              </div>
            )}

            {/* Sender Identity (Shared) */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="sg-sender-name" className="mb-1.5 block text-[12.5px] font-medium text-ink-2">
                  Sender display name
                </label>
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
                <label htmlFor="sg-from-email" className="mb-1.5 block text-[12.5px] font-medium text-ink-2">
                  From email address
                </label>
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
                  <p id="sg-from-email-hint" className="mt-1.5 text-[12px] text-red-300">
                    Enter a full email address, like you@yourdomain.com.
                  </p>
                ) : (
                  <p id="sg-from-email-hint" className="mt-1.5 text-[12px] text-ink-3">
                    Must be on a verified domain in AWS SES or SendGrid.
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* Action Buttons */}
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-5 py-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleTestConnection}
              disabled={testing || loading || (provider === "sendgrid" && !status.connected && !(form.api_key || "").trim())}
            >
              {testing ? <Loader2 aria-hidden="true" className="animate-spin" /> : <PlugZap aria-hidden="true" />}
              {testing ? "Testing…" : "Test Connection"}
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={!canEdit || saving || loading || fromEmailInvalid || (provider === "sendgrid" && !status.connected && !(form.api_key || "").trim())}
            >
              {saving && <Loader2 aria-hidden="true" className="animate-spin" />}
              {saving ? "Saving…" : "Save Settings"}
            </Button>
          </div>
        </form>
      </Section>

      {/* Easy DKIM & Domain Verification Wizard for AWS SES */}
      {provider === "ses" && (
        <Section
          title="Domain Authentication & Easy DKIM"
          description="Authenticate your sending domain with 3 CNAME DNS records so your emails land in the primary inbox."
          actions={
            identityStatus === "SUCCESS" ? (
              <StatusPill tone="green">Domain Verified</StatusPill>
            ) : identityStatus === "PENDING" ? (
              <StatusPill tone="yellow">DNS Verification Pending</StatusPill>
            ) : (
              <StatusPill>Unverified</StatusPill>
            )
          }
        >
          <div className="space-y-4 px-5 py-5">
            <div className="flex flex-col gap-2 sm:flex-row">
              <div className="relative flex-1">
                <Globe className="absolute left-3 top-2.5 h-4 w-4 text-ink-4" />
                <Input
                  type="text"
                  placeholder="yourcompany.com"
                  value={domainInput}
                  onChange={(e) => setDomainInput(e.target.value)}
                  className="pl-9"
                  disabled={!canEdit || verifyingDomain}
                />
              </div>
              <Button
                type="button"
                variant="outline"
                onClick={handleStartDomainVerification}
                disabled={!canEdit || verifyingDomain || !domainInput.trim()}
              >
                {verifyingDomain ? <Loader2 className="animate-spin" /> : <ShieldCheck />}
                {verifyingDomain ? "Generating DKIM…" : "Verify Domain"}
              </Button>
              {dkimTokens.length > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => checkDomainStatus()}
                  disabled={checkingDomainStatus}
                  className="shrink-0"
                >
                  <RefreshCw className={checkingDomainStatus ? "animate-spin" : ""} />
                  Check Status
                </Button>
              )}
            </div>

            {/* CNAME DNS Records Display */}
            {dkimTokens.length > 0 ? (
              <div className="mt-4 rounded-lg border border-line bg-surface-2 p-4">
                <div className="mb-3 flex items-center justify-between">
                  <span className="text-[12.5px] font-semibold text-ink">
                    Add these 3 CNAME records to your DNS provider (Cloudflare, GoDaddy, Namecheap):
                  </span>
                  <span className="text-[11px] text-ink-3">Easy DKIM (2048-bit)</span>
                </div>

                <div className="space-y-2.5 font-mono text-[11.5px]">
                  {dkimTokens.map((token, idx) => {
                    const hostName = `${token}._domainkey.${domainInput.trim().toLowerCase()}`;
                    const targetValue = `${token}.dkim.amazonses.com`;
                    return (
                      <div
                        key={token}
                        className="flex flex-col justify-between gap-2 rounded border border-line bg-surface-1 p-2.5 sm:flex-row sm:items-center"
                      >
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="text-[10.5px] font-semibold text-ink-3">CNAME {idx + 1} Host / Name:</div>
                          <div className="truncate text-ink-2">{hostName}</div>
                        </div>
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="text-[10.5px] font-semibold text-ink-3">Points to / Value:</div>
                          <div className="truncate text-ink-2">{targetValue}</div>
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => handleCopy(targetValue, `val-${idx}`)}
                          className="shrink-0 text-xs"
                        >
                          {copiedToken === `val-${idx}` ? <Check className="text-emerald-400" /> : <Copy />}
                          Copy Value
                        </Button>
                      </div>
                    );
                  })}
                </div>

                <p className="mt-3 flex items-center gap-1.5 text-[11.5px] text-ink-3">
                  <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
                  Once added, AWS SES will automatically verify DKIM and rotate keys every 90 days.
                </p>
              </div>
            ) : (
              <p className="text-[12px] text-ink-3">
                Enter your sending domain above and click <strong>Verify Domain</strong> to generate your unique AWS DKIM verification keys.
              </p>
            )}
          </div>
        </Section>
      )}

      {/* Live Test Send Section */}
      <Section title="Send a test email" description="Check deliverability end to end by sending a test message to your inbox.">
        <form onSubmit={handleSendTest} className="flex flex-col gap-2 sm:flex-row">
          <label htmlFor="sg-test-email" className="sr-only">
            Test recipient email
          </label>
          <Input
            id="sg-test-email"
            type="email"
            autoComplete="email"
            spellCheck={false}
            value={testEmail}
            onChange={(e) => {
              setTestEmail(e.target.value);
              setTestError("");
              setTestSuccess("");
            }}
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
