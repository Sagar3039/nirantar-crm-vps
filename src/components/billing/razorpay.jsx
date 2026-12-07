import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Clock, FlaskConical, Loader2, RefreshCw, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import LockedButton from "@/components/access/LockedButton";
import { bill } from "@/lib/billingApi";
import { openCheckout } from "@/lib/razorpayCheckout";
import {
  actionOutcome, chargeOutcome, describePaymentMethod, invoiceActions, isRazorpay, runCheckoutFlow, testModeNotice,
  AFA_LIMIT_MINOR_INR, PRE_DEBIT_NOTICE_HOURS,
} from "@/lib/billingProviderModel";
import { Notice, fmtMoney } from "./shared";
import { cn } from "@/lib/utils";
import { t as translate } from "@/i18n";
import { useTranslation } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";

/** "Payment processing — we'll update this when your bank confirms." in the interface language. */
const pendingMessage = () => translate("billing:razorpay.pending");

/**
 * Razorpay pieces shared by the billing screens: the Checkout round trip as a hook (one payment at a time, focus
 * back where it was), the AutoPay set-up, "Pay Now" on an invoice, and the notes (test mode, AutoPay rules,
 * payment processing). Rules live in src/lib/billingProviderModel.js; this file only wires them to React.
 */

/** Button text while a payment is in flight (read at render time, so it follows the interface language). */
export const STAGE_LABEL = {
  get starting() { return translate("billing:razorpay.stage.starting"); },
  get paying() { return translate("billing:razorpay.stage.paying"); },
  get confirming() { return translate("billing:razorpay.stage.confirming"); },
};

/**
 * Props for a button that opens Razorpay while its payment is in flight. It stays focusable (aria-disabled, not
 * disabled) so focus can return to it when the Razorpay window closes; clicks are ignored by the in-flight guard.
 */
export const busyButtonProps = (busy, className) => ({
  "aria-disabled": busy || undefined,
  "aria-busy": busy || undefined,
  className: cn(className, busy && "cursor-progress opacity-60"),
});

/**
 * Radix dialogs trap focus and switch off clicks outside themselves, which would make Razorpay's window (added to
 * <body>) unusable. Callers close their dialog first; this waits until it has left the page (or 600 ms).
 */
export function waitForDialogsToClose(timeout = 600) {
  if (typeof document === "undefined") return Promise.resolve();
  const started = Date.now();
  return new Promise((resolve) => {
    const check = () => {
      const open = document.querySelector('[role="dialog"], [role="alertdialog"]');
      const blocked = document.body?.style?.pointerEvents === "none";
      if ((!open && !blocked) || Date.now() - started > timeout) resolve();
      else setTimeout(check, 30);
    };
    check();
  });
}

/**
 * The Checkout round trip (start -> Razorpay -> complete). `run` ignores a second call while one is in flight, so a
 * double click can never open two payments. Resolves with runCheckoutFlow's outcome.
 */
export function useCheckoutFlow(provider) {
  const inFlight = useRef(false);
  const alive = useRef(true);
  const [stage, setStage] = useState(null);
  useEffect(() => () => { alive.current = false; }, []);

  const run = useCallback(async ({ start, complete, returnFocusTo, beforeOpen }) => {
    if (inFlight.current) return { kind: "busy" };
    inFlight.current = true;
    try {
      return await runCheckoutFlow({
        start,
        complete,
        open: async (checkout) => {
          if (beforeOpen) await beforeOpen();
          return openCheckout(checkout, { keyId: provider?.keyId || null, returnFocusTo });
        },
        onStage: (s) => alive.current && setStage(s),
      });
    } finally {
      inFlight.current = false;
      if (alive.current) setStage(null);
    }
  }, [provider?.keyId]);

  return { run, stage, busy: stage !== null };
}

/**
 * Toasts for an outcome; returns the outcome kind ("succeeded" | "pending" | "requires_action" | "failed" |
 * "dismissed" | "error" | "busy"). Closing the Razorpay window says nothing.
 */
export function announceOutcome(outcome, { success = translate("billing:razorpay.payment_received") } = {}) {
  if (!outcome || outcome.kind === "busy" || outcome.kind === "dismissed") return outcome?.kind || "busy";
  if (outcome.kind === "error") {
    if (outcome.message) toast.error(outcome.message);
    return "error";
  }
  if (outcome.kind === "pending") {
    toast(outcome.message || pendingMessage());
    return "pending";
  }
  const res = chargeOutcome(outcome.result);
  if (res.kind === "succeeded") toast.success(success);
  else if (res.kind === "failed") toast.error(res.message);
  else toast(res.message);
  return res.kind;
}

/** While `active`, refresh a few times (webhooks usually land within a minute). */
export function usePendingRefresh(active, refresh, schedule = [4000, 10000, 20000, 40000]) {
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  useEffect(() => {
    if (!active) return undefined;
    const timers = schedule.map((ms) => setTimeout(() => refreshRef.current?.(), ms));
    return () => timers.forEach(clearTimeout);
  }, [active]);
}

/* ------------------------------------------------------------------ notes */

/** The model decides whether to show it (testModeNotice); the words are the interface language's. */
export function TestModeNotice({ provider, className }) {
  const { t } = useTranslation("billing");
  if (!testModeNotice(provider)) return null;
  return (
    <Notice tone="amber" icon={FlaskConical} title={t("razorpay.test_mode.title")} className={className}>
      {isRazorpay(provider) ? t("razorpay.test_mode.body_razorpay") : t("razorpay.test_mode.body")}
    </Notice>
  );
}

/** The AutoPay rules (src/lib/billingProviderModel.js autopayExplainer), in the interface language. */
export function AutoPayExplainer({ className }) {
  const { t } = useTranslation("billing");
  const values = { hours: formatNumber(PRE_DEBIT_NOTICE_HOURS), limit: fmtMoney(AFA_LIMIT_MINOR_INR, "INR", { trimZeros: true }) };
  const points = [t("razorpay.explainer.charged"), t("razorpay.explainer.notice", values), t("razorpay.explainer.approval", values)];
  return (
    <div className={cn("rounded-xl border border-line bg-surface-2 px-4 py-3", className)}>
      <p className="flex items-center gap-1.5 text-[13px] font-semibold text-ink"><ShieldCheck aria-hidden="true" className="h-4 w-4 text-ink-3" /> {t("razorpay.explainer.title")}</p>
      <ul className="mt-1.5 list-disc space-y-1 pl-5 text-[12.5px] leading-5 text-ink-2">
        {points.map((p) => <li key={p}>{p}</li>)}
      </ul>
    </div>
  );
}

export function ProcessingNotice({ children, onRefresh, refreshing = false, className }) {
  const { t } = useTranslation("billing");
  return (
    <Notice tone="amber" icon={Clock} title={t("razorpay.processing_title")} className={className}
      action={onRefresh ? (
        <Button size="sm" variant="outline" onClick={onRefresh} disabled={refreshing}>
          {refreshing ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />} {t("common:actions.refresh")}
        </Button>
      ) : null}>
      <span role="status">{children || pendingMessage()}</span>
    </Notice>
  );
}

/** LockedButton from a model lock ({ reason, help, requestKey }). */
export function LockedAction({ lock, label, children, accountId = null, size = "sm", variant = "outline", className, icon }) {
  return (
    <LockedButton size={size} variant={variant} className={className} icon={icon} label={label} kind="plan"
      reason={lock.reason} help={lock.help} requestKey={lock.requestKey} accountId={accountId}>
      {children}
    </LockedButton>
  );
}

/* ---------------------------------------------------------- AutoPay set-up */

/**
 * Sets up a payment method through Razorpay Checkout (card, UPI AutoPay or netbanking eMandate; Razorpay shows the
 * choices) -> payment_method_setup_complete. Resolves { ok, paymentMethod } and toasts the result.
 */
export function useMandateSetup({ target, provider, currency, onSaved }) {
  const { t } = useTranslation("billing");
  const { run, stage, busy } = useCheckoutFlow(provider);
  const setUp = useCallback(async ({ returnFocusTo, beforeOpen, method } = {}) => {
    const outcome = await run({
      // Card is the server's default; UPI AutoPay and bank eMandates need their own authorisation order.
      start: () => bill(target, "payment_method_setup_start", method && method !== "card" ? { method } : undefined),
      complete: (resp) => bill(target, "payment_method_setup_complete", resp),
      returnFocusTo,
      beforeOpen,
    });
    if (outcome.kind !== "completed") {
      announceOutcome(outcome);
      if (outcome.kind === "pending") await onSaved?.(null);
      return { ok: false, kind: outcome.kind };
    }
    const pm = outcome.result?.paymentMethod || outcome.result?.payment_method || null;
    const d = describePaymentMethod(pm, currency);
    if (d?.status === "pending") toast(t("razorpay.autopay_waiting"));
    else toast.success(d ? t("razorpay.autopay_set_up_named", { method: d.label }) : t("razorpay.autopay_set_up"));
    await onSaved?.(pm);
    return { ok: true, paymentMethod: pm };
  }, [run, target, currency, onSaved, t]);
  return { setUp, stage, busy };
}

/** The kinds of AutoPay Razorpay can set up; labels are razorpay.methods.<value>. */
export const AUTOPAY_METHODS = [{ value: "card" }, { value: "upi" }, { value: "emandate" }];

/** Which kind of AutoPay to set up. Razorpay needs a separate authorisation for each kind. */
export function AutoPayMethodSelect({ value, onChange, disabled }) {
  const { t } = useTranslation("billing");
  const id = useRef(`autopay-method-${Math.random().toString(36).slice(2, 8)}`).current;
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <label htmlFor={id}>{t("razorpay.method_label")}</label>
      <select id={id} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}
        className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground">
        {AUTOPAY_METHODS.map((m) => <option key={m.value} value={m.value}>{t(`razorpay.methods.${m.value}`)}</option>)}
      </select>
    </span>
  );
}

/** "Set Up AutoPay" button with a method picker (or a LockedButton saying why it can't be used). */
export function SetUpAutoPayButton({ target, provider, currency, onSaved, lock, accountId = null, label: labelProp, size = "sm", variant = "default", className, icon: Icon }) {
  const { t } = useTranslation("billing");
  const label = labelProp || t("razorpay.set_up_autopay");
  const ref = useRef(null);
  const [method, setMethod] = useState("card");
  const { setUp, stage, busy } = useMandateSetup({ target, provider, currency, onSaved });
  if (lock) return <LockedAction lock={lock} label={t("razorpay.set_up_autopay_label")} accountId={accountId} size={size} variant={variant} className={className} icon={Icon}>{label}</LockedAction>;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <AutoPayMethodSelect value={method} onChange={setMethod} disabled={busy} />
      <Button ref={ref} size={size} variant={variant} {...busyButtonProps(busy, className)}
        onClick={() => { if (!busy) setUp({ returnFocusTo: ref.current, method }); }}>
        {busy ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : Icon ? <Icon aria-hidden="true" className="h-3.5 w-3.5" /> : null}
        {busy ? STAGE_LABEL[stage] || t("razorpay.working") : label}
      </Button>
    </span>
  );
}

/* --------------------------------------------------------------- Pay Now */

/**
 * Pays one invoice in Razorpay Checkout: invoice_pay_start -> Checkout -> invoice_pay_complete.
 * onDone(kind, outcome) is called after every attempt that may have changed something (not after a dismiss).
 */
export function usePayInvoice({ target, provider, onDone }) {
  const { t } = useTranslation("billing");
  const { run, stage, busy } = useCheckoutFlow(provider);
  // `success` replaces the "Invoice paid" toast when the invoice pays for an action (e.g. "Account paused").
  const pay = useCallback(async (invoice, { returnFocusTo, beforeOpen, success } = {}) => {
    const outcome = await run({
      start: () => bill(target, "invoice_pay_start", { invoice_id: invoice.id }),
      complete: (resp) => bill(target, "invoice_pay_complete", resp),
      returnFocusTo,
      beforeOpen,
    });
    const kind = announceOutcome(outcome, { success: success || (invoice.number ? t("razorpay.invoice_paid_named", { number: invoice.number }) : t("razorpay.invoice_paid")) });
    if (!["busy", "dismissed"].includes(kind)) await onDone?.(kind, outcome, invoice);
    return kind;
  }, [run, target, onDone, t]);
  return { pay, stage, busy };
}

/* ------------------------------------------------ actions that may need a payment */

/**
 * Runs a billing action whose answer may be a payment that isn't finished (pause, reactivate, add-ons, retry, SaaS
 * reactivation; see actionOutcome):
 *   succeeded        -> the action's success toast (every Stripe / mock answer lands here, exactly as before)
 *   pending          -> "Payment processing" toast, and `pendingInvoice` is set so the screen shows ProcessingNotice
 *   requires_action  -> the returned invoice is paid in Razorpay Checkout (invoice_pay_start -> Razorpay ->
 *                       invoice_pay_complete); a payment that goes through gets the action's success toast
 *   failed           -> the reason, as an error toast
 * run(call, { success, onAnswer, beforeOpen, returnFocusTo })
 *   call      () => bill(target, action, data)
 *   onAnswer  (kind, res) => …  once the server answered, before any toast or Checkout (close the action's dialog here)
 * Resolves with the kind ("error" if the call threw: its message is toasted; "busy" while another run is in flight).
 * For requires_action it is the Checkout attempt's kind ("succeeded", "dismissed", "pending", …).
 * onDone(kind) runs after every answer and Checkout attempt that may have changed something (reload there).
 */
export function useChargeAction({ target, provider, onDone }) {
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;
  const done = useCallback((...args) => onDoneRef.current?.(...args), []);
  const { pay, stage, busy: paying } = usePayInvoice({ target, provider, onDone: done });
  const inFlight = useRef(false);
  const [pendingInvoice, setPendingInvoice] = useState(null);

  const run = useCallback(async (call, { success, onAnswer, beforeOpen = waitForDialogsToClose, returnFocusTo } = {}) => {
    if (inFlight.current) return "busy";
    inFlight.current = true;
    try {
      let res;
      try {
        res = await call();
      } catch (e) {
        toast.error(e?.message || translate("common:errors.generic"));
        return "error";
      }
      const out = actionOutcome(res);
      await onAnswer?.(out.kind, res);
      if (out.kind === "succeeded") {
        setPendingInvoice(null);
        if (success) toast.success(success);
      } else if (out.kind === "failed") toast.error(out.message);
      else if (out.kind === "pending") {
        setPendingInvoice(res?.invoice || {});
        toast(out.message || pendingMessage());
      }
      await done(out.kind, res);
      if (out.kind !== "requires_action") return out.kind;
      if (!res?.invoice?.id) {
        toast(out.message);
        return out.kind;
      }
      const kind = await pay(res.invoice, { beforeOpen, returnFocusTo, success });
      if (kind === "pending") setPendingInvoice(res.invoice);
      return kind;
    } finally {
      inFlight.current = false;
    }
  }, [done, pay]);

  return { run, pendingInvoice, stage, paying };
}

export function PayInvoiceButton({ target, provider, invoice, canPay = true, onDone, accountId = null, size = "sm", variant = "outline", className, label }) {
  const { t } = useTranslation("billing");
  const ref = useRef(null);
  const { pay, stage, busy } = usePayInvoice({ target, provider, onDone });
  const a = invoiceActions(invoice, provider, { canPay });
  if (a.action !== "pay_now") return null;
  const text = label || a.label;
  if (a.locked) return <LockedAction lock={a.locked} label={invoice.number ? t("razorpay.pay_invoice_named", { number: invoice.number }) : t("razorpay.pay_invoice")} accountId={accountId} size={size} variant={variant} className={className}>{text}</LockedAction>;
  return (
    <Button ref={ref} size={size} variant={variant} {...busyButtonProps(busy, className)}
      aria-label={invoice.number && !busy ? t("razorpay.pay_invoice_aria", { action: text, number: invoice.number }) : undefined}
      onClick={() => { if (!busy) pay(invoice, { returnFocusTo: ref.current }); }}>
      {busy && <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />}
      {busy ? STAGE_LABEL[stage] || t("razorpay.working") : text}
    </Button>
  );
}
