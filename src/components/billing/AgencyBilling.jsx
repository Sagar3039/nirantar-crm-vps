import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { Check, Minus, Loader2, AlertTriangle, Zap, FlaskConical, Info, Plus, RefreshCw, ArrowRight, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { listSubAccountDocs } from "@/lib/tenancyApi";
import { useAuth } from "@/lib/AuthContext";
import { agencyTarget, bill, catalog as fetchCatalog } from "@/lib/billingApi";
import { useEntitlements } from "@/lib/EntitlementsContext";
import { MODULE_LABEL } from "@/lib/planAccess";
import {
  billingCurrency, catalogCurrency, chargeOutcome, describePaymentMethod, isInvoiceProcessing, isRazorpay, normalizeProvider,
  payableInvoice, paymentSetupUi, providerFrom, stillProcessing, PENDING_MESSAGE, usageBillingNote,
} from "@/lib/billingProviderModel";
import { PaymentMethodsPanel, InvoicesPanel, WalletPanel, UsagePanel, BillingDetailsPanel } from "./panels";
import { Skeleton, SkeletonCards, SkeletonGroup, SkeletonTable } from "@/components/ui/skeleton";
import {
  ErrorBox, Notice, Meter, StatusBadge, CardDialog, useAsync, TH, TD, TR,
  fmtMoney, fmtMicros, fmtDate,
} from "./shared";
import {
  AutoPayExplainer, LockedAction, ProcessingNotice, SetUpAutoPayButton, STAGE_LABEL, TestModeNotice, useChargeAction, useMandateSetup,
  usePayInvoice, usePendingRefresh, waitForDialogsToClose, busyButtonProps,
} from "./razorpay";
import { Page, PageHeader as KitPageHeader, PageTabs, Section, Segmented, StatCard, StatusPill, EmptyState } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import { CYCLES, bestSaving, cycleMonths, cyclePrice, monthlyPrice } from "@/lib/planCycles";
import LegalLinks from "@/components/app/LegalLinks";
import { Trans, useTranslation } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";

/** Plan features compared on the plan cards (keys are the catalogue's feature flags). */
const FEATURE_KEYS = ["white_label", "api_access", "snapshots", "rebilling", "rebilling_markup", "saas_mode", "priority_support"];
/** "Everything in Starter, plus: Memberships, App Marketplace" - what a plan adds over the previous one. */
const modulesAdded = (plans, i) => {
  const prev = i === 0 ? [] : plans[i - 1].modules;
  return plans[i].modules.filter((m) => !prev.includes(m));
};
/** "Unlimited contacts" / "5,000 contacts". kind: sub_accounts | users | contacts. */
const limitLabel = (t, v, kind) => (v === -1 ? t(`agency.limits.${kind}_unlimited`) : kind === "contacts" ? t("agency.limits.contacts_per_sub", { n: formatNumber(v) }) : t(`agency.limits.${kind}`, { count: v, n: formatNumber(v) }));

/* ================================================================== plan tab */
function PlanTab({ target, account, methods, catalog, reload, provider = null, currency = "USD", planCurrency = "USD", invoices = [], onOpenInvoices }) {
  const { t } = useTranslation("billing");
  const [interval, setInterval_] = useState(account.interval || "monthly");
  const [confirm, setConfirm] = useState(null); // { plan, quote }
  const [confirmHidden, setConfirmHidden] = useState(false); // stepped aside while Razorpay is open
  const [quoting, setQuoting] = useState(null);
  const [paying, setPaying] = useState(false);
  const [addCard, setAddCard] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [pauseOpen, setPauseOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [trialSwitch, setTrialSwitch] = useState(null); // { plan, quote }: trying another plan during the free trial
  const live = account.status === "active";
  const rz = isRazorpay(provider);
  const manual = provider?.name === "manual"; // an invoice is issued and paid by bank transfer
  const { refresh: refreshEntitlements } = useEntitlements();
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

  const openTrialSwitch = async (plan) => {
    setQuoting(`try_${plan.id}`);
    try {
      const quote = await bill(target, "switch_trial", { planId: plan.id, interval, preview: true });
      setTrialSwitch({ plan, quote });
    } catch (e) { toast.error(e.message); } finally { setQuoting(null); }
  };

  const doTrialSwitch = async () => {
    setPaying(true);
    try {
      await bill(target, "switch_trial", { planId: trialSwitch.plan.id, interval });
      toast.success(t("agency.trial_switch.done", { plan: trialSwitch.plan.name }));
      setTrialSwitch(null);
      await reload();
      refreshEntitlements?.();
    } catch (e) { toast.error(e.message); } finally { setPaying(false); }
  };

  const doSubscribe = async () => {
    setPaying(true);
    try {
      const res = await bill(target, "subscribe", { planId: confirm.plan.id, interval });
      const ok = live ? t("agency.plan.toasts.switched", { plan: confirm.plan.name }) : t("agency.plan.toasts.subscribed", { plan: confirm.plan.name });
      if (!rz) {
        const due = res?.status === "payment_due";
        if (due) toast.success(t("agency.plan.toasts.invoice_ready", { number: res.invoice?.number || "" }));
        else toast.success(ok);
        setConfirm(null);
        await reload();
        if (due) onOpenInvoices?.();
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
      {payInv.busy && <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" />} {payInv.busy ? STAGE_LABEL[payInv.stage] : t("agency.plan.pay_now", { amount: money(due.total_cents) })}
    </Button>
  );

  /** No card: the unpaid invoice is under Invoices, with how to pay it. */
  const seeInvoiceButton = () => <Button size="sm" variant="outline" onClick={() => onOpenInvoices?.()}>{t("agency.plan.see_invoice")}</Button>;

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

  const autopayLimit = fmtMoney(1500000, "INR", { trimZeros: true });
  const dayCount = (n) => ({ count: n, n: formatNumber(n) });

  return (
    <div className="flex flex-col gap-6">
      {processing && <ProcessingNotice onRefresh={reload} />}
      {rz && due?.status === "requires_action" && !["past_due", "unpaid"].includes(account.status) && (
        <Notice tone="amber" icon={ShieldCheck} title={t("agency.plan.approve.title")} action={payNowButton("default")}>
          {t("agency.plan.approve.body", { amount: money(due.total_cents), what: due.description || t("agency.plan.your_plan"), limit: autopayLimit })}
        </Notice>
      )}
      {account.status === "past_due" && (
        <Notice tone="amber" icon={AlertTriangle} title={manual ? t("agency.plan.past_due.title_overdue") : rz && due?.status === "requires_action" ? t("agency.plan.past_due.title_approval") : t("agency.plan.past_due.title_failed")}
          action={manual ? seeInvoiceButton() : rz && due ? payNowButton() : <Button size="sm" variant="outline" onClick={() => act("retry_payment", t("agency.plan.toasts.payment_succeeded"))} disabled={busy}>{busy && <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" />} {t("agency.plan.retry_payment")}</Button>}>
          {manual ? t("agency.plan.past_due.overdue_body") : rz && due?.status === "requires_action"
            ? t("agency.plan.past_due.approval_each_time", { limit: autopayLimit })
            : account.last_failure?.message || (rz ? t("agency.plan.past_due.autopay_failed") : t("agency.plan.past_due.card_failed"))}{" "}
          {!manual && !(rz && due) && <>{account.next_retry_at ? t("agency.plan.past_due.retry_on", { date: fmtDate(account.next_retry_at) }) : t("agency.plan.past_due.retry_soon")}{" "}</>}
          {ent.state === "restricted"
            ? <b className="font-semibold">{t("agency.plan.past_due.locked_until_paid")}</b>
            : <><Trans t={t} i18nKey="agency.plan.past_due.grace" values={dayCount(ent.grace_days_left)} components={{ b: <b className="font-semibold" /> }} /> {rz || manual ? t("agency.plan.past_due.pay_to_keep") : t("agency.plan.past_due.update_to_keep")}</>}
        </Notice>
      )}
      {["unpaid", "canceled", "trial_expired"].includes(account.status) && (
        <Notice tone="red" icon={AlertTriangle}
          title={account.status === "trial_expired" ? t("agency.plan.locked.title_trial_expired") : account.trial_restartable ? t("agency.plan.locked.title_trial_canceled") : account.status === "canceled" ? t("agency.plan.locked.title_canceled") : t("agency.plan.locked.title_unpaid")}
          action={account.status === "unpaid" ? (manual ? seeInvoiceButton() : rz && due ? payNowButton("destructive") : <Button size="sm" variant="destructive" onClick={() => act("retry_payment", t("agency.plan.toasts.payment_succeeded_welcome"))} disabled={busy}>{busy && <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" />} {t("agency.plan.pay_invoice")}</Button>) : account.trial_restartable ? (
            <Button size="sm" disabled={busy} onClick={() => act("resume", t("agency.plan.toasts.trial_restarted"))}>{busy && <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" />} {t("agency.plan.restart_trial")}</Button>
          ) : null}>
          {t("agency.plan.locked.body")}
          {ent.deletion_at ? <>{" "}<Trans t={t} i18nKey="agency.plan.locked.deletion" values={{ date: fmtDate(ent.deletion_at), ...dayCount(ent.deletion_days_left) }} components={{ b: <b className="font-semibold" /> }} /></> : null}
          {" "}{account.status === "unpaid" ? t("agency.plan.locked.reactivate_unpaid") : account.trial_restartable ? t("agency.plan.locked.restart_trial", { date: fmtDate(account.trial_end) }) : t("agency.plan.locked.reactivate_choose")}
        </Notice>
      )}
      {account.status === "suspended" && (
        <Notice tone="red" icon={AlertTriangle} title={t("agency.plan.suspended.title")}>
          {t("agency.plan.suspended.body")}
        </Notice>
      )}
      {paused && (
        <Notice tone="neutral" icon={Info} title={t("agency.plan.paused.title")}
          action={(
            <Button ref={reactivateRef} size="sm" {...busyButtonProps(busy)}
              onClick={() => { if (!busy) act("resume", t("agency.plan.toasts.reactivated"), undefined, { returnFocusTo: reactivateRef.current }); }}>
              {busy && <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" />} {charge.paying ? STAGE_LABEL[charge.stage] : t("agency.plan.reactivate_account")}
            </Button>
          )}>
          {t("agency.plan.paused.body", { price: money(account.pause_price_cents || 2700) })}
        </Notice>
      )}

      <Section>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="eyebrow">{t("agency.plan.current_plan")}</p>
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <h2 className="text-[18px] font-semibold tracking-[-0.01em] text-ink">{account.plan_name || t("agency.plan.no_active_plan")}</h2>
              <StatusBadge status={account.status} />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {account.cancel_at_period_end && <Button size="sm" variant="outline" disabled={busy} onClick={() => act("resume", t("agency.plan.toasts.resumed"))}>{t("agency.plan.resume_subscription")}</Button>}
            {account.status === "active" && !account.cancel_at_period_end && !manual && (
              <Button size="sm" variant="outline" onClick={() => setPauseOpen(true)}>{t("agency.plan.pause_account")}</Button>
            )}
            {["active", "trialing", "past_due", "paused"].includes(account.status) && !account.cancel_at_period_end && (
              <Button size="sm" variant="outline" className="text-red-300 hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-200" onClick={() => setCancelOpen(true)}>{account.status === "trialing" ? t("agency.plan.cancel_trial") : t("agency.plan.cancel_subscription")}</Button>
            )}
          </div>
        </div>
        {["trialing", "active"].includes(account.status) && (
          <dl className="mt-4 grid gap-x-8 gap-y-3 border-t border-line pt-4 sm:grid-cols-3">
            {account.status === "trialing" && (
              <>
                <div><dt className="text-[12px] text-ink-3">{t("agency.plan.trial")}</dt><dd className="mt-0.5 text-[13.5px] text-ink tabular-nums">{t("agency.plan.days_left", dayCount(trialLeft))}</dd></div>
                <div><dt className="text-[12px] text-ink-3">{t("agency.plan.trial_ends")}</dt><dd className="mt-0.5 text-[13.5px] text-ink tabular-nums">{fmtDate(account.trial_end)}</dd></div>
              </>
            )}
            {account.status === "active" && (
              <>
                <div>
                  <dt className="text-[12px] text-ink-3">{t("agency.plan.price")}</dt>
                  <dd className="mt-0.5 text-[13.5px] text-ink tabular-nums">
                    {account.interval === "yearly" ? t("agency.plan.price_per_year", { price: money(price) }) : account.interval === "quarterly" ? t("agency.plan.price_per_quarter", { price: money(price) }) : t("agency.plan.price_per_month", { price: money(price) })}
                    {account.addons.length > 0 && <span className="text-ink-3"> · {t("agency.plan.incl_addons", { count: account.addons.length, n: formatNumber(account.addons.length) })}</span>}
                  </dd>
                </div>
                <div>
                  <dt className="text-[12px] text-ink-3">{account.cancel_at_period_end ? t("agency.plan.cancels_on") : t("agency.plan.renews_on")}</dt>
                  <dd className={cn("mt-0.5 text-[13.5px] tabular-nums", account.cancel_at_period_end ? "text-red-300" : "text-ink")}>{fmtDate(account.current_period_end)}</dd>
                </div>
                <div><dt className="text-[12px] text-ink-3">{t("agency.plan.billing_cycle")}</dt><dd className="mt-0.5 text-[13.5px] text-ink">{t(`agency.plan.${account.interval || "monthly"}`)}</dd></div>
              </>
            )}
          </dl>
        )}
        {account.credit_cents > 0 && <p className="mt-3 text-[12.5px] text-emerald-300">{t("agency.plan.credit_applies", { amount: money(account.credit_cents) })}</p>}
      </Section>

      {rz && !account.default_payment_method_id && (
        <Section title={t("agency.plan.autopay.title")} description={t("agency.plan.autopay.description")}
          actions={<SetUpAutoPayButton target={target} provider={provider} currency={currency} onSaved={reload} lock={setupUi.locked} icon={Plus} />}>
          <AutoPayExplainer />
        </Section>
      )}

      <PlanUsage />

      <Section
        title={live ? t("agency.plan.change_plan") : t("agency.plan.choose_plan")}
        description={account.status === "trialing" ? (rz ? t("agency.plan.subscribe_ends_trial_autopay") : manual ? t("agency.plan.trial_nothing_to_do", { date: fmtDate(account.trial_end) }) : t("agency.plan.subscribe_ends_trial_card")) : t("agency.plan.prices_exclude_usage")}
        actions={
          <Segmented
            value={interval}
            onChange={setInterval_}
            items={CYCLES.map((c) => ({ key: c, label: t(`agency.plan.${c}`) }))}
          />
        }
      >
        {bestSaving(catalog.plans, interval) > 0 && <p className="mb-3 text-[12.5px] text-emerald-300">{t("agency.plan.save_up_to", { percent: formatNumber(bestSaving(catalog.plans, interval)) })}</p>}
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {catalog.plans.map((plan, idx) => {
            const current = ["active", "past_due"].includes(account.status) && account.plan_id === plan.id && account.interval === interval;
            const p = cyclePrice(plan, interval);
            const popular = plan.id === "team";
            const onTrial = account.status === "trialing" && account.plan_id === plan.id;
            return (
              <div key={plan.id} className={cn("flex flex-col rounded-xl border p-5", popular ? "border-line-2 bg-surface-2" : "border-line bg-surface-1")}>
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[15px] font-semibold text-ink">{plan.name}</h3>
                  {current ? <StatusPill tone="blue">{t("agency.plan.current")}</StatusPill> : onTrial ? <StatusPill tone="blue">{t("agency.plan.your_trial")}</StatusPill> : popular ? <StatusPill tone="neutral" dot={false}>{t("agency.plan.most_popular")}</StatusPill> : null}
                </div>
                <p className="mt-1 min-h-10 text-[12.5px] text-ink-3">{plan.tagline}</p>
                <p className="mt-4 flex items-baseline gap-1">
                  <span className="text-[26px] font-semibold leading-8 tracking-[-0.02em] text-ink tabular-nums">{fmtMoney(monthlyPrice(plan, interval), planCurrency, { trimZeros: true })}</span>
                  <span className="text-[12.5px] text-ink-3">{t("agency.plan.per_month")}</span>
                </p>
                <p className="mt-1 min-h-5 text-[12px] text-ink-3 tabular-nums">{t(`agency.plan.billed_${interval}`, { price: fmtMoney(p, planCurrency, { trimZeros: true }) })}</p>
                {account.status === "trialing" && !onTrial && (
                  <Button className="mt-4 w-full" variant={popular ? "default" : "outline"} disabled={quoting === `try_${plan.id}`} onClick={() => openTrialSwitch(plan)}>
                    {quoting === `try_${plan.id}` && <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" />}
                    {t("agency.trial_switch.button")}
                  </Button>
                )}
                <Button className={cn("w-full", account.status === "trialing" && !onTrial ? "mt-2" : "mt-4")} variant={account.status === "trialing" && !onTrial ? "ghost" : !current && popular && account.status !== "trialing" ? "default" : "outline"} disabled={current || quoting === plan.id} onClick={() => openConfirm(plan)}>
                  {quoting === plan.id && <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" />}
                  {current ? t("agency.plan.current_plan_button") : live ? (p / cycleMonths(interval) > account.price_cents / cycleMonths(account.interval) ? t("agency.plan.upgrade_to", { plan: plan.name }) : t("agency.plan.switch_to", { plan: plan.name })) : account.status === "trialing" ? t(manual ? "agency.plan.subscribe_early" : "agency.plan.subscribe_now") : t("agency.plan.choose_named", { plan: plan.name })}
                </Button>
                <ul className="mt-5 flex-1 space-y-2 border-t border-line pt-4 text-[12.5px] text-ink-2">
                  <li className="flex gap-2"><Check aria-hidden="true" className="mt-0.5 w-3.5 h-3.5 shrink-0 text-ink-3" />{limitLabel(t, plan.limits.sub_accounts, "sub_accounts")}</li>
                  <li className="flex gap-2"><Check aria-hidden="true" className="mt-0.5 w-3.5 h-3.5 shrink-0 text-ink-3" />{limitLabel(t, plan.limits.users, "users")}</li>
                  <li className="flex gap-2"><Check aria-hidden="true" className="mt-0.5 w-3.5 h-3.5 shrink-0 text-ink-3" />{limitLabel(t, plan.limits.contacts, "contacts")}</li>
                  <li className="flex gap-2 font-medium text-ink"><Check aria-hidden="true" className="mt-0.5 w-3.5 h-3.5 shrink-0 text-ink-3" />{idx === 0 ? t("agency.plan.core_tools") : t(modulesAdded(catalog.plans, idx).length ? "agency.plan.everything_in" : "agency.plan.everything_in_only", { plan: catalog.plans[idx - 1].name })}</li>
                  {modulesAdded(catalog.plans, idx).length > 0 && <li className="-mt-1 pl-5 text-[12px] leading-5 text-ink-3">{modulesAdded(catalog.plans, idx).map((m) => MODULE_LABEL[m]).join(" · ")}</li>}
                  {FEATURE_KEYS.map((k) => (
                    <li key={k} className={cn("flex gap-2", !plan.features[k] && "text-ink-4")}>
                      {plan.features[k]
                        ? <Check aria-hidden="true" className="mt-0.5 w-3.5 h-3.5 shrink-0 text-ink-3" />
                        : <Minus aria-hidden="true" className="mt-0.5 w-3.5 h-3.5 shrink-0 text-ink-4" />}
                      <span>{t(`agency.features.${k}`)}{!plan.features[k] && <span className="sr-only"> {t("agency.plan.not_included")}</span>}</span>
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
            <DialogTitle>{confirm?.quote.mode === "change" ? t("agency.confirm.title_change") : t("agency.confirm.title_subscribe")}</DialogTitle>
            <DialogDescription>{confirm?.plan.name} · {t(`agency.plan.${interval}`)}</DialogDescription>
          </DialogHeader>
          {confirm && (
            <div className="space-y-3">
              <div className="divide-y divide-line rounded-lg border border-line text-[13px]">
                {confirm.quote.lines.map((l, i) => (
                  <div key={i} className="flex justify-between gap-3 px-3 py-2"><span className="text-ink-2">{l.description}</span><span className={cn("tabular-nums", l.amount_cents < 0 ? "text-emerald-300" : "text-ink")}>{money(l.amount_cents)}</span></div>
                ))}
                {/* GST is added on top of the net amount when the platform charges GST (summary/preview `tax`). */}
                {confirm.quote.tax_minor > 0 && <div className="flex justify-between px-3 py-2 text-ink-2"><span>{t(confirm.quote.tax?.kind === "cgst_sgst" ? "agency.confirm.gst_cgst_sgst" : confirm.quote.tax?.kind === "igst" ? "agency.confirm.gst_igst" : "agency.confirm.gst", { rate: formatNumber(confirm.quote.tax?.rate) })}</span><span className="tabular-nums">{money(confirm.quote.tax_minor)}</span></div>}
                {confirm.quote.credit_cents > 0 && confirm.quote.net_cents > 0 && <div className="flex justify-between px-3 py-2 text-emerald-300"><span>{t("agency.confirm.credit_applied")}</span><span className="tabular-nums">-{money(Math.min(confirm.quote.credit_cents, confirm.quote.net_cents + (confirm.quote.tax_minor || 0)))}</span></div>}
                <div className="flex justify-between bg-surface-2 px-3 py-2 font-semibold text-ink"><span>{confirm.quote.net_cents < 0 ? t("agency.confirm.credit_to_account") : t("agency.confirm.due_today")}</span><span className="tabular-nums">{money(confirm.quote.net_cents < 0 ? -confirm.quote.net_cents : Math.max(confirm.quote.net_cents + (confirm.quote.tax_minor || 0) - (confirm.quote.credit_cents || 0), 0))}</span></div>
              </div>
              <p className="text-[12.5px] text-ink-3">{t("agency.confirm.next_renewal", { date: fmtDate(confirm.quote.period_end) })}</p>
              {confirm.quote.blocked_reason && <p role="alert" className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[12.5px] text-red-300">{confirm.quote.blocked_reason}</p>}
              {manual ? (
                <p className="text-[12.5px] text-ink-2">{t("agency.confirm.manual_note")}</p>
              ) : account.default_payment_method_id ? (
                <p className="text-[12.5px] text-ink-2">{t("agency.confirm.charged_to", { method: defaultMethod ? describePaymentMethod(defaultMethod, currency).label : rz ? t("agency.confirm.your_autopay_method") : t("agency.confirm.your_default_card") })}</p>
              ) : rz ? (
                setupUi.locked
                  ? <LockedAction lock={setupUi.locked} label={t("agency.confirm.set_up_autopay_label")} icon={Plus}>{t("agency.confirm.set_up_autopay")}</LockedAction>
                  : <Button variant="outline" size="sm" onClick={setUpFromConfirm} disabled={mandate.busy}>{mandate.busy ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : <Plus aria-hidden="true" className="w-3.5 h-3.5" />} {mandate.busy ? STAGE_LABEL[mandate.stage] : t("agency.confirm.set_up_autopay")}</Button>
              ) : (
                <Button variant="outline" size="sm" onClick={() => setAddCard(true)}><Plus aria-hidden="true" className="w-3.5 h-3.5" /> {t("agency.confirm.add_payment_method")}</Button>
              )}
              {rz && currency === "INR" && confirm.quote.net_cents + (confirm.quote.tax_minor || 0) > 1500000 && (
                <p className="text-[12.5px] text-ink-3">{t("agency.confirm.above_limit", { limit: autopayLimit })}</p>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(null)} disabled={paying}>{t("common:actions.cancel")}</Button>
            <Button onClick={doSubscribe} disabled={paying || mandate.busy || (!manual && !account.default_payment_method_id) || Boolean(confirm?.quote.blocked_reason)}>{paying && <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" />} {paying ? t("agency.confirm.processing") : manual ? t("agency.confirm.get_invoice") : t("agency.confirm.confirm_and_pay")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={cancelOpen} onOpenChange={setCancelOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{account.status === "trialing" ? t("agency.cancel.title_trial") : t("agency.cancel.title_subscription")}</DialogTitle>
            <DialogDescription>
              {account.status === "active" ? t("agency.cancel.keep_access_until", { date: fmtDate(account.current_period_end) }) : t("agency.cancel.lose_access_now")}
              {account.status === "trialing" && <> {t("agency.cancel.can_restart", { date: fmtDate(account.trial_end) })}</>}
            </DialogDescription>
          </DialogHeader>
          <div className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[12.5px] leading-5 text-red-200">
            <Trans t={t} i18nKey={manual ? "agency.cancel.data_deletion_only" : "agency.cancel.data_deletion"} values={{ price: money(account.pause_price_cents || 2700) }} components={{ b: <b className="font-semibold" /> }} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCancelOpen(false)}>{t("agency.cancel.keep_plan")}</Button>
            <Button variant="destructive" disabled={busy} onClick={() => act("cancel", account.status === "active" ? t("agency.plan.toasts.cancellation_scheduled") : t("agency.plan.toasts.canceled"))}>{busy && <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" />} {account.status === "trialing" ? t("agency.plan.cancel_trial") : t("agency.plan.cancel_subscription")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(trialSwitch)} onOpenChange={(v) => !v && !paying && setTrialSwitch(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t("agency.trial_switch.title", { plan: trialSwitch?.plan.name })}</DialogTitle>
            <DialogDescription>{t("agency.trial_switch.description")}</DialogDescription>
          </DialogHeader>
          {trialSwitch && (trialSwitch.quote.blocked_reason
            ? <p role="alert" className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[12.5px] text-red-300">{trialSwitch.quote.blocked_reason}</p>
            : (
              <ul className="list-disc space-y-1.5 pl-4 text-[12.5px] text-ink-2">
                <li>{t("agency.trial_switch.ends", { plan: trialSwitch.plan.name, date: fmtDate(trialSwitch.quote.trial_end) })}</li>
                {Date.parse(trialSwitch.quote.trial_end) < Date.parse(account.trial_end) && <li className="text-amber-200">{t("agency.trial_switch.shorter", { date: fmtDate(account.trial_end) })}</li>}
                <li>{t(`agency.trial_switch.price_${interval}`, { price: fmtMoney(trialSwitch.quote.price_minor, planCurrency, { trimZeros: true }) })}</li>
                <li>{t("agency.trial_switch.back")}</li>
              </ul>
            ))}
          <DialogFooter>
            <Button variant="outline" onClick={() => setTrialSwitch(null)} disabled={paying}>{t("common:actions.cancel")}</Button>
            <Button onClick={doTrialSwitch} disabled={paying || Boolean(trialSwitch?.quote.blocked_reason)}>{paying && <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" />} {t("agency.trial_switch.confirm", { plan: trialSwitch?.plan.name })}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={pauseOpen} onOpenChange={setPauseOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t("agency.pause.title")}</DialogTitle>
            <DialogDescription>{t("agency.pause.description", { price: money(account.pause_price_cents || 2700) })}</DialogDescription>
          </DialogHeader>
          <ul className="list-disc space-y-1.5 pl-4 text-[12.5px] text-ink-2">
            <li>{t("agency.pause.lose_access")}</li>
            <li>{t("agency.pause.workflows_draft")}</li>
            <li>{t("agency.pause.saas_cancelled")}</li>
            <li>{t("agency.pause.data_kept")}</li>
          </ul>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPauseOpen(false)}>{t("agency.pause.keep_my_plan")}</Button>
            <Button disabled={busy} onClick={() => act("pause", t("agency.plan.toasts.paused"))}>{busy && <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" />} {t("agency.pause.confirm", { price: money(account.pause_price_cents || 2700) })}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {!rz && !manual && (
        <CardDialog open={addCard} onClose={() => setAddCard(false)} testCards={catalog.test_cards}
          onSubmit={async (card) => { await bill(target, "add_card", { card, makeDefault: true }); toast.success(t("agency.plan.toasts.card_added")); await reload(); }} />
      )}
    </div>
  );
}

/** Used vs included for the limits the plan enforces. */
function PlanUsage() {
  const { t } = useTranslation("billing");
  const ent = useEntitlements();
  if (!ent.usage || ent.permissive) return null;
  const rows = [
    { key: "sub_accounts", name: t("agency.usage.sub_accounts"), used: ent.usage.sub_accounts },
    { key: "users", name: t("agency.usage.users"), used: ent.usage.users },
  ].filter((r) => Number.isFinite(r.used));
  return (
    <Section title={t("agency.usage.title")} description={t("agency.usage.description")}>
      <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
        {rows.map((r) => {
          const lim = ent.limit(r.key);
          const pct = lim === -1 ? 0 : Math.min((r.used / lim) * 100, 100);
          return (
            <div key={r.key}>
              <div className="mb-2 flex items-baseline justify-between text-[12.5px]">
                <span className="font-medium text-ink-2">{r.name}</span>
                <span className="tabular-nums text-ink-3">
                  <Trans t={t} i18nKey={lim === -1 ? "agency.usage.used_of_unlimited" : "agency.usage.used_of"} values={{ used: formatNumber(r.used), limit: formatNumber(lim) }} components={{ n: <span className="text-ink" /> }} />
                </span>
              </div>
              <Meter label={t("agency.usage.meter_label", { name: r.name })} pct={lim === -1 ? 8 : Math.max(pct, 3)} tone={lim === -1 ? "bg-primary" : undefined} />
              {lim !== -1 && r.used >= lim && <p className="mt-1.5 text-[12px] text-red-300">{t("agency.usage.limit_reached")}</p>}
            </div>
          );
        })}
      </div>
    </Section>
  );
}

/* ============================================================== add-ons tab */
export function AddonsList({ target, account, catalog, reload, provider = null, invoices = [] }) {
  const { t } = useTranslation("billing");
  const [busy, setBusy] = useState(null);
  const planCurrency = catalogCurrency(catalog, provider || { currency: account?.currency });
  const manual = provider?.name === "manual"; // no card to charge: our support team switches add-ons on
  // Enabling an add-on charges the prorated price: with Razorpay that can need Checkout or still be processing.
  const charge = useChargeAction({ target, provider, onDone: () => reload() });
  const processing = stillProcessing(charge.pendingInvoice, invoices);
  usePendingRefresh(processing, reload);
  const toggle = async (addon, enabled, button) => {
    if (busy) return;
    setBusy(addon.id);
    try {
      await charge.run(() => bill(target, "set_addon", { addonId: addon.id, enabled }), {
        success: enabled ? t("agency.addons.enabled", { name: addon.name }) : t("agency.addons.removed", { name: addon.name }),
        returnFocusTo: button,
      });
    } finally { setBusy(null); }
  };
  const canBuy = ["active", "trialing"].includes(account.status);
  return (
    <div className="flex flex-col gap-3">
      {processing && <ProcessingNotice onRefresh={reload} />}
      {!canBuy && <Notice tone="amber" icon={AlertTriangle}>{t("agency.addons.subscribe_first")}</Notice>}
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {catalog.addons.map((a) => {
          const on = account.addons.includes(a.id);
          const price = a.price_monthly * cycleMonths(account.interval);
          return (
            <div key={a.id} className={cn("flex flex-col rounded-xl border p-5", on ? "border-line-2 bg-surface-2" : "border-line bg-surface-1")}>
              <div className="flex items-start justify-between gap-2">
                <h3 className="text-[14px] font-semibold text-ink">{a.name}</h3>
                {on && <StatusBadge status="active" />}
              </div>
              <p className="mt-1 flex-1 text-[12.5px] leading-5 text-ink-3">{a.desc}</p>
              <div className="mt-4 flex items-center justify-between border-t border-line pt-4">
                <span className="text-[14px] font-semibold text-ink tabular-nums">{fmtMoney(price, planCurrency)}<span className="text-[12px] font-normal text-ink-3"> {account.interval === "yearly" ? t("agency.addons.per_yr") : account.interval === "quarterly" ? t("agency.addons.per_qtr") : t("agency.addons.per_mo")}</span></span>
                {manual ? <LockedAction lock={{ reason: t("agency.addons.ask_reason"), help: t("agency.addons.ask_help") }} label={on ? t("agency.addons.remove") : t("agency.addons.enable")} variant={on ? "outline" : "default"}>{on ? t("agency.addons.remove") : t("agency.addons.enable")}</LockedAction> : <Button size="sm" variant={on ? "outline" : "default"} disabled={!canBuy} {...busyButtonProps(busy === a.id)}
                  onClick={(e) => toggle(a, !on, e.currentTarget)}>
                  {busy === a.id && <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" />}
                  {busy === a.id && charge.paying ? STAGE_LABEL[charge.stage] : on ? t("agency.addons.remove") : t("agency.addons.enable")}
                </Button>}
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
  const { t } = useTranslation("billing");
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
      toast.success(t("agency.rebilling.saved"));
      await reload();
    }
    catch (e) { toast.error(e.message); } finally { setBusy(false); }
  };
  const m = markupAllowed ? Number(markup) || 0 : 0;
  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <StatCard label={t("agency.rebilling.stat_rebilling")} value={account.rebilling.enabled ? t("agency.rebilling.on") : t("agency.rebilling.off")} hint={account.rebilling.enabled ? t("agency.rebilling.markup_percent", { percent: formatNumber(account.rebilling.markup_percent) }) : t("agency.rebilling.agency_pays_all")} />
        <StatCard label={t("agency.rebilling.stat_earnings")} value={micros(account.earnings_micros, 2)} hint={t("agency.rebilling.earnings_hint")} />
        <StatCard label={t("agency.rebilling.stat_agency_wallet")} value={micros(account.wallet.balance_micros, 2)} hint={t("agency.rebilling.agency_wallet_hint")} />
      </div>
      <Section title={t("agency.rebilling.title")} description={t("agency.rebilling.description")} flush>
        <div className="px-5 pb-5">
          {!allowed && <Notice tone="amber" icon={AlertTriangle} className="mb-4">{t("agency.rebilling.not_in_plan")}</Notice>}
          <div className="flex items-center justify-between gap-4 border-t border-line py-4">
            <div>
              <Label htmlFor="rebilling-enabled" className="text-[13px] font-medium text-ink">{t("agency.rebilling.rebill_all")}</Label>
              <p className="mt-0.5 text-[12.5px] text-ink-3">{t("agency.rebilling.rebill_all_hint")}</p>
            </div>
            <Switch id="rebilling-enabled" checked={on} onCheckedChange={setOn} disabled={!allowed} />
          </div>
          <div className={cn("flex items-center justify-between gap-4 border-t border-line pt-4", !on && "opacity-50 pointer-events-none")}>
            <div>
              <Label htmlFor="rebilling-markup" className="text-[13px] font-medium text-ink">{t("agency.rebilling.global_markup")}</Label>
              <p className="mt-0.5 text-[12.5px] text-ink-3">{!markupAllowed && allowed ? t("agency.rebilling.at_cost_hint") : t("agency.rebilling.global_markup_hint")}</p>
            </div>
            <div className="relative w-32 shrink-0">
              <Input id="rebilling-markup" type="number" inputMode="decimal" min="0" max="1000" className="pr-7 tabular-nums" value={markupAllowed ? markup : 0} disabled={!markupAllowed} onChange={(e) => setMarkup(e.target.value)} />
              <span aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[12.5px] text-ink-3">%</span>
            </div>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead><tr><th className={TH}>{t("agency.rebilling.col_service")}</th><th className={cn(TH, "text-right")}>{t("agency.rebilling.col_base_rate")}</th><th className={cn(TH, "text-right")}>{t("agency.rebilling.col_custom_markup")}</th><th className={cn(TH, "text-right")}>{t("agency.rebilling.col_client_pays")}</th><th className={cn(TH, "text-right")}>{t("agency.rebilling.col_you_earn")}</th></tr></thead>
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
          <Button onClick={save} disabled={busy || !allowed}>{busy && <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" />} {busy ? t("common:status.saving") : t("agency.rebilling.save")}</Button>
        </div>
      </Section>
    </div>
  );
}

/* ============================================================== sandbox tab */
const SELECT_CLS = "h-9 w-full rounded-lg border border-line-2 bg-surface-1 px-3 text-[13px] text-ink transition-colors hover:border-ink-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50";

function SandboxTab({ target, account, catalog, reload }) {
  const { t } = useTranslation("billing");
  const { user } = useAuth();
  const ent = useEntitlements();
  const [subs, setSubs] = useState([]);
  const [sim, setSim] = useState({ accountId: "", category: "sms_outbound", units: 25 });
  const [busy, setBusy] = useState("");
  const events = useAsync(() => bill(target, "events"), [target.agencyId]);

  useEffect(() => {
    const agencyId = target.agencyId || user?.agencyId;
    if (!agencyId) return;
    listSubAccountDocs({ agencyId })
      .then((list) => {
        const rows = list.map((d) => ({ id: d.id, name: d.name }));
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
      <Notice tone="amber" icon={FlaskConical} title={t("agency.sandbox.title")}>
        {t("agency.sandbox.body")}
      </Notice>
      <Section title={t("agency.sandbox.time_travel")} description={t("agency.sandbox.time_travel_hint")}>
        <div className="flex flex-wrap gap-2">
          <Btn id="adv" onClick={() => run("adv", { op: "advance_cycle" }, (r) => t("agency.sandbox.renewal_result", { result: r.outcome?.result || r.outcome?.skipped || "ok" }))}>{t("agency.sandbox.advance")}</Btn>
          <Btn id="trial" disabled={account.status !== "trialing"} onClick={() => run("trial", { op: "expire_trial" }, (r) => t("agency.sandbox.trial_ended", { result: r.outcome?.result || "ok" }))}>{t("agency.sandbox.expire_trial")}</Btn>
          <Btn id="credit" onClick={() => run("credit", { op: "grant_credit", amountCents: 2000 }, t("agency.sandbox.credit_added", { amount: fmtMoney(2000, "USD", { trimZeros: true }) }))}>{t("agency.sandbox.grant_credit", { amount: fmtMoney(2000, "USD", { trimZeros: true }) })}</Btn>
        </div>
        <p className="mt-3 text-[12px] text-ink-3"><Trans t={t} i18nKey="agency.sandbox.tip" values={{ card: "4000 0000 0000 0341" }} components={{ c: <span className="font-mono text-ink-2" /> }} /></p>
      </Section>
      {ent.isPlatformAdmin && (
        <Section title={t("agency.sandbox.preview_title")} description={t("agency.sandbox.preview_hint")}>
          <div className="flex flex-wrap items-center gap-2">
            <Segmented value={ent.preview || ""} onChange={(k) => ent.setPreview(k)} items={catalog.plans.map((p) => ({ key: p.id, label: p.name }))} />
            {ent.preview && <Button size="sm" variant="ghost" onClick={() => ent.setPreview("")}>{t("agency.sandbox.exit_preview")}</Button>}
          </div>
        </Section>
      )}
      <Section title={t("agency.sandbox.simulate_title")} description={t("agency.sandbox.simulate_hint")}>
        <div className="grid items-end gap-3 sm:grid-cols-4">
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="sim-account" className="text-[12.5px] font-medium text-ink-2">{t("agency.sandbox.sub_account")}</Label>
            <select id="sim-account" value={sim.accountId} onChange={(e) => setSim({ ...sim, accountId: e.target.value })} className={SELECT_CLS}>
              {subs.length === 0 && <option value="">{t("agency.sandbox.no_sub_accounts")}</option>}
              {subs.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="sim-type" className="text-[12.5px] font-medium text-ink-2">{t("agency.sandbox.type")}</Label>
            <select id="sim-type" value={sim.category} onChange={(e) => setSim({ ...sim, category: e.target.value })} className={SELECT_CLS}>
              {Object.entries(catalog.rate_card).map(([k, r]) => <option key={k} value={k}>{r.label}</option>)}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="sim-units" className="text-[12.5px] font-medium text-ink-2">{t("agency.sandbox.units")}</Label>
            <Input id="sim-units" type="number" inputMode="numeric" min="1" className="tabular-nums" value={sim.units} onChange={(e) => setSim({ ...sim, units: e.target.value })} />
          </div>
        </div>
        <div className="mt-4"><Btn id="sim" disabled={!sim.accountId} onClick={() => run("sim", { op: "simulate_usage", ...sim }, (r) => r.skipped ? t("agency.sandbox.skipped", { reason: r.skipped }) : r.billed === false ? t("agency.sandbox.recorded_not_charged", { reason: r.reason ? String(r.reason).replace(/_/g, " ") : t("agency.sandbox.own_provider") }) : r.pay_key.startsWith("sub_") ? t("agency.sandbox.charged_sub_account", { amount: fmtMicros(r.charged_micros) }) : t("agency.sandbox.charged_agency", { amount: fmtMicros(r.charged_micros) }))}><Zap aria-hidden="true" className="w-3.5 h-3.5" /> {t("agency.sandbox.record_usage")}</Btn></div>
      </Section>
      <Section title={t("agency.sandbox.event_log")} description={t("agency.sandbox.event_log_hint")} flush actions={<Button size="sm" variant="ghost" onClick={events.reload}><RefreshCw aria-hidden="true" className="w-3.5 h-3.5" /> {t("common:actions.refresh")}</Button>}>
        {events.loading ? <SkeletonTable rows={5} cols={3} header={false} className="border-t border-line" /> : events.error ? <div className="px-5 pb-5"><ErrorBox message={events.error} onRetry={events.reload} /></div> : (
          events.data.events.length === 0 ? (
            <EmptyState compact icon={Info} title={t("agency.sandbox.no_events")} body={t("agency.sandbox.no_events_hint")} />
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
  { id: "plan", labelKey: "agency.tabs.plan" },
  { id: "payment-methods", labelKey: "agency.tabs.payment_methods" },
  { id: "history", labelKey: "agency.tabs.invoices" },
  { id: "wallet", labelKey: "agency.tabs.wallet" },
  { id: "usage", labelKey: "agency.tabs.usage" },
  { id: "addons", labelKey: "agency.tabs.addons" },
  { id: "rebilling", labelKey: "agency.tabs.rebilling" },
  { id: "details", labelKey: "agency.tabs.details" },
  { id: "sandbox", labelKey: "agency.tabs.sandbox" },
];

/** The plan screen on its way: the current plan, then the plans. */
function BillingLoading() {
  const { t } = useTranslation("billing");
  return (
    <>
      <SkeletonGroup label={t("agency.loading")} className="panel p-5">
        <Skeleton className="h-2.5 w-24 opacity-60" />
        <Skeleton className="mt-3 h-5 w-44" />
        <div className="mt-5 grid gap-x-8 gap-y-4 border-t border-line pt-4 sm:grid-cols-3">
          {[0, 1, 2].map((i) => <div key={i} className="space-y-2.5"><Skeleton className="h-2.5 w-20 opacity-60" /><Skeleton className="h-3.5 w-32" /></div>)}
        </div>
      </SkeletonGroup>
      <SkeletonCards count={4} lines={5} grid="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" label={t("agency.loading")} />
    </>
  );
}

export default function AgencyBilling({ initialTab = "plan" }) {
  const { t } = useTranslation("billing");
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
    <KitPageHeader title={t("agency.title")} description={t("agency.description")} actions={extra?.actions}>
      {extra?.tabs}
    </KitPageHeader>
  );

  if (!target.agencyId && !user?.isPlatformAdmin) return <Page>{header()}<ErrorBox message={t("agency.errors.no_agency")} /></Page>;
  if (!target.agencyId) return <Page>{header()}<ErrorBox message={t("agency.errors.pick_agency")} /></Page>;
  if (loading && !data) return <Page>{header()}<BillingLoading /></Page>;
  if (error) return <Page>{header()}<ErrorBox message={error} onRetry={reload} /></Page>;

  const { overview, cat, summary } = data;
  const account = overview.account;
  const provider = normalizeProvider(providerFrom(summary, overview), cat);
  const currency = billingCurrency({ provider, account });
  const planCurrency = catalogCurrency(cat, provider);
  const visibleTabs = TABS.filter((x) => (x.id !== "rebilling" || account.entitlements.features.rebilling) && (x.id !== "sandbox" || user?.isPlatformAdmin));
  const common = {
    target, account, methods: overview.payment_methods, catalog: cat, testCards: cat.test_cards, rateCard: cat.rate_card, reload,
    provider, currency, planCurrency, invoices: overview.invoices || [],
  };
  const activeTab = tab === "rebilling" && !account.entitlements.features.rebilling ? "plan" : tab;

  return (
    <Page>
      {header({
        actions: account.entitlements.features.saas_mode
          ? <Button variant="outline" size="sm" onClick={() => navigate("/reselling")}>{t("agency.open_saas_configurator")} <ArrowRight aria-hidden="true" className="w-3.5 h-3.5" /></Button>
          : null,
        tabs: <PageTabs items={visibleTabs.map((x) => ({ key: x.id, label: t(x.labelKey) }))} value={activeTab} onChange={setTab} />,
      })}
      <TestModeNotice provider={provider} />
      {tab === "plan" && <PlanTab {...common} onOpenInvoices={() => setTab("history")} />}
      {tab === "payment-methods" && <PaymentMethodsPanel {...common} />}
      {tab === "history" && <InvoicesPanel target={target} account={account} onChanged={reload} provider={provider} currency={currency} />}
      {tab === "wallet" && <WalletPanel {...common} isAgency walletLimits={cat.prices?.wallet || null} canChangeSpendBlock={Boolean(user?.isPlatformAdmin)} />}
      {tab === "usage" && <UsagePanel target={target} rateCard={cat.rate_card} isAgency currency={currency} rateCurrency={planCurrency} usageBilling={cat.usage_billing || null} />}
      {tab === "addons" && <AddonsList {...common} />}
      {tab === "rebilling" && account.entitlements.features.rebilling && <RebillingTab {...common} />}
      {tab === "details" && <BillingDetailsPanel target={target} account={account} reload={reload} />}
      {tab === "sandbox" && <SandboxTab {...common} />}
      <LegalLinks lead={t("agency.legal_lead")} className="border-t border-line pt-4" />
    </Page>
  );
}
