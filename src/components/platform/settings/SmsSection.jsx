import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Section, StatusPill } from "@/components/app/kit";
import { Notice } from "@/components/settings/email/parts";
import { getTwilioStatus } from "@/lib/twilioCredentialsService";
import { LEGACY_KEYS } from "./usePlatformConfig";
import { LoadError, LoadingRows } from "./parts";

/**
 * SMS & Calls: the platform's own Twilio account (TwilioCredentials "agency_default", encrypted, functions only). It
 * sends one-time sign-in codes (Twilio Verify) and is the fallback for agencies without their own account. Saved in
 * Settings > Phone Integration (the saveTwilioCredentials callable); this section reads only its status
 * (getTwilioStatus: masked SID, numbers, on/off), never a key.
 */
export default function SmsSection({ config }) {
  const [status, setStatus] = useState(null);
  const [state, setState] = useState({ loading: true, error: "" });
  const legacy = LEGACY_KEYS.slice(0, 2).some((k) => Boolean(config?.data?.[k]));

  const load = useCallback(async () => {
    setState({ loading: true, error: "" });
    try {
      setStatus(await getTwilioStatus("agency_default"));
      setState({ loading: false, error: "" });
    } catch (err) {
      setState({ loading: false, error: err?.message || "Could not load the Twilio status." });
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const connected = Boolean(status?.connected);
  const rows = status ? [
    ["Twilio account", connected ? <span translate="no" className="font-mono">{status.account_sid_masked || "Saved"}</span> : "Not saved"],
    ["Default sending number", status.default_number || "None"],
    ["Default country code", status.default_country_code ? `+${String(status.default_country_code).replace(/^\+/, "")}` : "Not set"],
    ["Calls (browser dialer)", status.voice_configured ? "On" : "Off"],
    ["WhatsApp through Twilio", status.whatsapp_configured ? "On" : "Off"],
    ["Numbers on the account", String((status.cached_numbers || []).length)],
  ] : [];

  return (
    <Section
      title="SMS & Calls"
      description="The platform's own Twilio account. It sends one-time sign-in codes by text, and agencies without an account of their own text and call through it."
      actions={state.loading ? null : connected ? <StatusPill tone="green">Connected</StatusPill> : <StatusPill tone="neutral">Not set up</StatusPill>}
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
              <Notice tone="amber"><p>Sign-in codes by text are off until the platform&apos;s Twilio account is saved. Email codes and passwords still work.</p></Notice>
            </div>
          )}
          {legacy && (
            <div className="px-5 pb-4">
              <Notice tone="red"><p>Old Twilio keys are stored in plain text in the platform settings document. Save any section of Sign-ups &amp; Maintenance, Customer Support or Legal Links to remove them, then replace the Auth Token in Twilio.</p></Notice>
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-3">
            <p className="text-[12.5px] text-ink-3">The Account SID, Auth Token and numbers are entered in Phone Integration. They are stored encrypted and never shown again.</p>
            <Button asChild size="sm" variant="outline">
              <Link to="/settings?tab=phone">Open Phone Integration <ArrowUpRight aria-hidden="true" /></Link>
            </Button>
          </div>
        </>
      )}
    </Section>
  );
}
