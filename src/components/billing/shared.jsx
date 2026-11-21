import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { cardSetup } from "@/lib/billingApi";
import { formatMicros, formatMoney } from "@/lib/money";
import { Loader2, CreditCard, ShieldCheck, Info, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { PageHeader as KitPageHeader, PageTabs, StatCard, EmptyState, StatusPill } from "@/components/app/kit";

/* ------------------------------------------------------------- formatting */
/** Minor units (cents, paise) in a currency: "₹1,23,456.00", "$97.00". See src/lib/money.js. */
export const fmtMoney = (minor, currency = "USD", opts = {}) => formatMoney(minor, currency, undefined, opts);
/** USD cents (the Payments module and older screens). */
export const fmtUsd = (cents, { sign = false } = {}) => formatMoney(cents, "USD", "en-US", { sign });
/**
 * Wallet / usage amounts are micro-units of the currency. Default "auto": 2 decimals ("$30.00"), more only when the
 * amount has sub-cent precision so a 0.79c SMS stays visible ("$0.0079"). Balances pass 2.
 */
export const fmtMicros = (micros, digits = "auto", currency = "USD") => formatMicros(micros, currency, undefined, { digits });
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
/* Thin wrappers over the app kit so every billing screen (and the pages that import these) share one system. */
export function PageHeader({ title, desc, actions, children }) {
  return <KitPageHeader title={title} description={desc} actions={actions} className="mb-6">{children}</KitPageHeader>;
}

export function Panel({ title, desc, actions, children, className, flush = false }) {
  return (
    <section className={cn("panel", className)}>
      {(title || actions) && (
        <div className="flex flex-wrap items-start justify-between gap-3 px-5 pt-4 pb-3">
          <div className="min-w-0">
            {title && <h2 className="text-[14px] font-semibold text-ink">{title}</h2>}
            {desc && <p className="mt-0.5 text-[12.5px] text-ink-3 max-w-[72ch]">{desc}</p>}
          </div>
          {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      <div className={cn(flush ? "" : "px-5 pb-5", !title && !actions && !flush && "pt-5")}>{children}</div>
    </section>
  );
}

export function Loading({ label = "Loading…" }) {
  return (
    <div role="status" className="flex items-center justify-center gap-2 py-16 text-[13px] text-ink-3">
      <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" /> {label}
    </div>
  );
}

export function ErrorBox({ message, onRetry }) {
  return (
    <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-red-500/25 bg-red-500/10 px-4 py-3 text-[13px] text-red-300">
      <span className="flex items-center gap-2"><AlertTriangle aria-hidden="true" className="w-4 h-4 shrink-0" />{message}</span>
      {onRetry && <Button size="sm" variant="outline" onClick={onRetry}>Try Again</Button>}
    </div>
  );
}

export function Empty({ icon = Info, title, desc, action }) {
  return <EmptyState icon={icon} title={title} body={desc} action={action} compact />;
}

/** Inline notice: hairline + status tint, compact. tone: neutral | amber | red | blue | green */
export function Notice({ tone = "neutral", icon: Icon = Info, title, children, action, className }) {
  const tones = {
    neutral: "border-line-2 bg-surface-2 text-ink-2",
    blue: "border-primary/30 bg-primary/10 text-blue-200",
    green: "border-emerald-500/25 bg-emerald-500/10 text-emerald-200",
    amber: "border-amber-500/25 bg-amber-500/10 text-amber-200",
    red: "border-red-500/25 bg-red-500/10 text-red-200",
  };
  const icons = { neutral: "text-ink-3", blue: "text-blue-300", green: "text-emerald-300", amber: "text-amber-300", red: "text-red-300" };
  return (
    <div className={cn("flex items-start gap-3 rounded-xl border px-4 py-3", tones[tone], className)}>
      <Icon aria-hidden="true" className={cn("mt-0.5 w-4 h-4 shrink-0", icons[tone])} />
      <div className="min-w-0 flex-1 text-[12.5px] leading-5">
        {title && <p className="text-[13px] font-semibold text-ink">{title}</p>}
        {children && <div className={title ? "mt-0.5" : ""}>{children}</div>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

const STATUS_TONE = {
  active: "green", paid: "green", succeeded: "green",
  trialing: "blue", sent: "blue", refunded: "blue",
  past_due: "amber", open: "amber", requires_action: "amber", pending: "amber", processing: "amber",
  unpaid: "red", failed: "red", canceled: "red", trial_expired: "red", suspended: "red",
  draft: "neutral", none: "neutral", void: "neutral", inactive: "neutral", incomplete: "neutral", paused: "neutral",
};
const STATUS_LABEL = { past_due: "Past due", trial_expired: "Trial ended", trialing: "Trial", none: "No plan", incomplete: "Card needed", requires_action: "Approval needed", pending: "Processing", processing: "Processing" };
export function StatusBadge({ status, className }) {
  const label = STATUS_LABEL[status] || String(status || "-").replace(/_/g, " ");
  return (
    <StatusPill tone={STATUS_TONE[status] || "neutral"} className={className}>
      {label.charAt(0).toUpperCase() + label.slice(1)}
    </StatusPill>
  );
}

export function Stat({ label, value, sub }) {
  return <StatCard label={label} value={value} hint={sub} />;
}

export function SubTabs({ tabs, value, onChange }) {
  return <PageTabs className="mb-6" items={tabs.map((t) => ({ key: t.id, label: t.label }))} value={value} onChange={onChange} />;
}

/** Table header cell + shared table classes for billing tables (12px ink-3 headers, 44px rows). */
export const TH = "h-9 px-5 text-left text-[12px] font-medium text-ink-3 whitespace-nowrap";
export const TD = "h-11 px-5 text-[13px] text-ink-2";
export const TR = "border-t border-line transition-colors hover:bg-surface-2";

/** Thin usage meter: 6px track on surface-3, primary fill (amber/red near the limit). */
export function Meter({ pct, tone, label }) {
  const fill = tone || (pct >= 100 ? "bg-red-500" : pct >= 80 ? "bg-amber-500" : "bg-primary");
  return (
    <div className="h-1.5 rounded-full bg-surface-3 overflow-hidden" role="progressbar" aria-label={label} aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
      <div className={cn("h-full rounded-full", fill)} style={{ width: `${Math.min(Math.max(pct, 0), 100)}%` }} />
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
// Stripe Elements is only downloaded when the server runs live Stripe.
const StripeCardForm = lazy(() => import("./StripeCardForm"));

export function CardDialog({ open, onClose, onSubmit, title = "Add Payment Method", cta = "Save Card", testCards = {}, extra = null }) {
  const [f, setF] = useState({ number: "", expiry: "", cvc: "", name: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // { mode: "stripe", client_secret, publishable_key } when the server takes real cards; { mode: "test" } otherwise.
  const [setup, setSetup] = useState(null);
  useEffect(() => {
    if (!open) return undefined;
    setF({ number: "", expiry: "", cvc: "", name: "" }); setError(""); setSetup(null);
    let on = true;
    cardSetup().then((r) => on && setSetup(r || { mode: "test" })).catch((e) => on && setSetup({ mode: "error", message: e.message }));
    return () => { on = false; };
  }, [open]);
  const live = setup?.mode === "stripe";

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
          <DialogTitle className="flex items-center gap-2"><CreditCard aria-hidden="true" className="w-4 h-4 text-ink-3" /> {title}</DialogTitle>
          <DialogDescription>Your card details go straight to the payment processor. We never store them.</DialogDescription>
        </DialogHeader>
        {extra}
        {!setup ? (
          <p className="flex items-center gap-2 text-[12.5px] text-ink-3"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> Preparing the card form…</p>
        ) : setup.mode === "error" ? (
          <p role="alert" className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[12.5px] text-red-300">{setup.message || "The card form could not be loaded."}</p>
        ) : live ? (
          setup.publishable_key ? (
            <Suspense fallback={<p className="flex items-center gap-2 text-[12.5px] text-ink-3"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> Loading the secure card form…</p>}>
              <StripeCardForm publishableKey={setup.publishable_key} clientSecret={setup.client_secret} cta={cta} onCancel={onClose}
                onSubmit={async (card) => { await onSubmit(card); onClose(); }} />
            </Suspense>
          ) : (
            <p role="alert" className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[12.5px] text-red-300">Card payments aren't set up yet: the server needs STRIPE_PUBLISHABLE_KEY. Ask your platform admin.</p>
          )
        ) : (
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="cc-name" className="text-[12.5px] font-medium text-ink-2">Name on card</Label>
            <Input id="cc-name" name="cc-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Jane Doe" autoComplete="cc-name" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="cc-number" className="text-[12.5px] font-medium text-ink-2">Card number</Label>
            <Input id="cc-number" name="cc-number" className="font-mono tabular-nums" value={f.number} onChange={(e) => setF({ ...f, number: fmtCardNumber(e.target.value) })} placeholder="1234 1234 1234 1234" inputMode="numeric" autoComplete="cc-number" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="cc-exp" className="text-[12.5px] font-medium text-ink-2">Expiry</Label>
              <Input id="cc-exp" name="cc-exp" className="tabular-nums" value={f.expiry} onChange={(e) => setF({ ...f, expiry: fmtExpiry(e.target.value) })} placeholder="MM / YY" inputMode="numeric" autoComplete="cc-exp" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="cc-csc" className="text-[12.5px] font-medium text-ink-2">CVC</Label>
              <Input id="cc-csc" name="cc-csc" className="tabular-nums" value={f.cvc} onChange={(e) => setF({ ...f, cvc: e.target.value.replace(/\D/g, "").slice(0, 4) })} placeholder="123" inputMode="numeric" autoComplete="cc-csc" />
            </div>
          </div>
          {error && <p role="alert" className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[12.5px] text-red-300">{error}</p>}
          {Object.keys(testCards).length > 0 && (
            <div className="rounded-lg border border-dashed border-line-2 bg-surface-2 p-3">
              <p className="mb-2 flex items-center gap-1.5 text-[12px] font-medium text-ink-2">
                <StatusPill tone="amber" dot={false}>Test mode</StatusPill> Pick a test card to fill the form
              </p>
              <div className="flex flex-wrap gap-1.5">
                {Object.entries(testCards).map(([num, meta]) => (
                  <button key={num} type="button" onClick={() => fillTest(num)} title={meta.note}
                    className="rounded-md border border-line bg-surface-1 px-2 py-1 text-[11px] text-ink-2 transition-colors hover:border-line-2 hover:text-ink">
                    <span className="font-mono">{num.slice(0, 4)}…{num.slice(-4)}</span> <span className="text-ink-3">· {meta.note}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
        )}
        {setup && setup.mode === "test" && (
        <DialogFooter className="items-center sm:justify-between">
          <span className="flex items-center gap-1 text-[12px] text-ink-3"><ShieldCheck aria-hidden="true" className="w-3.5 h-3.5" /> Encrypted and PCI compliant</span>
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
            <Button onClick={submit} disabled={busy || !f.number || !f.expiry || !f.cvc}>
              {busy && <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" />} {cta}
            </Button>
          </div>
        </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

export const CardBrand = ({ brand }) => (
  <span className="inline-flex h-7 w-10 shrink-0 items-center justify-center rounded-md border border-line bg-surface-3 text-[9.5px] font-semibold uppercase tracking-wide text-ink-2">{brand || "card"}</span>
);

/** Opens a print-ready invoice (user can Save as PDF). */
export function printInvoice(inv, { business = "Nirantar CRM", billTo = {}, currency = "USD" } = {}) {
  const money = (minor) => formatMoney(minor, inv.currency || currency);
  const w = window.open("", "_blank", "width=820,height=900");
  if (!w) return false;
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const rows = (inv.lines || inv.items?.map((i) => ({ description: `${i.name} × ${i.qty}`, amount_cents: i.qty * i.unit_cents })) || [])
    .map((l) => `<tr><td>${esc(l.description)}</td><td style="text-align:right">${esc(money(l.amount_cents))}</td></tr>`).join("");
  w.document.write(`<!doctype html><html><head><title>${esc(inv.number)}</title><style>
    body{font:14px/1.5 system-ui,sans-serif;color:#f7f8f8;padding:40px;max-width:720px;margin:auto}
    h1{margin:0;font-size:26px}table{width:100%;border-collapse:collapse;margin-top:24px}
    td,th{padding:10px 0;border-bottom:1px solid #e2e8f0;text-align:left}.tot td{font-weight:700;border:0}
    .muted{color:#8a8f98;font-size:12px}.badge{display:inline-block;padding:2px 10px;border-radius:99px;background:#ecfdf5;color:#047857;font-size:12px;font-weight:700}
  </style></head><body>
    <div style="display:flex;justify-content:space-between"><div><h1>Invoice</h1><div class="muted">${esc(inv.number)}</div></div>
    <div style="text-align:right"><strong>${esc(business)}</strong><br/><span class="badge">${esc(String(inv.status).toUpperCase())}</span></div></div>
    <p class="muted" style="margin-top:20px">Issued ${esc(fmtDate(inv.created_at))}${inv.paid_at ? ` · Paid ${esc(fmtDate(inv.paid_at))}` : ""}<br/>
    ${billTo.name ? `Bill to: ${esc(billTo.name)} ${billTo.email ? `(${esc(billTo.email)})` : ""}` : ""}${inv.payment_method ? `<br/>Paid with ${esc(inv.payment_method.label || `${inv.payment_method.brand} •••• ${inv.payment_method.last4}`)}` : ""}</p>
    <table><thead><tr><th>Description</th><th style="text-align:right">Amount</th></tr></thead><tbody>${rows}
    <tr class="tot"><td>Total due</td><td style="text-align:right">${esc(money(inv.total_cents))}</td></tr></tbody></table>
    <p class="muted" style="margin-top:32px">Prototype invoice generated in test mode - not a tax invoice.</p>
    <script>window.onload=()=>setTimeout(()=>window.print(),200)</script></body></html>`);
  w.document.close();
  return true;
}
