import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Field, Section, StatusPill } from "@/components/app/kit";
import { CopyRow, LoadError, LoadingRows, SaveBar, SetupGuide, useReportDirty } from "@/components/platform/settings/parts";
import { whatsappCall } from "@/lib/whatsappApi";
import { Trans, useTranslation } from "@/i18n/react";

/**
 * Platform Settings > "WhatsApp": the WhatsApp side of the platform's Meta app (the App ID / Secret / verify token are
 * saved in the Facebook & Instagram section). Stores the Embedded Signup configuration ID and shows the WhatsApp
 * webhook to paste into the Meta app. Platform admins only (the `whatsapp` callable's app_status / save_app_config ops).
 */

/** Setup steps (settings:integrations.whatsapp.steps.*); tags in the text: <b>, <code>. */
const STEP_KEYS = ["product", "webhook", "access", "configuration", "login_settings", "manual"];
const steps = (t) => STEP_KEYS.map((k) => <Trans key={k} t={t} i18nKey={`integrations.whatsapp.steps.${k}`} components={{ b: <b />, code: <code /> }} />);

export default function WhatsAppPlatformSettings() {
  const { t } = useTranslation("settings");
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
      .catch((err) => alive && setLoadError(err?.message || t("integrations.whatsapp.load_failed")))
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
      toast.success(t("integrations.whatsapp.saved"));
    } catch (err) {
      toast.error(err?.message || t("integrations.whatsapp.save_failed"));
    } finally {
      setSaving(false);
    }
  };

  const ready = status?.meta_configured && status?.embedded_signup_config_id;
  return (
    <Section
      title={t("integrations.whatsapp.title")}
      description={t("integrations.whatsapp.description")}
      actions={loading || loadError ? null : ready ? <StatusPill tone="green">{t("integrations.whatsapp.status_ready")}</StatusPill> : status?.meta_configured ? <StatusPill tone="amber">{t("integrations.whatsapp.status_manual")}</StatusPill> : <StatusPill tone="neutral">{t("integrations.whatsapp.status_no_app")}</StatusPill>}
      flush
    >
      {loadError ? <LoadError message={loadError} onRetry={() => setAttempt((n) => n + 1)} /> : loading ? <LoadingRows rows={1} /> : (
        <form onSubmit={save} noValidate aria-label={t("integrations.whatsapp.form_label")}>
          <div className="border-t border-line p-5">
            <Field label={t("integrations.whatsapp.config_id")} hint={t("integrations.whatsapp.config_id_hint")} id="wa-config-id">
              <Input inputMode="numeric" autoComplete="off" disabled={saving} value={configId} onChange={(e) => setConfigId(e.target.value.replace(/\D/g, ""))} placeholder="1234567890123456…" className="font-mono" />
            </Field>
          </div>
          <div className="space-y-4 border-t border-line px-5 py-4">
            <CopyRow label={t("integrations.whatsapp.callback_url")} value={status?.webhook_url || ""} />
            <CopyRow label={t("integrations.whatsapp.verify_token")} value={status?.verify_token || ""} emptyText={t("integrations.whatsapp.verify_token_empty")} />
            {status && (
              <p className="text-[12px] text-ink-3">
                <Trans t={t} i18nKey="integrations.whatsapp.graph_version" values={{ version: status.graph_version }} components={{ v: <span translate="no" className="font-mono" /> }} />
              </p>
            )}
          </div>
          <SetupGuide steps={steps(t)} open={!ready} />
          <SaveBar dirty={dirty} saving={saving} saveText={t("integrations.whatsapp.save")} onDiscard={() => setConfigId(status?.embedded_signup_config_id || "")} />
        </form>
      )}
    </Section>
  );
}
