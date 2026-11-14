import { useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Page, PageHeader, Section, StatusPill } from "@/components/app/kit";
import { toast } from "sonner";
import { getTwilioStatus, setDefaultTwilioNumber } from "@/lib/twilioCredentialsService";

export default function ConversationSettingsView({ accountId, numbers = [] }) {
  const [status, setStatus] = useState(null);
  const [defaultNumber, setLocalDefaultNumber] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    getTwilioStatus(accountId).then((s) => {
      setStatus(s);
      setLocalDefaultNumber(s.default_number || "");
    }).catch(err => { console.error('Failed to load Twilio status:', err); });
  }, [accountId]);

  const save = async () => {
    if (!status?.connected) return toast.error("Connect a phone provider in Settings first");
    setSaving(true);
    try {
      await setDefaultTwilioNumber(accountId, defaultNumber);
      toast.success("Default sending number saved");
    } catch (err) {
      toast.error(err.message || "Failed to save default number");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Page width="narrow">
      <PageHeader as="h2" title="Conversation Settings" description="Choose the number your texts are sent from by default." />

      <Section title="Sending Number" description="Used for SMS and WhatsApp unless you pick another number in the composer.">
        <div className="space-y-4">
          <div>
            <label htmlFor="conv-default-number" className="mb-1.5 block text-[12.5px] font-medium text-ink-2">Default Sending Number</label>
            <select
              id="conv-default-number"
              value={defaultNumber}
              onChange={(e) => setLocalDefaultNumber(e.target.value)}
              className="h-9 w-full rounded-lg border border-line-2 bg-surface-2 px-3 text-[13px] text-ink tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
            >
              <option value="">System default</option>
              {numbers.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </div>
          <div className="flex items-center gap-2 text-[12.5px] text-ink-3">
            Provider
            <StatusPill tone={status?.connected ? "green" : "amber"}>{status?.connected ? "Connected" : "Not Connected"}</StatusPill>
            {status?.account_sid_masked && <span className="font-mono text-[11.5px] text-ink-4">{status.account_sid_masked}</span>}
          </div>
          <div className="flex justify-end border-t border-line pt-4">
            <Button size="sm" onClick={save} disabled={saving}>
              {saving ? "Saving…" : "Save Settings"}
            </Button>
          </div>
        </div>
      </Section>
    </Page>
  );
}
