import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Plus, Trash2, Star, Download, RefreshCw, Wallet as WalletIcon, AlertTriangle, ArrowDownLeft, ArrowUpRight, Loader2, Receipt, CreditCard, BarChart3, Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Skeleton, SkeletonGroup, SkeletonStats, SkeletonTable } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { bill, saveBase64Pdf, saveBase64File } from "@/lib/billingApi";
import { COUNTRIES } from "@/utils/countries";
import { STATE_OPTIONS, GST_RATES, gstinProblem, gstinState, previousMonth } from "@/lib/gstModel";
import { currencySymbol, fromMinor, toMinor } from "@/lib/money";
import {
  autoRechargeHints, billingCurrency, checkoutLock, describePaymentMethod, invoiceActions, invoiceMatchesFilter,
  isInvoiceProcessing, isRazorpay, paymentSetupUi, topUpAmount, topUpCredited, topUpOptions, usageBillingNote,
} from "@/lib/billingProviderModel";
import {
  Panel, ErrorBox, Empty, Notice, Meter, StatusBadge, CardDialog, CardBrand, useAsync, TH, TD, TR,
  fmtMoney, fmtMicros, fmtDate, periodLabel,
} from "./shared";
import {
  AutoPayExplainer, LockedAction, PayInvoiceButton, ProcessingNotice, SetUpAutoPayButton, STAGE_LABEL, useCheckoutFlow,
  usePendingRefresh, waitForDialogsToClose, announceOutcome, busyButtonProps,
} from "./razorpay";
import { Segmented, StatCard, StatusPill } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import { Trans, useTranslation } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";

const SELECT_CLS = "h-9 w-full rounded-lg border border-line-2 bg-surface-1 px-3 text-[13px] text-ink transition-colors hover:border-ink-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50";

/*
 * Every panel takes `provider` (normalizeProvider(summary.provider)) and `currency`. Without them they behave as
 * before (card form, USD), which is what Stripe and the mock provider still use.
 */

/* ============================================================ payment methods */
export function PaymentMethodsPanel({ target, methods, testCards, reload, locked = false, provider = null, currency = "USD", canManage = true, accountId = null }) {
  const { t } = useTranslation("billing");
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(null);
  const ui = paymentSetupUi(provider, { canManage });
  const rows = methods.map((m) => ({ m, d: describePaymentMethod(m, currency) }));
  const waiting = rows.some((r) => r.d.status === "pending");
  usePendingRefresh(waiting, reload);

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

  const addAction = ui.flow === "manual" ? null : ui.flow === "razorpay"
    ? <SetUpAutoPayButton target={target} provider={provider} currency={currency} onSaved={reload} lock={ui.locked} accountId={accountId} icon={Plus} label={methods.length ? t("panels.methods.add_another") : ui.addLabel} variant="default" />
    : ui.locked
      ? <LockedAction lock={ui.locked} label={t("panels.methods.add_card_label")} accountId={accountId} variant="default" icon={Plus}>{ui.addLabel}</LockedAction>
      : <Button size="sm" onClick={() => setAdding(true)} disabled={locked}><Plus aria-hidden="true" className="w-3.5 h-3.5" /> {ui.addLabel}</Button>;

  return (
    <Panel title={t("panels.methods.title")} desc={ui.panelDesc} flush actions={addAction}>
      {methods.length === 0 ? (
        <Empty icon={CreditCard} title={ui.emptyTitle} desc={ui.emptyDesc} />
      ) : (
        <ul className="border-t border-line">
          {rows.map(({ m, d }) => (
            <li key={m.id} className="flex min-h-14 items-center gap-3 border-b border-line px-5 py-2.5 last:border-b-0">
              <CardBrand brand={d.badge} />
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 text-[13.5px] font-medium text-ink">
                  <span className="tabular-nums">{d.title}</span>
                  {m.is_default && <StatusPill tone="neutral" dot={false}>{t("panels.methods.default")}</StatusPill>}
                  {d.status === "pending" && <StatusPill tone="amber">{t("panels.methods.waiting_for_bank")}</StatusPill>}
                  {d.status === "inactive" && <StatusPill tone="red">{t("panels.methods.inactive")}</StatusPill>}
                </p>
                {d.detail && <p className="mt-0.5 text-[12px] text-ink-3 tabular-nums">{d.detail}</p>}
              </div>
              {!m.is_default && d.status === "active" && (
                <Button size="sm" variant="ghost" disabled={busy === m.id || locked || !canManage} onClick={() => act(m.id, "set_default_card", ui.flow === "card" ? t("panels.methods.default_card_updated") : t("panels.methods.default_method_updated"))}><Star aria-hidden="true" className="w-3.5 h-3.5" /> {t("panels.methods.make_default")}</Button>
              )}
              <Button size="sm" variant="ghost" aria-label={t("panels.methods.remove_named", { name: d.title })} className="text-ink-3 hover:bg-red-500/10 hover:text-red-300" disabled={busy === m.id || locked || !canManage} onClick={() => act(m.id, "remove_card", ui.flow === "card" ? t("panels.methods.card_removed") : t("panels.methods.method_removed"))}>
                {busy === m.id ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {waiting && <p role="status" className="border-t border-line px-5 py-3 text-[12.5px] text-amber-200">{t("panels.methods.bank_confirming")}</p>}
      {ui.showAutopayExplainer && <div className="border-t border-line px-5 py-4"><AutoPayExplainer /></div>}
      {ui.flow === "card" && (
        <CardDialog
          open={adding}
          onClose={() => setAdding(false)}
          testCards={testCards}
          onSubmit={async (card) => {
            await bill(target, "add_card", { card, makeDefault: methods.length === 0 });
            toast.success(t("panels.card_added"));
            await reload();
          }}
        />
      )}
    </Panel>
  );
}

/* ================================================================== invoices */
export function InvoicesPanel({ target, account, onChanged, provider = null, currency, canManage = true, accountId = null }) {
  const { t } = useTranslation("billing");
  const { data, loading, error, reload } = useAsync(() => bill(target, "invoices"), [target.agencyId, target.accountId]);
  const [filter, setFilter] = useState("all");
  const [busy, setBusy] = useState(null);
  const [awaiting, setAwaiting] = useState(null); // invoice id paid in Checkout but not confirmed yet
  const all = data?.invoices || [];
  const processing = all.some(isInvoiceProcessing) || Boolean(awaiting);
  const refreshAll = () => { reload(); onChanged?.(); };
  usePendingRefresh(processing, refreshAll);

  // A payment we were waiting for has settled: say how it ended, once.
  useEffect(() => {
    if (!awaiting || !data) return;
    const inv = all.find((i) => i.id === awaiting);
    if (!inv || isInvoiceProcessing(inv)) return;
    setAwaiting(null);
    if (inv.status === "paid") toast.success(inv.number ? t("panels.invoices.paid_named", { number: inv.number }) : t("panels.invoices.paid"));
  }, [data]);

  const retry = async (inv) => {
    setBusy(inv.id);
    try {
      await bill(target, "retry_payment");
      toast.success(t("panels.invoices.payment_succeeded"));
      await reload();
      onChanged?.();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(null);
    }
  };

  const paid = async (kind, outcome, inv) => {
    if (kind === "pending") setAwaiting(inv.id);
    await reload();
    onChanged?.();
  };

  // The server builds the PDF: a paid GST invoice is the tax invoice, an unpaid one a proforma, others a plain invoice.
  const download = async (inv) => {
    setBusy(`pdf_${inv.id}`);
    try {
      saveBase64Pdf(await bill(target, "invoice_pdf", { id: inv.id }));
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(null);
    }
  };

  if (loading && !data) {
    return (
      <Panel title={t("panels.invoices.title")} desc={t("panels.invoices.description")} flush>
        <SkeletonTable rows={6} cols={6} className="border-t border-line" />
      </Panel>
    );
  }
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  const rows = all.filter((i) => invoiceMatchesFilter(i, filter));
  const money = (inv) => fmtMoney(inv.total_cents, billingCurrency({ provider, account, record: inv }) || currency);

  return (
    <div className="flex flex-col gap-4">
      {processing && <ProcessingNotice onRefresh={refreshAll} refreshing={loading} />}
      <Panel
        title={t("panels.invoices.title")}
        desc={t("panels.invoices.description")}
        flush
        actions={
          <Segmented
            value={filter}
            onChange={setFilter}
            items={[{ key: "all", label: t("panels.invoices.filter.all") }, { key: "paid", label: t("panels.invoices.filter.paid") }, { key: "open", label: t("panels.invoices.filter.open") }, { key: "void", label: t("panels.invoices.filter.void") }]}
          />
        }
      >
        {rows.length === 0 ? (
          <Empty icon={Receipt} title={filter === "all" ? t("panels.invoices.empty") : t(`panels.invoices.empty_filtered.${filter}`)} desc={filter === "all" ? t("panels.invoices.empty_hint") : t("panels.invoices.empty_filtered_hint")} />
        ) : (
          <div className="overflow-x-auto border-t border-line">
            <table className="w-full">
              <thead>
                <tr>
                  <th className={TH}>{t("panels.invoices.col.invoice")}</th><th className={TH}>{t("panels.col.date")}</th><th className={TH}>{t("panels.col.description")}</th><th className={TH}>{t("panels.invoices.col.method")}</th><th className={cn(TH, "text-right")}>{t("panels.col.amount")}</th><th className={TH}>{t("panels.invoices.col.status")}</th><th className={TH}><span className="sr-only">{t("panels.col.actions")}</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((inv) => {
                  const a = invoiceActions(inv, provider, { canPay: canManage });
                  const method = inv.payment_method ? describePaymentMethod(inv.payment_method, currency) : null;
                  const note = isRazorpay(provider) ? a.note : inv.failure_message && inv.status === "open" ? inv.failure_message : null;
                  return (
                    <tr key={inv.id} className={TR}>
                      <td className={cn(TD, "font-mono text-[12px] text-ink-3 whitespace-nowrap")}>
                        {inv.tax_number ? <><span className="text-ink">{inv.tax_number}</span><span className="block text-[11px]">{inv.number}</span></> : inv.number}
                      </td>
                      <td className={cn(TD, "whitespace-nowrap tabular-nums")}>{fmtDate(inv.created_at)}</td>
                      <td className={cn(TD, "py-2 text-ink")}>{inv.description}{note && !a.processing && <p className={cn("text-[12px]", inv.status === "requires_action" ? "text-amber-200" : "text-red-300")}>{note}</p>}</td>
                      <td className={cn(TD, "whitespace-nowrap")}>{method ? method.title : "-"}</td>
                      <td className={cn(TD, "text-right font-medium text-ink tabular-nums")}>{money(inv)}</td>
                      <td className={TD}><StatusBadge status={inv.status} /></td>
                      <td className={cn(TD, "text-right whitespace-nowrap")}>
                        <div className="flex items-center justify-end gap-1">
                          {a.action === "pay_now" && (
                            <PayInvoiceButton target={target} provider={provider} invoice={inv} canPay={canManage} accountId={accountId} onDone={paid} variant={inv.status === "requires_action" ? "default" : "outline"} />
                          )}
                          {a.action === "how_to_pay" && <LockedAction lock={a.locked} label={a.label} accountId={accountId}>{a.label}</LockedAction>}
                          {a.action === "retry" && (a.locked
                            ? <LockedAction lock={a.locked} label={t("panels.invoices.retry_label")} accountId={accountId}>{t("panels.invoices.retry")}</LockedAction>
                            : (
                              <Button size="sm" variant="outline" disabled={busy === inv.id} onClick={() => retry(inv)}>
                                {busy === inv.id ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw aria-hidden="true" className="w-3.5 h-3.5" />} {t("panels.invoices.retry")}
                              </Button>
                            ))}
                          <Button size="sm" variant="ghost" aria-label={t("panels.invoices.download_label", { number: inv.tax_number || inv.number })} title={inv.tax_number ? t("panels.invoices.download_tax") : t("panels.invoices.download")} disabled={busy === `pdf_${inv.id}`} onClick={() => download(inv)}>
                            {busy === `pdf_${inv.id}` ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : <Download aria-hidden="true" className="w-3.5 h-3.5" />}
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      <CreditNotesPanel target={target} currency={currency} refreshKey={all.length + all.reduce((n, i) => n + (i.refund_count || 0), 0)} />
    </div>
  );
}

/* ============================================================= credit notes */
/** Credit notes issued against this account's GST invoices (refunds). Shown only when there are some. */
function CreditNotesPanel({ target, currency, refreshKey }) {
  const { t } = useTranslation("billing");
  const { data, error } = useAsync(() => bill(target, "credit_notes"), [target.agencyId, target.accountId, refreshKey]);
  const [busy, setBusy] = useState(null);
  const notes = data?.credit_notes || [];
  if (error || notes.length === 0) return null;
  const download = async (n) => {
    setBusy(n.id);
    try {
      saveBase64Pdf(await bill(target, "credit_note_pdf", { id: n.id }));
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <Panel title={t("panels.credit_notes.title")} desc={t("panels.credit_notes.description")} flush>
      <div className="overflow-x-auto border-t border-line">
        <table className="w-full">
          <thead><tr><th className={TH}>{t("panels.credit_notes.col.number")}</th><th className={TH}>{t("panels.col.date")}</th><th className={TH}>{t("panels.credit_notes.col.invoice")}</th><th className={TH}>{t("panels.credit_notes.col.reason")}</th><th className={cn(TH, "text-right")}>{t("panels.col.amount")}</th><th className={TH}><span className="sr-only">{t("panels.col.actions")}</span></th></tr></thead>
          <tbody>
            {notes.map((n) => (
              <tr key={n.id} className={TR}>
                <td className={cn(TD, "font-mono text-[12px] text-ink whitespace-nowrap")}>{n.number}</td>
                <td className={cn(TD, "whitespace-nowrap tabular-nums")}>{fmtDate(n.date)}</td>
                <td className={cn(TD, "font-mono text-[12px] whitespace-nowrap")}>{n.invoice_number}</td>
                <td className={TD}>{n.reason}</td>
                <td className={cn(TD, "text-right font-medium text-ink tabular-nums")}>{fmtMoney(n.total_minor, String(n.currency || currency || "usd").toUpperCase())}</td>
                <td className={cn(TD, "text-right")}>
                  <Button size="sm" variant="ghost" aria-label={t("panels.credit_notes.download_label", { number: n.number })} disabled={busy === n.id} onClick={() => download(n)}>
                    {busy === n.id ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : <Download aria-hidden="true" className="w-3.5 h-3.5" />}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

/* =================================================================== wallet */
/** Ledger entry types with a label (panels.wallet.type.<type>); an unknown type shows as it is. */
const TX_TYPES = new Set(["topup", "auto_recharge", "usage", "usage_refund", "adjustment", "refund"]);

/**
 * `walletLimits`: catalog.prices.wallet (the server's top-up limits). `canChangeSpendBlock`: only whoever issues the
 * wallet may let it go below zero - the platform for an agency wallet, the agency for a sub-account wallet (the server
 * enforces it; this only explains it).
 */
export function WalletPanel({ target, account, methods, testCards, reload, isAgency, provider = null, currency = "USD", canManage = true, accountId = null, walletLimits = null, canChangeSpendBlock = false }) {
  const { t } = useTranslation("billing");
  const { data, loading, error, reload: reloadTx } = useAsync(() => bill(target, "transactions", { limit: 100 }), [target.agencyId, target.accountId, account.wallet.balance_micros]);
  const rz = isRazorpay(provider);
  const manual = provider?.name === "manual"; // nothing can be charged automatically
  const trialEmails = isAgency ? Number(account.trial_emails_per_day) || 0 : 0;
  const opts = topUpOptions(currency, walletLimits);
  const [more, setMore] = useState({ rows: [], cursor: undefined, busy: false }); // older ledger pages
  const [exporting, setExporting] = useState(false);
  const [topUp, setTopUp] = useState(false);
  const [amount, setAmount] = useState(opts.defaultMinor);
  const [custom, setCustom] = useState("");
  const [pm, setPm] = useState("");
  const [newCard, setNewCard] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ar, setAr] = useState(account.wallet.auto_recharge);
  const [savingAr, setSavingAr] = useState(false);
  const [pendingTopUp, setPendingTopUp] = useState(null); // { invoiceId, minor, since }: paid in Razorpay, waiting for the bank
  const addRef = useRef(null);
  const checkout = useCheckoutFlow(provider);

  useEffect(() => setAr(account.wallet.auto_recharge), [account.wallet.auto_recharge]);
  useEffect(() => { setPm(account.default_payment_method_id || methods[0]?.id || ""); }, [account.default_payment_method_id, methods]);

  const balance = account.wallet.balance_micros;
  // "Low" = below the auto-recharge threshold when it is on, else 5 currency units.
  const lowAt = account.wallet.auto_recharge?.enabled ? (Number(account.wallet.auto_recharge.threshold_cents) || 0) * 10000 : 5e6;
  const low = balance < lowAt;
  const picked = topUpAmount({ preset: amount, custom }, currency, walletLimits);
  const cents = picked.minor;
  const lock = checkoutLock(provider, { canManage });
  const zero = fmtMoney(0, currency, { trimZeros: true });
  const sym = currencySymbol(currency);

  // A pending top-up is done once ITS credit is in the ledger (the payment webhook writes it). A usage debit that moves
  // the balance meanwhile is not a credit, so the balance alone is never taken as "added".
  usePendingRefresh(Boolean(pendingTopUp), reload);
  useEffect(() => {
    if (pendingTopUp && topUpCredited(pendingTopUp, data?.transactions)) {
      toast.success(t("panels.wallet.added", { amount: fmtMoney(pendingTopUp.minor, currency) }));
      setPendingTopUp(null);
    }
  }, [data]);
  // The ledger is paged (newest first); older pages load on demand and reset whenever the first page reloads.
  useEffect(() => { setMore({ rows: [], cursor: undefined, busy: false }); }, [data]);
  const rows = [...(data?.transactions || []), ...more.rows];
  const nextCursor = more.cursor === undefined ? data?.next_cursor || null : more.cursor;
  const loadMore = async () => {
    setMore((m) => ({ ...m, busy: true }));
    try {
      const page = await bill(target, "transactions", { limit: 100, cursor: nextCursor });
      setMore((m) => ({ rows: [...m.rows, ...(page.transactions || [])], cursor: page.next_cursor || null, busy: false }));
    } catch (e) {
      toast.error(e.message);
      setMore((m) => ({ ...m, busy: false }));
    }
  };
  const exportCsv = async () => {
    setExporting(true);
    try {
      const out = await bill(target, "transactions_csv");
      const url = URL.createObjectURL(new Blob([out.csv], { type: "text/csv;charset=utf-8" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = out.filename || "wallet.csv";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      if (out.truncated) toast.message(t("panels.wallet.export_truncated", { count: out.rows, n: formatNumber(out.rows) }));
    } catch (e) {
      toast.error(e.message);
    } finally {
      setExporting(false);
    }
  };

  const doTopUp = async () => {
    setBusy(true);
    try {
      await bill(target, "top_up", { amountCents: cents, paymentMethodId: pm });
      toast.success(t("panels.wallet.added", { amount: fmtMoney(cents, currency) }));
      setTopUp(false); setCustom("");
      await reload(); reloadTx();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };

  /** Razorpay: top_up_start -> Checkout -> top_up_complete. The dialog closes before Razorpay opens. */
  const doRazorpayTopUp = async () => {
    const minor = cents;
    const since = Date.now();
    let invoiceId = null;
    const outcome = await checkout.run({
      start: async () => {
        const r = await bill(target, "top_up_start", { amount_minor: minor });
        invoiceId = r?.invoice_id || null;
        return r;
      },
      complete: (resp) => bill(target, "top_up_complete", resp),
      returnFocusTo: addRef.current,
      beforeOpen: async () => { setTopUp(false); setCustom(""); await waitForDialogsToClose(); },
    });
    if (outcome.kind === "error" && outcome.stage === "start") { toast.error(outcome.message); return; } // dialog still open: fix and retry
    const kind = announceOutcome(outcome, { success: t("panels.wallet.added", { amount: fmtMoney(minor, currency) }) });
    if (kind === "pending") setPendingTopUp({ invoiceId, minor, since });
    if (!["busy", "dismissed"].includes(kind)) { await reload(); reloadTx(); }
  };

  const saveAr = async () => {
    setSavingAr(true);
    try {
      await bill(target, "auto_recharge", { settings: { enabled: ar.enabled, threshold_cents: Number(ar.threshold_cents), amount_cents: Number(ar.amount_cents) } });
      toast.success(ar.enabled ? t("panels.wallet.ar_enabled") : t("panels.wallet.ar_disabled"));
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

  const arHints = autoRechargeHints(provider, { amountMinor: ar.amount_cents });
  const needsAutoPay = rz && !account.default_payment_method_id;
  const payBusy = busy || checkout.busy;

  return (
    <div className="flex flex-col gap-6">
      {low && trialEmails > 0 && (
        <Notice tone="neutral" icon={Info}>{t("panels.wallet.trial_emails", { count: trialEmails, n: formatNumber(trialEmails) })}</Notice>
      )}
      {low && !trialEmails && (
        <Notice tone="amber" icon={AlertTriangle}>
          {balance <= 0 ? t("panels.wallet.empty") : t("panels.wallet.low")} {account.wallet.block_on_empty ? t("panels.wallet.blocked") : t("panels.wallet.add_or_auto")}
        </Notice>
      )}
      {pendingTopUp && (
        <ProcessingNotice onRefresh={() => { reload(); reloadTx(); }}>
          {t("panels.wallet.pending_top_up", { amount: fmtMoney(pendingTopUp.minor, currency) })}
        </ProcessingNotice>
      )}

      <div className={cn("grid gap-3", (!manual || canChangeSpendBlock) && "md:grid-cols-3")}>
        <section className="panel flex flex-col p-5">
          <p className="flex items-center gap-1.5 text-[12.5px] font-medium text-ink-3"><WalletIcon aria-hidden="true" className="w-3.5 h-3.5 text-ink-4" /> {isAgency ? t("panels.wallet.agency_wallet") : t("panels.wallet.balance")}</p>
          <p className="mt-2 text-[26px] font-semibold leading-8 tracking-[-0.02em] text-ink tabular-nums">{fmtMicros(balance, 2, currency)}</p>
          <p className="mt-1 text-[12px] text-ink-3">{t("panels.wallet.pays_for")}</p>
          <div className="mt-auto pt-4">
            {lock
              ? <LockedAction lock={lock} label={t("panels.wallet.add_funds_label")} accountId={accountId} size="default" variant="default" className={manual && !canChangeSpendBlock ? undefined : "w-full"} icon={Plus}>{t("panels.wallet.add_funds")}</LockedAction>
              : (
                <Button ref={addRef} onClick={() => { if (!checkout.busy) setTopUp(true); }} {...busyButtonProps(checkout.busy, "w-full")}>
                  {checkout.busy ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" /> : <Plus aria-hidden="true" className="w-4 h-4" />}
                  {checkout.busy ? STAGE_LABEL[checkout.stage] : t("panels.wallet.add_funds")}
                </Button>
              )}
          </div>
        </section>
        {(!manual || canChangeSpendBlock) && <Panel title={t("panels.wallet.ar_title")} desc={t("panels.wallet.ar_description")} className="md:col-span-2" flush>
          <div className="border-t border-line px-5">
            {needsAutoPay && (
              <Notice tone="neutral" icon={Info} className="mt-3.5"
                action={<SetUpAutoPayButton target={target} provider={provider} currency={currency} onSaved={reload} lock={paymentSetupUi(provider, { canManage }).locked} accountId={accountId} variant="outline" />}>
                {t("panels.wallet.ar_needs_autopay")}
              </Notice>
            )}
            <div className="flex items-center justify-between gap-4 py-3.5">
              <Label htmlFor="ar-enabled" className="text-[13px] font-medium text-ink">{t("panels.wallet.ar_toggle")}</Label>
              <Switch id="ar-enabled" checked={Boolean(ar.enabled)} onCheckedChange={(v) => setAr({ ...ar, enabled: v })} />
            </div>
            <div className={cn("grid grid-cols-2 gap-3 pb-4", !ar.enabled && "opacity-50 pointer-events-none")}>
              <div className="space-y-1.5">
                <Label htmlFor="ar-threshold" className="text-[12.5px] font-medium text-ink-2">{t("panels.wallet.ar_threshold", { symbol: sym })}</Label>
                <Input id="ar-threshold" type="number" inputMode="decimal" min="5" className="tabular-nums" value={fromMinor(ar.threshold_cents || 0, currency)} onChange={(e) => setAr({ ...ar, threshold_cents: toMinor(e.target.value, currency) || 0 })} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ar-amount" className="text-[12.5px] font-medium text-ink-2">{t("panels.wallet.ar_amount", { symbol: sym })}</Label>
                <Input id="ar-amount" type="number" inputMode="decimal" min="10" className="tabular-nums" aria-describedby={arHints.length ? "ar-hints" : undefined} value={fromMinor(ar.amount_cents || 0, currency)} onChange={(e) => setAr({ ...ar, amount_cents: toMinor(e.target.value, currency) || 0 })} />
              </div>
            </div>
            {arHints.length > 0 && (
              <ul id="ar-hints" className="-mt-1 space-y-1 pb-3 text-[12px] leading-5 text-ink-3">
                {arHints.map((h, i) => <li key={h} className={i > 0 ? "text-amber-200" : undefined}>{h}</li>)}
              </ul>
            )}
            {ar.last_error && <p role="alert" className="-mt-2 pb-3 text-[12px] text-red-300">{t("panels.wallet.ar_last_error", { error: ar.last_error })}</p>}
            <div className="flex items-center justify-between gap-4 border-t border-line py-3.5">
              <div>
                <Label htmlFor="ar-block" className="text-[13px] font-medium text-ink">{t("panels.wallet.block_title")}</Label>
                <p className="mt-0.5 text-[12px] text-ink-3">
                  {t("panels.wallet.block_hint", { zero })}
                  {!canChangeSpendBlock && ` ${isAgency ? t("panels.wallet.block_platform_only") : t("panels.wallet.block_agency_only")}`}
                </p>
              </div>
              <Switch id="ar-block" checked={account.wallet.block_on_empty} onCheckedChange={toggleBlock} disabled={!canChangeSpendBlock} />
            </div>
          </div>
          <div className="flex justify-end border-t border-line px-5 py-3">
            <Button size="sm" onClick={saveAr} disabled={savingAr}>{savingAr && <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" />} {savingAr ? t("common:status.saving") : t("panels.wallet.ar_save")}</Button>
          </div>
        </Panel>}
      </div>

      <Panel
        title={t("panels.wallet.tx_title")} desc={t("panels.wallet.tx_description")} flush
        actions={rows.length > 0 ? (
          <Button size="sm" variant="outline" onClick={exportCsv} disabled={exporting}>
            {exporting ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : <Download aria-hidden="true" className="w-3.5 h-3.5" />} {t("panels.wallet.export_csv")}
          </Button>
        ) : null}
      >
        {loading ? <SkeletonTable rows={6} cols={5} className="border-t border-line" /> : error ? <div className="px-5 pb-5"><ErrorBox message={error} onRetry={reloadTx} /></div> : (rows.length === 0 ? (
          <Empty icon={WalletIcon} title={t("panels.wallet.tx_empty")} desc={t("panels.wallet.tx_empty_hint")} />
        ) : (
          <div className="overflow-x-auto border-t border-line">
            <table className="w-full">
              <thead><tr><th className={TH}>{t("panels.col.date")}</th><th className={TH}>{t("panels.wallet.col_type")}</th><th className={TH}>{t("panels.col.description")}</th><th className={cn(TH, "text-right")}>{t("panels.col.amount")}</th><th className={cn(TH, "text-right")}>{t("panels.wallet.col_balance")}</th></tr></thead>
              <tbody>
                {rows.map((tx) => (
                  <tr key={tx.id} className={TR}>
                    <td className={cn(TD, "whitespace-nowrap tabular-nums")}>{fmtDate(tx.created_at, true)}</td>
                    <td className={TD}><span className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-ink-2">{tx.amount_micros >= 0 ? <ArrowDownLeft aria-hidden="true" className="w-3 h-3 text-emerald-400" /> : <ArrowUpRight aria-hidden="true" className="w-3 h-3 text-ink-4" />}{TX_TYPES.has(tx.type) ? t(`panels.wallet.type.${tx.type}`) : tx.type}</span></td>
                    <td className={TD}>{tx.description}</td>
                    <td className={cn(TD, "text-right tabular-nums", tx.amount_micros >= 0 ? "text-emerald-300" : "text-ink")}>{tx.amount_micros >= 0 ? "+" : ""}{fmtMicros(tx.amount_micros, "auto", tx.currency || currency)}</td>
                    <td className={cn(TD, "text-right tabular-nums text-ink-3")}>{fmtMicros(tx.balance_after_micros, 2, tx.currency || currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {nextCursor && (
              <div className="flex justify-center border-t border-line px-5 py-3">
                <Button size="sm" variant="outline" onClick={loadMore} disabled={more.busy}>
                  {more.busy && <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" />} {t("panels.wallet.load_older")}
                </Button>
              </div>
            )}
          </div>
        ))}
      </Panel>

      <Dialog open={topUp} onOpenChange={(v) => !payBusy && setTopUp(v)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("panels.wallet.top_up_title")}</DialogTitle>
            <DialogDescription>{rz ? t("panels.wallet.top_up_razorpay") : t("panels.wallet.top_up_immediate")}</DialogDescription>
          </DialogHeader>
          {opts.unavailable ? (
            <Notice tone="amber" icon={AlertTriangle}>{picked.error}</Notice>
          ) : (
            <>
              <div role="radiogroup" aria-label={t("panels.col.amount")} className="grid grid-cols-4 gap-2">
                {opts.presets.map((a) => {
                  const sel = !custom && amount === a;
                  return (
                    <button key={a} type="button" role="radio" aria-checked={sel} onClick={() => { setAmount(a); setCustom(""); }}
                      className={cn("h-9 rounded-lg border text-[13px] font-medium tabular-nums transition-colors", sel ? "border-line-2 bg-surface-4 text-ink" : "border-line text-ink-2 hover:bg-surface-2 hover:text-ink")}>
                      {fmtMoney(a, currency, { trimZeros: true })}
                    </button>
                  );
                })}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="topup-custom" className="text-[12.5px] font-medium text-ink-2">
                  {t("panels.wallet.custom_amount", { min: fmtMoney(opts.min, currency, { trimZeros: true }), max: fmtMoney(opts.max, currency, { trimZeros: true }) })}
                </Label>
                <Input id="topup-custom" type="text" inputMode="decimal" autoComplete="off" className="tabular-nums" value={custom} onChange={(e) => setCustom(e.target.value)} placeholder={t("panels.wallet.other_amount")}
                  aria-invalid={picked.error ? true : undefined} aria-describedby={picked.error ? "topup-custom-err" : undefined} />
                {picked.error && <p id="topup-custom-err" role="alert" className="text-[12px] text-red-300">{picked.error}</p>}
              </div>
              {account.tax?.charges_gst && (
                <p className="text-[12px] text-ink-3">
                  {t("panels.wallet.gst_note", { rate: formatNumber(account.tax.rate) })}
                </p>
              )}
            </>
          )}
          {!rz && (
            <div className="space-y-1.5">
              <Label htmlFor="topup-method" className="text-[12.5px] font-medium text-ink-2">{t("panels.wallet.pay_with")}</Label>
              {methods.length === 0 ? (
                <Button variant="outline" className="w-full" onClick={() => setNewCard(true)}><Plus aria-hidden="true" className="w-3.5 h-3.5" /> {t("panels.wallet.add_card_first")}</Button>
              ) : (
                <select id="topup-method" value={pm} onChange={(e) => setPm(e.target.value)} className={SELECT_CLS}>
                  {methods.map((m) => <option key={m.id} value={m.id}>{describePaymentMethod(m, currency).title}</option>)}
                </select>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setTopUp(false)} disabled={payBusy}>{t("common:actions.cancel")}</Button>
            {rz ? (
              <Button onClick={doRazorpayTopUp} disabled={payBusy || !cents || Boolean(picked.error)} aria-busy={checkout.busy || undefined}>
                {checkout.busy && <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" />} {checkout.busy ? STAGE_LABEL[checkout.stage] : t("panels.wallet.continue_to_pay", { amount: fmtMoney(cents || 0, currency) })}
              </Button>
            ) : (
              <Button onClick={doTopUp} disabled={busy || !pm || !(cents >= opts.min) || Boolean(picked.error)}>{busy && <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" />} {t("panels.wallet.pay", { amount: fmtMoney(cents || 0, currency) })}</Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {!rz && (
        <CardDialog open={newCard} onClose={() => setNewCard(false)} testCards={testCards}
          onSubmit={async (card) => { await bill(target, "add_card", { card, makeDefault: true }); toast.success(t("panels.card_added")); await reload(); }} />
      )}
    </div>
  );
}

/* ==================================================================== usage */
/** `usageBilling`: catalog.usage_billing - who pays the provider per usage type (own Twilio / email account usage costs the wallet nothing). */
export function UsagePanel({ target, rateCard, isAgency, currency = "USD", rateCurrency, usageBilling = null }) {
  const { t } = useTranslation("billing");
  const { data, loading, error, reload } = useAsync(() => bill(target, "usage", { periods: 6 }), [target.agencyId, target.accountId]);
  const [idx, setIdx] = useState(0);
  if (loading) {
    return (
      <div className="flex flex-col gap-6">
        <SkeletonGroup className="flex items-center justify-between gap-3"><Skeleton className="h-9 w-48 rounded-lg" /><Skeleton className="h-8 w-24 rounded-lg" /></SkeletonGroup>
        <SkeletonStats count={3} grid="grid grid-cols-1 gap-3 sm:grid-cols-3" />
        <Panel title={t("panels.usage.by_type")} desc={t("panels.usage.by_type_hint")}>
          <SkeletonGroup className="flex flex-col gap-5">
            {["w-28", "w-20", "w-36"].map((w) => (
              <div key={w} className="space-y-2.5">
                <div className="flex justify-between gap-3"><Skeleton className={`h-3 ${w}`} /><Skeleton className="h-3 w-24" /></div>
                <Skeleton className="h-1.5 w-full rounded-full opacity-60" />
              </div>
            ))}
          </SkeletonGroup>
        </Panel>
      </div>
    );
  }
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  const p = data.periods[idx];
  const cats = Object.entries(p.by_category || {}).sort((a, b) => b[1].cost_micros - a[1].cost_micros);
  const accounts = Object.entries(p.by_account || {}).sort((a, b) => b[1].cost_micros - a[1].cost_micros);
  const max = Math.max(...cats.map(([, v]) => v.cost_micros), 1);
  const micros = (v, digits = "auto") => fmtMicros(v, digits, currency);
  const rate = (v) => fmtMicros(v, "auto", rateCurrency || currency);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Label htmlFor="usage-period" className="text-[12.5px] font-medium text-ink-3">{t("panels.usage.period")}</Label>
          <select id="usage-period" value={idx} onChange={(e) => setIdx(Number(e.target.value))} className={cn(SELECT_CLS, "w-48")}>
            {data.periods.map((x, i) => <option key={x.period} value={i}>{periodLabel(x.period)}</option>)}
          </select>
        </div>
        <Button variant="outline" size="sm" onClick={reload}><RefreshCw aria-hidden="true" className="w-3.5 h-3.5" /> {t("common:actions.refresh")}</Button>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <StatCard label={t("panels.usage.total")} value={micros(p.total_micros, 2)} hint={periodLabel(p.period)} />
        <StatCard label={t("panels.usage.messages")} value={formatNumber((p.by_category.sms_outbound?.units || 0) + (p.by_category.whatsapp?.units || 0) + (p.by_category.email?.units || 0))} hint={t("panels.usage.messages_hint")} />
        <StatCard label={t("panels.usage.call_minutes")} value={formatNumber((p.by_category.call_outbound?.units || 0) + (p.by_category.call_inbound?.units || 0))} hint={t("panels.usage.call_minutes_hint")} />
      </div>
      <Panel title={t("panels.usage.by_type")} desc={t("panels.usage.by_type_hint")}>
        {cats.length === 0 ? <Empty icon={BarChart3} title={t("panels.usage.empty")} desc={t("panels.usage.empty_hint")} /> : (
          <div className="space-y-4">
            {cats.map(([cat, v]) => (
              <div key={cat}>
                <div className="mb-2 flex items-baseline justify-between gap-3 text-[12.5px]">
                  <span className="font-medium text-ink-2">{rateCard?.[cat]?.label || cat}</span>
                  <span className="tabular-nums text-ink-3">{rateCard?.[cat]?.unit ? t("panels.usage.units_named", { count: v.units, n: formatNumber(v.units), unit: rateCard[cat].unit }) : t("panels.usage.units", { count: v.units, n: formatNumber(v.units) })} · <span className="font-medium text-ink">{micros(v.cost_micros)}</span></span>
                </div>
                <Meter label={t("panels.usage.share", { name: rateCard?.[cat]?.label || cat })} pct={Math.max((v.cost_micros / max) * 100, 2)} tone="bg-primary" />
              </div>
            ))}
          </div>
        )}
      </Panel>
      {isAgency && accounts.length > 0 && (
        <Panel title={t("panels.usage.by_sub_account")} flush>
          <div className="overflow-x-auto border-t border-line">
            <table className="w-full">
              <thead><tr><th className={TH}>{t("panels.usage.col_sub_account")}</th><th className={cn(TH, "text-right")}>{t("panels.usage.col_units")}</th><th className={cn(TH, "text-right")}>{t("panels.usage.col_cost")}</th></tr></thead>
              <tbody>{accounts.map(([id, v]) => (
                <tr key={id} className={TR}><td className={cn(TD, "text-ink")}>{data.names?.[id] || id}</td><td className={cn(TD, "text-right tabular-nums")}>{formatNumber(v.units)}</td><td className={cn(TD, "text-right tabular-nums")}>{micros(v.cost_micros)}</td></tr>
              ))}</tbody>
            </table>
          </div>
        </Panel>
      )}
      <Panel title={t("panels.usage.rates")} desc={t("panels.usage.rates_hint")}>
        <dl className="grid gap-x-8 sm:grid-cols-2">
          {Object.entries(rateCard || {}).map(([k, r]) => {
            const note = usageBillingNote(usageBilling?.[k]);
            return (
              <div key={k} className="flex justify-between gap-3 border-b border-line py-2 text-[13px]">
                <dt className="text-ink-2">{r.label}{note && <span className="block text-[11.5px] text-ink-4">{note}</span>}</dt>
                <dd className="tabular-nums text-ink-3"><Trans t={t} i18nKey="panels.usage.rate_per_unit" values={{ rate: rate(r.micros), unit: r.unit }} components={{ n: <span className="text-ink" /> }} /></dd>
              </div>
            );
          })}
        </dl>
      </Panel>
    </div>
  );
}

/* ================================================================== details */
export function BillingDetailsPanel({ target, account, reload }) {
  const { t } = useTranslation("billing");
  const d = account.billing_details || {};
  const isAgency = target.scope === "agency";
  const [f, setF] = useState({
    // A GSTIN typed into the old free-text tax ID field moves to the GSTIN field.
    ...d, address: { ...(d.address || {}) }, gstin: d.gstin || (d.tax_id && !gstinProblem(d.tax_id) ? String(d.tax_id).toUpperCase() : ""), legal_name: d.legal_name || "", state_code: d.state_code || "",
    gst_seller: { enabled: false, registration: "regular", invoice_prefix: "INV", credit_note_prefix: "CN", default_sac: "998315", default_gst_rate: 18, lut_arn: "", ...(d.gst_seller || {}) },
  });
  const [busy, setBusy] = useState(false);
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const setA = (k, v) => setF((x) => ({ ...x, address: { ...x.address, [k]: v } }));
  const setS = (patch) => setF((x) => ({ ...x, gst_seller: { ...x.gst_seller, ...patch } }));
  const inIndia = f.address?.country === "IN" || (!f.address?.country && Boolean(f.gstin || f.state_code));
  const gstinErr = gstinProblem(f.gstin);
  const fromGstin = gstinState(f.gstin);
  const save = async () => {
    setBusy(true);
    try {
      const details = { ...f, state_code: fromGstin || f.state_code };
      if (!isAgency) delete details.gst_seller;
      await bill(target, "update_details", { details });
      toast.success(t("panels.details.saved"));
      await reload();
    } catch (e) { toast.error(e.message); } finally { setBusy(false); }
  };
  const field = (id, label, props) => (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-[12.5px] font-medium text-ink-2">{label}</Label>
      <Input id={id} {...props} />
    </div>
  );
  return (
    <Panel title={t("panels.details.title")} desc={t("panels.details.description")} flush>
      <div className="border-t border-line px-5 py-5">
        <div className="grid gap-x-4 gap-y-4 sm:grid-cols-2">
          {field("bd-name", t("panels.details.name"), { name: "organization", autoComplete: "organization", value: f.name || "", onChange: (e) => set("name", e.target.value) })}
          {field("bd-email", t("panels.details.email"), { type: "email", name: "email", autoComplete: "email", spellCheck: false, value: f.email || "", onChange: (e) => set("email", e.target.value) })}
          {field("bd-phone", t("panels.details.phone"), { type: "tel", name: "tel", autoComplete: "tel", value: f.phone || "", onChange: (e) => set("phone", e.target.value) })}
          {field("bd-tax", inIndia ? t("panels.details.other_tax_id") : t("panels.details.tax_id"), { name: "tax-id", autoComplete: "off", spellCheck: false, className: "font-mono", value: f.tax_id || "", onChange: (e) => set("tax_id", e.target.value) })}
          <div className="sm:col-span-2">
            {field("bd-line1", t("panels.details.address"), { name: "address-line1", autoComplete: "address-line1", value: f.address?.line1 || "", onChange: (e) => setA("line1", e.target.value) })}
          </div>
          {field("bd-city", t("panels.details.city"), { name: "address-level2", autoComplete: "address-level2", value: f.address?.city || "", onChange: (e) => setA("city", e.target.value) })}
          {field("bd-state", t("panels.details.state"), { name: "address-level1", autoComplete: "address-level1", value: f.address?.state || "", onChange: (e) => setA("state", e.target.value) })}
          {field("bd-postal", t("panels.details.postal_code"), { name: "postal-code", autoComplete: "postal-code", value: f.address?.postal_code || "", onChange: (e) => setA("postal_code", e.target.value) })}
          <div className="space-y-1.5">
            <Label htmlFor="bd-country" className="text-[12.5px] font-medium text-ink-2">{t("panels.details.country")}</Label>
            <select id="bd-country" name="country" autoComplete="country" className={SELECT_CLS} value={f.address?.country || ""} onChange={(e) => setA("country", e.target.value)}>
              <option value="">{t("panels.details.choose_country")}</option>
              {f.address?.country && !COUNTRIES.some((c) => c.code === f.address.country) && <option value={f.address.country}>{f.address.country}</option>}
              {COUNTRIES.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
            </select>
          </div>
        </div>
        {inIndia && (
          <div className="mt-5 border-t border-line pt-4">
            <p className="text-[13px] font-medium text-ink">{t("panels.details.gst_title")}</p>
            <p className="mt-0.5 text-[12px] text-ink-3">{t("panels.details.gst_hint")}</p>
            <div className="mt-3 grid gap-x-4 gap-y-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="bd-gstin" className="text-[12.5px] font-medium text-ink-2">GSTIN</Label>
                <Input id="bd-gstin" className="font-mono uppercase" maxLength={15} autoComplete="off" spellCheck={false} value={f.gstin} onChange={(e) => set("gstin", e.target.value.toUpperCase().replace(/\s/g, ""))}
                  aria-invalid={gstinErr ? true : undefined} aria-describedby={gstinErr ? "bd-gstin-err" : undefined} />
                {gstinErr && <p id="bd-gstin-err" role="alert" className="text-[12px] text-red-300">{gstinErr}</p>}
              </div>
              {field("bd-legal", t("panels.details.legal_name"), { autoComplete: "organization", value: f.legal_name || "", onChange: (e) => set("legal_name", e.target.value) })}
              <div className="space-y-1.5">
                <Label htmlFor="bd-gst-state" className="text-[12.5px] font-medium text-ink-2">{t("panels.details.place_of_supply")}</Label>
                <select id="bd-gst-state" className={SELECT_CLS} value={fromGstin || f.state_code || ""} disabled={Boolean(fromGstin)} onChange={(e) => set("state_code", e.target.value)}>
                  <option value="">{t("panels.details.not_set")}</option>
                  {STATE_OPTIONS.map(([c, n]) => <option key={c} value={c}>{c} - {n}</option>)}
                </select>
              </div>
            </div>
          </div>
        )}
        {isAgency && (inIndia || f.gst_seller.enabled) && (
          <div className="mt-5 border-t border-line pt-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-[13px] font-medium text-ink">{t("panels.details.seller_title")}</p>
                <p className="mt-0.5 text-[12px] text-ink-3">{t("panels.details.seller_hint")}</p>
              </div>
              <Switch aria-label={t("panels.details.seller_title")} checked={Boolean(f.gst_seller.enabled)} onCheckedChange={(v) => setS({ enabled: v })} />
            </div>
            {f.gst_seller.enabled && (
              <div className="mt-3 grid gap-x-4 gap-y-4 sm:grid-cols-3">
                <div className="space-y-1.5 sm:col-span-3">
                  <Label htmlFor="bd-reg" className="text-[12.5px] font-medium text-ink-2">{t("panels.details.registration")}</Label>
                  <select id="bd-reg" className={SELECT_CLS} value={f.gst_seller.registration} onChange={(e) => setS({ registration: e.target.value })}>
                    <option value="regular">{t("panels.details.reg_regular")}</option>
                    <option value="composition">{t("panels.details.reg_composition")}</option>
                    <option value="unregistered">{t("panels.details.reg_unregistered")}</option>
                  </select>
                </div>
                {field("bd-inv-prefix", t("panels.details.invoice_prefix"), { className: "font-mono uppercase", maxLength: 5, value: f.gst_seller.invoice_prefix || "", onChange: (e) => setS({ invoice_prefix: e.target.value.toUpperCase() }) })}
                {field("bd-cn-prefix", t("panels.details.credit_note_prefix"), { className: "font-mono uppercase", maxLength: 5, value: f.gst_seller.credit_note_prefix || "", onChange: (e) => setS({ credit_note_prefix: e.target.value.toUpperCase() }) })}
                {field("bd-sac", t("panels.details.sac"), { className: "font-mono", inputMode: "numeric", maxLength: 8, value: f.gst_seller.default_sac || "", onChange: (e) => setS({ default_sac: e.target.value.replace(/\D/g, "") }) })}
                <div className="space-y-1.5">
                  <Label htmlFor="bd-rate" className="text-[12.5px] font-medium text-ink-2">{t("panels.details.gst_rate")}</Label>
                  <select id="bd-rate" className={SELECT_CLS} value={String(f.gst_seller.default_gst_rate ?? 18)} onChange={(e) => setS({ default_gst_rate: Number(e.target.value) })}>
                    {GST_RATES.map((r) => <option key={r} value={r}>{t("panels.details.rate_option", { rate: formatNumber(r) })}</option>)}
                  </select>
                </div>
                {field("bd-lut", t("panels.details.lut"), { className: "font-mono uppercase", maxLength: 40, value: f.gst_seller.lut_arn || "", onChange: (e) => setS({ lut_arn: e.target.value.toUpperCase() }) })}
                <p className="self-end text-[12px] text-ink-3 sm:col-span-1">{t("panels.details.numbers_look_like", { example: `${(f.gst_seller.invoice_prefix || "INV").toUpperCase()}/26-27/0001` })}</p>
              </div>
            )}
          </div>
        )}
      </div>
      <div className="flex justify-end border-t border-line px-5 py-3">
        <Button onClick={save} disabled={busy || Boolean(gstinErr)}>{busy && <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" />} {busy ? t("common:status.saving") : t("panels.details.save")}</Button>
      </div>
      {isAgency && d.gst_seller?.enabled && <GstReturnsBlock target={target} />}
    </Panel>
  );
}

/** GSTR-1 CSVs (one zip) of the agency's invoices and credit notes to its own clients, for a date range. */
function GstReturnsBlock({ target }) {
  const { t } = useTranslation("billing");
  const [r, setR] = useState(() => ({ ...previousMonth(new Date().toISOString().slice(0, 10)), busy: false, result: null }));
  const download = async () => {
    setR((x) => ({ ...x, busy: true, result: null }));
    try {
      const out = await bill(target, "gstr1_export", { from: r.from, to: r.to });
      saveBase64File(out, "application/zip");
      setR((x) => ({ ...x, busy: false, result: out }));
      toast.success(t("panels.gst_returns.downloaded", { invoices: formatNumber(out.summary.invoices), notes: formatNumber(out.summary.credit_notes) }));
    } catch (e) {
      toast.error(e.message);
      setR((x) => ({ ...x, busy: false }));
    }
  };
  return (
    <div className="border-t border-line px-5 py-4">
      <p className="text-[13px] font-medium text-ink">{t("panels.gst_returns.title")}</p>
      <p className="mt-0.5 text-[12px] text-ink-3">{t("panels.gst_returns.description")}</p>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <div className="space-y-1.5"><Label htmlFor="gr-from" className="text-[12.5px] font-medium text-ink-2">{t("panels.gst_returns.from")}</Label><Input id="gr-from" type="date" value={r.from} onChange={(e) => setR({ ...r, from: e.target.value })} /></div>
        <div className="space-y-1.5"><Label htmlFor="gr-to" className="text-[12.5px] font-medium text-ink-2">{t("panels.gst_returns.to")}</Label><Input id="gr-to" type="date" value={r.to} onChange={(e) => setR({ ...r, to: e.target.value })} /></div>
        <Button variant="outline" onClick={download} disabled={r.busy || !r.from || !r.to}>{r.busy ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" /> : <Download aria-hidden="true" className="w-4 h-4" />} {t("panels.gst_returns.download")}</Button>
      </div>
      {r.result?.warnings?.length > 0 && <div className="mt-2 space-y-0.5 text-[12px] text-amber-300">{r.result.warnings.slice(0, 6).map((w) => <p key={w}>{w}</p>)}</div>}
    </div>
  );
}
