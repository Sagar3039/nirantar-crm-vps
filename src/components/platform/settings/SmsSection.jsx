import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Section, StatusPill } from "@/components/app/kit";
import { Notice } from "@/components/settings/email/parts";
import { getTwilioStatus } from "@/lib/twilioCredentialsService";
import { LEGACY_KEYS } from "./usePlatformConfig";
import { LoadError, LoadingRows } from "./parts";
import { useTranslation } from "@/i18n/react";

/**
 * SMS & Calls: the platform's own Twilio account (TwilioCredentials "agency_default", encrypted, functions only). It
 * sends one-time sign-in codes (Twilio Verify) and is the fallback for agencies without their own account. Saved in
 * Settings > Phone Integration (the saveTwilioCredentials callable); this section reads only its status
 * (getTwilioStatus: masked SID, numbers, on/off), never a key.
 */
export default function SmsSection({ config }) {
  const { t } = useTranslation("platform");
  const [status, setStatus] = useState(null);
  const [state, setState] = useState({ loading: true, error: "" });
  const legacy = LEGACY_KEYS.slice(0, 2).some((k) => Boolean(config?.data?.[k]));

  const load = useCallback(async () => {
    setState({ loading: true, error: "" });
    try {
      setStatus(await getTwilioStatus("agency_default"));
      setState({ loading: false, error: "" });
    } catch (err) {
      setState({ loading: false, error: err?.message || t("settings.sms.load_failed") });
    }
  }, [t]);
  useEffect(() => { load(); }, [load]);

  const connected = Boolean(status?.connected);
  const rows = status ? [
    [t("settings.sms.rows.account"), connected ? <span translate="no" className="font-mono">{status.account_sid_masked || t("settings.sms.saved")}</span> : t("settings.sms.not_saved")],
    [t("settings.sms.rows.default_number"), status.default_number || t("settings.sms.none")],
    [t("settings.sms.rows.country_code"), status.default_country_code ? `+${String(status.default_country_code).replace(/^\+/, "")}` : t("settings.sms.not_set")],
    [t("settings.sms.rows.calls"), status.voice_configured ? t("settings.on") : t("settings.off")],
    [t("settings.sms.rows.whatsapp"), status.whatsapp_configured ? t("settings.on") : t("settings.off")],
    [t("settings.sms.rows.numbers"), String((status.cached_numbers || []).length)],
  ] : [];

  return (
    <Section
      title={t("settings.sms.title")}
      description={t("settings.sms.description")}
      actions={state.loading ? null : connected ? <StatusPill tone="green">{t("settings.connected")}</StatusPill> : <StatusPill tone="neutral">{t("settings.not_set_up")}</StatusPill>}
      flush
    >
      {state.error ? <LoadError message={state.error} onRetry={load} /> : state.loading ? <LoadingRows rows={2} /> : (
        <>
          <dl className="grid gap-x-6 gap-y-3 border-t border-line px-5 py-4 sm:grid-cols-2">
            {rows.map(([label, value]) => (
              <div key={label} className="min-w-0">
                <dt className="text-[12px] text-ink-3">{label}</dt>
                <dd className="mt-0.5 break-words text-[13px] text-ink tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
          {!connected && (
            <div className="px-5 pb-4">
              <Notice tone="amber"><p>{t("settings.sms.codes_off")}</p></Notice>
            </div>
          )}
          {legacy && (
            <div className="px-5 pb-4">
              <Notice tone="red"><p>{t("settings.sms.legacy_keys")}</p></Notice>
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-3">
            <p className="text-[12.5px] text-ink-3">{t("settings.sms.where_entered")}</p>
            <Button asChild size="sm" variant="outline">
              <Link to="/settings?tab=phone">{t("settings.sms.open_phone")} <ArrowUpRight aria-hidden="true" /></Link>
            </Button>
          </div>
        </>
      )}
    </Section>
  );
}
