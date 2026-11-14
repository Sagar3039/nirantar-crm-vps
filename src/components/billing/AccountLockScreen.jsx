import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { AlertTriangle, PauseCircle, ShieldAlert, Clock, Mail, Phone, Loader2, LogOut, CreditCard } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/AuthContext";
import { useEntitlements } from "@/lib/EntitlementsContext";
import { agencyTarget, bill, subTarget, catalog as fetchCatalog } from "@/lib/billingApi";
import { CardDialog, fmtDate } from "./shared";

/**
 * What a locked-out user sees (GoHighLevel behaviour):
 *  - agency owner of a locked agency: why it is locked, when data gets deleted, and how to reactivate
 *  - SaaS client whose payment failed / who cancelled: admins pay right here, users contact the agency
 *  - user of a paused sub-account, or of a locked agency: "contact your agency" with its phone + email
 *  - suspended accounts: contact support
 */
const COPY = {
  setup_required: { icon: CreditCard, title: "Start your free trial", body: "Add a card to start your free trial." },
  trial_expired: { icon: Clock, title: "Your free trial has ended", body: "Choose a plan to keep using your agency and all its sub-accounts. Your data is safe." },
  payment_failed: { icon: AlertTriangle, title: "Account locked: payment failed", body: "We could not collect your subscription payment, so your agency and its sub-accounts are locked. Update your card and pay the open invoice to restore access instantly." },
  canceled: { icon: AlertTriangle, title: "Your subscription is cancelled", body: "Your agency and all its sub-accounts are locked. Reactivate any time to get everything back exactly as you left it." },
  paused: { icon: PauseCircle, title: "Your account is paused", body: "You are on the Pause plan, so nobody can use the agency or its sub-accounts. Your data is kept. Reactivate to restore access immediately." },
  suspended: { icon: ShieldAlert, title: "Account suspended", body: "This account has been suspended. Contact support to restore access." },
  platform_suspended: { icon: ShieldAlert, title: "Account suspended", body: "This agency has been suspended by the platform. Contact support to restore access." },
  agency_inactive: { icon: AlertTriangle, title: "This account is unavailable", body: "This account's subscription is inactive, so it is paused for now. Please contact your agency." },
  subaccount_paused: { icon: PauseCircle, title: "This account is paused", body: "Your agency has paused this account. Please contact your agency to restore access." },
  subaccount_deleted: { icon: AlertTriangle, title: "This account is being deleted", body: "Your agency has scheduled this account for deletion. Please contact your agency if this is a mistake." },
  saas_payment_failed: { icon: CreditCard, title: "Payment failed", body: "Your subscription payment failed, so this account is paused. Update your card to restore access instantly." },
  saas_canceled: { icon: AlertTriangle, title: "Subscription cancelled", body: "Your subscription has ended, so this account is paused." },
};

export default function AccountLockScreen({ accountId = null }) {
  const navigate = useNavigate();
  const { user, logout } = useAuth();
  const ent = useEntitlements();
  const [busy, setBusy] = useState(false);
  const [cardOpen, setCardOpen] = useState(false);
  const [testCards, setTestCards] = useState({});
  const reason = ent.lockReason || "agency_inactive";
  const copy = COPY[reason] || COPY.agency_inactive;
  const Icon = copy.icon;

  const isAgencyLock = ["trial_expired", "payment_failed", "canceled", "paused"].includes(reason);
  const ownerCanFix = isAgencyLock && Boolean(user?.isAgencyOwner || user?.isPlatformAdmin);
  const saasCanFix = reason.startsWith("saas_") && accountId && ent.canManageBilling;
  const contact = ent.agencyContact;
  const showContact = !ownerCanFix && !saasCanFix && !["suspended", "platform_suspended"].includes(reason);

  const run = async (fn, ok) => {
    setBusy(true);
    try { await fn(); toast.success(ok); ent.refresh?.(); }
    catch (e) { toast.error(e.message); }
    finally { setBusy(false); }
  };

  const reactivatePaused = () => run(() => bill(agencyTarget(user), "resume"), "Account reactivated - welcome back");
  const openCard = async () => {
    try { setTestCards((await fetchCatalog()).test_cards || {}); } catch { /* card form still works without test cards */ }
    setCardOpen(true);
  };
  const saasPay = async (card) => {
    const t = subTarget(accountId);
    await bill(t, "add_card", { card, makeDefault: true });
    try { await bill(t, "saas_reactivate"); } catch (e) { if (!/already active/i.test(e.message)) throw e; }
    toast.success("Payment succeeded - your account is active again");
    ent.refresh?.();
  };

  const calm = reason === "paused" || reason === "subaccount_paused";
  const primary = ownerCanFix && reason === "paused"
    ? <Button disabled={busy} onClick={reactivatePaused}>{busy && <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" />} Reactivate Account</Button>
    : ownerCanFix
      ? <Button onClick={() => navigate("/settings?tab=billing")}>{reason === "payment_failed" ? "Update Card and Pay" : "Reactivate Account"}</Button>
      : saasCanFix
        ? <Button disabled={busy} onClick={openCard}>{reason === "saas_canceled" ? "Reactivate Subscription" : "Update Card and Pay"}</Button>
        : null;

  return (
    <div className="flex min-h-[70vh] items-center justify-center px-5 py-10">
      <div className="w-full max-w-[440px] text-center">
        <div className="mx-auto mb-4 grid h-11 w-11 place-items-center rounded-xl border border-line bg-surface-2">
          <Icon aria-hidden="true" className={calm ? "w-5 h-5 text-ink-3" : "w-5 h-5 text-red-300"} />
        </div>
        <h1 className="text-[20px] font-semibold leading-7 tracking-[-0.02em] text-ink">{copy.title}</h1>
        <p className="mx-auto mt-2 max-w-[46ch] text-[13.5px] leading-6 text-ink-3">{copy.body}</p>

        {ent.deletionAt && (ownerCanFix || ent.agencyWide) && (
          <p className="mt-5 rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-left text-[12.5px] leading-5 text-red-200">
            All agency data will be <b className="font-semibold">permanently deleted on {fmtDate(ent.deletionAt)}</b> ({ent.deletionDaysLeft} day{ent.deletionDaysLeft === 1 ? "" : "s"} left) unless you reactivate.
          </p>
        )}

        <div className="mt-6 flex flex-col items-center gap-2">
          {primary && <div className="flex w-full justify-center [&>button]:w-full [&>button]:max-w-[280px]">{primary}</div>}
          <div className="flex flex-wrap items-center justify-center gap-1">
            {ownerCanFix && reason === "paused" && <Button variant="ghost" size="sm" onClick={() => navigate("/settings?tab=billing")}>Open Billing</Button>}
            <Button variant={primary ? "ghost" : "outline"} size="sm" onClick={() => logout?.()}><LogOut aria-hidden="true" className="w-3.5 h-3.5" /> Log Out</Button>
          </div>
        </div>

        {showContact && contact && (contact.email || contact.phone) && (
          <div className="panel mt-8 p-4 text-left">
            <p className="eyebrow mb-2.5">Contact {contact.name || "your agency"}</p>
            {contact.email && <a href={`mailto:${contact.email}`} className="flex items-center gap-2 rounded-md py-1 text-[13px] text-ink-2 transition-colors hover:text-ink"><Mail aria-hidden="true" className="w-4 h-4 text-ink-4" />{contact.email}</a>}
            {contact.phone && <a href={`tel:${contact.phone}`} className="flex items-center gap-2 rounded-md py-1 text-[13px] text-ink-2 tabular-nums transition-colors hover:text-ink"><Phone aria-hidden="true" className="w-4 h-4 text-ink-4" />{contact.phone}</a>}
          </div>
        )}
      </div>

      {saasCanFix && (
        <CardDialog open={cardOpen} onClose={() => setCardOpen(false)} onSubmit={saasPay} testCards={testCards}
          title="Update Payment Method" cta="Save Card and Pay" />
      )}
    </div>
  );
}
