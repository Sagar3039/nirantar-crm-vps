import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Plus, Trash2, Star, Download, RefreshCw, Wallet as WalletIcon, AlertTriangle, ArrowDownLeft, ArrowUpRight, Loader2, Receipt, CreditCard, BarChart3 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { bill } from "@/lib/billingApi";
import {
  Panel, Loading, ErrorBox, Empty, Notice, Meter, StatusBadge, CardDialog, CardBrand, useAsync, TH, TD, TR,
  fmtUsd, fmtMicros, fmtDate, periodLabel, printInvoice,
} from "./shared";
import { Segmented, StatCard, StatusPill } from "@/components/app/kit";
import { cn } from "@/lib/utils";

const SELECT_CLS = "h-9 w-full rounded-lg border border-line-2 bg-surface-1 px-3 text-[13px] text-ink transition-colors hover:border-ink-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50";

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
      title="Payment Methods"
      desc="Your default card pays for your subscription, add-ons and wallet top-ups."
      flush
      actions={<Button size="sm" onClick={() => setAdding(true)} disabled={locked}><Plus aria-hidden="true" className="w-3.5 h-3.5" /> Add Card</Button>}
    >
      {methods.length === 0 ? (
        <Empty icon={CreditCard} title="No payment method on file" desc="Add a card to subscribe, top up your wallet or turn on auto-recharge." />
      ) : (
        <ul className="border-t border-line">
          {methods.map((m) => (
            <li key={m.id} className="flex min-h-14 items-center gap-3 border-b border-line px-5 py-2.5 last:border-b-0">
              <CardBrand brand={m.brand} />
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-2 text-[13.5px] font-medium capitalize text-ink">
                  <span className="tabular-nums">{m.brand} •••• {m.last4}</span>
                  {m.is_default && <StatusPill tone="neutral" dot={false}>Default</StatusPill>}
                </p>
                <p className="mt-0.5 text-[12px] text-ink-3 tabular-nums">Expires {String(m.exp_month).padStart(2, "0")}/{m.exp_year}{m.name ? ` · ${m.name}` : ""}</p>
              </div>
              {!m.is_default && (
                <Button size="sm" variant="ghost" disabled={busy === m.id || locked} onClick={() => act(m.id, "set_default_card", "Default card updated")}><Star aria-hidden="true" className="w-3.5 h-3.5" /> Make Default</Button>
              )}
              <Button size="sm" variant="ghost" aria-label={`Remove ${m.brand} ending ${m.last4}`} className="text-ink-3 hover:bg-red-500/10 hover:text-red-300" disabled={busy === m.id || locked} onClick={() => act(m.id, "remove_card", "Card removed")}>
                {busy === m.id ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />}
              </Button>
            </li>
          ))}
        </ul>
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
      title="Invoices"
      desc="Every charge attempt for this account. Failed payments stay open until paid."
      flush
      actions={
        <Segmented
          value={filter}
          onChange={setFilter}
          items={[{ key: "all", label: "All" }, { key: "paid", label: "Paid" }, { key: "open", label: "Open" }, { key: "void", label: "Void" }]}
        />
      }
    >
      {rows.length === 0 ? (
        <Empty icon={Receipt} title={filter === "all" ? "No invoices yet" : `No ${filter} invoices`} desc={filter === "all" ? "Invoices appear here after your first charge." : "Switch the filter to All to see every invoice."} />
      ) : (
        <div className="overflow-x-auto border-t border-line">
          <table className="w-full">
            <thead>
              <tr>
                <th className={TH}>Invoice</th><th className={TH}>Date</th><th className={TH}>Description</th><th className={TH}>Method</th><th className={cn(TH, "text-right")}>Amount</th><th className={TH}>Status</th><th className={TH}><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((inv) => (
                <tr key={inv.id} className={TR}>
                  <td className={cn(TD, "font-mono text-[12px] text-ink-3 whitespace-nowrap")}>{inv.number}</td>
                  <td className={cn(TD, "whitespace-nowrap tabular-nums")}>{fmtDate(inv.created_at)}</td>
                  <td className={cn(TD, "py-2 text-ink")}>{inv.description}{inv.failure_message && inv.status === "open" && <p className="text-[12px] text-red-300">{inv.failure_message}</p>}</td>
                  <td className={cn(TD, "whitespace-nowrap capitalize")}>{inv.payment_method ? `${inv.payment_method.brand} •••• ${inv.payment_method.last4}` : "-"}</td>
                  <td className={cn(TD, "text-right font-medium text-ink tabular-nums")}>{fmtUsd(inv.total_cents)}</td>
                  <td className={TD}><StatusBadge status={inv.status} /></td>
                  <td className={cn(TD, "text-right whitespace-nowrap")}>
                    <div className="flex items-center justify-end gap-1">
                      {inv.status === "open" && ["subscription", "saas"].includes(inv.type) && (
                        <Button size="sm" variant="outline" disabled={busy === inv.id} onClick={() => retry(inv)}>
                          {busy === inv.id ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw aria-hidden="true" className="w-3.5 h-3.5" />} Retry Payment
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" aria-label={`Download invoice ${inv.number}`} title="Download or print" onClick={() => printInvoice(inv, { billTo: account?.billing_details })}><Download aria-hidden="true" className="w-3.5 h-3.5" /></Button>
                    </div>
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
    <div className="flex flex-col gap-6">
      {low && (
        <Notice tone="amber" icon={AlertTriangle}>
          {balance <= 0 ? "Your wallet is empty." : "Your wallet balance is low."} {account.wallet.block_on_empty ? "Outbound messages are blocked until you add funds." : "Add funds or turn on auto-recharge to avoid interruptions."}
        </Notice>
      )}

      <div className="grid gap-3 md:grid-cols-3">
        <section className="panel flex flex-col p-5">
          <p className="flex items-center gap-1.5 text-[12.5px] font-medium text-ink-3"><WalletIcon aria-hidden="true" className="w-3.5 h-3.5 text-ink-4" /> {isAgency ? "Agency wallet" : "Wallet balance"}</p>
          <p className="mt-2 text-[26px] font-semibold leading-8 tracking-[-0.02em] text-ink tabular-nums">{fmtMicros(balance, 4)}</p>
          <p className="mt-1 text-[12px] text-ink-3">Pays for SMS, calls, email and premium actions.</p>
          <div className="mt-auto pt-4">
            <Button onClick={() => setTopUp(true)} className="w-full"><Plus aria-hidden="true" className="w-4 h-4" /> Add Funds</Button>
          </div>
        </section>
        <Panel title="Auto-Recharge" desc="Top up automatically so campaigns never stop mid-send." className="md:col-span-2" flush>
          <div className="border-t border-line px-5">
            <div className="flex items-center justify-between gap-4 py-3.5">
              <Label htmlFor="ar-enabled" className="text-[13px] font-medium text-ink">Top up my wallet automatically</Label>
              <Switch id="ar-enabled" checked={Boolean(ar.enabled)} onCheckedChange={(v) => setAr({ ...ar, enabled: v })} />
            </div>
            <div className={cn("grid grid-cols-2 gap-3 pb-4", !ar.enabled && "opacity-50 pointer-events-none")}>
              <div className="space-y-1.5">
                <Label htmlFor="ar-threshold" className="text-[12.5px] font-medium text-ink-2">When balance falls below ($)</Label>
                <Input id="ar-threshold" type="number" inputMode="decimal" min="5" className="tabular-nums" value={(ar.threshold_cents || 0) / 100} onChange={(e) => setAr({ ...ar, threshold_cents: Math.round(Number(e.target.value) * 100) })} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ar-amount" className="text-[12.5px] font-medium text-ink-2">Recharge by ($)</Label>
                <Input id="ar-amount" type="number" inputMode="decimal" min="10" className="tabular-nums" value={(ar.amount_cents || 0) / 100} onChange={(e) => setAr({ ...ar, amount_cents: Math.round(Number(e.target.value) * 100) })} />
              </div>
            </div>
            {ar.last_error && <p role="alert" className="-mt-2 pb-3 text-[12px] text-red-300">Last auto-recharge failed: {ar.last_error}</p>}
            <div className="flex items-center justify-between gap-4 border-t border-line py-3.5">
              <div>
                <Label htmlFor="ar-block" className="text-[13px] font-medium text-ink">Pause sending when the balance is empty</Label>
                <p className="mt-0.5 text-[12px] text-ink-3">SMS and email stop at $0 instead of going negative.</p>
              </div>
              <Switch id="ar-block" checked={account.wallet.block_on_empty} onCheckedChange={toggleBlock} />
            </div>
          </div>
          <div className="flex justify-end border-t border-line px-5 py-3">
            <Button size="sm" onClick={saveAr} disabled={savingAr}>{savingAr && <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" />} {savingAr ? "Saving…" : "Save Auto-Recharge"}</Button>
          </div>
        </Panel>
      </div>

      <Panel title="Transactions" desc="A permanent ledger of every credit and debit." flush>
        {loading ? <Loading /> : error ? <div className="px-5 pb-5"><ErrorBox message={error} onRetry={reloadTx} /></div> : (data.transactions.length === 0 ? (
          <Empty icon={WalletIcon} title="No transactions yet" desc="Top-ups and usage charges appear here." />
        ) : (
          <div className="overflow-x-auto border-t border-line">
            <table className="w-full">
              <thead><tr><th className={TH}>Date</th><th className={TH}>Type</th><th className={TH}>Description</th><th className={cn(TH, "text-right")}>Amount</th><th className={cn(TH, "text-right")}>Balance</th></tr></thead>
              <tbody>
                {data.transactions.map((t) => (
                  <tr key={t.id} className={TR}>
                    <td className={cn(TD, "whitespace-nowrap tabular-nums")}>{fmtDate(t.created_at, true)}</td>
                    <td className={TD}><span className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-ink-2">{t.amount_micros >= 0 ? <ArrowDownLeft aria-hidden="true" className="w-3 h-3 text-emerald-400" /> : <ArrowUpRight aria-hidden="true" className="w-3 h-3 text-ink-4" />}{TYPE_LABEL[t.type] || t.type}</span></td>
                    <td className={TD}>{t.description}</td>
                    <td className={cn(TD, "text-right tabular-nums", t.amount_micros >= 0 ? "text-emerald-300" : "text-ink")}>{t.amount_micros >= 0 ? "+" : ""}{fmtMicros(t.amount_micros)}</td>
                    <td className={cn(TD, "text-right tabular-nums text-ink-3")}>{fmtMicros(t.balance_after_micros)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </Panel>

      <Dialog open={topUp} onOpenChange={(v) => !busy && setTopUp(v)}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Add Funds to Wallet</DialogTitle><DialogDescription>Funds are available immediately.</DialogDescription></DialogHeader>
          <div role="radiogroup" aria-label="Amount" className="grid grid-cols-4 gap-2">
            {[1000, 2500, 5000, 10000].map((a) => {
              const sel = !custom && amount === a;
              return (
                <button key={a} type="button" role="radio" aria-checked={sel} onClick={() => { setAmount(a); setCustom(""); }}
                  className={cn("h-9 rounded-lg border text-[13px] font-medium tabular-nums transition-colors", sel ? "border-line-2 bg-surface-4 text-ink" : "border-line text-ink-2 hover:bg-surface-2 hover:text-ink")}>
                  {fmtUsd(a).replace(".00", "")}
                </button>
              );
            })}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="topup-custom" className="text-[12.5px] font-medium text-ink-2">Custom amount ($5 to $5,000)</Label>
            <Input id="topup-custom" type="number" inputMode="decimal" min="5" className="tabular-nums" value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="Other amount" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="topup-method" className="text-[12.5px] font-medium text-ink-2">Pay with</Label>
            {methods.length === 0 ? (
              <Button variant="outline" className="w-full" onClick={() => setNewCard(true)}><Plus aria-hidden="true" className="w-3.5 h-3.5" /> Add a Card First</Button>
            ) : (
              <select id="topup-method" value={pm} onChange={(e) => setPm(e.target.value)} className={SELECT_CLS}>
                {methods.map((m) => <option key={m.id} value={m.id}>{m.brand} •••• {m.last4}</option>)}
              </select>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setTopUp(false)} disabled={busy}>Cancel</Button>
            <Button onClick={doTopUp} disabled={busy || !pm || !(cents >= 500)}>{busy && <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" />} Pay {fmtUsd(cents || 0)}</Button>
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
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Label htmlFor="usage-period" className="text-[12.5px] font-medium text-ink-3">Period</Label>
          <select id="usage-period" value={idx} onChange={(e) => setIdx(Number(e.target.value))} className={cn(SELECT_CLS, "w-48")}>
            {data.periods.map((x, i) => <option key={x.period} value={i}>{periodLabel(x.period)}</option>)}
          </select>
        </div>
        <Button variant="outline" size="sm" onClick={reload}><RefreshCw aria-hidden="true" className="w-3.5 h-3.5" /> Refresh</Button>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <StatCard label="Total usage" value={fmtMicros(p.total_micros, 2)} hint={periodLabel(p.period)} />
        <StatCard label="Messages sent" value={((p.by_category.sms_outbound?.units || 0) + (p.by_category.whatsapp?.units || 0) + (p.by_category.email?.units || 0)).toLocaleString()} hint="SMS, WhatsApp and email" />
        <StatCard label="Call minutes" value={((p.by_category.call_outbound?.units || 0) + (p.by_category.call_inbound?.units || 0)).toLocaleString()} hint="Inbound and outbound" />
      </div>
      <Panel title="Usage by Type" desc="What was charged to the wallet this period.">
        {cats.length === 0 ? <Empty icon={BarChart3} title="No usage this period" desc="Charges appear here as messages and calls are sent." /> : (
          <div className="space-y-4">
            {cats.map(([cat, v]) => (
              <div key={cat}>
                <div className="mb-2 flex items-baseline justify-between gap-3 text-[12.5px]">
                  <span className="font-medium text-ink-2">{rateCard?.[cat]?.label || cat}</span>
                  <span className="tabular-nums text-ink-3">{v.units.toLocaleString()} {rateCard?.[cat]?.unit || "unit"}{v.units === 1 ? "" : "s"} · <span className="font-medium text-ink">{fmtMicros(v.cost_micros)}</span></span>
                </div>
                <Meter label={`${rateCard?.[cat]?.label || cat} share of usage`} pct={Math.max((v.cost_micros / max) * 100, 2)} tone="bg-primary" />
              </div>
            ))}
          </div>
        )}
      </Panel>
      {isAgency && accounts.length > 0 && (
        <Panel title="Usage by Sub-account" flush>
          <div className="overflow-x-auto border-t border-line">
            <table className="w-full">
              <thead><tr><th className={TH}>Sub-account</th><th className={cn(TH, "text-right")}>Units</th><th className={cn(TH, "text-right")}>Cost</th></tr></thead>
              <tbody>{accounts.map(([id, v]) => (
                <tr key={id} className={TR}><td className={cn(TD, "text-ink")}>{data.names?.[id] || id}</td><td className={cn(TD, "text-right tabular-nums")}>{v.units.toLocaleString()}</td><td className={cn(TD, "text-right tabular-nums")}>{fmtMicros(v.cost_micros)}</td></tr>
              ))}</tbody>
            </table>
          </div>
        </Panel>
      )}
      <Panel title="Rates" desc="Per-unit rates charged to the wallet.">
        <dl className="grid gap-x-8 sm:grid-cols-2">
          {Object.entries(rateCard || {}).map(([k, r]) => (
            <div key={k} className="flex justify-between gap-3 border-b border-line py-2 text-[13px]"><dt className="text-ink-2">{r.label}</dt><dd className="tabular-nums text-ink-3"><span className="text-ink">{fmtMicros(r.micros)}</span> / {r.unit}</dd></div>
          ))}
        </dl>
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
  const field = (id, label, props) => (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-[12.5px] font-medium text-ink-2">{label}</Label>
      <Input id={id} {...props} />
    </div>
  );
  return (
    <Panel title="Billing Details" desc="Shown on your invoices and receipts." flush>
      <div className="border-t border-line px-5 py-5">
        <div className="grid gap-x-4 gap-y-4 sm:grid-cols-2">
          {field("bd-name", "Company or name", { name: "organization", autoComplete: "organization", value: f.name || "", onChange: (e) => set("name", e.target.value) })}
          {field("bd-email", "Billing email", { type: "email", name: "email", autoComplete: "email", spellCheck: false, value: f.email || "", onChange: (e) => set("email", e.target.value) })}
          {field("bd-phone", "Phone", { type: "tel", name: "tel", autoComplete: "tel", value: f.phone || "", onChange: (e) => set("phone", e.target.value) })}
          {field("bd-tax", "Tax ID (GST / VAT)", { name: "tax-id", autoComplete: "off", spellCheck: false, className: "font-mono", value: f.tax_id || "", onChange: (e) => set("tax_id", e.target.value) })}
          <div className="sm:col-span-2">
            {field("bd-line1", "Address", { name: "address-line1", autoComplete: "address-line1", value: f.address?.line1 || "", onChange: (e) => setA("line1", e.target.value) })}
          </div>
          {field("bd-city", "City", { name: "address-level2", autoComplete: "address-level2", value: f.address?.city || "", onChange: (e) => setA("city", e.target.value) })}
          {field("bd-state", "State", { name: "address-level1", autoComplete: "address-level1", value: f.address?.state || "", onChange: (e) => setA("state", e.target.value) })}
          {field("bd-postal", "Postal code", { name: "postal-code", autoComplete: "postal-code", value: f.address?.postal_code || "", onChange: (e) => setA("postal_code", e.target.value) })}
          {field("bd-country", "Country (2-letter code)", { name: "country", autoComplete: "country", maxLength: 2, placeholder: "IN", className: "uppercase", value: f.address?.country || "", onChange: (e) => setA("country", e.target.value.toUpperCase()) })}
        </div>
      </div>
      <div className="flex justify-end border-t border-line px-5 py-3">
        <Button onClick={save} disabled={busy}>{busy && <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" />} {busy ? "Saving…" : "Save Details"}</Button>
      </div>
    </Panel>
  );
}
