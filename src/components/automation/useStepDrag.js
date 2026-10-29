import { useCallback, useEffect, useRef, useState } from "react";
import { canMoveStep } from "./workflowModel";

const SNAP_RADIUS = 64; // screen px: how close to a "+" connector the pointer must be to drop there
const EDGE = 56; // px from the canvas edge where it starts scrolling by itself
const EDGE_DWELL_MS = 350; // the pointer must rest in the edge zone this long before the canvas scrolls (passing through does nothing)
const THRESHOLD = 5; // px of movement before a press becomes a drag (below that it is a click)

export const dropKey = (loc) => `${loc.parentId || "root"}|${loc.slot || "root"}|${loc.index}`;

function readLoc(el) {
  return { parentId: el.dataset.dropParent || null, slot: el.dataset.dropSlot || "root", index: Number(el.dataset.dropIndex) };
}

/**
 * Pointer-based drag and drop for the workflow canvas (HTML5 drag-and-drop does not work with a transformed,
 * pannable canvas, nor on touch screens).
 *   - drag an existing step to move it (into branches too);
 *   - drag an action out of the "Add action" panel to create it right where you drop it.
 * Drop targets are the "+" connectors (elements with data-drop-*). Near the edge the canvas scrolls by itself.
 */
export function useStepDrag({ steps, getViewportEl, panBy, onMove, onInsertNew }) {
  const [drag, setDrag] = useState(null); // { kind: "move"|"new", id?, type?, label, icon, x, y, targetKey }
  const justDragged = useRef(false);
  const latest = useRef({ steps, onMove, onInsertNew, panBy });
  latest.current = { steps, onMove, onInsertNew, panBy };
  const cancelRef = useRef(null);

  const isValid = useCallback((d, loc) => (d.kind === "new" ? true : canMoveStep(latest.current.steps, d.id, loc)), []);

  const begin = useCallback((e, payload) => {
    if (e.button !== undefined && e.button !== 0) return;
    const start = { x: e.clientX, y: e.clientY };
    let active = false;
    let current = null; // the drag object once it has started
    let target = null; // { loc, key }
    let raf = 0;
    let edgeSince = 0;
    let pointer = { x: e.clientX, y: e.clientY };

    const pickTarget = () => {
      let best = null;
      let bestDist = SNAP_RADIUS;
      document.querySelectorAll("[data-drop-index]").forEach((el) => {
        const r = el.getBoundingClientRect();
        const dist = Math.hypot(pointer.x - (r.left + r.width / 2), pointer.y - (r.top + r.height / 2));
        if (dist >= bestDist) return;
        const loc = readLoc(el);
        if (!isValid(current, loc)) return;
        best = { loc, key: dropKey(loc) };
        bestDist = dist;
      });
      target = best;
      setDrag((d) => (d ? { ...d, x: pointer.x, y: pointer.y, targetKey: best?.key || null } : d));
    };

    const loop = () => {
      if (!active) return;
      const v = edgeVelocity();
      if (v.x || v.y) {
        const now = performance.now();
        if (!edgeSince) edgeSince = now;
        if (now - edgeSince >= EDGE_DWELL_MS) { latest.current.panBy(v.x, v.y); pickTarget(); }
      } else {
        edgeSince = 0;
      }
      raf = requestAnimationFrame(loop);
    };

    const edgeVelocity = () => {
      const el = getViewportEl();
      if (!el) return { x: 0, y: 0 };
      const r = el.getBoundingClientRect();
      // Only while the pointer is over the canvas: dragging an action in from the side panel starts outside it,
      // and must not scroll the canvas out from under the drop targets.
      if (pointer.x < r.left || pointer.x > r.right || pointer.y < r.top || pointer.y > r.bottom) return { x: 0, y: 0 };
      const speed = (d) => (d < EDGE ? Math.ceil(((EDGE - Math.max(d, 0)) / EDGE) * 16) : 0);
      return {
        x: speed(pointer.x - r.left) - speed(r.right - pointer.x),
        y: speed(pointer.y - r.top) - speed(r.bottom - pointer.y),
      };
    };

    const move = (ev) => {
      pointer = { x: ev.clientX, y: ev.clientY };
      if (!active) {
        if (Math.hypot(pointer.x - start.x, pointer.y - start.y) < THRESHOLD) return;
        active = true;
        current = { ...payload, x: pointer.x, y: pointer.y, targetKey: null };
        setDrag(current);
        document.body.style.userSelect = "none";
        document.body.style.cursor = "grabbing";
        raf = requestAnimationFrame(loop);
      }
      pickTarget();
    };

    const finish = (commit) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key);
      cancelAnimationFrame(raf);
      cancelRef.current = null;
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
      if (active) {
        justDragged.current = true;
        setTimeout(() => { justDragged.current = false; }, 60); // swallow the click the browser fires after a drag
        if (commit && target) {
          if (current.kind === "move") latest.current.onMove(current.id, target.loc);
          else latest.current.onInsertNew(current.type, target.loc);
        }
      }
      active = false;
      setDrag(null);
    };
    const up = () => finish(true);
    const cancel = () => finish(false);
    const key = (ev) => { if (ev.key === "Escape") finish(false); };

    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key);
    cancelRef.current = cancel;
  }, [getViewportEl, isValid]);

  useEffect(() => () => cancelRef.current?.(), []);

  return {
    drag,
    wasDragged: () => justDragged.current,
    startMove: (e, step, label, icon) => begin(e, { kind: "move", id: step.id, label, icon }),
    startNew: (e, type, label, icon) => begin(e, { kind: "new", type, label, icon }),
    isValidTarget: (loc) => (drag ? isValid(drag, loc) : false),
  };
}
