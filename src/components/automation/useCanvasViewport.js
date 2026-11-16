import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 2;
const KEEP_VISIBLE = 140; // px of the workflow that must stay on screen, so it can never be panned away and lost
const NO_PAN = "[data-node-id],[data-trigger-id],button,a,input,select,textarea,label,[data-nopan]";

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// Elements where Space / Delete / Backspace mean something of their own (press a button, flip a switch, type...).
const INTERACTIVE = "button,a[href],input,select,textarea,label,summary,[role=button],[role=switch],[role=checkbox],[role=radio],[role=menuitem],[role=option],[role=combobox],[role=tab],[role=slider],[contenteditable=''],[contenteditable=true]";

/**
 * Should a canvas shortcut (Space to pan, Delete / Backspace to delete the selected step) handle this key event?
 * Only while focus is on the page itself or on the canvas - never on a button, switch, checkbox or field (header,
 * side panel, dialogs, sticky notes), where the key already does something.
 *   allowCards: also from a focused step / trigger card on the canvas (clicking a card focuses it), for Delete.
 */
export function isCanvasKeyTarget(e, { allowCards = false } = {}) {
  const t = e?.target;
  if (!t || typeof t.closest !== "function" || t === document.body || t === document.documentElement) return true;
  if (t.isContentEditable) return false;
  if (!t.closest("[data-canvas-viewport]")) return false;
  if (allowCards && t.tagName === "BUTTON" && t.closest("[data-node-id],[data-trigger-id]") && !t.closest("[data-nodrag]")) return true;
  return !t.closest(INTERACTIVE);
}

/**
 * Pan / zoom for the workflow canvas (what n8n and HighLevel's builder do):
 *   drag the background (or hold Space, or use the middle button) to pan
 *   mouse wheel / trackpad scroll pans; Ctrl/⌘ + wheel or a trackpad pinch zooms toward the cursor
 *   fit-to-screen, reset to 100%, zoom buttons, "scroll this node into view"
 * The view is { x, y, k }: the content is drawn at translate(x, y) scale(k).
 */
export function useCanvasViewport({ resetKey, onBackgroundClick }) {
  const viewportRef = useRef(null);
  const contentRef = useRef(null);
  const [view, setViewState] = useState({ x: 0, y: 0, k: 1 });
  const [animate, setAnimate] = useState(false);
  const [vp, setVp] = useState({ w: 0, h: 0 });
  const [content, setContent] = useState({ w: 0, h: 0 });
  const [panning, setPanning] = useState(false);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const viewRef = useRef(view);
  const sizes = useRef({ vp, content });
  const initialised = useRef(null);
  viewRef.current = view;
  sizes.current = { vp, content };

  // keep sizes in sync (viewport resizes when the side panel opens; content grows as steps are added)
  useLayoutEffect(() => {
    const measure = () => {
      const v = viewportRef.current;
      const c = contentRef.current;
      if (v) setVp((p) => (p.w === v.clientWidth && p.h === v.clientHeight ? p : { w: v.clientWidth, h: v.clientHeight }));
      if (c) setContent((p) => (p.w === c.offsetWidth && p.h === c.offsetHeight ? p : { w: c.offsetWidth, h: c.offsetHeight }));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(measure);
    if (viewportRef.current) ro.observe(viewportRef.current);
    if (contentRef.current) ro.observe(contentRef.current);
    return () => ro.disconnect();
  }, []);

  const clampView = useCallback((v) => {
    const { vp: vpSize, content: cs } = sizes.current;
    if (!vpSize.w || !cs.w) return v;
    const w = cs.w * v.k;
    const h = cs.h * v.k;
    return {
      k: v.k,
      x: clamp(v.x, Math.min(KEEP_VISIBLE, vpSize.w) - w, Math.max(vpSize.w - KEEP_VISIBLE, 0)),
      y: clamp(v.y, Math.min(KEEP_VISIBLE, vpSize.h) - h, Math.max(vpSize.h - KEEP_VISIBLE, 0)),
    };
  }, []);

  const apply = useCallback((next, { smooth = false } = {}) => {
    setAnimate(smooth);
    setViewState(clampView(typeof next === "function" ? next(viewRef.current) : next));
  }, [clampView]);

  const zoomAt = useCallback((factor, cx, cy, opts) => {
    apply((v) => {
      const k = clamp(v.k * factor, MIN_ZOOM, MAX_ZOOM);
      const r = k / v.k;
      return { k, x: cx - (cx - v.x) * r, y: cy - (cy - v.y) * r };
    }, opts);
  }, [apply]);

  const zoomCentered = useCallback((factor) => zoomAt(factor, sizes.current.vp.w / 2, sizes.current.vp.h / 2, { smooth: true }), [zoomAt]);
  const zoomIn = useCallback(() => zoomCentered(1.25), [zoomCentered]);
  const zoomOut = useCallback(() => zoomCentered(0.8), [zoomCentered]);
  const panBy = useCallback((dx, dy) => apply((v) => ({ ...v, x: v.x + dx, y: v.y + dy })), [apply]);

  /** Whole workflow on screen, centred (never zoomed in past 100%). */
  const fit = useCallback((padding = 72) => {
    const { vp: v, content: c } = sizes.current;
    if (!v.w || !c.w) return;
    const k = clamp(Math.min((v.w - padding * 2) / c.w, (v.h - padding * 2) / c.h, 1), MIN_ZOOM, 1);
    apply({ k, x: (v.w - c.w * k) / 2, y: Math.max(padding / 2, (v.h - c.h * k) / 2) }, { smooth: true });
  }, [apply]);

  /** 100%, centred on the workflow's top (where the trigger is). */
  const reset = useCallback(() => {
    const { vp: v, content: c } = sizes.current;
    apply({ k: 1, x: (v.w - c.w) / 2, y: 56 }, { smooth: true });
  }, [apply]);

  /** Convert a screen point to workflow coordinates. */
  const toContent = useCallback((clientX, clientY) => {
    const r = viewportRef.current?.getBoundingClientRect();
    const { x, y, k } = viewRef.current;
    return { x: (clientX - (r?.left || 0) - x) / k, y: (clientY - (r?.top || 0) - y) / k };
  }, []);

  /** Bring a rectangle (workflow coordinates) into view, only moving if it is not already comfortably visible. */
  const reveal = useCallback((rect, { margin = 80 } = {}) => {
    const { vp: v } = sizes.current;
    apply((cur) => {
      const left = rect.x * cur.k + cur.x;
      const top = rect.y * cur.k + cur.y;
      const right = left + rect.w * cur.k;
      const bottom = top + rect.h * cur.k;
      let { x, y } = cur;
      if (left < margin) x += margin - left; else if (right > v.w - margin) x -= right - (v.w - margin);
      if (top < margin) y += margin - top; else if (bottom > v.h - margin) y -= bottom - (v.h - margin);
      return { ...cur, x, y };
    }, { smooth: true });
  }, [apply]);

  /** Centre the view on a workflow coordinate (minimap click). */
  const centerOn = useCallback((cx, cy, { smooth = false } = {}) => {
    const { vp: v } = sizes.current;
    apply((cur) => ({ ...cur, x: v.w / 2 - cx * cur.k, y: v.h / 2 - cy * cur.k }), { smooth });
  }, [apply]);

  // first layout of each workflow: 100%, centred, trigger at the top
  useEffect(() => {
    if (!vp.w || !content.w) return;
    if (initialised.current === resetKey) return;
    initialised.current = resetKey;
    // 100% when it fits; a wide workflow on a small screen is zoomed out, but never below the minimum zoom
    const k = clamp((vp.w - 48) / content.w, MIN_ZOOM, 1);
    apply({ k, x: Math.max(24, (vp.w - content.w * k) / 2), y: 48 });
  }, [vp.w, vp.h, content.w, content.h, resetKey, apply]);

  // wheel: scroll pans, Ctrl/⌘ (or a trackpad pinch, which arrives as ctrl+wheel) zooms toward the cursor
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return undefined;
    const onWheel = (e) => {
      if (e.target.closest?.("[data-scroll]")) return; // let inner scroll areas scroll
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) {
        const unit = e.deltaMode === 1 ? 16 : 1;
        zoomAt(Math.exp(-e.deltaY * unit * 0.0022), e.clientX - rect.left, e.clientY - rect.top);
      } else {
        const unit = e.deltaMode === 1 ? 16 : 1;
        const dx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
        const dy = e.shiftKey && !e.deltaX ? 0 : e.deltaY;
        panBy(-dx * unit, -dy * unit);
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomAt, panBy]);

  // hold Space to pan from anywhere on the canvas (also over steps) - not while a button / switch / field has focus
  useEffect(() => {
    const down = (e) => { if (e.code === "Space" && !e.repeat && isCanvasKeyTarget(e)) { e.preventDefault(); setSpaceHeld(true); } };
    const up = (e) => { if (e.code === "Space") setSpaceHeld(false); };
    const blur = () => setSpaceHeld(false);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => { window.removeEventListener("keydown", down); window.removeEventListener("keyup", up); window.removeEventListener("blur", blur); };
  }, []);

  const spaceRef = useRef(false);
  spaceRef.current = spaceHeld;

  const onPointerDown = useCallback((e) => {
    const middle = e.button === 1;
    if (e.button !== 0 && !middle) return;
    if (!middle && !spaceRef.current && e.target.closest?.(NO_PAN)) return;
    const start = { x: e.clientX, y: e.clientY, vx: viewRef.current.x, vy: viewRef.current.y };
    let moved = false;
    const move = (ev) => {
      const dx = ev.clientX - start.x;
      const dy = ev.clientY - start.y;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      if (!moved) { moved = true; setPanning(true); }
      apply({ ...viewRef.current, x: start.vx + dx, y: start.vy + dy });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      setPanning(false);
      if (!moved && !middle && !spaceRef.current) onBackgroundClick?.();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  }, [apply, onBackgroundClick]);

  return {
    viewportRef, contentRef, view, vp, content, animate, panning, spaceHeld,
    zoomAt, zoomIn, zoomOut, panBy, fit, reset, reveal, centerOn, toContent,
    setZoomPercent: (pct) => zoomAt(clamp(pct / 100, MIN_ZOOM, MAX_ZOOM) / viewRef.current.k, sizes.current.vp.w / 2, sizes.current.vp.h / 2, { smooth: true }),
    onPointerDown,
  };
}
