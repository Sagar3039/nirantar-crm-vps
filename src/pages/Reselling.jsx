import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { Plus, Pencil, Trash2, Loader2, Rocket, ExternalLink, Crown, PackageOpen, Users, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAuth } from "@/lib/AuthContext";
import { agencyTarget, saas, catalog as fetchCatalog } from "@/lib/billingApi";
import { actionOutcome, newRequestId } from "@/lib/billingProviderModel";
import { ConnectCard } from "@/components/billing/StripeConnectPanel";
import { Loading, ErrorBox, StatusBadge, CardDialog, useAsync, fmtUsd, fmtMicros, fmtDate } from "@/components/billing/shared";
import { Page, PageHeader, PageTabs, Section, StatCard, StatGrid, EmptyState } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import { confirmAction } from "@/components/app/confirm";

const FEATURE_LABEL = {
  conversations: "Conversations", calendars: "Calendars", contacts: "Contacts", opportunities: "Opportunities", payments: "Payments",
  ai_agents: "AI Agents", marketing: "Marketing", automation: "Automation", sites: "Sites", memberships: "Memberships",
  media_storage: "Media Storage", reputation: "Reputation", reporting: "Reporting",
};
const CLIENT_PENDING_MESSAGE = "Payment processing — the client is created as soon as it's confirmed.";
const blankPlan = (features) => ({
  name: "", description: "", price_monthly: "97", price_yearly: "970", trial_days: 0, setup_fee: "0",
  features: Object.fromEntries(features.map((f) => [f, true])), rebilling: { enabled: true, markup_percent: 0 }, is_active: true,
});

/* ----------------------------------------------------------- plan dialog */
function PlanDialog({ open, onClose, initial, features, onSave }) {
  const [p, setP] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [yearlyTouched, setYearlyTouched] = useState(Boolean(initial.id));
  const set = (k, v) => setP((x) => ({ ...x, [k]: v }));

  const submit = async () => {
    setBusy(true);
    try {
      await onSave({
        name: p.name, description: p.description, price_monthly_cents: Math.round(Number(p.price_monthly) * 100),
        price_yearly_cents: Math.round(Number(p.price_yearly) * 100), trial_days: Number(p.trial_days || 0),
        setup_fee_cents: Math.round(Number(p.setup_fee || 0) * 100), features: p.features, rebilling: p.rebilling, is_active: p.is_active,
      });
      onClose();
    } catch (e) { toast.error(e.message); } finally { setBusy(false); }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{initial.id ? "Edit SaaS Plan" : "Create SaaS Plan"}</DialogTitle><DialogDescription>What your clients pay you, and which tools they get.</DialogDescription></DialogHeader>
        <div className="space-y-3">
          <div><Label className="text-xs">Plan name</Label><Input value={p.name} onChange={(e) => set("name", e.target.value)} placeholder="e.g. Growth" /></div>
          <div><Label className="text-xs">Description</Label><Textarea rows={2} value={p.description} onChange={(e) => set("description", e.target.value)} /></div>
          <div className="grid grid-cols-2 gap-3">
            <div><Label className="text-xs">Monthly price ($)</Label><Input type="number" min="0" value={p.price_monthly} onChange={(e) => { set("price_monthly", e.target.value); if (!yearlyTouched) set("price_yearly", String(Number(e.target.value || 0) * 10)); }} /></div>
            <div><Label className="text-xs">Yearly price ($)</Label><Input type="number" min="0" value={p.price_yearly} onChange={(e) => { setYearlyTouched(true); set("price_yearly", e.target.value); }} /></div>
            <div><Label className="text-xs">Free trial (days)</Label><Input type="number" min="0" max="90" value={p.trial_days} onChange={(e) => set("trial_days", e.target.value)} /></div>
            <div><Label className="text-xs">One-time setup fee ($)</Label><Input type="number" min="0" value={p.setup_fee} onChange={(e) => set("setup_fee", e.target.value)} /></div>
          </div>
          <div>
            <Label className="text-xs">Included tools</Label>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mt-1.5">
              {features.map((f) => (
                <label key={f} className="flex items-center gap-2 text-xs text-ink-2 border border-line rounded-lg px-2.5 py-1.5 cursor-pointer">
                  <Switch checked={Boolean(p.features[f])} onCheckedChange={(v) => set("features", { ...p.features, [f]: v })} className="scale-75" />{FEATURE_LABEL[f] || f}
                </label>
              ))}
            </div>
          </div>
          <div className="flex items-center justify-between border border-line rounded-lg px-3 py-2">
            <div><p className="text-xs font-semibold text-ink">Rebill usage to clients</p><p className="text-[11px] text-ink-3">Uses the markup set in Settings → Billing → Rebilling.</p></div>
            <Switch checked={p.rebilling.enabled} onCheckedChange={(v) => set("rebilling", { ...p.rebilling, enabled: v })} />
          </div>
          <div className="flex items-center justify-between"><span className="text-xs text-ink-2">Available for new sign-ups</span><Switch checked={p.is_active} onCheckedChange={(v) => set("is_active", v)} /></div>
        </div>
        <DialogFooter><Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button><Button onClick={submit} disabled={busy || !p.name.trim()}>{busy && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />} Save Plan</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ---------------------------------------------------------- add-client dialog */
function AddClientDialog({ open, onClose, plans, testCards, onCreate }) {
  const active = plans.filter((p) => p.is_active);
  const [step, setStep] = useState(0);
  const [f, setF] = useState({ planId: "", interval: "monthly", name: "", email: "", first_name: "", last_name: "", phone: "" });
  const [busy, setBusy] = useState(false);
  // One idempotency key per opening of the dialog: a double click or a retry after an error sends the same key, so
  // the server creates (and charges) the client once. A fresh key after a success.
  const [requestId, setRequestId] = useState(null);
  useEffect(() => { if (open) setRequestId(newRequestId()); }, [open]);
  const plan = active.find((p) => p.id === (f.planId || active[0]?.id));
  const price = plan ? (f.interval === "yearly" ? plan.price_yearly_cents : plan.price_monthly_cents) : 0;
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const valid = f.name.trim() && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email) && plan;

  const create = async (card) => {
    const request_id = requestId || newRequestId();
    if (!requestId) setRequestId(request_id);
    await onCreate({ planId: plan.id, interval: f.interval, client: { name: f.name, email: f.email, first_name: f.first_name, last_name: f.last_name, phone: f.phone }, card, request_id });
    setRequestId(newRequestId());
    setStep(0); onClose();
  };

  return (
    <>
      <Dialog open={open && step === 0} onOpenChange={(v) => !v && onClose()}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>Add SaaS Client</DialogTitle><DialogDescription>Creates a sub-account and subscribes it to one of your plans.</DialogDescription></DialogHeader>
          {active.length === 0 ? <p className="text-sm text-ink-2">Create an active plan first.</p> : (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div className="col-span-2"><Label className="text-xs">Business name</Label><Input value={f.name} onChange={(e) => set("name", e.target.value)} /></div>
                <div><Label className="text-xs">First name</Label><Input value={f.first_name} onChange={(e) => set("first_name", e.target.value)} /></div>
                <div><Label className="text-xs">Last name</Label><Input value={f.last_name} onChange={(e) => set("last_name", e.target.value)} /></div>
                <div><Label className="text-xs">Owner email</Label><Input type="email" name="owner-email" autoComplete="off" spellCheck={false} value={f.email} onChange={(e) => set("email", e.target.value)} /></div>
                <div><Label className="text-xs">Phone</Label><Input value={f.phone} onChange={(e) => set("phone", e.target.value)} /></div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div><Label className="text-xs">Plan</Label>
                  <select value={plan?.id || ""} onChange={(e) => set("planId", e.target.value)} className="h-9 w-full rounded-lg border border-line-2 bg-surface-2 px-2 text-[13px] text-ink">{active.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>
                <div><Label className="text-xs">Billing</Label>
                  <select value={f.interval} onChange={(e) => set("interval", e.target.value)} className="h-9 w-full rounded-lg border border-line-2 bg-surface-2 px-2 text-[13px] text-ink"><option value="monthly">Monthly</option><option value="yearly">Yearly</option></select></div>
              </div>
              {plan && <div className="text-xs bg-surface-2 border border-line rounded-lg px-3 py-2 text-ink-2">{fmtUsd(price)} / {f.interval === "yearly" ? "year" : "month"}{plan.setup_fee_cents > 0 && ` + ${fmtUsd(plan.setup_fee_cents)} setup`}{plan.trial_days > 0 && ` · ${plan.trial_days}-day free trial`}</div>}
            </div>
          )}
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={onClose}>Cancel</Button>
            {plan?.trial_days > 0 && <Button variant="outline" disabled={!valid || busy} onClick={async () => { setBusy(true); try { await create(null); } catch (e) { toast.error(e.message); } finally { setBusy(false); } }}>{busy && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />} Start Trial Without Card</Button>}
            <Button disabled={!valid} onClick={() => setStep(1)}>Continue to Payment</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <CardDialog open={open && step === 1} onClose={() => setStep(0)} testCards={testCards} title="Client Payment Method" cta={plan?.trial_days > 0 ? "Start Trial" : `Pay ${fmtUsd(price + (plan?.setup_fee_cents || 0))}`}
        onSubmit={create}
        extra={<div className="text-xs bg-surface-2 border border-line rounded-lg px-3 py-2 text-ink-2">{f.name} · {plan?.name} · {fmtUsd(price)}/{f.interval === "yearly" ? "yr" : "mo"}</div>} />
    </>
  );
}

/* ================================================================= page */
export default function Reselling() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const target = useMemo(() => agencyTarget(user), [user?.agencyId]);  
  const [tab, setTab] = useState("overview");
  const [editing, setEditing] = useState(null);
  const [adding, setAdding] = useState(false);
  const { data, loading, error, reload } = useAsync(async () => {
    const [ov, cat] = await Promise.all([saas(target, "overview"), fetchCatalog()]);
    return { ov, cat };
  }, [target.agencyId]);

  const header = (actions) => (
    <PageHeader
      title="Reselling"
      description="Sell your own branded software plans. Each client who signs up gets a sub-account, a subscription and a wallet."
      actions={actions}
    />
  );

  if (!target.agencyId) return <Page>{header()}<ErrorBox message="Select an agency in the top bar to set up reselling." /></Page>;
  if (loading && !data) return <Page>{header()}<Loading /></Page>;
  if (error) return <Page>{header()}<ErrorBox message={error} onRetry={reload} /></Page>;

  const { ov, cat } = data;
  const allowed = ov.entitlements.features.saas_mode;
  // The VPS answers stripe_connect: null (Stripe is not used there); reading .connected on it crashed the page.
  const connected = Boolean(ov.stripe_connect?.connected);
  const ready = allowed && connected;
  const { stats } = ov;

  const savePlan = async (input) => { await saas(target, "save_plan", { plan: input, planId: editing?.id || null }); toast.success("Plan saved"); await reload(); };
  const removePlan = async (p) => {
    if (!(await confirmAction({ title: `Delete the "${p.name}" plan?`, description: "The plan is deleted and can no longer be offered.", confirmText: "Delete Plan" }))) return;
    try { await saas(target, "delete_plan", { planId: p.id }); toast.success("Plan deleted"); await reload(); } catch (e) { toast.error(e.message); }
  };
  const saveSettings = async (settings) => { try { await saas(target, "settings", { settings }); toast.success("SaaS settings saved"); await reload(); } catch (e) { toast.error(e.message); } };
  const subAction = async (s, op, ok) => { try { await saas(target, "subscription_action", { subscriptionId: s.id, op }); toast.success(ok); await reload(); } catch (e) { toast.error(e.message); } };

  const steps = [
    { done: allowed, label: "Be on the Agency Pro plan", action: <Button asChild size="sm" variant="outline" className="h-7"><Link to="/settings?tab=billing">Open Billing</Link></Button> },
    { done: connected, label: "Connect your Stripe account", action: <Button size="sm" variant="outline" className="h-7" onClick={() => setTab("stripe")}>Connect Stripe</Button> },
    { done: ov.plans.length > 0, label: "Create a SaaS plan", action: <Button size="sm" variant="outline" className="h-7" disabled={!ready} onClick={() => { setTab("plans"); setEditing(blankPlan(cat.saas_features)); }}>Create Plan</Button> },
    { done: ov.subscriptions.length > 0, label: "Add your first client", action: <Button size="sm" variant="outline" className="h-7" disabled={!ready || ov.plans.length === 0} onClick={() => setAdding(true)}>Add Client</Button> },
  ];
  const doneCount = steps.filter((s) => s.done).length;

  return (
    <Page>
      {header(
        <Button size="sm" disabled={!ready} onClick={() => setAdding(true)}><Plus aria-hidden="true" /> Add SaaS Client</Button>
      )}

      {!allowed && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-amber-500/25 bg-amber-500/10 px-4 py-3">
          <Crown className="h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />
          <div className="min-w-0 flex-1 text-[13px]">
            <p className="font-medium text-amber-200">Reselling is part of the Agency Pro plan</p>
            <p className="text-amber-300/80">Upgrade to create plans, onboard clients and bill them every month.</p>
          </div>
          <Button size="sm" variant="outline" onClick={() => navigate("/settings?tab=billing")}>Upgrade Plan</Button>
        </div>
      )}

      {allowed && !connected && <ConnectCard target={target} status={ov.stripe_connect} onChanged={reload} />}

      <PageTabs
        value={tab}
        onChange={setTab}
        items={[
          { key: "overview", label: "Overview" },
          { key: "plans", label: "Plans", count: ov.plans.length },
          { key: "subscribers", label: "Clients", count: ov.subscriptions.length },
          { key: "stripe", label: "Stripe" },
        ]}
      />

      {tab === "overview" && (
        <>
          <StatGrid>
            <StatCard label="Monthly Recurring Revenue" value={fmtUsd(stats.mrr_cents)} hint={`${fmtUsd(stats.arr_cents)} a year`} />
            <StatCard label="Total Collected" value={fmtUsd(stats.revenue_cents)} hint="All paid SaaS invoices" />
            <StatCard label="Active Clients" value={stats.active} hint={`${stats.trialing} trialing · ${stats.past_due} past due`} />
            <StatCard label="Rebilling Earnings" value={fmtMicros(stats.rebilling_earnings_micros, 2)} hint="Markup on client usage" />
          </StatGrid>
          <Section
            title="Get Started"
            description="Four steps to your first paying client."
            actions={<span className="text-[12.5px] text-ink-3 tabular-nums">{doneCount} of {steps.length} done</span>}
            flush
          >
            <ol className="divide-y divide-line border-t border-line">
              {steps.map((s, i) => (
                <li key={s.label} className="flex min-h-[48px] items-center gap-3 px-5 py-2">
                  <span
                    className={cn(
                      "grid h-5 w-5 flex-shrink-0 place-items-center rounded-full text-[11px] font-semibold tabular-nums",
                      s.done ? "bg-emerald-500/15 text-emerald-300" : "border border-line-2 text-ink-3"
                    )}
                  >
                    {s.done ? <Check className="h-3 w-3" aria-hidden="true" /> : i + 1}
                  </span>
                  <span className={cn("flex-1 text-[13.5px]", s.done ? "text-ink-3 line-through" : "text-ink")}>
                    {s.label}
                    {s.done && <span className="sr-only"> (done)</span>}
                  </span>
                  {!s.done && s.action}
                </li>
              ))}
            </ol>
          </Section>
        </>
      )}

      {tab === "plans" && (
        <Section
          title="Plans"
          description="What your clients pay you and which tools they get."
          actions={<Button size="sm" disabled={!ready} onClick={() => setEditing(blankPlan(cat.saas_features))}><Plus aria-hidden="true" /> Create Plan</Button>}
          flush={ov.plans.length === 0}
        >
          {ov.plans.length === 0 ? (
            <EmptyState
              icon={PackageOpen}
              title="No plans yet"
              body={ready ? "Create your first plan to start selling." : "Upgrade and connect Stripe, then create a plan."}
            />
          ) : (
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {ov.plans.map((p) => (
                <article key={p.id} className="flex flex-col rounded-xl border border-line bg-surface-2 p-4">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="text-[14px] font-semibold text-ink">{p.name}</h3>
                    {!p.is_active && <StatusBadge status="inactive" />}
                  </div>
                  <p className="mt-1 min-h-8 text-[12.5px] text-ink-3">{p.description || "No description"}</p>
                  <p className="mt-3">
                    <span className="text-[22px] font-semibold tracking-[-0.02em] tabular-nums text-ink">{fmtUsd(p.price_monthly_cents).replace(".00", "")}</span>
                    <span className="text-[12.5px] text-ink-3"> /mo · {fmtUsd(p.price_yearly_cents).replace(".00", "")} /yr</span>
                  </p>
                  <p className="mt-1 text-[12px] text-ink-3">
                    {p.trial_days > 0 ? `${p.trial_days}-day trial` : "No trial"}
                    {p.setup_fee_cents > 0 ? ` · ${fmtUsd(p.setup_fee_cents)} setup` : ""}
                    {p.rebilling?.enabled ? " · Rebilling on" : ""}
                  </p>
                  <div className="mt-3 flex flex-1 flex-wrap content-start gap-1">
                    {Object.entries(p.features || {}).filter(([, v]) => v).map(([k]) => (
                      <span key={k} className="rounded-md border border-line bg-surface-3 px-1.5 py-0.5 text-[11px] text-ink-2">{FEATURE_LABEL[k] || k}</span>
                    ))}
                  </div>
                  <div className="mt-4 flex gap-2 border-t border-line pt-3">
                    <Button
                      size="sm"
                      variant="outline"
                      className="flex-1"
                      onClick={() => setEditing({ ...blankPlan(cat.saas_features), ...p, price_monthly: String(p.price_monthly_cents / 100), price_yearly: String(p.price_yearly_cents / 100), setup_fee: String((p.setup_fee_cents || 0) / 100) })}
                    >
                      <Pencil aria-hidden="true" /> Edit Plan
                    </Button>
                    <Button aria-label={`Delete ${p.name} plan`} title="Delete plan" size="sm" variant="ghost" className="w-8 px-0 text-ink-3 hover:bg-red-500/10 hover:text-red-300" onClick={() => removePlan(p)}>
                      <Trash2 aria-hidden="true" />
                    </Button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </Section>
      )}

      {tab === "subscribers" && (
        <>
          <Section title="Client Lifecycle" description="What happens when a client's payment fails or they cancel." flush>
            <div className="divide-y divide-line border-t border-line">
              <label className="flex cursor-pointer items-start justify-between gap-6 px-5 py-4">
                <span>
                  <span className="block text-[13.5px] font-medium text-ink">Pause accounts on failed payment or cancellation</span>
                  <span className="mt-0.5 block max-w-[72ch] text-[12.5px] text-ink-3">The client is locked out and their published workflows move to draft until they pay. Account admins can update their card on the lock screen, and access returns as soon as the payment succeeds.</span>
                </span>
                <Switch checked={ov.saas_settings?.auto_pause !== false} onCheckedChange={(v) => saveSettings({ auto_pause: v })} />
              </label>
              <label className="flex cursor-pointer items-start justify-between gap-6 px-5 py-4">
                <span>
                  <span className="block text-[13.5px] font-medium text-ink">Let clients cancel their own subscription</span>
                  <span className="mt-0.5 block max-w-[72ch] text-[12.5px] text-ink-3">Adds a cancel button to the client's Settings → Billing. Cancellation takes effect at the end of the paid period.</span>
                </span>
                <Switch checked={Boolean(ov.saas_settings?.allow_self_cancel)} onCheckedChange={(v) => saveSettings({ allow_self_cancel: v })} />
              </label>
            </div>
          </Section>

          <Section title="SaaS Clients" description="Every sub-account you sold a plan to." flush>
            {ov.subscriptions.length === 0 ? (
              <EmptyState
                icon={Users}
                title="No clients yet"
                body="Add a client to create their sub-account and start billing them."
                action={<Button size="sm" disabled={!ready || ov.plans.length === 0} onClick={() => setAdding(true)}><Rocket aria-hidden="true" /> Add SaaS Client</Button>}
              />
            ) : (
              <div className="overflow-x-auto border-t border-line">
                <table className="w-full text-[13px]">
                  <thead>
                    <tr className="h-9 border-b border-line text-left text-[12px] text-ink-3">
                      <th className="px-5 font-medium">Client</th>
                      <th className="px-3 font-medium">Plan</th>
                      <th className="px-3 text-right font-medium">Price</th>
                      <th className="px-3 font-medium">Status</th>
                      <th className="px-3 font-medium">Next Billing</th>
                      <th className="px-3 text-right font-medium">Wallet</th>
                      <th className="px-5"><span className="sr-only">Actions</span></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {ov.subscriptions.map((s) => (
                      <tr key={s.id} className="transition-colors hover:bg-surface-2">
                        <td className="px-5 py-2.5">
                          <p className="font-medium text-ink">{s.sub_account_name}</p>
                          <p className="text-[12px] text-ink-3">{s.sub_account_email}</p>
                        </td>
                        <td className="px-3 text-ink-2">{s.plan_name}<span className="capitalize text-ink-3"> · {s.interval}</span></td>
                        <td className="px-3 text-right tabular-nums text-ink-2">{fmtUsd(s.price_cents)}</td>
                        <td className="px-3">
                          <StatusBadge status={s.status} />
                          {s.cancel_at_period_end && <p className="mt-0.5 text-[11.5px] text-red-300">Cancels at period end</p>}
                        </td>
                        <td className="whitespace-nowrap px-3 text-ink-2">{["canceled", "unpaid"].includes(s.status) ? "—" : fmtDate(s.current_period_end)}</td>
                        <td className="px-3 text-right font-mono text-[12px] tabular-nums text-ink-2">{fmtMicros(s.wallet_micros, 2)}</td>
                        <td className="whitespace-nowrap px-5 text-right">
                          <div className="inline-flex items-center gap-1">
                            <Button aria-label={`Open ${s.sub_account_name}`} size="icon" variant="ghost" className="h-7 w-7 text-ink-3" title="Open account" onClick={() => navigate(`/account/${s.sub_account_id}/dashboard`)}>
                              <ExternalLink aria-hidden="true" />
                            </Button>
                            {s.cancel_at_period_end ? (
                              <Button size="sm" variant="outline" className="h-7" onClick={() => subAction(s, "resume", "Subscription resumed")}>Resume</Button>
                            ) : ["active", "trialing", "past_due"].includes(s.status) && (
                              <Button size="sm" variant="ghost" className="h-7 text-red-300 hover:bg-red-500/10 hover:text-red-300" onClick={() => subAction(s, s.status === "active" ? "cancel" : "cancel_now", "Cancellation applied")}>Cancel</Button>
                            )}
                            {["canceled", "unpaid", "past_due"].includes(s.status) && (
                              <Button size="sm" variant="outline" className="h-7" onClick={() => subAction(s, "resume", "Client reactivated")}>{s.status === "past_due" ? "Retry Payment" : "Reactivate"}</Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Section>
        </>
      )}

      {tab === "stripe" && <div className="max-w-2xl"><ConnectCard target={target} status={ov.stripe_connect} onChanged={reload} /></div>}

      {editing && <PlanDialog open key={editing.id || "new"} initial={editing} features={cat.saas_features} onClose={() => setEditing(null)} onSave={savePlan} />}
      <AddClientDialog open={adding} onClose={() => setAdding(false)} plans={ov.plans} testCards={cat.test_cards}
        onCreate={async (payload) => {
          const out = actionOutcome(await saas(target, "create_client", payload));
          // { ok: false, status: "pending", sub_account_id }: the first payment is still processing.
          if (out.kind === "succeeded") toast.success("Client added and subscribed");
          else if (out.kind === "failed") toast.error(out.message);
          else toast(out.kind === "pending" ? CLIENT_PENDING_MESSAGE : out.message);
          await reload();
        }} />
    </Page>
  );
}
