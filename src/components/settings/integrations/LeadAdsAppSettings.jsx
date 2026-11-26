import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Section, StatusPill } from "@/components/app/kit";
import { LoadError, LoadingRows, SetupGuide, SwitchRow } from "@/components/platform/settings/parts";
import { callLeadAds } from "./leadAdsApi";
import { TESTING_TOOL_URL } from "./leadAdsModel";

/**
 * Platform Settings > "Lead Ads": the switch that lets sub-accounts receive leads through the platform Meta app
 * (MetaConnectAppSettings). Off until the Meta app has the lead permissions and the Page webhook's `leadgen` field:
 * asking Facebook for a permission the app doesn't have would break connecting Pages. Saves on toggle.
 */

const DEFAULT_PERMISSIONS = ["leads_retrieval", "pages_read_engagement", "pages_manage_ads", "ads_management"];

/** Setup steps; `permissions` are the extra Facebook Login permissions Lead Ads ask for (from the server). */
function steps(permissions) {
  return [
    <>Set up the Meta app first (Facebook &amp; Instagram: Messenger webhook and Facebook Login).</>,
    <>
      In the Meta app, add the <b>Marketing API</b> product if it isn&apos;t there, and in <b>App Review → Permissions and features</b> request{" "}
      {permissions.map((p, j) => <span key={p}>{j ? ", " : ""}<code>{p}</code></span>)} (plus the Messenger ones). Agencies serving other
      businesses need Advanced Access.
    </>,
    <>In <b>Webhooks</b>, choose the <b>Page</b> object (the same Callback URL and Verify token as Messenger) and subscribe to the <code>leadgen</code> field.</>,
    <>Turn the switch on. Sub-accounts then click <b>Reconnect</b> on their Facebook card once, allowing the new permissions, so their Pages start sending leads.</>,
    <>
      Check it with Meta&apos;s{" "}
      <a href={TESTING_TOOL_URL} target="_blank" rel="noreferrer" className="text-blue-300 underline-offset-2 hover:underline">Lead Ads Testing Tool</a>:
      a test lead shows up in the sub-account under Settings → Integrations → Facebook &amp; Instagram Lead Ads.
    </>,
  ];
}

export default function LeadAdsAppSettings() {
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
      .catch((err) => alive && setLoadError(err?.message || "Couldn't load the Lead Ads setting."))
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [attempt]);

  const toggle = async (enabled) => {
    setSaving(true);
    try {
      const s = await callLeadAds("saveAppSettings", { enabled });
      setStatus(s);
      toast.success(enabled ? "Lead Ads turned on. Sub-accounts reconnect their Facebook Page once to start receiving leads." : "Lead Ads turned off. New leads are ignored until you turn them on again.");
    } catch (err) {
      toast.error(err?.message || "Couldn't change the Lead Ads setting.");
    } finally {
      setSaving(false);
    }
  };

  const permissions = status?.permissions?.length ? status.permissions : DEFAULT_PERMISSIONS;

  return (
    <Section
      title="Facebook & Instagram Lead Ads"
      description="Lets sub-accounts receive leads from their Facebook and Instagram lead ad forms as contacts, through the platform's Meta app."
      actions={loading || loadError ? null : status?.lead_ads_enabled ? <StatusPill tone="green">On</StatusPill> : <StatusPill tone="neutral">Off</StatusPill>}
      flush
    >
      {loadError ? <LoadError message={loadError} onRetry={() => setAttempt((n) => n + 1)} /> : loading ? <LoadingRows rows={1} /> : (
        <>
          <div className="border-t border-line">
            <SwitchRow
              id="lead-ads-switch"
              label="Lead Ads for every sub-account"
              description={status && !status.configured ? "Save the Meta app (Facebook & Instagram) first." : "Only turn this on after the permissions and the leadgen webhook below are set up in the Meta app. Saves right away."}
              checked={Boolean(status?.lead_ads_enabled)}
              disabled={saving || (!status?.configured && !status?.lead_ads_enabled)}
              busy={saving}
              onChange={toggle}
            />
          </div>
          <SetupGuide steps={steps(permissions)} open={!status?.lead_ads_enabled} />
        </>
      )}
    </Section>
  );
}
