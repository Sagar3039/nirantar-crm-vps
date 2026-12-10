/** Contacts > Smart Lists > Settings: the list Contacts opens on, the row style and the row height (saved on this device). */
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Section } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { DEFAULT_LIST_PREFS, ROW_HEIGHTS, ROW_STYLES } from "@/lib/contactListPrefs";

const LINE_GAP = { compact: "gap-1", comfortable: "gap-2", spacious: "gap-3" };

function Choice({ name, value, checked, onChange, label, children }) {
  return (
    <label className={cn("w-36 cursor-pointer rounded-xl border p-3 transition-colors focus-within:ring-2 focus-within:ring-primary/30", checked ? "border-primary bg-primary/[0.06]" : "border-line hover:border-line-2")}>
      <span aria-hidden="true" className="mb-2 flex h-12 flex-col justify-center">{children}</span>
      <span className="flex items-center justify-between text-[13px] text-ink">
        {label}
        <input type="radio" name={name} value={value} checked={checked} onChange={() => onChange(value)} className="h-3.5 w-3.5 accent-primary" />
      </span>
    </label>
  );
}

/** prefs: { open, rowStyle, rowHeight }; defaultList: list name | null; lists: [{ name, label }]. */
export default function SmartListSettings({ prefs, defaultList, lists, onApply }) {
  const { t } = useTranslation("contacts");
  const initial = { ...prefs, defaultList: defaultList || "All" };
  const [form, setForm] = useState(initial);
  useEffect(() => { setForm({ ...prefs, defaultList: defaultList || "All" }); }, [prefs, defaultList]);
  const changed = Object.keys(initial).some((k) => initial[k] !== form[k]);
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  return (
    <Section title={t("smartLists.settings.title")} description={t("smartLists.settings.description")}>
      <div className="space-y-6 p-5">
        <fieldset className="space-y-2">
          <legend className="mb-2 text-[13px] font-semibold text-ink">{t("smartLists.settings.open_on")}</legend>
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-[13px] text-ink-2">
              <input type="radio" name="open-list" checked={form.open === "chosen"} onChange={() => set({ open: "chosen" })} className="h-3.5 w-3.5 accent-primary" />
              {t("smartLists.settings.open_chosen")}
            </label>
            <select
              aria-label={t("smartLists.settings.open_chosen")}
              disabled={form.open !== "chosen"}
              value={form.defaultList}
              onChange={(e) => set({ defaultList: e.target.value })}
              className="h-8 rounded-lg border border-line-2 bg-surface-1 px-2 text-[13px] text-ink disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25"
            >
              {lists.map((l) => <option key={l.name} value={l.name}>{l.label}</option>)}
            </select>
          </div>
          <label className="flex items-center gap-2 text-[13px] text-ink-2">
            <input type="radio" name="open-list" checked={form.open === "last"} onChange={() => set({ open: "last" })} className="h-3.5 w-3.5 accent-primary" />
            {t("smartLists.settings.open_last")}
          </label>
        </fieldset>
        <fieldset>
          <legend className="mb-2 text-[13px] font-semibold text-ink">{t("smartLists.settings.row_style")}</legend>
          <div className="flex flex-wrap gap-3">
            {ROW_STYLES.map((s) => (
              <Choice key={s} name="row-style" value={s} checked={form.rowStyle === s} onChange={(rowStyle) => set({ rowStyle })} label={t(`smartLists.settings.styles.${s}`)}>
                {[0, 1, 2].map((i) => <span key={i} className={cn("h-3.5 border-b border-line", s === "striped" && i % 2 === 1 && "bg-surface-4")} />)}
              </Choice>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend className="mb-2 text-[13px] font-semibold text-ink">{t("smartLists.settings.row_height")}</legend>
          <div className="flex flex-wrap gap-3">
            {ROW_HEIGHTS.map((h) => (
              <Choice key={h} name="row-height" value={h} checked={form.rowHeight === h} onChange={(rowHeight) => set({ rowHeight })} label={t(`smartLists.settings.heights.${h}`)}>
                <span className={cn("flex flex-col", LINE_GAP[h])}>{[0, 1, 2].map((i) => <span key={i} className="h-1 rounded bg-surface-4" />)}</span>
              </Choice>
            ))}
          </div>
        </fieldset>
        <div className="flex justify-end gap-2 border-t border-line pt-4">
          <Button type="button" variant="outline" size="sm" onClick={() => onApply({ ...DEFAULT_LIST_PREFS, defaultList: "All" })}>{t("smartLists.settings.reset")}</Button>
          <Button type="button" size="sm" disabled={!changed} onClick={() => onApply(form)}>{t("smartLists.settings.apply")}</Button>
        </div>
      </div>
    </Section>
  );
}
