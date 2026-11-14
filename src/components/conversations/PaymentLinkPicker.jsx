/**
 * Text-to-pay: pick an existing payment link (or invoice that was sent) or create a new payment link through the
 * `payments` callable, then insert its PUBLIC hosted checkout URL (/pay/link/<token> or /pay/invoice/<token>).
 */
import { useEffect, useState } from "react";
import { Loader2, Link2, FileText } from "lucide-react";
import { toast } from "sonner";
import { pay } from "@/lib/billingApi";
import { fmtUsd } from "@/components/billing/shared";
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

  useEffect(() => {
    if (!open || !accountId) return;
    setMode("existing"); setName(""); setAmount(""); setError(""); setLoadError("");
    setLoading(true);
    Promise.all([pay(accountId, "list", { type: "link" }), pay(accountId, "list", { type: "invoice" })])
      .then(([l, i]) => {
        setLinks((l?.items || []).filter((x) => x.is_active !== false && x.public_token));
        // Only invoices the customer can actually pay: sent and not paid / void. This contact's first.
        const open_ = (i?.items || []).filter((x) => x.status === "sent" && x.public_token);
        open_.sort((a, b) => Number(b.contact_id === contact?.id) - Number(a.contact_id === contact?.id));
        setInvoices(open_);
      })
      .catch((err) => setLoadError(err.message || "Could not load payment links."))
      .finally(() => setLoading(false));
  }, [open, accountId, contact?.id]);

  const insert = (type, item) => {
    const label = type === "invoice" ? `${item.number || "Invoice"} (${fmtUsd(item.total_cents)})` : `${item.name} (${fmtUsd(item.total_cents)})`;
    onInsert(`Pay ${label} here: ${payUrl(type, item.public_token)}`);
    onOpenChange(false);
    toast.success("Payment link inserted");
  };

  const create = async () => {
    const cents = Math.round(Number(amount) * 100);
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
          <Field label="Amount (USD)" required error={error}>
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
                  <span className="text-[12.5px] tabular-nums text-ink-2">{fmtUsd(inv.total_cents)}</span>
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
                  <span className="text-[12.5px] tabular-nums text-ink-2">{fmtUsd(l.total_cents)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </FormDialog>
  );
}
