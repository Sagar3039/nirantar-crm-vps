import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { collection, getDocs, query, where } from "firebase/firestore";
import { toast } from "sonner";
import { Check, X, Loader2, AlertTriangle, Sparkles, Zap, FlaskConical, Info, Crown } from "lucide-react";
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
import { PaymentMethodsPanel, InvoicesPanel, WalletPanel, UsagePanel, BillingDetailsPanel } from "./panels";
import {
  PageHeader, Panel, Loading, ErrorBox, StatusBadge, Stat, SubTabs, CardDialog, useAsync,
  fmtUsd, fmtMicros, fmtDate,
} from "./shared";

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
function PlanTab({ target, account, methods, catalog, reload }) {
  const [interval, setInterval_] = useState(account.interval || "monthly");
  const [confirm, setConfirm] = useState(null); // { plan, quote }
  const [quoting, setQuoting] = useState(null);
  const [paying, setPaying] = useState(false);
  const [addCard, setAddCard] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const live = account.status === "active";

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
      await bill(target, "subscribe", { planId: confirm.plan.id, interval });
      toast.success(live ? `Switched to ${confirm.plan.name}` : `Subscribed to ${confirm.plan.name}`);
      setConfirm(null);
      await reload();
    } catch (e) { toast.error(e.message); } finally { setPaying(false); }
  };

  const act = async (action, ok, data) => {
    setBusy(true);
    try { await bill(target, action, data); toast.success(ok); setCancelOpen(false); await reload(); }
    catch (e) { toast.error(e.message); } finally { setBusy(false); }
  };

  const trialLeft = account.entitlements.trial_days_left;
  const price = account.price_cents + account.addons_cents;

  return (
    <div className="space-y-5">
      {account.status === "past_due" && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <div className="flex-1 text-sm text-amber-900">
            <p className="font-bold">Your last payment failed</p>
            <p className="text-xs mt-0.5">{account.last_failure?.message || "We could not charge your card."} We will retry {account.next_retry_at ? `on ${fmtDate(account.next_retry_at)}` : "soon"} (attempt {account.attempt_count} of 3). Update your card or retry now to avoid losing access.</p>
          </div>
          <Button size="sm" onClick={() => act("retry_payment", "Payment succeeded")} disabled={busy} className="bg-amber-600 hover:bg-amber-700">Retry payment</Button>
        </div>
      )}
      {["unpaid", "canceled", "trial_expired"].includes(account.status) && (
        <div className="bg-red-50 border border-red-200 rounded-xl p-4 flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
          <div className="flex-1 text-sm text-red-900">
            <p className="font-bold">{account.status === "trial_expired" ? "Your free trial has ended" : account.status === "canceled" ? "Your subscription is canceled" : "Your subscription is unpaid"}</p>
            <p className="text-xs mt-0.5">Your data is safe, but sending and creating new sub-accounts are paused. Choose a plan below to reactivate.</p>
          </div>
        </div>
      )}

      <Panel>
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-bold text-slate-900">{account.plan_name ? `${account.plan_name} plan` : "No active plan"}</h2>
              <StatusBadge status={account.status} />
            </div>
            {account.status === "trialing" && <p className="text-sm text-slate-600 mt-1">Free trial · <b>{trialLeft} day{trialLeft === 1 ? "" : "s"}</b> left (ends {fmtDate(account.trial_end)})</p>}
            {account.status === "active" && (
              <p className="text-sm text-slate-600 mt-1">
                {fmtUsd(price)} / {account.interval === "yearly" ? "year" : "month"}
                {account.addons.length > 0 && <span className="text-slate-400"> (incl. {account.addons.length} add-on{account.addons.length > 1 ? "s" : ""})</span>}
                {" · "}{account.cancel_at_period_end ? <b className="text-red-600">Cancels on {fmtDate(account.current_period_end)}</b> : <>renews {fmtDate(account.current_period_end)}</>}
              </p>
            )}
            {account.credit_cents > 0 && <p className="text-xs text-emerald-700 mt-1">Account credit {fmtUsd(account.credit_cents)} will be applied to your next invoice.</p>}
          </div>
          <div className="flex gap-2">
            {account.cancel_at_period_end && <Button size="sm" variant="outline" disabled={busy} onClick={() => act("resume", "Subscription resumed")}>Resume subscription</Button>}
            {["active", "trialing", "past_due"].includes(account.status) && !account.cancel_at_period_end && (
              <Button size="sm" variant="outline" className="text-red-600 border-red-200 hover:bg-red-50" onClick={() => setCancelOpen(true)}>Cancel {account.status === "trialing" ? "trial" : "subscription"}</Button>
            )}
          </div>
        </div>
      </Panel>

      <PlanUsage />

      <div>
        <div className="flex items-center justify-between mb-3 flex-wrap gap-2">
          <h3 className="text-sm font-bold text-slate-900">{live ? "Change plan" : "Choose a plan"}</h3>
          <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5">
            {["monthly", "yearly"].map((i) => (
              <button key={i} onClick={() => setInterval_(i)} className={`px-3 py-1 text-xs font-semibold rounded-md capitalize ${interval === i ? "bg-[#154D36] text-white" : "text-slate-600"}`}>
                {i}{i === "yearly" && <span className="ml-1 text-[10px] opacity-90">save {catalog.yearly_discount_months} mo</span>}
              </button>
            ))}
          </div>
        </div>
        <div className="grid lg:grid-cols-3 gap-4">
          {catalog.plans.map((plan, idx) => {
            const current = ["active", "past_due"].includes(account.status) && account.plan_id === plan.id && account.interval === interval;
            const p = interval === "yearly" ? plan.price_yearly : plan.price_monthly;
            const popular = plan.id === "unlimited";
            return (
              <div key={plan.id} className={`relative bg-white rounded-xl border p-5 flex flex-col ${current ? "border-[#154D36] ring-1 ring-[#154D36]" : popular ? "border-emerald-300" : "border-slate-200"}`}>
                {popular && <span className="absolute -top-2.5 left-4 text-[10px] font-bold bg-[#154D36] text-white rounded-full px-2.5 py-0.5 flex items-center gap-1"><Sparkles className="w-3 h-3" /> MOST POPULAR</span>}
                <h4 className="text-base font-bold text-slate-900 flex items-center gap-1.5">{plan.id === "agency_pro" && <Crown className="w-4 h-4 text-amber-500" />}{plan.name}</h4>
                <p className="text-xs text-slate-500 mt-0.5 min-h-8">{plan.tagline}</p>
                <p className="mt-3"><span className="text-3xl font-bold text-slate-900">{fmtUsd(p).replace(".00", "")}</span><span className="text-xs text-slate-500"> / {interval === "yearly" ? "year" : "month"}</span></p>
                <ul className="mt-4 space-y-1.5 text-xs text-slate-700 flex-1">
                  <li className="flex gap-2"><Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />{LIMIT_LABEL(plan.limits.sub_accounts, plan.limits.sub_accounts === 1 ? "sub-account" : "sub-accounts")}</li>
                  <li className="flex gap-2"><Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />{LIMIT_LABEL(plan.limits.users, "team users")}</li>
                  <li className="flex gap-2"><Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />{LIMIT_LABEL(plan.limits.contacts, "contacts")}</li>
                  <li className="flex gap-2 font-semibold text-slate-800"><Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />{idx === 0 ? "Core CRM tools:" : `Everything in ${catalog.plans[idx - 1].name}, plus:`}</li>
                  <li className="pl-5 text-[11px] text-slate-500 leading-snug -mt-1">{modulesAdded(catalog.plans, idx).map((m) => MODULE_LABEL[m]).join(" · ") || "-"}</li>
                  {Object.entries(FEATURE_LABELS).map(([k, label]) => (
                    <li key={k} className={`flex gap-2 ${plan.features[k] ? "" : "text-slate-400"}`}>
                      {plan.features[k] ? <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" /> : <X className="w-3.5 h-3.5 shrink-0" />}{label}
                    </li>
                  ))}
                </ul>
                <Button className={`mt-4 w-full ${current ? "" : "bg-[#154D36] hover:bg-[#0f3a29]"}`} variant={current ? "outline" : "default"} disabled={current || quoting === plan.id} onClick={() => openConfirm(plan)}>
                  {quoting === plan.id && <Loader2 className="w-4 h-4 animate-spin" />}
                  {current ? "Current plan" : live ? (p > (account.interval === interval ? account.price_cents : 0) ? "Upgrade" : "Switch") : account.status === "trialing" ? "Subscribe now" : "Choose plan"}
                </Button>
              </div>
            );
          })}
        </div>
        {account.status === "trialing" && <p className="text-[11px] text-slate-500 mt-3 flex items-center gap-1"><Info className="w-3 h-3" /> Subscribing ends your free trial and charges your default card immediately.</p>}
      </div>

      <Dialog open={Boolean(confirm)} onOpenChange={(v) => !v && !paying && setConfirm(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{confirm?.quote.mode === "change" ? "Confirm plan change" : "Confirm subscription"}</DialogTitle>
            <DialogDescription>{confirm?.plan.name} · {interval}</DialogDescription>
          </DialogHeader>
          {confirm && (
            <div className="space-y-3">
              <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 text-sm">
                {confirm.quote.lines.map((l, i) => (
                  <div key={i} className="flex justify-between px-3 py-2"><span className="text-slate-700">{l.description}</span><span className={l.amount_cents < 0 ? "text-emerald-700" : ""}>{fmtUsd(l.amount_cents)}</span></div>
                ))}
                {confirm.quote.credit_cents > 0 && confirm.quote.net_cents > 0 && <div className="flex justify-between px-3 py-2 text-emerald-700"><span>Account credit applied</span><span>-{fmtUsd(Math.min(confirm.quote.credit_cents, confirm.quote.net_cents))}</span></div>}
                <div className="flex justify-between px-3 py-2 font-bold"><span>{confirm.quote.net_cents < 0 ? "Credit to account" : "Due today"}</span><span>{fmtUsd(confirm.quote.net_cents < 0 ? -confirm.quote.net_cents : Math.max(confirm.quote.net_cents - (confirm.quote.credit_cents || 0), 0))}</span></div>
              </div>
              <p className="text-xs text-slate-500">Next renewal {fmtDate(confirm.quote.period_end)}.</p>
              {account.default_payment_method_id ? (
                <p className="text-xs text-slate-600">Charged to {(() => { const m = methods.find((x) => x.id === account.default_payment_method_id); return m ? `${m.brand} •••• ${m.last4}` : "your default card"; })()}.</p>
              ) : (
                <Button variant="outline" size="sm" onClick={() => setAddCard(true)}>Add a payment method</Button>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(null)} disabled={paying}>Cancel</Button>
            <Button onClick={doSubscribe} disabled={paying || !account.default_payment_method_id} className="bg-[#154D36] hover:bg-[#0f3a29]">{paying && <Loader2 className="w-4 h-4 animate-spin" />} Confirm</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={cancelOpen} onOpenChange={setCancelOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Cancel {account.status === "trialing" ? "your trial" : "subscription"}?</DialogTitle>
            <DialogDescription>
              {account.status === "active" ? `You keep full access until ${fmtDate(account.current_period_end)}. After that your account becomes read-only. You can resume any time before then.` : "Your account will lose access immediately. Your data is kept."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCancelOpen(false)}>Keep plan</Button>
            <Button variant="destructive" disabled={busy} onClick={() => act("cancel", account.status === "active" ? "Cancellation scheduled" : "Canceled")}>{busy && <Loader2 className="w-4 h-4 animate-spin" />} Cancel {account.status === "trialing" ? "trial" : "subscription"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <CardDialog open={addCard} onClose={() => setAddCard(false)} testCards={catalog.test_cards}
        onSubmit={async (card) => { await bill(target, "add_card", { card, makeDefault: true }); toast.success("Card added"); await reload(); }} />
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
    <Panel title="Plan usage" desc="What your plan includes and how much you are using.">
      <div className="grid sm:grid-cols-2 gap-5">
        {rows.map((r) => {
          const lim = ent.limit(r.key);
          const pct = lim === -1 ? 0 : Math.min((r.used / lim) * 100, 100);
          return (
            <div key={r.key}>
              <div className="flex justify-between text-xs mb-1"><span className="font-semibold text-slate-800">{r.label}</span><span className="text-slate-600">{r.used} of {lim === -1 ? "unlimited" : lim}</span></div>
              <div className="h-2 bg-slate-100 rounded-full overflow-hidden"><div className={`h-full rounded-full ${pct >= 100 ? "bg-red-500" : pct >= 80 ? "bg-amber-500" : "bg-[#154D36]"}`} style={{ width: lim === -1 ? "8%" : `${Math.max(pct, 3)}%` }} /></div>
              {lim !== -1 && r.used >= lim && <p className="text-[11px] text-red-600 mt-1">Limit reached. Upgrade to add more.</p>}
            </div>
          );
        })}
      </div>
    </Panel>
  );
}

/* ============================================================== add-ons tab */
export function AddonsList({ target, account, catalog, reload }) {
  const [busy, setBusy] = useState(null);
  const toggle = async (addon, enabled) => {
    setBusy(addon.id);
    try {
      await bill(target, "set_addon", { addonId: addon.id, enabled });
      toast.success(`${addon.name} ${enabled ? "enabled" : "removed"}`);
      await reload();
    } catch (e) { toast.error(e.message); } finally { setBusy(null); }
  };
  const canBuy = ["active", "trialing"].includes(account.status);
  return (
    <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-4">
      {catalog.addons.map((a) => {
        const on = account.addons.includes(a.id);
        const price = a.price_monthly * (account.interval === "yearly" ? 12 : 1);
        return (
          <div key={a.id} className={`bg-white border rounded-xl p-5 flex flex-col ${on ? "border-[#154D36]" : "border-slate-200"}`}>
            <div className="flex items-start justify-between gap-2">
              <h4 className="font-bold text-slate-900 text-sm">{a.name}</h4>
              {on && <StatusBadge status="active" />}
            </div>
            <p className="text-xs text-slate-500 mt-1 flex-1">{a.desc}</p>
            <div className="flex items-center justify-between mt-4">
              <span className="text-sm font-bold text-slate-900">{fmtUsd(price)}<span className="text-xs font-normal text-slate-500">/{account.interval === "yearly" ? "yr" : "mo"}</span></span>
              <Button size="sm" variant={on ? "outline" : "default"} disabled={busy === a.id || !canBuy} className={on ? "" : "bg-[#154D36] hover:bg-[#0f3a29]"} onClick={() => toggle(a, !on)}>
                {busy === a.id && <Loader2 className="w-3.5 h-3.5 animate-spin" />}{on ? "Remove" : "Enable"}
              </Button>
            </div>
          </div>
        );
      })}
      {!canBuy && <p className="md:col-span-2 xl:col-span-3 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">Subscribe to a plan to enable add-ons.</p>}
    </div>
  );
}

/* ============================================================ rebilling tab */
function RebillingTab({ target, account, catalog, reload }) {
  const [on, setOn] = useState(account.rebilling.enabled);
  const [markup, setMarkup] = useState(account.rebilling.markup_percent);
  const [busy, setBusy] = useState(false);
  const allowed = account.entitlements.features.rebilling;
  const markupAllowed = account.entitlements.features.rebilling_markup;
  const save = async () => {
    setBusy(true);
    try { await bill(target, "set_rebilling", { settings: { enabled: on, markup_percent: markupAllowed ? Number(markup) : 0 } }); toast.success("Rebilling settings saved"); await reload(); }
    catch (e) { toast.error(e.message); } finally { setBusy(false); }
  };
  const m = markupAllowed ? Number(markup) || 0 : 0;
  return (
    <div className="space-y-5">
      <div className="grid sm:grid-cols-3 gap-4">
        <Stat label="Rebilling" value={account.rebilling.enabled ? "On" : "Off"} sub={account.rebilling.enabled ? `${account.rebilling.markup_percent}% markup` : "Agency wallet pays all usage"} tone={account.rebilling.enabled ? "text-emerald-700" : undefined} />
        <Stat label="Rebilling earnings" value={fmtMicros(account.earnings_micros, 2)} sub="Markup collected from sub-account wallets" />
        <Stat label="Agency wallet" value={fmtMicros(account.wallet.balance_micros, 2)} sub="Used when rebilling is off" />
      </div>
      <Panel title="SMS, call & email rebilling" desc="When on, each sub-account pays for its own usage from its own wallet at your marked-up price. You keep the difference.">
        {!allowed && <div className="mb-4 text-xs bg-amber-50 border border-amber-200 text-amber-800 rounded-lg px-3 py-2">Rebilling is not included in your current plan. Upgrade to Unlimited or Agency Pro.</div>}
        <div className="flex items-center justify-between mb-4">
          <div><p className="text-sm font-semibold text-slate-800">Enable rebilling for all sub-accounts</p><p className="text-xs text-slate-500">Sub-accounts will see a wallet and must keep it funded.</p></div>
          <Switch checked={on} onCheckedChange={setOn} disabled={!allowed} />
        </div>
        <div className={`max-w-xs ${on ? "" : "opacity-50 pointer-events-none"}`}>
          <Label className="text-xs">Markup on top of base rates (%)</Label>
          <Input type="number" min="0" max="1000" value={markupAllowed ? markup : 0} disabled={!markupAllowed} onChange={(e) => setMarkup(e.target.value)} />
          {!markupAllowed && allowed && <p className="text-[11px] text-amber-700 mt-1">Your plan rebills at cost. Adding a markup requires Agency Pro.</p>}
        </div>
        <div className="mt-5 overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-[11px] uppercase tracking-wide text-slate-500 border-b border-slate-200"><th className="py-2">Usage</th><th className="text-right">Base rate</th><th className="text-right">Client pays</th><th className="text-right">You earn</th></tr></thead>
            <tbody>
              {Object.entries(catalog.rate_card).map(([k, r]) => {
                const client = Math.round(r.micros * (1 + m / 100));
                return (
                  <tr key={k} className="border-b border-slate-100"><td className="py-2 text-slate-800">{r.label} <span className="text-slate-400 text-xs">/ {r.unit}</span></td>
                    <td className="text-right font-mono text-xs">{fmtMicros(r.micros)}</td>
                    <td className="text-right font-mono text-xs">{on ? fmtMicros(client) : "-"}</td>
                    <td className="text-right font-mono text-xs text-emerald-700">{on ? `+${fmtMicros(client - r.micros)}` : "-"}</td></tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="flex justify-end mt-4"><Button onClick={save} disabled={busy || !allowed} className="bg-[#154D36] hover:bg-[#0f3a29]">{busy && <Loader2 className="w-4 h-4 animate-spin" />} Save rebilling</Button></div>
      </Panel>
    </div>
  );
}

/* ============================================================== sandbox tab */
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

  const Btn = ({ id, children, ...rest }) => <Button variant="outline" size="sm" disabled={busy !== "" || rest.disabled} onClick={rest.onClick}>{busy === id && <Loader2 className="w-3.5 h-3.5 animate-spin" />}{children}</Button>;

  return (
    <div className="space-y-5">
      <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-xs text-amber-900 flex gap-2">
        <FlaskConical className="w-4 h-4 shrink-0 mt-0.5" />
        <div><b>Mock payment sandbox.</b> No real money moves. These controls replace what Stripe test clocks, the Stripe CLI and real webhooks would do, so you can exercise every billing state. Remove this tab (and the mock provider) when you go live.</div>
      </div>
      <Panel title="Time travel" desc="Force the next renewal or dunning attempt to run now.">
        <div className="flex flex-wrap gap-2">
          <Btn id="adv" onClick={() => run("adv", { op: "advance_cycle" }, (r) => `Renewal result: ${r.outcome?.result || r.outcome?.skipped || "ok"}`)}>Advance to next renewal / retry</Btn>
          <Btn id="trial" disabled={account.status !== "trialing"} onClick={() => run("trial", { op: "expire_trial" }, (r) => `Trial ended: ${r.outcome?.result || "ok"}`)}>Expire trial now</Btn>
          <Btn id="credit" onClick={() => run("credit", { op: "grant_credit", amountCents: 2000 }, "Added $20 wallet credit")}>Grant $20 wallet credit</Btn>
        </div>
        <p className="text-[11px] text-slate-500 mt-2">Tip: add the <b>4000 0000 0000 0341</b> test card as default, then advance to see a failed renewal → past due → retries → unpaid.</p>
      </Panel>
      {ent.isPlatformAdmin && (
        <Panel title="Preview a plan" desc="Platform admin only: see exactly what an agency on a given plan would see (menus, settings, walls). UI preview only; no data changes.">
          <div className="flex flex-wrap gap-2 items-center">
            {catalog.plans.map((p) => <Button key={p.id} size="sm" variant={ent.preview === p.id ? "default" : "outline"} className={ent.preview === p.id ? "bg-[#154D36]" : ""} onClick={() => ent.setPreview(p.id)}>{p.name}</Button>)}
            {ent.preview && <Button size="sm" variant="ghost" onClick={() => ent.setPreview("")}>Exit preview</Button>}
          </div>
        </Panel>
      )}
      <Panel title="Simulate usage" desc="Records real wallet debits as if messages / calls were sent (uses your rebilling settings).">
        <div className="grid sm:grid-cols-4 gap-3 items-end">
          <div className="sm:col-span-2"><Label className="text-xs">Sub-account</Label>
            <select value={sim.accountId} onChange={(e) => setSim({ ...sim, accountId: e.target.value })} className="w-full h-9 rounded-md border border-input bg-transparent px-2 text-sm">
              {subs.length === 0 && <option value="">No sub-accounts yet</option>}
              {subs.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select></div>
          <div><Label className="text-xs">Type</Label>
            <select value={sim.category} onChange={(e) => setSim({ ...sim, category: e.target.value })} className="w-full h-9 rounded-md border border-input bg-transparent px-2 text-sm">
              {Object.entries(catalog.rate_card).map(([k, r]) => <option key={k} value={k}>{r.label}</option>)}
            </select></div>
          <div><Label className="text-xs">Units</Label><Input type="number" min="1" value={sim.units} onChange={(e) => setSim({ ...sim, units: e.target.value })} /></div>
        </div>
        <div className="mt-3"><Btn id="sim" disabled={!sim.accountId} onClick={() => run("sim", { op: "simulate_usage", ...sim }, (r) => r.skipped ? `Skipped: ${r.skipped}` : `Charged ${fmtMicros(r.charged_micros)} to ${r.pay_key.startsWith("sub_") ? "sub-account" : "agency"} wallet`)}><Zap className="w-3.5 h-3.5" /> Record usage</Btn></div>
      </Panel>
      <Panel title="Event log" desc="Stripe-style events your real webhook handler will receive." actions={<Button size="sm" variant="ghost" onClick={events.reload}>Refresh</Button>}>
        {events.loading ? <Loading /> : events.error ? <ErrorBox message={events.error} onRetry={events.reload} /> : (
          <div className="font-mono text-[11px] divide-y divide-slate-100 max-h-72 overflow-y-auto">
            {events.data.events.length === 0 && <p className="text-slate-400 py-4 text-center font-sans text-xs">No events yet.</p>}
            {events.data.events.map((e) => (
              <div key={e.id} className="py-1.5 flex gap-3"><span className="text-slate-400 shrink-0">{fmtDate(e.created_at, true)}</span><span className="text-[#154D36] font-semibold shrink-0">{e.type}</span><span className="text-slate-500 truncate">{JSON.stringify(e.data)}</span></div>
            ))}
          </div>
        )}
      </Panel>
    </div>
  );
}

/* ================================================================== shell */
const TABS = [
  { id: "plan", label: "Plan & Subscription" },
  { id: "payment-methods", label: "Payment Methods" },
  { id: "history", label: "Billing History" },
  { id: "wallet", label: "Wallet & Transactions" },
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
    const [overview, cat] = await Promise.all([bill(target, "overview"), fetchCatalog()]);
    return { overview, cat };
  }, [target.agencyId]);

  if (!target.agencyId && !user?.isPlatformAdmin) return <ErrorBox message="No agency is linked to your account." />;
  if (!target.agencyId) return <ErrorBox message="Pick an agency from the platform console first to view its billing." />;
  if (loading && !data) return <Loading label="Loading billing..." />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const { overview, cat } = data;
  const account = overview.account;
  const visibleTabs = TABS.filter((t) => t.id !== "rebilling" || account.entitlements.features.rebilling);
  const common = { target, account, methods: overview.payment_methods, catalog: cat, testCards: cat.test_cards, rateCard: cat.rate_card, reload };

  return (
    <div>
      <PageHeader title="Billing" desc="Manage your agency subscription, payment methods, wallet and usage." actions={
        account.entitlements.features.saas_mode ? <Button variant="outline" size="sm" onClick={() => navigate("/reselling")}>SaaS Configurator →</Button> : null
      } />
      <SubTabs tabs={visibleTabs} value={tab === "rebilling" && !account.entitlements.features.rebilling ? "plan" : tab} onChange={setTab} />
      {tab === "plan" && <PlanTab {...common} />}
      {tab === "payment-methods" && <PaymentMethodsPanel {...common} />}
      {tab === "history" && <InvoicesPanel target={target} account={account} onChanged={reload} />}
      {tab === "wallet" && <WalletPanel {...common} isAgency />}
      {tab === "usage" && <UsagePanel target={target} rateCard={cat.rate_card} isAgency />}
      {tab === "addons" && <AddonsList {...common} />}
      {tab === "rebilling" && account.entitlements.features.rebilling && <RebillingTab {...common} />}
      {tab === "details" && <BillingDetailsPanel target={target} account={account} reload={reload} />}
      {tab === "sandbox" && <SandboxTab {...common} />}
    </div>
  );
}
