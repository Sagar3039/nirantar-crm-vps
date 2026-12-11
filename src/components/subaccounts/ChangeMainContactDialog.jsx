import { useEffect, useId, useState } from "react";
import { vpsCallable } from "@/lib/vpsCallable";
import { Loader2, Mail, MessageSquare, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { Trans, useTranslation } from "@/i18n/react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";

const call = (data) => vpsCallable("subAccountContact")(data).then((r) => r.data);

/**
 * Changes a sub-account's MAIN email (= its owner / admin) or main phone. A code goes to the CURRENT main email or
 * phone first (functions/src/subAccountContact.js); the agency owner or a platform admin may change it without a code,
 * with a reason, when the current one can't receive it. Nothing changes until the last step.
 *
 *   <ChangeMainContactDialog accountId field="email" | "phone" open onOpenChange onChanged={(value) => ...} />
 */
export default function ChangeMainContactDialog({ accountId, field, open, onOpenChange, onChanged }) {
  const { t } = useTranslation("subaccounts");
  const uid = useId();
  const isEmail = field === "email";
  const sec = isEmail ? "contact.email" : "contact.phone";
  const strong = { b: <strong className="text-ink" /> };
  const [opts, setOpts] = useState(null);
  const [step, setStep] = useState("value"); // value -> how -> code -> done
  const [value, setValue] = useState("");
  const [channel, setChannel] = useState(null);
  const [override, setOverride] = useState(false);
  const [reason, setReason] = useState("");
  const [sentTo, setSentTo] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState(null);

  useEffect(() => {
    if (!open || !accountId) return;
    setStep("value"); setValue(""); setChannel(null); setOverride(false); setReason(""); setCode(""); setError(""); setResult(null); setOpts(null);
    call({ action: "options", accountId }).then(setOpts).catch((e) => setError(e.message || t("contact.load_failed")));
  }, [open, accountId]);

  const run = async (fn) => {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e.message || t("contact.failed"));
    } finally {
      setBusy(false);
    }
  };

  const valueOk = isEmail ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()) : value.replace(/\D/g, "").length >= 7;

  const sendCode = (ch) => run(async () => {
    const res = await call({ action: "start", accountId, channel: ch });
    setChannel(ch);
    setSentTo(res.sentTo || "");
    setStep("code");
  });

  const finish = (extra) => run(async () => {
    const res = await call({ action: "complete", accountId, [field]: value.trim(), ...extra });
    setResult(res);
    setStep("done");
    onChanged?.(isEmail ? res.email : res.phone);
    toast.success(t(`${sec}.changed`));
  });

  const confirmCode = () => run(async () => {
    const res = await call({ action: "verify", accountId, channel, code: code.replace(/\D/g, "") });
    const done = await call({ action: "complete", accountId, [field]: value.trim(), changeToken: res.changeToken });
    setResult(done);
    setStep("done");
    onChanged?.(isEmail ? done.email : done.phone);
    toast.success(t(`${sec}.changed`));
  });

  const current = isEmail ? opts?.email : opts?.phone;

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!busy) onOpenChange?.(o); }}>
      <DialogContent className="sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle className="text-[15px] font-semibold text-ink">{t(`${sec}.title`)}</DialogTitle>
          <DialogDescription className="text-[12.5px] text-ink-3">
            {isEmail ? t("contact.email.owns") : ""}
            {t("contact.protect")}
          </DialogDescription>
        </DialogHeader>

        {!opts && !error ? (
          <SkeletonGroup label={t("common:status.loading")} className="flex flex-col gap-3">
            <Skeleton className="h-3 w-56 max-w-full" />
            <Skeleton className="h-2.5 w-24 opacity-60" />
            <Skeleton className="h-9 w-full rounded-lg" />
          </SkeletonGroup>
        ) : null}

        {opts && step === "value" ? (
          <div className="space-y-3">
            <p className="text-[12.5px] text-ink-2"><Trans t={t} i18nKey={`${sec}.current`} values={{ value: current || t("contact.none") }} components={strong} /></p>
            <div>
              <Label htmlFor={`${uid}-value`} className="mb-1.5 block text-[12.5px] font-medium text-ink-3">{t(`${sec}.new`)}</Label>
              <Input
                id={`${uid}-value`}
                type={isEmail ? "email" : "tel"}
                spellCheck={false}
                autoComplete="off"
                value={value}
                onChange={(e) => setValue(e.target.value)}
                placeholder={isEmail ? "owner@example.com" : "+1 555 123 4567"} // i18n-ignore
              />
              {!isEmail ? <p className="mt-1 text-[12px] text-ink-3">{t("contact.phone.country_code")}</p> : null}
            </div>
          </div>
        ) : null}

        {opts && step === "how" ? (
          <div className="space-y-2" role="group" aria-label={t("contact.how_label")}>
            <p className="text-[12.5px] text-ink-2">{t("contact.how_intro")}</p>
            <Button variant="outline" className="w-full justify-start" disabled={busy || !opts.channels?.email} onClick={() => sendCode("email")}>
              <Mail aria-hidden="true" className="h-4 w-4" /> {t("contact.email_code", { to: opts.email || t("contact.the_main_email") })}
            </Button>
            <Button variant="outline" className="w-full justify-start" disabled={busy || !opts.channels?.sms} onClick={() => sendCode("sms")}>
              <MessageSquare aria-hidden="true" className="h-4 w-4" /> {t("contact.text_code", { to: opts.phone || t("contact.the_main_phone") })}
            </Button>
            {opts.canOverride ? (
              <div className="mt-3 rounded-lg border border-line bg-surface-1 p-3">
                <label className="flex items-start gap-2 text-[12.5px] text-ink-2">
                  <input type="checkbox" className="mt-0.5" checked={override} onChange={(e) => setOverride(e.target.checked)} />
                  <span><ShieldAlert aria-hidden="true" className="mr-1 inline h-3.5 w-3.5 text-amber-500" />{t(`${sec}.cant_receive`)}</span>
                </label>
                {override ? (
                  <div className="mt-2">
                    <Label htmlFor={`${uid}-reason`} className="mb-1 block text-[12px] text-ink-3">{t("contact.reason")}</Label>
                    <Input id={`${uid}-reason`} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t("contact.reason_placeholder")} />
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        {step === "code" ? (
          <div className="space-y-2">
            <p className="text-[12.5px] text-ink-2"><Trans t={t} i18nKey="contact.code_sent" values={{ to: sentTo }} components={strong} /></p>
            <Input
              aria-label={t("contact.code_label")}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
            />
            <button type="button" className="text-[12px] text-primary underline-offset-2 hover:underline disabled:opacity-60" disabled={busy} onClick={() => sendCode(channel)}>{t("contact.resend")}</button>
          </div>
        ) : null}

        {step === "done" && result ? (
          <div role="status" className="rounded-lg border border-line bg-surface-1 px-3 py-2 text-[12.5px] text-ink-2">
            <p><Trans t={t} i18nKey={`${sec}.now`} values={{ value: isEmail ? result.email : result.phone }} components={strong} /></p>
            {isEmail && result.owner?.isNew ? <p>{t("contact.login_created")}</p> : null}
            {isEmail && result.owner?.previousOwnerKeptAsStaff ? <p>{t("contact.previous_kept")}</p> : null}
          </div>
        ) : null}

        {error ? <p role="alert" className="text-[12.5px] text-red-400">{error}</p> : null}

        <DialogFooter className="pt-2">
          <Button variant="ghost" size="sm" onClick={() => onOpenChange?.(false)} disabled={busy}>{step === "done" ? t("common:actions.close") : t("common:actions.cancel")}</Button>
          {step === "value" ? <Button size="sm" disabled={!opts || !valueOk} onClick={() => setStep("how")}>{t("common:actions.continue")}</Button> : null}
          {step === "how" && override ? <Button size="sm" disabled={busy || reason.trim().length < 5} onClick={() => finish({ override: { reason: reason.trim() } })}>{busy ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : null}{t("contact.without_code")}</Button> : null}
          {step === "code" ? <Button size="sm" disabled={busy || code.length !== 6} onClick={confirmCode}>{busy ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : null}{t("contact.confirm_change")}</Button> : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
