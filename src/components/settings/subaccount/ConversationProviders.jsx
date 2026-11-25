import { useEffect, useState } from "react";
import { Section, StatusPill } from "@/components/app/kit";
import { getTwilioStatus } from "@/lib/twilioCredentialsService";
import { getEmailStatus } from "@/lib/emailService";
import { emailSummary } from "@/lib/emailModel";
import { listMailboxConnections, MAILBOX_PROVIDERS } from "@/lib/mailboxService";
import { getSmsSettings } from "@/lib/smsProviderApi";

/**
 * Which messaging providers this sub-account has connected, and how Conversations routes sends
 * (see functions/src/email.js performEmailSend). Only the SMS service is a saved choice (Settings → SMS Provider:
 * Twilio or MSG91, functions/src/sms/routing.js); the rest is automatic, so this screen only reports it.
 */
export default function ConversationProviders({ accountId }) {
  const [loading, setLoading] = useState(true);
  const [twilio, setTwilio] = useState(null);
  const [email, setEmail] = useState(null);
  const [mailboxes, setMailboxes] = useState([]);
  const [sms, setSms] = useState(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      const [tw, em, mb, sp] = await Promise.all([
        getTwilioStatus(accountId).catch(() => null),
        getEmailStatus(accountId).catch(() => null),
        listMailboxConnections().catch(() => null),
        getSmsSettings(accountId).catch(() => null),
      ]);
      if (cancelled) return;
      setTwilio(tw);
      setEmail(em);
      setSms(sp);
      setMailboxes((mb?.connections || []).filter((c) => c.status !== "error"));
      setLoading(false);
    })();
    return () => { cancelled = true; };
  }, [accountId]);

  if (loading) return <Section><p className="text-[13px] text-ink-3">Loading…</p></Section>;

  const mail = emailSummary(email);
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
          {sms?.provider === "msg91" && (
            <li className="flex items-center justify-between gap-4 py-3">
              <div>
                <p className="text-[13.5px] font-medium text-ink">MSG91 (SMS in India)</p>
                <p className="text-[12.5px] text-ink-3">{sms.msg91?.configured ? `${sms.dlt?.active_count || 0} approved DLT templates.` : "Auth key missing in SMS Provider."}</p>
              </div>
              <StatusPill tone={sms.msg91?.configured ? "green" : "amber"}>{sms.msg91?.configured ? "Connected" : "Not connected"}</StatusPill>
            </li>
          )}
          <li className="flex items-center justify-between gap-4 py-3">
            <div className="min-w-0">
              <p className="text-[13.5px] font-medium text-ink">Email</p>
              <p className="break-words text-[12.5px] text-ink-3">{mail.detail || "Its status could not be read."}{mail.ready ? ` (${mail.carrier})` : ""}</p>
            </div>
            <StatusPill tone={mail.tone} className="shrink-0">{mail.label}</StatusPill>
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

      <Section title="How Messages Are Sent" description="The routing Conversations uses today. The SMS service is chosen in Settings → SMS Provider; the rest is automatic.">
        <ul className="list-disc space-y-1.5 pl-5 text-[13px] text-ink-2">
          {sms?.provider === "msg91" ? (
            <li>SMS goes through MSG91, and only when it matches an approved DLT template (Settings → SMS Provider, Compliance). WhatsApp and calls go through Twilio.</li>
          ) : (
            <li>SMS, MMS, WhatsApp and calls go through Twilio.</li>
          )}
          <li className="break-words">Email goes from the sender&apos;s own connected Gmail / Outlook mailbox when they have one (they can pick which one in the composer), otherwise through this sub-account&apos;s email service{mail.from ? ` as ${mail.from}` : ""} (Settings → Email Services).</li>
        </ul>
      </Section>
    </>
  );
}
