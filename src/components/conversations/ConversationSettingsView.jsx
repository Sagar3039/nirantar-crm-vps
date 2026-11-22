import { useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Page, PageHeader, Section, StatusPill } from "@/components/app/kit";
import { toast } from "sonner";
import { getTwilioStatus, setDefaultTwilioNumber } from "@/lib/twilioCredentialsService";

/**
 * markReadOnOpen / onMarkReadOnOpenChange: the person's own "Mark conversations as read when I open them"
 * (Users/{uid}.conversation_prefs, off by default). The section is left out when the page does not pass the handler.
 */
export default function ConversationSettingsView({ accountId, numbers = [], markReadOnOpen = false, onMarkReadOnOpenChange }) {
  const [status, setStatus] = useState(null);
  const [defaultNumber, setLocalDefaultNumber] = useState("");
  const [saving, setSaving] = useState(false);
  const [savingPref, setSavingPref] = useState(false);

  const changeMarkReadOnOpen = async (on) => {
    setSavingPref(true);
    try {
      await onMarkReadOnOpenChange(on);
      toast.success(on ? "Conversations you open will be marked as read" : "Conversations stay unread until you mark them as read");
    } catch (err) {
      console.warn("Saving the inbox preference failed:", err?.message || err);
      toast.error("Could not save this preference. Check your connection and try again.");
    } finally {
      setSavingPref(false);
    }
  };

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
      <PageHeader as="h2" title="Conversation Settings" description={onMarkReadOnOpenChange ? "Choose the number your texts are sent from by default, and whether opening a conversation marks it read." : "Choose the number your texts are sent from by default."} />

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

      {onMarkReadOnOpenChange && (
        <Section title="Reading" description="Your own setting. Teammates choose theirs; read and unread are shared by the team.">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <label htmlFor="conv-mark-read-on-open" className="text-[13px] font-medium text-ink-2">
                Mark conversations as read when I open them
              </label>
              <p id="conv-mark-read-on-open-hint" className="mt-0.5 text-[12px] text-ink-3">
                When this is off, a conversation stays unread until you press Mark as read (Shift+I) or reply to it.
              </p>
            </div>
            <Switch
              id="conv-mark-read-on-open"
              checked={Boolean(markReadOnOpen)}
              onCheckedChange={changeMarkReadOnOpen}
              disabled={savingPref}
              aria-describedby="conv-mark-read-on-open-hint"
              className="mt-0.5"
            />
          </div>
        </Section>
      )}
    </Page>
  );
}
