import { useCallback, useEffect, useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { Loader2, CheckCircle2, Lock, AlertCircle, Download, FlaskConical, Tag, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { payPublic, saveBase64Pdf } from "@/lib/billingApi";
import { formatMoney } from "@/lib/money";
import { parseCalendarDay } from "@/lib/localeDefaults";
import { useNoIndex } from "@/hooks/usePageHead";
import { usePublicTranslation } from "@/i18n/usePublicTranslation";
import { Trans } from "@/i18n/react";
import { formatDate, isEnglish } from "@/i18n/format";

const fmtNum = (v) => v.replace(/\D/g, "").slice(0, 19).replace(/(.{4})/g, "$1 ").trim();
// Test mode only: Stripe's published test numbers. Anything else is refused here, before it leaves the browser.
const TEST_NUMBERS = new Set(["4242424242424242", "5555555555554444", "378282246310005", "4000000000000002", "4000000000009995", "4000000000000069", "4000000000000127", "4000000000000341"]);
const fieldLabel = "mb-1.5 block text-[12.5px] font-medium text-ink-2";

/**
 * Public hosted page (no login). Route: /pay/:type/:token  (type = invoice | link | estimate)
 * Stripe mode: "Pay with Stripe" opens Stripe Checkout on the business's connected account (no card data here).
 * Test mode: a card form that only accepts Stripe's test card numbers, clearly labelled.
 */
export default function PublicPay() {
  useNoIndex(); // signed-in or private screen: keep it out of search results
  // Opened by the business's customer: their language, not the CRM user's.
  const { t, lng } = usePublicTranslation("pages");
  const { type, token } = useParams();
  const [params, setParams] = useSearchParams();
  const [state, setState] = useState({ loading: true, data: null, error: "" });
  const [f, setF] = useState({ number: "", expiry: "", cvc: "", name: "", email: "", phone: "", coupon: "" });
  const [coupon, setCoupon] = useState({ code: "", busy: false, error: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState(null);
  const [confirming, setConfirming] = useState(false);
  const [decline, setDecline] = useState(null);
  const confirmedRef = useRef(false);

  const load = useCallback(async (couponCode = "") => {
    const data = await payPublic("get", { type, token, coupon_code: couponCode || undefined });
    setState({ loading: false, data, error: "" });
    return data;
  }, [type, token]);

  useEffect(() => {
    load().catch((e) => setState({ loading: false, data: null, error: e.message }));
  }, [load]);

  // Back from Stripe Checkout: confirm the session (the webhook does the same; whichever lands first wins).
  useEffect(() => {
    const sessionId = params.get("session_id");
    if (params.get("checkout") !== "success" || !sessionId || confirmedRef.current) return;
    confirmedRef.current = true;
    setConfirming(true);
    (async () => {
      for (let i = 0; i < 6; i++) {
        try {
          const r = await payPublic("confirm", { type, token, session_id: sessionId });
          if (r.paid) { setDone({ amount_cents: r.amount_cents, receipt: r.receipt }); break; }
        } catch (e) { setErr(e.message); break; }
        await new Promise((res) => setTimeout(res, 2000));
      }
      setConfirming(false);
      await load().catch(() => {});
    })();
  }, [params, type, token, load]);

  const d = state.data;
  const testMode = d?.mode !== "stripe";
  /** Amounts in the document's own currency (INR with Indian grouping); English keeps the currency's own convention. */
  const money = (minor) => formatMoney(minor, String(d?.currency || "usd").toUpperCase(), isEnglish(lng) ? undefined : lng);
  /** Date-only values (due, valid until) are that calendar day. */
  const fmtDate = (iso) => formatDate(parseCalendarDay(iso), { locale: lng, month: "short", day: "numeric", year: "numeric" });
  const every = (r) => {
    const count = r.interval_count > 1 ? r.interval_count : 1;
    const phrase = { day: () => t("publicPay.recurring.day", { count }), week: () => t("publicPay.recurring.week", { count }), month: () => t("publicPay.recurring.month", { count }), year: () => t("publicPay.recurring.year", { count }) }[r.interval];
    return phrase ? phrase() : "";
  };
  const g = d?.gst || null;

  const applyCoupon = async () => {
    setCoupon((c) => ({ ...c, busy: true, error: "" }));
    try { await load(f.coupon.trim()); setCoupon({ code: f.coupon.trim().toUpperCase(), busy: false, error: "" }); }
    catch (e) { setCoupon({ code: "", busy: false, error: e.message }); await load().catch(() => {}); }
  };
  const removeCoupon = async () => { setF({ ...f, coupon: "" }); setCoupon({ code: "", busy: false, error: "" }); await load().catch(() => {}); };

  const payer = () => ({ name: f.name, email: f.email, phone: f.phone || undefined, coupon_code: coupon.code || undefined });

  // A double click / double Enter must not pay twice: a ref blocks re-entry within the same frame (state is too
  // slow), and each attempt carries an idempotency key so a retried request is recorded once by the server.
  const payingRef = useRef(false);
  const attemptKeyRef = useRef("");
  const newAttemptKey = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

  const payTest = async () => {
    if (payingRef.current || done) return;
    setErr("");
    const digits = f.number.replace(/\D/g, "");
    if (!TEST_NUMBERS.has(digits)) { setErr(t("publicPay.errors.not_test_card")); return; }
    const [mm, yy] = f.expiry.replace(/\s/g, "").split("/");
    payingRef.current = true;
    if (!attemptKeyRef.current) attemptKeyRef.current = newAttemptKey();
    setBusy(true);
    try {
      const r = await payPublic("pay", { type, token, card: { number: digits, exp_month: Number(mm), exp_year: Number(yy), cvc: f.cvc, name: f.name }, payer: { ...payer(), idempotency_key: attemptKeyRef.current } });
      setDone(r);
    } catch (e) {
      setErr(e.message);
      attemptKeyRef.current = ""; // a new card / retry is a new attempt
      await load(coupon.code).catch(() => {}); // e.g. paid in another tab: show the paid state instead of the form
    } finally { payingRef.current = false; setBusy(false); }
  };

  const payStripe = async () => {
    if (payingRef.current) return;
    payingRef.current = true;
    setErr("");
    setBusy(true);
    try {
      const r = await payPublic("checkout", { type, token, payer: payer() });
      window.location.assign(r.url); // stays busy while the browser leaves for Stripe
    } catch (e) {
      setErr(e.message);
      payingRef.current = false;
      setBusy(false);
      await load(coupon.code).catch(() => {});
    }
  };

  const respond = async (accept) => {
    setErr("");
    setBusy(true);
    try {
      await payPublic(accept ? "accept" : "decline", { type, token, name: f.name, reason: decline || "" });
      setDecline(null);
      await load();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };

  const downloadPdf = async () => {
    try { saveBase64Pdf(await payPublic("pdf", { type, token })); } catch (e) { setErr(e.message); }
  };

  const frame = (child) => (
    <div className="min-h-screen bg-canvas px-4 py-10 sm:py-16">
      <main className="mx-auto w-full max-w-[880px]">{child}</main>
    </div>
  );

  if (state.loading) return frame(<div className="flex justify-center py-24 text-ink-3" role="status" aria-label={t("publicPay.loading")}><Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" /></div>);
  if (state.error) return frame(
    <div className="panel mx-auto max-w-md px-8 py-12 text-center">
      <div className="mx-auto mb-3 grid h-10 w-10 place-items-center rounded-lg border border-line bg-surface-2"><AlertCircle className="w-[18px] h-[18px] text-ink-3" aria-hidden="true" /></div>
      <p className="text-[14px] font-semibold text-ink">{state.error}</p>
      <p className="mt-1 text-[13px] text-ink-3">{t("publicPay.invalid_link")}</p>
    </div>
  );

  if (done || confirming) return frame(
    <div className="panel mx-auto max-w-md px-8 py-12 text-center" role="status">
      {confirming && !done ? (
        <>
          <Loader2 className="mx-auto mb-4 h-6 w-6 animate-spin text-ink-3" aria-hidden="true" />
          <h1 className="text-[18px] font-semibold text-ink">{t("publicPay.done.confirming")}</h1>
          <p className="mt-1.5 text-[13px] text-ink-3">{t("publicPay.done.confirming_body")}</p>
        </>
      ) : (
        <>
          <div className="mx-auto mb-4 grid h-11 w-11 place-items-center rounded-full border border-emerald-500/25 bg-emerald-500/10"><CheckCircle2 className="w-5 h-5 text-emerald-400" aria-hidden="true" /></div>
          <h1 className="text-[22px] leading-7 font-semibold tracking-[-0.02em] text-ink">{t("publicPay.done.title")}</h1>
          <p className="mt-1.5 text-[13.5px] text-ink-2"><Trans t={t} i18nKey="publicPay.done.paid_to" values={{ amount: money(done.amount_cents), business: d.business_name }} components={{ amount: <span className="tabular-nums" /> }} /></p>
          {done.receipt && <p className="mt-4 text-[12px] text-ink-3">{t("publicPay.done.reference")} <span className="font-mono text-ink-2">{done.receipt}</span></p>}
          {testMode && <p className="mt-3 text-[12px] text-amber-300">{t("publicPay.done.test_mode")}</p>}
          {type === "invoice" && <Button variant="outline" size="sm" className="mt-5" onClick={downloadPdf}><Download aria-hidden="true" /> {t("publicPay.done.download_receipt")}</Button>}
        </>
      )}
    </div>
  );

  const isEstimate = d.type === "estimate";
  // A partly paid invoice is paid off with its balance; one on hold (paid in another currency) waits for the business.
  const partlyPaid = d.type === "invoice" && d.status === "partially_paid";
  const payCents = d.type === "invoice" && d.amount_due_cents != null ? d.amount_due_cents : d.total_cents;
  // Credit notes that lowered what an open invoice asks for (total - paid - still due).
  const credited = d.type === "invoice" && ["sent", "partially_paid"].includes(d.status) && d.amount_due_cents != null ? Math.max((d.total_cents || 0) - (d.amount_paid_cents || 0) - d.amount_due_cents, 0) : 0;
  const canPay = !isEstimate && d.payments_ready && !d.on_hold && (d.type === "link" ? d.status === "open" : d.status === "sent" || (partlyPaid && payCents > 0));
  const canRespond = isEstimate && d.status === "sent";
  const bannerMsg = isEstimate
    ? (d.status === "accepted" || d.status === "invoiced" ? (d.accepted_name && d.accepted_at ? t("publicPay.banner.accepted_by_on", { name: d.accepted_name, date: fmtDate(d.accepted_at) })
        : d.accepted_name ? t("publicPay.banner.accepted_by", { name: d.accepted_name })
          : d.accepted_at ? t("publicPay.banner.accepted_on", { date: fmtDate(d.accepted_at) }) : t("publicPay.banner.accepted"))
      : d.status === "declined" ? t("publicPay.banner.estimate_declined") : d.status === "expired" ? t("publicPay.banner.estimate_expired")
        : d.status === "void" ? t("publicPay.banner.estimate_void") : d.status === "draft" ? t("publicPay.banner.estimate_draft") : "")
    : d.type === "invoice" && d.status === "paid" ? t("publicPay.banner.invoice_paid")
      : d.status === "void" ? t("publicPay.banner.invoice_void") : d.status === "refunded" || d.status === "partially_refunded" ? t("publicPay.banner.invoice_refunded")
        : d.status === "draft" ? t("publicPay.banner.invoice_draft") : d.status === "inactive" ? t("publicPay.banner.link_inactive")
          : d.on_hold ? t("publicPay.banner.on_hold")
            : !d.payments_ready ? t("publicPay.banner.not_ready") : "";
  const returnedCanceled = params.get("checkout") === "canceled";

  return frame(
    <>
      <header className="mb-6 flex flex-wrap items-center gap-3">
        <span aria-hidden="true" className="grid h-8 w-8 place-items-center rounded-lg border border-line-2 bg-surface-2 text-[13px] font-semibold text-ink">
          {(d.business_name || "?").charAt(0).toUpperCase()}
        </span>
        <span className="text-[14px] font-semibold text-ink">{d.business_name}</span>
        {testMode && !isEstimate && (
          <span className="ml-auto inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-0.5 text-[12px] font-medium text-amber-300">
            <FlaskConical className="h-3.5 w-3.5" aria-hidden="true" /> {t("publicPay.test_mode")}
          </span>
        )}
      </header>

      <div className="grid gap-4 md:grid-cols-5">
        <section className="panel p-6 md:col-span-3" aria-labelledby="pay-title">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-[12.5px] text-ink-3">{g?.title && d.type === "invoice" ? g.title : isEstimate ? t("publicPay.doc.estimate") : d.type === "invoice" ? t("publicPay.doc.invoice") : t("publicPay.doc.payment")}</p>
              <h1 id="pay-title" className="mt-0.5 text-[22px] leading-7 font-semibold tracking-[-0.02em] text-ink">{d.title}</h1>
            </div>
            {d.type !== "link" && <Button variant="ghost" size="sm" onClick={downloadPdf}><Download aria-hidden="true" /> PDF</Button>}
          </div>
          {d.number && (
            <p className="mt-1 text-[12.5px] text-ink-3">
              <span className="font-mono">{d.number}</span>{d.due_date ? ` · ${t("publicPay.doc.due", { date: fmtDate(d.due_date) })}` : ""}{d.expires_on ? ` · ${t("publicPay.doc.valid_until", { date: fmtDate(d.expires_on) })}` : ""}
            </p>
          )}
          {d.description && <p className="mt-2 text-[13px] text-ink-2">{d.description}</p>}
          {d.customer_name && <p className="mt-4 text-[13px] text-ink-3">{isEstimate ? t("publicPay.doc.prepared_for") : t("publicPay.doc.billed_to")} <span className="font-medium text-ink-2">{d.customer_name}</span></p>}
          {g && (
            <dl className="mt-3 grid gap-x-6 gap-y-1 text-[12.5px] sm:grid-cols-2">
              {g.seller.gstin && <div><dt className="inline text-ink-3">{t("publicPay.gst.seller_gstin", { business: d.business_name })} </dt><dd className="inline font-mono text-ink-2">{g.seller.gstin}</dd></div>}
              {g.buyer.gstin && <div><dt className="inline text-ink-3">{t("publicPay.gst.your_gstin")} </dt><dd className="inline font-mono text-ink-2">{g.buyer.gstin}</dd></div>}
              <div><dt className="inline text-ink-3">{t("publicPay.gst.place_of_supply")} </dt><dd className="inline text-ink-2">{g.place_of_supply}</dd></div>
              {g.seller.registration === "regular" && <div><dt className="inline text-ink-3">{t("publicPay.gst.tax")} </dt><dd className="inline text-ink-2">{{ cgst_sgst: "CGST + SGST", igst: "IGST", zero_rated: t("publicPay.gst.zero_rated"), none: t("publicPay.gst.no_gst") }[g.tax]}</dd></div>}
            </dl>
          )}

          <div className="mt-5 divide-y divide-line border-t border-line text-[13.5px]">
            {d.items.map((i, k) => (
              <div key={k} className="flex justify-between gap-4 py-2.5">
                <span className="text-ink-2">
                  {i.name} <span className="text-ink-3">× {i.qty}</span>
                  {g?.lines?.[k] && (g.lines[k].hsn_sac || g.tax !== "none") && (
                    <span className="block text-[11.5px] text-ink-3">{[g.lines[k].hsn_sac && `HSN/SAC ${g.lines[k].hsn_sac}`, g.tax !== "none" && `GST ${g.lines[k].gst_rate}%`].filter(Boolean).join(" · ")}</span>
                  )}
                </span>
                <span className="tabular-nums text-ink-2">{money(i.qty * i.unit_cents)}</span>
              </div>
            ))}
            {d.discount_cents > 0 && <div className="flex justify-between py-2.5 text-emerald-300"><span>{t("publicPay.totals.discount")}{d.coupon?.code ? ` (${d.coupon.code})` : ""}</span><span className="tabular-nums">-{money(d.discount_cents)}</span></div>}
            {g ? (
              <>
                <div className="flex justify-between py-2.5 text-ink-2"><span>{t("publicPay.totals.taxable_value")}</span><span className="tabular-nums">{money(g.totals.taxable_minor)}</span></div>
                {g.totals.cgst_minor > 0 && <div className="flex justify-between py-2.5 text-ink-2"><span>CGST</span><span className="tabular-nums">{money(g.totals.cgst_minor)}</span></div>}
                {g.totals.sgst_minor > 0 && <div className="flex justify-between py-2.5 text-ink-2"><span>SGST</span><span className="tabular-nums">{money(g.totals.sgst_minor)}</span></div>}
                {g.totals.igst_minor > 0 && <div className="flex justify-between py-2.5 text-ink-2"><span>IGST</span><span className="tabular-nums">{money(g.totals.igst_minor)}</span></div>}
              </>
            ) : d.tax_cents > 0 && <div className="flex justify-between py-2.5 text-ink-2"><span>{d.tax_name || t("publicPay.totals.tax")}</span><span className="tabular-nums">{money(d.tax_cents)}</span></div>}
            <div className="flex justify-between py-3 text-[15px] font-semibold text-ink"><span>{t("publicPay.totals.total")}</span><span className="tabular-nums">{money(d.total_cents)}</span></div>
            {g?.amount_in_words && <p className="py-2 text-[12px] text-ink-3">{g.amount_in_words}</p>}
            {(partlyPaid || credited > 0) && (
              <>
                {credited > 0 && <div className="flex justify-between py-2.5 text-emerald-300"><span>{t("publicPay.totals.credit_notes")}</span><span className="tabular-nums">-{money(credited)}</span></div>}
                {d.amount_paid_cents > 0 && <div className="flex justify-between py-2.5 text-ink-2"><span>{t("publicPay.totals.paid_so_far")}</span><span className="tabular-nums">-{money(d.amount_paid_cents)}</span></div>}
                <div className="flex justify-between py-3 text-[15px] font-semibold text-ink"><span>{t("publicPay.totals.balance_due")}</span><span className="tabular-nums">{money(payCents)}</span></div>
              </>
            )}
          </div>
          {d.notes && <p className="mt-3 whitespace-pre-wrap text-[12.5px] text-ink-3">{d.notes}</p>}
          {g?.notes?.length > 0 && <ul className="mt-3 space-y-0.5 text-[11.5px] text-ink-3">{g.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
          {d.recurring && (
            <div className="mt-3 rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12.5px] text-ink-2">
              {t("publicPay.recurring.notice", { items: d.recurring_items.map((r) => `${r.name} ${every(r)}${r.trial_days ? ` ${t("publicPay.recurring.trial", { count: r.trial_days })}` : ""}`).join(", "), business: d.business_name })}
            </div>
          )}
        </section>

        <section className="panel p-6 md:col-span-2" aria-label={isEstimate ? t("publicPay.respond") : t("publicPay.doc.payment")}>
          {returnedCanceled && canPay && <p className="mb-3 rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12.5px] text-ink-2">{t("publicPay.checkout_canceled")}</p>}
          {isEstimate ? (
            canRespond ? (
              decline !== null ? (
                <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); respond(false); }}>
                  <h2 className="text-[14px] font-semibold text-ink">{t("publicPay.estimate.decline_title")}</h2>
                  <div><Label htmlFor="est-reason" className={fieldLabel}>{t("publicPay.estimate.reason")}</Label><Textarea id="est-reason" rows={3} value={decline} onChange={(e) => setDecline(e.target.value)} /></div>
                  {err && <p role="alert" className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[12.5px] text-red-300">{err}</p>}
                  <div className="flex gap-2"><Button type="button" variant="outline" onClick={() => setDecline(null)} disabled={busy}>{t("publicPay.estimate.back")}</Button><Button type="submit" variant="destructive" disabled={busy}>{busy && <Loader2 className="animate-spin" aria-hidden="true" />} {t("publicPay.estimate.decline_title")}</Button></div>
                </form>
              ) : (
                <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); respond(true); }}>
                  <h2 className="text-[14px] font-semibold text-ink">{t("publicPay.estimate.accept_title")}</h2>
                  <p className="text-[12.5px] text-ink-3">{t("publicPay.estimate.accept_body", { business: d.business_name })}</p>
                  <div><Label htmlFor="est-name" className={fieldLabel}>{t("publicPay.estimate.full_name")}</Label><Input id="est-name" autoComplete="name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
                  {err && <p role="alert" className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[12.5px] text-red-300">{err}</p>}
                  <Button type="submit" disabled={busy || !f.name.trim()} className="w-full">{busy && <Loader2 className="animate-spin" aria-hidden="true" />} {t("publicPay.estimate.accept", { amount: money(d.total_cents) })}</Button>
                  <Button type="button" variant="ghost" onClick={() => setDecline("")} disabled={busy}><XCircle aria-hidden="true" /> {t("publicPay.estimate.decline")}</Button>
                </form>
              )
            ) : (
              <div className="flex gap-2 text-[13.5px] text-ink-2"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-ink-3" aria-hidden="true" />{bannerMsg}</div>
            )
          ) : !canPay ? (
            <div className="flex gap-2 text-[13.5px] text-ink-2"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />{bannerMsg}</div>
          ) : (
            <form className="flex flex-col gap-3.5" onSubmit={(e) => { e.preventDefault(); if (testMode) payTest(); else payStripe(); }}>
              <h2 className="flex items-center gap-1.5 text-[14px] font-semibold text-ink"><Lock className="h-3.5 w-3.5 text-ink-3" aria-hidden="true" /> {testMode ? t("publicPay.form.title_test") : t("publicPay.form.title")}</h2>
              {d.type === "link" && (
                <>
                  <div><Label htmlFor="pay-email" className={fieldLabel}>{t("publicPay.form.email")}</Label><Input id="pay-email" type="email" name="email" autoComplete="email" spellCheck={false} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></div>
                  {!testMode && <div><Label htmlFor="pay-fullname" className={fieldLabel}>{t("publicPay.form.name")}</Label><Input id="pay-fullname" name="name" autoComplete="name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>}
                  {d.collect_phone && <div><Label htmlFor="pay-phone" className={fieldLabel}>{t("publicPay.form.phone")}</Label><Input id="pay-phone" type="tel" name="tel" autoComplete="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></div>}
                  {d.allow_coupons && (
                    <div>
                      <Label htmlFor="pay-coupon" className={fieldLabel}>{t("publicPay.form.coupon")}</Label>
                      {coupon.code ? (
                        <div className="flex items-center justify-between rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-3 py-2 text-[12.5px] text-emerald-300">
                          <span className="inline-flex items-center gap-1.5"><Tag className="h-3.5 w-3.5" aria-hidden="true" /><Trans t={t} i18nKey="publicPay.form.coupon_applied" values={{ code: coupon.code }} components={{ code: <span className="font-mono" /> }} /></span>
                          <button type="button" className="text-ink-2 underline-offset-2 hover:underline" onClick={removeCoupon}>{t("publicPay.form.remove")}</button>
                        </div>
                      ) : (
                        <div className="flex gap-2">
                          <Input id="pay-coupon" autoComplete="off" spellCheck={false} className="font-mono uppercase" value={f.coupon} onChange={(e) => setF({ ...f, coupon: e.target.value })} />
                          <Button type="button" variant="outline" onClick={applyCoupon} disabled={coupon.busy || !f.coupon.trim()}>{coupon.busy ? <Loader2 className="animate-spin" aria-hidden="true" /> : null} {t("publicPay.form.apply")}</Button>
                        </div>
                      )}
                      {coupon.error && <p role="alert" className="mt-1 text-[12px] text-red-400">{coupon.error}</p>}
                    </div>
                  )}
                </>
              )}
              {testMode && (
                <>
                  <div><Label htmlFor="pay-name" className={fieldLabel}>{t("publicPay.form.name_on_card")}</Label><Input id="pay-name" name="cc-name" autoComplete="off" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
                  <div><Label htmlFor="pay-number" className={fieldLabel}>{t("publicPay.form.test_card_number")}</Label><Input id="pay-number" name="test-card" autoComplete="off" inputMode="numeric" className="tabular-nums" value={f.number} onChange={(e) => setF({ ...f, number: fmtNum(e.target.value) })} placeholder="4242 4242 4242 4242" /></div>
                  <div className="grid grid-cols-2 gap-3">
                    <div><Label htmlFor="pay-exp" className={fieldLabel}>{t("publicPay.form.expiry")}</Label><Input id="pay-exp" autoComplete="off" inputMode="numeric" className="tabular-nums" value={f.expiry} onChange={(e) => { const x = e.target.value.replace(/\D/g, "").slice(0, 4); setF({ ...f, expiry: x.length > 2 ? `${x.slice(0, 2)} / ${x.slice(2)}` : x }); }} placeholder={t("publicPay.form.expiry_placeholder")} /></div>
                    <div><Label htmlFor="pay-cvc" className={fieldLabel}>CVC</Label><Input id="pay-cvc" autoComplete="off" inputMode="numeric" className="tabular-nums" value={f.cvc} onChange={(e) => setF({ ...f, cvc: e.target.value.replace(/\D/g, "").slice(0, 4) })} placeholder="123" /></div>
                  </div>
                </>
              )}
              {err && <p role="alert" className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[12.5px] text-red-300">{err}</p>}
              <Button type="submit" disabled={busy || (testMode && (!f.number || !f.expiry || !f.cvc)) || (d.type === "link" && !f.email)} className="mt-1 w-full">
                {busy && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />} {busy ? (testMode ? t("publicPay.form.processing") : t("publicPay.form.opening_stripe")) : testMode ? t("publicPay.form.pay", { amount: money(payCents) }) : t("publicPay.form.pay_stripe", { amount: money(payCents) })}
              </Button>
              {testMode ? (
                <div className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[11.5px] text-amber-300">
                  <p className="font-medium">{t("publicPay.form.test_notice")}</p>
                  <ul className="mt-1 space-y-0.5">{(d.test_cards || []).map((c) => <li key={c.number}><span className="font-mono">{c.number}</span> {c.note.toLowerCase()}</li>)}</ul>
                  <p className="mt-1">{t("publicPay.form.test_any_expiry")}</p>
                </div>
              ) : (
                <p className="text-[11.5px] text-ink-3">{t("publicPay.form.stripe_notice", { business: d.business_name })}</p>
              )}
            </form>
          )}
        </section>
      </div>
      {params.get("checkout") && !confirming && !done && (
        <p className="mt-4 text-center text-[12px] text-ink-3">
          <button type="button" className="underline-offset-2 hover:underline" onClick={() => setParams({}, { replace: true })}>{t("publicPay.clear_checkout")}</button>
        </p>
      )}
    </>
  );
}
