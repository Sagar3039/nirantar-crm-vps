import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Section, StatusPill, Field, NativeSelect } from "@/components/app/kit";
import { getTwilioStatus } from "@/lib/twilioCredentialsService";
import { getEmailStatus } from "@/lib/emailService";
import { listMailboxConnections, MAILBOX_PROVIDERS } from "@/lib/mailboxService";
import { toast } from "sonner";
import { loadSubAccount, saveSubAccountFields, errorText } from "./api";

/**
 * Default providers for this sub-account's conversations, stored as SubAccount.conversation_providers
 * { sms: "twilio", email: "sendgrid" | "mailbox" }. Only providers that are actually connected can be picked.
 * "mailbox" means: send from the signed-in user's synchronized Gmail/Outlook mailbox when they have one,
 * falling back to SendGrid.
 */
export default function ConversationProviders({ accountId, canEdit }) {
  const [loading, setLoading] = useState(true);
  const [twilio, setTwilio] = useState(null);
  const [email, setEmail] = useState(null);
  const [mailboxes, setMailboxes] = useState([]);
  const [form, setForm] = useState({ sms: "twilio", email: "sendgrid" });
  const [saved, setSaved] = useState({ sms: "twilio", email: "sendgrid" });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      const [acc, tw, em, mb] = await Promise.all([
        loadSubAccount(accountId).catch(() => null),
        getTwilioStatus(accountId).catch(() => null),
        getEmailStatus(accountId).catch(() => null),
        listMailboxConnections().catch(() => null),
      ]);
      if (cancelled) return;
      const current = { sms: "twilio", email: "sendgrid", ...(acc?.conversation_providers || {}) };
      setForm(current);
      setSaved(current);
      setTwilio(tw);
      setEmail(em);
      setMailboxes((mb?.connections || []).filter((c) => c.status !== "error"));
      setLoading(false);
    })();
    return () => { cancelled = true; };
  }, [accountId]);

  const dirty = form.sms !== saved.sms || form.email !== saved.email;

  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const next = { sms: form.sms, email: form.email };
      await saveSubAccountFields(accountId, { conversation_providers: next });
      setSaved(next);
      toast.success("Conversation providers saved");
    } catch (err) {
      toast.error(errorText(err, "Could not save conversation providers."));
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <Section><p className="text-[13px] text-ink-3">Loading…</p></Section>;

  const sendgridConnected = Boolean(email?.connected || email?.configured);
  const mailboxLabel = mailboxes.length
    ? mailboxes.map((m) => `${MAILBOX_PROVIDERS[m.provider]?.label || m.provider}${m.email ? ` (${m.email})` : ""}`).join(", ")
    : null;

  return (
    <>
      <Section title="Connected Providers" description="What this sub-account can send through right now.">
        <ul className="divide-y divide-line">
          <li className="flex items-center justify-between gap-4 py-3 first:pt-0">
            <div>
              <p className="text-[13.5px] font-medium text-ink">Twilio (SMS, WhatsApp, Calls)</p>
              <p className="text-[12.5px] text-ink-3">{twilio?.connected ? `Account ${twilio.account_sid_masked || ""}` : "Not connected in Phone System."}</p>
            </div>
            <StatusPill tone={twilio?.connected ? "green" : "amber"}>{twilio?.connected ? "Connected" : "Not connected"}</StatusPill>
          </li>
          <li className="flex items-center justify-between gap-4 py-3">
            <div>
              <p className="text-[13.5px] font-medium text-ink">SendGrid (Email)</p>
              <p className="text-[12.5px] text-ink-3">{sendgridConnected ? (email?.from_email ? `Sends from ${email.from_email}` : "API key saved.") : "Add a key under Email Services."}</p>
            </div>
            <StatusPill tone={sendgridConnected ? "green" : "amber"}>{sendgridConnected ? "Connected" : "Not connected"}</StatusPill>
          </li>
          <li className="flex items-center justify-between gap-4 py-3 last:pb-0">
            <div>
              <p className="text-[13.5px] font-medium text-ink">Your Mailbox (Gmail / Outlook)</p>
              <p className="text-[12.5px] text-ink-3">{mailboxLabel || "Connect under Email Synchronization."}</p>
            </div>
            <StatusPill tone={mailboxes.length ? "green" : "neutral"}>{mailboxes.length ? "Connected" : "Not connected"}</StatusPill>
          </li>
        </ul>
      </Section>

      <Section title="Default Providers" description="Used when someone in this sub-account sends a message from Conversations.">
        <form onSubmit={save}>
          <Field layout="row" label="SMS" hint="SMS and WhatsApp always go through Twilio.">
            <NativeSelect value={form.sms} onChange={(e) => setForm((f) => ({ ...f, sms: e.target.value }))} disabled={!canEdit}>
              <option value="twilio">Twilio{twilio?.connected ? "" : " (not connected)"}</option>
            </NativeSelect>
          </Field>
          <Field layout="row" label="Email" hint="Your mailbox sends as the person writing; SendGrid sends as the sub-account sender.">
            <NativeSelect value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} disabled={!canEdit}>
              <option value="sendgrid" disabled={!sendgridConnected && form.email !== "sendgrid"}>SendGrid{sendgridConnected ? "" : " (not connected)"}</option>
              <option value="mailbox">The sender&apos;s own mailbox, SendGrid as fallback</option>
            </NativeSelect>
          </Field>
          <div className="flex justify-end gap-2 border-t border-line pt-4">
            <Button type="button" variant="outline" size="sm" disabled={!dirty || saving} onClick={() => setForm(saved)}>Discard</Button>
            <Button type="submit" size="sm" disabled={!canEdit || !dirty || saving}>
              {saving && <Loader2 aria-hidden="true" className="animate-spin" />}
              {saving ? "Saving…" : "Save Providers"}
            </Button>
          </div>
        </form>
      </Section>
    </>
  );
}
