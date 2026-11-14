import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Map as MapIcon, Maximize2, Minus, Plus, ScanSearch } from "lucide-react";
import { cn } from "@/lib/utils";
import Canvas from "./Canvas";
import Minimap from "./Minimap";
import { StepIcon } from "./ui";
import { MAX_ZOOM, MIN_ZOOM, useCanvasViewport } from "./useCanvasViewport";
import { useStepDrag } from "./useStepDrag";

/**
 * The interactive workflow canvas: pan / zoom surface + minimap + zoom controls + drag and drop.
 *   drag the background to pan (or hold Space / middle button)   wheel = pan,  Ctrl/⌘ + wheel or pinch = zoom
 *   drag a step by its card to move it (also into If / Else branches)
 *   drag an action out of the "Add action" panel onto any "+" to create it right there
 *   keys:  +  zoom in   -  zoom out   0  100%   1  fit to screen
 */
const CanvasSurface = forwardRef(function CanvasSurface({ workflow, resetKey, onBackgroundClick, onAddAtEnd, onMoveStep, onInsertNew, ...canvasProps }, ref) {
  const vpApi = useCanvasViewport({ resetKey, onBackgroundClick });
  const { viewportRef, contentRef, view, vp, content, animate, panning, spaceHeld } = vpApi;
  const [showMap, setShowMap] = useState(true);
  const [nodes, setNodes] = useState([]);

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

  useImperativeHandle(ref, () => ({
    fit: () => vpApi.fit(),
    zoomIn: vpApi.zoomIn,
    zoomOut: vpApi.zoomOut,
    reset: vpApi.reset,
    startNewDrag: dnd.startNew,
    wasDragged: dnd.wasDragged,
    revealNode: (id) => {
      const n = measure().find((x) => x.id === id);
      if (n) vpApi.reveal(n);
    },
  }), [vpApi, dnd, measure]);

  // view shortcuts (editing shortcuts live in the builder)
  useEffect(() => {
    const onKey = (e) => {
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName) || e.target?.isContentEditable || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "+" || e.key === "=") { e.preventDefault(); vpApi.zoomIn(); }
      else if (e.key === "-" || e.key === "_") { e.preventDefault(); vpApi.zoomOut(); }
      else if (e.key === "0") { e.preventDefault(); vpApi.reset(); }
      else if (e.key === "1") { e.preventDefault(); vpApi.fit(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [vpApi]);

  const panMode = spaceHeld;
  const dotSize = 22 * view.k;
  const cursor = panning ? "grabbing" : panMode ? "grab" : undefined;
  const hasTrigger = (workflow.triggers || []).length > 0;

  const ghost = dnd.drag?.x != null && createPortal(
    <div className="pointer-events-none fixed z-[100] flex items-center gap-2 rounded-lg border border-blue-400 bg-surface-1 px-3 py-2 text-sm font-medium text-ink" style={{ left: dnd.drag.x + 14, top: dnd.drag.y + 14 }} data-testid="drag-ghost">
      {dnd.drag.icon && <StepIcon name={dnd.drag.icon} className="h-4 w-4 text-blue-400" />}
      {dnd.drag.label}
      <span className="text-[11px] font-normal text-ink-3">{dnd.drag.targetKey ? "release to drop" : "drop on a + connector"}</span>
    </div>,
    document.body
  );

  return (
    <div
      ref={viewportRef}
      onPointerDown={vpApi.onPointerDown}
      data-testid="canvas-viewport"
      className={cn("relative h-full w-full touch-none select-none overflow-hidden bg-canvas", !cursor && "cursor-default")}
      style={{ cursor, backgroundImage: "radial-gradient(circle, #23252a 1px, transparent 1px)", backgroundSize: `${dotSize}px ${dotSize}px`, backgroundPosition: `${view.x}px ${view.y}px` }}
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
        <Canvas workflow={workflow} panMode={panMode} {...canvasProps} drag={dnd.drag} startMove={dnd.startMove} wasDragged={dnd.wasDragged} isValidTarget={dnd.isValidTarget} />
      </div>

      {/* + Add */}
      <button type="button" data-nopan onClick={onAddAtEnd} className="absolute right-4 top-4 z-20 inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-2 bg-surface-1 px-3 text-[13px] font-medium text-ink transition-colors hover:bg-surface-3">
        <Plus aria-hidden="true" className="h-4 w-4 text-ink-3" /> Add Step
      </button>

      {/* zoom controls */}
      <div data-nopan className="absolute bottom-4 left-4 z-20 flex flex-col overflow-hidden rounded-lg border border-line bg-surface-1">
        <CtrlButton label="Zoom in (+)" onClick={vpApi.zoomIn} disabled={view.k >= MAX_ZOOM - 0.001}><Plus aria-hidden="true" className="h-4 w-4" /></CtrlButton>
        <button type="button" onClick={vpApi.reset} title="Reset to 100% (0)" aria-label="Reset zoom to 100%" className="border-y border-line px-2 py-1.5 text-center text-xs tabular-nums text-ink-2 hover:bg-surface-2" data-testid="zoom-level">{Math.round(view.k * 100)}%</button>
        <CtrlButton label="Zoom out (-)" onClick={vpApi.zoomOut} disabled={view.k <= MIN_ZOOM + 0.001}><Minus aria-hidden="true" className="h-4 w-4" /></CtrlButton>
        <CtrlButton label="Fit workflow to screen (1)" onClick={() => vpApi.fit()} disabled={!hasTrigger}><Maximize2 aria-hidden="true" className="h-4 w-4" /></CtrlButton>
        <CtrlButton label={showMap ? "Hide minimap" : "Show minimap"} onClick={() => setShowMap((v) => !v)} active={showMap}><MapIcon aria-hidden="true" className="h-4 w-4" /></CtrlButton>
      </div>

      {showMap && hasTrigger && nodes.length > 0 && <Minimap nodes={nodes} content={content} view={view} vp={vp} onCenter={(x, y) => vpApi.centerOn(x, y)} />}

      {panMode && <p className="pointer-events-none absolute bottom-4 left-1/2 z-20 -translate-x-1/2 rounded-full border border-line-2 bg-surface-2 px-3 py-1 text-[12px] text-ink-2"><ScanSearch aria-hidden="true" className="mr-1 inline h-3.5 w-3.5" />Pan mode - drag anywhere</p>}
      {ghost}
    </div>
  );
});

function CtrlButton({ label, children, active, ...props }) {
  return (
    <button type="button" aria-label={label} title={label} aria-pressed={active} className={cn("p-2 text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink disabled:opacity-30 disabled:hover:bg-transparent", active && "bg-surface-3 text-ink")} {...props}>
      {children}
    </button>
  );
}

export default CanvasSurface;
