/**
 * Pricing table block: line items (name, description, quantity, unit price, optional + selected by default), add from
 * the sub-account's Payments products, tax %, discount, and totals from documentModel.pricingTotals.
 */
import { useMemo, useState } from "react";
import { Package, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Field, SearchInput, fieldClass } from "@/components/app/kit";
import { SkeletonList } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { pricingTotals } from "../../documentModel";
import {
  addPricingItem, formatAmount, newPricingItem, productToPricingItem, removePricingItem, toAmountInput, updatePricingItem,
} from "../editorModel";
import { AutoGrowTextarea, SettingsBar, paperInputClass } from "../editorUi";
import { useDocumentProducts } from "../useDocumentProducts";

const numberInput = cn(paperInputClass, "text-right tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none");

function ProductsPopover({ accountId, products, currency, onAdd }) {
  const { t } = useTranslation("documents");
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const { items, loading, error } = useDocumentProducts({ accountId, products, enabled: open });
  const visible = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (items || []).filter((p) => !s || String(p.name || "").toLowerCase().includes(s) || String(p.description || "").toLowerCase().includes(s));
  }, [items, q]);

  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) setQ(""); }}>
      <PopoverTrigger asChild>
        <Button type="button" size="sm" variant="outline">
          <Package aria-hidden="true" /> {t("editor.pricing.fromProducts")}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[320px] p-0">
        <div className="border-b border-line p-2">
          <SearchInput value={q} onChange={setQ} placeholder={t("editor.pricing.searchHint")} aria-label={t("editor.pricing.search")} autoFocus />
        </div>
        <div className="max-h-[300px] overflow-y-auto p-1">
          {loading ? <SkeletonList rows={4} dense avatar={false} divided={false} label={t("editor.pricing.loading")} /> : null}
          {!loading && error ? <p role="alert" className="px-2 py-6 text-center text-[12.5px] text-red-300">{error}</p> : null}
          {!loading && !error && !visible.length ? (
            <p className="px-2 py-6 text-center text-[12.5px] text-ink-3">
              {(items || []).length ? t("editor.pricing.noMatch", { q }) : t("editor.pricing.noProducts")}
            </p>
          ) : null}
          {!loading && !error ? visible.map((p) => {
            const item = productToPricingItem(p);
            const recurring = p.interval && p.interval !== "one_time";
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => { onAdd(item); setOpen(false); }}
                className="flex w-full items-start justify-between gap-3 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-surface-3 focus-visible:bg-surface-3"
              >
                <span className="min-w-0">
                  <span className="block truncate text-[13px] text-ink">{item.name}</span>
                  {p.description ? <span className="block truncate text-[11.5px] text-ink-3">{p.description}</span> : null}
                </span>
                <span className="shrink-0 text-right text-[12.5px] tabular-nums text-ink-2">
                  {formatAmount(item.unit_price, currency)}
                  {recurring ? <span className="block text-[11px] text-ink-3">{t(`editor.pricing.per.${p.interval}`, { defaultValue: t("editor.pricing.perOther", { interval: p.interval }) })}</span> : null}
                </span>
              </button>
            );
          }) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export default function PricingBlock({ block, selected, readOnly, onChange, currency, accountId, products }) {
  const { t } = useTranslation("documents");
  const cur = block.currency || currency || "USD";
  const items = block.items || [];
  const totals = pricingTotals(block);
  const tax = Math.max(0, Number(block.tax_percent) || 0);
  const editing = selected && !readOnly;
  const canAddProducts = Array.isArray(products) || Boolean(accountId);

  const patchItem = (id, patch, typing = true) => onChange((b) => updatePricingItem(b, id, patch), { typing });
  const cols = editing ? 5 : 4;

  return (
    <>
      <div data-block-content>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[480px] border-collapse text-[14px]">
            <caption className="sr-only">{t("editor.pricing.caption")}</caption>
            <thead>
              <tr className="border-b-2 border-zinc-800 text-left text-[11.5px] font-semibold uppercase tracking-[0.06em] text-zinc-500">
                <th scope="col" className="py-2 pr-3">{t("editor.pricing.item")}</th>
                <th scope="col" className="w-20 px-2 py-2 text-right">{t("editor.pricing.qty")}</th>
                <th scope="col" className="w-32 px-2 py-2 text-right">{t("editor.pricing.price")}</th>
                <th scope="col" className="w-32 py-2 pl-2 text-right">{t("editor.pricing.amount")}</th>
                {editing ? <th scope="col" className="w-9"><span className="sr-only">{t("editor.pricing.actions")}</span></th> : null}
              </tr>
            </thead>
            <tbody>
              {!items.length ? (
                <tr>
                  <td colSpan={cols} className="py-6 text-center text-[13px] text-zinc-400">
                    {readOnly ? t("editor.pricing.noItems") : t("editor.pricing.noItemsEdit")}
                  </td>
                </tr>
              ) : null}
              {items.map((it, i) => {
                const excluded = it.optional && !it.selected;
                const amount = (Number(it.quantity) || 0) * (Number(it.unit_price) || 0);
                const name = String(it.name || "").trim() || t("editor.pricing.itemN", { n: i + 1 });
                return (
                  <tr key={it.id} className="border-b border-zinc-200 align-top">
                    <td className="py-2 pr-3">
                      {readOnly ? (
                        <>
                          <p className="font-medium text-zinc-900">{it.name}</p>
                          {it.description ? <p className="whitespace-pre-wrap text-[13px] text-zinc-500">{it.description}</p> : null}
                        </>
                      ) : (
                        <>
                          <input
                            type="text"
                            aria-label={t("editor.pricing.nameOf", { n: i + 1 })}
                            placeholder={t("editor.pricing.itemName")}
                            value={it.name || ""}
                            onChange={(e) => patchItem(it.id, { name: e.target.value })}
                            className={cn(paperInputClass, "font-medium")}
                          />
                          <AutoGrowTextarea
                            aria-label={t("editor.pricing.descOf", { n: i + 1 })}
                            placeholder={t("editor.pricing.desc")}
                            value={it.description || ""}
                            onChange={(e) => patchItem(it.id, { description: e.target.value })}
                            className={cn(paperInputClass, "text-[13px] text-zinc-500")}
                          />
                        </>
                      )}
                      {editing ? (
                        <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 px-1 text-[12px] text-zinc-600">
                          <label className="inline-flex items-center gap-1.5">
                            <input type="checkbox" className="h-3.5 w-3.5 accent-blue-600" checked={Boolean(it.optional)} onChange={(e) => patchItem(it.id, { optional: e.target.checked }, false)} />
                            {t("editor.pricing.optional")}
                          </label>
                          {it.optional ? (
                            <label className="inline-flex items-center gap-1.5">
                              <input type="checkbox" className="h-3.5 w-3.5 accent-blue-600" checked={Boolean(it.selected)} onChange={(e) => patchItem(it.id, { selected: e.target.checked }, false)} />
                              {t("editor.pricing.selectedDefault")}
                            </label>
                          ) : null}
                        </div>
                      ) : it.optional ? (
                        <span className="mt-1 inline-block rounded bg-zinc-100 px-1.5 py-0.5 text-[11.5px] text-zinc-600">
                          {it.selected ? t("editor.pricing.optionalSelected") : t("editor.pricing.optional")}
                        </span>
                      ) : null}
                    </td>
                    <td className="px-2 py-2 text-right">
                      {readOnly ? <span className="tabular-nums">{it.quantity}</span> : (
                        <input
                          type="number"
                          inputMode="decimal"
                          min="0"
                          step="any"
                          aria-label={t("editor.pricing.qtyOf", { name })}
                          value={it.quantity ?? ""}
                          onChange={(e) => patchItem(it.id, { quantity: toAmountInput(e.target.value) })}
                          className={numberInput}
                        />
                      )}
                    </td>
                    <td className="px-2 py-2 text-right">
                      {readOnly ? <span className="tabular-nums">{formatAmount(it.unit_price, cur)}</span> : (
                        <input
                          type="number"
                          inputMode="decimal"
                          min="0"
                          step="0.01"
                          aria-label={t("editor.pricing.priceOf", { name, cur })}
                          value={it.unit_price ?? ""}
                          onChange={(e) => patchItem(it.id, { unit_price: toAmountInput(e.target.value) })}
                          className={numberInput}
                        />
                      )}
                    </td>
                    <td className={cn("py-2.5 pl-2 text-right tabular-nums text-zinc-900", excluded && "text-zinc-400 line-through")}>
                      {formatAmount(amount, cur)}
                      {excluded ? <span className="sr-only"> {t("editor.pricing.excluded")}</span> : null}
                    </td>
                    {editing ? (
                      <td className="py-2 pl-1 text-right">
                        <button
                          type="button"
                          aria-label={t("editor.pricing.remove", { name })}
                          onClick={() => onChange((b) => removePricingItem(b, it.id))}
                          className="grid h-7 w-7 place-items-center rounded text-zinc-400 hover:bg-red-50 hover:text-red-600"
                        >
                          <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    ) : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <dl className="ml-auto mt-3 w-full max-w-[300px] space-y-1 text-[14px] text-zinc-700">
          <div className="flex justify-between gap-4"><dt>{t("editor.pricing.subtotal")}</dt><dd className="tabular-nums">{formatAmount(totals.subtotal, cur)}</dd></div>
          {totals.discount > 0 ? (
            <div className="flex justify-between gap-4"><dt>{t("editor.pricing.discount")}</dt><dd className="tabular-nums">−{formatAmount(totals.discount, cur)}</dd></div>
          ) : null}
          {tax > 0 ? (
            <div className="flex justify-between gap-4"><dt>{t("editor.pricing.taxN", { n: tax })}</dt><dd className="tabular-nums">{formatAmount(totals.tax, cur)}</dd></div>
          ) : null}
          <div className="flex justify-between gap-4 border-t-2 border-zinc-800 pt-2 text-[15px] font-semibold text-zinc-900">
            <dt>{t("editor.pricing.total")}</dt><dd className="tabular-nums">{formatAmount(totals.total, cur)}</dd>
          </div>
        </dl>
      </div>

      {editing ? (
        <SettingsBar label={t("editor.pricing.options")} className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" variant="outline" onClick={() => onChange((b) => addPricingItem(b, newPricingItem()))}>
              <Plus aria-hidden="true" /> {t("editor.pricing.addItem")}
            </Button>
            {canAddProducts ? (
              <ProductsPopover accountId={accountId} products={products} currency={cur} onAdd={(item) => onChange((b) => addPricingItem(b, item))} />
            ) : null}
            <span className="ml-auto text-[12px] text-ink-3">{t("editor.pricing.pricesIn", { cur })}</span>
            {currency && block.currency && block.currency !== currency ? (
              <Button type="button" size="sm" variant="ghost" onClick={() => onChange({ currency })}>{t("editor.pricing.use", { cur: currency })}</Button>
            ) : null}
          </div>
          <div className="grid grid-cols-2 gap-3 sm:max-w-[360px]">
            <Field label={t("editor.pricing.tax")}>
              <input
                type="number"
                inputMode="decimal"
                min="0"
                max="100"
                step="0.01"
                className={cn(fieldClass, "h-9")}
                value={block.tax_percent ?? ""}
                onChange={(e) => { const v = toAmountInput(e.target.value); onChange({ tax_percent: v === "" ? "" : Math.min(100, v) }, { typing: true }); }}
              />
            </Field>
            <Field label={t("editor.pricing.discountIn", { cur })}>
              <input
                type="number"
                inputMode="decimal"
                min="0"
                step="0.01"
                className={cn(fieldClass, "h-9")}
                value={block.discount ?? ""}
                onChange={(e) => onChange({ discount: toAmountInput(e.target.value) }, { typing: true })}
              />
            </Field>
          </div>
          <p className="text-[12px] text-ink-3">{t("editor.pricing.optionalHint")}</p>
        </SettingsBar>
      ) : null}
    </>
  );
}
