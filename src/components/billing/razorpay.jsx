import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Clock, FlaskConical, Loader2, RefreshCw, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import LockedButton from "@/components/access/LockedButton";
import { bill } from "@/lib/billingApi";
import { openCheckout } from "@/lib/razorpayCheckout";
import {
  autopayExplainer, chargeOutcome, describePaymentMethod, invoiceActions, runCheckoutFlow, testModeNotice, PENDING_MESSAGE,
} from "@/lib/billingProviderModel";
import { Notice } from "./shared";
import { cn } from "@/lib/utils";

/**
 * Razorpay pieces shared by the billing screens: the Checkout round trip as a hook (one payment at a time, focus
 * back where it was), the AutoPay set-up, "Pay Now" on an invoice, and the notes (test mode, AutoPay rules,
 * payment processing). Rules live in src/lib/billingProviderModel.js; this file only wires them to React.
 */

/** Button text while a payment is in flight. */
export const STAGE_LABEL = { starting: "Preparing…", paying: "Waiting for Razorpay…", confirming: "Confirming…" };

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
export function announceOutcome(outcome, { success = "Payment received" } = {}) {
  if (!outcome || outcome.kind === "busy" || outcome.kind === "dismissed") return outcome?.kind || "busy";
  if (outcome.kind === "error") {
    if (outcome.message) toast.error(outcome.message);
    return "error";
  }
  if (outcome.kind === "pending") {
    toast(outcome.message || PENDING_MESSAGE);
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

export function TestModeNotice({ provider, className }) {
  const note = testModeNotice(provider);
  if (!note) return null;
  return <Notice tone="amber" icon={FlaskConical} title={note.title} className={className}>{note.body}</Notice>;
}

export function AutoPayExplainer({ className }) {
  const e = autopayExplainer();
  return (
    <div className={cn("rounded-xl border border-line bg-surface-2 px-4 py-3", className)}>
      <p className="flex items-center gap-1.5 text-[13px] font-semibold text-ink"><ShieldCheck aria-hidden="true" className="h-4 w-4 text-ink-3" /> {e.title}</p>
      <ul className="mt-1.5 list-disc space-y-1 pl-5 text-[12.5px] leading-5 text-ink-2">
        {e.points.map((p) => <li key={p}>{p}</li>)}
      </ul>
    </div>
  );
}

export function ProcessingNotice({ children, onRefresh, refreshing = false, className }) {
  return (
    <Notice tone="amber" icon={Clock} title="Payment processing" className={className}
      action={onRefresh ? (
        <Button size="sm" variant="outline" onClick={onRefresh} disabled={refreshing}>
          {refreshing ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />} Refresh
        </Button>
      ) : null}>
      <span role="status">{children || PENDING_MESSAGE}</span>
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
    if (d?.status === "pending") toast("AutoPay is waiting for your bank to confirm. We'll update this when it does.");
    else toast.success(d ? `AutoPay set up: ${d.label}` : "AutoPay set up");
    await onSaved?.(pm);
    return { ok: true, paymentMethod: pm };
  }, [run, target, currency, onSaved]);
  return { setUp, stage, busy };
}

export const AUTOPAY_METHODS = [
  { value: "card", label: "Card" },
  { value: "upi", label: "UPI AutoPay" },
  { value: "emandate", label: "Bank account (eMandate)" },
];

/** Which kind of AutoPay to set up. Razorpay needs a separate authorisation for each kind. */
export function AutoPayMethodSelect({ value, onChange, disabled }) {
  const id = useRef(`autopay-method-${Math.random().toString(36).slice(2, 8)}`).current;
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <label htmlFor={id}>AutoPay method</label>
      <select id={id} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}
        className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground">
        {AUTOPAY_METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
      </select>
    </span>
  );
}

/** "Set Up AutoPay" button with a method picker (or a LockedButton saying why it can't be used). */
export function SetUpAutoPayButton({ target, provider, currency, onSaved, lock, accountId = null, label = "Set Up AutoPay", size = "sm", variant = "default", className, icon: Icon }) {
  const ref = useRef(null);
  const [method, setMethod] = useState("card");
  const { setUp, stage, busy } = useMandateSetup({ target, provider, currency, onSaved });
  if (lock) return <LockedAction lock={lock} label="Set up AutoPay" accountId={accountId} size={size} variant={variant} className={className} icon={Icon}>{label}</LockedAction>;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <AutoPayMethodSelect value={method} onChange={setMethod} disabled={busy} />
      <Button ref={ref} size={size} variant={variant} {...busyButtonProps(busy, className)}
        onClick={() => { if (!busy) setUp({ returnFocusTo: ref.current, method }); }}>
        {busy ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : Icon ? <Icon aria-hidden="true" className="h-3.5 w-3.5" /> : null}
        {busy ? STAGE_LABEL[stage] || "Working…" : label}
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
  const { run, stage, busy } = useCheckoutFlow(provider);
  const pay = useCallback(async (invoice, { returnFocusTo, beforeOpen } = {}) => {
    const outcome = await run({
      start: () => bill(target, "invoice_pay_start", { invoice_id: invoice.id }),
      complete: (resp) => bill(target, "invoice_pay_complete", resp),
      returnFocusTo,
      beforeOpen,
    });
    const kind = announceOutcome(outcome, { success: invoice.number ? `Invoice ${invoice.number} paid` : "Invoice paid" });
    if (!["busy", "dismissed"].includes(kind)) await onDone?.(kind, outcome, invoice);
    return kind;
  }, [run, target, onDone]);
  return { pay, stage, busy };
}

export function PayInvoiceButton({ target, provider, invoice, canPay = true, onDone, accountId = null, size = "sm", variant = "outline", className, label }) {
  const ref = useRef(null);
  const { pay, stage, busy } = usePayInvoice({ target, provider, onDone });
  const a = invoiceActions(invoice, provider, { canPay });
  if (a.action !== "pay_now") return null;
  const text = label || a.label;
  if (a.locked) return <LockedAction lock={a.locked} label={`Pay invoice ${invoice.number || ""}`.trim()} accountId={accountId} size={size} variant={variant} className={className}>{text}</LockedAction>;
  return (
    <Button ref={ref} size={size} variant={variant} {...busyButtonProps(busy, className)}
      aria-label={invoice.number && !busy ? `${text}: invoice ${invoice.number}` : undefined}
      onClick={() => { if (!busy) pay(invoice, { returnFocusTo: ref.current }); }}>
      {busy && <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />}
      {busy ? STAGE_LABEL[stage] || "Working…" : text}
    </Button>
  );
}
