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
  const frame = (child) => <div className="min-h-screen bg-slate-50 flex items-start justify-center p-4 sm:p-10"><div className="w-full max-w-3xl">{child}</div></div>;

  if (state.loading) return frame(<div className="flex justify-center py-24 text-slate-400"><Loader2 className="w-5 h-5 animate-spin" /></div>);
  if (state.error) return frame(<div className="bg-white border border-slate-200 rounded-2xl p-10 text-center"><AlertCircle className="w-8 h-8 mx-auto text-slate-300 mb-2" /><p className="font-semibold text-slate-800">{state.error}</p></div>);

  if (done) return frame(
    <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center">
      <CheckCircle2 className="w-12 h-12 mx-auto text-emerald-600 mb-3" />
      <h1 className="text-xl font-bold text-slate-900">Payment successful</h1>
      <p className="text-sm text-slate-600 mt-1">{fmtUsd(done.amount_cents)} paid to {d.business_name}.</p>
      <p className="text-xs text-slate-400 mt-3 font-mono">Receipt {done.receipt}</p>
    </div>
  );

  const payable = d.payments_ready && (d.type === "link" ? d.status === "open" : ["sent"].includes(d.status));
  const bannerMsg = d.type === "invoice" && d.status === "paid" ? "This invoice has been paid. Thank you!"
    : d.status === "void" ? "This invoice was voided." : d.status === "refunded" ? "This invoice was refunded."
      : d.status === "draft" ? "This invoice has not been sent yet." : d.status === "inactive" ? "This payment link is no longer active."
        : !d.payments_ready ? "This business has not finished setting up payments yet." : "";

  return frame(
    <div className="grid md:grid-cols-5 gap-5">
      <div className="md:col-span-3 bg-white border border-slate-200 rounded-2xl p-6">
        <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide">{d.business_name}</p>
        <h1 className="text-xl font-bold text-slate-900 mt-1">{d.title}</h1>
        {d.number && <p className="text-xs text-slate-500 font-mono">{d.number}{d.due_date ? ` · Due ${fmtDate(d.due_date)}` : ""}</p>}
        {d.customer_name && <p className="text-sm text-slate-600 mt-3">Billed to <b>{d.customer_name}</b></p>}
        <div className="mt-5 divide-y divide-slate-100 text-sm">
          {d.items.map((i, k) => <div key={k} className="flex justify-between py-2"><span>{i.name} <span className="text-slate-400">× {i.qty}</span></span><span>{fmtUsd(i.qty * i.unit_cents)}</span></div>)}
          {d.discount_cents > 0 && <div className="flex justify-between py-2 text-emerald-700"><span>Discount</span><span>-{fmtUsd(d.discount_cents)}</span></div>}
          {d.tax_cents > 0 && <div className="flex justify-between py-2"><span>Tax</span><span>{fmtUsd(d.tax_cents)}</span></div>}
          <div className="flex justify-between py-3 font-bold text-base"><span>Total</span><span>{fmtUsd(d.total_cents)}</span></div>
        </div>
        {d.notes && <p className="text-xs text-slate-500 mt-3 whitespace-pre-wrap">{d.notes}</p>}
        {d.recurring && <p className="text-xs text-blue-700 bg-blue-50 border border-blue-200 rounded-lg px-3 py-2 mt-3">This purchase includes a recurring subscription.</p>}
      </div>
      <div className="md:col-span-2 bg-white border border-slate-200 rounded-2xl p-6">
        {!payable ? <div className="text-sm text-slate-600 flex gap-2"><AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-500" />{bannerMsg}</div> : (
          <div className="space-y-3">
            <h2 className="text-sm font-bold text-slate-900 flex items-center gap-1.5"><Lock className="w-3.5 h-3.5" /> Pay securely</h2>
            {d.type === "link" && <div><Label className="text-xs">Email</Label><Input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></div>}
            <div><Label className="text-xs">Name on card</Label><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
            <div><Label className="text-xs">Card number</Label><Input inputMode="numeric" value={f.number} onChange={(e) => setF({ ...f, number: fmtNum(e.target.value) })} placeholder="1234 1234 1234 1234" /></div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label className="text-xs">MM / YY</Label><Input inputMode="numeric" value={f.expiry} onChange={(e) => { const x = e.target.value.replace(/\D/g, "").slice(0, 4); setF({ ...f, expiry: x.length > 2 ? `${x.slice(0, 2)} / ${x.slice(2)}` : x }); }} placeholder="MM / YY" /></div>
              <div><Label className="text-xs">CVC</Label><Input inputMode="numeric" value={f.cvc} onChange={(e) => setF({ ...f, cvc: e.target.value.replace(/\D/g, "").slice(0, 4) })} placeholder="123" /></div>
            </div>
            {err && <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{err}</p>}
            <Button onClick={pay} disabled={busy || !f.number || !f.expiry || !f.cvc || (d.type === "link" && !f.email)} className="w-full bg-[#154D36] hover:bg-[#0f3a29]">{busy && <Loader2 className="w-4 h-4 animate-spin" />} Pay {fmtUsd(d.total_cents)}</Button>
            <p className="text-[10px] text-amber-700 bg-amber-50 border border-amber-200 rounded px-2 py-1.5">TEST MODE: use 4242 4242 4242 4242, any future date, any CVC. Declines: 4000 0000 0000 0002.</p>
          </div>
        )}
      </div>
    </div>
  );
}
