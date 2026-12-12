import { useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { toast } from "sonner";
import { Check, Clock, Loader2, LogOut, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/AuthContext";
import { useEntitlements } from "@/lib/EntitlementsContext";
import { agencyTarget, bill, catalog as fetchCatalog } from "@/lib/billingApi";
import { billingCurrency, catalogCurrency, describePaymentMethod, isRazorpay, normalizeProvider, paymentSetupUi, providerFrom } from "@/lib/billingProviderModel";
import { CardDialog, fmtDate, fmtMoney } from "./shared";
import { Skeleton, SkeletonCards, SkeletonGroup } from "@/components/ui/skeleton";
import { AutoPayExplainer, LockedAction, ProcessingNotice, STAGE_LABEL, TestModeNotice, busyButtonProps, useMandateSetup } from "./razorpay";
import { Segmented, StatusPill } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import { CYCLES, SIGNUP_PLAN_KEY, bestSaving, cyclePrice, monthlyPrice } from "@/lib/planCycles";
import RequestAccessButton from "@/components/access/RequestAccessButton";
import LegalLinks from "@/components/app/LegalLinks";
import { Trans, useTranslation } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";

/**
 * GoHighLevel signup step 2: pick a plan and add a payment method to start the free trial.
 * Nothing is charged today; the chosen plan is billed automatically when the trial ends
 * unless the agency cancels first. Shown to agency owners until a payment method is on file; anyone else who lands
 * here (they cannot start the trial) is told who can and gets a one-click "Tell the agency owner".
 * Razorpay: AutoPay is set up in Razorpay Checkout (card, UPI AutoPay or netbanking eMandate), then the trial starts
 * with that method. Stripe / mock: the card form, as before.
 */
export default function StartTrialScreen() {
  const { t } = useTranslation("billing");
  const { user, logout } = useAuth();
  const { accountId = null } = useParams();
  const ent = useEntitlements();
  const [cat, setCat] = useState(null);
  const [planId, setPlanId] = useState(() => { try { return localStorage.getItem(SIGNUP_PLAN_KEY); } catch { return null; } }); // chosen on the website: /signup?plan=
  const [interval, setInterval_] = useState("yearly");
  const [cardOpen, setCardOpen] = useState(false);
  const canStart = Boolean(user?.isAgencyOwner || user?.isPlatformAdmin);

  const [founding, setFounding] = useState(null);
  const [joining, setJoining] = useState(false);
  const [summary, setSummary] = useState(null);
  const [savedMethodId, setSavedMethodId] = useState(null); // AutoPay set up here; a retry of start_trial reuses it
  const [starting, setStarting] = useState(false);
  const [autopayPending, setAutopayPending] = useState(false);
  const startRef = useRef(null);
  const target = useMemo(() => agencyTarget(user), [user?.agencyId]);
  useEffect(() => {
    if (!canStart) return;
    fetchCatalog().then(setCat).catch((e) => toast.error(e.message));
    bill(agencyTarget(user), "founding_offer").then(setFounding).catch(() => setFounding(null));
    bill(agencyTarget(user), "summary").then(setSummary).catch(() => setSummary(null));
  }, [canStart, user]);
  const provider = normalizeProvider(providerFrom(summary), cat);
  const currency = billingCurrency({ provider, account: summary?.account });
  const mandate = useMandateSetup({ target, provider, currency });
  if (!canStart) {
    return (
      <div className="flex min-h-[70vh] items-center justify-center px-5 py-10">
        <div className="w-full max-w-[440px] text-center">
          <div className="mx-auto mb-4 grid h-11 w-11 place-items-center rounded-xl border border-line bg-surface-2">
            <Clock aria-hidden="true" className="h-5 w-5 text-ink-3" />
          </div>
          <h1 className="text-[20px] font-semibold leading-7 tracking-[-0.02em] text-ink">{t("trial.waiting.title")}</h1>
          <p className="mx-auto mt-2 max-w-[46ch] text-[13.5px] leading-6 text-ink-3">
            {t("trial.waiting.body")}
          </p>
          <div className="mt-6 flex flex-col items-center gap-2">
            <RequestAccessButton accountId={accountId} kind="plan" requestKey="billing:start_trial" label={t("trial.waiting.request_label")} className="w-full max-w-[280px]">
              {t("trial.waiting.tell_owner")}
            </RequestAccessButton>
            <Button variant="ghost" size="sm" onClick={() => logout?.()}><LogOut aria-hidden="true" className="w-3.5 h-3.5" /> {t("trial.log_out")}</Button>
          </div>
        </div>
      </div>
    );
  }
  if (!cat) {
    return (
      <div className="flex min-h-[80vh] flex-col items-center justify-center px-5 py-10">
        <div className="w-full max-w-[1080px]">
          <SkeletonGroup label={t("trial.loading")} className="mx-auto flex w-full max-w-[480px] flex-col items-center gap-3">
            <Skeleton className="h-6 w-64 max-w-full" />
            <Skeleton className="h-3 w-full opacity-60" />
            <Skeleton className="mt-3 h-8 w-56 rounded-lg" />
          </SkeletonGroup>
          <SkeletonCards count={4} lines={5} grid="mt-12 grid gap-3 sm:grid-cols-2 lg:grid-cols-4" label={t("trial.loading")} />
        </div>
      </div>
    );
  }

  const plan = cat.plans.find((p) => p.id === (planId || cat.trial_offer?.plan_id)) || cat.plans.find((p) => p.id === "team") || cat.plans[0];
  const price = cyclePrice(plan, interval);
  const offer = cat.trial_offer?.plan_id === plan.id ? cat.trial_offer : null;
  const trialDays = offer?.trial_days || cat.trial_days || 14;
  const firstCharge = new Date(Date.now() + trialDays * 86400000).toISOString();

  const rz = isRazorpay(provider);
  const noCard = provider?.name === "manual"; // invoices are paid by bank transfer: nothing to set up now
  const setupUi = paymentSetupUi(provider);
  const planCurrency = catalogCurrency(cat, provider);
  const busy = starting || mandate.busy;
  // An AutoPay already on file (set up earlier, or here on a previous attempt) is used as is: no second mandate.
  const existingMethodId = savedMethodId || summary?.account?.default_payment_method_id || null;

  const start = async (card) => {
    await bill(agencyTarget(user), "start_trial", { planId: plan.id, interval, card });
    toast.success(t("trial.started", { days: trialDays }));
    ent.refresh?.();
  };

  /** Razorpay: set up AutoPay in Checkout (unless one is on file), then start the trial with it. */
  const startWithAutoPay = async () => {
    if (busy) return;
    let methodId = existingMethodId;
    if (!methodId) {
      const r = await mandate.setUp({ returnFocusTo: startRef.current });
      if (r.kind === "pending") {
        // Paid in Razorpay but not confirmed yet: never ask for a second mandate; the next click starts the trial.
        setSavedMethodId("on_file");
        setAutopayPending(true);
      }
      if (!r.ok) return; // closed, failed or still confirming: the toast said so; nothing was started
      methodId = r.paymentMethod?.id || null;
      setSavedMethodId(methodId || "on_file");
      if (r.paymentMethod?.status && describePaymentMethod(r.paymentMethod, currency).status === "pending") {
        setAutopayPending(true);
        return; // the bank is still confirming AutoPay; start the trial once it has
      }
    }
    setAutopayPending(false);
    setStarting(true);
    try {
      await bill(target, "start_trial", { planId: plan.id, interval, paymentMethodId: methodId && methodId !== "on_file" ? methodId : undefined });
      toast.success(t("trial.started", { days: trialDays }));
      ent.refresh?.();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setStarting(false);
    }
  };

  const startNoCard = async () => {
    if (starting) return;
    setStarting(true);
    try { await start(); } catch (e) { toast.error(e.message); } finally { setStarting(false); }
  };

  const joinFounding = async () => {
    setJoining(true);
    try {
      await bill(agencyTarget(user), "start_trial", { planId: plan.id, interval, founding: true });
      toast.success(t("trial.founding.welcome"));
      ent.refresh?.();
    } catch (e) { toast.error(e.message); } finally { setJoining(false); }
  };
  const showFounding = founding?.enabled && founding.left > 0;

  return (
    <div className="flex min-h-[80vh] flex-col items-center justify-center px-5 py-10">
      <div className="w-full max-w-[1080px]">
        {showFounding && (
          <div className="panel mb-8 flex flex-col items-start justify-between gap-4 border-primary/40 p-5 sm:flex-row sm:items-center">
            <div className="text-[13px] text-ink-2">
              <p className="text-[15px] font-semibold text-ink">{founding.days / 365 >= 1 ? t("trial.founding.title_year") : t("trial.founding.title_days", { count: founding.days, n: formatNumber(founding.days) })}</p>
              <p className="mt-1 text-[12.5px] text-ink-3">
                <Trans t={t} i18nKey="trial.founding.body" values={{ left: formatNumber(founding.left), seats: formatNumber(founding.seats), plan: plan.name }} components={{ n: <span className="tabular-nums text-ink" /> }} />
              </p>
            </div>
            <Button className="shrink-0" disabled={joining} onClick={joinFounding}>{joining ? t("trial.starting") : t("trial.founding.claim")}</Button>
          </div>
        )}
        <div className="mx-auto max-w-[480px] text-center">
          <h1 className="text-[22px] font-semibold leading-7 tracking-[-0.02em] text-ink">{t("trial.title", { days: trialDays })}</h1>
          <p className="mt-2 text-[13.5px] leading-6 text-ink-3">
            {rz
              ? t("trial.intro_autopay", { date: fmtDate(firstCharge) })
              : t(noCard ? "trial.intro_no_card" : "trial.intro_card", { zero: fmtMoney(0, planCurrency, { trimZeros: true }), date: fmtDate(firstCharge) })}
          </p>
          <div className="mt-5 flex justify-center">
            <Segmented
              value={interval}
              onChange={setInterval_}
              items={CYCLES.map((c) => ({ key: c, label: t(`agency.plan.${c}`) }))}
            />
          </div>
          <p className="mt-2 min-h-5 text-[12.5px] text-emerald-300" aria-live="polite">{bestSaving(cat.plans, interval) > 0 ? t("agency.plan.save_up_to", { percent: formatNumber(bestSaving(cat.plans, interval)) }) : ""}</p>
        </div>

        <TestModeNotice provider={provider} className="mt-6" />

        <div role="radiogroup" aria-label={t("trial.plan")} className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {cat.plans.map((p) => {
            const selected = p.id === plan.id;
            return (
              <button key={p.id} type="button" role="radio" aria-checked={selected} onClick={() => setPlanId(p.id)}
                className={cn(
                  "flex flex-col rounded-xl border p-5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
                  selected ? "border-primary/60 bg-surface-2" : "border-line bg-surface-1 hover:border-line-2 hover:bg-surface-2"
                )}>
                <span className="flex items-center justify-between gap-2">
                  <span className="text-[15px] font-semibold text-ink">{p.name}</span>
                  {p.id === "team" && <StatusPill tone="neutral" dot={false}>{t("agency.plan.most_popular")}</StatusPill>}
                </span>
                <span className="mt-1 min-h-10 text-[12.5px] text-ink-3">{p.tagline}</span>
                <span className="mt-4 flex items-baseline gap-1">
                  <span className="text-[26px] font-semibold leading-8 tracking-[-0.02em] text-ink tabular-nums">{fmtMoney(monthlyPrice(p, interval), planCurrency, { trimZeros: true })}</span>
                  <span className="text-[12.5px] text-ink-3">{t("agency.plan.per_month")}</span>
                </span>
                <span className="mt-1 min-h-5 text-[12px] text-ink-3 tabular-nums">{t(`agency.plan.billed_${interval}`, { price: fmtMoney(cyclePrice(p, interval), planCurrency, { trimZeros: true }) })}</span>
                {cat.trial_offer?.plan_id === p.id && <span className="mt-1 text-[12px] font-medium text-emerald-300">{t("trial.offer", { days: formatNumber(cat.trial_offer.trial_days) })}</span>}
                <span className="mt-4 flex flex-col gap-1.5 border-t border-line pt-4 text-[12.5px] text-ink-2">
                  <span className="flex items-center gap-2"><Check aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />{p.limits.sub_accounts === -1 ? t("agency.limits.sub_accounts_unlimited") : t("trial.up_to_sub_accounts", { count: p.limits.sub_accounts, n: formatNumber(p.limits.sub_accounts) })}</span>
                  <span className="flex items-center gap-2"><Check aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />{t("agency.limits.users_unlimited")}</span>
                  <span className="flex items-center gap-2"><Check aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />{p.limits.contacts === -1 ? t("agency.limits.contacts_unlimited") : t("agency.limits.contacts_per_sub", { n: formatNumber(p.limits.contacts) })}</span>
                </span>
              </button>
            );
          })}
        </div>

        {/* Stays on screen while the packages scroll: on a phone the button would otherwise be two screens down. */}
        <div className="panel sticky bottom-3 z-10 mt-6 flex flex-col items-start justify-between gap-3 p-4 shadow-[0_-8px_32px_rgba(0,0,0,0.35)] sm:flex-row sm:items-center sm:gap-4 sm:p-5">
          <div className="text-[13px] text-ink-2">
            <p><span className="font-semibold text-ink">{plan.name}</span> · <span className="tabular-nums">{t(`agency.plan.billed_${interval}`, { price: fmtMoney(price, planCurrency) })}</span></p>
            <p className="mt-0.5 text-[12.5px] text-ink-3"><Trans t={t} i18nKey={rz ? "trial.due_today_plan" : noCard ? "trial.due_today_no_card" : "trial.due_today"} values={{ amount: fmtMoney(0, planCurrency), date: fmtDate(firstCharge) }} components={{ n: <span className="text-ink tabular-nums" /> }} /></p>
          </div>
          <div className="flex w-full shrink-0 items-center gap-2 max-sm:[&>*:last-child]:flex-1 sm:w-auto">
            <Button variant="ghost" className="max-sm:hidden" onClick={() => logout?.()}><LogOut aria-hidden="true" className="w-4 h-4" /> {t("trial.log_out")}</Button>
            {noCard ? (
              <Button onClick={startNoCard} {...busyButtonProps(starting)}>{starting ? t("trial.starting") : t("trial.start_free_trial")}</Button>
            ) : !rz ? (
              <Button onClick={() => setCardOpen(true)}>{t("trial.add_card_and_start")}</Button>
            ) : setupUi.locked && !existingMethodId ? (
              <LockedAction lock={setupUi.locked} label={t("razorpay.set_up_autopay_label")} variant="default" size="default">{t("trial.autopay_and_start")}</LockedAction>
            ) : (
              <Button ref={startRef} onClick={startWithAutoPay} {...busyButtonProps(busy)}>
                {busy && <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" />}
                {mandate.busy ? STAGE_LABEL[mandate.stage] : starting ? t("trial.starting") : existingMethodId ? t("trial.start_free_trial") : t("trial.autopay_and_start")}
              </Button>
            )}
          </div>
        </div>
        {rz ? (
          <div className="mt-3 flex flex-col gap-3">
            {autopayPending && (
              <ProcessingNotice>
                {t("trial.autopay_pending")}
              </ProcessingNotice>
            )}
            <p className="flex items-center justify-center gap-1.5 text-[12px] text-ink-3"><ShieldCheck aria-hidden="true" className="w-3.5 h-3.5" /> {t("trial.razorpay_opens")}</p>
            <AutoPayExplainer />
          </div>
        ) : noCard ? null : (
          <p className="mt-3 flex items-center justify-center gap-1.5 text-[12px] text-ink-3"><ShieldCheck aria-hidden="true" className="w-3.5 h-3.5" /> {t("trial.card_verified")}</p>
        )}
      </div>
      <LegalLinks lead={t("trial.legal_lead")} className="mt-4 text-center" />

      {!rz && !noCard && (
        <CardDialog open={cardOpen} onClose={() => setCardOpen(false)} onSubmit={start} testCards={cat.test_cards}
          title={t("trial.title", { days: trialDays })} cta={t("trial.start_free_trial")} />
      )}
    </div>
  );
}
