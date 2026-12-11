/**
 * Text-to-pay: pick an existing payment link (or invoice that was sent) or create a new payment link through the
 * `payments` callable, then insert its PUBLIC hosted checkout URL (/pay/link/<token> or /pay/invoice/<token>).
 */
import { useEffect, useState } from "react";
import { Link2, FileText } from "lucide-react";
import { toast } from "sonner";
import { payHub } from "@/lib/billingApi";
import { fmtMoney } from "@/components/billing/shared";
import { currencySymbol, toMinor } from "@/lib/money";
import { defaultCurrency } from "@/lib/localeDefaults";
import { payableInvoices, payItemAmount } from "@/lib/paymentDisplay";
import { FormDialog, Field, Segmented, EmptyState, fieldClass } from "@/components/app/kit";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";

const payUrl = (type, token) => `${window.location.origin}/pay/${type}/${token}`;

export default function PaymentLinkPicker({ open, onOpenChange, accountId, contact, onInsert }) {
  const { t } = useTranslation("conversations");
  const [mode, setMode] = useState("existing");
  const [links, setLinks] = useState([]);
  const [invoices, setInvoices] = useState([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [name, setName] = useState("");
  const [amount, setAmount] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  // Links and invoices are in the Payments currency (PaySettings; INR for Indian accounts). Everything here used to be
  // printed - and texted to the customer - as USD, and a new link's amount was typed as "USD".
  const [currency, setCurrency] = useState("");
  const cur = currency || defaultCurrency();

  useEffect(() => {
    if (!open || !accountId) return;
    setMode("existing"); setName(""); setAmount(""); setError(""); setLoadError("");
    setLoading(true);
    Promise.all([payHub(accountId, "list", { type: "link" }), payHub(accountId, "list", { type: "invoice" }), payHub(accountId, "status").catch(() => null)])
      .then(([l, i, st]) => {
        const activeLinks = (l?.items || []).filter((x) => x.is_active !== false && x.public_token);
        setLinks(activeLinks);
        // Only invoices the customer can still pay (sent or part-paid). This contact's first.
        const open_ = payableInvoices(i?.items || []);
        open_.sort((a, b) => Number(b.contact_id === contact?.id) - Number(a.contact_id === contact?.id));
        setInvoices(open_);
        setCurrency(String(st?.settings?.currency || activeLinks[0]?.currency || open_[0]?.currency || "").toUpperCase());
      })
      .catch((err) => setLoadError(err.message || t("context.payment.load_failed")))
      .finally(() => setLoading(false));
  }, [open, accountId, contact?.id]);

  const insert = (type, item) => {
    const amount = fmtMoney(payItemAmount(item), item.currency || cur);
    const label = type === "invoice" ? `${item.number || "Invoice"} (${amount})` : `${item.name} (${amount})`;
    // The inserted text is what the customer receives: it stays in English (customer-facing content, not interface).
    onInsert(`Pay ${label} here: ${payUrl(type, item.public_token)}`);
    onOpenChange(false);
    toast.success(t("context.payment.inserted"));
  };

  const create = async () => {
    const cents = toMinor(String(amount), cur);
    if (!name.trim()) return setError(t("context.payment.name_required"));
    if (!(cents > 0)) return setError(t("context.payment.amount_required"));
    setSaving(true);
    try {
      const link = await payHub(accountId, "save", { type: "link", item: { name: name.trim(), items: [{ name: name.trim(), qty: 1, unit_cents: cents }] } });
      insert("link", link);
    } catch (err) {
      setError(err.message || t("context.payment.create_failed"));
    } finally {
      setSaving(false);
    }
  };

  const row = "flex w-full items-center gap-3 rounded-lg border border-line px-3 py-2.5 text-left transition-colors hover:border-line-2 hover:bg-surface-2";

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("context.payment.title")}
      description={t("context.payment.description")}
      onSubmit={mode === "new" ? create : undefined}
      submitText={saving ? t("context.payment.creating") : t("context.payment.create_and_insert")}
      submitting={saving}
      size="sm"
    >
      <Segmented
        aria-label={t("context.payment.source")}
        className="mb-4"
        value={mode}
        onChange={setMode}
        items={[{ key: "existing", label: t("context.payment.existing") }, { key: "new", label: t("context.payment.new_link") }]}
      />
      {mode === "new" ? (
        <div className="space-y-4">
          <Field label={t("context.payment.name")} required>
            <input className={fieldClass} value={name} onChange={(e) => { setName(e.target.value); setError(""); }} placeholder={t("context.payment.name_placeholder")} maxLength={120} />
          </Field>
          <Field label={t("context.payment.amount", { symbol: currencySymbol(cur) })} required error={error}>
            <input className={cn(fieldClass, "tabular-nums")} type="number" inputMode="decimal" min="0.01" step="0.01" value={amount} onChange={(e) => { setAmount(e.target.value); setError(""); }} placeholder="49.00" />
          </Field>
        </div>
      ) : loading ? (
        <SkeletonGroup label={t("context.payment.loading")} className="flex flex-col gap-1.5">
          <Skeleton className="my-1 h-2.5 w-24" />
          {["w-3/5", "w-2/5", "w-1/2", "w-1/3"].map((w) => (
            <div key={w} className="flex h-[42px] items-center gap-3 rounded-lg border border-line px-3">
              <Skeleton className="h-4 w-4 shrink-0 rounded" />
              <div className="min-w-0 flex-1"><Skeleton className={cn("h-3", w)} /></div>
              <Skeleton className="h-3 w-14 shrink-0" />
            </div>
          ))}
        </SkeletonGroup>
      ) : loadError ? (
        <p role="alert" className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[12.5px] text-red-300">{loadError}</p>
      ) : links.length + invoices.length === 0 ? (
        <EmptyState compact icon={Link2} title={t("context.payment.empty_title")} body={t("context.payment.empty_body")} />
      ) : (
        <div className="space-y-4">
          {invoices.length > 0 && (
            <div className="space-y-1.5">
              <p className="eyebrow">{t("context.payment.open_invoices")}</p>
              {invoices.slice(0, 20).map((inv) => (
                <button key={inv.id} type="button" className={row} onClick={() => insert("invoice", inv)}>
                  <FileText aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-3" />
                  <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{inv.number} · {inv.customer_name}</span>
                  <span className="text-[12.5px] tabular-nums text-ink-2">{fmtMoney(payItemAmount(inv), inv.currency || cur)}</span>
                </button>
              ))}
            </div>
          )}
          {links.length > 0 && (
            <div className="space-y-1.5">
              <p className="eyebrow">{t("context.payment.payment_links")}</p>
              {links.slice(0, 30).map((l) => (
                <button key={l.id} type="button" className={row} onClick={() => insert("link", l)}>
                  <Link2 aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-3" />
                  <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{l.name}</span>
                  <span className="text-[12.5px] tabular-nums text-ink-2">{fmtMoney(payItemAmount(l), l.currency || cur)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </FormDialog>
  );
}
