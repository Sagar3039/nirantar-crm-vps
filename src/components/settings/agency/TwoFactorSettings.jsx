import { useState } from "react";
import { multiFactor, TotpMultiFactorGenerator } from "firebase/auth";
import { toast } from "sonner";
import { Copy } from "lucide-react";
import { auth } from "@/lib/firebase";
import { FormDialog, Field, StatusPill } from "@/components/app/kit";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { confirmAction } from "@/components/app/confirm";

function mfaErrorMessage(err) {
  switch (err?.code) {
    case "auth/operation-not-allowed":
    case "auth/admin-restricted-operation":
      return "Authenticator apps are not turned on for this project. An admin must enable TOTP multi-factor authentication in Firebase Identity Platform.";
    case "auth/requires-recent-login":
      return "For your security, sign out and sign back in, then set up 2FA again.";
    case "auth/unverified-email":
      return "Verify your email address first, then set up 2FA.";
    case "auth/invalid-verification-code":
      return "That code is not right. Check the 6-digit code in your authenticator app and try again.";
    default:
      return err?.message || "Could not complete the 2FA setup. Try again.";
  }
}

/**
 * Firebase Auth TOTP (authenticator app) enrollment for the signed-in user.
 * Sign-in challenge for enrolled users is handled on the Login page (auth/multi-factor-auth-required).
 */
export default function TwoFactorSettings({ rowClassName }) {
  const user = auth.currentUser;
  const [factors, setFactors] = useState(() => (user ? multiFactor(user).enrolledFactors : []));
  const [setup, setSetup] = useState(null); // { secret, url }
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const totpFactors = factors.filter((f) => f.factorId === TotpMultiFactorGenerator.FACTOR_ID);
  const refresh = () => setFactors(user ? [...multiFactor(user).enrolledFactors] : []);

  const start = async () => {
    if (!user) return;
    setBusy(true);
    setError("");
    try {
      const session = await multiFactor(user).getSession();
      const secret = await TotpMultiFactorGenerator.generateSecret(session);
      const url = secret.generateQrCodeUrl(user.email || user.uid, document.title || "Nirantar");
      setCode("");
      setSetup({ secret, url });
    } catch (err) {
      toast.error(mfaErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const finish = async () => {
    if (!/^\d{6}$/.test(code.trim())) {
      setError("Enter the 6-digit code from your authenticator app.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const assertion = TotpMultiFactorGenerator.assertionForEnrollment(setup.secret, code.trim());
      await multiFactor(user).enroll(assertion, "Authenticator app");
      setSetup(null);
      refresh();
      toast.success("Two-factor authentication is on");
    } catch (err) {
      setError(mfaErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (factor) => {
    const ok = await confirmAction({
      title: "Turn off two-factor authentication?",
      description: "You will sign in with just your password again. You can set it up again at any time.",
      confirmText: "Turn Off 2FA",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await multiFactor(user).unenroll(factor);
      refresh();
      toast.success("Two-factor authentication is off");
    } catch (err) {
      toast.error(mfaErrorMessage(err));
    }
  };

  const copy = (text) => navigator.clipboard.writeText(text).then(() => toast.success("Copied")).catch(() => toast.error("Could not copy. Select the text and copy it."));

  return (
    <div className={rowClassName}>
      <div className="min-w-0">
        <p className="text-[13px] font-medium text-ink">Two-factor authentication</p>
        <p className="mt-0.5 text-[12.5px] leading-5 text-ink-3">Ask for a code from an authenticator app (Google Authenticator, 1Password, Authy) when you sign in with a password.</p>
      </div>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 sm:justify-end">
        {totpFactors.length > 0 ? (
          <>
            <StatusPill tone="green">On</StatusPill>
            {totpFactors.map((f) => (
              <Button key={f.uid} type="button" variant="outline" size="sm" onClick={() => remove(f)}>Turn Off</Button>
            ))}
          </>
        ) : (
          <>
            <StatusPill>Off</StatusPill>
            <Button type="button" variant="outline" size="sm" onClick={start} disabled={busy || !user}>{busy ? "Starting…" : "Set Up 2FA"}</Button>
          </>
        )}
      </div>

      <FormDialog
        open={Boolean(setup)}
        onOpenChange={(o) => !o && setSetup(null)}
        title="Set up an authenticator app"
        description="Add this account to your authenticator app, then enter the code it shows."
        onSubmit={finish}
        submitting={busy}
        submitText="Turn On 2FA"
      >
        {setup && (
          <div className="space-y-4 text-[13px] text-ink-2">
            <div>
              <p className="text-[12.5px] font-medium text-ink-2">1. Add the key to your app</p>
              <p className="mt-0.5 text-[12.5px] text-ink-3">Choose "Enter a setup key" in your app and paste this key (time based).</p>
              <div className="mt-1.5 flex items-center gap-2">
                <code className="min-w-0 flex-1 break-all rounded-lg border border-line bg-surface-2 px-3 py-2 font-mono text-[12.5px] text-ink">{setup.secret.secretKey}</code>
                <Button type="button" variant="outline" size="sm" onClick={() => copy(setup.secret.secretKey)}><Copy aria-hidden="true" /> Copy</Button>
              </div>
              <p className="mt-2 text-[12.5px] text-ink-3">
                On a phone with an authenticator app installed you can instead{" "}
                <a href={setup.url} className="text-blue-300 underline-offset-2 hover:underline">open the setup link</a>.
              </p>
            </div>
            <Field label="2. Enter the 6-digit code" error={error}>
              <Input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => { setCode(e.target.value.replace(/\D/g, "")); setError(""); }} placeholder="123456" className="max-w-[160px] font-mono tracking-widest" autoFocus />
            </Field>
          </div>
        )}
      </FormDialog>
    </div>
  );
}
