import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Plus, Trash2, Star, Download, RefreshCw, Wallet as WalletIcon, AlertTriangle, ArrowDownLeft, ArrowUpRight, Loader2, Receipt } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { bill } from "@/lib/billingApi";
import {
  Panel, Loading, ErrorBox, Empty, StatusBadge, Stat, CardDialog, CardBrand, useAsync,
  fmtUsd, fmtMicros, fmtDate, periodLabel, printInvoice,
} from "./shared";

/* ============================================================ payment methods */
export function PaymentMethodsPanel({ target, methods, testCards, reload, locked = false }) {
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(null);

  const act = async (id, action, ok) => {
    setBusy(id);
    try {
      await bill(target, action, { paymentMethodId: id });
      toast.success(ok);
      await reload();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Panel
      title="Payment methods"
      desc="The default card is charged for your subscription, add-ons and wallet top-ups."
      actions={<Button size="sm" onClick={() => setAdding(true)} disabled={locked} className="bg-[#154D36] hover:bg-[#0f3a29]"><Plus className="w-3.5 h-3.5" /> Add card</Button>}
    >
      {methods.length === 0 ? (
        <Empty title="No payment method on file" desc="Add a card to subscribe, top up your wallet or enable auto-recharge." />
      ) : (
        <div className="divide-y divide-slate-100">
          {methods.map((m) => (
            <div key={m.id} className="flex items-center gap-3 py-3">
              <CardBrand brand={m.brand} />
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold text-slate-900 capitalize">{m.brand} •••• {m.last4} {m.is_default && <span className="ml-2 text-[10px] bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-full px-2 py-0.5 font-bold">DEFAULT</span>}</p>
                <p className="text-xs text-slate-500">Expires {String(m.exp_month).padStart(2, "0")}/{m.exp_year}{m.name ? ` · ${m.name}` : ""}</p>
              </div>
              {!m.is_default && (
                <Button size="sm" variant="ghost" disabled={busy === m.id || locked} onClick={() => act(m.id, "set_default_card", "Default card updated")}><Star className="w-3.5 h-3.5" /> Make default</Button>
              )}
              <Button size="sm" variant="ghost" className="text-red-600 hover:text-red-700 hover:bg-red-50" disabled={busy === m.id || locked} onClick={() => act(m.id, "remove_card", "Card removed")}>
                {busy === m.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
              </Button>
            </div>
          ))}
        </div>
      )}
      <CardDialog
        open={adding}
        onClose={() => setAdding(false)}
        testCards={testCards}
        onSubmit={async (card) => {
          await bill(target, "add_card", { card, makeDefault: methods.length === 0 });
          toast.success("Card added");
          await reload();
        }}
      />
    </Panel>
  );
}

/* ================================================================== invoices */
export function InvoicesPanel({ target, account, onChanged }) {
  const { data, loading, error, reload } = useAsync(() => bill(target, "invoices"), [target.agencyId, target.accountId]);
  const [filter, setFilter] = useState("all");
  const [busy, setBusy] = useState(null);

  const retry = async (inv) => {
    setBusy(inv.id);
    try {
      await bill(target, "retry_payment");
      toast.success("Payment succeeded");
      await reload();
      onChanged?.();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(null);
    }
  };

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  const all = data.invoices || [];
  const rows = filter === "all" ? all : all.filter((i) => i.status === filter);

  return (
    <Panel
      title="Billing history"
      desc="Every charge attempt for this account. Failed payments stay open until paid."
      actions={
        <div className="flex gap-1">
          {["all", "paid", "open", "void"].map((f) => (
            <button key={f} onClick={() => setFilter(f)} className={`text-[11px] font-semibold px-2.5 py-1 rounded-full border capitalize ${filter === f ? "bg-[#154D36] text-white border-[#154D36]" : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"}`}>{f}</button>
          ))}
        </div>
      }
    >
      {rows.length === 0 ? (
        <Empty icon={Receipt} title="No invoices yet" desc="Invoices appear here after your first charge." />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-wide text-slate-500 border-b border-slate-200">
                <th className="py-2 pr-3">Invoice</th><th className="pr-3">Date</th><th className="pr-3">Description</th><th className="pr-3">Method</th><th className="pr-3 text-right">Amount</th><th className="pr-3">Status</th><th />
              </tr>
            </thead>
            <tbody>
              {rows.map((inv) => (
                <tr key={inv.id} className="border-b border-slate-100 align-top">
                  <td className="py-2.5 pr-3 font-mono text-xs text-slate-700">{inv.number}</td>
                  <td className="pr-3 text-slate-600 whitespace-nowrap">{fmtDate(inv.created_at)}</td>
                  <td className="pr-3 text-slate-800">{inv.description}{inv.failure_message && inv.status === "open" && <p className="text-xs text-red-600">{inv.failure_message}</p>}</td>
                  <td className="pr-3 text-slate-600 whitespace-nowrap">{inv.payment_method ? `${inv.payment_method.brand} •••• ${inv.payment_method.last4}` : "-"}</td>
                  <td className="pr-3 text-right font-semibold">{fmtUsd(inv.total_cents)}</td>
                  <td className="pr-3"><StatusBadge status={inv.status} /></td>
                  <td className="text-right whitespace-nowrap">
                    {inv.status === "open" && ["subscription", "saas"].includes(inv.type) && (
                      <Button size="sm" variant="outline" disabled={busy === inv.id} onClick={() => retry(inv)}>
                        {busy === inv.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />} Retry
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" title="Download / print" onClick={() => printInvoice(inv, { billTo: account?.billing_details })}><Download className="w-3.5 h-3.5" /></Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

/* =================================================================== wallet */
const TYPE_LABEL = { topup: "Top-up", auto_recharge: "Auto-recharge", usage: "Usage", adjustment: "Adjustment", refund: "Refund" };

export function WalletPanel({ target, account, methods, testCards, rateCard, reload, isAgency }) {
  const { data, loading, error, reload: reloadTx } = useAsync(() => bill(target, "transactions"), [target.agencyId, target.accountId, account.wallet.balance_micros]);
  const [topUp, setTopUp] = useState(false);
  const [amount, setAmount] = useState(2500);
  const [custom, setCustom] = useState("");
  const [pm, setPm] = useState("");
  const [newCard, setNewCard] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ar, setAr] = useState(account.wallet.auto_recharge);
  const [savingAr, setSavingAr] = useState(false);

  useEffect(() => setAr(account.wallet.auto_recharge), [account.wallet.auto_recharge]);
  useEffect(() => { setPm(account.default_payment_method_id || methods[0]?.id || ""); }, [account.default_payment_method_id, methods]);

  const balance = account.wallet.balance_micros;
  const low = balance < 5e6;
  const cents = custom ? Math.round(Number(custom) * 100) : amount;

  const doTopUp = async () => {
    setBusy(true);
    try {
      await bill(target, "top_up", { amountCents: cents, paymentMethodId: pm });
      toast.success(`${fmtUsd(cents)} added to wallet`);
      setTopUp(false); setCustom("");
      await reload(); reloadTx();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };

  const saveAr = async () => {
    setSavingAr(true);
    try {
      await bill(target, "auto_recharge", { settings: { enabled: ar.enabled, threshold_cents: Number(ar.threshold_cents), amount_cents: Number(ar.amount_cents) } });
      toast.success(ar.enabled ? "Auto-recharge enabled" : "Auto-recharge disabled");
      await reload();
    } catch (e) {
      toast.error(e.message);
      setAr(account.wallet.auto_recharge);
    } finally {
      setSavingAr(false);
    }
  };

  const toggleBlock = async (v) => {
    try {
      await bill(target, "wallet_options", { options: { block_on_empty: v } });
      await reload();
    } catch (e) { toast.error(e.message); }
  };

  return (
    <div className="space-y-5">
      <div className="grid md:grid-cols-3 gap-4">
        <div className="md:col-span-1 bg-gradient-to-br from-[#154D36] to-[#0f3a29] text-white rounded-xl p-5">
          <p className="text-[11px] uppercase tracking-wide text-emerald-100/80 flex items-center gap-1.5"><WalletIcon className="w-3.5 h-3.5" /> {isAgency ? "Agency wallet" : "Wallet balance"}</p>
          <p className="text-3xl font-bold mt-2">{fmtMicros(balance, 4)}</p>
          <p className="text-xs text-emerald-100/80 mt-1">Pays for SMS, calls, email and premium actions</p>
          <Button onClick={() => setTopUp(true)} className="mt-4 bg-white text-[#154D36] hover:bg-emerald-50 w-full"><Plus className="w-4 h-4" /> Add funds</Button>
        </div>
        <Panel title="Auto-recharge" desc="Never run out of balance mid-campaign." className="md:col-span-2">
          <div className="flex items-center justify-between mb-3">
            <span className="text-sm text-slate-700">Automatically top up my wallet</span>
            <Switch checked={Boolean(ar.enabled)} onCheckedChange={(v) => setAr({ ...ar, enabled: v })} />
          </div>
          <div className={`grid grid-cols-2 gap-3 ${ar.enabled ? "" : "opacity-50 pointer-events-none"}`}>
            <div>
              <Label className="text-xs">When balance falls below ($)</Label>
              <Input type="number" min="5" value={(ar.threshold_cents || 0) / 100} onChange={(e) => setAr({ ...ar, threshold_cents: Math.round(Number(e.target.value) * 100) })} />
            </div>
            <div>
              <Label className="text-xs">Recharge by ($)</Label>
              <Input type="number" min="10" value={(ar.amount_cents || 0) / 100} onChange={(e) => setAr({ ...ar, amount_cents: Math.round(Number(e.target.value) * 100) })} />
            </div>
          </div>
          {ar.last_error && <p className="text-xs text-red-600 mt-2">Last auto-recharge failed: {ar.last_error}</p>}
          <div className="flex items-center justify-between mt-4 pt-3 border-t border-slate-100">
            <div>
              <p className="text-sm text-slate-700">Pause sending when balance is empty</p>
              <p className="text-[11px] text-slate-500">SMS and email are blocked at $0 instead of going negative.</p>
            </div>
            <Switch checked={account.wallet.block_on_empty} onCheckedChange={toggleBlock} />
          </div>
          <div className="flex justify-end mt-3">
            <Button size="sm" onClick={saveAr} disabled={savingAr} className="bg-[#154D36] hover:bg-[#0f3a29]">{savingAr && <Loader2 className="w-3.5 h-3.5 animate-spin" />} Save auto-recharge</Button>
          </div>
        </Panel>
      </div>

      {low && (
        <div className="flex items-center gap-2 text-xs bg-amber-50 border border-amber-200 text-amber-800 rounded-lg px-3 py-2">
          <AlertTriangle className="w-4 h-4 shrink-0" /> {balance <= 0 ? "Your wallet is empty." : "Your wallet balance is low."} {account.wallet.block_on_empty ? "Outbound messages will be blocked until you add funds." : "Add funds or enable auto-recharge to avoid interruptions."}
        </div>
      )}

      <Panel title="Wallet transactions" desc="Immutable ledger of every credit and debit.">
        {loading ? <Loading /> : error ? <ErrorBox message={error} onRetry={reloadTx} /> : (data.transactions.length === 0 ? (
          <Empty title="No transactions yet" desc="Top-ups and usage charges will be listed here." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-[11px] uppercase tracking-wide text-slate-500 border-b border-slate-200"><th className="py-2 pr-3">Date</th><th className="pr-3">Type</th><th className="pr-3">Description</th><th className="pr-3 text-right">Amount</th><th className="text-right">Balance</th></tr></thead>
              <tbody>
                {data.transactions.map((t) => (
                  <tr key={t.id} className="border-b border-slate-100">
                    <td className="py-2 pr-3 text-slate-600 whitespace-nowrap">{fmtDate(t.created_at, true)}</td>
                    <td className="pr-3"><span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-700">{t.amount_micros >= 0 ? <ArrowDownLeft className="w-3 h-3 text-emerald-600" /> : <ArrowUpRight className="w-3 h-3 text-slate-500" />}{TYPE_LABEL[t.type] || t.type}</span></td>
                    <td className="pr-3 text-slate-700">{t.description}{t.category && rateCard?.[t.category] ? "" : ""}</td>
                    <td className={`pr-3 text-right font-mono text-xs ${t.amount_micros >= 0 ? "text-emerald-700" : "text-slate-800"}`}>{t.amount_micros >= 0 ? "+" : ""}{fmtMicros(t.amount_micros)}</td>
                    <td className="text-right font-mono text-xs text-slate-500">{fmtMicros(t.balance_after_micros)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </Panel>

      <Dialog open={topUp} onOpenChange={(v) => !busy && setTopUp(v)}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Add funds to wallet</DialogTitle><DialogDescription>Funds are available immediately.</DialogDescription></DialogHeader>
          <div className="grid grid-cols-4 gap-2">
            {[1000, 2500, 5000, 10000].map((a) => (
              <button key={a} onClick={() => { setAmount(a); setCustom(""); }} className={`py-2 rounded-lg border text-sm font-semibold ${!custom && amount === a ? "border-[#154D36] bg-emerald-50 text-[#154D36]" : "border-slate-200 hover:bg-slate-50"}`}>{fmtUsd(a).replace(".00", "")}</button>
            ))}
          </div>
          <div><Label className="text-xs">Custom amount ($5 – $5,000)</Label><Input type="number" min="5" value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="Other amount" /></div>
          <div>
            <Label className="text-xs">Pay with</Label>
            {methods.length === 0 ? (
              <Button variant="outline" className="w-full mt-1" onClick={() => setNewCard(true)}><Plus className="w-3.5 h-3.5" /> Add a card first</Button>
            ) : (
              <select value={pm} onChange={(e) => setPm(e.target.value)} className="w-full h-9 rounded-md border border-input bg-transparent px-2 text-sm mt-1">
                {methods.map((m) => <option key={m.id} value={m.id}>{m.brand} •••• {m.last4}</option>)}
              </select>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setTopUp(false)} disabled={busy}>Cancel</Button>
            <Button onClick={doTopUp} disabled={busy || !pm || !(cents >= 500)} className="bg-[#154D36] hover:bg-[#0f3a29]">{busy && <Loader2 className="w-4 h-4 animate-spin" />} Pay {fmtUsd(cents || 0)}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <CardDialog open={newCard} onClose={() => setNewCard(false)} testCards={testCards}
        onSubmit={async (card) => { await bill(target, "add_card", { card, makeDefault: true }); toast.success("Card added"); await reload(); }} />
    </div>
  );
}

/* ==================================================================== usage */
export function UsagePanel({ target, rateCard, isAgency }) {
  const { data, loading, error, reload } = useAsync(() => bill(target, "usage", { periods: 6 }), [target.agencyId, target.accountId]);
  const [idx, setIdx] = useState(0);
  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  const p = data.periods[idx];
  const cats = Object.entries(p.by_category || {}).sort((a, b) => b[1].cost_micros - a[1].cost_micros);
  const accounts = Object.entries(p.by_account || {}).sort((a, b) => b[1].cost_micros - a[1].cost_micros);
  const max = Math.max(...cats.map(([, v]) => v.cost_micros), 1);

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <select value={idx} onChange={(e) => setIdx(Number(e.target.value))} className="h-9 rounded-md border border-input bg-white px-3 text-sm">
          {data.periods.map((x, i) => <option key={x.period} value={i}>{periodLabel(x.period)}</option>)}
        </select>
        <Button variant="outline" size="sm" onClick={reload}><RefreshCw className="w-3.5 h-3.5" /> Refresh</Button>
      </div>
      <div className="grid sm:grid-cols-3 gap-4">
        <Stat label="Total usage" value={fmtMicros(p.total_micros, 2)} sub={periodLabel(p.period)} />
        <Stat label="Messages sent" value={((p.by_category.sms_outbound?.units || 0) + (p.by_category.whatsapp?.units || 0) + (p.by_category.email?.units || 0)).toLocaleString()} sub="SMS + WhatsApp + email" />
        <Stat label="Call minutes" value={((p.by_category.call_outbound?.units || 0) + (p.by_category.call_inbound?.units || 0)).toLocaleString()} sub="Inbound + outbound" />
      </div>
      <Panel title="Usage by type" desc="What was charged to the wallet this period.">
        {cats.length === 0 ? <Empty title="No usage this period" desc="Charges appear here as messages and calls are sent." /> : (
          <div className="space-y-3">
            {cats.map(([cat, v]) => (
              <div key={cat}>
                <div className="flex justify-between text-xs mb-1">
                  <span className="font-semibold text-slate-800">{rateCard?.[cat]?.label || cat}</span>
                  <span className="text-slate-600">{v.units.toLocaleString()} {rateCard?.[cat]?.unit || "unit"}{v.units === 1 ? "" : "s"} · <b>{fmtMicros(v.cost_micros)}</b></span>
                </div>
                <div className="h-2 bg-slate-100 rounded-full overflow-hidden"><div className="h-full bg-[#154D36] rounded-full" style={{ width: `${Math.max((v.cost_micros / max) * 100, 2)}%` }} /></div>
              </div>
            ))}
          </div>
        )}
      </Panel>
      {isAgency && accounts.length > 0 && (
        <Panel title="Usage by sub-account">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-[11px] uppercase tracking-wide text-slate-500 border-b border-slate-200"><th className="py-2">Sub-account</th><th className="text-right">Units</th><th className="text-right">Cost</th></tr></thead>
            <tbody>{accounts.map(([id, v]) => (
              <tr key={id} className="border-b border-slate-100"><td className="py-2 text-slate-800">{data.names?.[id] || id}</td><td className="text-right">{v.units.toLocaleString()}</td><td className="text-right font-mono text-xs">{fmtMicros(v.cost_micros)}</td></tr>
            ))}</tbody>
          </table>
        </Panel>
      )}
      <Panel title="Rates" desc="Per-unit rates charged to the wallet.">
        <div className="grid sm:grid-cols-2 gap-x-8 gap-y-1.5 text-sm">
          {Object.entries(rateCard || {}).map(([k, r]) => (
            <div key={k} className="flex justify-between border-b border-slate-100 py-1.5"><span className="text-slate-700">{r.label}</span><span className="font-mono text-xs text-slate-600">{fmtMicros(r.micros)} / {r.unit}</span></div>
          ))}
        </div>
      </Panel>
    </div>
  );
}

/* ================================================================== details */
export function BillingDetailsPanel({ target, account, reload }) {
  const d = account.billing_details || {};
  const [f, setF] = useState({ ...d, address: { ...(d.address || {}) } });
  const [busy, setBusy] = useState(false);
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const setA = (k, v) => setF((x) => ({ ...x, address: { ...x.address, [k]: v } }));
  const save = async () => {
    setBusy(true);
    try { await bill(target, "update_details", { details: f }); toast.success("Billing details saved"); await reload(); }
    catch (e) { toast.error(e.message); } finally { setBusy(false); }
  };
  return (
    <Panel title="Billing details" desc="Shown on your invoices and receipts.">
      <div className="grid sm:grid-cols-2 gap-3">
        <div><Label className="text-xs">Company / name</Label><Input value={f.name || ""} onChange={(e) => set("name", e.target.value)} /></div>
        <div><Label className="text-xs">Billing email</Label><Input type="email" value={f.email || ""} onChange={(e) => set("email", e.target.value)} /></div>
        <div><Label className="text-xs">Phone</Label><Input value={f.phone || ""} onChange={(e) => set("phone", e.target.value)} /></div>
        <div><Label className="text-xs">Tax ID (GST / VAT)</Label><Input value={f.tax_id || ""} onChange={(e) => set("tax_id", e.target.value)} /></div>
        <div className="sm:col-span-2"><Label className="text-xs">Address</Label><Input value={f.address?.line1 || ""} onChange={(e) => setA("line1", e.target.value)} /></div>
        <div><Label className="text-xs">City</Label><Input value={f.address?.city || ""} onChange={(e) => setA("city", e.target.value)} /></div>
        <div><Label className="text-xs">State</Label><Input value={f.address?.state || ""} onChange={(e) => setA("state", e.target.value)} /></div>
        <div><Label className="text-xs">Postal code</Label><Input value={f.address?.postal_code || ""} onChange={(e) => setA("postal_code", e.target.value)} /></div>
        <div><Label className="text-xs">Country (2-letter code)</Label><Input maxLength={2} value={f.address?.country || ""} onChange={(e) => setA("country", e.target.value.toUpperCase())} placeholder="IN" /></div>
      </div>
      <div className="flex justify-end mt-4"><Button onClick={save} disabled={busy} className="bg-[#154D36] hover:bg-[#0f3a29]">{busy && <Loader2 className="w-4 h-4 animate-spin" />} Save details</Button></div>
    </Panel>
  );
}
