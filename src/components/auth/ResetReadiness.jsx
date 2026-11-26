import { StatusPill } from "@/components/app/kit";

/**
 * Read-only, on the screens where admins manage people: is this person's email / phone verified, so they can reset
 * their password with a code? `verification` is listUsers' contact_verification ({ email, phone, has_email,
 * has_phone }); nothing is shown when the server could not read the login.
 */
export default function ResetReadiness({ verification }) {
  if (!verification) return null;
  const { email, phone, has_email: hasEmail, has_phone: hasPhone } = verification;
  const ready = Boolean(email || phone);
  const phoneLabel = phone ? "Phone verified" : hasPhone ? "Phone not verified" : "No phone";
  const emailLabel = email ? "Email verified" : hasEmail ? "Email not verified" : "No email";
  return (
    <div
      className="mt-1 flex flex-wrap items-center gap-1"
      title={ready ? "Can reset their password with a code." : "Can't reset their password with a code yet: no verified email or phone. They can still use the emailed reset link."}
    >
      <StatusPill tone={email ? "green" : "neutral"} dot={false}>{emailLabel}</StatusPill>
      <StatusPill tone={phone ? "green" : "neutral"} dot={false}>{phoneLabel}</StatusPill>
    </div>
  );
}
