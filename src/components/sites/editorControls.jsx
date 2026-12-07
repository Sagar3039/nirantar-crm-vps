/**
 * Inspector controls shared by the form builder and the site editor (signed-in app, dark UI).
 */
import { useRef, useState } from "react";
import { ArrowDown, ArrowUp, ImageUp, Images, Loader2, Plus, Trash2, X } from "lucide-react";
import MediaPicker from "@/components/marketing/MediaPicker";
import { toast } from "sonner";
import { uploadFile } from "@/lib/storageUpload";
import { Button } from "@/components/ui/button";
import { Field, NativeSelect, fieldClass } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { t as tr } from "@/i18n";

export const inputCls = cn(fieldClass, "h-9");
export const areaCls = cn(fieldClass, "py-2 leading-5 resize-y");

export function TextInput({ value, onChange, ...props }) {
  return <input type="text" className={inputCls} value={value ?? ""} onChange={(e) => onChange(e.target.value)} {...props} />;
}

export function TextArea({ value, onChange, rows = 3, ...props }) {
  return <textarea className={areaCls} rows={rows} value={value ?? ""} onChange={(e) => onChange(e.target.value)} {...props} />;
}

export function Toggle({ id, checked, onChange, label }) {
  return (
    <label htmlFor={id} className="flex cursor-pointer items-center gap-2.5 text-[13px] text-ink-2">
      <input id={id} type="checkbox" checked={Boolean(checked)} onChange={(e) => onChange(e.target.checked)} className="h-4 w-4 accent-[#2563eb]" />
      {label}
    </label>
  );
}

/** Colour swatch + hex input. Empty value = "use the theme colour" when allowEmpty. */
export function ColorInput({ id, value, onChange, allowEmpty = false, placeholder = "#2563eb" }) {
  const { t } = useTranslation("sites");
  const valid = /^#[0-9a-fA-F]{6}$/.test(value || "");
  return (
    <div className="flex items-center gap-2">
      <input
        type="color"
        aria-label={t("controls.color.pick")}
        value={valid ? value : "#ffffff"}
        onChange={(e) => onChange(e.target.value)}
        className="h-9 w-10 shrink-0 cursor-pointer rounded-lg border border-line-2 bg-surface-1 p-1"
      />
      <input
        id={id}
        type="text"
        spellCheck={false}
        autoComplete="off"
        className={cn(inputCls, "font-mono text-[12.5px]")}
        value={value || ""}
        placeholder={allowEmpty ? t("controls.color.theme_default") : placeholder}
        onChange={(e) => onChange(e.target.value.trim())}
      />
      {allowEmpty && value ? (
        <Button type="button" variant="ghost" size="icon" className="h-8 w-8 shrink-0" aria-label={t("controls.color.use_theme")} onClick={() => onChange("")}>
          <X aria-hidden="true" />
        </Button>
      ) : null}
    </div>
  );
}

/**
 * Image URL with an upload button (Firebase Storage under accounts/{accountId}/sites/...) and "Media", which opens the
 * account's Media Storage library (same browser, search and imports as the Media Storage page).
 */
export function ImageInput({ id, value, onChange, accountId, folder = "general" }) {
  const { t } = useTranslation("sites");
  const fileRef = useRef(null);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const upload = async (file) => {
    if (!file) return;
    if (!file.type.startsWith("image/")) return toast.error(t("controls.image.wrong_type"));
    if (file.size > 5 * 1024 * 1024) return toast.error(t("controls.image.too_large"));
    setBusy(true);
    try {
      // Firebase Storage, or the VPS file store for a sub-account on the VPS (src/lib/storageUpload.js).
      const safe = file.name.toLowerCase().replace(/[^a-z0-9.]+/g, "-").slice(-60);
      const { url } = await uploadFile(`accounts/${accountId}/sites/${folder}/${Date.now()}-${safe}`, file, { contentType: file.type, cacheControl: "public, max-age=31536000" });
      onChange(url);
      toast.success(t("controls.image.uploaded"));
    } catch (err) {
      console.error(err);
      toast.error(err?.code === "storage/unauthorized" ? t("controls.image.no_permission") : t("controls.image.upload_failed"));
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <input id={id} type="url" spellCheck={false} autoComplete="off" className={inputCls} placeholder="https://…" value={value || ""} onChange={(e) => onChange(e.target.value.trim())} />
        {accountId ? (
          <Button type="button" variant="outline" size="sm" className="h-9 shrink-0" onClick={() => setPicking(true)}>
            <Images aria-hidden="true" />
            {t("controls.image.media")}
          </Button>
        ) : null}
        <Button type="button" variant="outline" size="sm" className="h-9 shrink-0" disabled={busy} onClick={() => fileRef.current?.click()}>
          {busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : <ImageUp aria-hidden="true" />}
          {busy ? t("controls.image.uploading") : t("controls.image.upload")}
        </Button>
        <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => upload(e.target.files?.[0])} />
      </div>
      {value ? <img src={value} alt="" className="max-h-28 rounded-lg border border-line object-cover" /> : null}
      {picking ? <MediaPicker open={picking} onOpenChange={setPicking} accountId={accountId} accept="image" onSelect={(f) => onChange(f.url)} /> : null}
    </div>
  );
}

/** Button/link target: none, next funnel step, a specific page, or a URL. */
export function LinkInput({ id, value, onChange, pages = [] }) {
  const { t } = useTranslation("sites");
  const v = String(value || "");
  const mode = !v ? "none" : v === "next" ? "next" : v.startsWith("step:") ? "step" : "url";
  return (
    <div className="space-y-2">
      <NativeSelect
        id={id}
        value={mode}
        onChange={(e) => {
          const m = e.target.value;
          onChange(m === "none" ? "" : m === "next" ? "next" : m === "step" ? `step:${pages[0]?.slug || ""}` : "https://");
        }}
      >
        <option value="none">{t("controls.link.none")}</option>
        <option value="next">{t("controls.link.next")}</option>
        {pages.length ? <option value="step">{t("controls.link.page")}</option> : null}
        <option value="url">{t("controls.link.url")}</option>
      </NativeSelect>
      {mode === "step" ? (
        <NativeSelect aria-label={t("controls.link.page_label")} value={v.slice(5)} onChange={(e) => onChange(`step:${e.target.value}`)}>
          {pages.map((p) => <option key={p.id} value={p.slug}>{p.name}</option>)}
        </NativeSelect>
      ) : null}
      {mode === "url" ? (
        <input type="text" aria-label={t("controls.link.address")} spellCheck={false} autoComplete="off" className={inputCls} value={v} placeholder={t("controls.link.address_placeholder")} onChange={(e) => onChange(e.target.value.trim())} />
      ) : null}
    </div>
  );
}

/** Repeatable list (features, plans, FAQ items…). */
export function ItemsInput({ items = [], onChange, itemFields, itemLabel, newItem, renderField }) {
  const { t } = useTranslation("sites");
  const update = (i, patch) => onChange(items.map((it, j) => (j === i ? { ...it, ...patch } : it)));
  const move = (i, d) => {
    const n = [...items];
    const [x] = n.splice(i, 1);
    n.splice(i + d, 0, x);
    onChange(n);
  };
  return (
    <div className="space-y-2">
      {items.map((it, i) => (
        <div key={i} className="rounded-lg border border-line bg-surface-2 p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[12px] font-medium text-ink-3">{t("controls.items.title", { item: itemLabel, n: i + 1 })}</span>
            <span className="flex items-center gap-0.5">
              <Button type="button" variant="ghost" size="icon" className="h-7 w-7" aria-label={t("controls.items.move_up", { item: itemLabel, n: i + 1 })} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp aria-hidden="true" /></Button>
              <Button type="button" variant="ghost" size="icon" className="h-7 w-7" aria-label={t("controls.items.move_down", { item: itemLabel, n: i + 1 })} disabled={i === items.length - 1} onClick={() => move(i, 1)}><ArrowDown aria-hidden="true" /></Button>
              <Button type="button" variant="ghost" size="icon" className="h-7 w-7 hover:text-red-300" aria-label={t("controls.items.remove", { item: itemLabel, n: i + 1 })} onClick={() => onChange(items.filter((_, j) => j !== i))}><Trash2 aria-hidden="true" /></Button>
            </span>
          </div>
          <div className="space-y-2.5">
            {itemFields.map((f) => (
              <Field key={f.key} label={f.label}>
                {renderField(f, it[f.key], (val) => update(i, { [f.key]: val }))}
              </Field>
            ))}
          </div>
        </div>
      ))}
      {items.length < 24 ? (
        <Button type="button" variant="outline" size="sm" onClick={() => onChange([...items, JSON.parse(JSON.stringify(newItem || {}))])}>
          <Plus aria-hidden="true" />
          {t("controls.items.add", { item: itemLabel })}
        </Button>
      ) : null}
    </div>
  );
}

/** ISO string <-> value of an <input type="datetime-local"> in the browser's time zone. */
export function isoToLocalInput(iso) {
  const d = new Date(iso || "");
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function localInputToIso(v) {
  const d = new Date(v || "");
  return Number.isNaN(d.getTime()) ? "" : d.toISOString();
}

/** Copy text with feedback. */
export async function copyText(text, what) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(what || tr("sites:controls.copy.copied"));
  } catch {
    toast.error(tr("sites:controls.copy.failed"));
  }
}
