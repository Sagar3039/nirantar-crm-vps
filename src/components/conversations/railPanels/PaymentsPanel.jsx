/**
 * Conversations right rail: the open contact's payments (GHL "Payments"): invoices, transactions and subscriptions,
 * the total paid, and Add: an invoice for this contact (opens the invoice editor), or a payment link (copied, ready to
 * paste in a message).
 * Read for this contact only (GET /contacts/:id/payments: invoices and payments by contact or e-mail, sub-account
 * admins, as the contact page's Payments tab). 
 */
import { useMemo, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { CreditCard } from "lucide-react";
import { toast } from "sonner";
import { Segmented, StatusPill } from "@/components/app/kit";
import { SkeletonInline } from "@/components/ui/skeleton";
import PaymentLinkPicker from "@/components/conversations/PaymentLinkPicker";
import { formatMoney } from "@/lib/money";
import { defaultCurrency } from "@/lib/localeDefaults";
import { vpsRequest } from "@/lib/vpsRecords";
import { useTranslation } from "@/i18n/react";
import { formatDate } from "@/i18n/format";
import { PanelEmpty, PanelRow, PanelShell, usePanelList } from "./PanelShell";
import useRailContact from "./useRailContact";

const enc = encodeURIComponent;
const PAID = new Set(["succeeded", "partially_refunded", "paid"]);
const TONE = { paid: "green", succeeded: "green", active: "green", trialing: "blue", sent: "blue", open: "blue", draft: "neutral", void: "neutral", canceled: "neutral", cancelled: "neutral", refunded: "neutral", failed: "red", past_due: "red", unpaid: "red", overdue: "amber", partially_paid: "amber", partially_refunded: "amber", pending: "amber" };

/** -> { invoices, transactions, subscriptions } of the contact. */
export async function contactPayments(accountId, contactId) {
  const r = await vpsRequest("GET", `/v1/accounts/${enc(accountId)}/contacts/${enc(contactId)}/payments`);
  return { invoices: r.invoices || [], transactions: r.transactions || [], subscriptions: r.subscriptions || [] };
}

/** Total paid per currency: [{ currency, cents }] (succeeded / partly refunded payments). */
export function totalsPaid(transactions) {
  const by = new Map();
  for (const tx of transactions) if (PAID.has(tx.status)) by.set(tx.currency || "USD", (by.get(tx.currency || "USD") || 0) + (Number(tx.amount_cents) - Number(tx.refunded_cents || 0)));
  return [...by.entries()].map(([currency, cents]) => ({ currency, cents }));
}

export default function PaymentsPanel({ accountId, contactId, contact: given = null }) {
  const { t } = useTranslation(["conversations", "payments"]);
  const { contact } = useRailContact(accountId, contactId, given);
  const list = usePanelList(async () => [await contactPayments(accountId, contactId)], [accountId, contactId], { entities: ["invoice", "transaction", "subscription", "payment"], errorText: t("rail.payments.load_failed") });
  const data = list.rows[0] || { invoices: [], transactions: [], subscriptions: [] };
  const [tab, setTab] = useState("invoices");
  const [linkOpen, setLinkOpen] = useState(false);
  // The invoice editor (src/pages/account/InvoiceEditorPage.jsx); its Back returns to this conversation.
  const navigate = useNavigate();
  const location = useLocation();
  const openInvoice = (id, search = "") => navigate(`/account/${accountId}/payments/invoices/${enc(id)}${search}`, { state: { from: `${location.pathname}${location.search}` } });
  const totals = useMemo(() => totalsPaid(data.transactions), [data.transactions]);
  const status = (s) => t(`payments:shared.status.${s}`, { defaultValue: s });

  const rows = tab === "invoices" ? data.invoices : tab === "transactions" ? data.transactions : data.subscriptions;
  const emptyTitle = { invoices: t("rail.payments.no_invoices"), transactions: t("rail.payments.no_transactions"), subscriptions: t("rail.payments.no_subscriptions") }[tab];

  const copyLink = async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t("rail.payments.link_copied"));
    } catch {
      toast.message(t("rail.payments.link_ready"), { description: text });
    }
  };

  return (
    <>
      <PanelShell
        title={t("rail.payments.title")}
        addMenu={[{ label: t("rail.payments.add_invoice"), onSelect: () => openInvoice("new", `?contact=${enc(contactId)}`) }, { label: t("rail.payments.add_link"), onSelect: () => setLinkOpen(true) }]}
        onRefresh={list.reload}
        loading={list.loading}
        error={list.error}
        onRetry={list.reload}
        toolbar={
          <>
            <div className="rounded-lg border border-line bg-surface-2/40 px-3 py-2">
              <p className="text-[11.5px] text-ink-3">{t("rail.payments.total_paid")}</p>
              <p className="text-[15px] font-semibold tabular-nums text-ink">{list.loading ? <SkeletonInline className="w-20" label={t("rail.common.loading")} /> : totals.length ? totals.map((x) => formatMoney(x.cents, x.currency)).join(" · ") : formatMoney(0, defaultCurrency())}</p>
            </div>
            <Segmented
              aria-label={t("rail.payments.show")}
              value={tab}
              onChange={setTab}
              items={[
                { key: "invoices", label: t("rail.payments.invoices", { count: data.invoices.length }) },
                { key: "transactions", label: t("rail.payments.transactions", { count: data.transactions.length }) },
                { key: "subscriptions", label: t("rail.payments.subscriptions", { count: data.subscriptions.length }) },
              ]}
            />
          </>
        }
        empty={!rows.length && <PanelEmpty icon={CreditCard} title={emptyTitle} body={tab === "invoices" ? t("rail.payments.empty_body") : null} />}
      >
        <ul className="space-y-2" aria-label={t("rail.payments.title")}>
          {tab === "invoices" && data.invoices.map((inv) => (
            <PanelRow key={inv.id} className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <button type="button" className="block max-w-full truncate text-left text-[13px] font-medium text-ink hover:underline" onClick={() => openInvoice(inv.id)}>{inv.number ? `${inv.number} · ${inv.title}` : inv.title}</button>
                <p className="mt-0.5 text-[11.5px] text-ink-3">{inv.due_date ? t("rail.payments.due", { date: formatDate(inv.due_date) }) : inv.created_at ? formatDate(inv.created_at) : ""}</p>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                <span className="text-[13px] font-semibold tabular-nums text-ink">{formatMoney(inv.total_cents, inv.currency)}</span>
                <StatusPill tone={TONE[inv.status] || "neutral"}>{status(inv.status)}</StatusPill>
              </div>
            </PanelRow>
          ))}
          {tab === "transactions" && data.transactions.map((tx) => (
            <PanelRow key={tx.id} className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] font-medium text-ink">{tx.description}</p>
                <p className="mt-0.5 text-[11.5px] text-ink-3">{[tx.created_at ? formatDate(tx.created_at) : "", tx.method].filter(Boolean).join(" · ")}</p>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                <span className="text-[13px] font-semibold tabular-nums text-ink">{formatMoney(tx.amount_cents, tx.currency)}</span>
                <StatusPill tone={TONE[tx.status] || "neutral"}>{status(tx.status)}</StatusPill>
              </div>
            </PanelRow>
          ))}
          {tab === "subscriptions" && data.subscriptions.map((s) => (
            <PanelRow key={s.id} className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] font-medium text-ink">{s.name}</p>
                <p className="mt-0.5 text-[11.5px] text-ink-3">{s.next_billing_at && !["canceled", "cancelled"].includes(s.status) ? t("rail.payments.next_billing", { date: formatDate(s.next_billing_at) }) : ""}</p>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                <span className="text-[13px] font-semibold tabular-nums text-ink">{formatMoney(s.price_cents, s.currency)}{s.interval && s.interval !== "one_time" ? ` / ${t(`rail.payments.interval.${s.interval}`, { defaultValue: s.interval })}` : ""}</span>
                <StatusPill tone={TONE[s.status] || "neutral"}>{status(s.status)}</StatusPill>
              </div>
            </PanelRow>
          ))}
        </ul>
        <p className="pt-2 text-center text-[12px]"><Link to={`/account/${accountId}/payments`} className="font-medium text-blue-400 hover:underline">{t("rail.payments.open_payments")}</Link></p>
      </PanelShell>
      <PaymentLinkPicker open={linkOpen} onOpenChange={setLinkOpen} accountId={accountId} contact={contact} onInsert={copyLink} />
    </>
  );
}
