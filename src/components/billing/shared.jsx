import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, CreditCard, ShieldCheck, Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

/* ------------------------------------------------------------- formatting */
export const fmtUsd = (cents, { sign = false } = {}) => {
  const n = (Number(cents) || 0) / 100;
  const s = Math.abs(n).toLocaleString("en-US", { style: "currency", currency: "USD" });
  return n < 0 ? `-${s}` : sign && n > 0 ? `+${s}` : s;
};
/** Wallet / usage amounts are micro-dollars: show 4 decimals so 0.79c SMS is visible. */
export const fmtMicros = (micros, digits = 4) => {
  const n = (Number(micros) || 0) / 1e6;
  return `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
};
export const fmtDate = (iso, withTime = false) => {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-";
  return d.toLocaleString("en-US", withTime
    ? { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }
    : { month: "short", day: "numeric", year: "numeric" });
};
export const daysUntil = (iso) => (iso ? Math.max(Math.ceil((new Date(iso).getTime() - Date.now()) / 86400000), 0) : 0);
export const periodLabel = (p) => {
  const y = Number(String(p).slice(0, 4)); const m = Number(String(p).slice(4, 6));
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
};

/* ---------------------------------------------------------------- data hook */
export function useAsync(fn, deps = []) {
  const [state, setState] = useState({ data: null, loading: true, error: null });
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const load = useCallback(async () => {
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      setState({ data: await fnRef.current(), loading: false, error: null });
    } catch (e) {
      setState({ data: null, loading: false, error: e.message });
    }
  }, []);  
  useEffect(() => { load(); }, deps);  
  return { ...state, reload: load };
}

/* ------------------------------------------------------------- primitives */
export function PageHeader({ title, desc, actions }) {
  return (
    <div className="mb-5 flex items-start justify-between gap-4 flex-wrap">
      <div>
        <h1 className="text-xl font-bold text-slate-900 tracking-tight">{title}</h1>
        {desc && <p className="text-xs text-slate-500 mt-0.5 max-w-2xl">{desc}</p>}
      </div>
      {actions}
    </div>
  );
}

export function Panel({ title, desc, actions, children, className }) {
  return (
    <div className={cn("bg-white border border-slate-200 rounded-xl p-5 shadow-xs", className)}>
      {(title || actions) && (
        <div className="flex items-start justify-between gap-3 mb-4 flex-wrap">
          <div>
            {title && <h2 className="text-sm font-bold text-slate-900">{title}</h2>}
            {desc && <p className="text-xs text-slate-500 mt-0.5">{desc}</p>}
          </div>
          {actions}
        </div>
      )}
      {children}
    </div>
  );
}

export function Loading({ label = "Loading..." }) {
  return (
    <div className="flex items-center justify-center gap-2 py-16 text-sm text-slate-400">
      <Loader2 className="w-4 h-4 animate-spin" /> {label}
    </div>
  );
}

export function ErrorBox({ message, onRetry }) {
  return (
    <div className="border border-red-200 bg-red-50 text-red-700 rounded-xl p-4 text-sm flex items-center justify-between gap-3">
      <span>{message}</span>
      {onRetry && <Button size="sm" variant="outline" onClick={onRetry}>Retry</Button>}
    </div>
  );
}

export function Empty({ icon: Icon = Info, title, desc, action }) {
  return (
    <div className="text-center py-12 text-slate-400">
      <Icon className="w-9 h-9 mx-auto mb-2 opacity-30" />
      <p className="text-sm font-semibold text-slate-700">{title}</p>
      {desc && <p className="text-xs mt-1 max-w-sm mx-auto">{desc}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

const STATUS_STYLE = {
  active: "bg-emerald-50 text-emerald-700 border-emerald-200",
  paid: "bg-emerald-50 text-emerald-700 border-emerald-200",
  succeeded: "bg-emerald-50 text-emerald-700 border-emerald-200",
  trialing: "bg-blue-50 text-blue-700 border-blue-200",
  sent: "bg-blue-50 text-blue-700 border-blue-200",
  past_due: "bg-amber-50 text-amber-700 border-amber-200",
  open: "bg-amber-50 text-amber-700 border-amber-200",
  draft: "bg-slate-100 text-slate-600 border-slate-200",
  none: "bg-slate-100 text-slate-600 border-slate-200",
  unpaid: "bg-red-50 text-red-700 border-red-200",
  failed: "bg-red-50 text-red-700 border-red-200",
  canceled: "bg-red-50 text-red-700 border-red-200",
  trial_expired: "bg-red-50 text-red-700 border-red-200",
  void: "bg-slate-100 text-slate-500 border-slate-200",
  refunded: "bg-purple-50 text-purple-700 border-purple-200",
  inactive: "bg-slate-100 text-slate-500 border-slate-200",
};
const STATUS_LABEL = { past_due: "Past due", trial_expired: "Trial ended", trialing: "Trial", none: "No plan" };
export function StatusBadge({ status, className }) {
  return (
    <span className={cn("inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold border capitalize", STATUS_STYLE[status] || STATUS_STYLE.draft, className)}>
      {STATUS_LABEL[status] || String(status || "-").replace(/_/g, " ")}
    </span>
  );
}

export function Stat({ label, value, sub, tone }) {
  return (
    <div className="bg-white border border-slate-200 rounded-xl p-4">
      <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">{label}</p>
      <p className={cn("text-2xl font-bold mt-1", tone || "text-slate-900")}>{value}</p>
      {sub && <p className="text-xs text-slate-500 mt-0.5">{sub}</p>}
    </div>
  );
}

export function SubTabs({ tabs, value, onChange }) {
  return (
    <div className="flex gap-1 border-b border-slate-200 mb-5 overflow-x-auto">
      {tabs.map((t) => (
        <button key={t.id} onClick={() => onChange(t.id)}
          className={cn("px-3.5 py-2 text-xs font-semibold whitespace-nowrap border-b-2 -mb-px transition-colors",
            value === t.id ? "border-[#154D36] text-[#154D36]" : "border-transparent text-slate-500 hover:text-slate-800")}>
          {t.label}
        </button>
      ))}
    </div>
  );
}

/* ------------------------------------------------------ card entry dialog */
const fmtCardNumber = (v) => v.replace(/\D/g, "").slice(0, 19).replace(/(.{4})/g, "$1 ").trim();
const fmtExpiry = (v) => {
  const d = v.replace(/\D/g, "").slice(0, 4);
  return d.length > 2 ? `${d.slice(0, 2)} / ${d.slice(2)}` : d;
};

/**
 * Stand-in for Stripe Elements. With real Stripe this whole component becomes
 * <PaymentElement/> and `onSubmit` receives a payment_method id instead of raw fields.
 */
export function CardDialog({ open, onClose, onSubmit, title = "Add payment method", cta = "Save card", testCards = {}, extra = null }) {
  const [f, setF] = useState({ number: "", expiry: "", cvc: "", name: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { if (open) { setF({ number: "", expiry: "", cvc: "", name: "" }); setError(""); } }, [open]);

  const submit = async () => {
    setError("");
    const [mm, yy] = f.expiry.replace(/\s/g, "").split("/");
    setBusy(true);
    try {
      await onSubmit({ number: f.number, exp_month: Number(mm), exp_year: Number(yy), cvc: f.cvc, name: f.name });
      onClose();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const fillTest = (n) => setF({ number: fmtCardNumber(n), expiry: "12 / 34", cvc: n.startsWith("37") ? "1234" : "123", name: f.name || "Test User" });

  return (
    <Dialog open={open} onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><CreditCard className="w-4 h-4" /> {title}</DialogTitle>
          <DialogDescription>Your card details are sent securely to the payment processor and never stored by us.</DialogDescription>
        </DialogHeader>
        {extra}
        <div className="space-y-3">
          <div>
            <Label className="text-xs">Name on card</Label>
            <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Jane Doe" autoComplete="cc-name" />
          </div>
          <div>
            <Label className="text-xs">Card number</Label>
            <Input value={f.number} onChange={(e) => setF({ ...f, number: fmtCardNumber(e.target.value) })} placeholder="1234 1234 1234 1234" inputMode="numeric" autoComplete="cc-number" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">Expiry (MM / YY)</Label>
              <Input value={f.expiry} onChange={(e) => setF({ ...f, expiry: fmtExpiry(e.target.value) })} placeholder="MM / YY" inputMode="numeric" autoComplete="cc-exp" />
            </div>
            <div>
              <Label className="text-xs">CVC</Label>
              <Input value={f.cvc} onChange={(e) => setF({ ...f, cvc: e.target.value.replace(/\D/g, "").slice(0, 4) })} placeholder="123" inputMode="numeric" autoComplete="cc-csc" />
            </div>
          </div>
          {error && <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>}
          {Object.keys(testCards).length > 0 && (
            <div className="rounded-lg border border-dashed border-amber-300 bg-amber-50/60 p-3">
              <p className="text-[11px] font-bold text-amber-800 mb-1.5">TEST MODE - click a test card to fill it in</p>
              <div className="flex flex-wrap gap-1.5">
                {Object.entries(testCards).map(([num, meta]) => (
                  <button key={num} type="button" onClick={() => fillTest(num)} title={meta.note}
                    className="text-[10px] font-mono px-2 py-1 rounded border border-amber-200 bg-white hover:bg-amber-100 text-amber-900">
                    {num.slice(0, 4)}…{num.slice(-4)} <span className="font-sans text-amber-700">· {meta.note}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
        <DialogFooter className="items-center sm:justify-between">
          <span className="text-[11px] text-slate-400 flex items-center gap-1"><ShieldCheck className="w-3 h-3" /> Encrypted &amp; PCI compliant</span>
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
            <Button onClick={submit} disabled={busy || !f.number || !f.expiry || !f.cvc} className="bg-[#154D36] hover:bg-[#0f3a29]">
              {busy && <Loader2 className="w-4 h-4 animate-spin" />} {cta}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export const CardBrand = ({ brand }) => (
  <span className="inline-flex items-center justify-center w-10 h-7 rounded bg-slate-100 border border-slate-200 text-[9px] font-bold uppercase text-slate-600">{brand || "card"}</span>
);

/** Opens a print-ready invoice (user can Save as PDF). */
export function printInvoice(inv, { business = "Nirantar CRM", billTo = {} } = {}) {
  const w = window.open("", "_blank", "width=820,height=900");
  if (!w) return false;
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const rows = (inv.lines || inv.items?.map((i) => ({ description: `${i.name} × ${i.qty}`, amount_cents: i.qty * i.unit_cents })) || [])
    .map((l) => `<tr><td>${esc(l.description)}</td><td style="text-align:right">${esc(fmtUsd(l.amount_cents))}</td></tr>`).join("");
  w.document.write(`<!doctype html><html><head><title>${esc(inv.number)}</title><style>
    body{font:14px/1.5 system-ui,sans-serif;color:#0f172a;padding:40px;max-width:720px;margin:auto}
    h1{margin:0;font-size:26px}table{width:100%;border-collapse:collapse;margin-top:24px}
    td,th{padding:10px 0;border-bottom:1px solid #e2e8f0;text-align:left}.tot td{font-weight:700;border:0}
    .muted{color:#64748b;font-size:12px}.badge{display:inline-block;padding:2px 10px;border-radius:99px;background:#ecfdf5;color:#047857;font-size:12px;font-weight:700}
  </style></head><body>
    <div style="display:flex;justify-content:space-between"><div><h1>Invoice</h1><div class="muted">${esc(inv.number)}</div></div>
    <div style="text-align:right"><strong>${esc(business)}</strong><br/><span class="badge">${esc(String(inv.status).toUpperCase())}</span></div></div>
    <p class="muted" style="margin-top:20px">Issued ${esc(fmtDate(inv.created_at))}${inv.paid_at ? ` · Paid ${esc(fmtDate(inv.paid_at))}` : ""}<br/>
    ${billTo.name ? `Bill to: ${esc(billTo.name)} ${billTo.email ? `(${esc(billTo.email)})` : ""}` : ""}${inv.payment_method ? `<br/>Paid with ${esc(inv.payment_method.brand)} •••• ${esc(inv.payment_method.last4)}` : ""}</p>
    <table><thead><tr><th>Description</th><th style="text-align:right">Amount</th></tr></thead><tbody>${rows}
    <tr class="tot"><td>Total due</td><td style="text-align:right">${esc(fmtUsd(inv.total_cents))}</td></tr></tbody></table>
    <p class="muted" style="margin-top:32px">Prototype invoice generated in test mode - not a tax invoice.</p>
    <script>window.onload=()=>setTimeout(()=>window.print(),200)</script></body></html>`);
  w.document.close();
  return true;
}
