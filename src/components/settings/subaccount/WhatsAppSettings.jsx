import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Loader2, MessageCircle, Eye } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Section, EmptyState, StatusPill, Field, NativeSelect } from "@/components/app/kit";
import { getTwilioStatus, saveTwilioCredentials } from "@/lib/twilioCredentialsService";
import { confirmAction } from "@/components/app/confirm";
import LockedButton from "@/components/access/LockedButton";
import RequestAccessButton from "@/components/access/RequestAccessButton";
import { toast } from "sonner";
import { errorText } from "./api";

const E164 = /^\+[1-9]\d{6,14}$/;
const REQUEST_KEY = "settings:whatsapp";
const ADMIN_ONLY_HELP = "Only account admins can change this.";

/**
 * WhatsApp sender for this sub-account. Messages to "whatsapp:+..." go through Twilio
 * (sendSms) and use TwilioCredentials.whatsapp_number of this sub-account as the From number.
 * Saving sends only whatsapp_number; the saved Account SID / Auth Token are kept server-side.
 * Admins only (`canEdit`): everyone else sees the sender read-only, "Save Sender" locked and a "Request edit access" note.
 */
export default function WhatsAppSettings({ accountId, canEdit }) {
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [number, setNumber] = useState("");
  const [saving, setSaving] = useState(false);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      setStatus(await getTwilioStatus(accountId));
    } catch (err) {
      setError(errorText(err, "Could not load the Twilio status of this sub-account."));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [accountId]);

  const numbers = Array.from(new Set([...(status?.assigned_numbers || []), ...((status?.cached_numbers || []).map((n) => (typeof n === "string" ? n : n?.phone_number)).filter(Boolean))]));
  const trimmed = number.replace(/[\s()-]/g, "");
  const invalid = trimmed && !E164.test(trimmed) ? "Use international format, for example +14155550123." : null;

  const save = async (value) => {
    setSaving(true);
    try {
      await saveTwilioCredentials({ accountId, whatsapp_number: value });
      toast.success(value ? "WhatsApp sender saved" : "WhatsApp sender removed");
      setNumber("");
      await load();
    } catch (err) {
      toast.error(errorText(err, "Could not save the WhatsApp sender."));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    const ok = await confirmAction({
      title: "Remove the WhatsApp sender?",
      description: "WhatsApp messages from this sub-account will fail until you add a sender again.",
      confirmText: "Remove Sender",
      tone: "danger",
    });
    if (ok) save("");
  };

  const readOnlyNote = !canEdit && (
    <div role="note" className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12.5px] text-ink-2">
      <Eye aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-3" />
      <span className="min-w-0 flex-1">View only. Only account admins can change the WhatsApp sender.</span>
      <RequestAccessButton variant="outline" size="sm" className="h-7 shrink-0 px-2" accountId={accountId} requestKey={REQUEST_KEY} label="Change the WhatsApp sender">
        Request edit access
      </RequestAccessButton>
    </div>
  );

  if (loading) return <Section><p className="text-[13px] text-ink-3">Loading…</p></Section>;
  if (error) {
    return (
      <Section>
        <div className="flex items-center justify-between gap-4">
          <p role="alert" className="text-[13px] text-red-300">{error}</p>
          <Button variant="outline" size="sm" onClick={load}>Try Again</Button>
        </div>
      </Section>
    );
  }

  if (!status?.connected) {
    return (
      <>
        {readOnlyNote}
        <Section>
          <EmptyState
            icon={MessageCircle}
            title="Connect Twilio first"
            body="WhatsApp messages are sent through this sub-account's own Twilio account. Add your Account SID and Auth Token under Phone System, then come back to choose the WhatsApp sender."
            action={<Button size="sm" variant="outline" asChild><Link to={`/account/${accountId}/settings-account?tab=phone`}>Open Phone System</Link></Button>}
          />
        </Section>
      </>
    );
  }

  return (
    <>
      {readOnlyNote}
      <Section
        title="WhatsApp Sender"
        description="The Twilio number approved for WhatsApp that this sub-account sends from."
        actions={status.whatsapp_configured ? <StatusPill tone="green">Configured</StatusPill> : <StatusPill tone="amber">Not set</StatusPill>}
      >
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!trimmed || invalid) return;
            save(trimmed);
          }}
        >
          <Field
            label={status.whatsapp_configured ? "Replace sender number" : "Sender number"}
            hint="The number must be registered as a WhatsApp sender in your Twilio Console (Messaging → Senders → WhatsApp senders)."
            error={invalid}
          >
            <Input
              type="tel"
              autoComplete="off"
              inputMode="tel"
              value={number}
              onChange={(e) => setNumber(e.target.value)}
              placeholder="+14155550123"
              disabled={!canEdit}
            />
          </Field>
          {numbers.length > 0 && (
            <Field label="Or pick one of your Twilio numbers">
              <NativeSelect value="" onChange={(e) => e.target.value && setNumber(e.target.value)} disabled={!canEdit}>
                <option value="">Choose a number…</option>
                {numbers.map((n) => <option key={n} value={n}>{n}</option>)}
              </NativeSelect>
            </Field>
          )}
          <div className="flex items-center justify-end gap-2">
            {status.whatsapp_configured && canEdit && (
              <Button type="button" variant="ghost" size="sm" onClick={remove} disabled={saving}>Remove Sender</Button>
            )}
            {canEdit ? (
              <Button type="submit" size="sm" disabled={saving || !trimmed || Boolean(invalid)}>
                {saving && <Loader2 aria-hidden="true" className="animate-spin" />}
                {saving ? "Saving…" : "Save Sender"}
              </Button>
            ) : (
              <LockedButton variant="default" size="sm" label="Change the WhatsApp sender" accountId={accountId} requestKey={REQUEST_KEY} help={ADMIN_ONLY_HELP}>
                Save Sender
              </LockedButton>
            )}
          </div>
        </form>
      </Section>
      <Section title="Receiving WhatsApp replies">
        <p className="text-[13px] text-ink-2">
          Set the sender&apos;s incoming message webhook in Twilio to the same <span className="font-mono text-[12px]">smsInbound</span> URL your SMS numbers use.
          Replies then appear in Conversations next to SMS. WhatsApp only lets you start a conversation with an approved template; free-form replies work for 24 hours after the contact writes to you.
        </p>
      </Section>
    </>
  );
}
