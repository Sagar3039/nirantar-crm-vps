import { useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import { collection, getDocs, query, where } from "firebase/firestore";
import { toast } from "sonner";
import { Plus, Trash2, Pencil, Copy, Send, Ban, Loader2, FileText, Package, Link2, Repeat, Receipt, ExternalLink, Download, Banknote, Undo2, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { db } from "@/lib/firebase";
import { cn } from "@/lib/utils";
import { pay, subTarget, bill } from "@/lib/billingApi";
import { ConnectCard } from "@/components/billing/StripeConnectPanel";
import { Panel, Loading, ErrorBox, Empty, StatusBadge, useAsync, fmtUsd, fmtDate, printInvoice, TH, TD, TR } from "@/components/billing/shared";
import { Page, PageHeader, PageTabs, StatCard, StatGrid } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";

const payUrl = (type, token) => `${window.location.origin}/pay/${type}/${token}`;
const copy = async (text, ok = "Link copied") => { try { await navigator.clipboard.writeText(text); toast.success(ok); } catch { toast.error("Could not copy. Select and copy manually."); } };
const TABS = [
  { id: "transactions", label: "Transactions" }, { id: "invoices", label: "Invoices" }, { id: "products", label: "Products" },
  { id: "links", label: "Payment Links" }, { id: "subscriptions", label: "Subscriptions" }, { id: "settings", label: "Settings" },
];

/* shared form bits */
const LBL = "mb-1.5 block text-[12.5px] font-medium text-ink-2";
const SELECT = "h-9 w-full rounded-lg border border-line-2 bg-surface-1 px-2.5 text-sm text-ink transition-[border-color,box-shadow] hover:border-[#3e3e44] focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25";
const IconBtn = ({ label, className, ...props }) => (
  <Button aria-label={label} title={label} size="icon" variant="ghost" className={cn("h-8 w-8", className)} {...props} />
);
function StripeNotice({ children }) {
  return (
    <div className="mx-5 mb-4 flex items-start gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-300">
      <AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span>{children}</span>
    </div>
  );
}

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
    if (!(await confirmAction({ title: `Refund ${fmtUsd(t.amount_cents)}?`, description: "The full amount is returned to the customer's payment method.", confirmText: "Refund" }))) return;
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
    <Panel flush title="Transactions" desc="Every payment received from invoices, payment links and manual entries."
      actions={<Button size="sm" onClick={() => setManual({ amount: "", description: "", customer_name: "", method: "cash", status: "succeeded" })}><Banknote aria-hidden="true" /> Record Payment</Button>}>
      {data.length === 0 ? <div className="border-t border-line"><Empty icon={Receipt} title="No transactions yet" desc="Payments show up here as customers pay. Record cash or bank transfers by hand." /></div> : (
        <div className="overflow-x-auto"><table className="w-full">
          <thead><tr><th className={TH}>Date</th><th className={TH}>Description</th><th className={TH}>Customer</th><th className={TH}>Method</th><th className={cn(TH, "text-right")}>Amount</th><th className={TH}>Status</th><th className={TH}><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{data.map((t) => (
            <tr key={t.id} className={TR}>
              <td className={cn(TD, "whitespace-nowrap tabular-nums")}>{fmtDate(t.created_at, true)}</td>
              <td className={cn(TD, "text-ink")}>{t.description}{t.failure_message && <p className="text-[12px] text-red-300">{t.failure_message}</p>}</td>
              <td className={TD}>{t.customer_name || "—"}</td>
              <td className={cn(TD, "capitalize")}>{String(t.method || "—").replace(/_/g, " ")}</td>
              <td className={cn(TD, "text-right font-medium tabular-nums text-ink")}>{fmtUsd(t.amount_cents)}</td>
              <td className={TD}><StatusBadge status={t.status} /></td>
              <td className={cn(TD, "text-right")}>{t.status === "succeeded" && !t.legacy && <Button size="sm" variant="ghost" onClick={() => refund(t)}><Undo2 aria-hidden="true" /> Refund</Button>}</td>
            </tr>))}</tbody></table></div>
      )}
      <Dialog open={Boolean(manual)} onOpenChange={(v) => !v && !busy && setManual(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Record Payment</DialogTitle><DialogDescription>For cash, cheque or bank transfers received outside Stripe.</DialogDescription></DialogHeader>
          {manual && <div className="space-y-3">
            <div><Label htmlFor="mp-amount" className={LBL}>Amount ($)</Label><Input id="mp-amount" type="number" inputMode="decimal" min="0" value={manual.amount} onChange={(e) => setManual({ ...manual, amount: e.target.value })} /></div>
            <div><Label htmlFor="mp-desc" className={LBL}>Description</Label><Input id="mp-desc" autoComplete="off" value={manual.description} onChange={(e) => setManual({ ...manual, description: e.target.value })} /></div>
            <div><Label htmlFor="mp-cust" className={LBL}>Customer</Label><Input id="mp-cust" autoComplete="off" value={manual.customer_name} onChange={(e) => setManual({ ...manual, customer_name: e.target.value })} /></div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label htmlFor="mp-method" className={LBL}>Method</Label><select id="mp-method" value={manual.method} onChange={(e) => setManual({ ...manual, method: e.target.value })} className={SELECT}><option value="cash">Cash</option><option value="cheque">Cheque</option><option value="bank_transfer">Bank transfer</option><option value="other">Other</option></select></div>
              <div><Label htmlFor="mp-status" className={LBL}>Status</Label><select id="mp-status" value={manual.status} onChange={(e) => setManual({ ...manual, status: e.target.value })} className={SELECT}><option value="succeeded">Received</option><option value="pending">Pending</option></select></div>
            </div>
          </div>}
          <DialogFooter className="gap-2"><Button variant="ghost" onClick={() => setManual(null)} disabled={busy}>Cancel</Button><Button onClick={saveManual} disabled={busy || !(Number(manual?.amount) > 0)}>{busy && <Loader2 aria-hidden="true" className="animate-spin" />} Save Payment</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </Panel>
  );
}

/* ============================================================== line items */
function ItemsEditor({ items, setItems, products }) {
  const upd = (i, patch) => setItems(items.map((it, k) => (k === i ? { ...it, ...patch } : it)));
  return (
    <fieldset className="space-y-2">
      <legend className={LBL}>Line items</legend>
      {items.map((it, i) => (
        <div key={i} className="grid grid-cols-12 items-end gap-2">
          <div className="col-span-5"><Label htmlFor={`li-name-${i}`} className="sr-only">Item {i + 1} name</Label><Input id={`li-name-${i}`} autoComplete="off" value={it.name} onChange={(e) => upd(i, { name: e.target.value, product_id: null })} placeholder="Item name" /></div>
          <div className="col-span-2"><Label htmlFor={`li-qty-${i}`} className="sr-only">Quantity</Label><Input id={`li-qty-${i}`} type="number" inputMode="numeric" min="1" value={it.qty} onChange={(e) => upd(i, { qty: e.target.value })} placeholder="Qty" /></div>
          <div className="col-span-3"><Label htmlFor={`li-price-${i}`} className="sr-only">Price</Label><Input id={`li-price-${i}`} type="number" inputMode="decimal" min="0" value={it.price} onChange={(e) => upd(i, { price: e.target.value })} placeholder="Price ($)" /></div>
          <div className="col-span-2 flex gap-1">
            {products.length > 0 && <select aria-label="Fill from product" title="Fill from product" className={cn(SELECT, "px-1.5 text-[12.5px]")} value="" onChange={(e) => { const p = products.find((x) => x.id === e.target.value); if (p) upd(i, { name: p.name, price: String(p.price_cents / 100), product_id: p.id }); }}><option value="">Product…</option>{products.filter((p) => p.is_active).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}
            {items.length > 1 && <IconBtn label="Remove item" type="button" onClick={() => setItems(items.filter((_, k) => k !== i))} className="h-9 w-9 shrink-0 hover:text-red-300"><Trash2 aria-hidden="true" /></IconBtn>}
          </div>
        </div>
      ))}
      <Button type="button" size="sm" variant="ghost" onClick={() => setItems([...items, { name: "", qty: 1, price: "" }])}><Plus aria-hidden="true" /> Add Item</Button>
    </fieldset>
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
  const del = async (inv) => { if (!(await confirmAction({ title: `Delete invoice ${inv.number}?`, description: "The invoice is permanently deleted.", confirmText: "Delete Invoice" }))) return; try { await pay(accountId, "delete", { type: "invoice", id: inv.id }); toast.success("Invoice deleted"); reload(); } catch (e) { toast.error(e.message); } };
  const today = new Date().toISOString().slice(0, 10);
  const newInvoice = () => setEdit({ customer_name: "", customer_email: "", title: "Invoice", due_date: "", discount_percent: 0, tax_percent: 0, notes: "", items: [{ name: "", qty: 1, price: "" }] });

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  const t = edit ? totals(edit) : null;
  return (
    <Panel flush title="Invoices" desc="Send an invoice with a hosted page your customer can pay by card."
      actions={<Button size="sm" onClick={newInvoice}><Plus aria-hidden="true" /> New Invoice</Button>}>
      {!connected && <StripeNotice>Connect Stripe in the Settings tab so customers can pay online. You can still create invoices and record manual payments.</StripeNotice>}
      {data.invoices.length === 0 ? <div className="border-t border-line"><Empty icon={FileText} title="No invoices yet" desc="Create an invoice and send the payment link to your customer." /></div> : (
        <div className="overflow-x-auto"><table className="w-full">
          <thead><tr><th className={TH}>Number</th><th className={TH}>Customer</th><th className={TH}>Due</th><th className={cn(TH, "text-right")}>Total</th><th className={TH}>Status</th><th className={TH}><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{data.invoices.map((inv) => {
            const overdue = inv.status === "sent" && inv.due_date && inv.due_date < today;
            return (
              <tr key={inv.id} className={TR}>
                <td className={cn(TD, "font-mono text-[12.5px] text-ink")}>{inv.number}</td>
                <td className={cn(TD, "py-2")}><p className="text-ink">{inv.customer_name}</p><p className="text-[12px] text-ink-3">{inv.customer_email}</p></td>
                <td className={cn(TD, "whitespace-nowrap tabular-nums", overdue && "font-medium text-red-300")}>{inv.due_date ? fmtDate(inv.due_date) : "—"}{overdue && " · overdue"}</td>
                <td className={cn(TD, "text-right font-medium tabular-nums text-ink")}>{fmtUsd(inv.total_cents)}</td>
                <td className={TD}><StatusBadge status={inv.status} /></td>
                <td className={cn(TD, "whitespace-nowrap px-3 text-right")}>
                  {inv.status === "draft" && <Button size="sm" variant="outline" className="mr-1" onClick={() => act(inv, "send", "Invoice sent")}><Send aria-hidden="true" /> Send</Button>}
                  {["draft", "sent"].includes(inv.status) && <IconBtn label="Edit invoice" onClick={() => setEdit({ ...inv, items: fromApiItems(inv.items) })}><Pencil aria-hidden="true" /></IconBtn>}
                  {["sent", "paid"].includes(inv.status) && <IconBtn label="Copy payment link" onClick={() => copy(payUrl("invoice", inv.public_token))}><Copy aria-hidden="true" /></IconBtn>}
                  {["sent", "paid"].includes(inv.status) && <IconBtn label="Open payment page" onClick={() => window.open(payUrl("invoice", inv.public_token), "_blank")}><ExternalLink aria-hidden="true" /></IconBtn>}
                  {["draft", "sent"].includes(inv.status) && <IconBtn label="Mark as paid offline" onClick={() => act(inv, "record_payment", "Marked as paid", { method: "cash" })}><Banknote aria-hidden="true" /></IconBtn>}
                  <IconBtn label="Download invoice" onClick={() => printInvoice({ ...inv, lines: undefined }, { billTo: { name: inv.customer_name, email: inv.customer_email } })}><Download aria-hidden="true" /></IconBtn>
                  {["draft", "sent"].includes(inv.status) && <IconBtn label="Void invoice" onClick={() => act(inv, "void", "Invoice voided")}><Ban aria-hidden="true" /></IconBtn>}
                  {inv.status !== "paid" && <IconBtn label="Delete invoice" className="hover:text-red-300" onClick={() => del(inv)}><Trash2 aria-hidden="true" /></IconBtn>}
                </td>
              </tr>);
          })}</tbody></table></div>
      )}
      <Dialog open={Boolean(edit)} onOpenChange={(v) => !v && !busy && setEdit(null)}>
        <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
          <DialogHeader><DialogTitle>{edit?.id ? `Edit ${edit.number}` : "New Invoice"}</DialogTitle><DialogDescription>Add the customer, line items and any discount or tax.</DialogDescription></DialogHeader>
          {edit && <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div><Label htmlFor="inv-name" className={LBL}>Customer name</Label><Input id="inv-name" autoComplete="off" value={edit.customer_name} onChange={(e) => setEdit({ ...edit, customer_name: e.target.value })} /></div>
              <div><Label htmlFor="inv-email" className={LBL}>Customer email</Label><Input id="inv-email" autoComplete="off" spellCheck={false} type="email" value={edit.customer_email} onChange={(e) => setEdit({ ...edit, customer_email: e.target.value })} /></div>
              <div><Label htmlFor="inv-title" className={LBL}>Invoice title</Label><Input id="inv-title" autoComplete="off" value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} /></div>
              <div><Label htmlFor="inv-due" className={LBL}>Due date</Label><Input id="inv-due" type="date" value={edit.due_date || ""} onChange={(e) => setEdit({ ...edit, due_date: e.target.value })} /></div>
            </div>
            <ItemsEditor items={edit.items} setItems={(items) => setEdit({ ...edit, items })} products={data.products} />
            <div className="grid grid-cols-2 gap-3">
              <div><Label htmlFor="inv-disc" className={LBL}>Discount (%)</Label><Input id="inv-disc" type="number" inputMode="decimal" min="0" max="100" value={edit.discount_percent} onChange={(e) => setEdit({ ...edit, discount_percent: e.target.value })} /></div>
              <div><Label htmlFor="inv-tax" className={LBL}>Tax (%)</Label><Input id="inv-tax" type="number" inputMode="decimal" min="0" max="100" value={edit.tax_percent} onChange={(e) => setEdit({ ...edit, tax_percent: e.target.value })} /></div>
            </div>
            <div><Label htmlFor="inv-notes" className={LBL}>Notes</Label><Textarea id="inv-notes" rows={2} value={edit.notes || ""} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} /></div>
            <dl className="space-y-1 rounded-lg border border-line bg-surface-2 p-3 text-[13px] tabular-nums">
              <div className="flex justify-between text-ink-2"><dt>Subtotal</dt><dd>{fmtUsd(t.sub)}</dd></div>
              {t.disc > 0 && <div className="flex justify-between text-emerald-300"><dt>Discount</dt><dd>-{fmtUsd(t.disc)}</dd></div>}
              {t.tax > 0 && <div className="flex justify-between text-ink-2"><dt>Tax</dt><dd>{fmtUsd(t.tax)}</dd></div>}
              <div className="flex justify-between border-t border-line pt-1.5 font-semibold text-ink"><dt>Total</dt><dd>{fmtUsd(t.total)}</dd></div>
            </dl>
          </div>}
          <DialogFooter className="gap-2"><Button variant="ghost" onClick={() => setEdit(null)} disabled={busy}>Cancel</Button><Button onClick={save} disabled={busy}>{busy && <Loader2 aria-hidden="true" className="animate-spin" />} Save Invoice</Button></DialogFooter>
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
  const del = async (p) => { if (!(await confirmAction({ title: `Delete ${p.name}?`, description: "The product is permanently deleted.", confirmText: "Delete Product" }))) return; try { await pay(accountId, "delete", { type: "product", id: p.id }); reload(); } catch (e) { toast.error(e.message); } };
  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  const items = data.items;
  return (
    <Panel flush title="Products" desc="Reusable items for invoices and payment links. Recurring products create subscriptions."
      actions={<Button size="sm" onClick={() => setEdit({ name: "", description: "", price: "", interval: "one_time", is_active: true })}><Plus aria-hidden="true" /> New Product</Button>}>
      {items.length === 0 ? <div className="border-t border-line"><Empty icon={Package} title="No products yet" desc="Add the services or items you sell so you can reuse them on invoices." /></div> : (
        <div className="overflow-x-auto"><table className="w-full">
          <thead><tr><th className={TH}>Product</th><th className={cn(TH, "text-right")}>Price</th><th className={TH}>Billing</th><th className={TH}>Status</th><th className={TH}><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{items.map((p) => (
            <tr key={p.id} className={TR}>
              <td className={cn(TD, "py-2")}><p className="font-medium text-ink">{p.name}</p>{p.description && <p className="max-w-[48ch] truncate text-[12px] text-ink-3">{p.description}</p>}</td>
              <td className={cn(TD, "text-right font-medium tabular-nums text-ink")}>{fmtUsd(p.price_cents)}</td>
              <td className={TD}>{p.interval === "one_time" ? "One-time" : `Every ${p.interval}`}</td>
              <td className={TD}><StatusBadge status={p.is_active ? "active" : "inactive"} /></td>
              <td className={cn(TD, "whitespace-nowrap px-3 text-right")}>
                <IconBtn label={`Edit ${p.name}`} onClick={() => setEdit({ ...p, price: String(p.price_cents / 100) })}><Pencil aria-hidden="true" /></IconBtn>
                <IconBtn label={`Delete ${p.name}`} className="hover:text-red-300" onClick={() => del(p)}><Trash2 aria-hidden="true" /></IconBtn>
              </td>
            </tr>))}</tbody></table></div>
      )}
      <Dialog open={Boolean(edit)} onOpenChange={(v) => !v && !busy && setEdit(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>{edit?.id ? "Edit Product" : "New Product"}</DialogTitle><DialogDescription>Set a price and whether it bills once or repeats.</DialogDescription></DialogHeader>
          {edit && <div className="space-y-3">
            <div><Label htmlFor="pr-name" className={LBL}>Name</Label><Input id="pr-name" autoComplete="off" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></div>
            <div><Label htmlFor="pr-desc" className={LBL}>Description</Label><Textarea id="pr-desc" rows={2} value={edit.description || ""} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label htmlFor="pr-price" className={LBL}>Price ($)</Label><Input id="pr-price" type="number" inputMode="decimal" min="0" value={edit.price} onChange={(e) => setEdit({ ...edit, price: e.target.value })} /></div>
              <div><Label htmlFor="pr-int" className={LBL}>Billing</Label><select id="pr-int" value={edit.interval} onChange={(e) => setEdit({ ...edit, interval: e.target.value })} className={SELECT}><option value="one_time">One-time</option><option value="week">Weekly</option><option value="month">Monthly</option><option value="year">Yearly</option></select></div>
            </div>
            <div className="flex items-center justify-between rounded-lg border border-line px-3 py-2.5"><Label htmlFor="pr-active" className="text-[13px] text-ink-2">Available to sell</Label><Switch id="pr-active" checked={edit.is_active !== false} onCheckedChange={(v) => setEdit({ ...edit, is_active: v })} /></div>
          </div>}
          <DialogFooter className="gap-2"><Button variant="ghost" onClick={() => setEdit(null)} disabled={busy}>Cancel</Button><Button onClick={save} disabled={busy || !edit?.name?.trim()}>{busy && <Loader2 aria-hidden="true" className="animate-spin" />} Save Product</Button></DialogFooter>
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
  const del = async (l) => { if (!(await confirmAction({ title: `Delete ${l.name}?`, description: "The payment link is deleted and stops working.", confirmText: "Delete Link" }))) return; try { await pay(accountId, "delete", { type: "link", id: l.id }); reload(); } catch (e) { toast.error(e.message); } };
  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  return (
    <Panel flush title="Payment Links" desc="Share a link anywhere and get paid. No website needed."
      actions={<Button size="sm" onClick={() => setEdit({ name: "", is_active: true, items: [{ name: "", qty: 1, price: "" }] })}><Plus aria-hidden="true" /> New Link</Button>}>
      {!connected && <StripeNotice>Connect Stripe in Settings before sharing payment links.</StripeNotice>}
      {data.links.length === 0 ? <div className="border-t border-line"><Empty icon={Link2} title="No payment links yet" desc="Create a link for a product or a custom amount and share it with customers." /></div> : (
        <ul>{data.links.map((l) => (
          <li key={l.id} className={cn(TR, "flex flex-wrap items-center gap-3 px-5 py-2.5")}>
            <div className="min-w-48 flex-1"><p className="text-[13.5px] font-medium text-ink">{l.name}</p><p className="truncate text-[12px] text-ink-3">{l.items.map((i) => i.name).join(", ")}</p></div>
            <span className="w-24 text-right text-[13px] font-medium tabular-nums text-ink">{fmtUsd(l.total_cents)}</span>
            <Switch aria-label={l.is_active ? `Turn off ${l.name}` : `Turn on ${l.name}`} checked={l.is_active} onCheckedChange={() => toggle(l)} />
            <Button size="sm" variant="outline" onClick={() => copy(payUrl("link", l.public_token))}><Copy aria-hidden="true" /> Copy Link</Button>
            <span className="flex">
              <IconBtn label="Open payment link" onClick={() => window.open(payUrl("link", l.public_token), "_blank")}><ExternalLink aria-hidden="true" /></IconBtn>
              <IconBtn label="Edit payment link" onClick={() => setEdit({ ...l, items: fromApiItems(l.items) })}><Pencil aria-hidden="true" /></IconBtn>
              <IconBtn label="Delete payment link" className="hover:text-red-300" onClick={() => del(l)}><Trash2 aria-hidden="true" /></IconBtn>
            </span>
          </li>))}</ul>
      )}
      <Dialog open={Boolean(edit)} onOpenChange={(v) => !v && !busy && setEdit(null)}>
        <DialogContent className="max-w-xl">
          <DialogHeader><DialogTitle>{edit?.id ? "Edit Payment Link" : "New Payment Link"}</DialogTitle><DialogDescription>Name the link and add what the customer pays for.</DialogDescription></DialogHeader>
          {edit && <div className="space-y-4"><div><Label htmlFor="pl-name" className={LBL}>Link name</Label><Input id="pl-name" autoComplete="off" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></div><ItemsEditor items={edit.items} setItems={(items) => setEdit({ ...edit, items })} products={data.products} /></div>}
          <DialogFooter className="gap-2"><Button variant="ghost" onClick={() => setEdit(null)} disabled={busy}>Cancel</Button><Button onClick={save} disabled={busy}>{busy && <Loader2 aria-hidden="true" className="animate-spin" />} Save Link</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </Panel>
  );
}

/* ========================================================== subscriptions */
function SubscriptionsTab({ accountId }) {
  const { data, loading, error, reload } = useAsync(() => pay(accountId, "list", { type: "subscription" }), [accountId]);
  const cancel = async (s) => { if (!(await confirmAction({ title: `Cancel ${s.customer_name}'s subscription?`, description: `Their ${s.product_name} subscription is canceled and they are no longer charged.`, confirmText: "Cancel Subscription", cancelText: "Keep Subscription" }))) return; try { await pay(accountId, "cancel_subscription", { id: s.id }); toast.success("Subscription canceled"); reload(); } catch (e) { toast.error(e.message); } };
  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  return (
    <Panel flush title="Subscriptions" desc="Recurring purchases made through payment links with recurring products.">
      {data.items.length === 0 ? <div className="border-t border-line"><Empty icon={Repeat} title="No subscriptions yet" desc="Sell a recurring product through a payment link to start one." /></div> : (
        <div className="overflow-x-auto"><table className="w-full">
          <thead><tr><th className={TH}>Customer</th><th className={TH}>Product</th><th className={cn(TH, "text-right")}>Price</th><th className={TH}>Next billing</th><th className={TH}>Status</th><th className={TH}><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{data.items.map((s) => (
            <tr key={s.id} className={TR}>
              <td className={cn(TD, "py-2")}><p className="text-ink">{s.customer_name}</p><p className="text-[12px] text-ink-3">{s.customer_email}</p></td>
              <td className={TD}>{s.product_name}</td>
              <td className={cn(TD, "text-right tabular-nums text-ink")}>{fmtUsd(s.price_cents)} / {s.interval}</td>
              <td className={cn(TD, "tabular-nums")}>{s.status === "active" ? fmtDate(s.next_billing_at) : "—"}</td>
              <td className={TD}><StatusBadge status={s.status} /></td>
              <td className={cn(TD, "text-right")}>{s.status === "active" && <Button size="sm" variant="ghost" className="hover:text-red-300" onClick={() => cancel(s)}>Cancel Subscription</Button>}</td>
            </tr>))}</tbody></table></div>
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
  if (status.loading && !status.data) return <Page><PageHeader title="Payments" description="Loading…" /><Loading /></Page>;
  if (status.error) return <Page><PageHeader title="Payments" /><ErrorBox message={status.error} onRetry={status.reload} /></Page>;
  const { stripe_connect: sc, stats } = status.data;

  return (
    <Page>
      <PageHeader title="Payments" description="Invoices, payment links, products and transactions for this account.">
        <PageTabs items={TABS.map((t) => ({ key: t.id, label: t.label }))} value={tab} onChange={setTab} />
      </PageHeader>
      <StatGrid>
        <StatCard label="Collected" value={fmtUsd(stats.gross_cents)} hint={`${stats.transactions} payment${stats.transactions === 1 ? "" : "s"}`} />
        <StatCard label="Outstanding" value={fmtUsd(stats.outstanding_cents)} hint="Draft and sent invoices" />
        <StatCard label="Overdue Invoices" value={stats.overdue} hint={stats.overdue ? "Follow up on these" : "Nothing overdue"} />
        <StatCard label="Stripe" value={<span className="flex items-center gap-2 text-[18px]"><span aria-hidden="true" className={cn("h-2 w-2 rounded-full", sc.connected ? "bg-emerald-400" : "bg-amber-400")} />{sc.connected ? "Connected" : "Not connected"}</span>} hint={sc.connected ? "Test mode" : "Connect in Settings"} />
      </StatGrid>
      {tab === "transactions" && <TransactionsTab accountId={accountId} reloadStatus={status.reload} />}
      {tab === "invoices" && <InvoicesTab accountId={accountId} connected={sc.connected} reloadStatus={status.reload} />}
      {tab === "products" && <ProductsTab accountId={accountId} />}
      {tab === "links" && <LinksTab accountId={accountId} connected={sc.connected} />}
      {tab === "subscriptions" && <SubscriptionsTab accountId={accountId} />}
      {tab === "settings" && (
        <div className="max-w-2xl"><ConnectCard target={target} status={sc} who="this account"
          onChanged={async () => { await bill(target, "summary").catch(() => {}); status.reload(); }} /></div>
      )}
    </Page>
  );
}
