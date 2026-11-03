import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { Plus, Pencil, Trash2, Loader2, Rocket, ExternalLink, Crown, PackageOpen, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAuth } from "@/lib/AuthContext";
import { agencyTarget, saas, catalog as fetchCatalog } from "@/lib/billingApi";
import { ConnectCard } from "@/components/billing/StripeConnectPanel";
import { PageHeader, Panel, Loading, ErrorBox, Empty, StatusBadge, Stat, SubTabs, CardDialog, useAsync, fmtUsd, fmtMicros, fmtDate } from "@/components/billing/shared";

const FEATURE_LABEL = {
  conversations: "Conversations", calendars: "Calendars", contacts: "Contacts", opportunities: "Opportunities", payments: "Payments",
  ai_agents: "AI Agents", marketing: "Marketing", automation: "Automation", sites: "Sites", memberships: "Memberships",
  media_storage: "Media Storage", reputation: "Reputation", reporting: "Reporting",
};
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
        <DialogHeader><DialogTitle>{initial.id ? "Edit SaaS plan" : "Create SaaS plan"}</DialogTitle><DialogDescription>What your clients pay you, and which tools they get.</DialogDescription></DialogHeader>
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
                <label key={f} className="flex items-center gap-2 text-xs text-slate-700 border border-slate-200 rounded-lg px-2.5 py-1.5 cursor-pointer">
                  <Switch checked={Boolean(p.features[f])} onCheckedChange={(v) => set("features", { ...p.features, [f]: v })} className="scale-75" />{FEATURE_LABEL[f] || f}
                </label>
              ))}
            </div>
          </div>
          <div className="flex items-center justify-between border border-slate-200 rounded-lg px-3 py-2">
            <div><p className="text-xs font-semibold text-slate-800">Rebill usage to clients</p><p className="text-[11px] text-slate-500">Uses the markup set in Settings → Billing → Rebilling.</p></div>
            <Switch checked={p.rebilling.enabled} onCheckedChange={(v) => set("rebilling", { ...p.rebilling, enabled: v })} />
          </div>
          <div className="flex items-center justify-between"><span className="text-xs text-slate-700">Available for new sign-ups</span><Switch checked={p.is_active} onCheckedChange={(v) => set("is_active", v)} /></div>
        </div>
        <DialogFooter><Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button><Button onClick={submit} disabled={busy || !p.name.trim()} className="bg-[#154D36] hover:bg-[#0f3a29]">{busy && <Loader2 className="w-4 h-4 animate-spin" />} Save plan</Button></DialogFooter>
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
  const plan = active.find((p) => p.id === (f.planId || active[0]?.id));
  const price = plan ? (f.interval === "yearly" ? plan.price_yearly_cents : plan.price_monthly_cents) : 0;
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const valid = f.name.trim() && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email) && plan;

  const create = async (card) => {
    await onCreate({ planId: plan.id, interval: f.interval, client: { name: f.name, email: f.email, first_name: f.first_name, last_name: f.last_name, phone: f.phone }, card });
    setStep(0); onClose();
  };

  return (
    <>
      <Dialog open={open && step === 0} onOpenChange={(v) => !v && onClose()}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>Add SaaS client</DialogTitle><DialogDescription>Creates a sub-account and subscribes it to one of your plans.</DialogDescription></DialogHeader>
          {active.length === 0 ? <p className="text-sm text-slate-600">Create an active plan first.</p> : (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div className="col-span-2"><Label className="text-xs">Business name</Label><Input value={f.name} onChange={(e) => set("name", e.target.value)} /></div>
                <div><Label className="text-xs">First name</Label><Input value={f.first_name} onChange={(e) => set("first_name", e.target.value)} /></div>
                <div><Label className="text-xs">Last name</Label><Input value={f.last_name} onChange={(e) => set("last_name", e.target.value)} /></div>
                <div><Label className="text-xs">Owner email</Label><Input type="email" value={f.email} onChange={(e) => set("email", e.target.value)} /></div>
                <div><Label className="text-xs">Phone</Label><Input value={f.phone} onChange={(e) => set("phone", e.target.value)} /></div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div><Label className="text-xs">Plan</Label>
                  <select value={plan?.id || ""} onChange={(e) => set("planId", e.target.value)} className="w-full h-9 rounded-md border border-input bg-transparent px-2 text-sm">{active.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>
                <div><Label className="text-xs">Billing</Label>
                  <select value={f.interval} onChange={(e) => set("interval", e.target.value)} className="w-full h-9 rounded-md border border-input bg-transparent px-2 text-sm"><option value="monthly">Monthly</option><option value="yearly">Yearly</option></select></div>
              </div>
              {plan && <div className="text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-slate-700">{fmtUsd(price)} / {f.interval === "yearly" ? "year" : "month"}{plan.setup_fee_cents > 0 && ` + ${fmtUsd(plan.setup_fee_cents)} setup`}{plan.trial_days > 0 && ` · ${plan.trial_days}-day free trial`}</div>}
            </div>
          )}
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={onClose}>Cancel</Button>
            {plan?.trial_days > 0 && <Button variant="outline" disabled={!valid || busy} onClick={async () => { setBusy(true); try { await create(null); } catch (e) { toast.error(e.message); } finally { setBusy(false); } }}>{busy && <Loader2 className="w-4 h-4 animate-spin" />} Start trial without card</Button>}
            <Button disabled={!valid} onClick={() => setStep(1)} className="bg-[#154D36] hover:bg-[#0f3a29]">Continue to payment</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <CardDialog open={open && step === 1} onClose={() => setStep(0)} testCards={testCards} title="Client payment method" cta={plan?.trial_days > 0 ? "Start trial" : `Pay ${fmtUsd(price + (plan?.setup_fee_cents || 0))}`}
        onSubmit={create}
        extra={<div className="text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-slate-700">{f.name} · {plan?.name} · {fmtUsd(price)}/{f.interval === "yearly" ? "yr" : "mo"}</div>} />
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

  if (!target.agencyId) return <div className="p-6"><ErrorBox message="Select an agency to configure SaaS mode." /></div>;
  if (loading && !data) return <div className="p-6"><Loading /></div>;
  if (error) return <div className="p-6"><ErrorBox message={error} onRetry={reload} /></div>;

  const { ov, cat } = data;
  const allowed = ov.entitlements.features.saas_mode;
  const connected = ov.stripe_connect.connected;
  const ready = allowed && connected;
  const { stats } = ov;

  const savePlan = async (input) => { await saas(target, "save_plan", { plan: input, planId: editing?.id || null }); toast.success("Plan saved"); await reload(); };
  const removePlan = async (p) => {
    if (!window.confirm(`Delete the "${p.name}" plan?`)) return;
    try { await saas(target, "delete_plan", { planId: p.id }); toast.success("Plan deleted"); await reload(); } catch (e) { toast.error(e.message); }
  };
  const subAction = async (s, op, ok) => { try { await saas(target, "subscription_action", { subscriptionId: s.id, op }); toast.success(ok); await reload(); } catch (e) { toast.error(e.message); } };

  return (
    <div className="p-6 space-y-5">
      <PageHeader title="SaaS Configurator" desc="Sell your own branded software plans to clients. Each sign-up gets a sub-account, a subscription and a wallet." actions={
        <Button disabled={!ready} onClick={() => setAdding(true)} className="bg-[#154D36] hover:bg-[#0f3a29]"><Plus className="w-4 h-4" /> Add SaaS client</Button>
      } />

      {!allowed && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 flex items-center gap-3">
          <Crown className="w-5 h-5 text-amber-600 shrink-0" />
          <div className="flex-1 text-sm text-amber-900"><p className="font-bold">SaaS mode is part of the Agency Pro plan</p><p className="text-xs">Upgrade to create plans, onboard clients and earn recurring revenue.</p></div>
          <Button size="sm" onClick={() => navigate("/settings?tab=billing")} className="bg-amber-600 hover:bg-amber-700">Upgrade</Button>
        </div>
      )}

      {allowed && !connected && <ConnectCard target={target} status={ov.stripe_connect} onChanged={reload} />}

      <SubTabs value={tab} onChange={setTab} tabs={[{ id: "overview", label: "Overview" }, { id: "plans", label: `Plans (${ov.plans.length})` }, { id: "subscribers", label: `Clients (${ov.subscriptions.length})` }, { id: "stripe", label: "Stripe" }]} />

      {tab === "overview" && (
        <div className="space-y-5">
          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <Stat label="Monthly recurring revenue" value={fmtUsd(stats.mrr_cents)} sub={`${fmtUsd(stats.arr_cents)} annualised`} />
            <Stat label="Total collected" value={fmtUsd(stats.revenue_cents)} sub="All SaaS invoices paid" />
            <Stat label="Active clients" value={stats.active} sub={`${stats.trialing} trialing · ${stats.past_due} past due`} />
            <Stat label="Rebilling earnings" value={fmtMicros(stats.rebilling_earnings_micros, 2)} sub="Usage markup collected" />
          </div>
          <Panel title="Get started" desc="Four steps to your first paying client.">
            <ol className="space-y-3 text-sm">
              {[
                { done: allowed, label: "Be on the Agency Pro plan", action: <Link to="/settings?tab=billing" className="text-xs font-semibold text-[#154D36] underline">Billing</Link> },
                { done: connected, label: "Connect your Stripe account", action: <button onClick={() => setTab("stripe")} className="text-xs font-semibold text-[#154D36] underline">Connect</button> },
                { done: ov.plans.length > 0, label: "Create a SaaS plan", action: <button disabled={!ready} onClick={() => { setTab("plans"); setEditing(blankPlan(cat.saas_features)); }} className="text-xs font-semibold text-[#154D36] underline disabled:opacity-40">Create plan</button> },
                { done: ov.subscriptions.length > 0, label: "Add your first client", action: <button disabled={!ready || ov.plans.length === 0} onClick={() => setAdding(true)} className="text-xs font-semibold text-[#154D36] underline disabled:opacity-40">Add client</button> },
              ].map((s, i) => (
                <li key={i} className="flex items-center gap-3"><span className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold ${s.done ? "bg-emerald-100 text-emerald-700" : "bg-slate-100 text-slate-500"}`}>{s.done ? "✓" : i + 1}</span><span className={s.done ? "text-slate-500 line-through" : "text-slate-800"}>{s.label}</span><span className="ml-auto">{!s.done && s.action}</span></li>
              ))}
            </ol>
          </Panel>
        </div>
      )}

      {tab === "plans" && (
        <div className="space-y-4">
          <div className="flex justify-end"><Button disabled={!ready} onClick={() => setEditing(blankPlan(cat.saas_features))} className="bg-[#154D36] hover:bg-[#0f3a29]"><Plus className="w-4 h-4" /> Create plan</Button></div>
          {ov.plans.length === 0 ? <Panel><Empty icon={PackageOpen} title="No plans yet" desc={ready ? "Create your first plan to start selling." : "Upgrade and connect Stripe to create plans."} /></Panel> : (
            <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-4">
              {ov.plans.map((p) => (
                <div key={p.id} className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col">
                  <div className="flex items-start justify-between"><h3 className="font-bold text-slate-900">{p.name}</h3>{!p.is_active && <StatusBadge status="inactive" />}</div>
                  <p className="text-xs text-slate-500 mt-1 min-h-8">{p.description || "No description"}</p>
                  <p className="mt-3"><span className="text-2xl font-bold">{fmtUsd(p.price_monthly_cents).replace(".00", "")}</span><span className="text-xs text-slate-500"> /mo · {fmtUsd(p.price_yearly_cents).replace(".00", "")} /yr</span></p>
                  <p className="text-[11px] text-slate-500 mt-1">{p.trial_days > 0 ? `${p.trial_days}-day trial` : "No trial"}{p.setup_fee_cents > 0 ? ` · ${fmtUsd(p.setup_fee_cents)} setup` : ""}{p.rebilling?.enabled ? " · rebilling on" : ""}</p>
                  <div className="flex flex-wrap gap-1 mt-3 flex-1">{Object.entries(p.features || {}).filter(([, v]) => v).map(([k]) => <span key={k} className="text-[10px] bg-slate-100 text-slate-600 rounded px-1.5 py-0.5">{FEATURE_LABEL[k] || k}</span>)}</div>
                  <div className="flex gap-2 mt-4"><Button size="sm" variant="outline" className="flex-1" onClick={() => setEditing({ ...blankPlan(cat.saas_features), ...p, price_monthly: String(p.price_monthly_cents / 100), price_yearly: String(p.price_yearly_cents / 100), setup_fee: String((p.setup_fee_cents || 0) / 100) })}><Pencil className="w-3.5 h-3.5" /> Edit</Button><Button size="sm" variant="ghost" className="text-red-600 hover:bg-red-50" onClick={() => removePlan(p)}><Trash2 className="w-3.5 h-3.5" /></Button></div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === "subscribers" && (
        <Panel title="SaaS clients" desc="Every sub-account you sold a plan to.">
          {ov.subscriptions.length === 0 ? <Empty icon={Users} title="No clients yet" desc="Add a client to create their sub-account and start billing." action={<Button disabled={!ready || ov.plans.length === 0} onClick={() => setAdding(true)} className="bg-[#154D36] hover:bg-[#0f3a29]"><Rocket className="w-4 h-4" /> Add SaaS client</Button>} /> : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="text-left text-[11px] uppercase tracking-wide text-slate-500 border-b border-slate-200"><th className="py-2 pr-3">Client</th><th className="pr-3">Plan</th><th className="pr-3 text-right">Price</th><th className="pr-3">Status</th><th className="pr-3">Next billing</th><th className="pr-3 text-right">Wallet</th><th /></tr></thead>
                <tbody>
                  {ov.subscriptions.map((s) => (
                    <tr key={s.id} className="border-b border-slate-100">
                      <td className="py-2.5 pr-3"><p className="font-semibold text-slate-900">{s.sub_account_name}</p><p className="text-xs text-slate-500">{s.sub_account_email}</p></td>
                      <td className="pr-3 text-slate-700">{s.plan_name}<span className="text-xs text-slate-400 capitalize"> · {s.interval}</span></td>
                      <td className="pr-3 text-right">{fmtUsd(s.price_cents)}</td>
                      <td className="pr-3"><StatusBadge status={s.status} />{s.cancel_at_period_end && <p className="text-[10px] text-red-600 mt-0.5">Cancels at period end</p>}</td>
                      <td className="pr-3 text-slate-600 whitespace-nowrap">{["canceled", "unpaid"].includes(s.status) ? "-" : fmtDate(s.current_period_end)}</td>
                      <td className="pr-3 text-right font-mono text-xs">{fmtMicros(s.wallet_micros, 2)}</td>
                      <td className="text-right whitespace-nowrap">
                        <Button size="sm" variant="ghost" title="Open account" onClick={() => navigate(`/account/${s.sub_account_id}/dashboard`)}><ExternalLink className="w-3.5 h-3.5" /></Button>
                        {s.cancel_at_period_end ? <Button size="sm" variant="outline" onClick={() => subAction(s, "resume", "Subscription resumed")}>Resume</Button>
                          : ["active", "trialing", "past_due"].includes(s.status) && <Button size="sm" variant="outline" className="text-red-600 border-red-200 hover:bg-red-50" onClick={() => subAction(s, s.status === "active" ? "cancel" : "cancel_now", "Cancellation applied")}>Cancel</Button>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}

      {tab === "stripe" && <div className="max-w-2xl"><ConnectCard target={target} status={ov.stripe_connect} onChanged={reload} /></div>}

      {editing && <PlanDialog open key={editing.id || "new"} initial={editing} features={cat.saas_features} onClose={() => setEditing(null)} onSave={savePlan} />}
      <AddClientDialog open={adding} onClose={() => setAdding(false)} plans={ov.plans} testCards={cat.test_cards}
        onCreate={async (payload) => { await saas(target, "create_client", payload); toast.success("Client added and subscribed"); await reload(); }} />
    </div>
  );
}
