import { useEffect, useRef, useState } from "react";
import {
  AlignCenter, AlignLeft, AlignRight, Bold, ImagePlus, Italic, Link2, List, ListOrdered, Palette, RemoveFormatting,
  Strikethrough, Type, Underline, Upload,
} from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import MediaPicker from "@/components/marketing/MediaPicker";
import MergeFieldPicker from "@/components/bulk/MergeFieldPicker";
import { uploadConversationAttachment } from "@/lib/conversationMessaging";
import { absoluteUrl, linkHref, textToHtml, FONT_SIZES, TEXT_COLORS } from "@/lib/emailComposerModel";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";

/** The text a person sees in the box (innerText; textContent where the browser has no layout). */
const visibleText = (el) => el.innerText || el.textContent || "";

/**
 * The Conversations email body as rich text (GoHighLevel's "Formatting options"): bold, italic, underline,
 * strikethrough, lists, alignment, font size, colour, links, images (upload or Media Storage), merge fields and
 * clear formatting. A contentEditable box; the HTML is only a suggestion to the server, which rewrites it to a safe
 * subset (server/src/email/composerHtml.js) and makes the plain-text alternative.
 *
 * Props: value (plain text, the composer's message), html, onChange({ html, text }), accountId, contactId, disabled,
 * placeholder, minHeight, preview (merge preview context), editorRef (the editable element, for focus).
 * When `value` changes from outside (AI rewrite, snippet, Clear) and no longer matches the box, the box shows it.
 */
export default function EmailRichEditor({
  value = "", html = "", onChange, accountId, contactId, disabled = false, placeholder = "", minHeight = 96, preview = null, editorRef: outerRef = null,
}) {
  const { t } = useTranslation("conversations");
  const ref = useRef(null);
  const lastText = useRef(null);
  const savedRange = useRef(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState("");
  const [linkError, setLinkError] = useState("");
  const [mediaOpen, setMediaOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [empty, setEmpty] = useState(!value);
  const fileRef = useRef(null);

  const setRefs = (el) => {
    ref.current = el;
    if (outerRef) outerRef.current = el;
  };

  // outside changes of the text (AI assist, a snippet, Clear) replace the box's content
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (lastText.current === null) {
      // the rich text kept from before (switching channels and back) only while it still holds this text
      el.innerHTML = html || "";
      if (!html || visibleText(el).replace(/\u00a0/g, " ").trim() !== String(value || "").trim()) el.innerHTML = textToHtml(value);
      lastText.current = value;
      setEmpty(!value);
      return;
    }
    if (value !== lastText.current) {
      el.innerHTML = textToHtml(value);
      lastText.current = value;
      setEmpty(!value);
      onChange?.({ html: el.innerHTML, text: value });
    }
  }, [value]); // only the text coming in from outside matters here

  const emit = () => {
    const el = ref.current;
    if (!el) return;
    const text = visibleText(el).replace(/\u00a0/g, " ").replace(/\n{3,}/g, "\n\n").replace(/\n$/, "");
    const hasImage = Boolean(el.querySelector("img"));
    lastText.current = text;
    setEmpty(!text.trim() && !hasImage);
    onChange?.({ html: text.trim() || hasImage ? el.innerHTML : "", text });
  };

  const keepSelection = () => {
    const sel = window.getSelection?.();
    if (sel && sel.rangeCount && ref.current?.contains(sel.anchorNode)) savedRange.current = sel.getRangeAt(0).cloneRange();
  };
  const restoreSelection = () => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    const sel = window.getSelection?.();
    if (sel && savedRange.current) { sel.removeAllRanges(); sel.addRange(savedRange.current); }
  };
  const exec = (command, arg = null) => {
    if (disabled) return;
    restoreSelection();
    if (typeof document.execCommand !== "function") return;
    try { document.execCommand("styleWithCSS", false, false); } catch { /* old browsers */ }
    document.execCommand(command, false, arg);
    keepSelection();
    emit();
  };
  const insertHtml = (markup) => exec("insertHTML", markup);
  const insertText = (text) => exec("insertText", text);

  const addLink = () => {
    const href = linkHref(linkUrl);
    if (!href) { setLinkError(t("emailEditor.link_invalid")); return; }
    const sel = savedRange.current;
    if (sel && !sel.collapsed) exec("createLink", href);
    else insertHtml(`<a href="${href.replace(/"/g, "&quot;")}">${href.replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" }[c]))}</a>`);
    setLinkOpen(false);
    setLinkUrl("");
    setLinkError("");
  };
  const addImage = (url, alt = "") => {
    const src = absoluteUrl(url);
    if (!src) return;
    insertHtml(`<img src="${src.replace(/"/g, "&quot;")}" alt="${String(alt).replace(/["<>&]/g, "")}" style="max-width: 100%">`);
  };
  const upload = async (file) => {
    if (!file || !accountId) return;
    if (!String(file.type || "").startsWith("image/")) { setLinkError(""); return; }
    setBusy(true);
    try {
      const up = await uploadConversationAttachment(accountId, contactId, file);
      addImage(up.url, file.name);
    } catch (err) {
      console.warn("Image upload failed:", err?.message);
    } finally {
      setBusy(false);
    }
  };

  const btn = "grid h-7 w-7 place-items-center rounded text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink disabled:opacity-40";
  const tool = (Icon, label, onClick, extra = {}) => (
    <button type="button" className={btn} title={label} aria-label={label} disabled={disabled} onMouseDown={(e) => e.preventDefault()} onClick={onClick} {...extra}>
      <Icon aria-hidden="true" className="h-3.5 w-3.5" />
    </button>
  );

  return (
    <div className="w-full" data-email-editor>
      <div role="toolbar" aria-label={t("emailEditor.toolbar")} className="-mx-1 mb-1.5 flex flex-wrap items-center gap-0.5 border-b border-line/70 pb-1">
        {tool(Bold, t("emailEditor.bold"), () => exec("bold"))}
        {tool(Italic, t("emailEditor.italic"), () => exec("italic"))}
        {tool(Underline, t("emailEditor.underline"), () => exec("underline"))}
        {tool(Strikethrough, t("emailEditor.strike"), () => exec("strikeThrough"))}
        <span aria-hidden="true" className="mx-1 h-4 w-px bg-line" />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className={btn} title={t("emailEditor.size")} aria-label={t("emailEditor.size")} disabled={disabled} onMouseDown={keepSelection}>
              <Type aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-36" onCloseAutoFocus={(e) => e.preventDefault()}>
            {FONT_SIZES.map((s) => (
              <DropdownMenuItem key={s.id} onSelect={() => exec("fontSize", s.command)}>
                <span style={{ fontSize: s.preview }}>{t(`emailEditor.sizes.${s.id}`)}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <Popover>
          <PopoverTrigger asChild>
            <button type="button" className={btn} title={t("emailEditor.color")} aria-label={t("emailEditor.color")} disabled={disabled} onMouseDown={keepSelection}>
              <Palette aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-auto p-2" onOpenAutoFocus={(e) => e.preventDefault()} onCloseAutoFocus={(e) => e.preventDefault()}>
            <div className="grid grid-cols-6 gap-1">
              {TEXT_COLORS.map((c) => (
                <button key={c.value} type="button" title={t(`emailEditor.colors.${c.id}`)} aria-label={t(`emailEditor.colors.${c.id}`)}
                  onClick={() => exec("foreColor", c.value)} className="h-6 w-6 rounded border border-line-2" style={{ background: c.value }} />
              ))}
            </div>
          </PopoverContent>
        </Popover>
        <span aria-hidden="true" className="mx-1 h-4 w-px bg-line" />
        {tool(List, t("emailEditor.bullets"), () => exec("insertUnorderedList"))}
        {tool(ListOrdered, t("emailEditor.numbers"), () => exec("insertOrderedList"))}
        {tool(AlignLeft, t("emailEditor.align_left"), () => exec("justifyLeft"))}
        {tool(AlignCenter, t("emailEditor.align_center"), () => exec("justifyCenter"))}
        {tool(AlignRight, t("emailEditor.align_right"), () => exec("justifyRight"))}
        <span aria-hidden="true" className="mx-1 h-4 w-px bg-line" />
        <Popover open={linkOpen} onOpenChange={(o) => { setLinkOpen(o); if (!o) { setLinkError(""); } }}>
          <PopoverTrigger asChild>
            <button type="button" className={btn} title={t("emailEditor.link")} aria-label={t("emailEditor.link")} disabled={disabled} onMouseDown={keepSelection}>
              <Link2 aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-72 p-2.5" onCloseAutoFocus={(e) => e.preventDefault()}>
            <form onSubmit={(e) => { e.preventDefault(); addLink(); }} className="space-y-2">
              <label htmlFor="email-editor-link" className="block text-[12px] font-medium text-ink-2">{t("emailEditor.link_label")}</label>
              <input id="email-editor-link" value={linkUrl} onChange={(e) => { setLinkUrl(e.target.value); setLinkError(""); }} placeholder="https://"
                className="h-8 w-full rounded-md border border-line-2 bg-surface-2 px-2 text-[13px] text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25" />
              {linkError && <p role="alert" className="text-[12px] text-red-300">{linkError}</p>}
              <div className="flex justify-end">
                <button type="submit" className="h-7 rounded-md bg-primary px-3 text-[12.5px] font-medium text-white">{t("emailEditor.link_insert")}</button>
              </div>
            </form>
          </PopoverContent>
        </Popover>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className={btn} title={t("emailEditor.image")} aria-label={t("emailEditor.image")} disabled={disabled || busy || !accountId} onMouseDown={keepSelection}>
              <ImagePlus aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-52" onCloseAutoFocus={(e) => e.preventDefault()}>
            <DropdownMenuItem onSelect={() => fileRef.current?.click()}><Upload aria-hidden="true" className="mr-2 h-3.5 w-3.5" />{t("emailEditor.image_upload")}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setMediaOpen(true)}><ImagePlus aria-hidden="true" className="mr-2 h-3.5 w-3.5" />{t("emailEditor.image_media")}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/gif,image/webp" className="hidden" aria-hidden="true" tabIndex={-1}
          onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; upload(f); }} />
        <span onMouseDown={keepSelection}>
          <MergeFieldPicker accountId={accountId} onInsert={insertText} preview={preview} disabled={disabled} triggerClassName={btn} side="bottom" />
        </span>
        {tool(RemoveFormatting, t("emailEditor.clear"), () => { exec("removeFormat"); exec("unlink"); })}
      </div>
      <div className="relative">
        {empty && placeholder && (
          <p aria-hidden="true" className="pointer-events-none absolute left-0 top-0 text-[13.5px] leading-relaxed text-ink-4">{placeholder}</p>
        )}
        <div
          ref={setRefs}
          role="textbox"
          aria-multiline="true"
          aria-label={t("emailEditor.body")}
          aria-disabled={disabled || undefined}
          contentEditable={!disabled}
          suppressContentEditableWarning
          spellCheck
          onInput={emit}
          onBlur={() => { keepSelection(); emit(); }}
          onKeyUp={keepSelection}
          onMouseUp={keepSelection}
          className={cn("email-rich-body w-full overflow-y-auto break-words text-[13.5px] leading-relaxed text-ink focus-visible:outline-none [&_a]:text-primary [&_a]:underline [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:pl-5 [&_img]:max-w-full",
            disabled && "cursor-not-allowed opacity-60")}
          style={{ minHeight, maxHeight: 420 }}
        />
      </div>
      {mediaOpen && (
        <MediaPicker open={mediaOpen} onOpenChange={setMediaOpen} accountId={accountId} accept="image"
          onSelect={(picked) => { const f = Array.isArray(picked) ? picked[0] : picked; if (f?.url) addImage(f.url, f.name); setMediaOpen(false); }} />
      )}
    </div>
  );
}
