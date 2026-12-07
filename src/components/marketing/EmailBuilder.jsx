/**
 * Block-based email builder: heading, text, image, button, divider, two columns, social links, footer.
 *
 *   <EmailBuilder accountId value={{ blocks, design }} onChange={({ blocks, design, html }) => …} />
 *
 * The parent stores `content_blocks` + `design` and the generated `html` (see emailBlocks.renderBlocksToHtml).
 * Images come from Media Storage through the MediaPicker, or a pasted https:// URL.
 */
import AiAssistMenu from "@/components/ai/AiAssistMenu";
import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Copy, Image as ImageIcon, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field, NativeSelect, fieldClass } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import MediaPicker from "@/components/marketing/MediaPicker";
import {
  BLOCK_TYPES, SOCIAL_NETWORKS, DEFAULT_DESIGN, createBlock, duplicateBlock, moveBlock, renderBlocksToHtml,
} from "./emailBlocks";
import { useTranslation } from "@/i18n/react";

const inputCls = cn(fieldClass, "h-9");
const areaCls = cn(fieldClass, "py-2 min-h-[88px]");

function AlignSelect({ value, onChange, label }) {
  const { t } = useTranslation("marketing");
  return (
    <Field label={label || t("builder.align.label")}>
      <NativeSelect value={value || "left"} onChange={(e) => onChange(e.target.value)}>
        <option value="left">{t("builder.align.left")}</option>
        <option value="center">{t("builder.align.center")}</option>
        <option value="right">{t("builder.align.right")}</option>
      </NativeSelect>
    </Field>
  );
}

function ImageFields({ value, onChange, onPick }) {
  const { t } = useTranslation("marketing");
  return (
    <div className="space-y-3">
      <Field label={t("builder.image.url")} hint={t("builder.image.urlHint")}>
        <div className="flex gap-2">
          <input type="url" spellCheck={false} className={inputCls} value={value.url || ""} placeholder="https://…" onChange={(e) => onChange({ url: e.target.value })} />
          <Button type="button" variant="outline" onClick={onPick}><ImageIcon aria-hidden="true" /> {t("builder.image.media")}</Button>
        </div>
      </Field>
      <Field label={t("builder.image.alt")} hint={t("builder.image.altHint")}>
        <input type="text" className={inputCls} value={value.alt || ""} onChange={(e) => onChange({ alt: e.target.value })} />
      </Field>
      <Field label={t("builder.image.link")}>
        <input type="url" spellCheck={false} className={inputCls} value={value.link || ""} placeholder="https://…" onChange={(e) => onChange({ link: e.target.value })} />
      </Field>
    </div>
  );
}

function BlockEditor({ block, update, onPickImage, accountId }) {
  const { t } = useTranslation("marketing");
  switch (block.type) {
    case "heading":
      return (
        <div className="space-y-3">
          <Field label={t("builder.heading.text")}><input type="text" className={inputCls} value={block.text} onChange={(e) => update({ text: e.target.value })} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t("builder.heading.size")}>
              <NativeSelect value={block.level || 1} onChange={(e) => update({ level: Number(e.target.value) })}>
                <option value={1}>{t("builder.heading.large")}</option>
                <option value={2}>{t("builder.heading.medium")}</option>
                <option value={3}>{t("builder.heading.small")}</option>
              </NativeSelect>
            </Field>
            <AlignSelect value={block.align} onChange={(align) => update({ align })} />
          </div>
        </div>
      );
    case "text":
      return (
        <div className="space-y-3">
          <div className="flex justify-end"><AiAssistMenu accountId={accountId || undefined} value={block.text || ""} onChange={(v) => update({ text: v })} surface="campaigns" channel="email" label="AI" /></div>
          <Field label={t("builder.text.label")} hint={t("builder.text.hint", { firstName: "{{first_name}}" })}><textarea className={areaCls} value={block.text} onChange={(e) => update({ text: e.target.value })} /></Field>
          <AlignSelect value={block.align} onChange={(align) => update({ align })} />
        </div>
      );
    case "image":
      return (
        <div className="space-y-3">
          <ImageFields value={block} onChange={update} onPick={() => onPickImage(block.id, null)} />
          <Field label={t("builder.image.width", { width: block.width || 100 })}>
            <input type="range" min={10} max={100} step={5} value={block.width || 100} onChange={(e) => update({ width: Number(e.target.value) })} className="w-full accent-primary" />
          </Field>
        </div>
      );
    case "button":
      return (
        <div className="space-y-3">
          <Field label={t("builder.button.label")}><input type="text" className={inputCls} value={block.label} onChange={(e) => update({ label: e.target.value })} /></Field>
          <Field label={t("builder.button.link")} hint={t("builder.button.linkHint", { tag: "{{trigger_link.key}}" })}><input type="text" spellCheck={false} className={inputCls} value={block.url} onChange={(e) => update({ url: e.target.value })} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <AlignSelect value={block.align} onChange={(align) => update({ align })} />
            <Field label={t("builder.button.color")}><input type="color" className="h-9 w-full rounded-lg border border-line-2 bg-surface-1" value={block.color || DEFAULT_DESIGN.accent} onChange={(e) => update({ color: e.target.value })} /></Field>
          </div>
        </div>
      );
    case "divider":
      return <p className="text-[12.5px] text-ink-3">{t("builder.divider")}</p>;
    case "columns":
      return (
        <div className="grid gap-4 sm:grid-cols-2">
          {["left", "right"].map((side) => {
            const col = block[side] || { kind: "text", text: "" };
            const setCol = (patch) => update({ [side]: { ...col, ...patch } });
            return (
              <div key={side} className="space-y-3">
                <Field label={side === "left" ? t("builder.columns.left") : t("builder.columns.right")}>
                  <NativeSelect value={col.kind} onChange={(e) => setCol({ kind: e.target.value })}>
                    <option value="text">{t("builder.text.label")}</option>
                    <option value="image">{t("builder.columns.image")}</option>
                  </NativeSelect>
                </Field>
                {col.kind === "image"
                  ? <ImageFields value={col} onChange={setCol} onPick={() => onPickImage(block.id, side)} />
                  : <Field label={t("builder.text.label")}><textarea className={areaCls} value={col.text || ""} onChange={(e) => setCol({ text: e.target.value })} /></Field>}
              </div>
            );
          })}
        </div>
      );
    case "social":
      return (
        <div className="space-y-3">
          {(block.links || []).map((l, i) => (
            <div key={i} className="flex items-end gap-2">
              <Field label={t("builder.social.network")} className="w-36 shrink-0">
                <NativeSelect value={l.network} onChange={(e) => update({ links: block.links.map((x, j) => (j === i ? { ...x, network: e.target.value } : x)) })}>
                  {SOCIAL_NETWORKS.map((n) => <option key={n} value={n}>{n === "x" ? "X" : n.charAt(0).toUpperCase() + n.slice(1)}</option>)}
                </NativeSelect>
              </Field>
              <Field label={t("builder.social.url")} className="flex-1">
                <input type="url" spellCheck={false} className={inputCls} value={l.url} placeholder="https://…" onChange={(e) => update({ links: block.links.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)) })} />
              </Field>
              <Button type="button" variant="ghost" size="icon" aria-label={t("builder.social.remove")} onClick={() => update({ links: block.links.filter((_, j) => j !== i) })}><Trash2 aria-hidden="true" /></Button>
            </div>
          ))}
          <Button type="button" variant="outline" size="sm" onClick={() => update({ links: [...(block.links || []), { network: "website", url: "" }] })}><Plus aria-hidden="true" /> {t("builder.social.add")}</Button>
          <AlignSelect value={block.align} onChange={(align) => update({ align })} />
        </div>
      );
    case "footer":
      return (
        <div className="space-y-3">
          <Field label={t("builder.footer.text")} hint={t("builder.footer.hint")}><textarea className={areaCls} value={block.text} onChange={(e) => update({ text: e.target.value })} /></Field>
          <label className="flex items-center gap-2 text-[13px] text-ink-2">
            <input type="checkbox" checked={block.show_unsubscribe !== false} onChange={(e) => update({ show_unsubscribe: e.target.checked })} className="accent-primary" />
            {t("builder.footer.unsubscribe")}
          </label>
        </div>
      );
    default:
      return null;
  }
}

function blockSummary(b) {
  if (b.type === "heading" || b.type === "text" || b.type === "footer") return String(b.text || "").split("\n")[0].slice(0, 60);
  if (b.type === "button") return b.label;
  if (b.type === "image") return b.url ? b.alt || b.url.split("/").pop()?.split("?")[0] : "No image chosen";
  if (b.type === "social") return `${(b.links || []).filter((l) => l.url).length} links`;
  return "";
}

export default function EmailBuilder({ accountId, value, onChange }) {
  const blocks = useMemo(() => (Array.isArray(value?.blocks) ? value.blocks : []), [value?.blocks]);
  const design = useMemo(() => ({ ...DEFAULT_DESIGN, ...(value?.design || {}) }), [value?.design]);
  const { t } = useTranslation("marketing");
  const [selected, setSelected] = useState(blocks[0]?.id || null);
  const [picker, setPicker] = useState(null); // { blockId, side }
  const html = useMemo(() => renderBlocksToHtml(blocks, design), [blocks, design]);

  const emit = (nextBlocks, nextDesign = design) => onChange?.({ blocks: nextBlocks, design: nextDesign, html: renderBlocksToHtml(nextBlocks, nextDesign) });
  const updateBlock = (id, patch) => emit(blocks.map((b) => (b.id === id ? { ...b, ...patch } : b)));
  const add = (type) => {
    const b = createBlock(type);
    const idx = blocks.findIndex((x) => x.id === selected);
    const next = [...blocks];
    next.splice(idx >= 0 ? idx + 1 : next.length, 0, b);
    emit(next);
    setSelected(b.id);
  };

  const onPicked = (file) => {
    if (!picker) return;
    const b = blocks.find((x) => x.id === picker.blockId);
    if (!b) return;
    if (picker.side) updateBlock(b.id, { [picker.side]: { ...(b[picker.side] || {}), kind: "image", url: file.url, alt: b[picker.side]?.alt || file.name || "" } });
    else updateBlock(b.id, { url: file.url, alt: b.alt || file.name || "" });
    setPicker(null);
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="space-y-3">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("builder.addBlock")}>
          {BLOCK_TYPES.map((bt) => (
            <Button key={bt.type} type="button" size="sm" variant="outline" onClick={() => add(bt.type)}>
              <Plus aria-hidden="true" /> {t(`builder.blockTypes.${bt.type}`, { defaultValue: bt.label })}
            </Button>
          ))}
        </div>

        <div className="grid grid-cols-3 gap-2">
          <Field label={t("builder.design.background")}><input type="color" className="h-8 w-full rounded-lg border border-line-2 bg-surface-1" value={design.background} onChange={(e) => emit(blocks, { ...design, background: e.target.value })} /></Field>
          <Field label={t("builder.text.label")}><input type="color" className="h-8 w-full rounded-lg border border-line-2 bg-surface-1" value={design.text_color} onChange={(e) => emit(blocks, { ...design, text_color: e.target.value })} /></Field>
          <Field label={t("builder.design.accent")}><input type="color" className="h-8 w-full rounded-lg border border-line-2 bg-surface-1" value={design.accent} onChange={(e) => emit(blocks, { ...design, accent: e.target.value })} /></Field>
        </div>

        {blocks.length === 0 ? (
          <p className="rounded-xl border border-dashed border-line-2 p-6 text-center text-[13px] text-ink-3">{t("builder.empty")}</p>
        ) : (
          <ol className="space-y-2">
            {blocks.map((b, i) => {
              const open = b.id === selected;
              const label = t(`builder.blockTypes.${b.type}`, { defaultValue: BLOCK_TYPES.find((bt) => bt.type === b.type)?.label || b.type });
              return (
                <li key={b.id} className={cn("rounded-xl border bg-surface-1", open ? "border-line-2" : "border-line")}>
                  <div className="flex items-center gap-1 px-3 py-2">
                    <button type="button" onClick={() => setSelected(open ? null : b.id)} aria-expanded={open} className="flex min-w-0 flex-1 items-baseline gap-2 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50">
                      <span className="text-[13px] font-medium text-ink">{label}</span>
                      <span className="truncate text-[12px] text-ink-3">{blockSummary(b)}</span>
                    </button>
                    <Button type="button" variant="ghost" size="icon" className="h-7 w-7" aria-label={t("builder.moveUp", { label })} disabled={i === 0} onClick={() => emit(moveBlock(blocks, i, -1))}><ArrowUp aria-hidden="true" /></Button>
                    <Button type="button" variant="ghost" size="icon" className="h-7 w-7" aria-label={t("builder.moveDown", { label })} disabled={i === blocks.length - 1} onClick={() => emit(moveBlock(blocks, i, 1))}><ArrowDown aria-hidden="true" /></Button>
                    <Button type="button" variant="ghost" size="icon" className="h-7 w-7" aria-label={t("builder.duplicate", { label })} onClick={() => { const copy = duplicateBlock(b); const next = [...blocks]; next.splice(i + 1, 0, copy); emit(next); setSelected(copy.id); }}><Copy aria-hidden="true" /></Button>
                    <Button type="button" variant="ghost" size="icon" className="h-7 w-7 hover:text-red-300" aria-label={t("builder.delete", { label })} onClick={() => emit(blocks.filter((x) => x.id !== b.id))}><Trash2 aria-hidden="true" /></Button>
                  </div>
                  {open ? (
                    <div className="border-t border-line px-3 py-3">
                      <BlockEditor accountId={accountId} block={b} update={(patch) => updateBlock(b.id, patch)} onPickImage={(blockId, side) => setPicker({ blockId, side })} />
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ol>
        )}
      </div>

      <div className="min-w-0">
        <p className="eyebrow mb-2">{t("templates.preview")}</p>
        <iframe title={t("builder.previewFrame")} sandbox="" srcDoc={html} className="h-[520px] w-full rounded-xl border border-line bg-white" />
      </div>

      <MediaPicker open={Boolean(picker)} onOpenChange={(o) => { if (!o) setPicker(null); }} accountId={accountId} accept="image" onSelect={onPicked} />
    </div>
  );
}
