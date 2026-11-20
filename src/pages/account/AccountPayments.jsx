import { useEffect, useMemo, useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { collection, getDocs, limit, query, where } from "firebase/firestore";
import { toast } from "sonner";
import {
  Plus, Trash2, Pencil, Copy, Send, Ban, Loader2, FileText, Package, Link2, Repeat, Receipt, ExternalLink, Download, Banknote, Undo2,
  AlertTriangle, FileSignature, Tag, CheckCircle2, ArrowRightLeft, Pause, Play, X, Lock,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import RequestAccessButton from "@/components/access/RequestAccessButton";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { db } from "@/lib/firebase";
import { cn } from "@/lib/utils";
import { payHub, saveBase64Pdf } from "@/lib/billingApi";
import { SubAccountStripeConnect } from "@/components/billing/StripeConnectPanel";
import { Panel, Loading, ErrorBox, useAsync, fmtUsd, fmtDate, TH, TD, TR } from "@/components/billing/shared";
import {
  Page, PageHeader, PageTabs, StatCard, StatGrid, EmptyState, StatusPill, Toolbar, SearchInput, Field, NativeSelect, Pagination, FormDialog,
} from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";

/* ================================================================ helpers */
const TABS = [
  { key: "transactions", label: "Transactions" }, { key: "invoices", label: "Invoices" }, { key: "estimates", label: "Estimates" },
  { key: "products", label: "Products" }, { key: "links", label: "Payment Links" }, { key: "subscriptions", label: "Subscriptions" },
  { key: "coupons", label: "Coupons" }, { key: "settings", label: "Settings" },
];
const TONE = {
  succeeded: "green", paid: "green", active: "green", accepted: "green", invoiced: "green",
  sent: "blue", trialing: "blue", recurring: "blue", open: "blue",
  past_due: "amber", pending: "amber", partially_refunded: "amber", partially_paid: "amber", overdue: "amber", expired: "amber",
  failed: "red", canceled: "red", unpaid: "red", declined: "red",
  draft: "neutral", void: "neutral", refunded: "neutral", inactive: "neutral",
};
const LABEL = { past_due: "Past due", partially_refunded: "Part refunded", partially_paid: "Part paid", trialing: "Trial" };
/** Why a payment needs a look (server: billing/payments.js settleInvoice). */
const REVIEW = { underpaid: "Paid less than the total", overpaid: "Paid more than the total", currency_mismatch: "Paid in another currency", duplicate_payment: "Paid twice: refund this one", paid_after_void: "Paid after it was voided: refund it" };
/** Test-mode money (mock test cards, Stripe test keys) is not counted as revenue. */
const isTestPayment = (t) => t.mode === "test" || t.livemode === false;
const Status = ({ s }) => {
  const l = LABEL[s] || String(s || "-").replace(/_/g, " ");
  return <StatusPill tone={TONE[s] || "neutral"}>{l.charAt(0).toUpperCase() + l.slice(1)}</StatusPill>;
};
const copy = async (text, ok = "Link copied") => { try { await navigator.clipboard.writeText(text); toast.success(ok); } catch { toast.error("Could not copy. Select and copy the link manually."); } };
const pageUrl = (type, token) => `${window.location.origin}/pay/${type}/${token}`;
const today = () => new Date().toISOString().slice(0, 10);
const addDaysYmd = (ymd, days) => new Date(Date.parse(`${ymd}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
const dollars = (cents) => (cents == null ? "" : String(cents / 100));
const toCents = (v) => Math.round(Number(v || 0) * 100);
const intervalLabel = (interval, count = 1) => (interval === "one_time" ? "One-time" : count > 1 ? `Every ${count} ${interval}s` : `${{ day: "Daily", week: "Weekly", month: "Monthly", year: "Yearly" }[interval] || interval}`);
const IconBtn = ({ label, className, ...props }) => (
  <Button aria-label={label} title={label} size="icon" variant="ghost" className={cn("h-8 w-8", className)} {...props} />
);
function Notice({ children }) {
  return (
    <div className="mx-5 mb-4 flex items-start gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-300">
      <AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" /><span>{children}</span>
    </div>
  );
}
function usePaged(rows, size = 20) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(size);
  useEffect(() => { setPage(1); }, [rows.length]);
  const slice = rows.slice((page - 1) * pageSize, page * pageSize);
  const footer = rows.length > pageSize || page > 1
    ? <div className="border-t border-line px-5 py-3"><Pagination page={page} pageSize={pageSize} total={rows.length} onPageChange={setPage} onPageSizeChange={(n) => { setPageSize(n); setPage(1); }} /></div>
    : null;
  return { slice, footer };
}
const run = async (fn, ok) => { try { const r = await fn(); if (ok) toast.success(ok); return r ?? true; } catch (e) { toast.error(e.message); return null; } };
const reportDelivery = (d) => {
  if (!d) return;
  if (d.email && !d.email.ok) toast.warning(`Email not sent: ${d.email.error}`);
  if (d.sms && !d.sms.ok) toast.warning(`SMS not sent: ${d.sms.error}`);
  const okTo = [d.email?.ok && `email (${d.email.to})`, d.sms?.ok && `SMS (${d.sms.to})`].filter(Boolean);
  if (okTo.length) toast.success(`Sent by ${okTo.join(" and ")}`);
};
const Th = ({ children, right }) => <th className={cn(TH, right && "text-right")}>{children}</th>;

/* ========================================================== contacts picker */
function useContacts(accountId, enabled) {
  const [list, setList] = useState(null);
  useEffect(() => {
    if (!enabled || list) return;
    getDocs(query(collection(db, "Contact"), where("sub_account_id", "==", accountId), limit(1000)))
      .then((s) => setList(s.docs.map((d) => ({ id: d.id, ...d.data() }))))
      .catch(() => setList([]));
  }, [accountId, enabled, list]);
  return list || [];
}
const contactName = (c) => `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.name || c.email || c.phone || "Contact";
function ContactPicker({ accountId, value, onPick }) {
  const [q, setQ] = useState("");
  const contacts = useContacts(accountId, true);
  const matches = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (s.length < 2) return [];
    return contacts.filter((c) => [contactName(c), c.email, c.phone].some((v) => String(v || "").toLowerCase().includes(s))).slice(0, 6);
  }, [q, contacts]);
  return (
    <div className="space-y-1.5">
      <SearchInput value={q} onChange={setQ} placeholder={value ? "Change contact…" : "Search contacts by name, email or phone…"} size="sm" aria-label="Search contacts" />
      {matches.length > 0 && (
        <ul className="max-h-44 overflow-y-auto rounded-lg border border-line bg-surface-2">
          {matches.map((c) => (
            <li key={c.id}>
              <button type="button" className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-[13px] text-ink-2 transition-colors hover:bg-surface-3 focus-visible:bg-surface-3" onClick={() => { onPick(c); setQ(""); }}>
                <span className="truncate text-ink">{contactName(c)}</span><span className="truncate text-[12px] text-ink-3">{c.email || c.phone}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ============================================================== line items */
function ItemsEditor({ items, setItems, products }) {
  const upd = (i, patch) => setItems(items.map((it, k) => (k === i ? { ...it, ...patch } : it)));
  const active = products.filter((p) => p.is_active);
  return (
    <fieldset className="space-y-2">
      <legend className="mb-1.5 block text-[12.5px] font-medium text-ink-2">Line items</legend>
      {items.map((it, i) => (
        <div key={i} className="grid grid-cols-12 items-center gap-2">
          <Input aria-label={`Item ${i + 1} name`} className="col-span-5" autoComplete="off" value={it.name} onChange={(e) => upd(i, { name: e.target.value, product_id: null })} placeholder="Item name" />
          <Input aria-label={`Item ${i + 1} quantity`} className="col-span-2" type="number" inputMode="numeric" min="1" value={it.qty} onChange={(e) => upd(i, { qty: e.target.value })} placeholder="Qty" />
          <Input aria-label={`Item ${i + 1} price`} className="col-span-2" type="number" inputMode="decimal" min="0" step="0.01" value={it.price} onChange={(e) => upd(i, { price: e.target.value })} placeholder="Price" />
          <div className="col-span-3 flex gap-1">
            {active.length > 0 && (
              <NativeSelect aria-label={`Fill item ${i + 1} from a product`} size="md" value="" onChange={(e) => { const p = active.find((x) => x.id === e.target.value); if (p) upd(i, { name: p.name, price: dollars(p.price_cents), product_id: p.id }); }}>
                <option value="">Product…</option>
                {active.map((p) => <option key={p.id} value={p.id}>{p.name}{p.interval !== "one_time" ? ` (${intervalLabel(p.interval, p.interval_count).toLowerCase()})` : ""}</option>)}
              </NativeSelect>
            )}
            {items.length > 1 && <IconBtn type="button" label={`Remove item ${i + 1}`} onClick={() => setItems(items.filter((_, k) => k !== i))} className="h-9 w-9 shrink-0 hover:text-red-300"><Trash2 aria-hidden="true" /></IconBtn>}
          </div>
        </div>
      ))}
      <Button type="button" size="sm" variant="ghost" onClick={() => setItems([...items, { name: "", qty: 1, price: "" }])}><Plus aria-hidden="true" /> Add Item</Button>
    </fieldset>
  );
}
const toApiItems = (items) => items.map((i) => ({ name: i.name, qty: Number(i.qty || 1), unit_cents: toCents(i.price), product_id: i.product_id || null }));
const fromApiItems = (items) => items.map((i) => ({ name: i.name, qty: i.qty, price: dollars(i.unit_cents), product_id: i.product_id }));
function previewTotals(e, taxRates) {
  const sub = toApiItems(e.items).reduce((s, i) => s + i.qty * i.unit_cents, 0);
  const disc = Math.round(sub * (Number(e.discount_percent || 0) / 100));
  const rate = taxRates.find((r) => r.id === e.tax_rate_id);
  const tax = Math.round((sub - disc) * ((rate ? rate.percent : 0) / 100));
  return { sub, disc, tax, total: sub - disc + tax, rate };
}
function TotalsBox({ t, couponNote }) {
  return (
    <dl className="space-y-1 rounded-lg border border-line bg-surface-2 p-3 text-[13px] tabular-nums">
      <div className="flex justify-between text-ink-2"><dt>Subtotal</dt><dd>{fmtUsd(t.sub)}</dd></div>
      {t.disc > 0 && <div className="flex justify-between text-emerald-300"><dt>Discount</dt><dd>-{fmtUsd(t.disc)}</dd></div>}
      {t.tax > 0 && <div className="flex justify-between text-ink-2"><dt>{t.rate?.name || "Tax"} ({t.rate?.percent}%)</dt><dd>{fmtUsd(t.tax)}</dd></div>}
      <div className="flex justify-between border-t border-line pt-1.5 font-semibold text-ink"><dt>Total{couponNote ? " before coupon" : ""}</dt><dd>{fmtUsd(t.total)}</dd></div>
    </dl>
  );
}

/* ====================================================== shared doc editor */
/** Invoice + estimate form (customer, items, discount, tax rate, coupon, notes; invoices: due date + repeat). */
function DocDialog({ kind, accountId, edit, setEdit, products, settings, onSaved }) {
  const [busy, setBusy] = useState(false);
  const taxRates = settings?.tax_rates || [];
  if (!edit) return null;
  const t = previewTotals(edit, taxRates);
  const set = (patch) => setEdit({ ...edit, ...patch });
  const rec = edit.recurring;
  const save = async () => {
    setBusy(true);
    const item = {
      customer_name: edit.customer_name, customer_email: edit.customer_email, customer_phone: edit.customer_phone, contact_id: edit.contact_id || null,
      title: edit.title, items: toApiItems(edit.items), discount_percent: Number(edit.discount_percent || 0), tax_rate_id: edit.tax_rate_id || null,
      coupon_code: edit.coupon_code || null, notes: edit.notes,
      ...(kind === "invoice" ? { due_date: edit.due_date || null, recurring: rec?.enabled ? rec : null } : { expires_on: edit.expires_on || null }),
    };
    const r = await run(() => payHub(accountId, "save", { type: kind, id: edit.id || null, item }), kind === "invoice" ? (rec?.enabled && !edit.id ? "Recurring invoice scheduled" : "Invoice saved") : "Estimate saved");
    setBusy(false);
    if (r) { setEdit(null); onSaved(); }
  };
  const label = kind === "invoice" ? "Invoice" : "Estimate";
  return (
    <FormDialog open onOpenChange={(v) => !v && !busy && setEdit(null)} size="lg" title={edit.id ? `Edit ${edit.number === "RECURRING" ? "Recurring Invoice" : edit.number}` : `New ${label}`}
      description="Pick a contact or type the customer, then add line items." onSubmit={save} submitting={busy} submitText={`Save ${label}`}>
      <div className="space-y-4">
        <Field label="Contact" hint={edit.contact_id ? `Linked to ${edit.customer_name}. Email and SMS go to this contact.` : "Optional. Linking a contact fills in their details."}>
          <ContactPicker accountId={accountId} value={edit.contact_id} onPick={(c) => set({ contact_id: c.id, customer_name: contactName(c), customer_email: c.email || "", customer_phone: c.phone || "" })} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Customer name" required><Input autoComplete="off" value={edit.customer_name} onChange={(e) => set({ customer_name: e.target.value })} /></Field>
          <Field label="Email"><Input type="email" autoComplete="off" spellCheck={false} value={edit.customer_email || ""} onChange={(e) => set({ customer_email: e.target.value })} /></Field>
          <Field label="Phone"><Input type="tel" autoComplete="off" value={edit.customer_phone || ""} onChange={(e) => set({ customer_phone: e.target.value })} /></Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={`${label} title`}><Input autoComplete="off" value={edit.title} onChange={(e) => set({ title: e.target.value })} /></Field>
          {kind === "invoice"
            ? !rec?.enabled && <Field label="Due date"><Input type="date" value={edit.due_date || ""} onChange={(e) => set({ due_date: e.target.value })} /></Field>
            : <Field label="Valid until"><Input type="date" value={edit.expires_on || ""} onChange={(e) => set({ expires_on: e.target.value })} /></Field>}
        </div>
        <ItemsEditor items={edit.items} setItems={(items) => set({ items })} products={products} />
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Discount (%)"><Input type="number" inputMode="decimal" min="0" max="100" value={edit.discount_percent} onChange={(e) => set({ discount_percent: e.target.value })} /></Field>
          <Field label="Tax rate" hint={taxRates.length ? null : "Add tax rates in Settings."}>
            <NativeSelect value={edit.tax_rate_id || ""} onChange={(e) => set({ tax_rate_id: e.target.value || null })}>
              <option value="">No tax</option>
              {taxRates.map((r) => <option key={r.id} value={r.id}>{r.name} ({r.percent}%)</option>)}
            </NativeSelect>
          </Field>
          <Field label="Coupon code"><Input autoComplete="off" spellCheck={false} className="font-mono uppercase" value={edit.coupon_code || ""} onChange={(e) => set({ coupon_code: e.target.value })} /></Field>
        </div>
        {kind === "invoice" && !(edit.id && !edit.recurring) && (
          <div className="rounded-lg border border-line p-3">
            <div className="flex items-center justify-between gap-3">
              <div><p className="text-[13px] font-medium text-ink">Repeat this invoice</p><p className="text-[12px] text-ink-3">A new invoice is created and sent on each date.</p></div>
              <Switch aria-label="Repeat this invoice" checked={Boolean(rec?.enabled)} disabled={Boolean(edit.id)} onCheckedChange={(v) => set({ recurring: v ? { enabled: true, interval: "month", interval_count: 1, start_date: today(), end_date: "", due_in_days: settings?.payment_terms_days ?? 14, channels: { email: true, sms: false } } : null })} />
            </div>
            {rec?.enabled && (
              <div className="mt-3 grid gap-3 sm:grid-cols-3">
                <Field label="Every">
                  <div className="flex gap-2">
                    <Input aria-label="Repeat count" type="number" min="1" max="12" className="w-16" value={rec.interval_count} onChange={(e) => set({ recurring: { ...rec, interval_count: e.target.value } })} />
                    <NativeSelect aria-label="Repeat interval" value={rec.interval} onChange={(e) => set({ recurring: { ...rec, interval: e.target.value } })}><option value="week">Week(s)</option><option value="month">Month(s)</option><option value="year">Year(s)</option></NativeSelect>
                  </div>
                </Field>
                <Field label="First invoice on"><Input type="date" value={rec.start_date} onChange={(e) => set({ recurring: { ...rec, start_date: e.target.value } })} /></Field>
                <Field label="End date" hint="Leave empty to repeat until stopped."><Input type="date" value={rec.end_date || ""} onChange={(e) => set({ recurring: { ...rec, end_date: e.target.value } })} /></Field>
                <Field label="Due after (days)"><Input type="number" min="0" max="365" value={rec.due_in_days} onChange={(e) => set({ recurring: { ...rec, due_in_days: e.target.value } })} /></Field>
                <div className="sm:col-span-2 flex flex-wrap items-end gap-4 pb-2 text-[13px] text-ink-2">
                  <label className="flex items-center gap-2"><Switch checked={rec.channels.email} onCheckedChange={(v) => set({ recurring: { ...rec, channels: { ...rec.channels, email: v } } })} /> Email it</label>
                  <label className="flex items-center gap-2"><Switch checked={rec.channels.sms} onCheckedChange={(v) => set({ recurring: { ...rec, channels: { ...rec.channels, sms: v } } })} /> Text it</label>
                </div>
              </div>
            )}
          </div>
        )}
        <Field label="Notes"><Textarea rows={2} value={edit.notes || ""} onChange={(e) => set({ notes: e.target.value })} /></Field>
        <TotalsBox t={t} couponNote={Boolean(edit.coupon_code)} />
      </div>
    </FormDialog>
  );
}

/** Choose email and/or SMS before sending. */
function SendDialog({ target, onClose, onSend }) {
  const [ch, setCh] = useState({ email: true, sms: false });
  const [busy, setBusy] = useState(false);
  // A ref, not just state: two clicks in the same frame both see busy === false.
  const sendingRef = useRef(false);
  useEffect(() => { if (target) setCh({ email: Boolean(target.customer_email) || !target.customer_phone, sms: !target.customer_email && Boolean(target.customer_phone) }); }, [target]);
  if (!target) return null;
  const sendOnce = async (channels) => {
    if (sendingRef.current) return;
    sendingRef.current = true;
    setBusy(true);
    try { await onSend(channels); } finally { sendingRef.current = false; setBusy(false); }
  };
  return (
    <FormDialog open onOpenChange={(v) => !v && !busy && onClose()} size="sm" title={`Send ${target.number}`} submitText="Send" submitting={busy}
      description={`${target.customer_name} gets a branded summary with a link to ${target.kind === "estimate" ? "review and accept" : "pay"} online.`}
      onSubmit={() => sendOnce(ch)}
      footerStart={<Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => sendOnce({ email: false, sms: false })}>Mark Sent Only</Button>}>
      <div className="space-y-3 text-[13px] text-ink-2">
        <label className="flex items-center justify-between gap-3 rounded-lg border border-line px-3 py-2.5"><span>Email {target.customer_email ? <span className="text-ink-3">({target.customer_email})</span> : <span className="text-ink-3">(uses the contact&apos;s email)</span>}</span><Switch checked={ch.email} onCheckedChange={(v) => setCh({ ...ch, email: v })} /></label>
        <label className="flex items-center justify-between gap-3 rounded-lg border border-line px-3 py-2.5"><span>SMS {target.customer_phone ? <span className="text-ink-3">({target.customer_phone})</span> : <span className="text-ink-3">(uses the contact&apos;s phone)</span>}</span><Switch checked={ch.sms} onCheckedChange={(v) => setCh({ ...ch, sms: v })} /></label>
      </div>
    </FormDialog>
  );
}

async function downloadPdf(accountId, type, id) {
  const r = await run(() => payHub(accountId, "pdf", { type, id }));
  if (r) saveBase64Pdf(r);
}

/* ============================================================ transactions */
function TransactionsTab({ accountId, isAdmin, reloadStatus }) {
  const { data, loading, error, reload } = useAsync(async () => {
    const [items, legacy] = await Promise.all([
      payHub(accountId, "list", { type: "transaction" }),
      getDocs(query(collection(db, "Payment"), where("sub_account_id", "==", accountId))).then((s) => s.docs.map((d) => ({ id: `legacy_${d.id}`, legacy: true, ...d.data() }))).catch(() => []),
    ]);
    const old = legacy.map((p) => ({ id: p.id, legacy: true, description: p.description || "Manual payment", customer_name: "", amount_cents: Math.round(Number(p.amount || 0) * 100), status: p.status === "completed" ? "succeeded" : p.status || "pending", method: p.payment_method || "manual", created_at: p.created_date || p.created_at || "" }));
    return [...items.items, ...old].sort((a, b) => ((a.created_at || "") < (b.created_at || "") ? 1 : -1));
  }, [accountId]);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("all");
  const [manual, setManual] = useState(null);
  const [refund, setRefund] = useState(null);
  const [busy, setBusy] = useState(false);
  const rows = useMemo(() => (data || []).filter((t) => (status === "all" || t.status === status)
    && (!q || [t.description, t.customer_name, t.customer_email, t.method].some((v) => String(v || "").toLowerCase().includes(q.toLowerCase())))), [data, q, status]);
  const { slice, footer } = usePaged(rows);

  const saveManual = async () => {
    setBusy(true);
    const r = await run(() => payHub(accountId, "manual_payment", { item: { ...manual, amount_cents: toCents(manual.amount) } }), "Payment recorded");
    setBusy(false);
    if (r) { setManual(null); reload(); reloadStatus(); }
  };
  const doRefund = async () => {
    setBusy(true);
    const r = await run(() => payHub(accountId, "refund", { id: refund.id, amountCents: refund.amount ? toCents(refund.amount) : null, reason: refund.reason }), "Refund issued");
    setBusy(false);
    if (r) { setRefund(null); reload(); reloadStatus(); }
  };

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  return (
    <Panel flush title="Transactions" desc="Every payment from invoices, payment links, subscriptions and manual entries."
      actions={<Button size="sm" onClick={() => setManual({ amount: "", description: "", customer_name: "", method: "cash", status: "succeeded" })}><Banknote aria-hidden="true" /> Record Payment</Button>}>
      <Toolbar className="border-b border-line px-5 py-3">
        <SearchInput value={q} onChange={setQ} placeholder="Search transactions…" size="sm" className="max-w-xs" />
        <NativeSelect aria-label="Filter by status" size="sm" className="w-40" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="all">All statuses</option><option value="succeeded">Succeeded</option><option value="failed">Failed</option><option value="refunded">Refunded</option><option value="partially_refunded">Part refunded</option><option value="pending">Pending</option>
        </NativeSelect>
      </Toolbar>
      {rows.length === 0 ? <EmptyState icon={Receipt} title={data.length ? "No transactions match" : "No transactions yet"} body={data.length ? "Try another search or status." : "Payments show up here as customers pay. Record cash or bank transfers by hand."} /> : (
        <div className="overflow-x-auto"><table className="w-full">
          <thead><tr><Th>Date</Th><Th>Description</Th><Th>Customer</Th><Th>Method</Th><Th right>Amount</Th><Th>Status</Th><Th><span className="sr-only">Actions</span></Th></tr></thead>
          <tbody>{slice.map((t) => (
            <tr key={t.id} className={TR}>
              <td className={cn(TD, "whitespace-nowrap tabular-nums")}>{fmtDate(t.created_at, true)}</td>
              <td className={cn(TD, "text-ink")}>{t.description}{t.failure_message && <p className="text-[12px] text-red-300">{t.failure_message}</p>}{isTestPayment(t) && <p className="text-[11.5px] text-amber-300">Test mode · not counted</p>}{t.review_reason && REVIEW[t.review_reason] && <p className="text-[11.5px] text-amber-300">{REVIEW[t.review_reason]}</p>}</td>
              <td className={TD}>{t.customer_name || "—"}</td>
              <td className={cn(TD, "capitalize")}>{String(t.method || "—").replace(/_/g, " ")}</td>
              <td className={cn(TD, "text-right font-medium tabular-nums text-ink")}>{fmtUsd(t.amount_cents)}{t.refunded_cents > 0 && <p className="text-[11.5px] font-normal text-ink-3">-{fmtUsd(t.refunded_cents)} refunded</p>}</td>
              <td className={TD}><Status s={t.status} /></td>
              <td className={cn(TD, "text-right")}>{["succeeded", "partially_refunded"].includes(t.status) && !t.legacy && isAdmin && <Button size="sm" variant="ghost" onClick={() => setRefund({ ...t, amount: "", reason: "" })}><Undo2 aria-hidden="true" /> Refund</Button>}</td>
            </tr>))}</tbody></table></div>
      )}
      {footer}
      <FormDialog open={Boolean(manual)} onOpenChange={(v) => !v && !busy && setManual(null)} size="sm" title="Record Payment" description="For cash, cheque or bank transfers received outside Stripe."
        onSubmit={saveManual} submitting={busy} submitText="Save Payment" submitDisabled={!(Number(manual?.amount) > 0)}>
        {manual && <div className="space-y-3">
          <Field label="Amount ($)" required><Input type="number" inputMode="decimal" min="0" step="0.01" value={manual.amount} onChange={(e) => setManual({ ...manual, amount: e.target.value })} /></Field>
          <Field label="Description"><Input autoComplete="off" value={manual.description} onChange={(e) => setManual({ ...manual, description: e.target.value })} /></Field>
          <Field label="Customer"><Input autoComplete="off" value={manual.customer_name} onChange={(e) => setManual({ ...manual, customer_name: e.target.value })} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Method"><NativeSelect value={manual.method} onChange={(e) => setManual({ ...manual, method: e.target.value })}><option value="cash">Cash</option><option value="cheque">Cheque</option><option value="bank_transfer">Bank transfer</option><option value="other">Other</option></NativeSelect></Field>
            <Field label="Status"><NativeSelect value={manual.status} onChange={(e) => setManual({ ...manual, status: e.target.value })}><option value="succeeded">Received</option><option value="pending">Pending</option></NativeSelect></Field>
          </div>
        </div>}
      </FormDialog>
      <FormDialog open={Boolean(refund)} onOpenChange={(v) => !v && !busy && setRefund(null)} size="sm" danger title={refund ? `Refund ${refund.description}?` : ""}
        description={refund?.mode === "stripe" ? "The money goes back to the customer's card through Stripe. This cannot be undone." : refund?.mode === "manual" ? "Marks the payment as refunded. Return the money to the customer yourself." : "Test mode refund: no real money moves."}
        onSubmit={doRefund} submitting={busy} submitText="Refund">
        {refund && <div className="space-y-3">
          <Field label="Amount ($)" hint={`Leave empty to refund the remaining ${fmtUsd(refund.amount_cents - (refund.refunded_cents || 0))}.`}><Input type="number" inputMode="decimal" min="0" step="0.01" value={refund.amount} onChange={(e) => setRefund({ ...refund, amount: e.target.value })} /></Field>
          <Field label="Reason"><Input autoComplete="off" value={refund.reason} onChange={(e) => setRefund({ ...refund, reason: e.target.value })} /></Field>
        </div>}
      </FormDialog>
    </Panel>
  );
}

/* ================================================================ invoices */
const blankDoc = (kind, settings) => ({
  customer_name: "", customer_email: "", customer_phone: "", contact_id: null, title: kind === "invoice" ? "Invoice" : "Estimate",
  // Invoices start with today + the account's payment terms (the server applies the same default when left empty).
  due_date: kind === "invoice" ? addDaysYmd(today(), Number.isFinite(Number(settings?.payment_terms_days)) && settings?.payment_terms_days !== "" ? Number(settings.payment_terms_days) : 7) : "", expires_on: "", discount_percent: 0, tax_rate_id: settings?.default_tax_rate_id || null, coupon_code: "", notes: "", items: [{ name: "", qty: 1, price: "" }],
});
const docForEdit = (d) => ({ ...d, items: fromApiItems(d.items), recurring: d.recurring ? { ...d.recurring, enabled: true, end_date: d.recurring.end_date || "" } : null });

function InvoicesTab({ accountId, connected, settings, reloadStatus }) {
  const { data, loading, error, reload } = useAsync(async () => {
    const [inv, prod] = await Promise.all([payHub(accountId, "list", { type: "invoice" }), payHub(accountId, "list", { type: "product" })]);
    return { invoices: inv.items, products: prod.items };
  }, [accountId]);
  const [edit, setEdit] = useState(null);
  const [sending, setSending] = useState(null);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState("all");
  const t0 = today();
  const isOverdue = (i) => ["sent", "partially_paid"].includes(i.status) && i.due_date && i.due_date < t0;
  const rows = useMemo(() => (data?.invoices || []).filter((i) => (filter === "all" ? i.status !== "recurring" : filter === "overdue" ? isOverdue(i) : i.status === filter)
    && (!q || [i.number, i.customer_name, i.customer_email, i.title].some((v) => String(v || "").toLowerCase().includes(q.toLowerCase())))), [data, q, filter]); // eslint-disable-line react-hooks/exhaustive-deps
  const { slice, footer } = usePaged(rows);
  const recurringCount = (data?.invoices || []).filter((i) => i.status === "recurring").length;

  const act = async (inv, op, ok, payload) => { const r = await run(() => payHub(accountId, "invoice_action", { id: inv.id, op, payload }), ok); if (r) { reload(); reloadStatus(); } return r; };
  const send = async (channels) => {
    const r = await run(() => payHub(accountId, "invoice_action", { id: sending.id, op: sending.status === "draft" ? "send" : "resend", payload: { channels } }));
    if (r) { reportDelivery(r.delivery); if (!channels.email && !channels.sms) copy(r.url, "Marked as sent. Payment link copied"); setSending(null); reload(); reloadStatus(); }
  };
  // Only a draft that was never sent (or a recurring schedule) can be deleted; an issued invoice is voided instead and
  // keeps its number (the server voids it if asked to delete it).
  const deletable = (inv) => inv.status === "recurring" || (inv.status === "draft" && !inv.sent_at);
  const del = async (inv) => {
    if (!(await confirmAction({ title: `Delete ${inv.status === "recurring" ? "this recurring invoice" : `draft ${inv.number}`}?`, description: "It is deleted permanently and its payment link stops working.", confirmText: "Delete Invoice", tone: "danger" }))) return;
    if (await run(() => payHub(accountId, "delete", { type: "invoice", id: inv.id }), "Invoice deleted")) { reload(); reloadStatus(); }
  };
  const voidInv = async (inv) => {
    if (!(await confirmAction({ title: `Void invoice ${inv.number}?`, description: "The customer can no longer pay it. This cannot be undone.", confirmText: "Void Invoice", tone: "danger" }))) return;
    act(inv, "void", "Invoice voided");
  };

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  return (
    <Panel flush title="Invoices" desc="Send invoices by email or SMS with a hosted page your customer can pay online. Overdue invoices get automatic reminders."
      actions={<Button size="sm" onClick={() => setEdit(blankDoc("invoice", settings))}><Plus aria-hidden="true" /> New Invoice</Button>}>
      {!connected && <Notice>Connect Stripe (or turn on Test mode) in Settings so customers can pay online. You can still create invoices and record manual payments.</Notice>}
      <Toolbar className="border-b border-line px-5 py-3">
        <SearchInput value={q} onChange={setQ} placeholder="Search invoices…" size="sm" className="max-w-xs" />
        <NativeSelect aria-label="Filter invoices" size="sm" className="w-44" value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="all">All invoices</option><option value="draft">Draft</option><option value="sent">Sent</option><option value="overdue">Overdue</option><option value="partially_paid">Partly paid</option><option value="paid">Paid</option>
          <option value="recurring">Recurring schedules ({recurringCount})</option><option value="void">Void</option><option value="refunded">Refunded</option>
        </NativeSelect>
      </Toolbar>
      {rows.length === 0 ? <EmptyState icon={FileText} title={data.invoices.length ? "No invoices match" : "No invoices yet"} body={data.invoices.length ? "Try another search or filter." : "Create an invoice and send it to your customer by email or SMS."} /> : (
        <div className="overflow-x-auto"><table className="w-full">
          <thead><tr><Th>Number</Th><Th>Customer</Th><Th>{filter === "recurring" ? "Schedule" : "Due"}</Th><Th right>Total</Th><Th>Status</Th><Th><span className="sr-only">Actions</span></Th></tr></thead>
          <tbody>{slice.map((inv) => {
            const overdue = isOverdue(inv);
            const recurring = inv.status === "recurring";
            return (
              <tr key={inv.id} className={TR}>
                <td className={cn(TD, "font-mono text-[12.5px] text-ink")}>{recurring ? <span className="inline-flex items-center gap-1.5 font-sans"><Repeat aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />{inv.title}</span> : inv.number}</td>
                <td className={cn(TD, "py-2")}><p className="text-ink">{inv.customer_name}</p><p className="text-[12px] text-ink-3">{inv.customer_email || inv.customer_phone}</p></td>
                <td className={cn(TD, "whitespace-nowrap tabular-nums", overdue && "font-medium text-red-300")}>
                  {recurring ? (<>{intervalLabel(inv.recurring.interval, inv.recurring.interval_count)}<p className="text-[12px] text-ink-3">{inv.recurring_active ? `Next ${fmtDate(inv.recurring_next_at)}` : "Stopped"}</p></>)
                    : <>{inv.due_date ? fmtDate(inv.due_date) : "—"}{overdue && " · overdue"}</>}
                </td>
                <td className={cn(TD, "text-right font-medium tabular-nums text-ink")}>
                  {fmtUsd(inv.total_cents)}
                  {inv.status === "partially_paid" && <p className="text-[11.5px] font-normal text-amber-300">{fmtUsd(Math.max((inv.total_cents || 0) - (inv.amount_paid_cents || 0), 0))} due</p>}
                </td>
                <td className={TD}>
                  <Status s={overdue ? "overdue" : recurring && !inv.recurring_active ? "inactive" : inv.status} />
                  {inv.needs_review && REVIEW[inv.review_reason] && <p className="mt-0.5 text-[11.5px] text-amber-300">{REVIEW[inv.review_reason]}</p>}
                </td>
                <td className={cn(TD, "whitespace-nowrap px-3 text-right")}>
                  {["draft", "sent", "partially_paid"].includes(inv.status) && <Button size="sm" variant="outline" className="mr-1" onClick={() => setSending({ ...inv, kind: "invoice" })}><Send aria-hidden="true" /> {inv.status === "draft" ? "Send" : "Resend"}</Button>}
                  {["draft", "sent", "recurring"].includes(inv.status) && <IconBtn label="Edit invoice" onClick={() => setEdit(docForEdit(inv))}><Pencil aria-hidden="true" /></IconBtn>}
                  {recurring && <IconBtn label={inv.recurring_active ? "Stop schedule" : "Resume schedule"} onClick={() => act(inv, inv.recurring_active ? "stop_recurring" : "resume_recurring", inv.recurring_active ? "Schedule stopped" : "Schedule resumed")}>{inv.recurring_active ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}</IconBtn>}
                  {!recurring && inv.status !== "draft" && <IconBtn label="Copy payment link" onClick={() => copy(pageUrl("invoice", inv.public_token))}><Copy aria-hidden="true" /></IconBtn>}
                  {!recurring && inv.status !== "draft" && <IconBtn label="Open payment page" onClick={() => window.open(pageUrl("invoice", inv.public_token), "_blank", "noopener")}><ExternalLink aria-hidden="true" /></IconBtn>}
                  {["draft", "sent", "partially_paid"].includes(inv.status) && <IconBtn label={inv.status === "partially_paid" ? "Mark the balance as paid offline" : "Mark as paid offline"} onClick={() => act(inv, "record_payment", "Marked as paid", { method: "cash" })}><Banknote aria-hidden="true" /></IconBtn>}
                  {!recurring && <IconBtn label="Download PDF" onClick={() => downloadPdf(accountId, "invoice", inv.id)}><Download aria-hidden="true" /></IconBtn>}
                  {["draft", "sent"].includes(inv.status) && <IconBtn label="Void invoice" onClick={() => voidInv(inv)}><Ban aria-hidden="true" /></IconBtn>}
                  {deletable(inv) && <IconBtn label="Delete invoice" className="hover:text-red-300" onClick={() => del(inv)}><Trash2 aria-hidden="true" /></IconBtn>}
                </td>
              </tr>);
          })}</tbody></table></div>
      )}
      {footer}
      <DocDialog kind="invoice" accountId={accountId} edit={edit} setEdit={setEdit} products={data.products} settings={settings} onSaved={() => { reload(); reloadStatus(); }} />
      <SendDialog target={sending} onClose={() => setSending(null)} onSend={send} />
    </Panel>
  );
}

/* =============================================================== estimates */
function EstimatesTab({ accountId, settings, reloadStatus }) {
  const { data, loading, error, reload } = useAsync(async () => {
    const [est, prod] = await Promise.all([payHub(accountId, "list", { type: "estimate" }), payHub(accountId, "list", { type: "product" })]);
    return { estimates: est.items, products: prod.items };
  }, [accountId]);
  const [edit, setEdit] = useState(null);
  const [sending, setSending] = useState(null);
  const [q, setQ] = useState("");
  const rows = useMemo(() => (data?.estimates || []).filter((e) => !q || [e.number, e.customer_name, e.title].some((v) => String(v || "").toLowerCase().includes(q.toLowerCase()))), [data, q]);
  const { slice, footer } = usePaged(rows);
  const act = async (est, op, ok, payload) => { const r = await run(() => payHub(accountId, "estimate_action", { id: est.id, op, payload }), ok); if (r) { reload(); reloadStatus(); } return r; };
  const send = async (channels) => {
    const r = await run(() => payHub(accountId, "estimate_action", { id: sending.id, op: "send", payload: { channels } }));
    if (r) { reportDelivery(r.delivery); if (!channels.email && !channels.sms) copy(r.url, "Marked as sent. Estimate link copied"); setSending(null); reload(); }
  };
  const convert = async (est) => {
    if (!(await confirmAction({ title: `Turn ${est.number} into an invoice?`, description: "Creates a draft invoice with the same items and totals. You can review it before sending.", confirmText: "Create Invoice" }))) return;
    const r = await act(est, "convert");
    if (r) toast.success(`Invoice ${r.number} created. Find it in the Invoices tab.`);
  };
  const del = async (est) => {
    if (!(await confirmAction({ title: `Delete estimate ${est.number}?`, description: "It is deleted permanently and its link stops working.", confirmText: "Delete Estimate", tone: "danger" }))) return;
    if (await run(() => payHub(accountId, "delete", { type: "estimate", id: est.id }), "Estimate deleted")) reload();
  };
  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  return (
    <Panel flush title="Estimates" desc="Send a quote the customer can accept online, then turn it into an invoice."
      actions={<Button size="sm" onClick={() => setEdit(blankDoc("estimate", settings))}><Plus aria-hidden="true" /> New Estimate</Button>}>
      <Toolbar className="border-b border-line px-5 py-3"><SearchInput value={q} onChange={setQ} placeholder="Search estimates…" size="sm" className="max-w-xs" /></Toolbar>
      {rows.length === 0 ? <EmptyState icon={FileSignature} title={data.estimates.length ? "No estimates match" : "No estimates yet"} body={data.estimates.length ? "Try another search." : "Create an estimate, send it, and convert it to an invoice once the customer accepts."} /> : (
        <div className="overflow-x-auto"><table className="w-full">
          <thead><tr><Th>Number</Th><Th>Customer</Th><Th>Valid until</Th><Th right>Total</Th><Th>Status</Th><Th><span className="sr-only">Actions</span></Th></tr></thead>
          <tbody>{slice.map((est) => (
            <tr key={est.id} className={TR}>
              <td className={cn(TD, "font-mono text-[12.5px] text-ink")}>{est.number}</td>
              <td className={cn(TD, "py-2")}><p className="text-ink">{est.customer_name}</p><p className="text-[12px] text-ink-3">{est.accepted_name ? `Accepted by ${est.accepted_name}` : est.declined_reason ? `Declined: ${est.declined_reason}` : est.customer_email}</p></td>
              <td className={cn(TD, "tabular-nums")}>{est.expires_on ? fmtDate(est.expires_on) : "—"}</td>
              <td className={cn(TD, "text-right font-medium tabular-nums text-ink")}>{fmtUsd(est.total_cents)}</td>
              <td className={TD}><Status s={est.status} /></td>
              <td className={cn(TD, "whitespace-nowrap px-3 text-right")}>
                {["draft", "sent", "declined", "expired"].includes(est.status) && <Button size="sm" variant="outline" className="mr-1" onClick={() => setSending({ ...est, kind: "estimate" })}><Send aria-hidden="true" /> {est.status === "draft" ? "Send" : "Resend"}</Button>}
                {["accepted", "sent"].includes(est.status) && <Button size="sm" variant="outline" className="mr-1" onClick={() => convert(est)}><ArrowRightLeft aria-hidden="true" /> Invoice</Button>}
                {["draft", "sent", "declined", "expired"].includes(est.status) && <IconBtn label="Edit estimate" onClick={() => setEdit(docForEdit(est))}><Pencil aria-hidden="true" /></IconBtn>}
                {["sent", "declined", "expired"].includes(est.status) && <IconBtn label="Mark accepted" onClick={() => act(est, "mark_accepted", "Marked as accepted")}><CheckCircle2 aria-hidden="true" /></IconBtn>}
                {est.status !== "draft" && <IconBtn label="Copy estimate link" onClick={() => copy(pageUrl("estimate", est.public_token))}><Copy aria-hidden="true" /></IconBtn>}
                <IconBtn label="Download PDF" onClick={() => downloadPdf(accountId, "estimate", est.id)}><Download aria-hidden="true" /></IconBtn>
                {!["invoiced", "void"].includes(est.status) && <IconBtn label="Void estimate" onClick={() => act(est, "void", "Estimate voided")}><Ban aria-hidden="true" /></IconBtn>}
                <IconBtn label="Delete estimate" className="hover:text-red-300" onClick={() => del(est)}><Trash2 aria-hidden="true" /></IconBtn>
              </td>
            </tr>))}</tbody></table></div>
      )}
      {footer}
      <DocDialog kind="estimate" accountId={accountId} edit={edit} setEdit={setEdit} products={data.products} settings={settings} onSaved={reload} />
      <SendDialog target={sending} onClose={() => setSending(null)} onSend={send} />
    </Panel>
  );
}

/* ================================================================ products */
function ProductsTab({ accountId }) {
  const { data, loading, error, reload } = useAsync(() => payHub(accountId, "list", { type: "product" }), [accountId]);
  const [edit, setEdit] = useState(null);
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState("");
  const rows = useMemo(() => (data?.items || []).filter((p) => !q || p.name.toLowerCase().includes(q.toLowerCase())), [data, q]);
  const { slice, footer } = usePaged(rows);
  const save = async () => {
    setBusy(true);
    const r = await run(() => payHub(accountId, "save", { type: "product", id: edit.id || null, item: { ...edit, price_cents: toCents(edit.price), interval_count: Number(edit.interval_count || 1), trial_days: Number(edit.trial_days || 0) } }), "Product saved");
    setBusy(false);
    if (r) { setEdit(null); reload(); }
  };
  const del = async (p) => {
    if (!(await confirmAction({ title: `Delete ${p.name}?`, description: "The product is deleted permanently. Existing invoices and subscriptions keep their copy.", confirmText: "Delete Product", tone: "danger" }))) return;
    if (await run(() => payHub(accountId, "delete", { type: "product", id: p.id }), "Product deleted")) reload();
  };
  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  return (
    <Panel flush title="Products" desc="Reusable items for invoices, estimates and payment links. Recurring products start subscriptions."
      actions={<Button size="sm" onClick={() => setEdit({ name: "", description: "", price: "", interval: "one_time", interval_count: 1, trial_days: 0, is_active: true })}><Plus aria-hidden="true" /> New Product</Button>}>
      <Toolbar className="border-b border-line px-5 py-3"><SearchInput value={q} onChange={setQ} placeholder="Search products…" size="sm" className="max-w-xs" /></Toolbar>
      {rows.length === 0 ? <EmptyState icon={Package} title={data.items.length ? "No products match" : "No products yet"} body={data.items.length ? "Try another search." : "Add the services or items you sell so you can reuse them."} /> : (
        <div className="overflow-x-auto"><table className="w-full">
          <thead><tr><Th>Product</Th><Th right>Price</Th><Th>Billing</Th><Th>Status</Th><Th><span className="sr-only">Actions</span></Th></tr></thead>
          <tbody>{slice.map((p) => (
            <tr key={p.id} className={TR}>
              <td className={cn(TD, "py-2")}><p className="font-medium text-ink">{p.name}</p>{p.description && <p className="max-w-[48ch] truncate text-[12px] text-ink-3">{p.description}</p>}</td>
              <td className={cn(TD, "text-right font-medium tabular-nums text-ink")}>{fmtUsd(p.price_cents)}</td>
              <td className={TD}>{intervalLabel(p.interval, p.interval_count)}{p.trial_days > 0 && <span className="text-ink-3"> · {p.trial_days}-day trial</span>}</td>
              <td className={TD}><Status s={p.is_active ? "active" : "inactive"} /></td>
              <td className={cn(TD, "whitespace-nowrap px-3 text-right")}>
                <IconBtn label={`Edit ${p.name}`} onClick={() => setEdit({ ...p, price: dollars(p.price_cents), interval_count: p.interval_count || 1, trial_days: p.trial_days || 0 })}><Pencil aria-hidden="true" /></IconBtn>
                <IconBtn label={`Delete ${p.name}`} className="hover:text-red-300" onClick={() => del(p)}><Trash2 aria-hidden="true" /></IconBtn>
              </td>
            </tr>))}</tbody></table></div>
      )}
      {footer}
      <FormDialog open={Boolean(edit)} onOpenChange={(v) => !v && !busy && setEdit(null)} size="sm" title={edit?.id ? "Edit Product" : "New Product"} description="Set a price and whether it bills once or repeats."
        onSubmit={save} submitting={busy} submitText="Save Product" submitDisabled={!edit?.name?.trim()}>
        {edit && <div className="space-y-3">
          <Field label="Name" required><Input autoComplete="off" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
          <Field label="Description"><Textarea rows={2} value={edit.description || ""} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Price ($)"><Input type="number" inputMode="decimal" min="0" step="0.01" value={edit.price} onChange={(e) => setEdit({ ...edit, price: e.target.value })} /></Field>
            <Field label="Billing"><NativeSelect value={edit.interval} onChange={(e) => setEdit({ ...edit, interval: e.target.value })}><option value="one_time">One-time</option><option value="day">Daily</option><option value="week">Weekly</option><option value="month">Monthly</option><option value="year">Yearly</option></NativeSelect></Field>
          </div>
          {edit.interval !== "one_time" && <div className="grid grid-cols-2 gap-3">
            <Field label="Bill every" hint={`${edit.interval_count || 1} ${edit.interval}(s)`}><Input type="number" min="1" max="52" value={edit.interval_count} onChange={(e) => setEdit({ ...edit, interval_count: e.target.value })} /></Field>
            <Field label="Free trial (days)"><Input type="number" min="0" max="365" value={edit.trial_days} onChange={(e) => setEdit({ ...edit, trial_days: e.target.value })} /></Field>
          </div>}
          <label className="flex items-center justify-between rounded-lg border border-line px-3 py-2.5 text-[13px] text-ink-2">Available to sell<Switch checked={edit.is_active !== false} onCheckedChange={(v) => setEdit({ ...edit, is_active: v })} /></label>
        </div>}
      </FormDialog>
    </Panel>
  );
}

/* ============================================================ payment links */
function LinksTab({ accountId, connected, settings }) {
  const { data, loading, error, reload } = useAsync(async () => {
    const [l, p] = await Promise.all([payHub(accountId, "list", { type: "link" }), payHub(accountId, "list", { type: "product" })]);
    return { links: l.items, products: p.items };
  }, [accountId]);
  const [edit, setEdit] = useState(null);
  const [busy, setBusy] = useState(false);
  const taxRates = settings?.tax_rates || [];
  const save = async () => {
    setBusy(true);
    const r = await run(() => payHub(accountId, "save", { type: "link", id: edit.id || null, item: { name: edit.name, description: edit.description, is_active: edit.is_active, allow_coupons: edit.allow_coupons, collect_phone: edit.collect_phone, tax_rate_id: edit.tax_rate_id || null, items: toApiItems(edit.items) } }), "Payment link saved");
    setBusy(false);
    if (r) { setEdit(null); reload(); }
  };
  const toggle = async (l) => { if (await run(() => payHub(accountId, "save", { type: "link", id: l.id, item: { ...l, is_active: !l.is_active } }))) reload(); };
  const del = async (l) => {
    if (!(await confirmAction({ title: `Delete ${l.name}?`, description: "The payment link is deleted and stops working.", confirmText: "Delete Link", tone: "danger" }))) return;
    if (await run(() => payHub(accountId, "delete", { type: "link", id: l.id }), "Payment link deleted")) reload();
  };
  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  const t = edit ? previewTotals({ ...edit, discount_percent: 0 }, taxRates) : null;
  return (
    <Panel flush title="Payment Links" desc="Share a link anywhere (text, email, social, your site) and get paid. Recurring products start a subscription."
      actions={<Button size="sm" onClick={() => setEdit({ name: "", description: "", is_active: true, allow_coupons: true, collect_phone: false, tax_rate_id: settings?.default_tax_rate_id || null, items: [{ name: "", qty: 1, price: "" }] })}><Plus aria-hidden="true" /> New Link</Button>}>
      {!connected && <Notice>Connect Stripe (or turn on Test mode) in Settings before sharing payment links.</Notice>}
      {data.links.length === 0 ? <div className="border-t border-line"><EmptyState icon={Link2} title="No payment links yet" body="Create a link for a product or a custom amount and share it with customers." /></div> : (
        <ul>{data.links.map((l) => (
          <li key={l.id} className={cn(TR, "flex flex-wrap items-center gap-3 px-5 py-2.5")}>
            <div className="min-w-48 flex-1"><p className="text-[13.5px] font-medium text-ink">{l.name}</p><p className="truncate text-[12px] text-ink-3">{l.items.map((i) => i.name).join(", ")}{l.allow_coupons ? " · coupons on" : ""}</p></div>
            <span className="w-24 text-right text-[13px] font-medium tabular-nums text-ink">{fmtUsd(l.total_cents)}</span>
            <Switch aria-label={l.is_active ? `Turn off ${l.name}` : `Turn on ${l.name}`} checked={l.is_active} onCheckedChange={() => toggle(l)} />
            <Button size="sm" variant="outline" onClick={() => copy(pageUrl("link", l.public_token))}><Copy aria-hidden="true" /> Copy Link</Button>
            <span className="flex">
              <IconBtn label="Open payment link" onClick={() => window.open(pageUrl("link", l.public_token), "_blank", "noopener")}><ExternalLink aria-hidden="true" /></IconBtn>
              <IconBtn label="Edit payment link" onClick={() => setEdit({ ...l, items: fromApiItems(l.items) })}><Pencil aria-hidden="true" /></IconBtn>
              <IconBtn label="Delete payment link" className="hover:text-red-300" onClick={() => del(l)}><Trash2 aria-hidden="true" /></IconBtn>
            </span>
          </li>))}</ul>
      )}
      <FormDialog open={Boolean(edit)} onOpenChange={(v) => !v && !busy && setEdit(null)} size="lg" title={edit?.id ? "Edit Payment Link" : "New Payment Link"} description="Name the link and add what the customer pays for."
        onSubmit={save} submitting={busy} submitText="Save Link">
        {edit && <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Link name" required><Input autoComplete="off" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
            <Field label="Tax rate"><NativeSelect value={edit.tax_rate_id || ""} onChange={(e) => setEdit({ ...edit, tax_rate_id: e.target.value || null })}><option value="">No tax</option>{taxRates.map((r) => <option key={r.id} value={r.id}>{r.name} ({r.percent}%)</option>)}</NativeSelect></Field>
          </div>
          <Field label="Description" hint="Shown on the payment page."><Textarea rows={2} value={edit.description || ""} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></Field>
          <ItemsEditor items={edit.items} setItems={(items) => setEdit({ ...edit, items })} products={data.products} />
          <div className="flex flex-wrap gap-4 text-[13px] text-ink-2">
            <label className="flex items-center gap-2"><Switch checked={edit.allow_coupons !== false} onCheckedChange={(v) => setEdit({ ...edit, allow_coupons: v })} /> Accept coupon codes</label>
            <label className="flex items-center gap-2"><Switch checked={Boolean(edit.collect_phone)} onCheckedChange={(v) => setEdit({ ...edit, collect_phone: v })} /> Ask for phone number</label>
          </div>
          <TotalsBox t={t} />
        </div>}
      </FormDialog>
    </Panel>
  );
}

/* ========================================================== subscriptions */
function SubscriptionsTab({ accountId, reloadStatus }) {
  const { data, loading, error, reload } = useAsync(() => payHub(accountId, "list", { type: "subscription" }), [accountId]);
  const [filter, setFilter] = useState("live");
  const rows = useMemo(() => (data?.items || []).filter((s) => filter === "all" || (filter === "live" ? ["active", "trialing", "past_due"].includes(s.status) : s.status === filter)), [data, filter]);
  const { slice, footer } = usePaged(rows);
  const cancel = async (s, atPeriodEnd) => {
    const ok = await confirmAction({
      title: `Cancel ${s.customer_name}'s subscription?`,
      description: atPeriodEnd ? `They keep ${s.product_name} until ${fmtDate(s.current_period_end)} and are not charged again.` : `${s.product_name} ends now and they are not charged again. This cannot be undone.`,
      confirmText: atPeriodEnd ? "Cancel at Period End" : "Cancel Now", cancelText: "Keep Subscription", tone: "danger",
    });
    if (!ok) return;
    if (await run(() => payHub(accountId, "cancel_subscription", { id: s.id, atPeriodEnd }), atPeriodEnd ? "Subscription will cancel at period end" : "Subscription canceled")) { reload(); reloadStatus(); }
  };
  const resume = async (s) => { if (await run(() => payHub(accountId, "resume_subscription", { id: s.id }), "Subscription resumed")) reload(); };
  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  return (
    <Panel flush title="Subscriptions" desc="Recurring billing started from payment links. Failed renewals are retried on the schedule in Settings.">
      <Toolbar className="border-b border-line px-5 py-3">
        <NativeSelect aria-label="Filter subscriptions" size="sm" className="w-44" value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="live">Active, trial, past due</option><option value="past_due">Past due</option><option value="canceled">Canceled</option><option value="unpaid">Unpaid</option><option value="all">All</option>
        </NativeSelect>
      </Toolbar>
      {rows.length === 0 ? <EmptyState icon={Repeat} title={data.items.length ? "No subscriptions in this view" : "No subscriptions yet"} body={data.items.length ? "Pick another filter." : "Sell a recurring product through a payment link to start one."} /> : (
        <div className="overflow-x-auto"><table className="w-full">
          <thead><tr><Th>Customer</Th><Th>Product</Th><Th right>Price</Th><Th>Next billing</Th><Th>Status</Th><Th><span className="sr-only">Actions</span></Th></tr></thead>
          <tbody>{slice.map((s) => (
            <tr key={s.id} className={TR}>
              <td className={cn(TD, "py-2")}><p className="text-ink">{s.customer_name}</p><p className="text-[12px] text-ink-3">{s.customer_email}</p></td>
              <td className={TD}>{s.product_name}{s.mode === "test" && <p className="text-[11.5px] text-amber-300">Test mode</p>}</td>
              <td className={cn(TD, "whitespace-nowrap text-right tabular-nums text-ink")}>{fmtUsd(s.price_cents)} <span className="text-ink-3">{intervalLabel(s.interval, s.interval_count).toLowerCase()}</span></td>
              <td className={cn(TD, "tabular-nums")}>
                {["active", "trialing"].includes(s.status) ? (s.cancel_at_period_end ? <span className="text-amber-300">Ends {fmtDate(s.current_period_end)}</span> : fmtDate(s.next_billing_at))
                  : s.status === "past_due" ? <span className="text-amber-300">{s.next_retry_at ? `Retry ${fmtDate(s.next_retry_at)}` : "Retrying"}</span> : "—"}
                {s.last_failure && s.status !== "active" && <p className="text-[11.5px] text-red-300">{s.last_failure}</p>}
              </td>
              <td className={TD}><Status s={s.status} /></td>
              <td className={cn(TD, "whitespace-nowrap text-right")}>
                {s.cancel_at_period_end && s.status !== "canceled" && <Button size="sm" variant="ghost" onClick={() => resume(s)}><Play aria-hidden="true" /> Resume</Button>}
                {["active", "trialing"].includes(s.status) && !s.cancel_at_period_end && <Button size="sm" variant="ghost" onClick={() => cancel(s, true)}>Cancel at Period End</Button>}
                {!["canceled"].includes(s.status) && <IconBtn label="Cancel now" className="hover:text-red-300" onClick={() => cancel(s, false)}><X aria-hidden="true" /></IconBtn>}
              </td>
            </tr>))}</tbody></table></div>
      )}
      {footer}
    </Panel>
  );
}

/* ================================================================ coupons */
function CouponsTab({ accountId, isAdmin }) {
  const { data, loading, error, reload } = useAsync(() => payHub(accountId, "list", { type: "coupon" }), [accountId]);
  const [edit, setEdit] = useState(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    const item = { ...edit, value: edit.type === "amount" ? toCents(edit.value) : Number(edit.value), max_uses: Number(edit.max_uses || 0) };
    const r = await run(() => payHub(accountId, "save", { type: "coupon", id: edit.id || null, item }), "Coupon saved");
    setBusy(false);
    if (r) { setEdit(null); reload(); }
  };
  const del = async (c) => {
    if (!(await confirmAction({ title: `Delete coupon ${c.code}?`, description: "Customers can no longer use this code. Past discounts are not affected.", confirmText: "Delete Coupon", tone: "danger" }))) return;
    if (await run(() => payHub(accountId, "delete", { type: "coupon", id: c.id }), "Coupon deleted")) reload();
  };
  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  const t0 = today();
  return (
    <Panel flush title="Coupons" desc="Discount codes for payment links (customers type them at checkout), invoices and estimates."
      actions={isAdmin
        ? <Button size="sm" onClick={() => setEdit({ code: "", name: "", type: "percent", value: "", expires_on: "", max_uses: "", is_active: true })}><Plus aria-hidden="true" /> New Coupon</Button>
        : <AdminOnlyNote accountId={accountId} label="Manage coupons" text="Only admins of this account can create or change coupons." />}>
      {data.items.length === 0 ? <div className="border-t border-line"><EmptyState icon={Tag} title="No coupons yet" body="Create a percent or fixed-amount code with an optional expiry date and usage limit." /></div> : (
        <div className="overflow-x-auto"><table className="w-full">
          <thead><tr><Th>Code</Th><Th>Discount</Th><Th>Used</Th><Th>Expires</Th><Th>Status</Th><Th><span className="sr-only">Actions</span></Th></tr></thead>
          <tbody>{data.items.map((c) => {
            const expired = c.expires_on && c.expires_on < t0;
            const usedUp = c.max_uses > 0 && c.uses >= c.max_uses;
            return (
              <tr key={c.id} className={TR}>
                <td className={cn(TD, "py-2")}><p className="font-mono text-[12.5px] text-ink">{c.code}</p>{c.name !== c.code && <p className="text-[12px] text-ink-3">{c.name}</p>}</td>
                <td className={cn(TD, "tabular-nums")}>{c.type === "percent" ? `${c.value}% off` : `${fmtUsd(c.value)} off`}</td>
                <td className={cn(TD, "tabular-nums")}>{c.uses || 0}{c.max_uses > 0 ? ` / ${c.max_uses}` : ""}</td>
                <td className={cn(TD, "tabular-nums")}>{c.expires_on ? fmtDate(c.expires_on) : "Never"}</td>
                <td className={TD}><Status s={!c.is_active ? "inactive" : expired ? "expired" : usedUp ? "inactive" : "active"} /></td>
                <td className={cn(TD, "whitespace-nowrap px-3 text-right")}>
                  {isAdmin && <IconBtn label={`Edit ${c.code}`} onClick={() => setEdit({ ...c, value: c.type === "amount" ? dollars(c.value) : String(c.value), max_uses: c.max_uses || "", expires_on: c.expires_on || "" })}><Pencil aria-hidden="true" /></IconBtn>}
                  {isAdmin && <IconBtn label={`Delete ${c.code}`} className="hover:text-red-300" onClick={() => del(c)}><Trash2 aria-hidden="true" /></IconBtn>}
                </td>
              </tr>);
          })}</tbody></table></div>
      )}
      <FormDialog open={Boolean(edit)} onOpenChange={(v) => !v && !busy && setEdit(null)} size="sm" title={edit?.id ? `Edit ${edit.code}` : "New Coupon"} description="Codes are not case-sensitive for customers."
        onSubmit={save} submitting={busy} submitText="Save Coupon" submitDisabled={!edit?.code?.trim() || !(Number(edit?.value) > 0)}>
        {edit && <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Code" required><Input autoComplete="off" spellCheck={false} className="font-mono uppercase" value={edit.code} onChange={(e) => setEdit({ ...edit, code: e.target.value.toUpperCase() })} /></Field>
            <Field label="Name"><Input autoComplete="off" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Type"><NativeSelect value={edit.type} onChange={(e) => setEdit({ ...edit, type: e.target.value })}><option value="percent">Percent off</option><option value="amount">Amount off ($)</option></NativeSelect></Field>
            <Field label={edit.type === "percent" ? "Percent" : "Amount ($)"} required><Input type="number" inputMode="decimal" min="0" step={edit.type === "percent" ? "1" : "0.01"} value={edit.value} onChange={(e) => setEdit({ ...edit, value: e.target.value })} /></Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Expires on"><Input type="date" value={edit.expires_on} onChange={(e) => setEdit({ ...edit, expires_on: e.target.value })} /></Field>
            <Field label="Max uses" hint="Empty = unlimited"><Input type="number" min="0" value={edit.max_uses} onChange={(e) => setEdit({ ...edit, max_uses: e.target.value })} /></Field>
          </div>
          <label className="flex items-center justify-between rounded-lg border border-line px-3 py-2.5 text-[13px] text-ink-2">Active<Switch checked={edit.is_active !== false} onCheckedChange={(v) => setEdit({ ...edit, is_active: v })} /></label>
        </div>}
      </FormDialog>
    </Panel>
  );
}

/* ================================================================ settings */
/** Admin-only part of Payments: say so (instead of silently hiding the controls) and let the person ask an admin. */
function AdminOnlyNote({ accountId, text, label, className }) {
  return (
    <div role="note" className={cn("flex flex-wrap items-center gap-2 text-[12.5px] text-ink-3", className)}>
      <Lock aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0 flex-1">{text}</span>
      <RequestAccessButton variant="outline" size="sm" className="h-7 shrink-0 px-2" accountId={accountId} requestKey="payments:admin" label={label}>
        Ask an admin
      </RequestAccessButton>
    </div>
  );
}

function SettingsTab({ accountId, status, onChanged }) {
  const s = status.settings;
  const [form, setForm] = useState(() => ({
    business: { ...s.business }, invoice_prefix: s.invoice_prefix, estimate_prefix: s.estimate_prefix, payment_terms_days: s.payment_terms_days, invoice_footer: s.invoice_footer || "",
    reminders: { enabled: s.reminders.enabled, offsets: s.reminders.offsets.join(", "), channels: { ...s.reminders.channels } },
    subscriptions: { retry_days: s.subscriptions.retry_days.join(", "), final_action: s.subscriptions.final_action },
    tax_rates: s.tax_rates.map((r) => ({ ...r })), default_tax_rate_id: s.default_tax_rate_id || "",
  }));
  const [busy, setBusy] = useState("");
  const isAdmin = status.is_admin;
  const save = async (key, patch, ok) => {
    setBusy(key);
    const r = await run(() => payHub(accountId, "settings_save", { settings: patch }), ok);
    setBusy("");
    if (r) onChanged();
  };
  const setTax = (i, patch) => setForm({ ...form, tax_rates: form.tax_rates.map((r, k) => (k === i ? { ...r, ...patch } : r)) });
  const saveBtn = (key, onClick, label = "Save") => isAdmin && <Button size="sm" onClick={onClick} disabled={Boolean(busy)}>{busy === key && <Loader2 aria-hidden="true" className="animate-spin" />} {label}</Button>;

  return (
    <div className="grid max-w-3xl gap-6">
      {!isAdmin && (
        <AdminOnlyNote
          accountId={accountId}
          label="Payment settings"
          text="View only. Only admins of this account can change payment settings - ask one to make the change for you, or to make you an admin."
          className="rounded-lg border border-line bg-surface-2 px-3 py-2"
        />
      )}
      <SubAccountStripeConnect accountId={accountId} connection={status.connection} stripe={status.stripe} isAdmin={isAdmin} onChanged={onChanged} />

      <Panel title="Business Details" desc="Shown on invoices, estimates, emails and the payment page." actions={saveBtn("biz", () => save("biz", { business: form.business }, "Business details saved"))}>
        <div className="grid gap-3 border-t border-line pt-4 sm:grid-cols-2">
          <Field label="Business name"><Input autoComplete="organization" value={form.business.name} onChange={(e) => setForm({ ...form, business: { ...form.business, name: e.target.value } })} disabled={!isAdmin} /></Field>
          <Field label="Billing email" hint="Customers' replies go here."><Input type="email" autoComplete="email" spellCheck={false} value={form.business.email} onChange={(e) => setForm({ ...form, business: { ...form.business, email: e.target.value } })} disabled={!isAdmin} /></Field>
          <Field label="Phone"><Input type="tel" autoComplete="tel" value={form.business.phone} onChange={(e) => setForm({ ...form, business: { ...form.business, phone: e.target.value } })} disabled={!isAdmin} /></Field>
          <Field label="Address"><Input autoComplete="street-address" value={form.business.address} onChange={(e) => setForm({ ...form, business: { ...form.business, address: e.target.value } })} disabled={!isAdmin} /></Field>
        </div>
      </Panel>

      <Panel title="Tax Rates" desc="Pick a rate on each invoice, estimate or payment link. The default is pre-selected on new ones."
        actions={saveBtn("tax", () => save("tax", { tax_rates: form.tax_rates.map((r) => ({ ...r, percent: Number(r.percent) })), default_tax_rate_id: form.default_tax_rate_id || null }, "Tax rates saved"))}>
        <div className="space-y-2 border-t border-line pt-4">
          {form.tax_rates.length === 0 && <p className="text-[12.5px] text-ink-3">No tax rates yet.</p>}
          {form.tax_rates.map((r, i) => (
            <div key={r.id || i} className="flex items-center gap-2">
              <Input aria-label={`Tax rate ${i + 1} name`} placeholder="Name, e.g. GST" value={r.name} onChange={(e) => setTax(i, { name: e.target.value })} disabled={!isAdmin} />
              <Input aria-label={`Tax rate ${i + 1} percent`} type="number" min="0" max="100" step="0.01" className="w-28" placeholder="%" value={r.percent} onChange={(e) => setTax(i, { percent: e.target.value })} disabled={!isAdmin} />
              <label className="flex shrink-0 items-center gap-1.5 text-[12.5px] text-ink-3"><input type="radio" name="default-tax" checked={form.default_tax_rate_id === r.id && Boolean(r.id)} disabled={!isAdmin || !r.id} onChange={() => setForm({ ...form, default_tax_rate_id: r.id })} /> Default</label>
              {isAdmin && <IconBtn label={`Remove tax rate ${r.name || i + 1}`} className="hover:text-red-300" onClick={() => setForm({ ...form, tax_rates: form.tax_rates.filter((_, k) => k !== i) })}><Trash2 aria-hidden="true" /></IconBtn>}
            </div>
          ))}
          {isAdmin && <Button size="sm" variant="ghost" onClick={() => setForm({ ...form, tax_rates: [...form.tax_rates, { name: "", percent: "" }] })}><Plus aria-hidden="true" /> Add Tax Rate</Button>}
          {form.tax_rates.some((r) => !r.id) && <p className="text-[12px] text-ink-3">Save to make new rates selectable as the default.</p>}
        </div>
      </Panel>

      <Panel title="Invoices & Estimates" desc="Numbering, default payment terms and the footer printed on PDFs."
        actions={saveBtn("inv", () => save("inv", { invoice_prefix: form.invoice_prefix, estimate_prefix: form.estimate_prefix, payment_terms_days: Number(form.payment_terms_days), invoice_footer: form.invoice_footer }, "Invoice settings saved"))}>
        <div className="grid gap-3 border-t border-line pt-4 sm:grid-cols-3">
          <Field label="Invoice prefix" hint={`Next: ${form.invoice_prefix || "INV"}-${s.next_invoice_number}`}><Input className="font-mono uppercase" value={form.invoice_prefix} onChange={(e) => setForm({ ...form, invoice_prefix: e.target.value })} disabled={!isAdmin} /></Field>
          <Field label="Estimate prefix" hint={`Next: ${form.estimate_prefix || "EST"}-${s.next_estimate_number}`}><Input className="font-mono uppercase" value={form.estimate_prefix} onChange={(e) => setForm({ ...form, estimate_prefix: e.target.value })} disabled={!isAdmin} /></Field>
          <Field label="Payment terms (days)"><Input type="number" min="0" max="365" value={form.payment_terms_days} onChange={(e) => setForm({ ...form, payment_terms_days: e.target.value })} disabled={!isAdmin} /></Field>
          <div className="sm:col-span-3"><Field label="PDF footer"><Textarea rows={2} value={form.invoice_footer} onChange={(e) => setForm({ ...form, invoice_footer: e.target.value })} disabled={!isAdmin} /></Field></div>
        </div>
      </Panel>

      <Panel title="Payment Reminders" desc="Sent automatically every morning for unpaid invoices that have a due date."
        actions={saveBtn("rem", () => save("rem", { reminders: form.reminders }, "Reminder settings saved"))}>
        <div className="space-y-3 border-t border-line pt-4">
          <label className="flex items-center justify-between gap-3 text-[13px] text-ink-2">Send reminders<Switch checked={form.reminders.enabled} disabled={!isAdmin} onCheckedChange={(v) => setForm({ ...form, reminders: { ...form.reminders, enabled: v } })} /></label>
          <Field label="Days relative to the due date" hint="Comma separated. Negative = before the due date, 0 = on the day, positive = days overdue. Example: -3, 1, 7, 14">
            <Input value={form.reminders.offsets} onChange={(e) => setForm({ ...form, reminders: { ...form.reminders, offsets: e.target.value } })} disabled={!isAdmin || !form.reminders.enabled} />
          </Field>
          <div className="flex flex-wrap gap-4 text-[13px] text-ink-2">
            <label className="flex items-center gap-2"><Switch checked={form.reminders.channels.email} disabled={!isAdmin || !form.reminders.enabled} onCheckedChange={(v) => setForm({ ...form, reminders: { ...form.reminders, channels: { ...form.reminders.channels, email: v } } })} /> Email</label>
            <label className="flex items-center gap-2"><Switch checked={form.reminders.channels.sms} disabled={!isAdmin || !form.reminders.enabled} onCheckedChange={(v) => setForm({ ...form, reminders: { ...form.reminders, channels: { ...form.reminders.channels, sms: v } } })} /> SMS</label>
          </div>
        </div>
      </Panel>

      <Panel title="Failed Subscription Payments" desc={status.connection.mode === "stripe" ? "With Stripe connected, Stripe retries failed renewals using your Stripe dashboard settings (Billing → Revenue recovery)." : "How test-mode subscriptions retry when a renewal fails."}
        actions={status.connection.mode !== "stripe" && saveBtn("sub", () => save("sub", { subscriptions: form.subscriptions }, "Retry settings saved"))}>
        {status.connection.mode !== "stripe" && (
          <div className="grid gap-3 border-t border-line pt-4 sm:grid-cols-2">
            <Field label="Retry after (days)" hint="Comma separated, between each attempt. Example: 1, 3, 5, 7"><Input value={form.subscriptions.retry_days} onChange={(e) => setForm({ ...form, subscriptions: { ...form.subscriptions, retry_days: e.target.value } })} disabled={!isAdmin} /></Field>
            <Field label="After the last retry"><NativeSelect value={form.subscriptions.final_action} onChange={(e) => setForm({ ...form, subscriptions: { ...form.subscriptions, final_action: e.target.value } })} disabled={!isAdmin}><option value="cancel">Cancel the subscription</option><option value="unpaid">Mark as unpaid (keep it)</option></NativeSelect></Field>
          </div>
        )}
      </Panel>
    </div>
  );
}

/* ================================================================== page */
export default function AccountPayments() {
  const { accountId } = useParams();
  const [params, setParams] = useSearchParams();
  const tab = TABS.some((t) => t.key === params.get("tab")) ? params.get("tab") : "transactions";
  const setTab = (k) => { const next = new URLSearchParams(params); next.set("tab", k); next.delete("stripe"); next.delete("reason"); setParams(next, { replace: true }); };
  const status = useAsync(() => payHub(accountId, "status"), [accountId]);

  useEffect(() => {
    const st = params.get("stripe");
    if (st === "connected") toast.success("Stripe connected. Customers can now pay online.");
    else if (st === "error") toast.error(params.get("reason") === "access_denied" ? "Stripe connection was canceled." : "Stripe could not be connected. Please try again.");
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (status.loading && !status.data) return <Page><PageHeader title="Payments" description="Loading…" /><Loading /></Page>;
  if (status.error) return <Page><PageHeader title="Payments" /><ErrorBox message={status.error} onRetry={status.reload} /></Page>;
  const { connection: c, stats, settings, is_admin: isAdmin } = status.data;
  const live = c.mode === "stripe" && c.connected;

  return (
    <Page>
      <PageHeader title="Payments" description="Invoices, estimates, payment links, subscriptions and coupons for this account.">
        <PageTabs items={TABS} value={tab} onChange={setTab} />
      </PageHeader>
      <StatGrid>
        <StatCard label="Collected" value={fmtUsd(stats.gross_cents)} hint={`${fmtUsd(stats.month_cents)} this month${stats.test_transactions ? ` · ${fmtUsd(stats.test_gross_cents)} in test payments not counted` : ""}`} />
        <StatCard label="Outstanding" value={fmtUsd(stats.outstanding_cents)} hint={stats.overdue ? `${stats.overdue} overdue invoice${stats.overdue === 1 ? "" : "s"}` : "Nothing overdue"} />
        <StatCard label="Monthly Recurring" value={fmtUsd(stats.mrr_cents)} hint={`${stats.active_subscriptions} active subscription${stats.active_subscriptions === 1 ? "" : "s"}`} />
        <StatCard label="Stripe" value={<span className="flex items-center gap-2 text-[18px]"><span aria-hidden="true" className={cn("h-2 w-2 rounded-full", live ? "bg-emerald-400" : c.connected ? "bg-amber-400" : "bg-ink-4")} />{live ? "Connected" : c.connected ? "Test mode" : "Not connected"}</span>}
          hint={live ? (c.livemode ? "Live payments" : "Stripe test keys") : c.connected ? "No real money moves" : "Connect in Settings"} />
      </StatGrid>
      {tab === "transactions" && <TransactionsTab accountId={accountId} isAdmin={isAdmin} reloadStatus={status.reload} />}
      {tab === "invoices" && <InvoicesTab accountId={accountId} connected={c.connected} settings={settings} reloadStatus={status.reload} />}
      {tab === "estimates" && <EstimatesTab accountId={accountId} settings={settings} reloadStatus={status.reload} />}
      {tab === "products" && <ProductsTab accountId={accountId} />}
      {tab === "links" && <LinksTab accountId={accountId} connected={c.connected} settings={settings} />}
      {tab === "subscriptions" && <SubscriptionsTab accountId={accountId} reloadStatus={status.reload} />}
      {tab === "coupons" && <CouponsTab accountId={accountId} isAdmin={isAdmin} />}
      {tab === "settings" && <SettingsTab key={JSON.stringify(settings)} accountId={accountId} status={status.data} onChanged={status.reload} />}
    </Page>
  );
}
