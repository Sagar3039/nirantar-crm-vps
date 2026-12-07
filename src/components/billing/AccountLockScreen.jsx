import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { AlertTriangle, PauseCircle, ShieldAlert, Clock, Mail, Phone, Loader2, LogOut, CreditCard } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/AuthContext";
import { useEntitlements } from "@/lib/EntitlementsContext";
import { agencyTarget, bill, subTarget, catalog as fetchCatalog } from "@/lib/billingApi";
import { chargeOutcome, isRazorpay, normalizeProvider, providerFrom } from "@/lib/billingProviderModel";
import { CardDialog, fmtDate } from "./shared";
import { ProcessingNotice, STAGE_LABEL, busyButtonProps, useChargeAction, useMandateSetup, usePayInvoice, usePendingRefresh } from "./razorpay";
import RequestAccessButton from "@/components/access/RequestAccessButton";
import WorkspaceDeletionSection from "@/components/settings/WorkspaceDeletionSection";
import ExportDataSection from "@/components/settings/ExportDataSection";
import { Trans, useTranslation } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";

/**
 * What a locked-out user sees (GoHighLevel behaviour):
 *  - agency owner of a locked agency: why it is locked, when data gets deleted, and how to reactivate
 *  - SaaS client whose payment failed / who cancelled: admins pay right here, users contact the agency
 *  - user of a paused sub-account, or of a locked agency: a one-click "Tell my agency" request plus the agency's
 *    phone + email
 *  - suspended accounts: contact support
 */
/** Icon per lock reason; the words are lock.copy.<reason>.title / .body. */
const COPY_ICON = {
  setup_required: CreditCard, trial_expired: Clock, payment_failed: AlertTriangle, canceled: AlertTriangle, paused: PauseCircle,
  suspended: ShieldAlert, platform_suspended: ShieldAlert, agency_inactive: AlertTriangle, subaccount_paused: PauseCircle,
  subaccount_deleted: AlertTriangle, saas_payment_failed: CreditCard, saas_canceled: AlertTriangle,
};

/**
 * For people who cannot fix the lock themselves: one click tells whoever can (kind "plan" goes to the agency owner,
 * see src/lib/accessRequests.js). Suspensions are handled by support, so they get no request.
 */
/** labelKey / ctaKey: lock.ask.<key>. */
const AGENCY_ASK = { key: "billing:reactivate", labelKey: "reactivate", ctaKey: "tell_agency" };
const ASK = {
  agency_inactive: AGENCY_ASK,
  trial_expired: { ...AGENCY_ASK, ctaKey: "tell_owner" },
  payment_failed: { ...AGENCY_ASK, ctaKey: "tell_owner" },
  canceled: { ...AGENCY_ASK, ctaKey: "tell_owner" },
  paused: { ...AGENCY_ASK, ctaKey: "tell_owner" },
  saas_payment_failed: { ...AGENCY_ASK, labelKey: "update_card_reactivate" },
  saas_canceled: AGENCY_ASK,
  subaccount_paused: { key: "billing:resume_account", labelKey: "resume_account", ctaKey: "ask_resume" },
  subaccount_deleted: { key: "billing:keep_account", labelKey: "keep_account", ctaKey: "ask_keep" },
};

export default function AccountLockScreen({ accountId = null }) {
  const { t } = useTranslation("billing");
  const navigate = useNavigate();
  const { user, logout } = useAuth();
  const ent = useEntitlements();
  const [busy, setBusy] = useState(false);
  const [cardOpen, setCardOpen] = useState(false);
  const [testCards, setTestCards] = useState({});
  const reason = ent.lockReason || "agency_inactive";
  const copyKey = COPY_ICON[reason] ? reason : "agency_inactive";
  const Icon = COPY_ICON[copyKey];

  const isAgencyLock = ["trial_expired", "payment_failed", "canceled", "paused"].includes(reason);
  const ownerCanFix = isAgencyLock && Boolean(user?.isAgencyOwner || user?.isPlatformAdmin);
  const saasCanFix = reason.startsWith("saas_") && accountId && ent.canManageBilling;
  const contact = ent.agencyContact;
  const showContact = !ownerCanFix && !saasCanFix && !["suspended", "platform_suspended"].includes(reason);
  const ask = showContact && !(user?.isAgencyOwner || user?.isPlatformAdmin) ? ASK[reason] || null : null;
  const subBilling = accountId ? `/account/${accountId}/settings-account?tab=billing` : null;
  // can_manage_billing is true for the admins of this account (the server checks again before any undo or export).
  const deletionAdmin = reason === "subaccount_deleted" && Boolean(accountId) && ent.canManageBilling;

  // Reactivating a paused agency bills the plan: with Razorpay that can need Checkout or still be processing.
  const agencyT = useMemo(() => agencyTarget(user), [user?.agencyId, user?.agency_id]);
  const resume = useChargeAction({ target: agencyT, provider: null, onDone: () => ent.refresh?.() });
  const reactivateRef = useRef(null);
  usePendingRefresh(Boolean(resume.pendingInvoice), () => ent.refresh?.());
  const reactivatePaused = async () => {
    setBusy(true);
    try {
      await resume.run(() => bill(agencyT, "resume"), { success: t("lock.toasts.reactivated"), returnFocusTo: reactivateRef.current });
    } finally { setBusy(false); }
  };
  const openCard = async () => {
    try { setTestCards((await fetchCatalog()).test_cards || {}); } catch { /* card form still works without test cards */ }
    setCardOpen(true);
  };
  const saasPay = async (card) => {
    const st = subTarget(accountId);
    await bill(st, "add_card", { card, makeDefault: true });
    try { await bill(st, "saas_reactivate"); } catch (e) { if (!/already active/i.test(e.message)) throw e; }
    toast.success(t("lock.toasts.paid_active"));
    ent.refresh?.();
  };

  // SaaS client on a Razorpay account: AutoPay in Razorpay Checkout instead of the card form.
  const subT = useMemo(() => (accountId ? subTarget(accountId) : null), [accountId]);
  const [saasSummary, setSaasSummary] = useState(null);
  useEffect(() => {
    if (!saasCanFix || !subT) return undefined;
    let on = true;
    bill(subT, "summary").then((r) => on && setSaasSummary(r)).catch(() => {});
    return () => { on = false; };
  }, [saasCanFix, subT]);
  const saasProvider = normalizeProvider(providerFrom(saasSummary));
  const rzFix = saasCanFix && isRazorpay(saasProvider);
  const fixRef = useRef(null);
  const mandate = useMandateSetup({ target: subT, provider: saasProvider, currency: saasProvider.currency });
  const payInv = usePayInvoice({ target: subT, provider: saasProvider, onDone: () => ent.refresh?.() });
  const rzBusy = busy || mandate.busy || payInv.busy;
  const saasPayRazorpay = async () => {
    // A failed payment means a new AutoPay; a cancelled subscription with AutoPay on file just reactivates.
    if (reason !== "saas_canceled" || !saasSummary?.account?.default_payment_method_id) {
      const r = await mandate.setUp({ returnFocusTo: fixRef.current });
      if (!r.ok) return;
    }
    setBusy(true);
    try {
      const res = await bill(subT, "saas_reactivate");
      const out = chargeOutcome(res);
      if (out.kind === "succeeded") toast.success(t("lock.toasts.paid_active"));
      else if (out.kind === "failed") toast.error(out.message);
      else if (out.kind === "requires_action" && res?.invoice?.id) await payInv.pay(res.invoice, { returnFocusTo: fixRef.current });
      else toast(out.message || t("razorpay.pending"));
    } catch (e) {
      if (/already active/i.test(e.message)) toast.success(t("lock.toasts.active_again"));
      else toast.error(e.message);
    } finally {
      setBusy(false);
      ent.refresh?.();
    }
  };

  const calm = reason === "paused" || reason === "subaccount_paused";
  const primary = ownerCanFix && reason === "paused"
    ? (
      <Button ref={reactivateRef} {...busyButtonProps(busy)} onClick={() => { if (!busy) reactivatePaused(); }}>
        {busy && <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" />} {resume.paying ? STAGE_LABEL[resume.stage] : t("lock.reactivate_account")}
      </Button>
    )
    : ownerCanFix
      ? <Button onClick={() => navigate("/settings?tab=billing")}>{reason === "payment_failed" ? t("lock.update_card_and_pay") : t("lock.reactivate_account")}</Button>
      : rzFix
        ? (
          <Button ref={fixRef} {...busyButtonProps(rzBusy)} onClick={() => { if (!rzBusy) saasPayRazorpay(); }}>
            {rzBusy && <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" />}
            {mandate.busy ? STAGE_LABEL[mandate.stage] : payInv.busy ? STAGE_LABEL[payInv.stage] : reason === "saas_canceled" ? t("lock.reactivate_subscription") : t("lock.autopay_and_pay")}
          </Button>
        )
      : saasCanFix
        ? <Button disabled={busy} onClick={openCard}>{reason === "saas_canceled" ? t("lock.reactivate_subscription") : t("lock.update_card_and_pay")}</Button>
        : ask
          ? <RequestAccessButton accountId={accountId} kind="plan" requestKey={ask.key} label={t(`lock.ask.${ask.labelKey}`)}>{t(`lock.ask.${ask.ctaKey}`)}</RequestAccessButton>
          : null;

  return (
    <div className="flex min-h-[70vh] items-center justify-center px-5 py-10">
      <div className="w-full max-w-[440px] text-center">
        <div className="mx-auto mb-4 grid h-11 w-11 place-items-center rounded-xl border border-line bg-surface-2">
          <Icon aria-hidden="true" className={calm ? "w-5 h-5 text-ink-3" : "w-5 h-5 text-red-300"} />
        </div>
        <h1 className="text-[20px] font-semibold leading-7 tracking-[-0.02em] text-ink">{t(`lock.copy.${copyKey}.title`)}</h1>
        <p className="mx-auto mt-2 max-w-[46ch] text-[13.5px] leading-6 text-ink-3">{t(`lock.copy.${copyKey}.body`)}</p>
        {resume.pendingInvoice && <ProcessingNotice className="mt-5 text-left" onRefresh={() => ent.refresh?.()} />}

        {deletionAdmin && (
          <div className="mt-5 space-y-4 text-left">
            <WorkspaceDeletionSection compact accountId={accountId} onChanged={() => ent.refresh?.()} />
            <div className="panel p-4">
              <p className="mb-2 text-[13px] font-semibold text-ink">{t("lock.export_all")}</p>
              <ExportDataSection compact accountId={accountId} />
            </div>
          </div>
        )}

        {ent.deletionAt && (ownerCanFix || ent.agencyWide) && (
          <p className="mt-5 rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-left text-[12.5px] leading-5 text-red-200">
            <Trans t={t} i18nKey="lock.deletion" values={{ date: fmtDate(ent.deletionAt), count: ent.deletionDaysLeft, n: formatNumber(ent.deletionDaysLeft) }} components={{ b: <b className="font-semibold" /> }} />
          </p>
        )}

        <div className="mt-6 flex flex-col items-center gap-2">
          {primary && <div className="flex w-full justify-center [&>button]:w-full [&>button]:max-w-[280px]">{primary}</div>}
          {ask && <p className="text-[12px] leading-5 text-ink-4">{t("lock.ask_note", { name: contact?.name || t("lock.your_agency") })}</p>}
          <div className="flex flex-wrap items-center justify-center gap-1">
            {ownerCanFix && reason === "paused" && <Button variant="ghost" size="sm" onClick={() => navigate("/settings?tab=billing")}>{t("lock.open_billing")}</Button>}
            {saasCanFix && subBilling && <Button variant="ghost" size="sm" onClick={() => navigate(subBilling)}>{t("lock.open_billing")}</Button>}
            <Button variant={primary ? "ghost" : "outline"} size="sm" onClick={() => logout?.()}><LogOut aria-hidden="true" className="w-3.5 h-3.5" /> {t("trial.log_out")}</Button>
          </div>
        </div>

        {showContact && contact && (contact.email || contact.phone) && (
          <div className="panel mt-8 p-4 text-left">
            <p className="eyebrow mb-2.5">{t("lock.contact", { name: contact.name || t("lock.your_agency") })}</p>
            {contact.email && <a href={`mailto:${contact.email}`} className="flex items-center gap-2 rounded-md py-1 text-[13px] text-ink-2 transition-colors hover:text-ink"><Mail aria-hidden="true" className="w-4 h-4 text-ink-4" />{contact.email}</a>}
            {contact.phone && <a href={`tel:${contact.phone}`} className="flex items-center gap-2 rounded-md py-1 text-[13px] text-ink-2 tabular-nums transition-colors hover:text-ink"><Phone aria-hidden="true" className="w-4 h-4 text-ink-4" />{contact.phone}</a>}
          </div>
        )}
      </div>

      {saasCanFix && !rzFix && (
        <CardDialog open={cardOpen} onClose={() => setCardOpen(false)} onSubmit={saasPay} testCards={testCards}
          title={t("lock.update_method")} cta={t("lock.save_card_and_pay")} />
      )}
    </div>
  );
}
