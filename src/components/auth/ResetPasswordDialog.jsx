import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Mail, MessageSquare, Link2 } from "lucide-react";
import { FormDialog, Field } from "@/components/app/kit";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { requestPasswordReset } from "@/lib/accountEmails";
import {
  MIN_PASSWORD_LENGTH, looksLikeEmail, startPasswordReset, verifyPasswordReset, completePasswordReset, passwordResetOptions,
} from "@/lib/passwordReset";
import { useTranslation } from "@/i18n/react";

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
  const { t } = useTranslation("auth");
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
    ? [mine?.email && ["email", t("reset.choices.email_to", { address: mine.email }), Mail], mine?.sms && ["sms", t("reset.choices.sms_to", { phone: mine.sms }), MessageSquare]].filter(Boolean)
    : [
      emailCode && ["email", t("reset.choices.email"), Mail],
      sms && ["sms", t("reset.choices.sms"), MessageSquare],
      ["link", t("reset.choices.link"), Link2],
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
      if (!value) { setError(t("reset.errors.identifier_required")); return; }
      if (chosen === "link" || isEmail) {
        if (!EMAIL_RE.test(value.toLowerCase())) { setError(chosen === "link" ? t("reset.errors.link_email_required") : t("reset.errors.invalid_email")); return; }
      } else if (value.replace(/\D/g, "").length < 7) {
        setError(t("reset.errors.invalid_phone")); return;
      }
    }
    setBusy(true);
    try {
      if (chosen === "link") {
        const address = identifier.trim().toLowerCase();
        const { sent } = await requestPasswordReset(address);
        if (!sent) { setError(t("reset.errors.reset_email_failed")); return; }
        toast.success(t("reset.link_sent_to", { address }));
        onOpenChange(false);
        return;
      }
      const res = await startPasswordReset({ ...who(), channel: chosen });
      if (res.link) {
        // The server sends Firebase's own reset link (no codes without an admin credential, docs/vps/AUTH_ADMIN.md).
        toast.success(t("reset.link_sent"));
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
    if (digits.length !== 6) { setError(t("code.enter_six")); return; }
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
    if (password.trim().length < MIN_PASSWORD_LENGTH) { setError(t("reset.errors.too_short", { min: MIN_PASSWORD_LENGTH })); return; }
    if (password !== confirm) { setError(t("reset.errors.mismatch")); return; }
    setError("");
    setBusy(true);
    try {
      const res = await completePasswordReset({ resetToken: token, newPassword: password });
      setPassword(""); setConfirm("");
      if (self && res.signedIn) {
        toast.success(t("reset.changed_toast"));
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
    ? sentTo ? t("reset.where.phone_ending", { digits: sentTo.slice(-2) }) : t("reset.where.verified_phone")
    : sentTo ? t("reset.where.address", { address: sentTo }) : t("reset.where.verified_email");
  const codeIntro = self
    ? t("reset.code_intro_self", { where })
    : t("reset.code_intro_public", { where });

  const steps = {
    choose: {
      title: self ? t("reset.steps.choose_title_self") : t("reset.steps.choose_title"),
      description: self
        ? t("reset.steps.choose_description_self")
        : t("reset.steps.choose_description"),
      submitText: chosen === "link" ? t("reset.steps.send_link") : t("code.send"),
      onSubmit: sendCode,
      submitDisabled: self ? !chosen : !identifier.trim() || !chosen,
    },
    code: {
      title: t("reset.steps.code_title"),
      description: codeIntro,
      submitText: t("reset.steps.verify_code"),
      onSubmit: checkCode,
      submitDisabled: code.replace(/\D/g, "").length !== 6,
    },
    password: {
      title: t("reset.steps.password_title"),
      description: t("reset.steps.password_description"),
      submitText: t("reset.steps.change_password"),
      onSubmit: savePassword,
      submitDisabled: !password || !confirm,
    },
    done: { title: t("reset.steps.done_title"), description: t("reset.steps.done_description") },
  }[step];

  const footerStart = step === "code" ? (
    <>
      <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => { setStep("choose"); setError(""); }}>{t("common:actions.back")}</Button>
      <Button type="button" variant="ghost" size="sm" disabled={busy || wait > 0} onClick={sendCode}>
        {wait > 0 ? t("code.resend_in", { seconds: wait }) : t("code.resend")}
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
      cancelText={step === "done" ? t("common:actions.close") : t("common:actions.cancel")}
      footerStart={footerStart}
      size="sm"
    >
      {step === "choose" && (
        <div className="space-y-4">
          {!self && (
            <Field label={t("reset.identifier_label")} hint={t("reset.identifier_hint")} error={error || undefined}>
              <Input
                id="reset-identifier"
                autoComplete="username"
                spellCheck={false}
                autoFocus
                placeholder={t("reset.identifier_placeholder")}
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
              />
            </Field>
          )}
          {self && mine === null && (
            <SkeletonGroup label={t("common:status.loading")} className="flex flex-col gap-2">
              <Skeleton className="mb-0.5 h-3 w-28" />
              {["w-48", "w-40"].map((w) => <div key={w} className="flex h-[42px] items-center gap-2.5 rounded-lg border border-line px-3"><Skeleton className="h-3.5 w-3.5 rounded-full" /><Skeleton className={cn("h-3", w)} /></div>)}
            </SkeletonGroup>
          )}
          {self && mine && choices.length === 0 && (
            <p role="status" className="text-[12.5px] text-ink-3">
              {t("reset.no_channels")}
            </p>
          )}
          {choices.length > 0 && (
            <fieldset className="space-y-2">
              <legend className="mb-1.5 text-[12.5px] font-medium text-ink-2">{self ? t("reset.send_the_code") : t("reset.how_reach")}</legend>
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
        <Field label={t("code.label")} error={error || undefined}>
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
          <Field label={t("reset.new_password")} hint={t("reset.min_hint", { min: MIN_PASSWORD_LENGTH })}>
            <Input id="reset-new-password" type={show ? "text" : "password"} autoComplete="new-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <Field label={t("reset.confirm_password")} error={error || undefined}>
            <Input id="reset-confirm-password" type={show ? "text" : "password"} autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          </Field>
          <label className="flex items-center gap-2 text-[12px] text-ink-3">
            <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} /> {t("reset.show_password")}
          </label>
        </div>
      )}

      {step === "done" && (
        <div role="status" className="space-y-3 text-[13px] text-ink-2">
          {result?.signedIn ? (
            <p>{t("reset.done.signed_in")}</p>
          ) : (
            <>
              <p>
                {result?.reason === "two_factor_required"
                  ? t("reset.done.two_factor")
                  : t("reset.done.sign_in")}
              </p>
              <Button type="button" size="sm" onClick={() => { onOpenChange(false); onDone?.({ ...result, identifier: identifier.trim() }); }}>
                {t("reset.done.back_to_sign_in")}
              </Button>
            </>
          )}
        </div>
      )}
    </FormDialog>
  );
}
