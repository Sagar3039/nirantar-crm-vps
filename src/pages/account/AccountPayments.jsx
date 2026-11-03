import { useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import { collection, getDocs, query, where } from "firebase/firestore";
import { toast } from "sonner";
import { Plus, Trash2, Pencil, Copy, Send, Ban, Loader2, FileText, Package, Link2, Repeat, Receipt, ExternalLink, Download, Banknote, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { db } from "@/lib/firebase";
import { pay, subTarget, bill } from "@/lib/billingApi";
import { ConnectCard } from "@/components/billing/StripeConnectPanel";
import { PageHeader, Panel, Loading, ErrorBox, Empty, StatusBadge, Stat, SubTabs, useAsync, fmtUsd, fmtDate, printInvoice } from "@/components/billing/shared";

const payUrl = (type, token) => `${window.location.origin}/pay/${type}/${token}`;
const copy = async (text, ok = "Link copied") => { try { await navigator.clipboard.writeText(text); toast.success(ok); } catch { toast.error("Could not copy. Select and copy manually."); } };
const TABS = [
  { id: "transactions", label: "Transactions" }, { id: "invoices", label: "Invoices" }, { id: "products", label: "Products" },
  { id: "links", label: "Payment Links" }, { id: "subscriptions", label: "Subscriptions" }, { id: "settings", label: "Settings" },
];

/* ============================================================ transactions */
function TransactionsTab({ accountId, reloadStatus }) {
  const { data, loading, error, reload } = useAsync(async () => {
    const [items, legacy] = await Promise.all([
      pay(accountId, "list", { type: "transaction" }),
      getDocs(query(collection(db, "Payment"), where("sub_account_id", "==", accountId))).then((s) => s.docs.map((d) => ({ id: `legacy_${d.id}`, legacy: true, ...d.data() }))).catch(() => []),
    ]);
    const old = legacy.map((p) => ({ id: p.id, legacy: true, description: p.description || "Manual payment", customer_name: "", amount_cents: Math.round(Number(p.amount || 0) * 100), status: p.status === "completed" ? "succeeded" : p.status || "pending", method: p.payment_method || "manual", created_at: p.created_date || p.created_at || "" }));
    return [...items.items, ...old].sort((a, b) => ((a.created_at || "") < (b.created_at || "") ? 1 : -1));
  }, [accountId]);
  const [manual, setManual] = useState(null);
  const [busy, setBusy] = useState(false);

  const refund = async (t) => {
    if (!window.confirm(`Refund ${fmtUsd(t.amount_cents)}?`)) return;
    try { await pay(accountId, "refund", { id: t.id }); toast.success("Payment refunded"); reload(); reloadStatus(); } catch (e) { toast.error(e.message); }
  };
  const saveManual = async () => {
    setBusy(true);
    try {
      await pay(accountId, "manual_payment", { item: { ...manual, amount_cents: Math.round(Number(manual.amount) * 100) } });
      toast.success("Payment recorded"); setManual(null); reload(); reloadStatus();
    } catch (e) { toast.error(e.message); } finally { setBusy(false); }
  };

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  return (
    <Panel title="Transactions" desc="Every payment received, from invoices, payment links and manual entries."
      actions={<Button size="sm" variant="outline" onClick={() => setManual({ amount: "", description: "", customer_name: "", method: "cash", status: "succeeded" })}><Banknote className="w-3.5 h-3.5" /> Record manual payment</Button>}>
      {data.length === 0 ? <Empty icon={Receipt} title="No transactions yet" desc="Payments will appear here as customers pay." /> : (
        <div className="overflow-x-auto"><table className="w-full text-sm">
          <thead><tr className="text-left text-[11px] uppercase tracking-wide text-slate-500 border-b border-slate-200"><th className="py-2 pr-3">Date</th><th className="pr-3">Description</th><th className="pr-3">Customer</th><th className="pr-3">Method</th><th className="pr-3 text-right">Amount</th><th className="pr-3">Status</th><th /></tr></thead>
          <tbody>{data.map((t) => (
            <tr key={t.id} className="border-b border-slate-100">
              <td className="py-2.5 pr-3 text-slate-600 whitespace-nowrap">{fmtDate(t.created_at, true)}</td>
              <td className="pr-3 text-slate-800">{t.description}{t.failure_message && <p className="text-xs text-red-600">{t.failure_message}</p>}</td>
              <td className="pr-3 text-slate-600">{t.customer_name || "-"}</td>
              <td className="pr-3 text-slate-600 capitalize">{String(t.method || "-").replace(/_/g, " ")}</td>
              <td className="pr-3 text-right font-semibold">{fmtUsd(t.amount_cents)}</td>
              <td className="pr-3"><StatusBadge status={t.status} /></td>
              <td className="text-right">{t.status === "succeeded" && !t.legacy && <Button size="sm" variant="ghost" onClick={() => refund(t)}><Undo2 className="w-3.5 h-3.5" /> Refund</Button>}</td>
            </tr>))}</tbody></table></div>
      )}
      <Dialog open={Boolean(manual)} onOpenChange={(v) => !v && !busy && setManual(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Record manual payment</DialogTitle><DialogDescription>For cash, cheque or bank transfers received outside Stripe.</DialogDescription></DialogHeader>
          {manual && <div className="space-y-3">
            <div><Label className="text-xs">Amount ($)</Label><Input type="number" min="0" value={manual.amount} onChange={(e) => setManual({ ...manual, amount: e.target.value })} /></div>
            <div><Label className="text-xs">Description</Label><Input value={manual.description} onChange={(e) => setManual({ ...manual, description: e.target.value })} /></div>
            <div><Label className="text-xs">Customer</Label><Input value={manual.customer_name} onChange={(e) => setManual({ ...manual, customer_name: e.target.value })} /></div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label className="text-xs">Method</Label><select value={manual.method} onChange={(e) => setManual({ ...manual, method: e.target.value })} className="w-full h-9 rounded-md border border-input bg-transparent px-2 text-sm"><option value="cash">Cash</option><option value="cheque">Cheque</option><option value="bank_transfer">Bank transfer</option><option value="other">Other</option></select></div>
              <div><Label className="text-xs">Status</Label><select value={manual.status} onChange={(e) => setManual({ ...manual, status: e.target.value })} className="w-full h-9 rounded-md border border-input bg-transparent px-2 text-sm"><option value="succeeded">Received</option><option value="pending">Pending</option></select></div>
            </div>
          </div>}
          <DialogFooter><Button variant="outline" onClick={() => setManual(null)} disabled={busy}>Cancel</Button><Button onClick={saveManual} disabled={busy || !(Number(manual?.amount) > 0)} className="bg-[#154D36] hover:bg-[#0f3a29]">{busy && <Loader2 className="w-4 h-4 animate-spin" />} Save</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </Panel>
  );
}

/* ============================================================== line items */
function ItemsEditor({ items, setItems, products }) {
  const upd = (i, patch) => setItems(items.map((it, k) => (k === i ? { ...it, ...patch } : it)));
  return (
    <div className="space-y-2">
      {items.map((it, i) => (
        <div key={i} className="grid grid-cols-12 gap-2 items-end">
          <div className="col-span-5"><Label className="text-[11px]">Item</Label><Input value={it.name} onChange={(e) => upd(i, { name: e.target.value, product_id: null })} placeholder="Name" /></div>
          <div className="col-span-2"><Label className="text-[11px]">Qty</Label><Input type="number" min="1" value={it.qty} onChange={(e) => upd(i, { qty: e.target.value })} /></div>
          <div className="col-span-3"><Label className="text-[11px]">Price ($)</Label><Input type="number" min="0" value={it.price} onChange={(e) => upd(i, { price: e.target.value })} /></div>
          <div className="col-span-2 flex gap-1">
            {products.length > 0 && <select title="Add product" className="h-9 w-full rounded-md border border-input text-xs px-1" value="" onChange={(e) => { const p = products.find((x) => x.id === e.target.value); if (p) upd(i, { name: p.name, price: String(p.price_cents / 100), product_id: p.id }); }}><option value="">Pick…</option>{products.filter((p) => p.is_active).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}
            {items.length > 1 && <Button type="button" size="icon" variant="ghost" onClick={() => setItems(items.filter((_, k) => k !== i))}><Trash2 className="w-3.5 h-3.5" /></Button>}
          </div>
        </div>
      ))}
      <Button type="button" size="sm" variant="outline" onClick={() => setItems([...items, { name: "", qty: 1, price: "" }])}><Plus className="w-3.5 h-3.5" /> Add item</Button>
    </div>
  );
}
const toApiItems = (items) => items.map((i) => ({ name: i.name, qty: Number(i.qty || 1), unit_cents: Math.round(Number(i.price || 0) * 100), product_id: i.product_id || null }));
const fromApiItems = (items) => items.map((i) => ({ name: i.name, qty: i.qty, price: String(i.unit_cents / 100), product_id: i.product_id }));

/* ================================================================ invoices */
function InvoicesTab({ accountId, connected, reloadStatus }) {
  const { data, loading, error, reload } = useAsync(async () => {
    const [inv, prod] = await Promise.all([pay(accountId, "list", { type: "invoice" }), pay(accountId, "list", { type: "product" })]);
    return { invoices: inv.items, products: prod.items };
  }, [accountId]);
  const [edit, setEdit] = useState(null);
  const [busy, setBusy] = useState(false);

  const totals = (e) => {
    const sub = toApiItems(e.items).reduce((s, i) => s + i.qty * i.unit_cents, 0);
    const disc = Math.round(sub * (Number(e.discount_percent || 0) / 100));
    const tax = Math.round((sub - disc) * (Number(e.tax_percent || 0) / 100));
    return { sub, disc, tax, total: sub - disc + tax };
  };
  const save = async () => {
    setBusy(true);
    try {
      await pay(accountId, "save", { type: "invoice", id: edit.id || null, item: { ...edit, items: toApiItems(edit.items), discount_percent: Number(edit.discount_percent || 0), tax_percent: Number(edit.tax_percent || 0) } });
      toast.success("Invoice saved"); setEdit(null); reload();
    } catch (e) { toast.error(e.message); } finally { setBusy(false); }
  };
  const act = async (inv, op, ok, payload) => {
    try { await pay(accountId, "invoice_action", { id: inv.id, op, payload }); toast.success(ok); reload(); reloadStatus(); if (op === "send") copy(payUrl("invoice", inv.public_token), "Invoice sent - payment link copied"); } catch (e) { toast.error(e.message); }
  };
  const del = async (inv) => { if (!window.confirm(`Delete ${inv.number}?`)) return; try { await pay(accountId, "delete", { type: "invoice", id: inv.id }); toast.success("Invoice deleted"); reload(); } catch (e) { toast.error(e.message); } };
  const today = new Date().toISOString().slice(0, 10);

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  const t = edit ? totals(edit) : null;
  return (
    <Panel title="Invoices" desc="Send an invoice with a hosted payment page your customer can pay by card."
      actions={<Button size="sm" className="bg-[#154D36] hover:bg-[#0f3a29]" onClick={() => setEdit({ customer_name: "", customer_email: "", title: "Invoice", due_date: "", discount_percent: 0, tax_percent: 0, notes: "", items: [{ name: "", qty: 1, price: "" }] })}><Plus className="w-3.5 h-3.5" /> New invoice</Button>}>
      {!connected && <div className="mb-4 text-xs bg-amber-50 border border-amber-200 text-amber-800 rounded-lg px-3 py-2">Connect Stripe in the Settings tab so customers can pay online. You can still create invoices and record manual payments.</div>}
      {data.invoices.length === 0 ? <Empty icon={FileText} title="No invoices yet" desc="Create your first invoice." /> : (
        <div className="overflow-x-auto"><table className="w-full text-sm">
          <thead><tr className="text-left text-[11px] uppercase tracking-wide text-slate-500 border-b border-slate-200"><th className="py-2 pr-3">Number</th><th className="pr-3">Customer</th><th className="pr-3">Due</th><th className="pr-3 text-right">Total</th><th className="pr-3">Status</th><th /></tr></thead>
          <tbody>{data.invoices.map((inv) => {
            const overdue = inv.status === "sent" && inv.due_date && inv.due_date < today;
            return (
              <tr key={inv.id} className="border-b border-slate-100">
                <td className="py-2.5 pr-3 font-mono text-xs">{inv.number}</td>
                <td className="pr-3"><p className="text-slate-900">{inv.customer_name}</p><p className="text-xs text-slate-500">{inv.customer_email}</p></td>
                <td className={`pr-3 whitespace-nowrap ${overdue ? "text-red-600 font-semibold" : "text-slate-600"}`}>{inv.due_date ? fmtDate(inv.due_date) : "-"}{overdue && " (overdue)"}</td>
                <td className="pr-3 text-right font-semibold">{fmtUsd(inv.total_cents)}</td>
                <td className="pr-3"><StatusBadge status={inv.status} /></td>
                <td className="text-right whitespace-nowrap">
                  {["draft", "sent"].includes(inv.status) && <Button size="sm" variant="ghost" title="Edit" onClick={() => setEdit({ ...inv, items: fromApiItems(inv.items) })}><Pencil className="w-3.5 h-3.5" /></Button>}
                  {inv.status === "draft" && <Button size="sm" variant="ghost" title="Send" onClick={() => act(inv, "send", "Invoice sent")}><Send className="w-3.5 h-3.5" /></Button>}
                  {["sent", "paid"].includes(inv.status) && <Button size="sm" variant="ghost" title="Copy payment link" onClick={() => copy(payUrl("invoice", inv.public_token))}><Copy className="w-3.5 h-3.5" /></Button>}
                  {["sent", "paid"].includes(inv.status) && <Button size="sm" variant="ghost" title="Open payment page" onClick={() => window.open(payUrl("invoice", inv.public_token), "_blank")}><ExternalLink className="w-3.5 h-3.5" /></Button>}
                  {["draft", "sent"].includes(inv.status) && <Button size="sm" variant="ghost" title="Record offline payment" onClick={() => act(inv, "record_payment", "Marked as paid", { method: "cash" })}><Banknote className="w-3.5 h-3.5" /></Button>}
                  <Button size="sm" variant="ghost" title="Download" onClick={() => printInvoice({ ...inv, lines: undefined }, { billTo: { name: inv.customer_name, email: inv.customer_email } })}><Download className="w-3.5 h-3.5" /></Button>
                  {["draft", "sent"].includes(inv.status) && <Button size="sm" variant="ghost" title="Void" onClick={() => act(inv, "void", "Invoice voided")}><Ban className="w-3.5 h-3.5" /></Button>}
                  {inv.status !== "paid" && <Button size="sm" variant="ghost" className="text-red-600" title="Delete" onClick={() => del(inv)}><Trash2 className="w-3.5 h-3.5" /></Button>}
                </td>
              </tr>);
          })}</tbody></table></div>
      )}
      <Dialog open={Boolean(edit)} onOpenChange={(v) => !v && !busy && setEdit(null)}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>{edit?.id ? `Edit ${edit.number}` : "New invoice"}</DialogTitle></DialogHeader>
          {edit && <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div><Label className="text-xs">Customer name</Label><Input value={edit.customer_name} onChange={(e) => setEdit({ ...edit, customer_name: e.target.value })} /></div>
              <div><Label className="text-xs">Customer email</Label><Input type="email" value={edit.customer_email} onChange={(e) => setEdit({ ...edit, customer_email: e.target.value })} /></div>
              <div><Label className="text-xs">Invoice title</Label><Input value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} /></div>
              <div><Label className="text-xs">Due date</Label><Input type="date" value={edit.due_date || ""} onChange={(e) => setEdit({ ...edit, due_date: e.target.value })} /></div>
            </div>
            <ItemsEditor items={edit.items} setItems={(items) => setEdit({ ...edit, items })} products={data.products} />
            <div className="grid grid-cols-2 gap-3">
              <div><Label className="text-xs">Discount (%)</Label><Input type="number" min="0" max="100" value={edit.discount_percent} onChange={(e) => setEdit({ ...edit, discount_percent: e.target.value })} /></div>
              <div><Label className="text-xs">Tax (%)</Label><Input type="number" min="0" max="100" value={edit.tax_percent} onChange={(e) => setEdit({ ...edit, tax_percent: e.target.value })} /></div>
            </div>
            <div><Label className="text-xs">Notes</Label><Textarea rows={2} value={edit.notes || ""} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} /></div>
            <div className="text-sm bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-1">
              <div className="flex justify-between"><span>Subtotal</span><span>{fmtUsd(t.sub)}</span></div>
              {t.disc > 0 && <div className="flex justify-between text-emerald-700"><span>Discount</span><span>-{fmtUsd(t.disc)}</span></div>}
              {t.tax > 0 && <div className="flex justify-between"><span>Tax</span><span>{fmtUsd(t.tax)}</span></div>}
              <div className="flex justify-between font-bold border-t border-slate-200 pt-1"><span>Total</span><span>{fmtUsd(t.total)}</span></div>
            </div>
          </div>}
          <DialogFooter><Button variant="outline" onClick={() => setEdit(null)} disabled={busy}>Cancel</Button><Button onClick={save} disabled={busy} className="bg-[#154D36] hover:bg-[#0f3a29]">{busy && <Loader2 className="w-4 h-4 animate-spin" />} Save invoice</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </Panel>
  );
}

/* ================================================================ products */
function ProductsTab({ accountId }) {
  const { data, loading, error, reload } = useAsync(() => pay(accountId, "list", { type: "product" }), [accountId]);
  const [edit, setEdit] = useState(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try { await pay(accountId, "save", { type: "product", id: edit.id || null, item: { ...edit, price_cents: Math.round(Number(edit.price) * 100) } }); toast.success("Product saved"); setEdit(null); reload(); }
    catch (e) { toast.error(e.message); } finally { setBusy(false); }
  };
  const del = async (p) => { if (!window.confirm(`Delete ${p.name}?`)) return; try { await pay(accountId, "delete", { type: "product", id: p.id }); reload(); } catch (e) { toast.error(e.message); } };
  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  const items = data.items;
  return (
    <Panel title="Products" desc="Reusable items for invoices and payment links. Recurring products create subscriptions."
      actions={<Button size="sm" className="bg-[#154D36] hover:bg-[#0f3a29]" onClick={() => setEdit({ name: "", description: "", price: "", interval: "one_time", is_active: true })}><Plus className="w-3.5 h-3.5" /> New product</Button>}>
      {items.length === 0 ? <Empty icon={Package} title="No products yet" desc="Add the services or items you sell." /> : (
        <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-3">{items.map((p) => (
          <div key={p.id} className="border border-slate-200 rounded-xl p-4">
            <div className="flex justify-between items-start"><h4 className="font-semibold text-slate-900 text-sm">{p.name}</h4>{!p.is_active && <StatusBadge status="inactive" />}</div>
            <p className="text-xs text-slate-500 mt-1 min-h-8">{p.description || "-"}</p>
            <p className="mt-2 font-bold">{fmtUsd(p.price_cents)}<span className="text-xs font-normal text-slate-500">{p.interval === "one_time" ? " one-time" : ` / ${p.interval}`}</span></p>
            <div className="flex gap-1 mt-3"><Button size="sm" variant="outline" onClick={() => setEdit({ ...p, price: String(p.price_cents / 100) })}><Pencil className="w-3.5 h-3.5" /> Edit</Button><Button size="sm" variant="ghost" className="text-red-600" onClick={() => del(p)}><Trash2 className="w-3.5 h-3.5" /></Button></div>
          </div>))}</div>
      )}
      <Dialog open={Boolean(edit)} onOpenChange={(v) => !v && !busy && setEdit(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>{edit?.id ? "Edit product" : "New product"}</DialogTitle></DialogHeader>
          {edit && <div className="space-y-3">
            <div><Label className="text-xs">Name</Label><Input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></div>
            <div><Label className="text-xs">Description</Label><Textarea rows={2} value={edit.description || ""} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label className="text-xs">Price ($)</Label><Input type="number" min="0" value={edit.price} onChange={(e) => setEdit({ ...edit, price: e.target.value })} /></div>
              <div><Label className="text-xs">Billing</Label><select value={edit.interval} onChange={(e) => setEdit({ ...edit, interval: e.target.value })} className="w-full h-9 rounded-md border border-input bg-transparent px-2 text-sm"><option value="one_time">One-time</option><option value="week">Weekly</option><option value="month">Monthly</option><option value="year">Yearly</option></select></div>
            </div>
            <div className="flex items-center justify-between"><span className="text-xs">Available to sell</span><Switch checked={edit.is_active !== false} onCheckedChange={(v) => setEdit({ ...edit, is_active: v })} /></div>
          </div>}
          <DialogFooter><Button variant="outline" onClick={() => setEdit(null)} disabled={busy}>Cancel</Button><Button onClick={save} disabled={busy || !edit?.name?.trim()} className="bg-[#154D36] hover:bg-[#0f3a29]">{busy && <Loader2 className="w-4 h-4 animate-spin" />} Save</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </Panel>
  );
}

/* ============================================================ payment links */
function LinksTab({ accountId, connected }) {
  const { data, loading, error, reload } = useAsync(async () => {
    const [l, p] = await Promise.all([pay(accountId, "list", { type: "link" }), pay(accountId, "list", { type: "product" })]);
    return { links: l.items, products: p.items };
  }, [accountId]);
  const [edit, setEdit] = useState(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try { await pay(accountId, "save", { type: "link", id: edit.id || null, item: { name: edit.name, is_active: edit.is_active, items: toApiItems(edit.items) } }); toast.success("Payment link saved"); setEdit(null); reload(); }
    catch (e) { toast.error(e.message); } finally { setBusy(false); }
  };
  const toggle = async (l) => { try { await pay(accountId, "save", { type: "link", id: l.id, item: { ...l, is_active: !l.is_active } }); reload(); } catch (e) { toast.error(e.message); } };
  const del = async (l) => { if (!window.confirm(`Delete ${l.name}?`)) return; try { await pay(accountId, "delete", { type: "link", id: l.id }); reload(); } catch (e) { toast.error(e.message); } };
  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  return (
    <Panel title="Payment links" desc="Share a link anywhere and get paid. No website needed."
      actions={<Button size="sm" className="bg-[#154D36] hover:bg-[#0f3a29]" onClick={() => setEdit({ name: "", is_active: true, items: [{ name: "", qty: 1, price: "" }] })}><Plus className="w-3.5 h-3.5" /> New link</Button>}>
      {!connected && <div className="mb-4 text-xs bg-amber-50 border border-amber-200 text-amber-800 rounded-lg px-3 py-2">Connect Stripe in Settings before sharing payment links.</div>}
      {data.links.length === 0 ? <Empty icon={Link2} title="No payment links yet" desc="Create a link for a product or a custom amount." /> : (
        <div className="divide-y divide-slate-100">{data.links.map((l) => (
          <div key={l.id} className="py-3 flex items-center gap-3 flex-wrap">
            <div className="flex-1 min-w-48"><p className="font-semibold text-sm text-slate-900">{l.name}</p><p className="text-xs text-slate-500">{l.items.map((i) => i.name).join(", ")}</p></div>
            <span className="font-bold text-sm">{fmtUsd(l.total_cents)}</span>
            <Switch checked={l.is_active} onCheckedChange={() => toggle(l)} />
            <Button size="sm" variant="outline" onClick={() => copy(payUrl("link", l.public_token))}><Copy className="w-3.5 h-3.5" /> Copy</Button>
            <Button size="sm" variant="ghost" onClick={() => window.open(payUrl("link", l.public_token), "_blank")}><ExternalLink className="w-3.5 h-3.5" /></Button>
            <Button size="sm" variant="ghost" onClick={() => setEdit({ ...l, items: fromApiItems(l.items) })}><Pencil className="w-3.5 h-3.5" /></Button>
            <Button size="sm" variant="ghost" className="text-red-600" onClick={() => del(l)}><Trash2 className="w-3.5 h-3.5" /></Button>
          </div>))}</div>
      )}
      <Dialog open={Boolean(edit)} onOpenChange={(v) => !v && !busy && setEdit(null)}>
        <DialogContent className="max-w-xl">
          <DialogHeader><DialogTitle>{edit?.id ? "Edit payment link" : "New payment link"}</DialogTitle></DialogHeader>
          {edit && <div className="space-y-3"><div><Label className="text-xs">Link name</Label><Input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></div><ItemsEditor items={edit.items} setItems={(items) => setEdit({ ...edit, items })} products={data.products} /></div>}
          <DialogFooter><Button variant="outline" onClick={() => setEdit(null)} disabled={busy}>Cancel</Button><Button onClick={save} disabled={busy} className="bg-[#154D36] hover:bg-[#0f3a29]">{busy && <Loader2 className="w-4 h-4 animate-spin" />} Save</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </Panel>
  );
}

/* ========================================================== subscriptions */
function SubscriptionsTab({ accountId }) {
  const { data, loading, error, reload } = useAsync(() => pay(accountId, "list", { type: "subscription" }), [accountId]);
  const cancel = async (s) => { if (!window.confirm(`Cancel ${s.customer_name}'s ${s.product_name} subscription?`)) return; try { await pay(accountId, "cancel_subscription", { id: s.id }); toast.success("Subscription canceled"); reload(); } catch (e) { toast.error(e.message); } };
  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  return (
    <Panel title="Subscriptions" desc="Recurring purchases created from payment links with recurring products.">
      {data.items.length === 0 ? <Empty icon={Repeat} title="No subscriptions yet" desc="Sell a recurring product through a payment link to start one." /> : (
        <div className="overflow-x-auto"><table className="w-full text-sm">
          <thead><tr className="text-left text-[11px] uppercase tracking-wide text-slate-500 border-b border-slate-200"><th className="py-2 pr-3">Customer</th><th className="pr-3">Product</th><th className="pr-3 text-right">Price</th><th className="pr-3">Next billing</th><th className="pr-3">Status</th><th /></tr></thead>
          <tbody>{data.items.map((s) => (
            <tr key={s.id} className="border-b border-slate-100"><td className="py-2.5 pr-3"><p>{s.customer_name}</p><p className="text-xs text-slate-500">{s.customer_email}</p></td><td className="pr-3">{s.product_name}</td><td className="pr-3 text-right">{fmtUsd(s.price_cents)} / {s.interval}</td><td className="pr-3 text-slate-600">{s.status === "active" ? fmtDate(s.next_billing_at) : "-"}</td><td className="pr-3"><StatusBadge status={s.status} /></td><td className="text-right">{s.status === "active" && <Button size="sm" variant="ghost" className="text-red-600" onClick={() => cancel(s)}>Cancel</Button>}</td></tr>))}</tbody></table></div>
      )}
    </Panel>
  );
}

/* ================================================================== page */
export default function AccountPayments() {
  const { accountId } = useParams();
  const target = useMemo(() => subTarget(accountId), [accountId]);
  const [tab, setTab] = useState("transactions");
  const status = useAsync(() => pay(accountId, "status"), [accountId]);
  if (status.loading && !status.data) return <div className="p-6"><Loading /></div>;
  if (status.error) return <div className="p-6"><ErrorBox message={status.error} onRetry={status.reload} /></div>;
  const { stripe_connect: sc, stats } = status.data;

  return (
    <div className="p-6">
      <PageHeader title="Payments" desc="Invoices, payment links, products and transactions." />
      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-5">
        <Stat label="Collected" value={fmtUsd(stats.gross_cents)} sub={`${stats.transactions} payment${stats.transactions === 1 ? "" : "s"}`} />
        <Stat label="Outstanding" value={fmtUsd(stats.outstanding_cents)} sub="Draft + sent invoices" />
        <Stat label="Overdue invoices" value={stats.overdue} tone={stats.overdue ? "text-red-600" : undefined} />
        <Stat label="Stripe" value={sc.connected ? "Connected" : "Not connected"} tone={sc.connected ? "text-emerald-700" : "text-amber-700"} sub={sc.connected ? "Test mode" : "Connect in Settings"} />
      </div>
      <SubTabs tabs={TABS} value={tab} onChange={setTab} />
      {tab === "transactions" && <TransactionsTab accountId={accountId} reloadStatus={status.reload} />}
      {tab === "invoices" && <InvoicesTab accountId={accountId} connected={sc.connected} reloadStatus={status.reload} />}
      {tab === "products" && <ProductsTab accountId={accountId} />}
      {tab === "links" && <LinksTab accountId={accountId} connected={sc.connected} />}
      {tab === "subscriptions" && <SubscriptionsTab accountId={accountId} />}
      {tab === "settings" && (
        <div className="max-w-2xl"><ConnectCard target={target} status={sc} who="this account"
          onChanged={async () => { await bill(target, "summary").catch(() => {}); status.reload(); }} /></div>
      )}
    </div>
  );
}
