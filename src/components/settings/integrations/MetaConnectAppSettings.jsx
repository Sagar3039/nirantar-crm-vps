import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Section, StatusPill } from "@/components/app/kit";
import { CopyRow, LoadError, LoadingRows, SaveBar, SecretInput, SetupGuide, useReportDirty } from "@/components/platform/settings/parts";
import { callMeta } from "./MetaConnect";
import { Trans, useTranslation } from "@/i18n/react";

/**
 * Platform Settings > "Facebook & Instagram": the one Meta app every sub-account connects its Facebook Pages and
 * Instagram accounts through. Saved by the metaSaveAppConfig callable into a server-only document (PlatformSecret/meta);
 * the App Secret is write-only: typed into an uncontrolled field, sent once, cleared, and only "saved" comes back.
 */

/** Setup steps (settings:metaConnect.app.steps.*); tags in the text: <b>, <code>, <link> (Meta for Developers). */
const STEP_KEYS = ["create", "products", "credentials", "redirect", "webhooks", "permissions", "live"];
const steps = (t) => STEP_KEYS.map((k) => (
  <Trans
    key={k}
    t={t}
    i18nKey={`metaConnect.app.steps.${k}`}
    components={{
      b: <b />,
      code: <code />,
      link: <a href="https://developers.facebook.com/apps" target="_blank" rel="noreferrer" className="text-blue-300 underline-offset-2 hover:underline" />,
    }}
  />
));

const formOf = (s) => ({ app_id: s?.app_id || "", verify_token: s?.verify_token || "", graph_version: s?.graph_version || "v21.0" });

/** Same rules as the server (functions/src/conversations/meta/connect.js saveAppConfig). `t`: useTranslation("settings"). */
export function metaFormErrors(form, { secret = "", hasSecret = false, t = (key, o) => o.defaultValue } = {}) {
  const out = {};
  if (!/^\d{5,25}$/.test(form.app_id.trim())) out.app_id = t("metaConnect.app.errors.app_id", { defaultValue: "Enter the App ID: the number at the top of your Meta app's dashboard." });
  const s = secret.trim();
  if (!s && !hasSecret) out.app_secret = t("metaConnect.app.errors.secret_missing", { defaultValue: "Enter the App Secret (App settings → Basic)." });
  else if (s && !/^[A-Za-z0-9]{16,64}$/.test(s)) out.app_secret = t("metaConnect.app.errors.secret_invalid", { defaultValue: "That App Secret doesn't look right. Copy it again from App settings → Basic." });
  const token = form.verify_token.trim();
  if (token && !/^[\x21-\x7e]{8,128}$/.test(token)) out.verify_token = t("metaConnect.app.errors.verify_token", { defaultValue: "Use 8 to 128 characters with no spaces, or leave it empty to generate one." });
  if (!/^v\d{1,2}\.\d{1,2}$/.test(form.graph_version.trim())) out.graph_version = t("metaConnect.app.errors.graph_version", { defaultValue: 'It looks like "v21.0".' });
  return out;
}

export default function MetaConnectAppSettings() {
  const { t } = useTranslation("settings");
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
      .catch((err) => alive && setLoadError(err?.message || t("metaConnect.app.load_failed")))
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
      const found = metaFormErrors(form, { secret, hasSecret: status?.has_secret, t });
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
      else toast.success(regenerate ? t("metaConnect.app.toasts.token_saved") : t("metaConnect.app.toasts.saved"));
    } catch (err) {
      toast.error(err?.message || t("metaConnect.app.toasts.save_failed"));
    } finally {
      setSaving(false);
    }
  };

  const set = (k) => (e) => { const v = e.target.value; setForm((f) => ({ ...f, [k]: v })); setErrors((x) => ({ ...x, [k]: undefined })); };

  return (
    <Section
      title={t("metaConnect.app.title")}
      description={t("metaConnect.app.description")}
      actions={loading ? null : status?.configured ? <StatusPill tone="green">{t("metaConnect.app.set_up")}</StatusPill> : <StatusPill tone="neutral">{t("metaConnect.app.not_set_up")}</StatusPill>}
      flush
    >
      {loadError ? <LoadError message={loadError} onRetry={() => setAttempt((n) => n + 1)} /> : loading ? <LoadingRows rows={2} /> : (
        <form onSubmit={save} noValidate autoComplete="off" aria-label={t("metaConnect.app.form_label")}>
          <div className="grid gap-4 border-t border-line p-5 sm:grid-cols-2">
            <Field id="meta-app-id" label={t("metaConnect.app.app_id")} required error={errors.app_id}>
              <Input name="app_id" inputMode="numeric" autoComplete="off" spellCheck={false} disabled={saving} value={form.app_id} onChange={set("app_id")} placeholder="1234567890123456…" className="font-mono" />
            </Field>
            <SecretInput
              id="meta-app-secret"
              label={t("metaConnect.app.app_secret")}
              required
              saved={Boolean(status?.has_secret)}
              inputRef={secretRef}
              disabled={saving}
              error={errors.app_secret}
              help={t("metaConnect.app.app_secret_help")}
              onTyped={setSecretTyped}
              savedVersion={savedVersion}
            />
            <Field id="meta-verify-token" label={t("metaConnect.app.verify_token")} hint={t("metaConnect.app.verify_token_hint")} error={errors.verify_token}>
              <Input name="verify_token" autoComplete="off" spellCheck={false} disabled={saving} value={form.verify_token} onChange={set("verify_token")} className="font-mono" />
            </Field>
            <Field id="meta-graph-version" label={t("metaConnect.app.graph_version")} hint={t("metaConnect.app.graph_version_hint")} error={errors.graph_version}>
              <Input name="graph_version" autoComplete="off" spellCheck={false} disabled={saving} value={form.graph_version} onChange={set("graph_version")} className="font-mono" />
            </Field>
          </div>

          <div className="space-y-4 border-t border-line px-5 py-4">
            <CopyRow label={t("metaConnect.app.callback_url")} value={status?.webhook_url || ""} hint={t("metaConnect.app.callback_url_hint")} />
            <CopyRow label={t("metaConnect.app.verify_token")} value={status?.verify_token || ""} />
            <CopyRow label={t("metaConnect.app.redirect_uri")} value={status?.oauth_redirect_uri || ""} />
            {status?.configured && (
              <Button type="button" variant="outline" size="sm" disabled={saving} onClick={() => save(null, { regenerate: true })}>
                {saving ? <Loader2 aria-hidden="true" className="animate-spin" /> : <RefreshCw aria-hidden="true" />} {t("metaConnect.app.new_token")}
              </Button>
            )}
          </div>

          <SetupGuide steps={steps(t)} open={!status?.configured} />
          <SaveBar dirty={dirty} saving={saving} saveText={t("metaConnect.app.save")} onDiscard={() => { setForm(formOf(status)); clearSecret(); setErrors({}); }} />
        </form>
      )}
    </Section>
  );
}

