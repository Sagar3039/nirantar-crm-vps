import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Map as MapIcon, Maximize2, Minus, Plus, ScanSearch, StickyNote as StickyNoteIcon, X } from "lucide-react";
import { cn } from "@/lib/utils";
import Canvas from "./Canvas";
import Minimap from "./Minimap";
import { StepIcon } from "./ui";
import { MAX_ZOOM, MIN_ZOOM, useCanvasViewport } from "./useCanvasViewport";
import { useStepDrag } from "./useStepDrag";
import { useTranslation } from "@/i18n/react";

const NOTE_COLORS = {
  yellow: { card: "border-amber-400/40 bg-[hsl(var(--note-yellow))] text-amber-50", dot: "bg-amber-300" },
  blue: { card: "border-blue-400/40 bg-[hsl(var(--note-blue))] text-blue-50", dot: "bg-blue-300" },
  green: { card: "border-emerald-400/40 bg-[hsl(var(--note-green))] text-emerald-50", dot: "bg-emerald-300" },
  pink: { card: "border-pink-400/40 bg-[hsl(var(--note-pink))] text-pink-50", dot: "bg-pink-300" },
};

/**
 * The interactive workflow canvas: pan / zoom surface + minimap + zoom controls + drag and drop + sticky notes.
 *   drag the background to pan (or hold Space / middle button)   wheel = pan,  Ctrl/⌘ + wheel or pinch = zoom
 *   drag a step by its card to move it (also into If / Else branches)
 *   drag an action out of the "Add action" panel onto any "+" to create it right there
 *   keys:  +  zoom in   -  zoom out   0  100%   1  fit to screen
 * Sticky notes ({ id, x, y, text, color }) are drawn in workflow coordinates; x is measured from the centre line of the
 * workflow (where the trigger sits) so notes stay next to their steps when branches make the workflow wider.
 * readOnly: no adding, moving, deleting or editing.
 */
const CanvasSurface = forwardRef(function CanvasSurface({
  workflow, resetKey, onBackgroundClick, onAddAtEnd, onMoveStep, onInsertNew,
  readOnly = false, notes = [], onAddNote, onNoteChange, onNoteDelete, ...canvasProps
}, ref) {
  const { t } = useTranslation("automation");
  const vpApi = useCanvasViewport({ resetKey, onBackgroundClick });
  const { viewportRef, contentRef, view, vp, content, animate, panning, spaceHeld } = vpApi;
  const [showMap, setShowMap] = useState(true);
  const [nodes, setNodes] = useState([]);
  const [noteDrag, setNoteDrag] = useState(null); // { id, x, y } while a note is being moved
  const [focusNoteId, setFocusNoteId] = useState(null);

  const dnd = useStepDrag({
    steps: workflow.steps || [],
    getViewportEl: () => viewportRef.current,
    panBy: vpApi.panBy,
    onMove: onMoveStep,
    onInsertNew,
  });

  // where every step sits (workflow coordinates) - for the minimap and "scroll to this step"
  const measure = useCallback(() => {
    const c = contentRef.current;
    if (!c) return [];
    const base = c.getBoundingClientRect();
    const k = view.k || 1;
    return Array.from(c.querySelectorAll("[data-node-id],[data-trigger-id]")).map((el) => {
      const r = el.getBoundingClientRect();
      return { id: el.dataset.nodeId || el.dataset.triggerId, kind: el.dataset.nodeKind || "action", x: (r.left - base.left) / k, y: (r.top - base.top) / k, w: r.width / k, h: r.height / k };
    });
  }, [contentRef, view.k]);

  useLayoutEffect(() => {
    const id = requestAnimationFrame(() => setNodes(measure()));
    return () => cancelAnimationFrame(id);
    // the layout only changes when the workflow or the content size does, not while panning
  }, [workflow.steps, workflow.triggers, content.w, content.h]);

  const revealNode = useCallback((id) => {
    const n = measure().find((x) => x.id === id);
    if (n) vpApi.reveal(n);
  }, [measure, vpApi]);

  useImperativeHandle(ref, () => ({
    fit: () => vpApi.fit(),
    zoomIn: vpApi.zoomIn,
    zoomOut: vpApi.zoomOut,
    reset: vpApi.reset,
    startNewDrag: dnd.startNew,
    wasDragged: dnd.wasDragged,
    revealNode,
  }), [vpApi, dnd, revealNode]);

  // view shortcuts (editing shortcuts live in the builder)
  useEffect(() => {
    const onKey = (e) => {
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName) || e.target?.isContentEditable || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.target?.closest?.("[role=dialog],[role=alertdialog]")) return;
      if (e.key === "+" || e.key === "=") { e.preventDefault(); vpApi.zoomIn(); }
      else if (e.key === "-" || e.key === "_") { e.preventDefault(); vpApi.zoomOut(); }
      else if (e.key === "0") { e.preventDefault(); vpApi.reset(); }
      else if (e.key === "1") { e.preventDefault(); vpApi.fit(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [vpApi]);

  // focus the text of a note that was just added
  useEffect(() => {
    if (!focusNoteId) return;
    const el = contentRef.current?.querySelector(`[data-note-id="${CSS.escape(focusNoteId)}"] textarea`);
    if (el) { el.focus({ preventScroll: true }); setFocusNoteId(null); }
  }, [focusNoteId, notes, contentRef]);

  const originX = (content.w || 0) / 2;

  const addNote = () => {
    if (!onAddNote) return;
    const v = viewportRef.current;
    const r = v?.getBoundingClientRect();
    const c = r ? vpApi.toContent(r.left + r.width / 2, r.top + r.height / 3) : { x: originX, y: 80 };
    const id = onAddNote({ x: Math.round(c.x - originX - 110), y: Math.max(0, Math.round(c.y - 40)) });
    if (id) setFocusNoteId(id);
  };

  const startNoteDrag = (e, note) => {
    if (readOnly || e.button !== 0 || e.target.closest("button")) return;
    e.preventDefault();
    e.stopPropagation();
    const start = { px: e.clientX, py: e.clientY, x: Number(note.x) || 0, y: Number(note.y) || 0 };
    let last = null;
    const move = (ev) => {
      const k = vpApi.view.k || 1;
      last = { id: note.id, x: Math.round(start.x + (ev.clientX - start.px) / k), y: Math.round(start.y + (ev.clientY - start.py) / k) };
      setNoteDrag(last);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      setNoteDrag(null);
      if (last && (last.x !== start.x || last.y !== start.y)) onNoteChange?.({ ...note, x: last.x, y: last.y }, { move: true });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  const panMode = spaceHeld;
  const dotSize = 22 * view.k;
  const cursor = panning ? "grabbing" : panMode ? "grab" : undefined;
  const hasTrigger = (workflow.triggers || []).length > 0;

  const ghost = dnd.drag?.x != null && createPortal(
    <div className="pointer-events-none fixed z-[100] flex items-center gap-2 rounded-lg border border-blue-400 bg-surface-1 px-3 py-2 text-sm font-medium text-ink" style={{ left: dnd.drag.x + 14, top: dnd.drag.y + 14 }} data-testid="drag-ghost">
      {dnd.drag.icon && <StepIcon name={dnd.drag.icon} className="h-4 w-4 text-blue-400" />}
      {dnd.drag.label}
      <span className="text-[11px] font-normal text-ink-3">{dnd.drag.targetKey ? t("builder.canvas.releaseToDrop") : t("builder.canvas.dropOnPlus")}</span>
    </div>,
    document.body
  );

  return (
    <div
      ref={viewportRef}
      onPointerDown={vpApi.onPointerDown}
      // The canvas is moved with a transform; focusing an off-screen card must not scroll this clipped box instead.
      onScroll={(e) => { if (e.currentTarget.scrollTop || e.currentTarget.scrollLeft) { e.currentTarget.scrollTop = 0; e.currentTarget.scrollLeft = 0; } }}
      data-testid="canvas-viewport"
      data-canvas-viewport=""
      className={cn("relative h-full w-full touch-none select-none overflow-hidden bg-canvas", !cursor && "cursor-default")}
      style={{ cursor, backgroundImage: "radial-gradient(circle, hsl(var(--canvas-dot)) 1px, transparent 1px)", backgroundSize: `${dotSize}px ${dotSize}px`, backgroundPosition: `${view.x}px ${view.y}px` }}
    >
      <div
        ref={contentRef}
        data-testid="canvas-content"
        style={{
          position: "absolute", left: 0, top: 0, width: "max-content", transformOrigin: "0 0",
          transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})`,
          transition: animate ? "transform 180ms ease-out" : "none",
          willChange: "transform",
        }}
      >
        <Canvas
          workflow={workflow}
          panMode={panMode}
          readOnly={readOnly}
          {...canvasProps}
          onFocusNode={revealNode}
          drag={dnd.drag}
          startMove={dnd.startMove}
          wasDragged={dnd.wasDragged}
          isValidTarget={dnd.isValidTarget}
        />
        {(notes || []).map((note) => {
          const pos = noteDrag?.id === note.id ? noteDrag : note;
          return (
            <StickyNote
              key={note.id}
              note={note}
              left={originX + (Number(pos.x) || 0)}
              top={Number(pos.y) || 0}
              dragging={noteDrag?.id === note.id}
              readOnly={readOnly}
              onDragStart={startNoteDrag}
              onChange={(next) => onNoteChange?.(next)}
              onDelete={() => onNoteDelete?.(note.id)}
            />
          );
        })}
      </div>

      {/* + Add / note */}
      {!readOnly && (
        <div data-nopan className="absolute right-4 top-4 z-20 flex gap-2">
          {onAddNote && (
            <button type="button" onClick={addNote} title={t("builder.canvas.addNoteHint")} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-2 bg-surface-1 px-3 text-[13px] font-medium text-ink transition-colors hover:bg-surface-3">
              <StickyNoteIcon aria-hidden="true" className="h-4 w-4 text-ink-3" /> {t("builder.canvas.addNote")}
            </button>
          )}
          <button type="button" onClick={onAddAtEnd} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-2 bg-surface-1 px-3 text-[13px] font-medium text-ink transition-colors hover:bg-surface-3">
            <Plus aria-hidden="true" className="h-4 w-4 text-ink-3" /> {t("builder.canvas.addStep")}
          </button>
        </div>
      )}

      {/* zoom controls */}
      <div data-nopan className="absolute bottom-4 left-4 z-20 flex flex-col overflow-hidden rounded-lg border border-line bg-surface-1">
        <CtrlButton label={t("builder.canvas.zoomIn")} onClick={vpApi.zoomIn} disabled={view.k >= MAX_ZOOM - 0.001}><Plus aria-hidden="true" className="h-4 w-4" /></CtrlButton>
        <button type="button" onClick={vpApi.reset} title={t("builder.canvas.resetTitle")} aria-label={t("builder.canvas.reset")} className="border-y border-line px-2 py-1.5 text-center text-xs tabular-nums text-ink-2 hover:bg-surface-2" data-testid="zoom-level">{Math.round(view.k * 100)}%</button>
        <CtrlButton label={t("builder.canvas.zoomOut")} onClick={vpApi.zoomOut} disabled={view.k <= MIN_ZOOM + 0.001}><Minus aria-hidden="true" className="h-4 w-4" /></CtrlButton>
        <CtrlButton label={t("builder.canvas.fit")} onClick={() => vpApi.fit()} disabled={!hasTrigger}><Maximize2 aria-hidden="true" className="h-4 w-4" /></CtrlButton>
        <CtrlButton label={showMap ? t("builder.canvas.hideMap") : t("builder.canvas.showMap")} onClick={() => setShowMap((v) => !v)} active={showMap}><MapIcon aria-hidden="true" className="h-4 w-4" /></CtrlButton>
      </div>

      {showMap && hasTrigger && nodes.length > 0 && <Minimap nodes={nodes} content={content} view={view} vp={vp} onCenter={(x, y) => vpApi.centerOn(x, y)} />}

      {panMode && <p className="pointer-events-none absolute bottom-4 left-1/2 z-20 -translate-x-1/2 rounded-full border border-line-2 bg-surface-2 px-3 py-1 text-[12px] text-ink-2"><ScanSearch aria-hidden="true" className="mr-1 inline h-3.5 w-3.5" />{t("builder.canvas.panMode")}</p>}
      {ghost}
    </div>
  );
});

/** A sticky note on the canvas: drag it by its top bar, type in it, pick a colour, delete it. Notes never run. */
function StickyNote({ note, left, top, dragging, readOnly, onDragStart, onChange, onDelete }) {
  const { t } = useTranslation("automation");
  const colorNames = { yellow: t("builder.note.yellow"), blue: t("builder.note.blue"), green: t("builder.note.green"), pink: t("builder.note.pink") };
  const tone = NOTE_COLORS[note.color] || NOTE_COLORS.yellow;
  return (
    <div
      data-nopan
      data-note-id={note.id}
      className={cn("absolute z-[5] w-[220px] rounded-lg border shadow-lg", tone.card, dragging && "opacity-80 ring-2 ring-primary/40")}
      style={{ left, top }}
    >
      <div
        onPointerDown={readOnly ? undefined : (e) => onDragStart(e, note)}
        className={cn("flex items-center gap-1.5 px-2 pt-1.5", !readOnly && "cursor-grab active:cursor-grabbing")}
        title={readOnly ? undefined : t("builder.note.drag")}
      >
        <StickyNoteIcon aria-hidden="true" className="h-3.5 w-3.5 opacity-60" />
        <span className="flex-1 text-[11px] font-medium opacity-70">{t("builder.note.note")}</span>
        {!readOnly && (
          <>
            {Object.entries(NOTE_COLORS).map(([key, swatch]) => (
              <button
                key={key}
                type="button"
                aria-label={t("builder.note.makeColor", { color: colorNames[key] || key })}
                aria-pressed={(note.color || "yellow") === key}
                onClick={() => onChange({ ...note, color: key })}
                className={cn("h-3 w-3 rounded-full border border-black/30", swatch.dot, (note.color || "yellow") === key && "ring-2 ring-ink/60")}
              />
            ))}
            <button type="button" aria-label={t("builder.note.delete")} title={t("builder.note.delete")} onClick={onDelete} className="ml-0.5 rounded p-0.5 opacity-60 hover:bg-black/20 hover:opacity-100">
              <X aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          </>
        )}
      </div>
      <textarea
        data-scroll
        aria-label={t("builder.note.text")}
        readOnly={readOnly}
        maxLength={2000}
        value={note.text || ""}
        placeholder={readOnly ? "" : t("builder.note.placeholder")}
        onChange={(e) => onChange({ ...note, text: e.target.value })}
        className="block min-h-[84px] w-full select-text resize-y bg-transparent px-2.5 pb-2 pt-1 text-[12.5px] leading-5 placeholder:text-current placeholder:opacity-50 focus:outline-none"
      />
    </div>
  );
}

function CtrlButton({ label, children, active, ...props }) {
  return (
    <button type="button" aria-label={label} title={label} aria-pressed={active} className={cn("p-2 text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink disabled:opacity-30 disabled:hover:bg-transparent", active && "bg-surface-3 text-ink")} {...props}>
      {children}
    </button>
  );
}

export default CanvasSurface;
