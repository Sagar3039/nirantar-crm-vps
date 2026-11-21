import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { Section, StatusPill } from "@/components/app/kit";
import { callLeadAds } from "./leadAdsApi";
import { TESTING_TOOL_URL } from "./leadAdsModel";

/**
 * Platform Settings > "Facebook & Instagram Lead Ads": the switch that lets sub-accounts receive leads through the
 * platform Meta app (MetaConnectAppSettings above). Off until the Meta app has the lead permissions and the Page
 * webhook's `leadgen` field: asking Facebook for a permission the app doesn't have would break connecting Pages.
 */

const DEFAULT_PERMISSIONS = ["leads_retrieval", "pages_read_engagement", "pages_manage_ads", "ads_management"];

/** Setup steps; `permissions` are the extra Facebook Login permissions Lead Ads ask for (from the server). */
function steps(permissions) {
  return [
    <>Set up the Meta app above first (Messenger webhook and Facebook Login).</>,
    <>
      In the Meta app, add the <b>Marketing API</b> product if it isn't there, and in <b>App Review → Permissions and features</b> request{" "}
      {permissions.map((p, j) => <span key={p}>{j ? ", " : ""}<code>{p}</code></span>)} (plus the Messenger ones above). Agencies serving other
      businesses need Advanced Access.
    </>,
    <>In <b>Webhooks</b>, choose the <b>Page</b> object (the same Callback URL and Verify token as Messenger) and subscribe to the <code>leadgen</code> field.</>,
    <>Turn the switch on. Sub-accounts then click <b>Reconnect</b> on their Facebook card once, allowing the new permissions, so their Pages start sending leads.</>,
    <>
      Check it with Meta's{" "}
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

  useEffect(() => {
    let alive = true;
    callLeadAds("appSettings")
      .then((s) => alive && setStatus(s))
      .catch((err) => alive && setLoadError(err?.message || "Couldn't load the Lead Ads setting."))
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, []);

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
      description="Lets sub-accounts receive leads from their Facebook and Instagram lead ad forms as contacts, through the Meta app above."
      actions={loading ? null : status?.lead_ads_enabled ? <StatusPill tone="green">On</StatusPill> : <StatusPill tone="neutral">Off</StatusPill>}
    >
      {loadError ? (
        <p role="alert" className="text-[13px] text-red-300">{loadError}</p>
      ) : (
        <div className="space-y-4" aria-busy={loading}>
          <label className="flex items-center justify-between gap-3 rounded-lg border border-line px-3 py-2.5">
            <span>
              <span className="block text-[13px] font-medium text-ink">Lead Ads for every sub-account</span>
              <span className="block text-[12px] text-ink-3">
                {status && !status.configured ? "Save the Meta app above first." : "Only turn this on after the permissions and the leadgen webhook below are set up in the Meta app."}
              </span>
            </span>
            <span className="flex items-center gap-2">
              {saving && <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin text-ink-3" />}
              <Switch
                checked={Boolean(status?.lead_ads_enabled)}
                disabled={loading || saving || (!status?.configured && !status?.lead_ads_enabled)}
                onCheckedChange={(v) => toggle(Boolean(v))}
                aria-label="Lead Ads for every sub-account"
              />
            </span>
          </label>
          <div>
            <h3 className="text-[13px] font-semibold text-ink">How to set it up</h3>
            <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-[12.5px] leading-5 text-ink-2 [&_code]:rounded [&_code]:bg-surface-3 [&_code]:px-1 [&_code]:text-[12px]">
              {steps(permissions).map((step, i) => <li key={i}>{step}</li>)}
            </ol>
          </div>
        </div>
      )}
    </Section>
  );
}
