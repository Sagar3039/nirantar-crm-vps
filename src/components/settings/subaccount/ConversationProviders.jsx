import { useEffect, useState } from "react";
import { Section, StatusPill } from "@/components/app/kit";
import { getTwilioStatus } from "@/lib/twilioCredentialsService";
import { getEmailStatus } from "@/lib/emailService";
import { listMailboxConnections, MAILBOX_PROVIDERS } from "@/lib/mailboxService";

/**
 * Which messaging providers this sub-account has connected, and how Conversations routes sends
 * (see functions/src/email.js performEmailSend). There is no saved "default provider" setting:
 * routing is automatic, so this screen only reports it.
 */
export default function ConversationProviders({ accountId }) {
  const [loading, setLoading] = useState(true);
  const [twilio, setTwilio] = useState(null);
  const [email, setEmail] = useState(null);
  const [mailboxes, setMailboxes] = useState([]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      const [tw, em, mb] = await Promise.all([
        getTwilioStatus(accountId).catch(() => null),
        getEmailStatus(accountId).catch(() => null),
        listMailboxConnections().catch(() => null),
      ]);
      if (cancelled) return;
      setTwilio(tw);
      setEmail(em);
      setMailboxes((mb?.connections || []).filter((c) => c.status !== "error"));
      setLoading(false);
    })();
    return () => { cancelled = true; };
  }, [accountId]);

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

      <Section title="How Messages Are Sent" description="The routing Conversations uses today. It is automatic, so there is nothing to choose here yet.">
        <ul className="list-disc space-y-1.5 pl-5 text-[13px] text-ink-2">
          <li>SMS, MMS, WhatsApp and calls go through Twilio.</li>
          <li>Email goes from the sender&apos;s own connected Gmail / Outlook mailbox when they have one (they can pick which one in the composer), otherwise through SendGrid as this sub-account&apos;s sender.</li>
        </ul>
      </Section>
    </>
  );
}
