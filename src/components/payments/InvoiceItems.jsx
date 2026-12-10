/** The line items of the invoice editor: typed or from a product, reordered, removed; the amount per line. */
import { useEffect, useRef } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/app/kit";
import { GST_RATES } from "@/lib/gstModel";
import { MAX_ITEMS, blankItem, itemFromProduct, moveItem, toCents, toQty } from "@/lib/invoiceDoc";
import { IconBtn, intervalLabel, money, sym } from "@/components/payments/shared";
import { useTranslation } from "@/i18n/react";

const empty = (i) => !i.name && !i.description && (i.price === "" || i.price == null);

export default function InvoiceItems({ items, onChange, products, gst, currency, problems }) {
  const { t } = useTranslation("payments");
  const focusKey = useRef(null); // the row whose name gets the focus once it is on screen
  const nameRefs = useRef({});
  useEffect(() => {
    if (!focusKey.current) return;
    nameRefs.current[focusKey.current]?.focus();
    focusKey.current = null;
  }, [items]);

  const upd = (k, patch) => onChange(items.map((it, n) => (n === k ? { ...it, ...patch } : it)));
  const add = (item) => {
    focusKey.current = item.key;
    // a product takes the place of a last row that was not filled in
    onChange(item.name && empty(items[items.length - 1]) ? [...items.slice(0, -1), item] : [...items, item]);
  };
  const bad = (code, n) => problems.some((p) => p.code === code && p.n === n) || undefined;
  const active = products.filter((p) => p.is_active);
  const full = items.length >= MAX_ITEMS;

  return (
    <fieldset>
      <legend className="mb-2 text-[12.5px] font-medium text-ink-2">{gst ? t("shared.items.legend_gst") : t("shared.items.legend")}</legend>
      <ul className="divide-y divide-line border-y border-line">
        {items.map((it, k) => {
          const n = k + 1;
          const amount = toQty(it.qty) * toCents(it.price, currency);
          return (
            <li key={it.key} className="space-y-2 py-3">
              <div className="flex flex-wrap items-start gap-2">
                <Input ref={(el) => { nameRefs.current[it.key] = el; }} aria-label={t("shared.items.name_label", { n })} aria-invalid={bad("name", n)} className="min-w-[180px] flex-1 font-medium" maxLength={120} autoComplete="off" value={it.name} onChange={(e) => upd(k, { name: e.target.value })} placeholder={t("shared.items.name_placeholder")} />
                <Input aria-label={t("shared.items.qty_label", { n })} aria-invalid={bad("qty", n)} className="w-20 text-right tabular-nums" type="number" inputMode="numeric" min="1" step="1" value={it.qty} onChange={(e) => upd(k, { qty: e.target.value })} placeholder={t("shared.items.qty_placeholder")} />
                <div className="relative w-32">
                  <span aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[12.5px] text-ink-3">{sym(currency)}</span>
                  <Input aria-label={t("shared.items.price_label", { n })} aria-invalid={bad("price", n)} className="pl-8 text-right tabular-nums" type="number" inputMode="decimal" min="0" step="0.01" value={it.price} onChange={(e) => upd(k, { price: e.target.value })} placeholder={t("shared.items.price_placeholder")} />
                </div>
                <p className="w-28 py-2 text-right text-[13.5px] font-medium tabular-nums text-ink"><span className="sr-only">{t("shared.table.amount")} </span>{Number.isFinite(amount) ? money(amount, currency) : "—"}</p>
              </div>
              <div className="flex flex-wrap items-start gap-2">
                <Textarea aria-label={t("editor.items.description_label", { n })} rows={1} maxLength={500} className="min-h-9 min-w-[180px] flex-1 py-1.5 text-[12.5px]" value={it.description || ""} onChange={(e) => upd(k, { description: e.target.value })} placeholder={t("editor.items.description_placeholder")} />
                {gst && (
                  <>
                    <Input aria-label={t("shared.items.hsn_label", { n })} title={t("shared.items.hsn_title")} aria-invalid={bad("hsn", n)} className="w-28 font-mono" inputMode="numeric" maxLength={8} autoComplete="off" value={it.hsn_sac ?? gst.default_sac ?? ""} onChange={(e) => upd(k, { hsn_sac: e.target.value.replace(/\D/g, "") })} placeholder="HSN/SAC" />
                    <NativeSelect aria-label={t("shared.items.rate_label", { n })} className="w-24" value={String(it.gst_rate ?? gst.default_gst_rate ?? 18)} onChange={(e) => upd(k, { gst_rate: Number(e.target.value) })}>
                      {GST_RATES.map((r) => <option key={r} value={r}>{r}%</option>)}
                    </NativeSelect>
                  </>
                )}
                <div className="ml-auto flex">
                  <IconBtn type="button" label={t("editor.items.up", { n })} disabled={k === 0} onClick={() => onChange(moveItem(items, k, k - 1))}><ArrowUp aria-hidden="true" /></IconBtn>
                  <IconBtn type="button" label={t("editor.items.down", { n })} disabled={n === items.length} onClick={() => onChange(moveItem(items, k, k + 1))}><ArrowDown aria-hidden="true" /></IconBtn>
                  <IconBtn type="button" label={t("shared.items.remove", { n })} disabled={items.length === 1} className="hover:text-red-300" onClick={() => onChange(items.filter((_, j) => j !== k))}><Trash2 aria-hidden="true" /></IconBtn>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" disabled={full} onClick={() => add(blankItem())}><Plus aria-hidden="true" /> {t("shared.items.add")}</Button>
        {active.length > 0 && (
          <NativeSelect aria-label={t("editor.items.add_product")} size="sm" className="w-52" disabled={full} value="" onChange={(e) => { const p = active.find((x) => x.id === e.target.value); if (p) add(itemFromProduct(p, gst, currency)); }}>
            <option value="">{t("editor.items.add_product")}</option>
            {active.map((p) => <option key={p.id} value={p.id}>{p.name} · {money(p.price_cents, p.currency)}{p.interval !== "one_time" ? ` (${intervalLabel(p.interval, p.interval_count).toLowerCase()})` : ""}</option>)}
          </NativeSelect>
        )}
        {full && <p className="text-[12px] text-ink-3">{t("editor.items.full", { count: MAX_ITEMS })}</p>}
      </div>
    </fieldset>
  );
}
