import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Section, StatusPill } from "@/components/app/kit";
import { CopyRow, LoadError, LoadingRows, SaveBar, SecretInput, SetupGuide, useReportDirty } from "@/components/platform/settings/parts";
import { callMeta } from "./MetaConnect";

/**
 * Platform Settings > "Facebook & Instagram": the one Meta app every sub-account connects its Facebook Pages and
 * Instagram accounts through. Saved by the metaSaveAppConfig callable into a server-only document (PlatformSecret/meta);
 * the App Secret is write-only: typed into an uncontrolled field, sent once, cleared, and only "saved" comes back.
 */

const STEPS = [
  <>In <a href="https://developers.facebook.com/apps" target="_blank" rel="noreferrer" className="text-blue-300 underline-offset-2 hover:underline">Meta for Developers</a>, create an app of type <b>Business</b>.</>,
  <>Add the <b>Messenger</b> and <b>Instagram</b> products (Instagram: &ldquo;API setup with Facebook login&rdquo;), plus <b>Facebook Login for Business</b>.</>,
  <>In <b>App settings → Basic</b>, copy the <b>App ID</b> and <b>App Secret</b> into the fields above and save.</>,
  <>In <b>Facebook Login → Settings</b>, add the <b>OAuth redirect URI</b> above to &ldquo;Valid OAuth Redirect URIs&rdquo;.</>,
  <>In the <b>Messenger</b> and <b>Instagram</b> webhook settings, paste the <b>Callback URL</b> and <b>Verify token</b> above, then subscribe to <code>messages</code> and <code>messaging_postbacks</code> (<code>message_echoes</code> is optional).</>,
  <>Request these permissions: <code>pages_show_list</code>, <code>pages_messaging</code>, <code>pages_manage_metadata</code>, <code>instagram_basic</code>, <code>instagram_manage_messages</code>, <code>business_management</code>. To let your team reply 1 to 7 days after a customer&apos;s last message, also request the <b>Human Agent</b> feature.</>,
  <>While the app is in <b>Development</b> mode, only people with a role on the app (admins, developers, testers) can connect Pages and message it. Submit for <b>App Review</b> and switch the app to <b>Live</b> for everyone else.</>,
];

const formOf = (s) => ({ app_id: s?.app_id || "", verify_token: s?.verify_token || "", graph_version: s?.graph_version || "v21.0" });

/** Same rules as the server (functions/src/conversations/meta/connect.js saveAppConfig). */
export function metaFormErrors(form, { secret = "", hasSecret = false } = {}) {
  const out = {};
  if (!/^\d{5,25}$/.test(form.app_id.trim())) out.app_id = "Enter the App ID: the number at the top of your Meta app's dashboard.";
  const s = secret.trim();
  if (!s && !hasSecret) out.app_secret = "Enter the App Secret (App settings → Basic).";
  else if (s && !/^[A-Za-z0-9]{16,64}$/.test(s)) out.app_secret = "That App Secret doesn't look right. Copy it again from App settings → Basic.";
  const t = form.verify_token.trim();
  if (t && !/^[\x21-\x7e]{8,128}$/.test(t)) out.verify_token = "Use 8 to 128 characters with no spaces, or leave it empty to generate one.";
  if (!/^v\d{1,2}\.\d{1,2}$/.test(form.graph_version.trim())) out.graph_version = 'It looks like "v21.0".';
  return out;
}

export default function MetaConnectAppSettings() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [form, setForm] = useState(formOf(null));
  const [errors, setErrors] = useState({});
  const [secretTyped, setSecretTyped] = useState(false);
  const [savedVersion, setSavedVersion] = useState(0);
  const secretRef = useRef(null);

  const apply = (s) => { setStatus(s); setForm(formOf(s)); };

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setLoadError(null);
    callMeta("metaAppStatus", {})
      .then((s) => alive && apply(s))
      .catch((err) => alive && setLoadError(err?.message || "Couldn't load the Meta app settings."))
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [attempt]);

  const dirty = Boolean(status) && (JSON.stringify(form) !== JSON.stringify(formOf(status)) || secretTyped);
  useReportDirty("meta", dirty);

  const clearSecret = () => { if (secretRef.current) secretRef.current.value = ""; setSecretTyped(false); };

  const save = async (e, { regenerate = false } = {}) => {
    e?.preventDefault?.();
    const secret = secretRef.current?.value || "";
    if (!regenerate) {
      const found = metaFormErrors(form, { secret, hasSecret: status?.has_secret });
      setErrors(found);
      const first = ["app_id", "app_secret", "verify_token", "graph_version"].find((k) => found[k]);
      if (first) { document.getElementById(`meta-${first.replace("_", "-")}`)?.focus(); return; }
    }
    setSaving(true);
    try {
      const s = await callMeta("metaSaveAppConfig", { ...form, app_id: form.app_id.trim(), app_secret: regenerate ? "" : secret.trim(), regenerate_verify_token: regenerate });
      clearSecret();
      apply(s);
      setSavedVersion((n) => n + 1);
      if (s?.warning) toast.warning(s.warning);
      else toast.success(regenerate ? "New verify token saved. Paste it into the Meta webhook settings." : "Meta app settings saved.");
    } catch (err) {
      toast.error(err?.message || "Couldn't save the Meta app settings.");
    } finally {
      setSaving(false);
    }
  };

  const set = (k) => (e) => { const v = e.target.value; setForm((f) => ({ ...f, [k]: v })); setErrors((x) => ({ ...x, [k]: undefined })); };

  return (
    <Section
      title="Facebook & Instagram (Meta app)"
      description="The Meta app sub-accounts use to connect their Facebook Pages and Instagram accounts to Conversations. Lead Ads, WhatsApp and Facebook publishing use it too."
      actions={loading ? null : status?.configured ? <StatusPill tone="green">Set up</StatusPill> : <StatusPill tone="neutral">Not set up</StatusPill>}
      flush
    >
      {loadError ? <LoadError message={loadError} onRetry={() => setAttempt((n) => n + 1)} /> : loading ? <LoadingRows rows={2} /> : (
        <form onSubmit={save} noValidate autoComplete="off" aria-label="Meta app settings">
          <div className="grid gap-4 border-t border-line p-5 sm:grid-cols-2">
            <Field id="meta-app-id" label="App ID" required error={errors.app_id}>
              <Input name="app_id" inputMode="numeric" autoComplete="off" spellCheck={false} disabled={saving} value={form.app_id} onChange={set("app_id")} placeholder="1234567890123456…" className="font-mono" />
            </Field>
            <SecretInput
              id="meta-app-secret"
              label="App Secret"
              required
              saved={Boolean(status?.has_secret)}
              inputRef={secretRef}
              disabled={saving}
              error={errors.app_secret}
              help="App settings → Basic → App Secret. Stored on the server and never shown again."
              onTyped={setSecretTyped}
              savedVersion={savedVersion}
            />
            <Field id="meta-verify-token" label="Verify token" hint="Any text you choose; Meta sends it back when you add the webhook. Leave empty to generate one." error={errors.verify_token}>
              <Input name="verify_token" autoComplete="off" spellCheck={false} disabled={saving} value={form.verify_token} onChange={set("verify_token")} className="font-mono" />
            </Field>
            <Field id="meta-graph-version" label="Graph API version" hint={"For example “v21.0”. The newest is in Meta’s changelog."} error={errors.graph_version}>
              <Input name="graph_version" autoComplete="off" spellCheck={false} disabled={saving} value={form.graph_version} onChange={set("graph_version")} className="font-mono" />
            </Field>
          </div>

          <div className="space-y-4 border-t border-line px-5 py-4">
            <CopyRow label="Callback URL (webhook)" value={status?.webhook_url || ""} hint="Use the same URL for the Messenger and the Instagram webhook." />
            <CopyRow label="Verify token" value={status?.verify_token || ""} />
            <CopyRow label="OAuth redirect URI" value={status?.oauth_redirect_uri || ""} />
            {status?.configured && (
              <Button type="button" variant="outline" size="sm" disabled={saving} onClick={() => save(null, { regenerate: true })}>
                {saving ? <Loader2 aria-hidden="true" className="animate-spin" /> : <RefreshCw aria-hidden="true" />} New Verify Token
              </Button>
            )}
          </div>

          <SetupGuide steps={STEPS} open={!status?.configured} />
          <SaveBar dirty={dirty} saving={saving} saveText="Save Meta App" onDiscard={() => { setForm(formOf(status)); clearSecret(); setErrors({}); }} />
        </form>
      )}
    </Section>
  );
}

