/**
 * Text-to-pay: pick an existing payment link (or invoice that was sent) or create a new payment link through the
 * `payments` callable, then insert its PUBLIC hosted checkout URL (/pay/link/<token> or /pay/invoice/<token>).
 */
import { useEffect, useState } from "react";
import { Loader2, Link2, FileText } from "lucide-react";
import { toast } from "sonner";
import { pay, payHub } from "@/lib/billingApi";
import { fmtMoney } from "@/components/billing/shared";
import { currencySymbol, toMinor } from "@/lib/money";
import { defaultCurrency } from "@/lib/localeDefaults";
import { payableInvoices, payItemAmount } from "@/lib/paymentDisplay";
import { FormDialog, Field, Segmented, EmptyState, fieldClass } from "@/components/app/kit";
import { cn } from "@/lib/utils";

const payUrl = (type, token) => `${window.location.origin}/pay/${type}/${token}`;

export default function PaymentLinkPicker({ open, onOpenChange, accountId, contact, onInsert }) {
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
    Promise.all([pay(accountId, "list", { type: "link" }), pay(accountId, "list", { type: "invoice" }), payHub(accountId, "status").catch(() => null)])
      .then(([l, i, st]) => {
        const activeLinks = (l?.items || []).filter((x) => x.is_active !== false && x.public_token);
        setLinks(activeLinks);
        // Only invoices the customer can still pay (sent or part-paid). This contact's first.
        const open_ = payableInvoices(i?.items || []);
        open_.sort((a, b) => Number(b.contact_id === contact?.id) - Number(a.contact_id === contact?.id));
        setInvoices(open_);
        setCurrency(String(st?.settings?.currency || activeLinks[0]?.currency || open_[0]?.currency || "").toUpperCase());
      })
      .catch((err) => setLoadError(err.message || "Could not load payment links."))
      .finally(() => setLoading(false));
  }, [open, accountId, contact?.id]);

  const insert = (type, item) => {
    const amount = fmtMoney(payItemAmount(item), item.currency || cur);
    const label = type === "invoice" ? `${item.number || "Invoice"} (${amount})` : `${item.name} (${amount})`;
    onInsert(`Pay ${label} here: ${payUrl(type, item.public_token)}`);
    onOpenChange(false);
    toast.success("Payment link inserted");
  };

  const create = async () => {
    const cents = toMinor(String(amount), cur);
    if (!name.trim()) return setError("Give the payment link a name.");
    if (!(cents > 0)) return setError("Enter an amount greater than 0.");
    setSaving(true);
    try {
      const link = await pay(accountId, "save", { type: "link", item: { name: name.trim(), items: [{ name: name.trim(), qty: 1, unit_cents: cents }] } });
      insert("link", link);
    } catch (err) {
      setError(err.message || "Could not create the payment link.");
    } finally {
      setSaving(false);
    }
  };

  const row = "flex w-full items-center gap-3 rounded-lg border border-line px-3 py-2.5 text-left transition-colors hover:border-line-2 hover:bg-surface-2";

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Insert Payment Link"
      description="Send a link the customer can pay from their phone."
      onSubmit={mode === "new" ? create : undefined}
      submitText={saving ? "Creating…" : "Create and Insert"}
      submitting={saving}
      size="sm"
    >
      <Segmented
        aria-label="Payment link source"
        className="mb-4"
        value={mode}
        onChange={setMode}
        items={[{ key: "existing", label: "Existing" }, { key: "new", label: "New Link" }]}
      />
      {mode === "new" ? (
        <div className="space-y-4">
          <Field label="Name" required>
            <input className={fieldClass} value={name} onChange={(e) => { setName(e.target.value); setError(""); }} placeholder="Consultation fee" maxLength={120} />
          </Field>
          <Field label={`Amount (${currencySymbol(cur)})`} required error={error}>
            <input className={cn(fieldClass, "tabular-nums")} type="number" inputMode="decimal" min="0.01" step="0.01" value={amount} onChange={(e) => { setAmount(e.target.value); setError(""); }} placeholder="49.00" />
          </Field>
        </div>
      ) : loading ? (
        <div role="status" className="flex items-center justify-center gap-2 py-10 text-[13px] text-ink-3"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> Loading payment links…</div>
      ) : loadError ? (
        <p role="alert" className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[12.5px] text-red-300">{loadError}</p>
      ) : links.length + invoices.length === 0 ? (
        <EmptyState compact icon={Link2} title="No Payment Links Yet" body="Create one under New Link, or send an invoice from Payments." />
      ) : (
        <div className="space-y-4">
          {invoices.length > 0 && (
            <div className="space-y-1.5">
              <p className="eyebrow">Open Invoices</p>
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
              <p className="eyebrow">Payment Links</p>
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
