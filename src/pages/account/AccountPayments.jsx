import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { scopedList } from "@/lib/accountDocs";
import { toast } from "sonner";
import {
  Plus, Trash2, Pencil, Copy, Send, Ban, Loader2, FileText, Package, Link2, Repeat, Receipt, ExternalLink, Download, Banknote, Undo2,
  AlertTriangle, FileSignature, Tag, CheckCircle2, ArrowRightLeft, Pause, Play, X, Lock, FileMinus, Info,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import RequestAccessButton from "@/components/access/RequestAccessButton";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Skeleton, SkeletonForm, SkeletonGroup, SkeletonStats, SkeletonTable } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { payHub } from "@/lib/billingApi";
import { STATE_OPTIONS, GST_RATES, CURRENCIES, gstinProblem, gstinState, financialYearShort } from "@/lib/gstModel";
import { toCents, fromCents as dollars, gstOf, toApiItems, fromApiItems, documentTotals } from "@/lib/invoiceDoc";
import {
  copy, pageUrl, today, money, day, sym, INTERVALS, intervalLabel, IconBtn, run, reportDelivery, ItemsEditor, TotalsBox, SendDialog, downloadPdf, kindLabel,
} from "@/components/payments/shared";
import { SubAccountStripeConnect } from "@/components/billing/StripeConnectPanel";
import { Panel, ErrorBox, useAsync, TH, TD, TR } from "@/components/billing/shared";
import {
  Page, PageHeader, PageTabs, StatCard, StatGrid, EmptyState, StatusPill, Toolbar, SearchInput, Field, NativeSelect, Pagination, FormDialog,
} from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { paymentRecordView } from "@/lib/paymentDisplay";
import { useTranslation } from "@/i18n/react";
import { t as tr, currentLanguage } from "@/i18n";
import { isEnglish } from "@/i18n/format";

/* ================================================================ helpers */
/** A tab whose list is on its way: its heading, then a grey search box and rows. */
function TabSkeleton({ title, desc, cols = 6, search = true }) {
  return (
    <Panel flush title={title} desc={desc}>
      {search && <SkeletonGroup className="border-b border-line px-5 py-3"><Skeleton className="h-8 w-full max-w-xs rounded-lg" /></SkeletonGroup>}
      <SkeletonTable rows={6} cols={cols} className={search ? undefined : "border-t border-line"} />
    </Panel>
  );
}
const TAB_KEYS = ["transactions", "invoices", "credit_notes", "estimates", "products", "links", "subscriptions", "coupons", "settings"];
const TONE = {
  succeeded: "green", paid: "green", active: "green", accepted: "green", invoiced: "green",
  sent: "blue", trialing: "blue", recurring: "blue", open: "blue",
  past_due: "amber", pending: "amber", partially_refunded: "amber", partially_paid: "amber", overdue: "amber", expired: "amber",
  failed: "red", canceled: "red", unpaid: "red", declined: "red",
  draft: "neutral", void: "neutral", refunded: "neutral", inactive: "neutral",
};
/** Why a payment needs a look (server: billing/payments.js settleInvoice); labels in payments:shared.review. */
const REVIEW = new Set(["underpaid", "overpaid", "currency_mismatch", "duplicate_payment", "paid_after_void"]);
const reviewLabel = (reason) => (REVIEW.has(reason) ? tr(`payments:shared.review.${reason}`) : "");
/** Test-mode money (mock test cards, Stripe test keys) is not counted as revenue. */
const isTestPayment = (tx) => tx.mode === "test" || tx.livemode === false;
const Status = ({ s }) => {
  const { t } = useTranslation("payments");
  const raw = String(s || "-").replace(/_/g, " ");
  const fallback = raw.charAt(0).toUpperCase() + raw.slice(1); // a status the screen has no label for: shown as the server sends it
  return <StatusPill tone={TONE[s] || "neutral"}>{TONE[s] ? t(`shared.status.${s}`) : fallback}</StatusPill>;
};
/** A payment method (an enum value: cash, bank_transfer, ...) as shown in the table; unknown ones as sent. */
const methodLabel = (method) => {
  const raw = String(method || "—").replace(/_/g, " ");
  return tr(`payments:shared.method.${raw.replace(/ /g, "_")}`, { defaultValue: raw });
};
/** "Indian rupee (INR)": the model's English name, or the interface language's name for the currency (Intl). */
const currencyName = (code, english) => {
  if (isEnglish() || typeof Intl.DisplayNames !== "function") return english;
  try {
    const name = new Intl.DisplayNames([currentLanguage()], { type: "currency" }).of(code.toUpperCase());
    return name ? `${name.charAt(0).toUpperCase()}${name.slice(1)} (${code.toUpperCase()})` : english;
  } catch { return english; }
};
function Notice({ children, calm = false }) {
  const Icon = calm ? Info : AlertTriangle;
  return (
    <div className={cn("mx-5 mb-4 flex items-start gap-2 rounded-lg border px-3 py-2 text-[12.5px]", calm ? "border-line bg-surface-2 text-ink-2" : "border-amber-500/25 bg-amber-500/10 text-amber-300")}>
      <Icon aria-hidden="true" className={cn("mt-0.5 h-3.5 w-3.5 shrink-0", calm && "text-ink-3")} /><span>{children}</span>
    </div>
  );
}
/**
 * The server takes no payments online (connection.mode "manual"): invoices are sent from here, customers pay the business
 * itself and the payment is recorded by hand. That is how it works today, not a test mode and not something to connect.
 */
const recordsByHand = (connection) => connection?.mode === "manual";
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
const Th = ({ children, right }) => <th className={cn(TH, right && "text-right")}>{children}</th>;
/** The screen-reader header of a table's actions column. */
const ActionsTh = () => {
  const { t } = useTranslation("payments");
  return <Th><span className="sr-only">{t("shared.table.actions")}</span></Th>;
};


/* ============================================================ transactions */
function TransactionsTab({ accountId, isAdmin, reloadStatus, currency }) {
  const { t } = useTranslation("payments");
  const { data, loading, error, reload } = useAsync(async () => {
    const [items, legacy] = await Promise.all([
      payHub(accountId, "list", { type: "transaction" }),
      // legacy Payment history: Firestore, or the VPS records for a sub-account on the VPS (src/lib/accountDocs.js)
      scopedList("Payment", accountId).then((list) => list.map((d) => ({ ...d, id: `legacy_${d.id}`, legacy: true }))).catch(() => []),
    ]);
    // Legacy Payment docs spell method / status / dates several ways (lib/paymentDisplay.paymentRecordView).
    const old = legacy.map((p) => {
      const v = paymentRecordView(p);
      return { id: p.id, legacy: true, description: p.description || t("transactions.manual_payment"), customer_name: "", amount_cents: Math.round(Number(p.amount || 0) * 100), status: v.paid ? "succeeded" : p.status || "pending", method: v.method || "manual", created_at: v.date ? v.date.toISOString() : "" };
    });
    return [...items.items, ...old].sort((a, b) => ((a.created_at || "") < (b.created_at || "") ? 1 : -1));
  }, [accountId]);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("all");
  const [manual, setManual] = useState(null);
  const [refund, setRefund] = useState(null);
  const [busy, setBusy] = useState(false);
  const rows = useMemo(() => (data || []).filter((tx) => (status === "all" || tx.status === status)
    && (!q || [tx.description, tx.customer_name, tx.customer_email, tx.method].some((v) => String(v || "").toLowerCase().includes(q.toLowerCase())))), [data, q, status]);
  const { slice, footer } = usePaged(rows);

  const saveManual = async () => {
    setBusy(true);
    const r = await run(() => payHub(accountId, "manual_payment", { item: { ...manual, amount_cents: toCents(manual.amount, currency) } }), t("transactions.toasts.recorded"));
    setBusy(false);
    if (r) { setManual(null); reload(); reloadStatus(); }
  };
  const doRefund = async () => {
    setBusy(true);
    const r = await run(() => payHub(accountId, "refund", { id: refund.id, amountCents: refund.amount ? toCents(refund.amount, refund.currency || currency) : null, reason: refund.reason }));
    setBusy(false);
    if (r) {
      toast.success(r.credit_note ? t("transactions.toasts.refunded_with_note", { number: r.credit_note.number }) : t("transactions.toasts.refunded"));
      setRefund(null); reload(); reloadStatus();
    }
  };

  if (loading && !data) return <TabSkeleton title={t("transactions.title")} desc={t("transactions.desc")} cols={7} />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  return (
    <Panel flush title={t("transactions.title")} desc={t("transactions.desc")}
      actions={<Button size="sm" onClick={() => setManual({ amount: "", description: "", customer_name: "", method: "cash", status: "succeeded" })}><Banknote aria-hidden="true" /> {t("transactions.record")}</Button>}>
      <Toolbar className="border-b border-line px-5 py-3">
        <SearchInput value={q} onChange={setQ} placeholder={t("transactions.search")} size="sm" className="max-w-xs" />
        <NativeSelect aria-label={t("transactions.filter_label")} size="sm" className="w-40" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="all">{t("transactions.filter.all")}</option><option value="succeeded">{t("shared.status.succeeded")}</option><option value="failed">{t("shared.status.failed")}</option><option value="refunded">{t("shared.status.refunded")}</option><option value="partially_refunded">{t("shared.status.partially_refunded")}</option><option value="pending">{t("shared.status.pending")}</option>
        </NativeSelect>
      </Toolbar>
      {rows.length === 0 ? <EmptyState icon={Receipt} title={data.length ? t("transactions.empty.no_match") : t("transactions.empty.none")} body={data.length ? t("transactions.empty.no_match_body") : t("transactions.empty.none_body")} /> : (
        <div className="overflow-x-auto"><table className="w-full">
          <thead><tr><Th>{t("shared.table.date")}</Th><Th>{t("shared.table.description")}</Th><Th>{t("shared.table.customer")}</Th><Th>{t("shared.table.method")}</Th><Th right>{t("shared.table.amount")}</Th><Th>{t("shared.table.status")}</Th><ActionsTh /></tr></thead>
          <tbody>{slice.map((tx) => (
            <tr key={tx.id} className={TR}>
              <td className={cn(TD, "whitespace-nowrap tabular-nums")}>{day(tx.created_at, true)}</td>
              <td className={cn(TD, "text-ink")}>{tx.description}{tx.failure_message && <p className="text-[12px] text-red-300">{tx.failure_message}</p>}{isTestPayment(tx) && <p className="text-[11.5px] text-amber-300">{t("transactions.test_not_counted")}</p>}{reviewLabel(tx.review_reason) && <p className="text-[11.5px] text-amber-300">{reviewLabel(tx.review_reason)}</p>}</td>
              <td className={TD}>{tx.customer_name || "—"}</td>
              <td className={cn(TD, "capitalize")}>{methodLabel(tx.method)}</td>
              <td className={cn(TD, "text-right font-medium tabular-nums text-ink")}>{money(tx.amount_cents, tx.currency || currency)}{tx.refunded_cents > 0 && <p className="text-[11.5px] font-normal text-ink-3">{t("transactions.refunded_amount", { amount: money(tx.refunded_cents, tx.currency || currency) })}</p>}</td>
              <td className={TD}><Status s={tx.status} /></td>
              <td className={cn(TD, "text-right")}>{["succeeded", "partially_refunded"].includes(tx.status) && !tx.legacy && isAdmin && <Button size="sm" variant="ghost" onClick={() => setRefund({ ...tx, amount: "", reason: "" })}><Undo2 aria-hidden="true" /> {t("transactions.refund.button")}</Button>}</td>
            </tr>))}</tbody></table></div>
      )}
      {footer}
      <FormDialog open={Boolean(manual)} onOpenChange={(v) => !v && !busy && setManual(null)} size="sm" title={t("transactions.record")} description={t("transactions.manual.desc")}
        onSubmit={saveManual} submitting={busy} submitText={t("transactions.manual.save")} submitDisabled={!(Number(manual?.amount) > 0)}>
        {manual && <div className="space-y-3">
          <Field label={t("shared.amount_in", { symbol: sym(currency) })} required><Input type="number" inputMode="decimal" min="0" step="0.01" value={manual.amount} onChange={(e) => setManual({ ...manual, amount: e.target.value })} /></Field>
          <Field label={t("shared.table.description")}><Input autoComplete="off" value={manual.description} onChange={(e) => setManual({ ...manual, description: e.target.value })} /></Field>
          <Field label={t("shared.table.customer")}><Input autoComplete="off" value={manual.customer_name} onChange={(e) => setManual({ ...manual, customer_name: e.target.value })} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t("shared.table.method")}><NativeSelect value={manual.method} onChange={(e) => setManual({ ...manual, method: e.target.value })}><option value="cash">{t("transactions.manual.methods.cash")}</option><option value="cheque">{t("transactions.manual.methods.cheque")}</option><option value="bank_transfer">{t("transactions.manual.methods.bank_transfer")}</option><option value="other">{t("transactions.manual.methods.other")}</option></NativeSelect></Field>
            <Field label={t("shared.table.status")}><NativeSelect value={manual.status} onChange={(e) => setManual({ ...manual, status: e.target.value })}><option value="succeeded">{t("transactions.manual.received")}</option><option value="pending">{t("shared.status.pending")}</option></NativeSelect></Field>
          </div>
        </div>}
      </FormDialog>
      <FormDialog open={Boolean(refund)} onOpenChange={(v) => !v && !busy && setRefund(null)} size="sm" danger title={refund ? t("transactions.refund.title", { description: refund.description }) : ""}
        description={refund?.mode === "stripe" ? t("transactions.refund.desc_gateway") : refund?.mode === "manual" ? t("transactions.refund.desc_manual") : t("transactions.refund.desc_test")}
        onSubmit={doRefund} submitting={busy} submitText={t("transactions.refund.button")}>
        {refund && <div className="space-y-3">
          <Field label={t("shared.amount_in", { symbol: sym(refund.currency || currency) })} hint={t("transactions.refund.amount_hint", { amount: money(refund.amount_cents - (refund.refunded_cents || 0), refund.currency || currency) })}><Input type="number" inputMode="decimal" min="0" step="0.01" value={refund.amount} onChange={(e) => setRefund({ ...refund, amount: e.target.value })} /></Field>
          <Field label={t("shared.reason")}><Input autoComplete="off" value={refund.reason} onChange={(e) => setRefund({ ...refund, reason: e.target.value })} /></Field>
        </div>}
      </FormDialog>
    </Panel>
  );
}

/* ================================================================ invoices */
/** An invoice that was issued (has its number) and can still take a credit note. */
const creditable = (inv) => Boolean(inv.number) && inv.number !== "RECURRING" && ["sent", "partially_paid", "paid", "partially_refunded"].includes(inv.status) && (inv.credited_cents || 0) < (inv.total_cents || 0);

/** Issue a credit note against an invoice: all that is left, or part of it. */
function CreditNoteDialog({ accountId, target, onClose, onDone }) {
  const { t } = useTranslation("payments");
  const [f, setF] = useState({ amount: "", reason: "" });
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (target) setF({ amount: "", reason: "" }); }, [target]);
  if (!target) return null;
  const left = (target.total_cents || 0) - (target.credited_cents || 0);
  const submit = async () => {
    setBusy(true);
    const r = await run(() => payHub(accountId, "invoice_action", { id: target.id, op: "credit_note", payload: { amount_cents: f.amount === "" ? null : toCents(f.amount, target.currency), reason: f.reason } }));
    setBusy(false);
    if (r) { toast.success(t("invoices.credit_note.issued", { number: r.credit_note?.number || "" })); onDone(); onClose(); }
  };
  const paid = ["paid", "partially_refunded"].includes(target.status);
  return (
    <FormDialog open onOpenChange={(v) => !v && !busy && onClose()} size="sm" title={t("invoices.credit_note.title", { number: target.number })} submitText={t("invoices.credit_note.submit")} submitting={busy} onSubmit={submit}
      description={paid ? t("invoices.credit_note.desc_paid") : t("invoices.credit_note.desc_unpaid")}>
      <div className="space-y-3">
        <Field label={t("invoices.credit_note.amount", { symbol: sym(target.currency) })} hint={t("invoices.credit_note.amount_hint", { amount: money(left, target.currency) })}>
          <Input type="number" inputMode="decimal" min="0" step="0.01" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} />
        </Field>
        <Field label={t("shared.reason")} hint={t("invoices.credit_note.reason_hint")}><Input autoComplete="off" maxLength={200} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder={t("invoices.credit_note.reason_placeholder")} /></Field>
      </div>
    </FormDialog>
  );
}

function InvoicesTab({ accountId, connected, byHand, reloadStatus }) {
  const { t } = useTranslation("payments");
  const navigate = useNavigate();
  const openEditor = (id) => navigate(`/account/${accountId}/payments/invoices/${id}`);
  const { data, loading, error, reload } = useAsync(async () => ({ invoices: (await payHub(accountId, "list", { type: "invoice" })).items }), [accountId]);
  const [sending, setSending] = useState(null);
  const [crediting, setCrediting] = useState(null);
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
    if (r) { reportDelivery(r.delivery); if (!channels.email && !channels.sms) copy(r.url, t("invoices.toasts.marked_sent_copied")); setSending(null); reload(); reloadStatus(); }
  };
  // Only a draft that was never sent (or a recurring schedule) can be deleted; an issued invoice is voided instead and
  // keeps its number (the server voids it if asked to delete it).
  const deletable = (inv) => inv.status === "recurring" || (inv.status === "draft" && !inv.sent_at);
  const del = async (inv) => {
    const title = inv.status === "recurring" ? t("invoices.delete.title_recurring") : inv.number ? t("invoices.delete.title_draft_number", { number: inv.number }) : t("invoices.delete.title_draft");
    if (!(await confirmAction({ title, description: t("invoices.delete.desc"), confirmText: t("invoices.delete.confirm"), tone: "danger" }))) return;
    if (await run(() => payHub(accountId, "delete", { type: "invoice", id: inv.id }), t("invoices.toasts.deleted"))) { reload(); reloadStatus(); }
  };
  const voidInv = async (inv) => {
    const taxDoc = Boolean(inv.gst && inv.number);
    if (!(await confirmAction({ title: t("invoices.void.title", { number: inv.number }), description: taxDoc ? t("invoices.void.desc_gst") : t("invoices.void.desc"), confirmText: t("invoices.void.confirm"), tone: "danger" }))) return;
    const r = await act(inv, "void");
    if (r) toast.success(r.credit_note ? t("invoices.toasts.voided_with_note", { number: r.credit_note.number }) : t("invoices.toasts.voided"));
  };

  if (loading && !data) return <TabSkeleton title={t("invoices.title")} desc={t("invoices.desc")} />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  return (
    <Panel flush title={t("invoices.title")} desc={t("invoices.desc")}
      actions={<Button size="sm" onClick={() => openEditor("new")}><Plus aria-hidden="true" /> {t("invoices.new")}</Button>}>
      {byHand ? <Notice calm>{t("invoices.by_hand")}</Notice> : !connected && <Notice>{t("invoices.not_connected")}</Notice>}
      <Toolbar className="border-b border-line px-5 py-3">
        <SearchInput value={q} onChange={setQ} placeholder={t("invoices.search")} size="sm" className="max-w-xs" />
        <NativeSelect aria-label={t("invoices.filter_label")} size="sm" className="w-44" value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="all">{t("invoices.filter.all")}</option><option value="draft">{t("shared.status.draft")}</option><option value="sent">{t("shared.status.sent")}</option><option value="overdue">{t("shared.status.overdue")}</option><option value="partially_paid">{t("invoices.filter.partly_paid")}</option><option value="paid">{t("shared.status.paid")}</option>
          <option value="recurring">{t("invoices.filter.recurring", { n: recurringCount })}</option><option value="void">{t("shared.status.void")}</option><option value="refunded">{t("shared.status.refunded")}</option>
        </NativeSelect>
      </Toolbar>
      {rows.length === 0 ? <EmptyState icon={FileText} title={data.invoices.length ? t("invoices.empty.no_match") : t("invoices.empty.none")} body={data.invoices.length ? t("invoices.empty.no_match_body") : t("invoices.empty.none_body")} /> : (
        <div className="overflow-x-auto"><table className="w-full">
          <thead><tr><Th>{t("shared.table.number")}</Th><Th>{t("shared.table.customer")}</Th><Th>{filter === "recurring" ? t("invoices.table.schedule") : t("invoices.table.due")}</Th><Th right>{t("shared.table.total")}</Th><Th>{t("shared.table.status")}</Th><ActionsTh /></tr></thead>
          <tbody>{slice.map((inv) => {
            const overdue = isOverdue(inv);
            const recurring = inv.status === "recurring";
            return (
              <tr key={inv.id} className={TR}>
                <td className={cn(TD, "font-mono text-[12.5px] text-ink")}>
                  {recurring ? <span className="inline-flex items-center gap-1.5 font-sans"><Repeat aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />{inv.title}</span> : inv.number || <span className="font-sans text-ink-3">{t("shared.status.draft")}</span>}
                  {inv.credited_cents > 0 && <p className="font-sans text-[11.5px] text-ink-3">{t("invoices.row.credited", { amount: money(inv.credited_cents, inv.currency) })}</p>}
                </td>
                <td className={cn(TD, "py-2")}><p className="text-ink">{inv.customer_name}</p><p className="text-[12px] text-ink-3">{inv.customer_email || inv.customer_phone}</p></td>
                <td className={cn(TD, "whitespace-nowrap tabular-nums", overdue && "font-medium text-red-300")}>
                  {recurring ? (<>{intervalLabel(inv.recurring.interval, inv.recurring.interval_count)}<p className="text-[12px] text-ink-3">{inv.recurring_active ? t("invoices.row.next", { date: day(inv.recurring_next_at) }) : t("invoices.row.stopped")}</p></>)
                    : <>{inv.due_date ? day(inv.due_date) : "—"}{overdue && t("invoices.row.overdue_suffix")}</>}
                </td>
                <td className={cn(TD, "text-right font-medium tabular-nums text-ink")}>
                  {money(inv.total_cents, inv.currency)}
                  {inv.status === "partially_paid" && <p className="text-[11.5px] font-normal text-amber-300">{t("invoices.row.due_amount", { amount: money(inv.amount_due_cents ?? Math.max((inv.total_cents || 0) - (inv.amount_paid_cents || 0), 0), inv.currency) })}</p>}
                </td>
                <td className={TD}>
                  <Status s={overdue ? "overdue" : recurring && !inv.recurring_active ? "inactive" : inv.status} />
                  {inv.needs_review && reviewLabel(inv.review_reason) && <p className="mt-0.5 text-[11.5px] text-amber-300">{reviewLabel(inv.review_reason)}</p>}
                </td>
                <td className={cn(TD, "whitespace-nowrap px-3 text-right")}>
                  {["draft", "sent", "partially_paid"].includes(inv.status) && <Button size="sm" variant="outline" className="mr-1" onClick={() => setSending({ ...inv, kind: "invoice" })}><Send aria-hidden="true" /> {inv.status === "draft" ? t("shared.actions.send") : t("shared.actions.resend")}</Button>}
                  {["draft", "sent", "recurring"].includes(inv.status) && !(inv.gst && inv.number) && <IconBtn label={t("invoices.actions.edit")} onClick={() => openEditor(inv.id)}><Pencil aria-hidden="true" /></IconBtn>}
                  {recurring && <IconBtn label={inv.recurring_active ? t("invoices.actions.stop") : t("invoices.actions.resume")} onClick={() => act(inv, inv.recurring_active ? "stop_recurring" : "resume_recurring", inv.recurring_active ? t("invoices.toasts.stopped") : t("invoices.toasts.resumed"))}>{inv.recurring_active ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}</IconBtn>}
                  {!recurring && inv.status !== "draft" && <IconBtn label={t("invoices.actions.copy_link")} onClick={() => copy(pageUrl("invoice", inv.public_token))}><Copy aria-hidden="true" /></IconBtn>}
                  {!recurring && inv.status !== "draft" && <IconBtn label={t("invoices.actions.open_page")} onClick={() => window.open(pageUrl("invoice", inv.public_token), "_blank", "noopener")}><ExternalLink aria-hidden="true" /></IconBtn>}
                  {["draft", "sent", "partially_paid"].includes(inv.status) && <IconBtn label={inv.status === "partially_paid" ? t("invoices.actions.mark_balance_paid") : t("invoices.actions.mark_paid")} onClick={() => act(inv, "record_payment", t("invoices.toasts.marked_paid"), { method: "cash" })}><Banknote aria-hidden="true" /></IconBtn>}
                  {!recurring && <IconBtn label={t("shared.actions.download_pdf")} onClick={() => downloadPdf(accountId, "invoice", inv.id)}><Download aria-hidden="true" /></IconBtn>}
                  {creditable(inv) && <IconBtn label={t("invoices.actions.credit_note")} onClick={() => setCrediting(inv)}><FileMinus aria-hidden="true" /></IconBtn>}
                  {["draft", "sent"].includes(inv.status) && (inv.number || !inv.gst) && <IconBtn label={t("invoices.actions.void")} onClick={() => voidInv(inv)}><Ban aria-hidden="true" /></IconBtn>}
                  {deletable(inv) && <IconBtn label={t("invoices.actions.delete")} className="hover:text-red-300" onClick={() => del(inv)}><Trash2 aria-hidden="true" /></IconBtn>}
                </td>
              </tr>);
          })}</tbody></table></div>
      )}
      {footer}
      <SendDialog target={sending} onClose={() => setSending(null)} onSend={send} />
      <CreditNoteDialog accountId={accountId} target={crediting} onClose={() => setCrediting(null)} onDone={() => { reload(); reloadStatus(); }} />
    </Panel>
  );
}

/* ============================================================ credit notes */
const SOURCES = ["manual", "refund", "void"];
function CreditNotesTab({ accountId }) {
  const { t } = useTranslation("payments");
  const { data, loading, error, reload } = useAsync(() => payHub(accountId, "list", { type: "credit_note" }), [accountId]);
  const [q, setQ] = useState("");
  const rows = useMemo(() => (data?.items || []).filter((n) => !q || [n.number, n.invoice_number, n.customer_name, n.reason].some((v) => String(v || "").toLowerCase().includes(q.toLowerCase()))), [data, q]);
  const { slice, footer } = usePaged(rows);
  if (loading && !data) return <TabSkeleton title={t("creditNotes.title")} desc={t("creditNotes.desc")} />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  return (
    <Panel flush title={t("creditNotes.title")} desc={t("creditNotes.desc")}>
      <Toolbar className="border-b border-line px-5 py-3"><SearchInput value={q} onChange={setQ} placeholder={t("creditNotes.search")} size="sm" className="max-w-xs" /></Toolbar>
      {rows.length === 0 ? <EmptyState icon={FileMinus} title={data.items.length ? t("creditNotes.empty.no_match") : t("creditNotes.empty.none")} body={data.items.length ? t("shared.try_search") : t("creditNotes.empty.none_body")} /> : (
        <div className="overflow-x-auto"><table className="w-full">
          <thead><tr><Th>{t("shared.table.number")}</Th><Th>{t("shared.table.date")}</Th><Th>{t("creditNotes.table.invoice")}</Th><Th>{t("shared.table.customer")}</Th><Th>{t("shared.reason")}</Th><Th right>{t("shared.table.amount")}</Th><ActionsTh /></tr></thead>
          <tbody>{slice.map((n) => (
            <tr key={n.id} className={TR}>
              <td className={cn(TD, "font-mono text-[12.5px] text-ink")}>{n.number}{n.test_mode && <p className="font-sans text-[11.5px] text-amber-300">{t("shared.test_mode")}</p>}</td>
              <td className={cn(TD, "whitespace-nowrap tabular-nums")}>{day(n.date)}</td>
              <td className={cn(TD, "font-mono text-[12.5px]")}>{n.invoice_number}</td>
              <td className={TD}>{n.customer_name || "—"}</td>
              <td className={TD}>{n.reason}<p className="text-[11.5px] text-ink-3">{SOURCES.includes(n.source) ? t(`creditNotes.source.${n.source}`) : ""}</p></td>
              <td className={cn(TD, "text-right font-medium tabular-nums text-ink")}>{money(n.total_cents, n.currency)}</td>
              <td className={cn(TD, "text-right")}><IconBtn label={t("creditNotes.download", { number: n.number })} onClick={() => downloadPdf(accountId, "credit_note", n.id)}><Download aria-hidden="true" /></IconBtn></td>
            </tr>))}</tbody></table></div>
      )}
      {footer}
    </Panel>
  );
}

/* =============================================================== estimates */
function EstimatesTab({ accountId, reloadStatus }) {
  const { t } = useTranslation("payments");
  const navigate = useNavigate();
  const openEditor = (id) => navigate(`/account/${accountId}/payments/estimates/${id}`);
  const { data, loading, error, reload } = useAsync(async () => ({ estimates: (await payHub(accountId, "list", { type: "estimate" })).items }), [accountId]);
  const [sending, setSending] = useState(null);
  const [q, setQ] = useState("");
  const rows = useMemo(() => (data?.estimates || []).filter((e) => !q || [e.number, e.customer_name, e.title].some((v) => String(v || "").toLowerCase().includes(q.toLowerCase()))), [data, q]);
  const { slice, footer } = usePaged(rows);
  const act = async (est, op, ok, payload) => { const r = await run(() => payHub(accountId, "estimate_action", { id: est.id, op, payload }), ok); if (r) { reload(); reloadStatus(); } return r; };
  const send = async (channels) => {
    const r = await run(() => payHub(accountId, "estimate_action", { id: sending.id, op: "send", payload: { channels } }));
    if (r) { reportDelivery(r.delivery); if (!channels.email && !channels.sms) copy(r.url, t("estimates.toasts.marked_sent_copied")); setSending(null); reload(); }
  };
  const convert = async (est) => {
    if (!(await confirmAction({ title: t("estimates.convert.title", { number: est.number }), description: t("estimates.convert.desc"), confirmText: t("estimates.convert.confirm") }))) return;
    const r = await act(est, "convert");
    if (r) toast.success(r.number ? t("estimates.toasts.converted", { number: r.number }) : t("estimates.toasts.converted_draft"));
  };
  const del = async (est) => {
    if (!(await confirmAction({ title: t("estimates.delete.title", { number: est.number }), description: t("estimates.delete.desc"), confirmText: t("estimates.delete.confirm"), tone: "danger" }))) return;
    if (await run(() => payHub(accountId, "delete", { type: "estimate", id: est.id }), t("estimates.toasts.deleted"))) reload();
  };
  if (loading && !data) return <TabSkeleton title={t("estimates.title")} desc={t("estimates.desc")} />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  return (
    <Panel flush title={t("estimates.title")} desc={t("estimates.desc")}
      actions={<Button size="sm" onClick={() => openEditor("new")}><Plus aria-hidden="true" /> {t("estimates.new")}</Button>}>
      <Toolbar className="border-b border-line px-5 py-3"><SearchInput value={q} onChange={setQ} placeholder={t("estimates.search")} size="sm" className="max-w-xs" /></Toolbar>
      {rows.length === 0 ? <EmptyState icon={FileSignature} title={data.estimates.length ? t("estimates.empty.no_match") : t("estimates.empty.none")} body={data.estimates.length ? t("shared.try_search") : t("estimates.empty.none_body")} /> : (
        <div className="overflow-x-auto"><table className="w-full">
          <thead><tr><Th>{t("shared.table.number")}</Th><Th>{t("shared.table.customer")}</Th><Th>{t("shared.doc.valid_until")}</Th><Th right>{t("shared.table.total")}</Th><Th>{t("shared.table.status")}</Th><ActionsTh /></tr></thead>
          <tbody>{slice.map((est) => (
            <tr key={est.id} className={TR}>
              <td className={cn(TD, "font-mono text-[12.5px] text-ink")}>{est.number}</td>
              <td className={cn(TD, "py-2")}><p className="text-ink">{est.customer_name}</p><p className="text-[12px] text-ink-3">{est.accepted_name ? t("estimates.row.accepted_by", { name: est.accepted_name }) : est.declined_reason ? t("estimates.row.declined", { reason: est.declined_reason }) : est.customer_email}</p></td>
              <td className={cn(TD, "tabular-nums")}>{est.expires_on ? day(est.expires_on) : "—"}</td>
              <td className={cn(TD, "text-right font-medium tabular-nums text-ink")}>{money(est.total_cents, est.currency)}</td>
              <td className={TD}><Status s={est.status} /></td>
              <td className={cn(TD, "whitespace-nowrap px-3 text-right")}>
                {["draft", "sent", "declined", "expired"].includes(est.status) && <Button size="sm" variant="outline" className="mr-1" onClick={() => setSending({ ...est, kind: "estimate" })}><Send aria-hidden="true" /> {est.status === "draft" ? t("shared.actions.send") : t("shared.actions.resend")}</Button>}
                {["accepted", "sent"].includes(est.status) && <Button size="sm" variant="outline" className="mr-1" onClick={() => convert(est)}><ArrowRightLeft aria-hidden="true" /> {t("estimates.actions.invoice")}</Button>}
                {["draft", "sent", "declined", "expired"].includes(est.status) && <IconBtn label={t("estimates.actions.edit")} onClick={() => openEditor(est.id)}><Pencil aria-hidden="true" /></IconBtn>}
                {["sent", "declined", "expired"].includes(est.status) && <IconBtn label={t("estimates.actions.mark_accepted")} onClick={() => act(est, "mark_accepted", t("estimates.toasts.marked_accepted"))}><CheckCircle2 aria-hidden="true" /></IconBtn>}
                {est.status !== "draft" && <IconBtn label={t("estimates.actions.copy_link")} onClick={() => copy(pageUrl("estimate", est.public_token))}><Copy aria-hidden="true" /></IconBtn>}
                <IconBtn label={t("shared.actions.download_pdf")} onClick={() => downloadPdf(accountId, "estimate", est.id)}><Download aria-hidden="true" /></IconBtn>
                {!["invoiced", "void"].includes(est.status) && <IconBtn label={t("estimates.actions.void")} onClick={() => act(est, "void", t("estimates.toasts.voided"))}><Ban aria-hidden="true" /></IconBtn>}
                <IconBtn label={t("estimates.actions.delete")} className="hover:text-red-300" onClick={() => del(est)}><Trash2 aria-hidden="true" /></IconBtn>
              </td>
            </tr>))}</tbody></table></div>
      )}
      {footer}
      <SendDialog target={sending} onClose={() => setSending(null)} onSend={send} />
    </Panel>
  );
}

/* ================================================================ products */
function ProductsTab({ accountId, settings }) {
  const { t } = useTranslation("payments");
  const { data, loading, error, reload } = useAsync(() => payHub(accountId, "list", { type: "product" }), [accountId]);
  const [edit, setEdit] = useState(null);
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState("");
  const gst = gstOf(settings);
  const rows = useMemo(() => (data?.items || []).filter((p) => !q || p.name.toLowerCase().includes(q.toLowerCase())), [data, q]);
  const { slice, footer } = usePaged(rows);
  const save = async () => {
    setBusy(true);
    const cur = edit.currency || settings?.currency;
    const r = await run(() => payHub(accountId, "save", { type: "product", id: edit.id || null, item: { ...edit, price_cents: toCents(edit.price, cur), interval_count: Number(edit.interval_count || 1), trial_days: Number(edit.trial_days || 0), hsn_sac: edit.hsn_sac || "", gst_rate: edit.gst_rate === "" || edit.gst_rate == null ? null : Number(edit.gst_rate) } }), t("products.toasts.saved"));
    setBusy(false);
    if (r) { setEdit(null); reload(); }
  };
  const del = async (p) => {
    if (!(await confirmAction({ title: t("shared.delete_named", { name: p.name }), description: t("products.delete.desc"), confirmText: t("products.delete.confirm"), tone: "danger" }))) return;
    if (await run(() => payHub(accountId, "delete", { type: "product", id: p.id }), t("products.toasts.deleted"))) reload();
  };
  if (loading && !data) return <TabSkeleton title={t("products.title")} desc={t("products.desc")} cols={5} />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  return (
    <Panel flush title={t("products.title")} desc={t("products.desc")}
      actions={<Button size="sm" onClick={() => setEdit({ name: "", description: "", price: "", interval: "one_time", interval_count: 1, trial_days: 0, is_active: true })}><Plus aria-hidden="true" /> {t("products.new")}</Button>}>
      <Toolbar className="border-b border-line px-5 py-3"><SearchInput value={q} onChange={setQ} placeholder={t("products.search")} size="sm" className="max-w-xs" /></Toolbar>
      {rows.length === 0 ? <EmptyState icon={Package} title={data.items.length ? t("products.empty.no_match") : t("products.empty.none")} body={data.items.length ? t("shared.try_search") : t("products.empty.none_body")} /> : (
        <div className="overflow-x-auto"><table className="w-full">
          <thead><tr><Th>{t("products.table.product")}</Th><Th right>{t("products.table.price")}</Th><Th>{t("products.table.billing")}</Th><Th>{t("shared.table.status")}</Th><ActionsTh /></tr></thead>
          <tbody>{slice.map((p) => (
            <tr key={p.id} className={TR}>
              <td className={cn(TD, "py-2")}><p className="font-medium text-ink">{p.name}</p>{p.description && <p className="max-w-[48ch] truncate text-[12px] text-ink-3">{p.description}</p>}</td>
              <td className={cn(TD, "text-right font-medium tabular-nums text-ink")}>{money(p.price_cents, p.currency)}</td>
              <td className={TD}>{intervalLabel(p.interval, p.interval_count)}{p.trial_days > 0 && <span className="text-ink-3"> · {t("products.trial", { count: Number(p.trial_days) })}</span>}</td>
              <td className={TD}><Status s={p.is_active ? "active" : "inactive"} /></td>
              <td className={cn(TD, "whitespace-nowrap px-3 text-right")}>
                <IconBtn label={t("shared.edit_named", { name: p.name })} onClick={() => setEdit({ ...p, price: dollars(p.price_cents), interval_count: p.interval_count || 1, trial_days: p.trial_days || 0 })}><Pencil aria-hidden="true" /></IconBtn>
                <IconBtn label={t("shared.delete_label", { name: p.name })} className="hover:text-red-300" onClick={() => del(p)}><Trash2 aria-hidden="true" /></IconBtn>
              </td>
            </tr>))}</tbody></table></div>
      )}
      {footer}
      <FormDialog open={Boolean(edit)} onOpenChange={(v) => !v && !busy && setEdit(null)} size="sm" title={edit?.id ? t("products.form.edit_title") : t("products.new")} description={t("products.form.desc")}
        onSubmit={save} submitting={busy} submitText={t("products.form.save")} submitDisabled={!edit?.name?.trim()}>
        {edit && <div className="space-y-3">
          <Field label={t("products.form.name")} required><Input autoComplete="off" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
          <Field label={t("shared.table.description")}><Textarea rows={2} value={edit.description || ""} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t("products.form.price", { symbol: sym(edit.currency || settings?.currency) })} hint={gst ? t("products.form.price_gst_hint") : null}><Input type="number" inputMode="decimal" min="0" step="0.01" value={edit.price} onChange={(e) => setEdit({ ...edit, price: e.target.value })} /></Field>
            <Field label={t("products.table.billing")}><NativeSelect value={edit.interval} onChange={(e) => setEdit({ ...edit, interval: e.target.value })}><option value="one_time">{t("shared.interval.one_time")}</option><option value="day">{t("shared.interval.day")}</option><option value="week">{t("shared.interval.week")}</option><option value="month">{t("shared.interval.month")}</option><option value="year">{t("shared.interval.year")}</option></NativeSelect></Field>
          </div>
          {gst && <div className="grid grid-cols-2 gap-3">
            <Field label={t("products.form.hsn")} hint={gst.default_sac ? t("products.form.hsn_hint", { code: gst.default_sac }) : t("products.form.hsn_hint_default")}><Input className="font-mono" inputMode="numeric" maxLength={8} autoComplete="off" value={edit.hsn_sac || ""} onChange={(e) => setEdit({ ...edit, hsn_sac: e.target.value.replace(/\D/g, "") })} /></Field>
            <Field label={t("products.form.gst_rate")}><NativeSelect value={edit.gst_rate == null ? "" : String(edit.gst_rate)} onChange={(e) => setEdit({ ...edit, gst_rate: e.target.value })}>
              <option value="">{t("products.form.gst_rate_default", { rate: gst.default_gst_rate ?? 18 })}</option>{GST_RATES.map((r) => <option key={r} value={r}>{r}%</option>)}
            </NativeSelect></Field>
          </div>}
          {edit.interval !== "one_time" && <div className="grid grid-cols-2 gap-3">
            <Field label={t("products.form.bill_every")} hint={INTERVALS.includes(edit.interval) ? t(`products.form.every_hint.${edit.interval}`, { n: edit.interval_count || 1 }) : `${edit.interval_count || 1} ${edit.interval}`}><Input type="number" min="1" max="52" value={edit.interval_count} onChange={(e) => setEdit({ ...edit, interval_count: e.target.value })} /></Field>
            <Field label={t("products.form.trial_days")}><Input type="number" min="0" max="365" value={edit.trial_days} onChange={(e) => setEdit({ ...edit, trial_days: e.target.value })} /></Field>
          </div>}
          <label className="flex items-center justify-between rounded-lg border border-line px-3 py-2.5 text-[13px] text-ink-2">{t("products.form.available")}<Switch checked={edit.is_active !== false} onCheckedChange={(v) => setEdit({ ...edit, is_active: v })} /></label>
        </div>}
      </FormDialog>
    </Panel>
  );
}

/* ============================================================ payment links */
function LinksTab({ accountId, connected, byHand, settings, onInvoices }) {
  const { t } = useTranslation("payments");
  const { data, loading, error, reload } = useAsync(async () => {
    const [l, p] = await Promise.all([payHub(accountId, "list", { type: "link" }), payHub(accountId, "list", { type: "product" })]);
    return { links: l.items, products: p.items };
  }, [accountId]);
  const [edit, setEdit] = useState(null);
  const [busy, setBusy] = useState(false);
  const taxRates = settings?.tax_rates || [];
  const gst = gstOf(settings);
  const cur = edit?.currency || settings?.currency || "usd";
  const save = async () => {
    setBusy(true);
    const r = await run(() => payHub(accountId, "save", { type: "link", id: edit.id || null, item: { name: edit.name, description: edit.description, is_active: edit.is_active, allow_coupons: edit.allow_coupons, collect_phone: edit.collect_phone, tax_rate_id: gst ? null : edit.tax_rate_id || null, items: toApiItems(edit.items, cur, gst) } }), t("links.toasts.saved"));
    setBusy(false);
    if (r) { setEdit(null); reload(); }
  };
  const toggle = async (l) => { if (await run(() => payHub(accountId, "save", { type: "link", id: l.id, item: { ...l, is_active: !l.is_active } }))) reload(); };
  const del = async (l) => {
    if (!(await confirmAction({ title: t("shared.delete_named", { name: l.name }), description: t("links.delete.desc"), confirmText: t("links.delete.confirm"), tone: "danger" }))) return;
    if (await run(() => payHub(accountId, "delete", { type: "link", id: l.id }), t("links.toasts.deleted"))) reload();
  };
  if (loading && !data) return <TabSkeleton title={t("links.title")} desc={byHand ? t("links.by_hand.desc") : t("links.desc")} cols={4} search={false} />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  // A link's payer is not known in advance: GST is previewed (and charged) as a sale within the seller's state.
  const totals = edit ? documentTotals({ ...edit, discount_percent: 0, tax_percent: 0 }, { taxRates, currency: cur, gst }) : null;
  return (
    // No online payments: a link can be opened but never paid, so none is made or shared; old ones can be turned off or deleted.
    <Panel flush title={t("links.title")} desc={byHand ? t("links.by_hand.desc") : t("links.desc")}
      actions={!byHand && <Button size="sm" onClick={() => setEdit({ name: "", description: "", is_active: true, allow_coupons: true, collect_phone: false, tax_rate_id: settings?.default_tax_rate_id || null, items: [{ name: "", qty: 1, price: "" }] })}><Plus aria-hidden="true" /> {t("links.new")}</Button>}>
      {byHand ? data.links.length > 0 && <Notice calm>{t("links.by_hand.body")}</Notice> : !connected && <Notice>{t("links.not_connected")}</Notice>}
      {data.links.length === 0 ? (
        <div className="border-t border-line">
          {byHand
            ? <EmptyState icon={Link2} title={t("links.by_hand.title")} body={t("links.by_hand.body")} action={<Button size="sm" variant="outline" onClick={onInvoices}><FileText aria-hidden="true" /> {t("links.by_hand.invoices")}</Button>} />
            : <EmptyState icon={Link2} title={t("links.empty.none")} body={t("links.empty.none_body")} />}
        </div>
      ) : (
        <ul>{data.links.map((l) => (
          <li key={l.id} className={cn(TR, "flex flex-wrap items-center gap-3 px-5 py-2.5")}>
            <div className="min-w-48 flex-1"><p className="text-[13.5px] font-medium text-ink">{l.name}</p><p className="truncate text-[12px] text-ink-3">{l.items.map((i) => i.name).join(", ")}{l.allow_coupons ? t("links.row.coupons_on") : ""}</p></div>
            <span className="w-24 text-right text-[13px] font-medium tabular-nums text-ink">{money(l.total_cents, l.currency)}</span>
            <Switch aria-label={l.is_active ? t("links.row.turn_off", { name: l.name }) : t("links.row.turn_on", { name: l.name })} checked={l.is_active} onCheckedChange={() => toggle(l)} />
            {!byHand && <Button size="sm" variant="outline" onClick={() => copy(pageUrl("link", l.public_token))}><Copy aria-hidden="true" /> {t("links.row.copy")}</Button>}
            <span className="flex">
              {!byHand && <IconBtn label={t("links.row.open")} onClick={() => window.open(pageUrl("link", l.public_token), "_blank", "noopener")}><ExternalLink aria-hidden="true" /></IconBtn>}
              {!byHand && <IconBtn label={t("links.row.edit")} onClick={() => setEdit({ ...l, items: fromApiItems(l.items) })}><Pencil aria-hidden="true" /></IconBtn>}
              <IconBtn label={t("links.row.delete")} className="hover:text-red-300" onClick={() => del(l)}><Trash2 aria-hidden="true" /></IconBtn>
            </span>
          </li>))}</ul>
      )}
      <FormDialog open={Boolean(edit)} onOpenChange={(v) => !v && !busy && setEdit(null)} size="lg" title={edit?.id ? t("links.form.edit_title") : t("links.form.new_title")} description={t("links.form.desc")}
        onSubmit={save} submitting={busy} submitText={t("links.form.save")}>
        {edit && <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("links.form.name")} required><Input autoComplete="off" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
            {gst
              ? <Field label={t("shared.doc.tax")} hint={t("links.form.tax_gst_hint")}><Input value={kindLabel(totals.kind)} readOnly tabIndex={-1} /></Field>
              : <Field label={t("shared.doc.tax_rate")}><NativeSelect value={edit.tax_rate_id || ""} onChange={(e) => setEdit({ ...edit, tax_rate_id: e.target.value || null })}><option value="">{t("shared.doc.no_tax")}</option>{taxRates.map((r) => <option key={r.id} value={r.id}>{r.name} ({r.percent}%)</option>)}</NativeSelect></Field>}
          </div>
          <Field label={t("shared.table.description")} hint={t("links.form.desc_hint")}><Textarea rows={2} value={edit.description || ""} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></Field>
          <ItemsEditor items={edit.items} setItems={(items) => setEdit({ ...edit, items })} products={data.products} gst={gst} />
          <div className="flex flex-wrap gap-4 text-[13px] text-ink-2">
            <label className="flex items-center gap-2"><Switch checked={edit.allow_coupons !== false} onCheckedChange={(v) => setEdit({ ...edit, allow_coupons: v })} /> {t("links.form.allow_coupons")}</label>
            <label className="flex items-center gap-2"><Switch checked={Boolean(edit.collect_phone)} onCheckedChange={(v) => setEdit({ ...edit, collect_phone: v })} /> {t("links.form.collect_phone")}</label>
          </div>
          <TotalsBox totals={totals} cur={cur} />
        </div>}
      </FormDialog>
    </Panel>
  );
}

/* ========================================================== subscriptions */
function SubscriptionsTab({ accountId, byHand, reloadStatus }) {
  const { t } = useTranslation("payments");
  const { data, loading, error, reload } = useAsync(() => payHub(accountId, "list", { type: "subscription" }), [accountId]);
  const [filter, setFilter] = useState("live");
  const rows = useMemo(() => (data?.items || []).filter((s) => filter === "all" || (filter === "live" ? ["active", "trialing", "past_due"].includes(s.status) : s.status === filter)), [data, filter]);
  const { slice, footer } = usePaged(rows);
  const cancel = async (s, atPeriodEnd) => {
    const ok = await confirmAction({
      title: t("subscriptions.cancel.title", { name: s.customer_name }),
      description: atPeriodEnd ? t("subscriptions.cancel.desc_period_end", { product: s.product_name, date: day(s.current_period_end) }) : t("subscriptions.cancel.desc_now", { product: s.product_name }),
      confirmText: atPeriodEnd ? t("subscriptions.cancel.at_period_end") : t("subscriptions.cancel.now"), cancelText: t("subscriptions.cancel.keep"), tone: "danger",
    });
    if (!ok) return;
    if (await run(() => payHub(accountId, "cancel_subscription", { id: s.id, atPeriodEnd }), atPeriodEnd ? t("subscriptions.toasts.cancel_scheduled") : t("subscriptions.toasts.canceled"))) { reload(); reloadStatus(); }
  };
  const resume = async (s) => { if (await run(() => payHub(accountId, "resume_subscription", { id: s.id }), t("subscriptions.toasts.resumed"))) reload(); };
  if (loading && !data) return <TabSkeleton title={t("subscriptions.title")} desc={byHand ? t("subscriptions.by_hand.desc") : t("subscriptions.desc")} />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  return (
    <Panel flush title={t("subscriptions.title")} desc={byHand ? t("subscriptions.by_hand.desc") : t("subscriptions.desc")}>
      <Toolbar className="border-b border-line px-5 py-3">
        <NativeSelect aria-label={t("subscriptions.filter_label")} size="sm" className="w-44" value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="live">{t("subscriptions.filter.live")}</option><option value="past_due">{t("shared.status.past_due")}</option><option value="canceled">{t("shared.status.canceled")}</option><option value="unpaid">{t("shared.status.unpaid")}</option><option value="all">{t("subscriptions.filter.all")}</option>
        </NativeSelect>
      </Toolbar>
      {rows.length === 0 ? <EmptyState icon={Repeat} title={data.items.length ? t("subscriptions.empty.no_match") : t("subscriptions.empty.none")} body={data.items.length ? t("subscriptions.empty.no_match_body") : byHand ? t("subscriptions.by_hand.none_body") : t("subscriptions.empty.none_body")} /> : (
        <div className="overflow-x-auto"><table className="w-full">
          <thead><tr><Th>{t("shared.table.customer")}</Th><Th>{t("products.table.product")}</Th><Th right>{t("products.table.price")}</Th><Th>{t("subscriptions.table.next_billing")}</Th><Th>{t("shared.table.status")}</Th><ActionsTh /></tr></thead>
          <tbody>{slice.map((s) => (
            <tr key={s.id} className={TR}>
              <td className={cn(TD, "py-2")}><p className="text-ink">{s.customer_name}</p><p className="text-[12px] text-ink-3">{s.customer_email}</p></td>
              <td className={TD}>{s.product_name}{s.mode === "test" && <p className="text-[11.5px] text-amber-300">{t("shared.test_mode")}</p>}</td>
              <td className={cn(TD, "whitespace-nowrap text-right tabular-nums text-ink")}>{money(s.price_cents, s.currency)} <span className="text-ink-3">{intervalLabel(s.interval, s.interval_count).toLowerCase()}</span></td>
              <td className={cn(TD, "tabular-nums")}>
                {["active", "trialing"].includes(s.status) ? (s.cancel_at_period_end ? <span className="text-amber-300">{t("subscriptions.row.ends", { date: day(s.current_period_end) })}</span> : day(s.next_billing_at))
                  : s.status === "past_due" ? <span className="text-amber-300">{s.next_retry_at ? t("subscriptions.row.retry", { date: day(s.next_retry_at) }) : t("subscriptions.row.retrying")}</span> : "—"}
                {s.last_failure && s.status !== "active" && <p className="text-[11.5px] text-red-300">{s.last_failure}</p>}
              </td>
              <td className={TD}><Status s={s.status} /></td>
              <td className={cn(TD, "whitespace-nowrap text-right")}>
                {s.cancel_at_period_end && s.status !== "canceled" && <Button size="sm" variant="ghost" onClick={() => resume(s)}><Play aria-hidden="true" /> {t("subscriptions.row.resume")}</Button>}
                {["active", "trialing"].includes(s.status) && !s.cancel_at_period_end && <Button size="sm" variant="ghost" onClick={() => cancel(s, true)}>{t("subscriptions.cancel.at_period_end")}</Button>}
                {!["canceled"].includes(s.status) && <IconBtn label={t("subscriptions.row.cancel_now")} className="hover:text-red-300" onClick={() => cancel(s, false)}><X aria-hidden="true" /></IconBtn>}
              </td>
            </tr>))}</tbody></table></div>
      )}
      {footer}
    </Panel>
  );
}

/* ================================================================ coupons */
function CouponsTab({ accountId, isAdmin, currency }) {
  const { t } = useTranslation("payments");
  const { data, loading, error, reload } = useAsync(() => payHub(accountId, "list", { type: "coupon" }), [accountId]);
  const [edit, setEdit] = useState(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    const item = { ...edit, value: edit.type === "amount" ? toCents(edit.value, currency) : Number(edit.value), max_uses: Number(edit.max_uses || 0) };
    const r = await run(() => payHub(accountId, "save", { type: "coupon", id: edit.id || null, item }), t("coupons.toasts.saved"));
    setBusy(false);
    if (r) { setEdit(null); reload(); }
  };
  const del = async (c) => {
    if (!(await confirmAction({ title: t("coupons.delete.title", { code: c.code }), description: t("coupons.delete.desc"), confirmText: t("coupons.delete.confirm"), tone: "danger" }))) return;
    if (await run(() => payHub(accountId, "delete", { type: "coupon", id: c.id }), t("coupons.toasts.deleted"))) reload();
  };
  if (loading && !data) return <TabSkeleton title={t("coupons.title")} desc={t("coupons.desc")} search={false} />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  const t0 = today();
  return (
    <Panel flush title={t("coupons.title")} desc={t("coupons.desc")}
      actions={isAdmin
        ? <Button size="sm" onClick={() => setEdit({ code: "", name: "", type: "percent", value: "", expires_on: "", max_uses: "", is_active: true })}><Plus aria-hidden="true" /> {t("coupons.new")}</Button>
        : <AdminOnlyNote accountId={accountId} label={t("coupons.admin_label")} text={t("coupons.admin_only")} />}>
      {data.items.length === 0 ? <div className="border-t border-line"><EmptyState icon={Tag} title={t("coupons.empty.none")} body={t("coupons.empty.none_body")} /></div> : (
        <div className="overflow-x-auto"><table className="w-full">
          <thead><tr><Th>{t("coupons.table.code")}</Th><Th>{t("coupons.table.discount")}</Th><Th>{t("coupons.table.used")}</Th><Th>{t("coupons.table.expires")}</Th><Th>{t("shared.table.status")}</Th><ActionsTh /></tr></thead>
          <tbody>{data.items.map((c) => {
            const expired = c.expires_on && c.expires_on < t0;
            const usedUp = c.max_uses > 0 && c.uses >= c.max_uses;
            return (
              <tr key={c.id} className={TR}>
                <td className={cn(TD, "py-2")}><p className="font-mono text-[12.5px] text-ink">{c.code}</p>{c.name !== c.code && <p className="text-[12px] text-ink-3">{c.name}</p>}</td>
                <td className={cn(TD, "tabular-nums")}>{c.type === "percent" ? t("coupons.row.percent_off", { value: c.value }) : t("coupons.row.amount_off", { amount: money(c.value, currency) })}</td>
                <td className={cn(TD, "tabular-nums")}>{c.uses || 0}{c.max_uses > 0 ? ` / ${c.max_uses}` : ""}</td>
                <td className={cn(TD, "tabular-nums")}>{c.expires_on ? day(c.expires_on) : t("coupons.row.never")}</td>
                <td className={TD}><Status s={!c.is_active ? "inactive" : expired ? "expired" : usedUp ? "inactive" : "active"} /></td>
                <td className={cn(TD, "whitespace-nowrap px-3 text-right")}>
                  {isAdmin && <IconBtn label={t("shared.edit_named", { name: c.code })} onClick={() => setEdit({ ...c, value: c.type === "amount" ? dollars(c.value) : String(c.value), max_uses: c.max_uses || "", expires_on: c.expires_on || "" })}><Pencil aria-hidden="true" /></IconBtn>}
                  {isAdmin && <IconBtn label={t("shared.delete_label", { name: c.code })} className="hover:text-red-300" onClick={() => del(c)}><Trash2 aria-hidden="true" /></IconBtn>}
                </td>
              </tr>);
          })}</tbody></table></div>
      )}
      <FormDialog open={Boolean(edit)} onOpenChange={(v) => !v && !busy && setEdit(null)} size="sm" title={edit?.id ? t("shared.edit_named", { name: edit.code }) : t("coupons.new")} description={t("coupons.form.desc")}
        onSubmit={save} submitting={busy} submitText={t("coupons.form.save")} submitDisabled={!edit?.code?.trim() || !(Number(edit?.value) > 0)}>
        {edit && <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <Field label={t("coupons.table.code")} required><Input autoComplete="off" spellCheck={false} className="font-mono uppercase" value={edit.code} onChange={(e) => setEdit({ ...edit, code: e.target.value.toUpperCase() })} /></Field>
            <Field label={t("coupons.form.name")}><Input autoComplete="off" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t("coupons.form.type")}><NativeSelect value={edit.type} onChange={(e) => setEdit({ ...edit, type: e.target.value })}><option value="percent">{t("coupons.form.percent_off")}</option><option value="amount">{t("coupons.form.amount_off", { symbol: sym(currency) })}</option></NativeSelect></Field>
            <Field label={edit.type === "percent" ? t("coupons.form.percent") : t("shared.amount_in", { symbol: sym(currency) })} required><Input type="number" inputMode="decimal" min="0" step={edit.type === "percent" ? "1" : "0.01"} value={edit.value} onChange={(e) => setEdit({ ...edit, value: e.target.value })} /></Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t("coupons.form.expires_on")}><Input type="date" value={edit.expires_on} onChange={(e) => setEdit({ ...edit, expires_on: e.target.value })} /></Field>
            <Field label={t("coupons.form.max_uses")} hint={t("coupons.form.max_uses_hint")}><Input type="number" min="0" value={edit.max_uses} onChange={(e) => setEdit({ ...edit, max_uses: e.target.value })} /></Field>
          </div>
          <label className="flex items-center justify-between rounded-lg border border-line px-3 py-2.5 text-[13px] text-ink-2">{t("coupons.form.active")}<Switch checked={edit.is_active !== false} onCheckedChange={(v) => setEdit({ ...edit, is_active: v })} /></label>
        </div>}
      </FormDialog>
    </Panel>
  );
}

/* ================================================================ settings */
/** Admin-only part of Payments: say so (instead of silently hiding the controls) and let the person ask an admin. */
function AdminOnlyNote({ accountId, text, label, className }) {
  const { t } = useTranslation("payments");
  return (
    <div role="note" className={cn("flex flex-wrap items-center gap-2 text-[12.5px] text-ink-3", className)}>
      <Lock aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0 flex-1">{text}</span>
      <RequestAccessButton variant="outline" size="sm" className="h-7 shrink-0 px-2" accountId={accountId} requestKey="payments:admin" label={label}>
        {t("shared.ask_admin")}
      </RequestAccessButton>
    </div>
  );
}

function SettingsTab({ accountId, status, onChanged }) {
  const { t } = useTranslation("payments");
  const s = status.settings;
  const g0 = s.gst || {};
  const [form, setForm] = useState(() => ({
    business: { ...s.business }, invoice_prefix: s.invoice_prefix, estimate_prefix: s.estimate_prefix, payment_terms_days: s.payment_terms_days, invoice_footer: s.invoice_footer || "",
    credit_note_prefix: s.credit_note_prefix || "CN", currency: s.currency || "usd",
    reminders: { enabled: s.reminders.enabled, offsets: s.reminders.offsets.join(", "), channels: { ...s.reminders.channels } },
    receipts: { enabled: s.receipts?.enabled !== false },
    subscriptions: { retry_days: s.subscriptions.retry_days.join(", "), final_action: s.subscriptions.final_action },
    tax_rates: s.tax_rates.map((r) => ({ ...r })), default_tax_rate_id: s.default_tax_rate_id || "",
    gst: {
      enabled: Boolean(g0.enabled), registration: g0.registration || "regular", gstin: g0.gstin || "", legal_name: g0.legal_name || s.business.name || "", state_code: g0.state_code || "",
      pan: g0.pan || "", address: { line1: g0.address?.line1 || "", city: g0.address?.city || "", postal_code: g0.address?.postal_code || "" },
      default_sac: g0.default_sac || "", default_gst_rate: g0.default_gst_rate ?? 18, lut_arn: g0.lut_arn || "", export_with_igst: Boolean(g0.export_with_igst),
    },
  }));
  const [busy, setBusy] = useState("");
  const isAdmin = status.is_admin;
  const byHand = recordsByHand(status.connection);
  // GST is Indian: shown to a business in India, one that bills in rupees, or one already using it (an older server does not say).
  const showGst = status.gst_available ?? (s.currency === "inr" || Boolean(g0.enabled));
  const save = async (key, patch, ok) => {
    setBusy(key);
    const r = await run(() => payHub(accountId, "settings_save", { settings: patch }), ok);
    setBusy("");
    if (r) onChanged();
  };
  const setTax = (i, patch) => setForm({ ...form, tax_rates: form.tax_rates.map((r, k) => (k === i ? { ...r, ...patch } : r)) });
  const saveBtn = (key, onClick, label = t("settings.save")) => isAdmin && <Button size="sm" onClick={onClick} disabled={Boolean(busy)}>{busy === key && <Loader2 aria-hidden="true" className="animate-spin" />} {label}</Button>;
  const g = form.gst;
  const setG = (patch) => setForm({ ...form, gst: { ...form.gst, ...patch } });
  const gstinErr = gstinProblem(g.gstin);
  const gstState = gstinState(g.gstin);
  const gstOn = Boolean(s.gst?.enabled);
  const fy = financialYearShort(today());
  const fyStart = Number(`20${fy.slice(0, 2)}`);
  const nextGst = (prefix, kind) => `${prefix}/${fy}/${String(Number(s[`gst_seq_${kind}_${fyStart}`]) || 1).padStart(4, "0")}`;

  return (
    <div className="grid max-w-3xl gap-6">
      {!isAdmin && (
        <AdminOnlyNote
          accountId={accountId}
          label={t("settings.admin_label")}
          text={t("settings.admin_only")}
          className="rounded-lg border border-line bg-surface-2 px-3 py-2"
        />
      )}
      {byHand ? (
        <Panel title={t("settings.online.title")} actions={<StatusPill tone="neutral" dot={false}>{t("settings.online.soon")}</StatusPill>}>
          <p className="max-w-[72ch] text-[13px] text-ink-2">{t("settings.online.body")}</p>
        </Panel>
      ) : <SubAccountStripeConnect accountId={accountId} connection={status.connection} stripe={status.stripe} isAdmin={isAdmin} onChanged={onChanged} />}

      <Panel title={t("settings.business.title")} desc={t("settings.business.desc")} actions={saveBtn("biz", () => save("biz", { business: form.business }, t("settings.business.saved")))}>
        <div className="grid gap-3 border-t border-line pt-4 sm:grid-cols-2">
          <Field label={t("settings.business.name")}><Input autoComplete="organization" value={form.business.name} onChange={(e) => setForm({ ...form, business: { ...form.business, name: e.target.value } })} disabled={!isAdmin} /></Field>
          <Field label={t("settings.business.email")} hint={t("settings.business.email_hint")}><Input type="email" autoComplete="email" spellCheck={false} value={form.business.email} onChange={(e) => setForm({ ...form, business: { ...form.business, email: e.target.value } })} disabled={!isAdmin} /></Field>
          <Field label={t("shared.doc.phone")}><Input type="tel" autoComplete="tel" value={form.business.phone} onChange={(e) => setForm({ ...form, business: { ...form.business, phone: e.target.value } })} disabled={!isAdmin} /></Field>
          <Field label={t("shared.customer_gst.address")}><Input autoComplete="street-address" value={form.business.address} onChange={(e) => setForm({ ...form, business: { ...form.business, address: e.target.value } })} disabled={!isAdmin} /></Field>
        </div>
      </Panel>

      {showGst && <Panel title="GST" desc={t("settings.gst.desc")}
        actions={saveBtn("gst", () => save("gst", { gst: g.enabled ? { ...g, gstin: g.gstin.trim().toUpperCase(), state_code: gstState || g.state_code, default_gst_rate: Number(g.default_gst_rate) } : { enabled: false } }, g.enabled ? t("settings.gst.saved") : t("settings.gst.turned_off")))}>
        <div className="space-y-3 border-t border-line pt-4">
          <label className="flex items-center justify-between gap-3 text-[13px] text-ink-2">
            <span><span className="block font-medium text-ink">{t("settings.gst.enable")}</span><span className="text-[12px] text-ink-3">{t("settings.gst.enable_desc", { example: `${form.invoice_prefix || "INV"}/${fy}/0001` })}</span></span>
            <Switch checked={g.enabled} disabled={!isAdmin} onCheckedChange={(v) => setG({ enabled: v })} />
          </label>
          {g.enabled && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t("settings.gst.registration")}>
                <NativeSelect value={g.registration} disabled={!isAdmin} onChange={(e) => setG({ registration: e.target.value })}>
                  <option value="regular">{t("settings.gst.registration_regular")}</option>
                  <option value="composition">{t("settings.gst.registration_composition")}</option>
                  <option value="unregistered">{t("settings.gst.registration_unregistered")}</option>
                </NativeSelect>
              </Field>
              <Field label="GSTIN" error={gstinErr || null} hint={g.registration === "unregistered" ? t("settings.gst.gstin_hint_unregistered") : null}>
                <Input className="font-mono uppercase" maxLength={15} autoComplete="off" spellCheck={false} value={g.gstin} disabled={!isAdmin} onChange={(e) => setG({ gstin: e.target.value.toUpperCase().replace(/\s/g, "") })} />
              </Field>
              <Field label={t("settings.gst.legal_name")} hint={t("settings.gst.legal_name_hint")}><Input autoComplete="organization" value={g.legal_name} disabled={!isAdmin} onChange={(e) => setG({ legal_name: e.target.value })} /></Field>
              <Field label={t("settings.gst.state")} hint={gstState ? t("shared.customer_gst.state_from_gstin") : null}>
                <NativeSelect value={gstState || g.state_code} disabled={!isAdmin || Boolean(gstState)} onChange={(e) => setG({ state_code: e.target.value })}>
                  <option value="">{t("settings.gst.state_pick")}</option>
                  {STATE_OPTIONS.map(([c, n]) => <option key={c} value={c}>{c} - {n}</option>)}
                </NativeSelect>
              </Field>
              <Field label={t("settings.gst.address")}><Input autoComplete="street-address" value={g.address.line1} disabled={!isAdmin} onChange={(e) => setG({ address: { ...g.address, line1: e.target.value } })} /></Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label={t("settings.gst.city")}><Input autoComplete="address-level2" value={g.address.city} disabled={!isAdmin} onChange={(e) => setG({ address: { ...g.address, city: e.target.value } })} /></Field>
                <Field label={t("settings.gst.pin")}><Input autoComplete="postal-code" inputMode="numeric" maxLength={6} value={g.address.postal_code} disabled={!isAdmin} onChange={(e) => setG({ address: { ...g.address, postal_code: e.target.value.replace(/\D/g, "") } })} /></Field>
              </div>
              <Field label={t("settings.gst.default_sac")} hint={t("settings.gst.default_sac_hint")}><Input className="font-mono" inputMode="numeric" maxLength={8} value={g.default_sac} disabled={!isAdmin} onChange={(e) => setG({ default_sac: e.target.value.replace(/\D/g, "") })} /></Field>
              <Field label={t("settings.gst.default_rate")}>
                <NativeSelect value={String(g.default_gst_rate)} disabled={!isAdmin} onChange={(e) => setG({ default_gst_rate: Number(e.target.value) })}>
                  {GST_RATES.map((r) => <option key={r} value={r}>{r}%</option>)}
                </NativeSelect>
              </Field>
              <Field label={t("settings.gst.lut")} hint={t("settings.gst.lut_hint")}><Input className="font-mono uppercase" maxLength={40} value={g.lut_arn} disabled={!isAdmin} onChange={(e) => setG({ lut_arn: e.target.value.toUpperCase() })} /></Field>
              <label className="flex items-center justify-between gap-3 self-end rounded-lg border border-line px-3 py-2.5 text-[12.5px] text-ink-2">{t("settings.gst.export_igst")}<Switch checked={g.export_with_igst} disabled={!isAdmin} onCheckedChange={(v) => setG({ export_with_igst: v })} /></label>
            </div>
          )}
        </div>
      </Panel>}

      <Panel title={t("settings.tax.title")} desc={gstOn ? t("settings.tax.desc_gst") : t("settings.tax.desc")}
        actions={saveBtn("tax", () => save("tax", { tax_rates: form.tax_rates.map((r) => ({ ...r, percent: Number(r.percent) })), default_tax_rate_id: form.default_tax_rate_id || null }, t("settings.tax.saved")))}>
        <div className="space-y-2 border-t border-line pt-4">
          {form.tax_rates.length === 0 && <p className="text-[12.5px] text-ink-3">{t("settings.tax.none")}</p>}
          {form.tax_rates.map((r, i) => (
            <div key={r.id || i} className="flex items-center gap-2">
              <Input aria-label={t("settings.tax.name_label", { n: i + 1 })} placeholder={t("settings.tax.name_placeholder")} value={r.name} onChange={(e) => setTax(i, { name: e.target.value })} disabled={!isAdmin} />
              <Input aria-label={t("settings.tax.percent_label", { n: i + 1 })} type="number" min="0" max="100" step="0.01" className="w-28" placeholder="%" value={r.percent} onChange={(e) => setTax(i, { percent: e.target.value })} disabled={!isAdmin} />
              <label className="flex shrink-0 items-center gap-1.5 text-[12.5px] text-ink-3"><input type="radio" name="default-tax" checked={form.default_tax_rate_id === r.id && Boolean(r.id)} disabled={!isAdmin || !r.id} onChange={() => setForm({ ...form, default_tax_rate_id: r.id })} /> {t("settings.tax.default")}</label>
              {isAdmin && <IconBtn label={t("settings.tax.remove", { name: r.name || i + 1 })} className="hover:text-red-300" onClick={() => setForm({ ...form, tax_rates: form.tax_rates.filter((_, k) => k !== i) })}><Trash2 aria-hidden="true" /></IconBtn>}
            </div>
          ))}
          {isAdmin && <Button size="sm" variant="ghost" onClick={() => setForm({ ...form, tax_rates: [...form.tax_rates, { name: "", percent: "" }] })}><Plus aria-hidden="true" /> {t("settings.tax.add")}</Button>}
          {form.tax_rates.some((r) => !r.id) && <p className="text-[12px] text-ink-3">{t("settings.tax.save_first")}</p>}
        </div>
      </Panel>

      <Panel title={t("settings.invoices.title")} desc={t("settings.invoices.desc")}
        actions={saveBtn("inv", () => save("inv", { invoice_prefix: form.invoice_prefix, estimate_prefix: form.estimate_prefix, credit_note_prefix: form.credit_note_prefix, currency: form.currency, payment_terms_days: Number(form.payment_terms_days), invoice_footer: form.invoice_footer }, t("settings.invoices.saved")))}>
        <div className="grid gap-3 border-t border-line pt-4 sm:grid-cols-3">
          <Field label={t("settings.invoices.invoice_prefix")} hint={gstOn ? t("settings.invoices.next_limited", { next: nextGst(form.invoice_prefix || "INV", "invoice") }) : t("settings.invoices.next", { next: `${form.invoice_prefix || "INV"}-${s.next_invoice_number}` })}><Input className="font-mono uppercase" maxLength={gstOn ? 5 : 8} value={form.invoice_prefix} onChange={(e) => setForm({ ...form, invoice_prefix: e.target.value })} disabled={!isAdmin} /></Field>
          <Field label={t("settings.invoices.credit_note_prefix")} hint={t("settings.invoices.next", { next: gstOn ? nextGst(form.credit_note_prefix || "CN", "credit_note") : `${form.credit_note_prefix || "CN"}-${s.next_credit_note_number || 1001}` })}><Input className="font-mono uppercase" maxLength={gstOn ? 5 : 8} value={form.credit_note_prefix} onChange={(e) => setForm({ ...form, credit_note_prefix: e.target.value })} disabled={!isAdmin} /></Field>
          <Field label={t("settings.invoices.estimate_prefix")} hint={t("settings.invoices.next", { next: `${form.estimate_prefix || "EST"}-${s.next_estimate_number}` })}><Input className="font-mono uppercase" value={form.estimate_prefix} onChange={(e) => setForm({ ...form, estimate_prefix: e.target.value })} disabled={!isAdmin} /></Field>
          <Field label={t("settings.invoices.currency")} hint={t("settings.invoices.currency_hint")}>
            <NativeSelect value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })} disabled={!isAdmin}>
              {CURRENCIES.map(([c, label]) => <option key={c} value={c}>{currencyName(c, label)}</option>)}
            </NativeSelect>
          </Field>
          <Field label={t("settings.invoices.terms")}><Input type="number" min="0" max="365" value={form.payment_terms_days} onChange={(e) => setForm({ ...form, payment_terms_days: e.target.value })} disabled={!isAdmin} /></Field>
          <div className="sm:col-span-3"><Field label={t("settings.invoices.footer")}><Textarea rows={2} value={form.invoice_footer} onChange={(e) => setForm({ ...form, invoice_footer: e.target.value })} disabled={!isAdmin} /></Field></div>
        </div>
      </Panel>

      <Panel title={t("settings.reminders.title")} desc={t("settings.reminders.desc")}
        actions={saveBtn("rem", () => save("rem", { reminders: form.reminders }, t("settings.reminders.saved")))}>
        <div className="space-y-3 border-t border-line pt-4">
          <label className="flex items-center justify-between gap-3 text-[13px] text-ink-2">{t("settings.reminders.enable")}<Switch checked={form.reminders.enabled} disabled={!isAdmin} onCheckedChange={(v) => setForm({ ...form, reminders: { ...form.reminders, enabled: v } })} /></label>
          <Field label={t("settings.reminders.offsets")} hint={t("settings.reminders.offsets_hint")}>
            <Input value={form.reminders.offsets} onChange={(e) => setForm({ ...form, reminders: { ...form.reminders, offsets: e.target.value } })} disabled={!isAdmin || !form.reminders.enabled} />
          </Field>
          <div className="flex flex-wrap gap-4 text-[13px] text-ink-2">
            <label className="flex items-center gap-2"><Switch checked={form.reminders.channels.email} disabled={!isAdmin || !form.reminders.enabled} onCheckedChange={(v) => setForm({ ...form, reminders: { ...form.reminders, channels: { ...form.reminders.channels, email: v } } })} /> {t("shared.send.email")}</label>
            <label className="flex items-center gap-2"><Switch checked={form.reminders.channels.sms} disabled={!isAdmin || !form.reminders.enabled} onCheckedChange={(v) => setForm({ ...form, reminders: { ...form.reminders, channels: { ...form.reminders.channels, sms: v } } })} /> SMS</label>
          </div>
        </div>
      </Panel>

      {/* Receipts of online payments and their retries: only where payments are taken online. */}
      {!byHand && <>
      <Panel title={t("settings.receipts.title")} desc={t("settings.receipts.desc")}
        actions={saveBtn("rec", () => save("rec", { receipts: form.receipts }, t("settings.receipts.saved")))}>
        <div className="border-t border-line pt-4">
          <label className="flex items-center justify-between gap-3 text-[13px] text-ink-2">{t("settings.receipts.enable")}<Switch checked={form.receipts.enabled} disabled={!isAdmin} onCheckedChange={(v) => setForm({ ...form, receipts: { enabled: v } })} /></label>
        </div>
      </Panel>

      <Panel title={t("settings.retries.title")} desc={status.connection.mode === "stripe" ? t("settings.retries.desc_stripe") : t("settings.retries.desc")}
        actions={status.connection.mode !== "stripe" && saveBtn("sub", () => save("sub", { subscriptions: form.subscriptions }, t("settings.retries.saved")))}>
        {status.connection.mode !== "stripe" && (
          <div className="grid gap-3 border-t border-line pt-4 sm:grid-cols-2">
            <Field label={t("settings.retries.days")} hint={t("settings.retries.days_hint")}><Input value={form.subscriptions.retry_days} onChange={(e) => setForm({ ...form, subscriptions: { ...form.subscriptions, retry_days: e.target.value } })} disabled={!isAdmin} /></Field>
            <Field label={t("settings.retries.final")}><NativeSelect value={form.subscriptions.final_action} onChange={(e) => setForm({ ...form, subscriptions: { ...form.subscriptions, final_action: e.target.value } })} disabled={!isAdmin}><option value="cancel">{t("settings.retries.final_cancel")}</option><option value="unpaid">{t("settings.retries.final_unpaid")}</option></NativeSelect></Field>
          </div>
        )}
      </Panel>
      </>}
    </div>
  );
}

/* ================================================================== page */
export default function AccountPayments() {
  const { t } = useTranslation("payments");
  const { accountId } = useParams();
  const [params, setParams] = useSearchParams();
  const tab = TAB_KEYS.includes(params.get("tab")) ? params.get("tab") : "transactions";
  const tabs = TAB_KEYS.map((key) => ({ key, label: t(`shared.tabs.${key}`) }));
  const setTab = (k) => { const next = new URLSearchParams(params); next.set("tab", k); next.delete("stripe"); next.delete("reason"); setParams(next, { replace: true }); };
  const status = useAsync(() => payHub(accountId, "status"), [accountId]);

  useEffect(() => {
    const st = params.get("stripe");
    if (st === "connected") toast.success(t("page.stripe.connected"));
    else if (st === "error") toast.error(params.get("reason") === "access_denied" ? t("page.stripe.canceled") : t("page.stripe.failed"));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (status.loading && !status.data) {
    return (
      <Page>
        <PageHeader title={t("page.title")} description={t("page.desc")}><PageTabs items={tabs} value={tab} onChange={setTab} /></PageHeader>
        <SkeletonStats label={t("page.loading")} />
        {tab === "settings" ? <Panel><SkeletonForm fields={5} /></Panel> : <TabSkeleton title={t(`shared.tabs.${tab}`)} search={tab !== "links" && tab !== "coupons"} />}
      </Page>
    );
  }
  if (status.error) return <Page><PageHeader title={t("page.title")} /><ErrorBox message={status.error} onRetry={status.reload} /></Page>;
  const { connection: c, stats, settings, is_admin: isAdmin } = status.data;
  const live = c.mode === "stripe" && c.connected;
  const byHand = recordsByHand(c);
  const month = money(stats.month_cents, settings.currency);

  return (
    <Page>
      <PageHeader title={t("page.title")} description={t("page.desc")}>
        <PageTabs items={tabs} value={tab} onChange={setTab} />
      </PageHeader>
      <StatGrid>
        <StatCard label={t("page.stats.collected")} value={money(stats.gross_cents, settings.currency)} hint={stats.test_transactions ? t("page.stats.this_month_with_test", { amount: month, test: money(stats.test_gross_cents, settings.currency) }) : t("page.stats.this_month", { amount: month })} />
        <StatCard label={t("page.stats.outstanding")} value={money(stats.outstanding_cents, settings.currency)} hint={stats.overdue ? t("page.stats.overdue", { count: Number(stats.overdue) }) : t("page.stats.nothing_overdue")} />
        <StatCard label={t("page.stats.mrr")} value={money(stats.mrr_cents, settings.currency)} hint={t("page.stats.active_subscriptions", { count: Number(stats.active_subscriptions) || 0 })} />
        {byHand ? <StatCard label={t("page.stats.online")} value={<span className="text-[18px]">{t("settings.online.soon")}</span>} hint={t("page.gateway.by_hand")} /> : <StatCard label={t("page.stats.gateway")} value={<span className="flex items-center gap-2 text-[18px]"><span aria-hidden="true" className={cn("h-2 w-2 rounded-full", live ? "bg-emerald-400" : c.connected ? "bg-amber-400" : "bg-ink-4")} />{live ? t("page.gateway.connected") : c.connected ? t("shared.test_mode") : t("page.gateway.not_connected")}</span>}
          hint={live ? (c.livemode ? t("page.gateway.live") : t("page.gateway.test_keys")) : c.connected ? t("page.gateway.no_real_money") : t("page.gateway.connect")} />}
      </StatGrid>
      {tab === "transactions" && <TransactionsTab key={accountId} accountId={accountId} isAdmin={isAdmin} reloadStatus={status.reload} currency={settings.currency} />}
      {tab === "invoices" && <InvoicesTab key={accountId} accountId={accountId} connected={c.connected} byHand={byHand} reloadStatus={status.reload} />}
      {tab === "credit_notes" && <CreditNotesTab key={accountId} accountId={accountId} />}
      {tab === "estimates" && <EstimatesTab key={accountId} accountId={accountId} reloadStatus={status.reload} />}
      {tab === "products" && <ProductsTab key={accountId} accountId={accountId} settings={settings} />}
      {tab === "links" && <LinksTab key={accountId} accountId={accountId} connected={c.connected} byHand={byHand} settings={settings} onInvoices={() => setTab("invoices")} />}
      {tab === "subscriptions" && <SubscriptionsTab key={accountId} accountId={accountId} byHand={byHand} reloadStatus={status.reload} />}
      {tab === "coupons" && <CouponsTab key={accountId} accountId={accountId} isAdmin={isAdmin} currency={settings.currency} />}
      {tab === "settings" && <SettingsTab key={JSON.stringify(settings)} accountId={accountId} status={status.data} onChanged={status.reload} />}
    </Page>
  );
}
