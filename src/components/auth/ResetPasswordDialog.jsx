import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Mail, MessageSquare, Link2 } from "lucide-react";
import { FormDialog, Field } from "@/components/app/kit";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { requestPasswordReset } from "@/lib/accountEmails";
import {
  MIN_PASSWORD_LENGTH, looksLikeEmail, startPasswordReset, verifyPasswordReset, completePasswordReset, passwordResetOptions,
} from "@/lib/passwordReset";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Resetting a password with a one-time code (or the emailed reset link), in three steps: where to send it, the
 * 6-digit code, the new password.
 *
 *   mode "public"  sign-in / sign-up / invite pages: the person types their email or phone. What we say never tells
 *                  whether that address or number has an account, or which ways it can be reached.
 *   mode "self"    Settings, signed in: codes go to my own verified email / phone (shown masked).
 *
 * emailCode / sms: whether the platform can send those codes at all (public mode; authConfig). The reset link is
 * offered for an email address whatever they say.
 * onDone({ signedIn, identifier, reason }) after the password has changed.
 */
export default function ResetPasswordDialog({ open, onOpenChange, mode = "public", initialIdentifier = "", emailCode = false, sms = false, onDone }) {
  const self = mode === "self";
  const [step, setStep] = useState("choose"); // choose | code | password | done
  const [identifier, setIdentifier] = useState("");
  const [channel, setChannel] = useState("");
  const [mine, setMine] = useState(null); // self: { email, sms } masked, or null while loading
  const [sentTo, setSentTo] = useState(null);
  const [code, setCode] = useState("");
  const [token, setToken] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState(null);
  const [wait, setWait] = useState(0);
  const timer = useRef(null);

  const isEmail = looksLikeEmail(identifier);
  const choices = self
    ? [mine?.email && ["email", `Email a code to ${mine.email}`, Mail], mine?.sms && ["sms", `Text a code to ${mine.sms}`, MessageSquare]].filter(Boolean)
    : [
      emailCode && ["email", "Email me a code", Mail],
      sms && ["sms", "Text me a code", MessageSquare],
      ["link", "Email me a reset link", Link2],
    ].filter(Boolean);
  const chosen = choices.some(([id]) => id === channel) ? channel : choices[0]?.[0] || "";

  // Fresh every time it opens.
  useEffect(() => {
    if (!open) return;
    setStep("choose"); setIdentifier(initialIdentifier || ""); setChannel(""); setSentTo(null); setCode(""); setToken("");
    setPassword(""); setConfirm(""); setShow(false); setError(""); setResult(null); setWait(0);
    if (!self) return;
    let cancelled = false;
    setMine(null);
    passwordResetOptions()
      .then((o) => { if (!cancelled) setMine({ email: o.email || null, sms: o.sms || null }); })
      .catch((err) => { if (!cancelled) { setMine({ email: null, sms: null }); setError(err.message); } });
    return () => { cancelled = true; };
  }, [open, self, initialIdentifier]);

  useEffect(() => {
    if (wait <= 0) return undefined;
    timer.current = setTimeout(() => setWait((s) => s - 1), 1000);
    return () => clearTimeout(timer.current);
  }, [wait]);

  const who = () => (self ? { self: true } : { identifier: identifier.trim() });

  const sendCode = async () => {
    setError("");
    if (!self) {
      const value = identifier.trim();
      if (!value) { setError("Enter the email address or phone number you sign in with."); return; }
      if (chosen === "link" || isEmail) {
        if (!EMAIL_RE.test(value.toLowerCase())) { setError(chosen === "link" ? "Enter your email address to get a reset link." : "Enter a valid email address."); return; }
      } else if (value.replace(/\D/g, "").length < 7) {
        setError("Enter a valid phone number."); return;
      }
    }
    setBusy(true);
    try {
      if (chosen === "link") {
        const address = identifier.trim().toLowerCase();
        const { sent } = await requestPasswordReset(address);
        if (!sent) { setError("We couldn't send the reset email right now. Try again in a few minutes."); return; }
        toast.success(`If there is an account for ${address}, we sent it a reset link. Check your inbox and spam folder.`);
        onOpenChange(false);
        return;
      }
      const res = await startPasswordReset({ ...who(), channel: chosen });
      if (res.link) {
        // The server sends Firebase's own reset link (no codes without an admin credential, docs/vps/AUTH_ADMIN.md).
        toast.success("If there is an account for this address, we sent it a reset link. Check your inbox and spam folder.");
        onOpenChange(false);
        return;
      }
      setSentTo(res.sentTo || null);
      setCode("");
      setWait(res.resendInSeconds || 30);
      setStep("code");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const checkCode = async () => {
    const digits = code.replace(/\D/g, "");
    if (digits.length !== 6) { setError("Enter the 6-digit code."); return; }
    setError("");
    setBusy(true);
    try {
      const res = await verifyPasswordReset({ ...who(), channel: chosen, code: digits });
      setToken(res.resetToken);
      setStep("password");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const savePassword = async () => {
    if (password.trim().length < MIN_PASSWORD_LENGTH) { setError(`Use at least ${MIN_PASSWORD_LENGTH} characters.`); return; }
    if (password !== confirm) { setError("The two passwords do not match."); return; }
    setError("");
    setBusy(true);
    try {
      const res = await completePasswordReset({ resetToken: token, newPassword: password });
      setPassword(""); setConfirm("");
      if (self && res.signedIn) {
        toast.success("Password changed. Every other device was signed out.");
        onOpenChange(false);
        onDone?.({ ...res, identifier: "" });
        return;
      }
      setResult(res);
      setStep("done");
      if (res.signedIn) onDone?.({ ...res, identifier: identifier.trim() });
    } catch (err) {
      if (err.reason === "reset_expired") { setStep("choose"); setToken(""); }
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const where = chosen === "sms"
    ? sentTo ? `the phone number ending in ${sentTo.slice(-2)}` : "the verified phone number on that account"
    : sentTo || "the verified email address on that account";
  const codeIntro = self
    ? `We sent a 6-digit code to ${where}. It works once and expires in 10 minutes.`
    : `If an account matches, we sent a 6-digit code to ${where}. It works once and expires in 10 minutes.`;

  const steps = {
    choose: {
      title: self ? "Change password with a code" : "Reset your password",
      description: self
        ? "Forgot your current password? Confirm it's you with a one-time code instead."
        : "We'll send a one-time code to the email or phone number on your account.",
      submitText: chosen === "link" ? "Send Reset Link" : "Send Code",
      onSubmit: sendCode,
      submitDisabled: self ? !chosen : !identifier.trim() || !chosen,
    },
    code: {
      title: "Enter your code",
      description: codeIntro,
      submitText: "Verify Code",
      onSubmit: checkCode,
      submitDisabled: code.replace(/\D/g, "").length !== 6,
    },
    password: {
      title: "Choose a new password",
      description: "Every other device will be signed out.",
      submitText: "Change Password",
      onSubmit: savePassword,
      submitDisabled: !password || !confirm,
    },
    done: { title: "Password changed", description: "You can sign in with your new password now." },
  }[step];

  const footerStart = step === "code" ? (
    <>
      <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => { setStep("choose"); setError(""); }}>Back</Button>
      <Button type="button" variant="ghost" size="sm" disabled={busy || wait > 0} onClick={sendCode}>
        {wait > 0 ? `Resend in ${wait}s` : "Resend Code"}
      </Button>
    </>
  ) : null;

  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => { if (!busy) onOpenChange(next); }}
      title={steps.title}
      description={steps.description}
      onSubmit={step === "done" ? undefined : steps.onSubmit}
      submitting={busy}
      submitDisabled={steps.submitDisabled}
      submitText={steps.submitText}
      cancelText={step === "done" ? "Close" : "Cancel"}
      footerStart={footerStart}
      size="sm"
    >
      {step === "choose" && (
        <div className="space-y-4">
          {!self && (
            <Field label="Email or phone number" hint="For a phone number, add the country code (we assume +91 without it)." error={error || undefined}>
              <Input
                id="reset-identifier"
                autoComplete="username"
                spellCheck={false}
                autoFocus
                placeholder="you@company.com or +91 98765 43210"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
              />
            </Field>
          )}
          {self && mine === null && <p className="text-[12.5px] text-ink-3">Loading…</p>}
          {self && mine && choices.length === 0 && (
            <p role="status" className="text-[12.5px] text-ink-3">
              There is no verified email address or phone number on your account to send a code to, or codes can't be sent right now.
            </p>
          )}
          {choices.length > 0 && (
            <fieldset className="space-y-2">
              <legend className="mb-1.5 text-[12.5px] font-medium text-ink-2">{self ? "Send the code" : "How should we reach you?"}</legend>
              {choices.map(([id, label, Icon]) => (
                <label
                  key={id}
                  className={cn(
                    "flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2.5 text-[13px] text-ink",
                    chosen === id ? "border-blue-500/70 bg-blue-500/10" : "border-line hover:bg-surface-2",
                  )}
                >
                  <input type="radio" name="reset-channel" value={id} checked={chosen === id} onChange={() => setChannel(id)} className="accent-blue-600" />
                  <Icon aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-3" />
                  <span>{label}</span>
                </label>
              ))}
            </fieldset>
          )}
          {self && error && <p role="alert" className="text-[12px] text-red-400">{error}</p>}
        </div>
      )}

      {step === "code" && (
        <Field label="6-digit code" error={error || undefined}>
          <Input
            id="reset-code"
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

      {step === "password" && (
        <div className="space-y-3">
          <Field label="New password" hint={`At least ${MIN_PASSWORD_LENGTH} characters.`}>
            <Input id="reset-new-password" type={show ? "text" : "password"} autoComplete="new-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <Field label="Confirm new password" error={error || undefined}>
            <Input id="reset-confirm-password" type={show ? "text" : "password"} autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          </Field>
          <label className="flex items-center gap-2 text-[12px] text-ink-3">
            <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} /> Show password
          </label>
        </div>
      )}

      {step === "done" && (
        <div role="status" className="space-y-3 text-[13px] text-ink-2">
          {result?.signedIn ? (
            <p>Your password was changed and you're signed in. Every other device was signed out.</p>
          ) : (
            <>
              <p>
                {result?.reason === "two_factor_required"
                  ? "Your password was changed. Sign in with your new password and the code from your authenticator app."
                  : "Your password was changed. Sign in with your new password."}
              </p>
              <Button type="button" size="sm" onClick={() => { onOpenChange(false); onDone?.({ ...result, identifier: identifier.trim() }); }}>
                Back to Sign In
              </Button>
            </>
          )}
        </div>
      )}
    </FormDialog>
  );
}
