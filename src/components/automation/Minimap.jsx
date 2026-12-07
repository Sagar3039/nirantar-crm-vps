import { useRef } from "react";
import { useTranslation } from "@/i18n/react";

const W = 190;
const H = 124;
const TONE = { trigger: "#10b981", action: "#3b82f6", wait: "#f59e0b", if_else: "#3b82f6", go_to: "#94a3b8" };

/**
 * Overview of the whole workflow with the part you are looking at outlined. Click or drag on it to jump there.
 * nodes: [{ id, kind, x, y, w, h }] in workflow coordinates.
 */
export default function Minimap({ nodes, content, view, vp, onCenter }) {
  const { t } = useTranslation("automation");
  const ref = useRef(null);
  if (!content.w || !content.h || !vp.w) return null;
  const scale = Math.min((W - 12) / content.w, (H - 12) / content.h);
  const ox = (W - content.w * scale) / 2;
  const oy = (H - content.h * scale) / 2;
  // the visible window, in workflow coordinates
  const vx = -view.x / view.k;
  const vy = -view.y / view.k;
  const vw = vp.w / view.k;
  const vh = vp.h / view.k;

  const jump = (e) => {
    const r = ref.current.getBoundingClientRect();
    onCenter((e.clientX - r.left - ox) / scale, (e.clientY - r.top - oy) / scale);
  };
  const down = (e) => {
    e.stopPropagation();
    jump(e);
    const move = (ev) => jump(ev);
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return (
    <div data-nopan onPointerDown={down} className="absolute bottom-4 right-4 z-20 cursor-pointer overflow-hidden rounded-lg border border-line bg-surface-1/95" style={{ width: W, height: H }} role="img" aria-label={t("builder.canvas.minimap")}>
      <svg ref={ref} width={W} height={H} className="block">
        {nodes.map((n) => (
          <rect key={n.id} x={ox + n.x * scale} y={oy + n.y * scale} width={Math.max(3, n.w * scale)} height={Math.max(2, n.h * scale)} rx={1.5} fill={TONE[n.kind] || TONE.action} opacity={0.75} />
        ))}
        <rect x={ox + vx * scale} y={oy + vy * scale} width={vw * scale} height={vh * scale} fill="rgba(37,99,235,0.08)" stroke="#2563eb" strokeWidth="1.5" rx="2" />
      </svg>
    </div>
  );
}
