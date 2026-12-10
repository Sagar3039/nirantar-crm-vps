/**
 * An invoice, estimate or payment link as its customer sees it: the document part of the public page
 * (src/pages/PublicPay.jsx) and the live preview of the invoice editor (src/pages/account/InvoiceEditorPage.jsx).
 * `d`: the server's public view of the document (server/src/payments/service.js publicView).
 */
import { useId } from "react";
import { formatMoney } from "@/lib/money";
import { parseCalendarDay } from "@/lib/localeDefaults";
import { formatDate, isEnglish } from "@/i18n/format";
import { cn } from "@/lib/utils";

/** Amounts in the document's own currency (INR with Indian grouping); English keeps the currency's own convention. */
export const publicMoney = (minor, currency, lng) => formatMoney(minor, String(currency || "usd").toUpperCase(), isEnglish(lng) ? undefined : lng);
/** Date-only values (due, valid until) are that calendar day. */
export const publicDate = (iso, lng) => formatDate(parseCalendarDay(iso), { locale: lng, month: "short", day: "numeric", year: "numeric" });

/** What is left to pay on an invoice: { partlyPaid, payCents, credited }. */
export function balanceOf(d) {
  const partlyPaid = d.type === "invoice" && d.status === "partially_paid";
  const payCents = d.type === "invoice" && d.amount_due_cents != null ? d.amount_due_cents : d.total_cents;
  // Credit notes that lowered what an open invoice asks for (total - paid - still due).
  const credited = d.type === "invoice" && ["sent", "partially_paid"].includes(d.status) && d.amount_due_cents != null ? Math.max((d.total_cents || 0) - (d.amount_paid_cents || 0) - d.amount_due_cents, 0) : 0;
  return { partlyPaid, payCents, credited };
}

/** The business's logo (or its initial) and name. */
export function BusinessMark({ d }) {
  return (
    <>
      {d.business_logo_url
        ? <img src={d.business_logo_url} alt="" className="h-8 max-w-[140px] rounded object-contain" />
        : (
          <span aria-hidden="true" className="grid h-8 w-8 place-items-center rounded-lg border border-line-2 bg-surface-2 text-[13px] font-semibold text-ink">
            {(d.business_name || "?").charAt(0).toUpperCase()}
          </span>
        )}
      <span className="text-[14px] font-semibold text-ink">{d.business_name}</span>
    </>
  );
}

/** `t`: the pages namespace in the reader's language (`lng`); `action`: a control beside the title; `as`: the title's heading. */
export default function PublicDocument({ d, t, lng, action = null, as: Heading = "h1", className }) {
  const titleId = useId();
  const money = (minor) => publicMoney(minor, d.currency, lng);
  const fmtDate = (iso) => publicDate(iso, lng);
  const isEstimate = d.type === "estimate";
  const g = d.gst || null;
  const { partlyPaid, payCents, credited } = balanceOf(d);
  const every = (r) => {
    const count = r.interval_count > 1 ? r.interval_count : 1;
    const phrase = { day: () => t("publicPay.recurring.day", { count }), week: () => t("publicPay.recurring.week", { count }), month: () => t("publicPay.recurring.month", { count }), year: () => t("publicPay.recurring.year", { count }) }[r.interval];
    return phrase ? phrase() : "";
  };

  return (
    <section className={cn("panel p-6", className)} aria-labelledby={titleId}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[12.5px] text-ink-3">{g?.title && d.type === "invoice" ? g.title : isEstimate ? t("publicPay.doc.estimate") : d.type === "invoice" ? t("publicPay.doc.invoice") : t("publicPay.doc.payment")}</p>
          <Heading id={titleId} className="mt-0.5 text-[22px] leading-7 font-semibold tracking-[-0.02em] text-ink">{d.title}</Heading>
        </div>
        {action}
      </div>
      {d.number && (
        <p className="mt-1 text-[12.5px] text-ink-3">
          <span className="font-mono">{d.number}</span>{d.due_date ? ` · ${t("publicPay.doc.due", { date: fmtDate(d.due_date) })}` : ""}{d.expires_on ? ` · ${t("publicPay.doc.valid_until", { date: fmtDate(d.expires_on) })}` : ""}
        </p>
      )}
      {d.description && <p className="mt-2 text-[13px] text-ink-2">{d.description}</p>}
      {d.customer_name && <p className="mt-4 text-[13px] text-ink-3">{isEstimate ? t("publicPay.doc.prepared_for") : t("publicPay.doc.billed_to")} <span className="font-medium text-ink-2">{d.customer_name}</span>{d.customer_address && <span className="block whitespace-pre-wrap">{d.customer_address}</span>}</p>}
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
              {i.description && <span className="block whitespace-pre-wrap text-[12px] text-ink-3">{i.description}</span>}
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
      {d.terms && <div className="mt-3 text-[12.5px] text-ink-3"><p className="font-medium text-ink-2">{t("publicPay.doc.terms")}</p><p className="whitespace-pre-wrap">{d.terms}</p></div>}
      {g?.notes?.length > 0 && <ul className="mt-3 space-y-0.5 text-[11.5px] text-ink-3">{g.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
      {d.recurring && (
        <div className="mt-3 rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12.5px] text-ink-2">
          {t("publicPay.recurring.notice", { items: d.recurring_items.map((r) => `${r.name} ${every(r)}${r.trial_days ? ` ${t("publicPay.recurring.trial", { count: r.trial_days })}` : ""}`).join(", "), business: d.business_name })}
        </div>
      )}
    </section>
  );
}
