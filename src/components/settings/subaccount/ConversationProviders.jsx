import { useEffect, useState } from "react";
import { Section, StatusPill } from "@/components/app/kit";
import { SkeletonList } from "@/components/ui/skeleton";
import { getTwilioStatus } from "@/lib/twilioCredentialsService";
import { getEmailStatus } from "@/lib/emailService";
import { emailSummary } from "@/lib/emailModel";
import { listMailboxConnections, MAILBOX_PROVIDERS } from "@/lib/mailboxService";
import { getSmsSettings } from "@/lib/smsProviderApi";
import { useTranslation } from "@/i18n/react";

/**
 * Which messaging providers this sub-account has connected, and how Conversations routes sends
 * (see functions/src/email.js performEmailSend). Only the SMS service is a saved choice (Settings → SMS Provider:
 * Twilio or MSG91, functions/src/sms/routing.js); the rest is automatic, so this screen only reports it.
 */
export default function ConversationProviders({ accountId }) {
  const { t } = useTranslation("settings");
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

  if (loading) {
    return (
      <Section flush title={t("providers.connected_title")} description={t("providers.connected_description")}>
        <SkeletonList rows={4} avatar={false} label={t("common:status.loading")} />
      </Section>
    );
  }

  const mail = emailSummary(email);
  const mailboxLabel = mailboxes.length
    ? mailboxes.map((m) => `${MAILBOX_PROVIDERS[m.provider]?.label || m.provider}${m.email ? ` (${m.email})` : ""}`).join(", ")
    : null;

  return (
    <>
      <Section title={t("providers.connected_title")} description={t("providers.connected_description")}>
        <ul className="divide-y divide-line">
          <li className="flex items-center justify-between gap-4 py-3 first:pt-0">
            <div>
              <p className="text-[13.5px] font-medium text-ink">{t("providers.twilio_name")}</p>
              <p className="text-[12.5px] text-ink-3">{twilio?.connected ? t("providers.twilio_account", { sid: twilio.account_sid_masked || "" }) : t("providers.twilio_not_connected")}</p>
            </div>
            <StatusPill tone={twilio?.connected ? "green" : "amber"}>{twilio?.connected ? t("providers.connected") : t("providers.not_connected")}</StatusPill>
          </li>
          {sms?.provider === "msg91" && (
            <li className="flex items-center justify-between gap-4 py-3">
              <div>
                <p className="text-[13.5px] font-medium text-ink">{t("providers.msg91_name")}</p>
                <p className="text-[12.5px] text-ink-3">{sms.msg91?.configured ? t("providers.msg91_templates", { count: sms.dlt?.active_count || 0 }) : t("providers.msg91_missing")}</p>
              </div>
              <StatusPill tone={sms.msg91?.configured ? "green" : "amber"}>{sms.msg91?.configured ? t("providers.connected") : t("providers.not_connected")}</StatusPill>
            </li>
          )}
          <li className="flex items-center justify-between gap-4 py-3">
            <div className="min-w-0">
              <p className="text-[13.5px] font-medium text-ink">{t("providers.email")}</p>
              <p className="break-words text-[12.5px] text-ink-3">{mail.detail || t("providers.email_unknown")}{mail.ready ? ` (${mail.carrier})` : ""}</p>
            </div>
            <StatusPill tone={mail.tone} className="shrink-0">{mail.label}</StatusPill>
          </li>
          <li className="flex items-center justify-between gap-4 py-3 last:pb-0">
            <div>
              <p className="text-[13.5px] font-medium text-ink">{t("providers.mailbox_name")}</p>
              <p className="text-[12.5px] text-ink-3">{mailboxLabel || t("providers.mailbox_connect")}</p>
            </div>
            <StatusPill tone={mailboxes.length ? "green" : "neutral"}>{mailboxes.length ? t("providers.connected") : t("providers.not_connected")}</StatusPill>
          </li>
        </ul>
      </Section>

      <Section title={t("providers.routing_title")} description={t("providers.routing_description")}>
        <ul className="list-disc space-y-1.5 pl-5 text-[13px] text-ink-2">
          {sms?.provider === "msg91" ? (
            <li>{t("providers.routing_msg91")}</li>
          ) : (
            <li>{t("providers.routing_twilio")}</li>
          )}
          <li className="break-words">{mail.from ? t("providers.routing_email_from", { from: mail.from }) : t("providers.routing_email")}</li>
        </ul>
      </Section>
    </>
  );
}
