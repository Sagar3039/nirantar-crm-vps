/**
 * "Adopt your signature" dialog used by DocumentView in sign mode.
 *   Draw: canvas with pointer events (mouse, finger, pen), undo + clear; exported as a trimmed PNG data URL of at
 *         most 150 KB (re-rendered smaller from the recorded strokes until it fits).
 *   Type: the signer's name in one of three script-style system fonts (keyboard friendly); also rendered to a PNG so
 *         the signed copy looks the same on every device.
 * onAdopt receives { type: "draw", data } or { type: "type", text, font, data? }.
 */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Eraser, Undo2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { MAX_SIGNATURE_BYTES, SIGNATURE_FONTS, dataUrlBytes, fitScale, fontStack, initialsOf, strokeBounds } from "./renderModel";

const INK = "#0f172a";
const LINE = 2.6;

function drawStroke(ctx, stroke) {
  const pts = stroke.points;
  if (!pts.length) return;
  ctx.lineWidth = stroke.width;
  if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(pts[0].x, pts[0].y, stroke.width / 2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length - 1; i += 1) {
    const mx = (pts[i].x + pts[i + 1].x) / 2;
    const my = (pts[i].y + pts[i + 1].y) / 2;
    ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(last.x, last.y);
  ctx.stroke();
}

function paint(ctx, strokes, { scale = 1, offsetX = 0, offsetY = 0 } = {}) {
  ctx.setTransform(scale, 0, 0, scale, -offsetX * scale, -offsetY * scale);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = INK;
  ctx.fillStyle = INK;
  for (const s of strokes) drawStroke(ctx, s);
}

/** Trimmed PNG of the strokes, shrunk until it is at most MAX_SIGNATURE_BYTES. */
function exportStrokes(strokes) {
  const box = strokeBounds(strokes, LINE * 2 + 4);
  if (!box) return null;
  let scale = fitScale(box.width, box.height, 900, 320, 2);
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.ceil(box.width * scale));
    c.height = Math.max(1, Math.ceil(box.height * scale));
    paint(c.getContext("2d"), strokes, { scale, offsetX: box.x, offsetY: box.y });
    const url = c.toDataURL("image/png");
    if (dataUrlBytes(url) <= MAX_SIGNATURE_BYTES) return url;
    scale *= 0.75;
  }
  return null;
}

/** The typed name as a trimmed PNG in the chosen font (null if the browser can't draw it). */
function typedImage(text, fontId) {
  try {
    const size = 72;
    const css = `${size}px ${fontStack(fontId)}`;
    const probe = document.createElement("canvas").getContext("2d");
    probe.font = css;
    const width = Math.ceil(probe.measureText(text).width) + 32;
    const height = Math.ceil(size * 1.6);
    let scale = fitScale(width, height, 900, 240, 1);
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.ceil(width * scale));
      c.height = Math.max(1, Math.ceil(height * scale));
      const ctx = c.getContext("2d");
      ctx.scale(scale, scale);
      ctx.font = css;
      ctx.fillStyle = INK;
      ctx.textBaseline = "middle";
      ctx.fillText(text, 16, height / 2);
      const url = c.toDataURL("image/png");
      if (dataUrlBytes(url) <= MAX_SIGNATURE_BYTES) return url;
      scale *= 0.75;
    }
  } catch (err) {
    console.warn("Could not render the typed signature:", err);
  }
  return null;
}

function DrawCanvas({ strokesRef, onChange, height, isInitials }) {
  const { t } = useTranslation("documents");
  const canvasRef = useRef(null);
  const current = useRef(null);
  const frame = useRef(0);

  const redraw = useCallback(() => {
    const c = canvasRef.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(c.clientWidth * dpr);
    const h = Math.round(c.clientHeight * dpr);
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    const ctx = c.getContext("2d");
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    paint(ctx, current.current ? [...strokesRef.current, current.current] : strokesRef.current, { scale: dpr });
  }, [strokesRef]);

  const schedule = useCallback(() => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      redraw();
    });
  }, [redraw]);

  useEffect(() => {
    redraw();
    const el = canvasRef.current;
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => redraw()) : null;
    if (el && ro) ro.observe(el);
    return () => {
      ro?.disconnect();
      if (frame.current) cancelAnimationFrame(frame.current);
    };
  }, [redraw]);

  const pointOf = (ev) => {
    const r = canvasRef.current.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  };

  const onPointerDown = (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.preventDefault();
    try { canvasRef.current.setPointerCapture(e.pointerId); } catch { /* older browsers */ }
    const width = e.pointerType === "pen" && e.pressure > 0 ? LINE * (0.55 + e.pressure) : LINE;
    current.current = { id: e.pointerId, width, points: [pointOf(e)] };
    schedule();
  };
  const onPointerMove = (e) => {
    const s = current.current;
    if (!s || s.id !== e.pointerId) return;
    e.preventDefault();
    const list = e.nativeEvent?.getCoalescedEvents?.();
    for (const ev of list && list.length ? list : [e]) s.points.push(pointOf(ev));
    schedule();
  };
  const finish = (e) => {
    const s = current.current;
    if (!s || s.id !== e.pointerId) return;
    current.current = null;
    strokesRef.current = [...strokesRef.current, { width: s.width, points: s.points }];
    onChange(strokesRef.current.length);
    schedule();
  };

  return (
    <div className="relative overflow-hidden rounded-lg border border-line-2 bg-white" style={{ height }}>
      <canvas
        ref={canvasRef}
        role="img"
        aria-label={isInitials ? t("render.pad.areaInitials") : t("render.pad.areaSignature")}
        className="absolute inset-0 h-full w-full cursor-crosshair touch-none select-none"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={finish}
        onPointerCancel={finish}
      />
      <div aria-hidden="true" className="pointer-events-none absolute inset-x-6 bottom-9 flex items-end gap-2 border-b border-slate-300">
        <span className="pb-0.5 text-lg leading-none text-slate-400">×</span>
      </div>
    </div>
  );
}

export default function SignaturePad({ open, onOpenChange, kind = "signature", defaultName = "", onAdopt }) {
  const { t } = useTranslation("documents");
  const isInitials = kind === "initials";
  const [tab, setTab] = useState("draw");
  const strokesRef = useRef([]);
  const [strokeCount, setStrokeCount] = useState(0);
  const [text, setText] = useState("");
  const [font, setFont] = useState(SIGNATURE_FONTS[0].id);
  const [error, setError] = useState("");
  const uid = useId();
  const inputId = `${uid}-name`;
  const errorId = `${uid}-err`;

  useEffect(() => {
    if (!open) return;
    strokesRef.current = [];
    setStrokeCount(0);
    const preset = isInitials ? initialsOf(defaultName) : String(defaultName || "").trim();
    setText(preset);
    setTab(preset ? "type" : "draw");
    setError("");
  }, [open, isInitials, defaultName]);

  const undo = () => {
    strokesRef.current = strokesRef.current.slice(0, -1);
    setStrokeCount(strokesRef.current.length);
  };
  const clear = () => {
    strokesRef.current = [];
    setStrokeCount(0);
  };

  const adopt = () => {
    setError("");
    if (tab === "draw") {
      if (!strokesRef.current.length) return setError(isInitials ? t("render.pad.drawInitialsFirst") : t("render.pad.drawSignatureFirst"));
      const data = exportStrokes(strokesRef.current);
      if (!data) return setError(t("render.pad.saveFailed"));
      onAdopt?.({ type: "draw", data });
    } else {
      const value = text.trim();
      if (!value) return setError(isInitials ? t("render.pad.typeInitialsFirst") : t("render.pad.typeNameFirst"));
      const data = typedImage(value, font);
      onAdopt?.({ type: "type", text: value, font, ...(data ? { data } : {}) });
    }
    onOpenChange?.(false);
  };

  const sample = text.trim() || (isInitials ? "AB" : t("render.pad.sampleName")); // i18n-ignore: sample initials

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-lg rounded-xl p-5 sm:p-6">
        <div className="space-y-1 pr-6">
          <DialogTitle>{isInitials ? t("render.pad.titleInitials") : t("render.pad.titleSignature")}</DialogTitle>
          <DialogDescription>{t("render.pad.intro")}</DialogDescription>
        </div>

        <Tabs value={tab} onValueChange={(v) => { setTab(v); setError(""); }} className="space-y-3">
          <TabsList className="w-full" aria-label={t("render.pad.how")}>
            <TabsTrigger value="draw" className="flex-1">{t("render.pad.draw")}</TabsTrigger>
            <TabsTrigger value="type" className="flex-1">{t("render.pad.type")}</TabsTrigger>
          </TabsList>

          <TabsContent value="draw" className="mt-0 space-y-2">
            <DrawCanvas strokesRef={strokesRef} onChange={setStrokeCount} height={isInitials ? 150 : 190} isInitials={isInitials} />
            <div className="flex items-center justify-between gap-2">
              <p className="text-[12px] text-ink-3">{t("render.pad.useMouse")}</p>
              <div className="flex gap-1">
                <Button type="button" variant="ghost" size="sm" onClick={undo} disabled={!strokeCount}>
                  <Undo2 aria-hidden="true" /> {t("editor.doc.undo")}
                </Button>
                <Button type="button" variant="ghost" size="sm" onClick={clear} disabled={!strokeCount}>
                  <Eraser aria-hidden="true" /> {t("common:actions.clear")}
                </Button>
              </div>
            </div>
          </TabsContent>

          <TabsContent value="type" className="mt-0 space-y-3">
            <div className="space-y-1.5">
              <label htmlFor={inputId} className="block text-[12.5px] font-medium text-ink-2">
                {isInitials ? t("render.pad.yourInitials") : t("render.pad.yourName")}
              </label>
              <input
                id={inputId}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); adopt(); } }}
                maxLength={isInitials ? 5 : 80}
                autoComplete={isInitials ? "off" : "name"}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? errorId : undefined}
                className="h-10 w-full rounded-lg border border-line-2 bg-surface-1 px-3 text-[16px] text-ink placeholder:text-ink-4 focus-visible:border-primary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25"
                placeholder={isInitials ? t("render.pad.initialsPh") : t("render.pad.namePh")}
              />
            </div>
            <fieldset className="space-y-2">
              <legend className="mb-1.5 text-[12.5px] font-medium text-ink-2">{t("render.pad.style")}</legend>
              {SIGNATURE_FONTS.map((f) => (
                <label
                  key={f.id}
                  className={cn(
                    "flex cursor-pointer items-center gap-3 rounded-lg border bg-white px-3 py-2 transition-shadow focus-within:ring-2 focus-within:ring-primary/50",
                    font === f.id ? "border-primary ring-2 ring-primary/30" : "border-line-2"
                  )}
                >
                  <input
                    type="radio"
                    name={`${uid}-font`}
                    value={f.id}
                    checked={font === f.id}
                    onChange={() => setFont(f.id)}
                    className="h-4 w-4 shrink-0 accent-[#2563eb]"
                    aria-label={t("render.pad.styleOf", { name: f.label })}
                  />
                  <span className="min-w-0 truncate text-[30px] leading-[1.3] text-slate-900" style={{ fontFamily: f.stack }} aria-hidden="true">
                    {sample}
                  </span>
                </label>
              ))}
            </fieldset>
          </TabsContent>
        </Tabs>

        {error ? <p id={errorId} role="alert" className="text-[12.5px] text-red-400">{error}</p> : null}

        <p className="text-[12px] text-ink-3">
          {isInitials ? t("render.pad.consentInitials") : t("render.pad.consentSignature")}
        </p>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="ghost" onClick={() => onOpenChange?.(false)}>{t("common:actions.cancel")}</Button>
          <Button type="button" onClick={adopt}>{t("render.pad.adopt")}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
