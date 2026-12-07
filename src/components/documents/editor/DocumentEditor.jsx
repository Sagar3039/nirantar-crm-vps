/**
 * DocumentEditor: the block editor for document templates and documents (Documents & Contracts).
 *
 *   <DocumentEditor
 *     value={{ name, kind, blocks, roles }}   // see documentModel.js; extra keys (recipients, …) are passed through
 *     onChange={(next) => setDraft(next)}      // controlled: every change sends the whole next value; the parent saves
 *     readOnly={false}
 *     accountId={accountId}                    // sub-account: Media Storage + Payments products
 *     currency="USD"                           // new pricing tables use it
 *     products={[…]}                           // optional preloaded Payments products (else loaded on first use)
 *     mediaPicker={async ({ accept }) => ({ url, name?, alt? } | null)}  // optional; replaces the built-in Media
 *   />                                          // Storage dialog. false hides media picking (image links still work)
 *
 * Paper-white canvas of blocks in the dark app chrome, a side panel (name, kind, roles, fields per role, checks) that
 * collapses into a drawer under 1024px, a Preview toggle (render/DocumentView in "preview" mode), and undo / redo
 * (buttons, Ctrl/Cmd+Z, Ctrl/Cmd+Y, Ctrl/Cmd+Shift+Z; text boxes keep their own undo while focused). Give the editor
 * a height (e.g. h-[calc(100dvh-140px)]) so the canvas and side panel scroll on their own; remount it (key) to start a
 * fresh undo history for another document.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { PanelRight, Redo2, Undo2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import MediaPicker from "@/components/marketing/MediaPicker";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { t as tr } from "@/i18n";
import DocumentView from "../render/DocumentView";
import { fieldsOf } from "../documentModel";
import {
  addRole, altFromFileName, blockTypeLabel, duplicateBlock, insertFromMenu, isBlockEmpty, moveBlock, moveBlockBy,
  normalizeEditorValue, removeBlock, removeRole, updateBlock, updateRole, validationHints,
} from "./editorModel";
import { useEditorHistory } from "./useEditorHistory";
import { ToolButton } from "./editorUi";
import BlockCanvas from "./BlockCanvas";
import SidePanel from "./SidePanel";
import "./documentEditor.css";

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || "");
const MOD = IS_MAC ? "⌘" : "Ctrl+";

/** Typing targets keep the browser's own undo (and Quill's) for Ctrl/Cmd+Z. */
function isTextEntry(el) {
  if (!el || typeof el.closest !== "function") return false;
  if (el.closest("[contenteditable='true'], [contenteditable='']")) return true;
  if (el.tagName === "TEXTAREA") return true;
  if (el.tagName === "INPUT") return !["checkbox", "radio", "button", "submit", "reset", "color", "range", "file"].includes(String(el.type || "").toLowerCase());
  return false;
}

export default function DocumentEditor({ value, onChange, readOnly = false, accountId, currency = "USD", products, mediaPicker }) {
  const { t } = useTranslation("documents");
  const doc = useMemo(() => normalizeEditorValue(value), [value]);
  const { update, undo, redo, canUndo, canRedo, latest } = useEditorHistory(value, onChange);
  const [mode, setMode] = useState("edit");
  const [selectedId, setSelectedId] = useState(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [mediaFor, setMediaFor] = useState(null);
  const [announcement, setAnnouncement] = useState({ text: "", n: 0 });
  const [focusTick, setFocusTick] = useState(0);
  const rootRef = useRef(null);
  const panelBtnRef = useRef(null);
  const panelCloseRef = useRef(null);
  const pendingFocus = useRef(null);
  const panelId = `doc-panel-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;

  const hints = useMemo(() => validationHints(doc), [doc]);
  const warnCount = hints.filter((h) => h.tone === "warn").length;
  const fieldCount = useMemo(() => fieldsOf(doc.blocks).length, [doc.blocks]);
  const selected = !readOnly && doc.blocks.some((b) => b.id === selectedId) ? selectedId : null;

  const builtInMedia = !readOnly && typeof mediaPicker !== "function" && mediaPicker !== false && Boolean(accountId);
  const canPickMedia = !readOnly && (typeof mediaPicker === "function" || builtInMedia);

  const announce = useCallback((text) => setAnnouncement((a) => ({ text, n: a.n + 1 })), []);
  /** Focus something in a block after the next render. target: "content" | "up" | "down" | "duplicate" | "block" | "start" */
  const requestFocus = useCallback((id, target) => {
    pendingFocus.current = { id, target };
    setFocusTick((n) => n + 1);
  }, []);

  useEffect(() => {
    const req = pendingFocus.current;
    if (!req) return;
    pendingFocus.current = null;
    window.setTimeout(() => {
      const root = rootRef.current;
      if (!root) return;
      if (req.target === "start") { root.querySelector("[data-empty-doc] button")?.focus(); return; }
      const el = req.id ? root.querySelector(`[data-block-id="${req.id.replace(/["\\]/g, "")}"]`) : null;
      if (!el) return;
      let target = null;
      if (req.target === "content") {
        target = el.querySelector("[data-block-content] [contenteditable='true'], [data-block-content] textarea, [data-block-content] input:not([type='checkbox'])");
      } else if (req.target === "up" || req.target === "down") {
        const other = req.target === "up" ? "down" : "up";
        target = el.querySelector(`[data-action="${req.target}"]:not(:disabled)`) || el.querySelector(`[data-action="${other}"]:not(:disabled)`);
      } else if (req.target === "duplicate") {
        target = el.querySelector('[data-action="duplicate"]');
      }
      (target || el).focus({ preventScroll: true });
      el.scrollIntoView({ block: "nearest" });
    }, 0);
  }, [focusTick]);

  /* ---------------------------------------------------------------- changes */

  const setBlocks = useCallback((fn, opts) => update((v) => {
    const current = normalizeEditorValue(v).blocks;
    const blocks = fn(current);
    return blocks === current ? v : { ...v, blocks };
  }, opts), [update]);

  const changeBlock = useCallback((id, patch, { typing = false } = {}) => {
    setBlocks((blocks) => updateBlock(blocks, id, patch), { key: typing ? `block:${id}` : null });
  }, [setBlocks]);

  const insertAt = useCallback((index, key) => {
    let created = null;
    update((v) => {
      const r = insertFromMenu(v, index, key, { currency });
      created = r.block;
      return { ...v, blocks: r.value.blocks, roles: r.value.roles };
    });
    if (!created) return;
    setSelectedId(created.id);
    requestFocus(created.id, "content");
    announce(tr("documents:editor.doc.added", { label: blockTypeLabel(created) }));
  }, [update, currency, requestFocus, announce]);

  const move = useCallback((id, delta) => {
    let to = -1;
    let total = 0;
    setBlocks((blocks) => {
      const next = moveBlockBy(blocks, id, delta);
      to = next.findIndex((b) => b.id === id);
      total = next.length;
      return next;
    });
    if (to < 0) return;
    requestFocus(id, delta < 0 ? "up" : "down");
    announce(tr("documents:editor.doc.moved", { n: to + 1, total }));
  }, [setBlocks, requestFocus, announce]);

  const moveTo = useCallback((from, to) => { setBlocks((blocks) => moveBlock(blocks, from, to)); }, [setBlocks]);

  const duplicate = useCallback((id) => {
    let copy = null;
    setBlocks((blocks) => {
      const next = duplicateBlock(blocks, id);
      if (next !== blocks) copy = next[next.findIndex((b) => b.id === id) + 1];
      return next;
    });
    if (!copy) return;
    setSelectedId(copy.id);
    requestFocus(copy.id, "duplicate");
    announce(tr("documents:editor.doc.duplicated", { label: blockTypeLabel(copy) }));
  }, [setBlocks, requestFocus, announce]);

  const remove = useCallback(async (id) => {
    const blocks = normalizeEditorValue(latest.current).blocks;
    const i = blocks.findIndex((b) => b.id === id);
    if (i < 0) return;
    const block = blocks[i];
    const label = blockTypeLabel(block);
    if (!isBlockEmpty(block)) {
      const ok = await confirmAction({
        title: tr("documents:editor.doc.deleteTitle", { label: label.toLowerCase() }),
        description: tr("documents:editor.doc.deleteBody"),
        confirmText: tr("documents:editor.doc.deleteConfirm"),
        tone: "danger",
      });
      if (!ok) return;
    }
    const neighbour = blocks[i + 1] || blocks[i - 1] || null;
    setBlocks((list) => removeBlock(list, id));
    setSelectedId(neighbour?.id || null);
    requestFocus(neighbour?.id || null, neighbour ? "block" : "start");
    announce(tr("documents:editor.doc.deleted", { label }));
  }, [latest, setBlocks, requestFocus, announce]);

  const applyImage = useCallback((blockId, file) => {
    if (!blockId || !file?.url) return;
    setBlocks((blocks) => updateBlock(blocks, blockId, (b) => ({
      ...b,
      url: file.url,
      alt: String(b.alt || "").trim() ? b.alt : String(file.alt || "").trim() || altFromFileName(file.name),
    })));
  }, [setBlocks]);

  const pickImage = useCallback(async (blockId) => {
    if (typeof mediaPicker === "function") {
      try {
        applyImage(blockId, await mediaPicker({ accept: "image" }));
      } catch (err) {
        toast.error(err?.message || tr("documents:editor.doc.mediaFailed"));
      }
      return;
    }
    if (builtInMedia) setMediaFor(blockId);
  }, [mediaPicker, builtInMedia, applyImage]);

  const patchDoc = useCallback((patch, key = null) => { update((v) => ({ ...v, ...patch }), { key }); }, [update]);

  const addRoleNow = useCallback(() => {
    let added = null;
    update((v) => {
      const roles = addRole(normalizeEditorValue(v).roles);
      added = roles[roles.length - 1];
      return { ...v, roles };
    });
    if (added) announce(tr("documents:editor.doc.roleAdded", { label: added.label }));
  }, [update, announce]);

  const updateRoleNow = useCallback((id, patch, key = null) => {
    update((v) => ({ ...v, roles: updateRole(normalizeEditorValue(v).roles, id, patch) }), { key });
  }, [update]);

  const removeRoleNow = useCallback((id, reassignTo) => {
    let result = null;
    update((v) => {
      result = removeRole(v, id, { reassignTo });
      return result.ok ? { ...v, blocks: result.value.blocks, roles: result.value.roles } : v;
    });
    if (result?.ok) announce(result.count ? tr("documents:editor.doc.roleRemovedMoved") : tr("documents:editor.doc.roleRemoved"));
    else if (result?.error === "has_fields") toast.error(tr("documents:editor.doc.roleHasFields"));
  }, [update, announce]);

  const jumpTo = useCallback((blockId) => {
    setMode("edit");
    setPanelOpen(false);
    if (!readOnly) setSelectedId(blockId);
    requestFocus(blockId, "block");
  }, [readOnly, requestFocus]);

  const doUndo = useCallback(() => { if (undo()) announce(tr("documents:editor.doc.undone")); }, [undo, announce]);
  const doRedo = useCallback(() => { if (redo()) announce(tr("documents:editor.doc.redone")); }, [redo, announce]);

  /* ---------------------------------------------------------------- keyboard */

  useEffect(() => {
    if (readOnly) return undefined;
    const onKey = (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.defaultPrevented) return;
      const k = String(e.key || "").toLowerCase();
      const wantsUndo = k === "z" && !e.shiftKey;
      const wantsRedo = k === "y" || (k === "z" && e.shiftKey);
      if (!wantsUndo && !wantsRedo) return;
      const root = rootRef.current;
      const t = e.target;
      if (!root || !(t === document.body || root.contains(t)) || isTextEntry(t)) return;
      e.preventDefault();
      if (wantsUndo) doUndo(); else doRedo();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [readOnly, doUndo, doRedo]);

  useEffect(() => {
    if (!panelOpen) return undefined;
    panelCloseRef.current?.focus(); // the drawer (under 1024px) takes focus; Escape or Close hands it back
    const onKey = (e) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      // A dialog or popover open on top takes this Escape for itself.
      if (document.querySelector("[role='dialog'], [role='alertdialog'], [data-radix-popper-content-wrapper]")) return;
      setPanelOpen(false);
      panelBtnRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [panelOpen]);

  /* ---------------------------------------------------------------- render */

  const ctx = {
    blocks: doc.blocks,
    roles: doc.roles,
    selectedId: selected,
    readOnly: Boolean(readOnly),
    currency,
    accountId,
    products,
    canPickMedia,
    onSelect: setSelectedId,
    onInsert: insertAt,
    onMove: move,
    onMoveTo: moveTo,
    onDuplicate: duplicate,
    onRemove: remove,
    onBlockChange: changeBlock,
    onPickImage: pickImage,
  };

  const closePanel = () => { setPanelOpen(false); panelBtnRef.current?.focus(); };
  const blockCount = doc.blocks.length;

  return (
    <div ref={rootRef} className="doc-editor flex h-full min-h-[600px] flex-col overflow-hidden rounded-xl border border-line bg-surface-1">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        <Segmented
          aria-label={t("editor.doc.view")}
          items={[{ key: "edit", label: readOnly ? t("editor.doc.document") : t("editor.doc.edit") }, { key: "preview", label: t("editor.doc.preview") }]}
          value={mode}
          onChange={setMode}
        />
        {readOnly ? (
          <span className="rounded-full border border-line-2 px-2 py-0.5 text-[11.5px] font-medium text-ink-3">{t("editor.doc.readOnly")}</span>
        ) : (
          <div role="group" aria-label={t("editor.doc.undoRedo")} className="flex items-center gap-0.5">
            <ToolButton className="h-8 w-8" aria-label={t("editor.doc.undo")} title={t("editor.doc.undoKey", { key: `${MOD}Z` })} aria-keyshortcuts="Control+Z Meta+Z" disabled={!canUndo} onClick={doUndo}>
              <Undo2 aria-hidden="true" />
            </ToolButton>
            <ToolButton className="h-8 w-8" aria-label={t("editor.doc.redo")} title={t("editor.doc.redoKey", { key: IS_MAC ? "⇧⌘Z" : "Ctrl+Y" })} aria-keyshortcuts="Control+Y Control+Shift+Z Meta+Shift+Z" disabled={!canRedo} onClick={doRedo}>
              <Redo2 aria-hidden="true" />
            </ToolButton>
          </div>
        )}
        <p className="hidden text-[12px] tabular-nums text-ink-3 sm:block">
          {t("editor.doc.blocks", { count: blockCount })} · {t("editor.doc.fields", { count: fieldCount })}
        </p>
        <div className="ml-auto flex items-center gap-2">
          <Button
            ref={panelBtnRef}
            type="button"
            variant="outline"
            size="sm"
            className="lg:hidden"
            aria-expanded={panelOpen}
            aria-controls={panelId}
            onClick={() => setPanelOpen((o) => !o)}
          >
            <PanelRight aria-hidden="true" /> {t("editor.doc.details")}
            {!readOnly && warnCount ? (
              <span className="rounded-full bg-amber-500/20 px-1.5 text-[11px] tabular-nums text-amber-300">
                {warnCount}<span className="sr-only"> {t("editor.doc.checks", { count: warnCount })}</span>
              </span>
            ) : null}
          </Button>
        </div>
      </div>

      <div className="relative flex min-h-0 flex-1">
        <div
          className="min-w-0 flex-1 overflow-y-auto bg-canvas px-3 py-6 sm:px-6 sm:py-10"
          onMouseDown={(e) => { if (e.target === e.currentTarget || e.target?.hasAttribute?.("data-canvas-bg")) setSelectedId(null); }}
        >
          {mode === "preview" ? (
            <DocumentView doc={doc} mode="preview" currency={currency} />
          ) : (
            <div
              data-canvas-bg=""
              className="doc-paper mx-auto w-full max-w-[816px] rounded-md bg-white px-5 py-10 text-[15px] text-zinc-800 shadow-[0_1px_2px_rgba(0,0,0,0.25),0_18px_48px_-16px_var(--shade-55)] [color-scheme:light] sm:px-12 sm:py-14 lg:px-16"
            >
              <BlockCanvas ctx={ctx} />
            </div>
          )}
        </div>

        {panelOpen ? <div aria-hidden="true" className="fixed inset-0 z-40 bg-black/50 lg:hidden" onClick={() => setPanelOpen(false)} /> : null}
        <aside
          id={panelId}
          aria-label={t("editor.doc.detailsLabel")}
          className={cn(
            "w-[320px] shrink-0 overflow-y-auto border-l border-line bg-surface-1 lg:static lg:z-auto lg:block lg:w-[320px] lg:shadow-none",
            panelOpen ? "fixed inset-y-0 right-0 z-50 block w-[min(360px,92vw)] shadow-2xl" : "hidden"
          )}
        >
          <div className="flex items-center justify-between border-b border-line px-4 py-2.5 lg:hidden">
            <p className="text-[13.5px] font-semibold text-ink">{t("editor.doc.details")}</p>
            <ToolButton ref={panelCloseRef} aria-label={t("editor.doc.closeDetails")} onClick={closePanel}><X aria-hidden="true" /></ToolButton>
          </div>
          <SidePanel
            doc={doc}
            readOnly={Boolean(readOnly)}
            hints={hints}
            onPatch={patchDoc}
            onAddRole={addRoleNow}
            onUpdateRole={updateRoleNow}
            onRemoveRole={removeRoleNow}
            onJump={jumpTo}
          />
        </aside>
      </div>

      <div aria-live="polite" className="sr-only">
        <span key={announcement.n}>{announcement.text}</span>
      </div>

      {builtInMedia ? (
        <MediaPicker
          open={Boolean(mediaFor)}
          onOpenChange={(o) => { if (!o) setMediaFor(null); }}
          accountId={accountId}
          accept="image"
          onSelect={(file) => applyImage(mediaFor, file)}
        />
      ) : null}
    </div>
  );
}
