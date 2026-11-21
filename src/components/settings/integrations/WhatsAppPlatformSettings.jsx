import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Check, Copy, Loader2, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Section, StatusPill } from "@/components/app/kit";
import { whatsappCall } from "@/lib/whatsappApi";

/**
 * Platform Settings > "WhatsApp Business Platform": the WhatsApp side of the platform's Meta app (the App ID / Secret /
 * verify token are saved in the Meta app section above). Stores the Embedded Signup configuration ID and shows the
 * WhatsApp webhook to paste into the Meta app. Platform admins only (the `whatsapp` callable's app_status /
 * save_app_config ops).
 */

function CopyRow({ label, value }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error("Couldn't copy. Select the text and copy it instead.");
    }
  };
  return (
    <div className="space-y-1.5">
      <p className="text-[12.5px] font-medium text-ink-2">{label}</p>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-lg border border-line bg-surface-2 px-3 py-2 font-mono text-[12.5px] text-ink" title={value}>{value || "—"}</code>
        <Button type="button" size="sm" variant="outline" onClick={copy} disabled={!value} aria-label={`Copy ${label}`}>
          {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
    </div>
  );
}

const STEPS = [
  <>In the same Meta app, add the <b>WhatsApp</b> product. Meta bills each customer's own WhatsApp Business account; the platform is never charged.</>,
  <>In <b>WhatsApp → Configuration</b>, set the <b>Callback URL</b> and <b>Verify token</b> below, then subscribe to the webhook fields <code>messages</code> and <code>message_template_status_update</code> (optional: <code>message_template_quality_update</code>, <code>template_category_update</code>).</>,
  <>Request advanced access to <code>whatsapp_business_management</code>, <code>whatsapp_business_messaging</code> and <code>business_management</code> (App Review), and become a Tech Provider so customers can connect their own WhatsApp Business accounts.</>,
  <>In <b>Facebook Login for Business → Configurations</b>, create a configuration from the template "WhatsApp Embedded Signup Configuration With 60 Expiration Token" (or the WhatsApp Embedded Signup login variation) and paste its <b>configuration ID</b> above.</>,
  <>In <b>Facebook Login for Business → Settings</b>, turn on Client OAuth login, Web OAuth login, Enforce HTTPS, Embedded Browser OAuth login and Login with the JavaScript SDK, and add your app domains (https only) to <b>Allowed domains</b>.</>,
  <>Without a configuration ID, sub-account admins can still connect a number manually with a phone number ID and a permanent system user token.</>,
];

export default function WhatsAppPlatformSettings() {
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [configId, setConfigId] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    whatsappCall("app_status")
      .then((s) => { if (alive) { setStatus(s); setConfigId(s?.embedded_signup_config_id || ""); } })
      .catch((err) => alive && setLoadError(err?.message || "Couldn't load the WhatsApp settings."))
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, []);

  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const s = await whatsappCall("save_app_config", { embedded_signup_config_id: configId.trim() });
      setStatus(s);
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
      description="Lets sub-accounts connect their own WhatsApp Business number (Meta Cloud API) through the Meta app above."
      actions={loading ? null : ready ? <StatusPill tone="green">Embedded Signup on</StatusPill> : status?.meta_configured ? <StatusPill tone="amber">Manual connection only</StatusPill> : <StatusPill tone="neutral">Set up the Meta app first</StatusPill>}
    >
      {loadError ? (
        <p role="alert" className="text-[13px] text-red-300">{loadError}</p>
      ) : (
        <form onSubmit={save} className="space-y-5" aria-busy={loading}>
          <Field label="Embedded Signup configuration ID" hint="Facebook Login for Business → Configurations. Leave blank to offer only the manual connection." id="wa-config-id">
            <Input id="wa-config-id" inputMode="numeric" autoComplete="off" disabled={loading} value={configId} onChange={(e) => setConfigId(e.target.value.replace(/\D/g, ""))} placeholder="1234567890123456" />
          </Field>
          <div className="flex justify-end">
            <Button type="submit" disabled={saving || loading}>
              {saving ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Save aria-hidden="true" />}
              {saving ? "Saving…" : "Save WhatsApp Settings"}
            </Button>
          </div>
          <div className="space-y-4 border-t border-line pt-4">
            <CopyRow label="WhatsApp callback URL (webhook)" value={status?.webhook_url || ""} />
            <CopyRow label="Verify token (same as the Meta app's)" value={status?.verify_token || ""} />
            {status && <p className="text-[12px] text-ink-3">Graph API version in use: {status.graph_version} (change it in the Meta app section above; the newest is listed in Meta's changelog).</p>}
          </div>
          <div className="border-t border-line pt-4">
            <h3 className="text-[13px] font-semibold text-ink">How to set it up</h3>
            <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-[12.5px] leading-5 text-ink-2 [&_code]:rounded [&_code]:bg-surface-3 [&_code]:px-1 [&_code]:text-[12px]">
              {STEPS.map((s, i) => <li key={i}>{s}</li>)}
            </ol>
          </div>
        </form>
      )}
    </Section>
  );
}
