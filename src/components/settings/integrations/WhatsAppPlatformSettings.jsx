import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Field, Section, StatusPill } from "@/components/app/kit";
import { CopyRow, LoadError, LoadingRows, SaveBar, SetupGuide, useReportDirty } from "@/components/platform/settings/parts";
import { whatsappCall } from "@/lib/whatsappApi";

/**
 * Platform Settings > "WhatsApp": the WhatsApp side of the platform's Meta app (the App ID / Secret / verify token are
 * saved in the Facebook & Instagram section). Stores the Embedded Signup configuration ID and shows the WhatsApp
 * webhook to paste into the Meta app. Platform admins only (the `whatsapp` callable's app_status / save_app_config ops).
 */

const STEPS = [
  <>In the same Meta app, add the <b>WhatsApp</b> product. Meta bills each customer&apos;s own WhatsApp Business account; the platform is never charged.</>,
  <>In <b>WhatsApp → Configuration</b>, set the <b>Callback URL</b> and <b>Verify token</b> above, then subscribe to the webhook fields <code>messages</code> and <code>message_template_status_update</code> (optional: <code>message_template_quality_update</code>, <code>template_category_update</code>).</>,
  <>Request advanced access to <code>whatsapp_business_management</code>, <code>whatsapp_business_messaging</code> and <code>business_management</code> (App Review), and become a Tech Provider so customers can connect their own WhatsApp Business accounts.</>,
  <>In <b>Facebook Login for Business → Configurations</b>, create a configuration from the template &ldquo;WhatsApp Embedded Signup Configuration With 60 Expiration Token&rdquo; (or the WhatsApp Embedded Signup login variation) and paste its <b>configuration ID</b> above.</>,
  <>In <b>Facebook Login for Business → Settings</b>, turn on Client OAuth login, Web OAuth login, Enforce HTTPS, Embedded Browser OAuth login and Login with the JavaScript SDK, and add your app domains (https only) to <b>Allowed domains</b>.</>,
  <>Without a configuration ID, sub-account admins can still connect a number manually with a phone number ID and a permanent system user token.</>,
];

export default function WhatsAppPlatformSettings() {
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [configId, setConfigId] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setLoadError(null);
    whatsappCall("app_status")
      .then((s) => { if (alive) { setStatus(s); setConfigId(s?.embedded_signup_config_id || ""); } })
      .catch((err) => alive && setLoadError(err?.message || "Couldn't load the WhatsApp settings."))
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [attempt]);

  const dirty = Boolean(status) && configId !== (status?.embedded_signup_config_id || "");
  useReportDirty("whatsapp", dirty);

  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const s = await whatsappCall("save_app_config", { embedded_signup_config_id: configId.trim() });
      setStatus(s);
      setConfigId(s?.embedded_signup_config_id || "");
      toast.success("WhatsApp settings saved.");
    } catch (err) {
      toast.error(err?.message || "Couldn't save the WhatsApp settings.");
    } finally {
      setSaving(false);
    }
  };

  const ready = status?.meta_configured && status?.embedded_signup_config_id;
  return (
    <Section
      title="WhatsApp Business Platform"
      description="Lets sub-accounts connect their own WhatsApp Business number (Meta Cloud API) through the platform's Meta app."
      actions={loading || loadError ? null : ready ? <StatusPill tone="green">Embedded Signup on</StatusPill> : status?.meta_configured ? <StatusPill tone="amber">Manual connection only</StatusPill> : <StatusPill tone="neutral">Set up the Meta app first</StatusPill>}
      flush
    >
      {loadError ? <LoadError message={loadError} onRetry={() => setAttempt((n) => n + 1)} /> : loading ? <LoadingRows rows={1} /> : (
        <form onSubmit={save} noValidate aria-label="WhatsApp settings">
          <div className="border-t border-line p-5">
            <Field label="Embedded Signup configuration ID" hint="Facebook Login for Business → Configurations. Leave empty to offer only the manual connection." id="wa-config-id">
              <Input inputMode="numeric" autoComplete="off" disabled={saving} value={configId} onChange={(e) => setConfigId(e.target.value.replace(/\D/g, ""))} placeholder="1234567890123456…" className="font-mono" />
            </Field>
          </div>
          <div className="space-y-4 border-t border-line px-5 py-4">
            <CopyRow label="WhatsApp callback URL (webhook)" value={status?.webhook_url || ""} />
            <CopyRow label="Verify token (same as the Meta app's)" value={status?.verify_token || ""} emptyText="Save the Meta app first." />
            {status && <p className="text-[12px] text-ink-3">Graph API version in use: <span translate="no" className="font-mono">{status.graph_version}</span> (change it in the Facebook &amp; Instagram section).</p>}
          </div>
          <SetupGuide steps={STEPS} open={!ready} />
          <SaveBar dirty={dirty} saving={saving} saveText="Save WhatsApp Settings" onDiscard={() => setConfigId(status?.embedded_signup_config_id || "")} />
        </form>
      )}
    </Section>
  );
}
