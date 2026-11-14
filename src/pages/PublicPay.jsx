import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { Loader2, CheckCircle2, Lock, AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { publicPay } from "@/lib/billingApi";
import { fmtUsd, fmtDate } from "@/components/billing/shared";

const fmtNum = (v) => v.replace(/\D/g, "").slice(0, 19).replace(/(.{4})/g, "$1 ").trim();

/** Public hosted checkout for invoices / payment links (no login). Route: /pay/:type/:token */
export default function PublicPay() {
  const { type, token } = useParams();
  const [state, setState] = useState({ loading: true, data: null, error: "" });
  const [f, setF] = useState({ number: "", expiry: "", cvc: "", name: "", email: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState(null);

  useEffect(() => {
    publicPay("get", { type, token }).then((data) => setState({ loading: false, data, error: "" })).catch((e) => setState({ loading: false, data: null, error: e.message }));
  }, [type, token]);

  const pay = async () => {
    setErr("");
    const [mm, yy] = f.expiry.replace(/\s/g, "").split("/");
    setBusy(true);
    try {
      const r = await publicPay("pay", { type, token, card: { number: f.number, exp_month: Number(mm), exp_year: Number(yy), cvc: f.cvc, name: f.name }, payer: { name: f.name, email: f.email } });
      setDone(r);
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };

  const d = state.data;
  const frame = (child) => (
    <div className="min-h-screen bg-canvas px-4 py-10 sm:py-16">
      <main className="mx-auto w-full max-w-[880px]">{child}</main>
    </div>
  );
  const fieldLabel = "mb-1.5 block text-[12.5px] font-medium text-ink-2";

  if (state.loading) return frame(<div className="flex justify-center py-24 text-ink-3" role="status" aria-label="Loading"><Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" /></div>);
  if (state.error) return frame(
    <div className="panel mx-auto max-w-md px-8 py-12 text-center">
      <div className="mx-auto mb-3 grid h-10 w-10 place-items-center rounded-lg border border-line bg-surface-2"><AlertCircle className="w-[18px] h-[18px] text-ink-3" aria-hidden="true" /></div>
      <p className="text-[14px] font-semibold text-ink">{state.error}</p>
      <p className="mt-1 text-[13px] text-ink-3">Check the link you were sent, or contact the business that sent it.</p>
    </div>
  );

  if (done) return frame(
    <div className="panel mx-auto max-w-md px-8 py-12 text-center">
      <div className="mx-auto mb-4 grid h-11 w-11 place-items-center rounded-full border border-emerald-500/25 bg-emerald-500/10"><CheckCircle2 className="w-5 h-5 text-emerald-400" aria-hidden="true" /></div>
      <h1 className="text-[22px] leading-7 font-semibold tracking-[-0.02em] text-ink">Payment Received</h1>
      <p className="mt-1.5 text-[13.5px] text-ink-2"><span className="tabular-nums">{fmtUsd(done.amount_cents)}</span> paid to {d.business_name}.</p>
      <p className="mt-4 text-[12px] text-ink-3">Receipt <span className="font-mono text-ink-2">{done.receipt}</span></p>
    </div>
  );

  const payable = d.payments_ready && (d.type === "link" ? d.status === "open" : ["sent"].includes(d.status));
  const bannerMsg = d.type === "invoice" && d.status === "paid" ? "This invoice has been paid. Thank you!"
    : d.status === "void" ? "This invoice was voided." : d.status === "refunded" ? "This invoice was refunded."
      : d.status === "draft" ? "This invoice has not been sent yet." : d.status === "inactive" ? "This payment link is no longer active."
        : !d.payments_ready ? "This business has not finished setting up payments yet." : "";

  return frame(
    <>
      <header className="mb-6 flex items-center gap-3">
        <span aria-hidden="true" className="grid h-8 w-8 place-items-center rounded-lg border border-line-2 bg-surface-2 text-[13px] font-semibold text-ink">
          {(d.business_name || "?").charAt(0).toUpperCase()}
        </span>
        <span className="text-[14px] font-semibold text-ink">{d.business_name}</span>
      </header>

      <div className="grid gap-4 md:grid-cols-5">
        <section className="panel p-6 md:col-span-3" aria-labelledby="pay-title">
          <p className="text-[12.5px] text-ink-3">{d.type === "invoice" ? "Invoice" : "Payment"}</p>
          <h1 id="pay-title" className="mt-0.5 text-[22px] leading-7 font-semibold tracking-[-0.02em] text-ink">{d.title}</h1>
          {d.number && (
            <p className="mt-1 text-[12.5px] text-ink-3">
              <span className="font-mono">{d.number}</span>{d.due_date ? ` · Due ${fmtDate(d.due_date)}` : ""}
            </p>
          )}
          {d.customer_name && <p className="mt-4 text-[13px] text-ink-3">Billed to <span className="font-medium text-ink-2">{d.customer_name}</span></p>}

          <div className="mt-5 divide-y divide-line border-t border-line text-[13.5px]">
            {d.items.map((i, k) => (
              <div key={k} className="flex justify-between gap-4 py-2.5">
                <span className="text-ink-2">{i.name} <span className="text-ink-3">× {i.qty}</span></span>
                <span className="tabular-nums text-ink-2">{fmtUsd(i.qty * i.unit_cents)}</span>
              </div>
            ))}
            {d.discount_cents > 0 && <div className="flex justify-between py-2.5 text-emerald-300"><span>Discount</span><span className="tabular-nums">-{fmtUsd(d.discount_cents)}</span></div>}
            {d.tax_cents > 0 && <div className="flex justify-between py-2.5 text-ink-2"><span>Tax</span><span className="tabular-nums">{fmtUsd(d.tax_cents)}</span></div>}
            <div className="flex justify-between py-3 text-[15px] font-semibold text-ink"><span>Total</span><span className="tabular-nums">{fmtUsd(d.total_cents)}</span></div>
          </div>
          {d.notes && <p className="mt-3 whitespace-pre-wrap text-[12.5px] text-ink-3">{d.notes}</p>}
          {d.recurring && <p className="mt-3 rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12.5px] text-ink-2">This purchase includes a recurring subscription.</p>}
        </section>

        <section className="panel p-6 md:col-span-2" aria-label="Payment">
          {!payable ? (
            <div className="flex gap-2 text-[13.5px] text-ink-2"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />{bannerMsg}</div>
          ) : (
            <form className="flex flex-col gap-3.5" onSubmit={(e) => { e.preventDefault(); pay(); }}>
              <h2 className="flex items-center gap-1.5 text-[14px] font-semibold text-ink"><Lock className="h-3.5 w-3.5 text-ink-3" aria-hidden="true" /> Pay by Card</h2>
              {d.type === "link" && (
                <div><Label htmlFor="pay-email" className={fieldLabel}>Email</Label><Input id="pay-email" type="email" name="email" autoComplete="email" spellCheck={false} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></div>
              )}
              <div><Label htmlFor="pay-name" className={fieldLabel}>Name on card</Label><Input id="pay-name" name="cc-name" autoComplete="cc-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
              <div><Label htmlFor="pay-number" className={fieldLabel}>Card number</Label><Input id="pay-number" name="cc-number" autoComplete="cc-number" inputMode="numeric" className="tabular-nums" value={f.number} onChange={(e) => setF({ ...f, number: fmtNum(e.target.value) })} placeholder="1234 1234 1234 1234" /></div>
              <div className="grid grid-cols-2 gap-3">
                <div><Label htmlFor="pay-exp" className={fieldLabel}>Expiry</Label><Input id="pay-exp" name="cc-exp" autoComplete="cc-exp" inputMode="numeric" className="tabular-nums" value={f.expiry} onChange={(e) => { const x = e.target.value.replace(/\D/g, "").slice(0, 4); setF({ ...f, expiry: x.length > 2 ? `${x.slice(0, 2)} / ${x.slice(2)}` : x }); }} placeholder="MM / YY" /></div>
                <div><Label htmlFor="pay-cvc" className={fieldLabel}>CVC</Label><Input id="pay-cvc" name="cc-csc" autoComplete="cc-csc" inputMode="numeric" className="tabular-nums" value={f.cvc} onChange={(e) => setF({ ...f, cvc: e.target.value.replace(/\D/g, "").slice(0, 4) })} placeholder="123" /></div>
              </div>
              {err && <p role="alert" className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[12.5px] text-red-300">{err}</p>}
              <Button type="submit" disabled={busy || !f.number || !f.expiry || !f.cvc || (d.type === "link" && !f.email)} className="mt-1 w-full">
                {busy && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />} {busy ? "Processing…" : `Pay ${fmtUsd(d.total_cents)}`}
              </Button>
              <p className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[11.5px] text-amber-300">
                Test mode: use 4242 4242 4242 4242, any future date and any CVC. To test a decline, use 4000 0000 0000 0002.
              </p>
            </form>
          )}
        </section>
      </div>
    </>
  );
}
