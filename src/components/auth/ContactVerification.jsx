import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { auth } from "@/lib/firebase";
import { watchOwnProfile } from "@/lib/tenancyApi";
import { useAuth } from "@/lib/AuthContext";
import { contactStatus } from "@/lib/contactVerification";
import { sendVerificationEmail, confirmEmailWithCode } from "@/lib/accountEmails";
import { sendOtp, linkPhoneNumber, normalizePhoneNumber } from "@/lib/otpService";
import { userErrorMessage } from "@/lib/errorMessage";
import { FormDialog, Field, StatusPill } from "@/components/app/kit";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { t as tr } from "@/i18n";
import { COUNTRIES } from "@/utils/countries";
import { accountDialCode, accountPhoneCountry } from "@/lib/accountPhoneCountry";
import { guessCountryCode, phonePlaceholder } from "@/lib/localeDefaults";
import { useTranslation } from "@/i18n/react";

/**
 * Verifying my own email address and phone number, so I can reset my password with a code later
 * (functions/src/passwordReset.js sends codes only to a proven email or phone).
 *
 *   useMyContactStatus()  { status, refresh }: my login + my Users profile, live. status: { email, emailVerified,
 *                         phone, phoneVerified, canResetByCode } (src/lib/contactVerification.js), null while loading.
 *   <VerifiedPill>        "Verified" / "Not verified"
 *   <EmailVerifyControl>  confirm my address: a 6-digit code while email codes can be sent (AWS out of test mode),
 *                         else the confirmation link (Firebase Auth's own email when AWS refuses).
 *   <PhoneVerifyControl>  verify, add or change my number with a texted code (sendOtp + linkPhoneNumber, which sets
 *                         Users.phone_verified and the login's own phone).
 */

// A number typed without its country code: read with the open sub-account's, else the visitor's.
const dialCode = () => accountDialCode() || COUNTRIES.find((c) => c.code === guessCountryCode())?.dialCode || "91";

// Read when an error is shown (in the person's language), never at import.
const offline = () => tr("auth:verify.offline");

// Every useMyContactStatus on the page (a profile row and the banner) reads the login again when one of them refreshes it.
const LOGIN_REFRESHED = "nirantar:login-refreshed";

export function useMyContactStatus() {
  const uid = auth.currentUser?.uid || null;
  const [profile, setProfile] = useState(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!uid) return undefined;
    return watchOwnProfile((p) => setProfile(p || {}), () => setProfile({}));
  }, [uid]);
  useEffect(() => {
    const bump = () => setVersion((v) => v + 1);
    window.addEventListener(LOGIN_REFRESHED, bump);
    return () => window.removeEventListener(LOGIN_REFRESHED, bump);
  }, []);
  /** The login record caches emailVerified: read it again after a confirmation (and refresh the token's claim). */
  const refresh = useCallback(async () => {
    try {
      await auth.currentUser?.reload?.();
      await auth.currentUser?.getIdToken?.(true);
    } catch (err) {
      console.warn("Could not refresh the login:", err?.code);
    }
    window.dispatchEvent(new Event(LOGIN_REFRESHED));
  }, []);
  // version: the login record changed in place (reload), so the memo must run again.
  const status = useMemo(() => (uid && profile ? contactStatus(auth.currentUser, profile) : null), [uid, profile, version]);
  return { status, refresh };
}

/** Which codes the platform can send (public auth config, loaded on demand). */
function useCodeChannels() {
  const { authConfig, requestAuthConfig } = useAuth();
  useEffect(() => { requestAuthConfig?.(); }, [requestAuthConfig]);
  return { emailCodes: authConfig?.emailCodeEnabled === true, sms: authConfig?.smsEnabled === true };
}

export function VerifiedPill({ verified, what }) {
  const { t } = useTranslation("auth");
  return verified
    ? <StatusPill tone="green">{t("verify.verified")}</StatusPill>
    : <StatusPill tone="amber"><span className="sr-only">{what} </span>{t("verify.not_verified")}</StatusPill>;
}

/** "Verify" next to my email. Renders nothing once it is verified, or when my login has no email. */
export function EmailVerifyControl({ status, refresh, size = "sm", label }) {
  const { t } = useTranslation("auth");
  const [open, setOpen] = useState(false);
  if (!status?.email || status.emailVerified) return null;
  return (
    <>
      <Button type="button" variant="outline" size={size} onClick={() => setOpen(true)}>{label || t("verify.verify")}</Button>
      <VerifyEmailDialog open={open} onOpenChange={setOpen} email={status.email} refresh={refresh} />
    </>
  );
}

function VerifyEmailDialog({ open, onOpenChange, email, refresh }) {
  const { t } = useTranslation("auth");
  const { emailCodes } = useCodeChannels();
  const [mode, setMode] = useState("code"); // code | link
  const [step, setStep] = useState("start"); // start | code | sent
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    setMode(emailCodes ? "code" : "link"); setStep("start"); setCode(""); setError("");
  }, [open, emailCodes]);

  const done = async () => {
    await refresh();
    toast.success(t("verify.verified_toast", { target: email }));
    onOpenChange(false);
  };

  const sendLink = async () => {
    const { sent, alreadyVerified } = await sendVerificationEmail(window.location.href);
    if (alreadyVerified) { await done(); return; }
    if (!sent) { setError(t("verify.email.send_failed")); return; }
    setMode("link");
    setStep("sent");
  };

  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      if (mode === "link" && step === "start") {
        await sendLink();
      } else if (mode === "link") {
        // "I've Opened It": the login record says whether the link was opened.
        await refresh();
        if (auth.currentUser?.emailVerified) await done();
        else setError(t("verify.email.not_confirmed"));
      } else if (step === "start") {
        const res = await confirmEmailWithCode("send");
        if (res.already_verified) { await done(); return; }
        if (res.sent === false) { setError(t("verify.email.code_failed")); return; }
        setStep("code");
      } else {
        const digits = code.replace(/\D/g, "");
        if (digits.length !== 6) { setError(t("code.enter_six")); return; }
        await confirmEmailWithCode("check", digits);
        await done();
      }
    } catch (err) {
      if (err?.details?.reason === "use_link") {
        setMode("link");
        await sendLink().catch((e) => setError(userErrorMessage(e, offline())));
        return;
      }
      setError(userErrorMessage(err, offline()));
    } finally {
      setBusy(false);
    }
  };

  const view = mode === "link"
    ? step === "start"
      ? { description: t("verify.email.link_start", { email }), submitText: t("verify.email.send_link") }
      : { description: t("verify.email.link_sent", { email }), submitText: t("verify.email.opened_link") }
    : step === "start"
      ? { description: t("verify.email.code_start", { email }), submitText: t("code.send") }
      : { description: t("verify.email.code_sent", { email }), submitText: t("verify.email.verify_email") };

  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => { if (!busy) onOpenChange(next); }}
      title={t("verify.email.title")}
      description={view.description}
      onSubmit={submit}
      submitting={busy}
      submitDisabled={mode === "code" && step === "code" && code.replace(/\D/g, "").length !== 6}
      submitText={view.submitText}
      footerStart={mode === "code" ? (
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => { setError(""); setMode("link"); setStep("start"); }}>
          {t("verify.email.use_link")}
        </Button>
      ) : null}
      size="sm"
    >
      {mode === "code" && step === "code" ? (
        <Field label={t("code.label")} error={error || undefined}>
          <Input
            id="verify-email-code"
            inputMode="numeric"
            autoComplete="one-time-code"
            autoFocus
            maxLength={6}
            placeholder="123456"
            className="text-center font-mono text-lg tracking-[0.4em]"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
          />
        </Field>
      ) : (
        <div className="space-y-2 text-[13px] text-ink-2">
          <p>{t("verify.email.why")}</p>
          {error && <p role="alert" className="text-[12px] text-red-400">{error}</p>}
        </div>
      )}
    </FormDialog>
  );
}

/** "Verify" / "Add Phone" / "Change" next to my phone (a texted code). Nothing when texts can't be sent. */
export function PhoneVerifyControl({ status, refresh, size = "sm", label }) {
  const { t } = useTranslation("auth");
  const { sms } = useCodeChannels();
  const [open, setOpen] = useState(false);
  if (!status || !sms) return null;
  const text = label || (status.phoneVerified ? t("verify.phone.change") : status.phone ? t("verify.verify") : t("verify.phone.add"));
  return (
    <>
      <Button type="button" variant="outline" size={size} onClick={() => setOpen(true)}>{text}</Button>
      <VerifyPhoneDialog open={open} onOpenChange={setOpen} current={status.phoneVerified ? "" : status.phone || ""} changing={status.phoneVerified} refresh={refresh} />
    </>
  );
}

function VerifyPhoneDialog({ open, onOpenChange, current, changing, refresh }) {
  const { t } = useTranslation("auth");
  const [step, setStep] = useState("number"); // number | code
  const [phone, setPhone] = useState("");
  const [sentTo, setSentTo] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    setStep("number"); setPhone(current || ""); setSentTo(""); setCode(""); setError("");
  }, [open, current]);

  const submit = async () => {
    setError("");
    if (step === "number") {
      const target = normalizePhoneNumber(phone.trim(), dialCode());
      if (!/^\+[1-9]\d{6,14}$/.test(target)) { setError(t("verify.phone.invalid")); return; }
      setBusy(true);
      try {
        await sendOtp(target, dialCode(), { mode: "login" });
        setSentTo(target);
        setCode("");
        setStep("code");
      } catch (err) {
        setError(userErrorMessage(err, offline()));
      } finally {
        setBusy(false);
      }
      return;
    }
    const digits = code.replace(/\D/g, "");
    if (digits.length !== 6) { setError(t("code.enter_six")); return; }
    setBusy(true);
    try {
      await linkPhoneNumber(sentTo, digits, dialCode());
      await refresh();
      toast.success(t("verify.verified_toast", { target: sentTo }));
      onOpenChange(false);
    } catch (err) {
      setError(userErrorMessage(err, offline()));
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => { if (!busy) onOpenChange(next); }}
      title={changing ? t("verify.phone.change_title") : t("verify.phone.verify_title")}
      description={step === "number"
        ? t("verify.phone.number_description")
        : t("verify.phone.code_description", { phone: sentTo })}
      onSubmit={submit}
      submitting={busy}
      submitDisabled={step === "number" ? !phone.trim() : code.replace(/\D/g, "").length !== 6}
      submitText={step === "number" ? t("code.send") : t("verify.phone.verify_phone")}
      footerStart={step === "code" ? (
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => { setStep("number"); setError(""); }}>{t("verify.phone.change_number")}</Button>
      ) : null}
      size="sm"
    >
      {step === "number" ? (
        <Field label={t("verify.phone.label")} hint={t("verify.phone.hint")} error={error || undefined}>
          <Input id="verify-phone-number" type="tel" autoComplete="tel" autoFocus placeholder={phonePlaceholder(accountPhoneCountry())} value={phone} onChange={(e) => setPhone(e.target.value)} />
        </Field>
      ) : (
        <Field label={t("code.label")} error={error || undefined}>
          <Input
            id="verify-phone-code"
            inputMode="numeric"
            autoComplete="one-time-code"
            autoFocus
            maxLength={6}
            placeholder="123456"
            className="text-center font-mono text-lg tracking-[0.4em]"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
          />
        </Field>
      )}
    </FormDialog>
  );
}
