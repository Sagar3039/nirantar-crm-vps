import { BRAND } from "@/lib/brand";
import { useEffect, useState } from "react";
import { multiFactor, TotpMultiFactorGenerator } from "firebase/auth";
import { toast } from "sonner";
import { Copy } from "lucide-react";
import { auth } from "@/lib/firebase";
import { noticeSecurityChange } from "@/lib/accountEmails";
import { FormDialog, Field, StatusPill } from "@/components/app/kit";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { confirmAction } from "@/components/app/confirm";
import { mfaErrorMessage, providerIdsOf, twoFactorEligibility } from "@/lib/twoFactorModel";
import { useTranslation, Trans } from "@/i18n/react";

/**
 * Firebase Auth TOTP (authenticator app) enrollment for the signed-in user.
 * Sign-in challenge for enrolled users is handled on the Login page (auth/multi-factor-auth-required).
 * Firebase only adds a second factor to an email + password sign-in, so accounts that sign in with Google or a
 * one-time code get an explanation instead of a button that can only fail (see twoFactorModel.js).
 */
export default function TwoFactorSettings({ rowClassName }) {
  const { t } = useTranslation("settings");
  const user = auth.currentUser;
  const [factors, setFactors] = useState(() => (user ? multiFactor(user).enrolledFactors : []));
  const [setup, setSetup] = useState(null); // { secret, url }
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // How this session signed in (ID token claim); "" until read. The linked providers are known right away.
  const [signInProvider, setSignInProvider] = useState("");
  useEffect(() => {
    let alive = true;
    user?.getIdTokenResult?.()
      .then((r) => { if (alive) setSignInProvider(r?.claims?.firebase?.sign_in_provider || r?.signInProvider || ""); })
      .catch(() => {});
    return () => { alive = false; };
  }, [user]);
  const eligibility = twoFactorEligibility({ providerIds: providerIdsOf(user), signInProvider });

  const totpFactors = factors.filter((f) => f.factorId === TotpMultiFactorGenerator.FACTOR_ID);
  const refresh = () => setFactors(user ? [...multiFactor(user).enrolledFactors] : []);

  const start = async () => {
    if (!user || !eligibility.eligible) return;
    setBusy(true);
    setError("");
    try {
      const session = await multiFactor(user).getSession();
      const secret = await TotpMultiFactorGenerator.generateSecret(session);
      const url = secret.generateQrCodeUrl(user.email || user.uid, document.title || BRAND.name);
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
      setError(t("agency.two_factor.code_invalid"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      const assertion = TotpMultiFactorGenerator.assertionForEnrollment(setup.secret, code.trim());
      await multiFactor(user).enroll(assertion, "Authenticator app");
      setSetup(null);
      refresh();
      noticeSecurityChange("two_factor_on");
      toast.success(t("agency.two_factor.turned_on"));
    } catch (err) {
      setError(mfaErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (factor) => {
    const ok = await confirmAction({
      title: t("agency.two_factor.off_title"),
      description: t("agency.two_factor.off_body"),
      confirmText: t("agency.two_factor.off_confirm"),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await multiFactor(user).unenroll(factor);
      refresh();
      noticeSecurityChange("two_factor_off");
      toast.success(t("agency.two_factor.turned_off"));
    } catch (err) {
      toast.error(mfaErrorMessage(err));
    }
  };

  const copy = (text) => navigator.clipboard.writeText(text).then(() => toast.success(t("agency.two_factor.copied"))).catch(() => toast.error(t("agency.two_factor.copy_failed")));

  return (
    <div className={rowClassName}>
      <div className="min-w-0">
        <p className="text-[13px] font-medium text-ink">{t("agency.two_factor.title")}</p>
        <p className="mt-0.5 text-[12.5px] leading-5 text-ink-3">{t("agency.two_factor.description")}</p>
      </div>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 sm:justify-end">
        {totpFactors.length > 0 ? (
          <>
            <StatusPill tone="green">{t("agency.two_factor.on")}</StatusPill>
            {totpFactors.map((f) => (
              <Button key={f.uid} type="button" variant="outline" size="sm" onClick={() => remove(f)}>{t("agency.two_factor.turn_off")}</Button>
            ))}
          </>
        ) : eligibility.eligible ? (
          <>
            <StatusPill>{t("agency.two_factor.off")}</StatusPill>
            <Button type="button" variant="outline" size="sm" onClick={start} disabled={busy || !user}>{busy ? t("agency.two_factor.starting") : t("agency.two_factor.set_up")}</Button>
          </>
        ) : (
          <div className="flex min-w-0 items-start gap-3">
            <StatusPill>{t("agency.two_factor.off")}</StatusPill>
            <p className="min-w-0 text-[12.5px] leading-5 text-ink-3">{eligibility.message}</p>
          </div>
        )}
      </div>

      <FormDialog
        open={Boolean(setup)}
        onOpenChange={(o) => !o && setSetup(null)}
        title={t("agency.two_factor.dialog_title")}
        description={t("agency.two_factor.dialog_body")}
        onSubmit={finish}
        submitting={busy}
        submitText={t("agency.two_factor.turn_on")}
      >
        {setup && (
          <div className="space-y-4 text-[13px] text-ink-2">
            <div>
              <p className="text-[12.5px] font-medium text-ink-2">{t("agency.two_factor.step1")}</p>
              <p className="mt-0.5 text-[12.5px] text-ink-3">{t("agency.two_factor.step1_body")}</p>
              <div className="mt-1.5 flex items-center gap-2">
                <code className="min-w-0 flex-1 break-all rounded-lg border border-line bg-surface-2 px-3 py-2 font-mono text-[12.5px] text-ink">{setup.secret.secretKey}</code>
                <Button type="button" variant="outline" size="sm" onClick={() => copy(setup.secret.secretKey)}><Copy aria-hidden="true" /> {t("common:actions.copy")}</Button>
              </div>
              <p className="mt-2 text-[12.5px] text-ink-3">
                <Trans t={t} i18nKey="agency.two_factor.setup_link" components={{ a: <a href={setup.url} className="text-blue-300 underline-offset-2 hover:underline" /> }} />
              </p>
            </div>
            <Field label={t("agency.two_factor.step2")} error={error}>
              <Input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => { setCode(e.target.value.replace(/\D/g, "")); setError(""); }} placeholder="123456" className="max-w-[160px] font-mono tracking-widest" autoFocus />
            </Field>
          </div>
        )}
      </FormDialog>
    </div>
  );
}
