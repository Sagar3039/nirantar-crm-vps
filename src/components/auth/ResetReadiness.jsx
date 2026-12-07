import { StatusPill } from "@/components/app/kit";
import { useTranslation } from "@/i18n/react";

/**
 * Read-only, on the screens where admins manage people: is this person's email / phone verified, so they can reset
 * their password with a code? `verification` is listUsers' contact_verification ({ email, phone, has_email,
 * has_phone }); nothing is shown when the server could not read the login.
 */
export default function ResetReadiness({ verification }) {
  const { t } = useTranslation("auth");
  if (!verification) return null;
  const { email, phone, has_email: hasEmail, has_phone: hasPhone } = verification;
  const ready = Boolean(email || phone);
  const phoneLabel = phone ? t("readiness.phone_verified") : hasPhone ? t("readiness.phone_not_verified") : t("readiness.no_phone");
  const emailLabel = email ? t("readiness.email_verified") : hasEmail ? t("readiness.email_not_verified") : t("readiness.no_email");
  return (
    <div
      className="mt-1 flex flex-wrap items-center gap-1"
      title={ready ? t("readiness.ready") : t("readiness.not_ready")}
    >
      <StatusPill tone={email ? "green" : "neutral"} dot={false}>{emailLabel}</StatusPill>
      <StatusPill tone={phone ? "green" : "neutral"} dot={false}>{phoneLabel}</StatusPill>
    </div>
  );
}
