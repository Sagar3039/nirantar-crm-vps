import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { collection, getDocs, query, where } from "firebase/firestore";
import { toast } from "sonner";
import { Check, Minus, Loader2, AlertTriangle, Zap, FlaskConical, Info, Plus, RefreshCw, ArrowRight, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { db } from "@/lib/firebase";
import { useAuth } from "@/lib/AuthContext";
import { agencyTarget, bill, catalog as fetchCatalog } from "@/lib/billingApi";
import { useEntitlements } from "@/lib/EntitlementsContext";
import { MODULE_LABEL } from "@/lib/planAccess";
import {
  billingCurrency, catalogCurrency, chargeOutcome, describePaymentMethod, isInvoiceProcessing, isRazorpay, normalizeProvider,
  payableInvoice, paymentSetupUi, providerFrom, stillProcessing, PENDING_MESSAGE, usageBillingNote,
} from "@/lib/billingProviderModel";
import { PaymentMethodsPanel, InvoicesPanel, WalletPanel, UsagePanel, BillingDetailsPanel } from "./panels";
import {
  Loading, ErrorBox, Notice, Meter, StatusBadge, CardDialog, useAsync, TH, TD, TR,
  fmtMoney, fmtMicros, fmtDate,
} from "./shared";
import {
  AutoPayExplainer, LockedAction, ProcessingNotice, SetUpAutoPayButton, STAGE_LABEL, TestModeNotice, useChargeAction, useMandateSetup,
  usePayInvoice, usePendingRefresh, waitForDialogsToClose, busyButtonProps,
} from "./razorpay";
import { Page, PageHeader as KitPageHeader, PageTabs, Section, Segmented, StatCard, StatusPill, EmptyState } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import LegalLinks from "@/components/app/LegalLinks";

const FEATURE_LABELS = {
  white_label: "White-label & custom domain", api_access: "API access", snapshots: "Snapshots & templates",
  rebilling: "Wallet rebilling (at cost)", rebilling_markup: "Rebilling with your own markup", saas_mode: "SaaS mode (resell plans to clients)", priority_support: "Priority support",
};
/** "Everything in Starter, plus: Memberships, App Marketplace" - what a plan adds over the previous one. */
const modulesAdded = (plans, i) => {
  const prev = i === 0 ? [] : plans[i - 1].modules;
  return plans[i].modules.filter((m) => !prev.includes(m));
};
const LIMIT_LABEL = (v, noun) => (v === -1 ? `Unlimited ${noun}` : `${v.toLocaleString()} ${noun}`);

/* ================================================================== plan tab */
function PlanTab({ target, account, methods, catalog, reload, provider = null, currency = "USD", planCurrency = "USD", invoices = [] }) {
  const [interval, setInterval_] = useState(account.interval || "monthly");
  const [confirm, setConfirm] = useState(null); // { plan, quote }
  const [confirmHidden, setConfirmHidden] = useState(false); // stepped aside while Razorpay is open
  const [quoting, setQuoting] = useState(null);
  const [paying, setPaying] = useState(false);
  const [addCard, setAddCard] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [pauseOpen, setPauseOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const live = account.status === "active";
  const rz = isRazorpay(provider);
  const setupUi = paymentSetupUi(provider);
  const money = (minor) => fmtMoney(minor, currency);
  const payNowRef = useRef(null);
  const reactivateRef = useRef(null);
  const mandate = useMandateSetup({ target, provider, currency, onSaved: reload });
  const payInv = usePayInvoice({ target, provider, onDone: () => reload() });
  // Pause / reactivate / retry can answer "pay in Razorpay" or "processing" instead of succeeding (Razorpay only).
  const charge = useChargeAction({ target, provider, onDone: () => reload() });
  const due = payableInvoice(invoices, provider);
  const processing = (rz && invoices.some(isInvoiceProcessing)) || stillProcessing(charge.pendingInvoice, invoices);
  usePendingRefresh(processing, reload);
  const defaultMethod = methods.find((x) => x.id === account.default_payment_method_id);

  const openConfirm = async (plan) => {
    setQuoting(plan.id);
    try {
      const quote = await bill(target, "preview_plan_change", { planId: plan.id, interval });
      setConfirm({ plan, quote });
    } catch (e) { toast.error(e.message); } finally { setQuoting(null); }
  };

  const doSubscribe = async () => {
    setPaying(true);
    try {
      const res = await bill(target, "subscribe", { planId: confirm.plan.id, interval });
      const ok = live ? `Switched to ${confirm.plan.name}` : `Subscribed to ${confirm.plan.name}`;
      if (!rz) {
        toast.success(ok);
        setConfirm(null);
        await reload();
        return;
      }
      // Razorpay: the debit can settle later (pending) or need the customer's approval (above ₹15,000).
      const out = chargeOutcome(res);
      setConfirm(null);
      if (out.kind === "succeeded") toast.success(ok);
      else if (out.kind === "failed") toast.error(out.message);
      else if (out.kind === "pending") toast(PENDING_MESSAGE);
      await reload();
      if (out.kind === "requires_action" && res?.invoice?.id) {
        await payInv.pay(res.invoice, { beforeOpen: waitForDialogsToClose, returnFocusTo: null });
      } else if (out.kind === "requires_action") toast(out.message);
    } catch (e) { toast.error(e.message); } finally { setPaying(false); }
  };

  /** Razorpay from inside the confirm dialog: step the dialog aside, set up AutoPay, bring it back. */
  const setUpFromConfirm = async () => {
    setConfirmHidden(true);
    try { await mandate.setUp({ beforeOpen: waitForDialogsToClose, returnFocusTo: null }); } finally { setConfirmHidden(false); }
  };

  /** "Pay Now" on the plan notices: the newest invoice that still needs paying, in Razorpay Checkout. */
  const payNowButton = (variant = "outline") => (
    <Button ref={payNowRef} size="sm" variant={variant} {...busyButtonProps(payInv.busy)}
      onClick={() => { if (!payInv.busy) payInv.pay(due, { returnFocusTo: payNowRef.current }); }}>
      {payInv.busy && <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" />} {payInv.busy ? STAGE_LABEL[payInv.stage] : `Pay ${money(due.total_cents)} Now`}
    </Button>
  );

  /** Plan actions. Dialogs close once the server answers; a payment it asks for opens in Razorpay after that. */
  const act = async (action, ok, data, { returnFocusTo } = {}) => {
    setBusy(true);
    try {
      await charge.run(() => bill(target, action, data), {
        success: ok,
        returnFocusTo,
        onAnswer: () => { setCancelOpen(false); setPauseOpen(false); },
      });
    } finally { setBusy(false); }
  };

  const trialLeft = account.entitlements.trial_days_left;
  const price = account.price_cents + account.addons_cents;
  const ent = account.entitlements || {};
  const paused = account.status === "paused" || Boolean(account.pause?.active);

  const intervalLabel = interval === "yearly" ? "year" : "month";

  return (
    <div className="flex flex-col gap-6">
      {processing && <ProcessingNotice onRefresh={reload} />}
      {rz && due?.status === "requires_action" && !["past_due", "unpaid"].includes(account.status) && (
        <Notice tone="amber" icon={ShieldCheck} title="Approve your payment" action={payNowButton("default")}>
          Your bank needs you to approve the {money(due.total_cents)} payment for {due.description || "your plan"}: automatic debits above {fmtMoney(1500000, "INR", { trimZeros: true })} need your approval each time.
        </Notice>
      )}
      {account.status === "past_due" && (
        <Notice tone="amber" icon={AlertTriangle} title={rz && due?.status === "requires_action" ? "Your payment needs your approval" : "Your last payment failed"}
          action={rz && due ? payNowButton() : <Button size="sm" variant="outline" onClick={() => act("retry_payment", "Payment succeeded")} disabled={busy}>{busy && <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" />} Retry Payment</Button>}>
          {rz && due?.status === "requires_action"
            ? `Automatic debits above ${fmtMoney(1500000, "INR", { trimZeros: true })} need your approval each time.`
            : account.last_failure?.message || (rz ? "We could not collect your AutoPay payment." : "We could not charge your card.")}{" "}
          {!(rz && due) && <>We will retry {account.next_retry_at ? `on ${fmtDate(account.next_retry_at)}` : "soon"}.{" "}</>}
          {ent.state === "restricted"
            ? <b className="font-semibold">Your account is locked until this invoice is paid.</b>
            : <>You keep full access for <b className="font-semibold">{ent.grace_days_left} more day{ent.grace_days_left === 1 ? "" : "s"}</b>. {rz ? "Pay now to keep access." : "Update your card or retry now to keep access."}</>}
        </Notice>
      )}
      {["unpaid", "canceled", "trial_expired"].includes(account.status) && (
        <Notice tone="red" icon={AlertTriangle}
          title={account.status === "trial_expired" ? "Your free trial has ended" : account.status === "canceled" ? "Your subscription is canceled" : "Your subscription is unpaid"}
          action={account.status === "unpaid" ? (rz && due ? payNowButton("destructive") : <Button size="sm" variant="destructive" onClick={() => act("retry_payment", "Payment succeeded - welcome back")} disabled={busy}>{busy && <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" />} Pay Invoice</Button>) : null}>
          Your agency and all its sub-accounts are locked.
          {ent.deletion_at ? <> All data will be <b className="font-semibold">permanently deleted on {fmtDate(ent.deletion_at)}</b> ({ent.deletion_days_left} day{ent.deletion_days_left === 1 ? "" : "s"} left).</> : null}
          {" "}{account.status === "unpaid" ? "Pay the open invoice, or choose a plan below, to reactivate." : "Choose a plan below to reactivate with all your data."}
        </Notice>
      )}
      {account.status === "suspended" && (
        <Notice tone="red" icon={AlertTriangle} title="Your account is suspended">
          Access is blocked while the account is under review. Contact support to restore it.
        </Notice>
      )}
      {paused && (
        <Notice tone="neutral" icon={Info} title="Your account is paused"
          action={(
            <Button ref={reactivateRef} size="sm" {...busyButtonProps(busy)}
              onClick={() => { if (!busy) act("resume", "Account reactivated", undefined, { returnFocusTo: reactivateRef.current }); }}>
              {busy && <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" />} {charge.paying ? STAGE_LABEL[charge.stage] : "Reactivate Account"}
            </Button>
          )}>
          You pay {money(account.pause_price_cents || 2700)}/month to keep your data. Nobody in your agency or its sub-accounts can use the app,
          published workflows were moved to draft and SaaS client subscriptions were cancelled. Reactivating bills your plan and restores access
          immediately (workflows stay in draft until you publish them again).
        </Notice>
      )}

      <Section>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="eyebrow">Current plan</p>
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <h2 className="text-[18px] font-semibold tracking-[-0.01em] text-ink">{account.plan_name || "No active plan"}</h2>
              <StatusBadge status={account.status} />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {account.cancel_at_period_end && <Button size="sm" variant="outline" disabled={busy} onClick={() => act("resume", "Subscription resumed")}>Resume Subscription</Button>}
            {account.status === "active" && !account.cancel_at_period_end && (
              <Button size="sm" variant="outline" onClick={() => setPauseOpen(true)}>Pause Account</Button>
            )}
            {["active", "trialing", "past_due", "paused"].includes(account.status) && !account.cancel_at_period_end && (
              <Button size="sm" variant="outline" className="text-red-300 hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-200" onClick={() => setCancelOpen(true)}>Cancel {account.status === "trialing" ? "Trial" : "Subscription"}</Button>
            )}
          </div>
        </div>
        {["trialing", "active"].includes(account.status) && (
          <dl className="mt-4 grid gap-x-8 gap-y-3 border-t border-line pt-4 sm:grid-cols-3">
            {account.status === "trialing" && (
              <>
                <div><dt className="text-[12px] text-ink-3">Trial</dt><dd className="mt-0.5 text-[13.5px] text-ink tabular-nums">{trialLeft} day{trialLeft === 1 ? "" : "s"} left</dd></div>
                <div><dt className="text-[12px] text-ink-3">Trial ends</dt><dd className="mt-0.5 text-[13.5px] text-ink tabular-nums">{fmtDate(account.trial_end)}</dd></div>
              </>
            )}
            {account.status === "active" && (
              <>
                <div>
                  <dt className="text-[12px] text-ink-3">Price</dt>
                  <dd className="mt-0.5 text-[13.5px] text-ink tabular-nums">
                    {money(price)} / {account.interval === "yearly" ? "year" : "month"}
                    {account.addons.length > 0 && <span className="text-ink-3"> · incl. {account.addons.length} add-on{account.addons.length > 1 ? "s" : ""}</span>}
                  </dd>
                </div>
                <div>
                  <dt className="text-[12px] text-ink-3">{account.cancel_at_period_end ? "Cancels on" : "Renews on"}</dt>
                  <dd className={cn("mt-0.5 text-[13.5px] tabular-nums", account.cancel_at_period_end ? "text-red-300" : "text-ink")}>{fmtDate(account.current_period_end)}</dd>
                </div>
                <div><dt className="text-[12px] text-ink-3">Billing cycle</dt><dd className="mt-0.5 text-[13.5px] text-ink">{account.interval === "yearly" ? "Yearly" : "Monthly"}</dd></div>
              </>
            )}
          </dl>
        )}
        {account.credit_cents > 0 && <p className="mt-3 text-[12.5px] text-emerald-300">Account credit of {money(account.credit_cents)} applies to your next invoice.</p>}
      </Section>

      {rz && !account.default_payment_method_id && (
        <Section title="AutoPay" description="Set up AutoPay once and your plan renews without re-entering payment details. Razorpay offers card, UPI AutoPay and netbanking eMandate."
          actions={<SetUpAutoPayButton target={target} provider={provider} currency={currency} onSaved={reload} lock={setupUi.locked} icon={Plus} />}>
          <AutoPayExplainer />
        </Section>
      )}

      <PlanUsage />

      <Section
        title={live ? "Change Plan" : "Choose a Plan"}
        description={account.status === "trialing" ? `Subscribing ends your free trial and charges your ${rz ? "AutoPay method" : "default card"} today.` : "Prices exclude usage such as AI replies, premium workflow actions and email sent through the platform, which your wallet pays. SMS and calls on your own Twilio are billed by Twilio."}
        actions={
          <Segmented
            value={interval}
            onChange={setInterval_}
            items={[{ key: "monthly", label: "Monthly" }, { key: "yearly", label: `Yearly · ${catalog.yearly_discount_months} months free` }]}
          />
        }
      >
        <div className="grid gap-3 lg:grid-cols-3">
          {catalog.plans.map((plan, idx) => {
            const current = ["active", "past_due"].includes(account.status) && account.plan_id === plan.id && account.interval === interval;
            const p = interval === "yearly" ? plan.price_yearly : plan.price_monthly;
            const popular = plan.id === "unlimited";
            return (
              <div key={plan.id} className={cn("flex flex-col rounded-xl border p-5", popular ? "border-line-2 bg-surface-2" : "border-line bg-surface-1")}>
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[15px] font-semibold text-ink">{plan.name}</h3>
                  {current ? <StatusPill tone="blue">Current</StatusPill> : popular ? <StatusPill tone="neutral" dot={false}>Most Popular</StatusPill> : null}
                </div>
                <p className="mt-1 min-h-10 text-[12.5px] text-ink-3">{plan.tagline}</p>
                <p className="mt-4 flex items-baseline gap-1">
                  <span className="text-[26px] font-semibold leading-8 tracking-[-0.02em] text-ink tabular-nums">{fmtMoney(p, planCurrency, { trimZeros: true })}</span>
                  <span className="text-[12.5px] text-ink-3">/ {intervalLabel}</span>
                </p>
                <Button className="mt-4 w-full" variant={!current && popular ? "default" : "outline"} disabled={current || quoting === plan.id} onClick={() => openConfirm(plan)}>
                  {quoting === plan.id && <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" />}
                  {current ? "Current Plan" : live ? (p > (account.interval === interval ? account.price_cents : 0) ? `Upgrade to ${plan.name}` : `Switch to ${plan.name}`) : account.status === "trialing" ? "Subscribe Now" : `Choose ${plan.name}`}
                </Button>
                <ul className="mt-5 flex-1 space-y-2 border-t border-line pt-4 text-[12.5px] text-ink-2">
                  <li className="flex gap-2"><Check aria-hidden="true" className="mt-0.5 w-3.5 h-3.5 shrink-0 text-ink-3" />{LIMIT_LABEL(plan.limits.sub_accounts, plan.limits.sub_accounts === 1 ? "sub-account" : "sub-accounts")}</li>
                  <li className="flex gap-2"><Check aria-hidden="true" className="mt-0.5 w-3.5 h-3.5 shrink-0 text-ink-3" />{LIMIT_LABEL(plan.limits.users, "team users")}</li>
                  <li className="flex gap-2"><Check aria-hidden="true" className="mt-0.5 w-3.5 h-3.5 shrink-0 text-ink-3" />{LIMIT_LABEL(plan.limits.contacts, "contacts")}</li>
                  <li className="flex gap-2 font-medium text-ink"><Check aria-hidden="true" className="mt-0.5 w-3.5 h-3.5 shrink-0 text-ink-3" />{idx === 0 ? "Core CRM tools:" : `Everything in ${catalog.plans[idx - 1].name}, plus:`}</li>
                  <li className="-mt-1 pl-5 text-[12px] leading-5 text-ink-3">{modulesAdded(catalog.plans, idx).map((m) => MODULE_LABEL[m]).join(" · ") || "-"}</li>
                  {Object.entries(FEATURE_LABELS).map(([k, label]) => (
                    <li key={k} className={cn("flex gap-2", !plan.features[k] && "text-ink-4")}>
                      {plan.features[k]
                        ? <Check aria-hidden="true" className="mt-0.5 w-3.5 h-3.5 shrink-0 text-ink-3" />
                        : <Minus aria-hidden="true" className="mt-0.5 w-3.5 h-3.5 shrink-0 text-ink-4" />}
                      <span>{label}{!plan.features[k] && <span className="sr-only"> (not included)</span>}</span>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      </Section>

      <Dialog open={Boolean(confirm) && !confirmHidden} onOpenChange={(v) => !v && !paying && !mandate.busy && setConfirm(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{confirm?.quote.mode === "change" ? "Confirm Plan Change" : "Confirm Subscription"}</DialogTitle>
            <DialogDescription>{confirm?.plan.name} · {interval === "yearly" ? "Yearly" : "Monthly"}</DialogDescription>
          </DialogHeader>
          {confirm && (
            <div className="space-y-3">
              <div className="divide-y divide-line rounded-lg border border-line text-[13px]">
                {confirm.quote.lines.map((l, i) => (
                  <div key={i} className="flex justify-between gap-3 px-3 py-2"><span className="text-ink-2">{l.description}</span><span className={cn("tabular-nums", l.amount_cents < 0 ? "text-emerald-300" : "text-ink")}>{money(l.amount_cents)}</span></div>
                ))}
                {/* GST is added on top of the net amount when the platform charges GST (summary/preview `tax`). */}
                {confirm.quote.tax_minor > 0 && <div className="flex justify-between px-3 py-2 text-ink-2"><span>GST ({confirm.quote.tax?.rate}%{confirm.quote.tax?.kind === "cgst_sgst" ? ", CGST + SGST" : confirm.quote.tax?.kind === "igst" ? ", IGST" : ""})</span><span className="tabular-nums">{money(confirm.quote.tax_minor)}</span></div>}
                {confirm.quote.credit_cents > 0 && confirm.quote.net_cents > 0 && <div className="flex justify-between px-3 py-2 text-emerald-300"><span>Account credit applied</span><span className="tabular-nums">-{money(Math.min(confirm.quote.credit_cents, confirm.quote.net_cents + (confirm.quote.tax_minor || 0)))}</span></div>}
                <div className="flex justify-between bg-surface-2 px-3 py-2 font-semibold text-ink"><span>{confirm.quote.net_cents < 0 ? "Credit to account" : "Due today"}</span><span className="tabular-nums">{money(confirm.quote.net_cents < 0 ? -confirm.quote.net_cents : Math.max(confirm.quote.net_cents + (confirm.quote.tax_minor || 0) - (confirm.quote.credit_cents || 0), 0))}</span></div>
              </div>
              <p className="text-[12.5px] text-ink-3">Next renewal {fmtDate(confirm.quote.period_end)}.</p>
              {confirm.quote.blocked_reason && <p role="alert" className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[12.5px] text-red-300">{confirm.quote.blocked_reason}</p>}
              {account.default_payment_method_id ? (
                <p className="text-[12.5px] text-ink-2">Charged to {defaultMethod ? describePaymentMethod(defaultMethod, currency).label : rz ? "your AutoPay method" : "your default card"}.</p>
              ) : rz ? (
                setupUi.locked
                  ? <LockedAction lock={setupUi.locked} label="Set up AutoPay" icon={Plus}>Set Up AutoPay</LockedAction>
                  : <Button variant="outline" size="sm" onClick={setUpFromConfirm} disabled={mandate.busy}>{mandate.busy ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : <Plus aria-hidden="true" className="w-3.5 h-3.5" />} {mandate.busy ? STAGE_LABEL[mandate.stage] : "Set Up AutoPay"}</Button>
              ) : (
                <Button variant="outline" size="sm" onClick={() => setAddCard(true)}><Plus aria-hidden="true" className="w-3.5 h-3.5" /> Add Payment Method</Button>
              )}
              {rz && currency === "INR" && confirm.quote.net_cents + (confirm.quote.tax_minor || 0) > 1500000 && (
                <p className="text-[12.5px] text-ink-3">This payment is above {fmtMoney(1500000, "INR", { trimZeros: true })}, so Razorpay asks you to approve it after you confirm.</p>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(null)} disabled={paying}>Cancel</Button>
            <Button onClick={doSubscribe} disabled={paying || mandate.busy || !account.default_payment_method_id || Boolean(confirm?.quote.blocked_reason)}>{paying && <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" />} {paying ? "Processing…" : "Confirm and Pay"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={cancelOpen} onOpenChange={setCancelOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Cancel {account.status === "trialing" ? "Your Trial" : "Subscription"}?</DialogTitle>
            <DialogDescription>
              {account.status === "active" ? `You keep full access until ${fmtDate(account.current_period_end)}. After that your agency and all sub-accounts are locked.` : "Your agency and all sub-accounts lose access immediately."}
            </DialogDescription>
          </DialogHeader>
          <div className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[12.5px] leading-5 text-red-200">
            <b className="font-semibold">Data deletion:</b> 90 days after access ends, your agency, every sub-account and all their data (contacts, conversations, workflows, sites…) are permanently deleted.
            You can reactivate any time before then. Need a break instead? Pause your account for {money(account.pause_price_cents || 2700)}/month to keep everything.
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCancelOpen(false)}>Keep Plan</Button>
            <Button variant="destructive" disabled={busy} onClick={() => act("cancel", account.status === "active" ? "Cancellation scheduled" : "Canceled")}>{busy && <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" />} Cancel {account.status === "trialing" ? "Trial" : "Subscription"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={pauseOpen} onOpenChange={setPauseOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Pause Your Account?</DialogTitle>
            <DialogDescription>Switch to the Pause plan for {money(account.pause_price_cents || 2700)}/month, charged today. Your data is kept.</DialogDescription>
          </DialogHeader>
          <ul className="list-disc space-y-1.5 pl-4 text-[12.5px] text-ink-2">
            <li>You, your team and every sub-account user lose access until you reactivate.</li>
            <li>All published workflows are moved to draft (republish them after reactivating).</li>
            <li>SaaS client subscriptions are cancelled and do not restart on their own.</li>
            <li>Contacts, conversations, sites, media and settings are kept.</li>
          </ul>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPauseOpen(false)}>Keep My Plan</Button>
            <Button disabled={busy} onClick={() => act("pause", "Account paused")}>{busy && <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" />} Pause for {money(account.pause_price_cents || 2700)}/mo</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {!rz && (
        <CardDialog open={addCard} onClose={() => setAddCard(false)} testCards={catalog.test_cards}
          onSubmit={async (card) => { await bill(target, "add_card", { card, makeDefault: true }); toast.success("Card added"); await reload(); }} />
      )}
    </div>
  );
}

/** Used vs included for the limits the plan enforces. */
function PlanUsage() {
  const ent = useEntitlements();
  if (!ent.usage || ent.permissive) return null;
  const rows = [
    { key: "sub_accounts", label: "Sub-accounts", used: ent.usage.sub_accounts },
    { key: "users", label: "Team users", used: ent.usage.users },
  ];
  return (
    <Section title="Plan Usage" description="What your plan includes and how much you use.">
      <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
        {rows.map((r) => {
          const lim = ent.limit(r.key);
          const pct = lim === -1 ? 0 : Math.min((r.used / lim) * 100, 100);
          return (
            <div key={r.key}>
              <div className="mb-2 flex items-baseline justify-between text-[12.5px]">
                <span className="font-medium text-ink-2">{r.label}</span>
                <span className="tabular-nums text-ink-3"><span className="text-ink">{r.used}</span> of {lim === -1 ? "unlimited" : lim}</span>
              </div>
              <Meter label={`${r.label} used`} pct={lim === -1 ? 8 : Math.max(pct, 3)} tone={lim === -1 ? "bg-primary" : undefined} />
              {lim !== -1 && r.used >= lim && <p className="mt-1.5 text-[12px] text-red-300">Limit reached. Upgrade your plan to add more.</p>}
            </div>
          );
        })}
      </div>
    </Section>
  );
}

/* ============================================================== add-ons tab */
export function AddonsList({ target, account, catalog, reload, provider = null, invoices = [] }) {
  const [busy, setBusy] = useState(null);
  const planCurrency = catalogCurrency(catalog, provider || { currency: account?.currency });
  // Enabling an add-on charges the prorated price: with Razorpay that can need Checkout or still be processing.
  const charge = useChargeAction({ target, provider, onDone: () => reload() });
  const processing = stillProcessing(charge.pendingInvoice, invoices);
  usePendingRefresh(processing, reload);
  const toggle = async (addon, enabled, button) => {
    if (busy) return;
    setBusy(addon.id);
    try {
      await charge.run(() => bill(target, "set_addon", { addonId: addon.id, enabled }), {
        success: `${addon.name} ${enabled ? "enabled" : "removed"}`,
        returnFocusTo: button,
      });
    } finally { setBusy(null); }
  };
  const canBuy = ["active", "trialing"].includes(account.status);
  return (
    <div className="flex flex-col gap-3">
      {processing && <ProcessingNotice onRefresh={reload} />}
      {!canBuy && <Notice tone="amber" icon={AlertTriangle}>Subscribe to a plan to enable add-ons.</Notice>}
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {catalog.addons.map((a) => {
          const on = account.addons.includes(a.id);
          const price = a.price_monthly * (account.interval === "yearly" ? 12 : 1);
          return (
            <div key={a.id} className={cn("flex flex-col rounded-xl border p-5", on ? "border-line-2 bg-surface-2" : "border-line bg-surface-1")}>
              <div className="flex items-start justify-between gap-2">
                <h3 className="text-[14px] font-semibold text-ink">{a.name}</h3>
                {on && <StatusBadge status="active" />}
              </div>
              <p className="mt-1 flex-1 text-[12.5px] leading-5 text-ink-3">{a.desc}</p>
              <div className="mt-4 flex items-center justify-between border-t border-line pt-4">
                <span className="text-[14px] font-semibold text-ink tabular-nums">{fmtMoney(price, planCurrency)}<span className="text-[12px] font-normal text-ink-3"> / {account.interval === "yearly" ? "yr" : "mo"}</span></span>
                <Button size="sm" variant={on ? "outline" : "default"} disabled={!canBuy} {...busyButtonProps(busy === a.id)}
                  onClick={(e) => toggle(a, !on, e.currentTarget)}>
                  {busy === a.id && <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" />}
                  {busy === a.id && charge.paying ? STAGE_LABEL[charge.stage] : on ? "Remove Add-on" : "Enable Add-on"}
                </Button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ============================================================ rebilling tab */
function RebillingTab({ target, account, catalog, reload, currency = "USD", planCurrency = "USD" }) {
  const micros = (v, digits = "auto") => fmtMicros(v, digits, currency);
  const rate = (v) => fmtMicros(v, "auto", planCurrency);
  const [on, setOn] = useState(account.rebilling.enabled);
  const [markup, setMarkup] = useState(account.rebilling.markup_percent);
  const [serviceMarkups, setServiceMarkups] = useState(account.rebilling.service_markups || {});
  const [busy, setBusy] = useState(false);
  const allowed = account.entitlements.features.rebilling;
  const markupAllowed = account.entitlements.features.rebilling_markup;
  const save = async () => {
    setBusy(true);
    try {
      await bill(target, "set_rebilling", {
        settings: {
          enabled: on,
          markup_percent: markupAllowed ? Number(markup) : 0,
          service_markups: markupAllowed ? serviceMarkups : {}
        }
      });
      toast.success("Rebilling settings saved");
      await reload();
    }
    catch (e) { toast.error(e.message); } finally { setBusy(false); }
  };
  const m = markupAllowed ? Number(markup) || 0 : 0;
  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <StatCard label="Rebilling" value={account.rebilling.enabled ? "On" : "Off"} hint={account.rebilling.enabled ? `${account.rebilling.markup_percent}% markup` : "Agency wallet pays all usage"} />
        <StatCard label="Rebilling earnings" value={micros(account.earnings_micros, 2)} hint="Markup collected from sub-account wallets" />
        <StatCard label="Agency wallet" value={micros(account.wallet.balance_micros, 2)} hint="Always pays the base rate, rebilling on or off" />
      </div>
      <Section title="Usage Rebilling" description="When on, each sub-account also pays for its usage from its own wallet at your marked-up price, while your agency wallet pays the base rate. You keep the difference. Usage on your own Twilio or email account is not billed by the wallet at all." flush>
        <div className="px-5 pb-5">
          {!allowed && <Notice tone="amber" icon={AlertTriangle} className="mb-4">Rebilling is not in your current plan. Upgrade to Unlimited or Agency Pro to turn it on.</Notice>}
          <div className="flex items-center justify-between gap-4 border-t border-line py-4">
            <div>
              <Label htmlFor="rebilling-enabled" className="text-[13px] font-medium text-ink">Rebill all sub-accounts</Label>
              <p className="mt-0.5 text-[12.5px] text-ink-3">Sub-accounts see a wallet and must keep it funded.</p>
            </div>
            <Switch id="rebilling-enabled" checked={on} onCheckedChange={setOn} disabled={!allowed} />
          </div>
          <div className={cn("flex items-center justify-between gap-4 border-t border-line pt-4", !on && "opacity-50 pointer-events-none")}>
            <div>
              <Label htmlFor="rebilling-markup" className="text-[13px] font-medium text-ink">Global markup on base rates</Label>
              <p className="mt-0.5 text-[12.5px] text-ink-3">{!markupAllowed && allowed ? "Your plan rebills at cost. Adding a markup requires Agency Pro." : "Default percentage added across all services."}</p>
            </div>
            <div className="relative w-32 shrink-0">
              <Input id="rebilling-markup" type="number" inputMode="decimal" min="0" max="1000" className="pr-7 tabular-nums" value={markupAllowed ? markup : 0} disabled={!markupAllowed} onChange={(e) => setMarkup(e.target.value)} />
              <span aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[12.5px] text-ink-3">%</span>
            </div>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead><tr><th className={TH}>Usage Service</th><th className={cn(TH, "text-right")}>Base rate</th><th className={cn(TH, "text-right")}>Custom Markup</th><th className={cn(TH, "text-right")}>Client pays</th><th className={cn(TH, "text-right")}>You earn</th></tr></thead>
            <tbody>
              {Object.entries(catalog.rate_card).map(([k, r]) => {
                const itemMarkup = serviceMarkups[k] !== undefined && serviceMarkups[k] !== "" ? Number(serviceMarkups[k]) : m;
                const client = Math.round(r.micros * (1 + itemMarkup / 100));
                const note = usageBillingNote(catalog.usage_billing?.[k]);
                return (
                  <tr key={k} className={TR}>
                    <td className={cn(TD, "text-ink")}>{r.label} <span className="text-[12px] text-ink-3">/ {r.unit}</span>{note && <span className="block text-[11.5px] text-ink-4">{note}</span>}</td>
                    <td className={cn(TD, "text-right tabular-nums")}>{rate(r.micros)}</td>
                    <td className={cn(TD, "text-right")}>
                      <div className="inline-flex items-center gap-1 justify-end">
                        <input
                          type="number"
                          min="0"
                          max="1000"
                          placeholder={String(m)}
                          value={serviceMarkups[k] !== undefined ? serviceMarkups[k] : ""}
                          onChange={(e) => setServiceMarkups((prev) => ({ ...prev, [k]: e.target.value }))}
                          disabled={!markupAllowed || !on}
                          className="h-7 w-16 rounded border border-line-2 bg-surface-2 px-1 text-right text-[12px] tabular-nums text-ink disabled:opacity-50"
                        />
                        <span className="text-[11px] text-ink-4">%</span>
                      </div>
                    </td>
                    <td className={cn(TD, "text-right tabular-nums")}>{on ? rate(client) : "-"}</td>
                    <td className={cn(TD, "text-right tabular-nums", on && "text-emerald-300")}>{on ? `+${rate(client - r.micros)}` : "-"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="flex justify-end border-t border-line px-5 py-3">
          <Button onClick={save} disabled={busy || !allowed}>{busy && <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" />} {busy ? "Saving…" : "Save Rebilling"}</Button>
        </div>
      </Section>
    </div>
  );
}

/* ============================================================== sandbox tab */
const SELECT_CLS = "h-9 w-full rounded-lg border border-line-2 bg-surface-1 px-3 text-[13px] text-ink transition-colors hover:border-ink-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50";

function SandboxTab({ target, account, catalog, reload }) {
  const { user } = useAuth();
  const ent = useEntitlements();
  const [subs, setSubs] = useState([]);
  const [sim, setSim] = useState({ accountId: "", category: "sms_outbound", units: 25 });
  const [busy, setBusy] = useState("");
  const events = useAsync(() => bill(target, "events"), [target.agencyId]);

  useEffect(() => {
    const agencyId = target.agencyId || user?.agencyId;
    if (!agencyId) return;
    getDocs(query(collection(db, "SubAccount"), where("agency_id", "==", agencyId)))
      .then((s) => {
        const rows = s.docs.map((d) => ({ id: d.id, name: d.data().name }));
        setSubs(rows);
        if (rows[0]) setSim((x) => ({ ...x, accountId: x.accountId || rows[0].id }));
      })
      .catch(() => {});
  }, [target.agencyId, user?.agencyId]);

  const run = async (label, data, ok) => {
    setBusy(label);
    try {
      const r = await bill(target, "sandbox", data);
      toast.success(typeof ok === "function" ? ok(r) : ok);
      await reload(); events.reload();
    } catch (e) { toast.error(e.message); } finally { setBusy(""); }
  };

  const Btn = ({ id, children, ...rest }) => <Button variant="outline" size="sm" disabled={busy !== "" || rest.disabled} onClick={rest.onClick}>{busy === id && <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" />}{children}</Button>;

  return (
    <div className="flex flex-col gap-6">
      <Notice tone="amber" icon={FlaskConical} title="Mock payment sandbox">
        No real money moves. These controls stand in for Stripe test clocks, the Stripe CLI and real webhooks so you can exercise every billing state. Remove this tab (and the mock provider) when you go live.
      </Notice>
      <Section title="Time Travel" description="Force the next renewal or dunning attempt to run now.">
        <div className="flex flex-wrap gap-2">
          <Btn id="adv" onClick={() => run("adv", { op: "advance_cycle" }, (r) => `Renewal result: ${r.outcome?.result || r.outcome?.skipped || "ok"}`)}>Advance to Next Renewal</Btn>
          <Btn id="trial" disabled={account.status !== "trialing"} onClick={() => run("trial", { op: "expire_trial" }, (r) => `Trial ended: ${r.outcome?.result || "ok"}`)}>Expire Trial Now</Btn>
          <Btn id="credit" onClick={() => run("credit", { op: "grant_credit", amountCents: 2000 }, "Added $20 wallet credit")}>Grant $20 Wallet Credit</Btn>
        </div>
        <p className="mt-3 text-[12px] text-ink-3">Tip: make <span className="font-mono text-ink-2">4000 0000 0000 0341</span> your default test card, then advance to see a failed renewal, past due, retries and unpaid.</p>
      </Section>
      {ent.isPlatformAdmin && (
        <Section title="Preview a Plan" description="Platform admins only: see what an agency on a given plan sees (menus, settings, walls). UI preview only; no data changes.">
          <div className="flex flex-wrap items-center gap-2">
            <Segmented value={ent.preview || ""} onChange={(k) => ent.setPreview(k)} items={catalog.plans.map((p) => ({ key: p.id, label: p.name }))} />
            {ent.preview && <Button size="sm" variant="ghost" onClick={() => ent.setPreview("")}>Exit Preview</Button>}
          </div>
        </Section>
      )}
      <Section title="Simulate Usage" description="Records real wallet debits as if messages or calls were sent (uses your rebilling settings).">
        <div className="grid items-end gap-3 sm:grid-cols-4">
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="sim-account" className="text-[12.5px] font-medium text-ink-2">Sub-account</Label>
            <select id="sim-account" value={sim.accountId} onChange={(e) => setSim({ ...sim, accountId: e.target.value })} className={SELECT_CLS}>
              {subs.length === 0 && <option value="">No sub-accounts yet</option>}
              {subs.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="sim-type" className="text-[12.5px] font-medium text-ink-2">Type</Label>
            <select id="sim-type" value={sim.category} onChange={(e) => setSim({ ...sim, category: e.target.value })} className={SELECT_CLS}>
              {Object.entries(catalog.rate_card).map(([k, r]) => <option key={k} value={k}>{r.label}</option>)}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="sim-units" className="text-[12.5px] font-medium text-ink-2">Units</Label>
            <Input id="sim-units" type="number" inputMode="numeric" min="1" className="tabular-nums" value={sim.units} onChange={(e) => setSim({ ...sim, units: e.target.value })} />
          </div>
        </div>
        <div className="mt-4"><Btn id="sim" disabled={!sim.accountId} onClick={() => run("sim", { op: "simulate_usage", ...sim }, (r) => r.skipped ? `Skipped: ${r.skipped}` : r.billed === false ? `Recorded, not charged (${String(r.reason || "own provider").replace(/_/g, " ")})` : `Charged ${fmtMicros(r.charged_micros)} to ${r.pay_key.startsWith("sub_") ? "sub-account" : "agency"} wallet`)}><Zap aria-hidden="true" className="w-3.5 h-3.5" /> Record Usage</Btn></div>
      </Section>
      <Section title="Event Log" description="Stripe-style events your real webhook handler will receive." flush actions={<Button size="sm" variant="ghost" onClick={events.reload}><RefreshCw aria-hidden="true" className="w-3.5 h-3.5" /> Refresh</Button>}>
        {events.loading ? <Loading /> : events.error ? <div className="px-5 pb-5"><ErrorBox message={events.error} onRetry={events.reload} /></div> : (
          events.data.events.length === 0 ? (
            <EmptyState compact icon={Info} title="No events yet" body="Run an action above to generate billing events." />
          ) : (
            <div className="max-h-72 divide-y divide-line overflow-y-auto border-t border-line font-mono text-[11.5px]">
              {events.data.events.map((e) => (
                <div key={e.id} className="flex gap-3 px-5 py-2"><span className="shrink-0 text-ink-4">{fmtDate(e.created_at, true)}</span><span className="shrink-0 font-medium text-blue-300">{e.type}</span><span className="truncate text-ink-3">{JSON.stringify(e.data)}</span></div>
              ))}
            </div>
          )
        )}
      </Section>
    </div>
  );
}

/* ================================================================== shell */
const TABS = [
  { id: "plan", label: "Plan" },
  { id: "payment-methods", label: "Payment Methods" },
  { id: "history", label: "Invoices" },
  { id: "wallet", label: "Wallet" },
  { id: "usage", label: "Usage" },
  { id: "addons", label: "Add-ons" },
  { id: "rebilling", label: "Rebilling" },
  { id: "details", label: "Billing Details" },
  { id: "sandbox", label: "Test Sandbox" },
];

export default function AgencyBilling({ initialTab = "plan" }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const target = useMemo(() => agencyTarget(user), [user?.agencyId]);
  const [tab, setTab] = useState(initialTab);
  const { data, loading, error, reload } = useAsync(async () => {
    // summary carries the payment provider (Razorpay / Stripe / mock); an older server without it keeps the card flows.
    const [overview, cat, summary] = await Promise.all([
      bill(target, "overview"), fetchCatalog(), bill(target, "summary").catch(() => null),
    ]);
    return { overview, cat, summary };
  }, [target.agencyId]);

  const header = (extra) => (
    <KitPageHeader title="Billing" description="Your agency subscription, payment methods, wallet and usage." actions={extra?.actions}>
      {extra?.tabs}
    </KitPageHeader>
  );

  if (!target.agencyId && !user?.isPlatformAdmin) return <Page>{header()}<ErrorBox message="No agency is linked to your account." /></Page>;
  if (!target.agencyId) return <Page>{header()}<ErrorBox message="Pick an agency from the platform console to view its billing." /></Page>;
  if (loading && !data) return <Page>{header()}<Loading label="Loading billing…" /></Page>;
  if (error) return <Page>{header()}<ErrorBox message={error} onRetry={reload} /></Page>;

  const { overview, cat, summary } = data;
  const account = overview.account;
  const provider = normalizeProvider(providerFrom(summary, overview), cat);
  const currency = billingCurrency({ provider, account });
  const planCurrency = catalogCurrency(cat, provider);
  const visibleTabs = TABS.filter((t) => (t.id !== "rebilling" || account.entitlements.features.rebilling) && (t.id !== "sandbox" || user?.isPlatformAdmin));
  const common = {
    target, account, methods: overview.payment_methods, catalog: cat, testCards: cat.test_cards, rateCard: cat.rate_card, reload,
    provider, currency, planCurrency, invoices: overview.invoices || [],
  };
  const activeTab = tab === "rebilling" && !account.entitlements.features.rebilling ? "plan" : tab;

  return (
    <Page>
      {header({
        actions: account.entitlements.features.saas_mode
          ? <Button variant="outline" size="sm" onClick={() => navigate("/reselling")}>Open SaaS Configurator <ArrowRight aria-hidden="true" className="w-3.5 h-3.5" /></Button>
          : null,
        tabs: <PageTabs items={visibleTabs.map((t) => ({ key: t.id, label: t.label }))} value={activeTab} onChange={setTab} />,
      })}
      <TestModeNotice provider={provider} />
      {tab === "plan" && <PlanTab {...common} />}
      {tab === "payment-methods" && <PaymentMethodsPanel {...common} />}
      {tab === "history" && <InvoicesPanel target={target} account={account} onChanged={reload} provider={provider} currency={currency} />}
      {tab === "wallet" && <WalletPanel {...common} isAgency walletLimits={cat.prices?.wallet || null} canChangeSpendBlock={Boolean(user?.isPlatformAdmin)} />}
      {tab === "usage" && <UsagePanel target={target} rateCard={cat.rate_card} isAgency currency={currency} rateCurrency={planCurrency} usageBilling={cat.usage_billing || null} />}
      {tab === "addons" && <AddonsList {...common} />}
      {tab === "rebilling" && account.entitlements.features.rebilling && <RebillingTab {...common} />}
      {tab === "details" && <BillingDetailsPanel target={target} account={account} reload={reload} />}
      {tab === "sandbox" && <SandboxTab {...common} />}
      <LegalLinks lead="Billing follows the platform's" className="border-t border-line pt-4" />
    </Page>
  );
}
