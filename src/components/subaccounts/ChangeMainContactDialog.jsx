import { useEffect, useId, useState } from "react";
import { Loader2, Mail, MessageSquare, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { httpsCallable } from "@/lib/callable";
import { functions } from "@/lib/firebase";

const call = (data) => httpsCallable(functions, "subAccountContact")(data).then((r) => r.data);

/**
 * Changes a sub-account's MAIN email (= its owner / admin) or main phone. A code goes to the CURRENT main email or
 * phone first (functions/src/subAccountContact.js); the agency owner or a platform admin may change it without a code,
 * with a reason, when the current one can't receive it. Nothing changes until the last step.
 *
 *   <ChangeMainContactDialog accountId field="email" | "phone" open onOpenChange onChanged={(value) => ...} />
 */
export default function ChangeMainContactDialog({ accountId, field, open, onOpenChange, onChanged }) {
  const uid = useId();
  const isEmail = field === "email";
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
    call({ action: "options", accountId }).then(setOpts).catch((e) => setError(e.message || "Could not load the sub-account's contact details."));
  }, [open, accountId]);

  const run = async (fn) => {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e.message || "Something went wrong. Try again.");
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
    toast.success(isEmail ? "Main email changed" : "Main phone changed");
  });

  const confirmCode = () => run(async () => {
    const res = await call({ action: "verify", accountId, channel, code: code.replace(/\D/g, "") });
    const done = await call({ action: "complete", accountId, [field]: value.trim(), changeToken: res.changeToken });
    setResult(done);
    setStep("done");
    onChanged?.(isEmail ? done.email : done.phone);
    toast.success(isEmail ? "Main email changed" : "Main phone changed");
  });

  const label = isEmail ? "main email" : "main phone";
  const current = isEmail ? opts?.email : opts?.phone;

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!busy) onOpenChange?.(o); }}>
      <DialogContent className="sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle className="text-[15px] font-semibold text-ink">Change the {label}</DialogTitle>
          <DialogDescription className="text-[12.5px] text-ink-3">
            {isEmail
              ? "The main email owns this sub-account: its person becomes the sub-account's admin, and the current owner stays on as staff. "
              : ""}
            To protect the account, a code goes to the current email or phone first.
          </DialogDescription>
        </DialogHeader>

        {!opts && !error ? <p role="status" className="text-[12.5px] text-ink-3"><Loader2 aria-hidden="true" className="mr-1 inline h-3.5 w-3.5 animate-spin" />Loading…</p> : null}

        {opts && step === "value" ? (
          <div className="space-y-3">
            <p className="text-[12.5px] text-ink-2">Current {label}: <strong className="text-ink">{current || "none"}</strong></p>
            <div>
              <Label htmlFor={`${uid}-value`} className="mb-1.5 block text-[12.5px] font-medium text-ink-3">New {label}</Label>
              <Input
                id={`${uid}-value`}
                type={isEmail ? "email" : "tel"}
                spellCheck={false}
                autoComplete="off"
                value={value}
                onChange={(e) => setValue(e.target.value)}
                placeholder={isEmail ? "owner@example.com" : "+1 555 123 4567"}
              />
              {!isEmail ? <p className="mt-1 text-[12px] text-ink-3">Include the country code.</p> : null}
            </div>
          </div>
        ) : null}

        {opts && step === "how" ? (
          <div className="space-y-2" role="group" aria-label="How to confirm">
            <p className="text-[12.5px] text-ink-2">Confirm with a code sent to the current contact:</p>
            <Button variant="outline" className="w-full justify-start" disabled={busy || !opts.channels?.email} onClick={() => sendCode("email")}>
              <Mail aria-hidden="true" className="h-4 w-4" /> Email a code to {opts.email || "the main email"}
            </Button>
            <Button variant="outline" className="w-full justify-start" disabled={busy || !opts.channels?.sms} onClick={() => sendCode("sms")}>
              <MessageSquare aria-hidden="true" className="h-4 w-4" /> Text a code to {opts.phone || "the main phone"}
            </Button>
            {opts.canOverride ? (
              <div className="mt-3 rounded-lg border border-line bg-surface-1 p-3">
                <label className="flex items-start gap-2 text-[12.5px] text-ink-2">
                  <input type="checkbox" className="mt-0.5" checked={override} onChange={(e) => setOverride(e.target.checked)} />
                  <span><ShieldAlert aria-hidden="true" className="mr-1 inline h-3.5 w-3.5 text-amber-500" />The current {label} can't receive a code. Change it without one (agency override; logged, and the current email is told).</span>
                </label>
                {override ? (
                  <div className="mt-2">
                    <Label htmlFor={`${uid}-reason`} className="mb-1 block text-[12px] text-ink-3">Reason</Label>
                    <Input id={`${uid}-reason`} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. the old address no longer exists" />
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        {step === "code" ? (
          <div className="space-y-2">
            <p className="text-[12.5px] text-ink-2">Enter the 6-digit code sent to <strong className="text-ink">{sentTo}</strong>.</p>
            <Input
              aria-label="6-digit code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
            />
            <button type="button" className="text-[12px] text-primary underline-offset-2 hover:underline disabled:opacity-60" disabled={busy} onClick={() => sendCode(channel)}>Send a new code</button>
          </div>
        ) : null}

        {step === "done" && result ? (
          <div role="status" className="rounded-lg border border-line bg-surface-1 px-3 py-2 text-[12.5px] text-ink-2">
            <p>The {label} is now <strong className="text-ink">{isEmail ? result.email : result.phone}</strong>.</p>
            {isEmail && result.owner?.isNew ? <p>A login was created for it, and its person got an email to set a password.</p> : null}
            {isEmail && result.owner?.previousOwnerKeptAsStaff ? <p>The previous owner stays in this sub-account as staff.</p> : null}
          </div>
        ) : null}

        {error ? <p role="alert" className="text-[12.5px] text-red-400">{error}</p> : null}

        <DialogFooter className="pt-2">
          <Button variant="ghost" size="sm" onClick={() => onOpenChange?.(false)} disabled={busy}>{step === "done" ? "Close" : "Cancel"}</Button>
          {step === "value" ? <Button size="sm" disabled={!opts || !valueOk} onClick={() => setStep("how")}>Continue</Button> : null}
          {step === "how" && override ? <Button size="sm" disabled={busy || reason.trim().length < 5} onClick={() => finish({ override: { reason: reason.trim() } })}>{busy ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : null}Change without a code</Button> : null}
          {step === "code" ? <Button size="sm" disabled={busy || code.length !== 6} onClick={confirmCode}>{busy ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : null}Confirm and change</Button> : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
