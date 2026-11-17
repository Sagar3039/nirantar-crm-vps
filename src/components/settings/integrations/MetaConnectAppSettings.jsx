import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Check, Copy, Loader2, RefreshCw, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Section, StatusPill } from "@/components/app/kit";
import { callMeta } from "./MetaConnect";

/**
 * Platform Settings > "Meta (Facebook & Instagram) app": the one Meta app every sub-account connects its Facebook
 * Pages and Instagram accounts through. Saved by the metaSaveAppConfig callable into a server-only document; the App
 * Secret is never sent back to the browser (only "saved" / "not saved").
 */

function CopyRow({ label, value, hint }) {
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
        <code className="min-w-0 flex-1 truncate rounded-lg border border-line bg-surface-2 px-3 py-2 font-mono text-[12.5px] text-ink" title={value}>
          {value || "—"}
        </code>
        <Button type="button" size="sm" variant="outline" onClick={copy} disabled={!value} aria-label={`Copy ${label}`}>
          {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      {hint && <p className="text-[12px] text-ink-3">{hint}</p>}
    </div>
  );
}

const STEPS = [
  <>In <a href="https://developers.facebook.com/apps" target="_blank" rel="noreferrer" className="text-blue-300 underline-offset-2 hover:underline">Meta for Developers</a>, create an app of type <b>Business</b>.</>,
  <>Add the <b>Messenger</b> and <b>Instagram</b> products (Instagram: "API setup with Facebook login"), plus <b>Facebook Login for Business</b>.</>,
  <>In <b>App settings → Basic</b>, copy the <b>App ID</b> and <b>App Secret</b> into the fields above and save.</>,
  <>In <b>Facebook Login → Settings</b>, add the <b>OAuth redirect URI</b> below to "Valid OAuth Redirect URIs".</>,
  <>In the <b>Messenger</b> and <b>Instagram</b> webhook settings, paste the <b>Callback URL</b> and <b>Verify token</b> below, then subscribe to <code>messages</code> and <code>messaging_postbacks</code> (<code>message_echoes</code> is optional).</>,
  <>Request these permissions: <code>pages_show_list</code>, <code>pages_messaging</code>, <code>pages_manage_metadata</code>, <code>instagram_basic</code>, <code>instagram_manage_messages</code>, <code>business_management</code>. To let your team reply 1 to 7 days after a customer's last message, also request the <b>Human Agent</b> feature.</>,
  <>While the app is in <b>Development</b> mode, only people with a role on the app (admins, developers, testers) can connect Pages and message it. Submit for <b>App Review</b> and switch the app to <b>Live</b> for everyone else.</>,
];

export default function MetaConnectAppSettings() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [form, setForm] = useState({ app_id: "", app_secret: "", verify_token: "", graph_version: "v21.0" });

  const apply = (s) => {
    setStatus(s);
    setForm({ app_id: s?.app_id || "", app_secret: "", verify_token: s?.verify_token || "", graph_version: s?.graph_version || "v21.0" });
  };

  useEffect(() => {
    let alive = true;
    callMeta("metaAppStatus", {})
      .then((s) => alive && apply(s))
      .catch((err) => alive && setLoadError(err?.message || "Couldn't load the Meta app settings."))
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, []);

  const save = async (e, { regenerate = false } = {}) => {
    e?.preventDefault?.();
    setSaving(true);
    try {
      const s = await callMeta("metaSaveAppConfig", { ...form, regenerate_verify_token: regenerate });
      apply(s);
      if (s?.warning) toast.warning(s.warning);
      else toast.success(regenerate ? "New verify token saved. Paste it into the Meta webhook settings." : "Meta app settings saved.");
    } catch (err) {
      toast.error(err?.message || "Couldn't save the Meta app settings.");
    } finally {
      setSaving(false);
    }
  };

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <Section
      title="Meta (Facebook & Instagram) app"
      description="The Meta app sub-accounts use to connect their Facebook Pages and Instagram accounts to Conversations."
      actions={loading ? null : status?.configured ? <StatusPill tone="green">Set up</StatusPill> : <StatusPill tone="neutral">Not set up</StatusPill>}
    >
      {loadError ? (
        <p role="alert" className="text-[13px] text-red-300">{loadError}</p>
      ) : (
        <form onSubmit={save} className="space-y-5" aria-busy={loading}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="App ID" required>
              <Input inputMode="numeric" autoComplete="off" spellCheck={false} disabled={loading} value={form.app_id} onChange={set("app_id")} placeholder="1234567890123456" />
            </Field>
            <Field label="App Secret" required={!status?.has_secret} hint={status?.has_secret ? "Saved. Leave blank to keep it." : "App settings → Basic → App Secret."}>
              <Input type="password" autoComplete="new-password" spellCheck={false} disabled={loading} value={form.app_secret} onChange={set("app_secret")} placeholder={status?.has_secret ? "••••••••••••••••" : ""} />
            </Field>
            <Field label="Verify token" hint="Any text you choose; Meta sends it back when you add the webhook. Leave blank to generate one.">
              <Input autoComplete="off" spellCheck={false} disabled={loading} value={form.verify_token} onChange={set("verify_token")} />
            </Field>
            <Field label="Graph API version" hint='For example "v21.0".'>
              <Input autoComplete="off" spellCheck={false} disabled={loading} value={form.graph_version} onChange={set("graph_version")} />
            </Field>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            {status?.configured && (
              <Button type="button" variant="ghost" disabled={saving || loading} onClick={() => save(null, { regenerate: true })}>
                <RefreshCw aria-hidden="true" />
                New verify token
              </Button>
            )}
            <Button type="submit" disabled={saving || loading}>
              {saving ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Save aria-hidden="true" />}
              {saving ? "Saving…" : "Save Meta App"}
            </Button>
          </div>

          <div className="space-y-4 border-t border-line pt-4">
            <CopyRow label="Callback URL (webhook)" value={status?.webhook_url || ""} hint="Use the same URL for the Messenger and the Instagram webhook." />
            <CopyRow label="Verify token" value={status?.verify_token || ""} hint={status?.verify_token ? null : "Save the app first to get one."} />
            <CopyRow label="OAuth redirect URI" value={status?.oauth_redirect_uri || ""} />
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
