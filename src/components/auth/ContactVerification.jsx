import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { doc, onSnapshot } from "firebase/firestore";
import { auth, db } from "@/lib/firebase";
import { useAuth } from "@/lib/AuthContext";
import { contactStatus } from "@/lib/contactVerification";
import { sendVerificationEmail, confirmEmailWithCode } from "@/lib/accountEmails";
import { sendOtp, linkPhoneNumber, normalizePhoneNumber } from "@/lib/otpService";
import { userErrorMessage } from "@/lib/errorMessage";
import { FormDialog, Field, StatusPill } from "@/components/app/kit";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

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

const OFFLINE = "Could not reach the server. Check your connection and try again.";

// Every useMyContactStatus on the page (a profile row and the banner) reads the login again when one of them refreshes it.
const LOGIN_REFRESHED = "nirantar:login-refreshed";

export function useMyContactStatus() {
  const uid = auth.currentUser?.uid || null;
  const [profile, setProfile] = useState(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!uid) return undefined;
    return onSnapshot(doc(db, "Users", uid), (snap) => setProfile(snap.exists() ? snap.data() || {} : {}), () => setProfile({}));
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
  return verified
    ? <StatusPill tone="green">Verified</StatusPill>
    : <StatusPill tone="amber"><span className="sr-only">{what} </span>Not verified</StatusPill>;
}

/** "Verify" next to my email. Renders nothing once it is verified, or when my login has no email. */
export function EmailVerifyControl({ status, refresh, size = "sm", label = "Verify" }) {
  const [open, setOpen] = useState(false);
  if (!status?.email || status.emailVerified) return null;
  return (
    <>
      <Button type="button" variant="outline" size={size} onClick={() => setOpen(true)}>{label}</Button>
      <VerifyEmailDialog open={open} onOpenChange={setOpen} email={status.email} refresh={refresh} />
    </>
  );
}

function VerifyEmailDialog({ open, onOpenChange, email, refresh }) {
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
    toast.success(`${email} is verified. You can now reset your password with a code sent to it.`);
    onOpenChange(false);
  };

  const sendLink = async () => {
    const { sent, alreadyVerified } = await sendVerificationEmail(window.location.href);
    if (alreadyVerified) { await done(); return; }
    if (!sent) { setError("We couldn't send the email right now. Try again in a few minutes."); return; }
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
        else setError("Not confirmed yet. Open the link in the newest email from us, then try again.");
      } else if (step === "start") {
        const res = await confirmEmailWithCode("send");
        if (res.already_verified) { await done(); return; }
        if (res.sent === false) { setError("We couldn't send the code right now. Try again in a few minutes."); return; }
        setStep("code");
      } else {
        const digits = code.replace(/\D/g, "");
        if (digits.length !== 6) { setError("Enter the 6-digit code."); return; }
        await confirmEmailWithCode("check", digits);
        await done();
      }
    } catch (err) {
      if (err?.details?.reason === "use_link") {
        setMode("link");
        await sendLink().catch((e) => setError(userErrorMessage(e, OFFLINE)));
        return;
      }
      setError(userErrorMessage(err, OFFLINE));
    } finally {
      setBusy(false);
    }
  };

  const view = mode === "link"
    ? step === "start"
      ? { description: `We'll email a confirmation link to ${email}.`, submitText: "Send Link" }
      : { description: `We sent a confirmation link to ${email}. Open it, then come back here.`, submitText: "I've Opened the Link" }
    : step === "start"
      ? { description: `We'll email a 6-digit code to ${email}.`, submitText: "Send Code" }
      : { description: `Enter the 6-digit code we emailed to ${email}. It expires in 10 minutes.`, submitText: "Verify Email" };

  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => { if (!busy) onOpenChange(next); }}
      title="Verify your email"
      description={view.description}
      onSubmit={submit}
      submitting={busy}
      submitDisabled={mode === "code" && step === "code" && code.replace(/\D/g, "").length !== 6}
      submitText={view.submitText}
      footerStart={mode === "code" ? (
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => { setError(""); setMode("link"); setStep("start"); }}>
          Use a link instead
        </Button>
      ) : null}
      size="sm"
    >
      {mode === "code" && step === "code" ? (
        <Field label="6-digit code" error={error || undefined}>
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
          <p>A verified email lets you reset your password with a code if you ever forget it.</p>
          {error && <p role="alert" className="text-[12px] text-red-400">{error}</p>}
        </div>
      )}
    </FormDialog>
  );
}

/** "Verify" / "Add Phone" / "Change" next to my phone (a texted code). Nothing when texts can't be sent. */
export function PhoneVerifyControl({ status, refresh, size = "sm", label }) {
  const { sms } = useCodeChannels();
  const [open, setOpen] = useState(false);
  if (!status || !sms) return null;
  const text = label || (status.phoneVerified ? "Change" : status.phone ? "Verify" : "Add Phone");
  return (
    <>
      <Button type="button" variant="outline" size={size} onClick={() => setOpen(true)}>{text}</Button>
      <VerifyPhoneDialog open={open} onOpenChange={setOpen} current={status.phoneVerified ? "" : status.phone || ""} changing={status.phoneVerified} refresh={refresh} />
    </>
  );
}

function VerifyPhoneDialog({ open, onOpenChange, current, changing, refresh }) {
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
      const target = normalizePhoneNumber(phone.trim(), "91");
      if (!/^\+[1-9]\d{6,14}$/.test(target)) { setError("Enter a valid phone number with its country code, e.g. +91 98765 43210."); return; }
      setBusy(true);
      try {
        await sendOtp(target, "91", { mode: "login" });
        setSentTo(target);
        setCode("");
        setStep("code");
      } catch (err) {
        setError(userErrorMessage(err, OFFLINE));
      } finally {
        setBusy(false);
      }
      return;
    }
    const digits = code.replace(/\D/g, "");
    if (digits.length !== 6) { setError("Enter the 6-digit code."); return; }
    setBusy(true);
    try {
      await linkPhoneNumber(sentTo, digits, "91");
      await refresh();
      toast.success(`${sentTo} is verified. You can now reset your password with a code sent to it.`);
      onOpenChange(false);
    } catch (err) {
      setError(userErrorMessage(err, OFFLINE));
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => { if (!busy) onOpenChange(next); }}
      title={changing ? "Change your phone number" : "Verify your phone number"}
      description={step === "number"
        ? "We'll text a 6-digit code to this number. A verified number lets you sign in or reset your password with a code."
        : `Enter the 6-digit code we texted to ${sentTo}.`}
      onSubmit={submit}
      submitting={busy}
      submitDisabled={step === "number" ? !phone.trim() : code.replace(/\D/g, "").length !== 6}
      submitText={step === "number" ? "Send Code" : "Verify Phone"}
      footerStart={step === "code" ? (
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => { setStep("number"); setError(""); }}>Change Number</Button>
      ) : null}
      size="sm"
    >
      {step === "number" ? (
        <Field label="Phone number" hint="Include the country code; without it we assume +91." error={error || undefined}>
          <Input id="verify-phone-number" type="tel" autoComplete="tel" autoFocus placeholder="+91 98765 43210" value={phone} onChange={(e) => setPhone(e.target.value)} />
        </Field>
      ) : (
        <Field label="6-digit code" error={error || undefined}>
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
