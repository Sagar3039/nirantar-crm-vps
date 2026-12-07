import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Section, StatusPill } from "@/components/app/kit";
import { LoadError, LoadingRows, SetupGuide, SwitchRow } from "@/components/platform/settings/parts";
import { callLeadAds } from "./leadAdsApi";
import { TESTING_TOOL_URL } from "./leadAdsModel";
import { Trans, useTranslation } from "@/i18n/react";

/**
 * Platform Settings > "Lead Ads": the switch that lets sub-accounts receive leads through the platform Meta app
 * (MetaConnectAppSettings). Off until the Meta app has the lead permissions and the Page webhook's `leadgen` field:
 * asking Facebook for a permission the app doesn't have would break connecting Pages. Saves on toggle.
 */

const DEFAULT_PERMISSIONS = ["leads_retrieval", "pages_read_engagement", "pages_manage_ads", "ads_management"];

/** The permission names as code, comma separated (a component, so <Trans> keeps the list in place of <perms/>). */
const PermissionList = ({ items }) => items.map((p, j) => <span key={p}>{j ? ", " : ""}<code>{p}</code></span>);

/** Setup steps; `permissions` are the extra Facebook Login permissions Lead Ads ask for (from the server). */
function steps(permissions, t) {
  const b = <b />;
  return [
    <>{t("leadAds.app.steps.meta_app")}</>,
    <Trans t={t} i18nKey="leadAds.app.steps.permissions" components={{ b, perms: <PermissionList items={permissions} /> }} />,
    <Trans t={t} i18nKey="leadAds.app.steps.webhook" components={{ b, code: <code /> }} />,
    <Trans t={t} i18nKey="leadAds.app.steps.turn_on" components={{ b }} />,
    <Trans
      t={t}
      i18nKey="leadAds.app.steps.test"
      components={{ tool: <a href={TESTING_TOOL_URL} target="_blank" rel="noreferrer" className="text-blue-300 underline-offset-2 hover:underline" /> }}
    />,
  ];
}

export default function LeadAdsAppSettings() {
  const { t } = useTranslation("settings");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setLoadError(null);
    callLeadAds("appSettings")
      .then((s) => alive && setStatus(s))
      .catch((err) => alive && setLoadError(err?.message || t("leadAds.app.load_failed")))
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [attempt]);

  const toggle = async (enabled) => {
    setSaving(true);
    try {
      const s = await callLeadAds("saveAppSettings", { enabled });
      setStatus(s);
      toast.success(enabled ? t("leadAds.app.toasts.on") : t("leadAds.app.toasts.off"));
    } catch (err) {
      toast.error(err?.message || t("leadAds.app.toasts.save_failed"));
    } finally {
      setSaving(false);
    }
  };

  const permissions = status?.permissions?.length ? status.permissions : DEFAULT_PERMISSIONS;

  return (
    <Section
      title={t("leadAds.manager.title")}
      description={t("leadAds.app.description")}
      actions={loading || loadError ? null : status?.lead_ads_enabled ? <StatusPill tone="green">{t("leadAds.app.on")}</StatusPill> : <StatusPill tone="neutral">{t("leadAds.app.off")}</StatusPill>}
      flush
    >
      {loadError ? <LoadError message={loadError} onRetry={() => setAttempt((n) => n + 1)} /> : loading ? <LoadingRows rows={1} /> : (
        <>
          <div className="border-t border-line">
            <SwitchRow
              id="lead-ads-switch"
              label={t("leadAds.app.switch")}
              description={status && !status.configured ? t("leadAds.app.switch_needs_app") : t("leadAds.app.switch_hint")}
              checked={Boolean(status?.lead_ads_enabled)}
              disabled={saving || (!status?.configured && !status?.lead_ads_enabled)}
              busy={saving}
              onChange={toggle}
            />
          </div>
          <SetupGuide steps={steps(permissions, t)} open={!status?.lead_ads_enabled} />
        </>
      )}
    </Section>
  );
}
