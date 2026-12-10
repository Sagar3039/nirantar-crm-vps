/**
 * Pieces shared by the Payments page (src/pages/account/AccountPayments.jsx) and the invoice / estimate editor
 * (src/pages/account/InvoiceEditorPage.jsx): money and dates, the customer's GST fields, totals, the Send window.
 */
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { payHub, saveBase64Pdf } from "@/lib/billingApi";
import { currencySymbol, fromMinor } from "@/lib/money";
import { itemFromProduct } from "@/lib/invoiceDoc";
import { STATE_OPTIONS, GST_RATES, gstinProblem, gstinState } from "@/lib/gstModel";
import { fmtMoney, fmtDate } from "@/components/billing/shared";
import { Field, FormDialog, NativeSelect } from "@/components/app/kit";
import { localDayKey, parseCalendarDay } from "@/lib/localeDefaults";
import { useTranslation } from "@/i18n/react";
import { t as tr } from "@/i18n";
import { formatCurrency, formatDate, formatDateTime, formatList, isEnglish } from "@/i18n/format";

export const copy = async (text, ok = tr("payments:shared.copy.link_copied")) => { try { await navigator.clipboard.writeText(text); toast.success(ok); } catch { toast.error(tr("payments:shared.copy.failed")); } };
export const pageUrl = (type, token) => `${window.location.origin}/pay/${type}/${token}`;
// The viewer's calendar day (overdue flags, coupon expiry, default due dates); toISOString() gave the UTC day, which is
// yesterday in IST until 05:30.
export const today = () => localDayKey(new Date());
/** Minor units in a currency ("₹1,23,456.00" for INR, "$97.00"); other interface languages format it their way. */
export const money = (minor, cur) => {
  const code = String(cur || "usd").toUpperCase();
  if (isEnglish() || !/^[A-Z]{3}$/.test(code)) return fmtMoney(minor, code);
  return formatCurrency(fromMinor(Number(minor) || 0, code), code);
};
/** A calendar day (or a timestamp with its time) in the interface language. */
export const day = (iso, withTime = false) => {
  if (isEnglish()) return fmtDate(iso, withTime);
  const d = iso ? parseCalendarDay(iso) : null;
  return d ? (withTime ? formatDateTime(d) : formatDate(d)) : "-";
};
export const sym = (cur) => currencySymbol(String(cur || "usd").toUpperCase());
export const INTERVALS = ["day", "week", "month", "year"];
export const intervalLabel = (interval, count = 1) => {
  if (interval === "one_time") return tr("payments:shared.interval.one_time");
  if (!INTERVALS.includes(interval)) return interval;
  return count > 1 ? tr(`payments:shared.interval.every_${interval}`, { count: Number(count) }) : tr(`payments:shared.interval.${interval}`);
};
export const IconBtn = ({ label, className, ...props }) => (
  <Button aria-label={label} title={label} size="icon" variant="ghost" className={cn("h-8 w-8", className)} {...props} />
);
export const run = async (fn, ok) => { try { const r = await fn(); if (ok) toast.success(ok); return r ?? true; } catch (e) { toast.error(e.message); return null; } };
export const reportDelivery = (d) => {
  if (!d) return;
  if (d.email && !d.email.ok) toast.warning(tr("payments:shared.delivery.email_failed", { error: d.email.error }));
  if (d.sms && !d.sms.ok) toast.warning(tr("payments:shared.delivery.sms_failed", { error: d.sms.error }));
  const okTo = [d.email?.ok && tr("payments:shared.delivery.by_email", { to: d.email.to }), d.sms?.ok && tr("payments:shared.delivery.by_sms", { to: d.sms.to })].filter(Boolean);
  if (okTo.length) toast.success(tr("payments:shared.delivery.sent_by", { channels: formatList(okTo) }));
};
/* ========================================================== contacts picker */
export const contactName = (c) => `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.name || c.email || c.phone || tr("payments:shared.contact_fallback");
/* ============================================================== line items */
export function ItemsEditor({ items, setItems, products, gst = null }) {
  const { t } = useTranslation("payments");
  const upd = (i, patch) => setItems(items.map((it, k) => (k === i ? { ...it, ...patch } : it)));
  const active = products.filter((p) => p.is_active);
  const fill = (i, p) => { const { key: _k, qty: _q, description: _d, ...rest } = itemFromProduct(p, gst); upd(i, rest); };
  return (
    <fieldset className="space-y-2">
      <legend className="mb-1.5 block text-[12.5px] font-medium text-ink-2">{gst ? t("shared.items.legend_gst") : t("shared.items.legend")}</legend>
      {items.map((it, i) => (
        <div key={i} className="grid grid-cols-12 items-center gap-2">
          <Input aria-label={t("shared.items.name_label", { n: i + 1 })} className={gst ? "col-span-12 sm:col-span-4" : "col-span-5"} autoComplete="off" value={it.name} onChange={(e) => upd(i, { name: e.target.value, product_id: null })} placeholder={t("shared.items.name_placeholder")} />
          <Input aria-label={t("shared.items.qty_label", { n: i + 1 })} className={gst ? "col-span-3 sm:col-span-1" : "col-span-2"} type="number" inputMode="numeric" min="1" value={it.qty} onChange={(e) => upd(i, { qty: e.target.value })} placeholder={t("shared.items.qty_placeholder")} />
          <Input aria-label={t("shared.items.price_label", { n: i + 1 })} className={gst ? "col-span-4 sm:col-span-2" : "col-span-2"} type="number" inputMode="decimal" min="0" step="0.01" value={it.price} onChange={(e) => upd(i, { price: e.target.value })} placeholder={t("shared.items.price_placeholder")} />
          {gst && (
            <>
              <Input aria-label={t("shared.items.hsn_label", { n: i + 1 })} title={t("shared.items.hsn_title")} className="col-span-5 sm:col-span-2 font-mono" inputMode="numeric" maxLength={8} autoComplete="off" value={it.hsn_sac ?? gst.default_sac ?? ""} onChange={(e) => upd(i, { hsn_sac: e.target.value.replace(/\D/g, "") })} placeholder="HSN/SAC" />
              <NativeSelect aria-label={t("shared.items.rate_label", { n: i + 1 })} size="md" className="col-span-4 sm:col-span-1" value={String(it.gst_rate ?? gst.default_gst_rate ?? 18)} onChange={(e) => upd(i, { gst_rate: Number(e.target.value) })}>
                {GST_RATES.map((r) => <option key={r} value={r}>{r}%</option>)}
              </NativeSelect>
            </>
          )}
          <div className={cn("flex gap-1", gst ? "col-span-8 sm:col-span-2" : "col-span-3")}>
            {active.length > 0 && (
              <NativeSelect aria-label={t("shared.items.fill_label", { n: i + 1 })} size="md" value="" onChange={(e) => { const p = active.find((x) => x.id === e.target.value); if (p) fill(i, p); }}>
                <option value="">{t("shared.items.product_placeholder")}</option>
                {active.map((p) => <option key={p.id} value={p.id}>{p.name}{p.interval !== "one_time" ? ` (${intervalLabel(p.interval, p.interval_count).toLowerCase()})` : ""}</option>)}
              </NativeSelect>
            )}
            {items.length > 1 && <IconBtn type="button" label={t("shared.items.remove", { n: i + 1 })} onClick={() => setItems(items.filter((_, k) => k !== i))} className="h-9 w-9 shrink-0 hover:text-red-300"><Trash2 aria-hidden="true" /></IconBtn>}
          </div>
        </div>
      ))}
      <Button type="button" size="sm" variant="ghost" onClick={() => setItems([...items, { name: "", qty: 1, price: "" }])}><Plus aria-hidden="true" /> {t("shared.items.add")}</Button>
    </fieldset>
  );
}
/** How GST applies to a document (gstModel.taxKind: cgst_sgst, igst, zero_rated, none). */
export const kindLabel = (kind) => (kind ? tr(`payments:shared.gst_kind.${kind}`) : "");
export function TotalsBox({ totals, couponNote, cur }) {
  const { t } = useTranslation("payments");
  const m = (v) => money(v, cur);
  return (
    <dl className="space-y-1 rounded-lg border border-line bg-surface-2 p-3 text-[13px] tabular-nums">
      <div className="flex justify-between text-ink-2"><dt>{t("shared.totals.subtotal")}</dt><dd>{m(totals.sub)}</dd></div>
      {totals.disc > 0 && <div className="flex justify-between text-emerald-300"><dt>{t("shared.totals.discount")}</dt><dd>-{m(totals.disc)}</dd></div>}
      {totals.gst ? (
        <>
          <div className="flex justify-between text-ink-3"><dt>{kindLabel(totals.kind)}</dt><dd /></div>
          {totals.cgst > 0 && <div className="flex justify-between text-ink-2"><dt>CGST</dt><dd>{m(totals.cgst)}</dd></div>}
          {totals.sgst > 0 && <div className="flex justify-between text-ink-2"><dt>SGST</dt><dd>{m(totals.sgst)}</dd></div>}
          {totals.igst > 0 && <div className="flex justify-between text-ink-2"><dt>IGST</dt><dd>{m(totals.igst)}</dd></div>}
        </>
      ) : totals.tax > 0 && <div className="flex justify-between text-ink-2"><dt>{t("shared.totals.rate", { name: totals.rate?.name || t("shared.totals.tax"), percent: totals.rate?.percent })}</dt><dd>{m(totals.tax)}</dd></div>}
      <div className="flex justify-between border-t border-line pt-1.5 font-semibold text-ink"><dt>{couponNote ? t("shared.totals.total_before_coupon") : t("shared.totals.total")}</dt><dd>{m(totals.total)}</dd></div>
    </dl>
  );
}

/** Customer GSTIN / state / abroad fields of a GST invoice or estimate. */
export function CustomerGstFields({ edit, set }) {
  const { t } = useTranslation("payments");
  const problem = gstinProblem(edit.customer_gstin);
  const fromGstin = gstinState(edit.customer_gstin);
  return (
    <div className="rounded-lg border border-line p-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-[13px] font-medium text-ink">{t("shared.customer_gst.title")}</p>
        <label className="flex items-center gap-2 text-[12.5px] text-ink-2"><Switch checked={Boolean(edit.customer_abroad)} onCheckedChange={(v) => set({ customer_abroad: v, ...(v ? { customer_gstin: "", customer_state_code: "" } : { customer_country: "" }) })} /> {t("shared.customer_gst.abroad")}</label>
      </div>
      {edit.customer_abroad ? (
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <Field label={t("shared.customer_gst.country")} hint={t("shared.customer_gst.country_hint")}><Input className="uppercase" maxLength={2} autoComplete="off" value={edit.customer_country || ""} onChange={(e) => set({ customer_country: e.target.value.toUpperCase().replace(/[^A-Z]/g, "") })} /></Field>
          <div className="sm:col-span-2"><Field label={t("shared.customer_gst.address")}><Input autoComplete="off" value={edit.customer_address || ""} onChange={(e) => set({ customer_address: e.target.value })} /></Field></div>
        </div>
      ) : (
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <Field label="GSTIN" hint={problem ? null : t("shared.customer_gst.gstin_hint")} error={problem || null}>
            <Input className="font-mono uppercase" maxLength={15} autoComplete="off" spellCheck={false} value={edit.customer_gstin || ""} onChange={(e) => { const v = e.target.value.toUpperCase().replace(/\s/g, ""); set({ customer_gstin: v, ...(gstinState(v) ? { customer_state_code: gstinState(v) } : {}) }); }} />
          </Field>
          <Field label={t("shared.customer_gst.state")} hint={fromGstin ? t("shared.customer_gst.state_from_gstin") : t("shared.customer_gst.state_hint")}>
            <NativeSelect value={fromGstin || edit.customer_state_code || ""} disabled={Boolean(fromGstin)} onChange={(e) => set({ customer_state_code: e.target.value })}>
              <option value="">{t("shared.customer_gst.state_unknown")}</option>
              {STATE_OPTIONS.map(([c, n]) => <option key={c} value={c}>{c} - {n}</option>)}
            </NativeSelect>
          </Field>
          <Field label={t("shared.customer_gst.billing_address")}><Input autoComplete="off" value={edit.customer_address || ""} onChange={(e) => set({ customer_address: e.target.value })} /></Field>
        </div>
      )}
    </div>
  );
}

/** Choose email and/or SMS before sending. */
export function SendDialog({ target, onClose, onSend }) {
  const { t } = useTranslation("payments");
  const [ch, setCh] = useState({ email: true, sms: false });
  const [busy, setBusy] = useState(false);
  // A ref, not just state: two clicks in the same frame both see busy === false.
  const sendingRef = useRef(false);
  useEffect(() => { if (target) setCh({ email: Boolean(target.customer_email) || !target.customer_phone, sms: !target.customer_email && Boolean(target.customer_phone) }); }, [target]);
  if (!target) return null;
  const sendOnce = async (channels) => {
    if (sendingRef.current) return;
    sendingRef.current = true;
    setBusy(true);
    try { await onSend(channels); } finally { sendingRef.current = false; setBusy(false); }
  };
  return (
    <FormDialog open onOpenChange={(v) => !v && !busy && onClose()} size="sm" title={target.number ? t("shared.send.title_number", { number: target.number }) : t("shared.send.title_tax_invoice")} submitText={t("shared.send.submit")} submitting={busy}
      description={target.kind === "estimate" ? t("shared.send.desc_estimate", { name: target.customer_name }) : target.number ? t("shared.send.desc_invoice", { name: target.customer_name }) : t("shared.send.desc_invoice_issue", { name: target.customer_name })}
      onSubmit={() => sendOnce(ch)}
      footerStart={<Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => sendOnce({ email: false, sms: false })}>{t("shared.send.mark_sent")}</Button>}>
      <div className="space-y-3 text-[13px] text-ink-2">
        <label className="flex items-center justify-between gap-3 rounded-lg border border-line px-3 py-2.5"><span>{t("shared.send.email")} {target.customer_email ? <span className="text-ink-3">({target.customer_email})</span> : <span className="text-ink-3">{t("shared.send.uses_email")}</span>}</span><Switch checked={ch.email} onCheckedChange={(v) => setCh({ ...ch, email: v })} /></label>
        <label className="flex items-center justify-between gap-3 rounded-lg border border-line px-3 py-2.5"><span>SMS {target.customer_phone ? <span className="text-ink-3">({target.customer_phone})</span> : <span className="text-ink-3">{t("shared.send.uses_phone")}</span>}</span><Switch checked={ch.sms} onCheckedChange={(v) => setCh({ ...ch, sms: v })} /></label>
      </div>
    </FormDialog>
  );
}

export async function downloadPdf(accountId, type, id) {
  const r = await run(() => payHub(accountId, "pdf", { type, id }));
  if (r) saveBase64Pdf(r);
}
