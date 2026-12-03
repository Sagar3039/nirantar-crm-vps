/**
 * One custom field's input, for every type of Settings > Custom Fields (src/lib/customFieldTypes.js): the contact
 * page's "Additional Info", the opportunity window and the live preview of the field editor use it.
 *
 *   <CustomFieldControl cf={def} value={v} onDraft={(v) => ...} onCommit={(v) => ...} members={team} />
 * onDraft: every keystroke of a text box (not saved yet); onCommit: the value to save (blur of a text box, any change of
 * a choice, date or checkbox). Stored shapes: text -> string, number / monetary -> number, multi / checkbox with
 * options -> [option], checkbox -> boolean, text box list -> { <label>: text }, file -> [{ name, url }],
 * signature -> PNG data URL, user -> uid, date -> "YYYY-MM-DD", date & time -> "YYYY-MM-DDTHH:mm".
 */
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { controlKindOf, optionTexts } from "@/lib/customFieldTypes";

const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const asList = (v) => (Array.isArray(v) ? v.map(String) : v === undefined || v === null || v === "" ? [] : String(v).split(",").map((s) => s.trim()).filter(Boolean));
const toNumber = (v) => {
  if (v === "" || v === null || v === undefined) return "";
  const n = Number(String(v).replace(/,/g, ""));
  return Number.isFinite(n) ? n : String(v);
};

/** A small drawing pad; saves a PNG data URL when the pen lifts. */
function SignaturePad({ value, onCommit, label, className }) {
  const ref = useRef(null);
  const drawing = useRef(false);
  const [blank, setBlank] = useState(!value);
  useEffect(() => {
    const c = ref.current;
    const ctx = c?.getContext?.("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, c.width, c.height);
    if (typeof value === "string" && value.startsWith("data:image/")) {
      const img = new Image();
      img.onload = () => ctx.drawImage(img, 0, 0);
      img.src = value;
    }
  }, [value]);
  const point = (e) => {
    const r = ref.current.getBoundingClientRect();
    return [((e.clientX - r.left) / (r.width || 1)) * ref.current.width, ((e.clientY - r.top) / (r.height || 1)) * ref.current.height];
  };
  const down = (e) => {
    const ctx = ref.current?.getContext?.("2d");
    if (!ctx) return;
    drawing.current = true;
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    ctx.strokeStyle = "#111827";
    ctx.beginPath();
    ctx.moveTo(...point(e));
  };
  const move = (e) => {
    if (!drawing.current) return;
    const ctx = ref.current.getContext("2d");
    ctx.lineTo(...point(e));
    ctx.stroke();
    setBlank(false);
  };
  const up = () => {
    if (!drawing.current) return;
    drawing.current = false;
    try { onCommit(ref.current.toDataURL("image/png")); } catch { /* a canvas without image export */ }
  };
  return (
    <div className={cn("space-y-1", className)}>
      <canvas
        ref={ref}
        width={320}
        height={96}
        role="img"
        aria-label={label}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerLeave={up}
        className="h-24 w-full max-w-[320px] touch-none rounded-lg border border-line-2 bg-white"
      />
      <div className="flex items-center gap-2 text-[12px] text-ink-4">
        <span>{blank ? "Sign above" : "Signed"}</span>
        {!blank && <button type="button" className="text-primary hover:underline" onClick={() => { setBlank(true); onCommit(""); }}>Clear</button>}
      </div>
    </div>
  );
}

export default function CustomFieldControl({ cf, value, onDraft, onCommit, members = [], id, inputClassName = "", disabled = false }) {
  const kind = controlKindOf(cf);
  const options = optionTexts(cf);
  const label = cf?.field_name || cf?.name || "Custom field";
  const placeholder = cf?.placeholder || "";
  const draft = onDraft || onCommit;
  const box = inputClassName;

  switch (kind) {
    case "textarea":
      return <textarea id={id} aria-label={label} disabled={disabled} placeholder={placeholder} value={value ?? ""} rows={2} onChange={(e) => draft(e.target.value)} onBlur={(e) => onCommit(e.target.value)} className={cn(box, "h-auto resize-y py-1.5 leading-5")} />;
    case "checkbox":
      return <input id={id} aria-label={label} disabled={disabled} type="checkbox" checked={value === true || value === "true"} onChange={(e) => onCommit(e.target.checked)} className="h-4 w-4 accent-[#2563eb]" />;
    case "select":
      return (
        <select id={id} aria-label={label} disabled={disabled} value={value ?? ""} onChange={(e) => onCommit(e.target.value)} className={box}>
          <option value="">{placeholder || "Not set"}</option>
          {value && !options.includes(String(value)) && <option value={value}>{String(value)}</option>}
          {options.map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      );
    case "radio":
      return (
        <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-x-3 gap-y-1 py-1">
          {options.map((o) => (
            <label key={o} className="inline-flex cursor-pointer items-center gap-1.5 text-[13px] text-ink-2">
              <input type="radio" disabled={disabled} name={id || label} checked={String(value ?? "") === o} onChange={() => onCommit(o)} className="h-3.5 w-3.5 accent-[#2563eb]" />
              {o}
            </label>
          ))}
          {value && <button type="button" className="text-[12px] text-ink-4 hover:text-ink" onClick={() => onCommit("")}>Clear</button>}
        </div>
      );
    case "multi": {
      const chosen = asList(value);
      return (
        <div role="group" aria-label={label} className="flex flex-wrap gap-x-3 gap-y-1 py-1">
          {options.map((o) => {
            const on = chosen.includes(o);
            return (
              <label key={o} className="inline-flex cursor-pointer items-center gap-1.5 text-[13px] text-ink-2">
                <input type="checkbox" disabled={disabled} checked={on} onChange={() => onCommit(on ? chosen.filter((x) => x !== o) : [...chosen, o])} className="h-3.5 w-3.5 accent-[#2563eb]" />
                {o}
              </label>
            );
          })}
          {chosen.filter((x) => !options.includes(x)).map((x) => <span key={x} className="text-[12px] text-ink-4">{x}</span>)}
        </div>
      );
    }
    case "textbox_list": {
      const v = isObj(value) ? value : {};
      const labels = options.length ? options : ["Value"];
      return (
        <div role="group" aria-label={label} className="space-y-1">
          {labels.map((l) => (
            <input
              key={l}
              aria-label={`${label}: ${l}`}
              disabled={disabled}
              placeholder={l}
              value={v[l] ?? ""}
              onChange={(e) => draft({ ...v, [l]: e.target.value })}
              onBlur={(e) => onCommit({ ...v, [l]: e.target.value })}
              className={box}
            />
          ))}
        </div>
      );
    }
    case "number":
    case "monetary":
      return (
        <div className="flex items-center gap-1.5">
          {kind === "monetary" && cf?.currency && <span className="text-[12px] font-medium text-ink-3">{cf.currency}</span>}
          <input id={id} aria-label={label} disabled={disabled} type="number" inputMode="decimal" step="any" placeholder={placeholder} value={value ?? ""} onChange={(e) => draft(e.target.value)} onBlur={(e) => onCommit(toNumber(e.target.value))} className={cn(box, "tabular-nums")} />
        </div>
      );
    case "date":
      return <input id={id} aria-label={label} disabled={disabled} type="date" value={String(value ?? "").slice(0, 10)} onChange={(e) => onCommit(e.target.value)} className={cn(box, "tabular-nums")} />;
    case "datetime":
      return <input id={id} aria-label={label} disabled={disabled} type="datetime-local" value={String(value ?? "").slice(0, 16)} onChange={(e) => onCommit(e.target.value)} className={cn(box, "tabular-nums")} />;
    case "user":
      return (
        <select id={id} aria-label={label} disabled={disabled} value={value ?? ""} onChange={(e) => onCommit(e.target.value)} className={box}>
          <option value="">Not set</option>
          {value && !members.some((m) => (m.id || m.uid) === value) && <option value={value}>{String(value)}</option>}
          {members.map((m) => <option key={m.id || m.uid} value={m.id || m.uid}>{m.name || m.full_name || m.email || m.id}</option>)}
        </select>
      );
    case "signature":
      return disabled
        ? (typeof value === "string" && value.startsWith("data:image/") ? <img src={value} alt={`${label} signature`} className="h-16 rounded border border-line bg-white" /> : <span className="text-[12px] text-ink-4">Not signed</span>)
        : <SignaturePad value={value} onCommit={onCommit} label={`${label} signature pad`} />;
    case "file": {
      const files = (Array.isArray(value) ? value : value ? [value] : []).map((f) => (isObj(f) ? f : { url: String(f), name: String(f).split("/").pop() }));
      return (
        <div className="space-y-1">
          {files.length === 0 && <span className="text-[12px] text-ink-4">No file</span>}
          {files.map((f, i) => (
            <div key={`${f.url}-${i}`} className="flex items-center gap-2 text-[13px]">
              <a href={f.url} target="_blank" rel="noreferrer noopener" className="truncate text-primary hover:underline">{f.name || f.url}</a>
              {!disabled && <button type="button" aria-label={`Remove ${f.name || "file"}`} className="text-[12px] text-ink-4 hover:text-red-500" onClick={() => onCommit(files.filter((_, j) => j !== i))}>Remove</button>}
            </div>
          ))}
          {!disabled && files.length < (Number(cf?.max_files) || 1) && (
            <input
              aria-label={`${label} file link`}
              type="url"
              placeholder="Paste a file link (https://…)"
              className={box}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                e.preventDefault();
                const url = e.currentTarget.value.trim();
                if (!/^https?:\/\//i.test(url)) return;
                e.currentTarget.value = "";
                onCommit([...files, { name: url.split("/").pop() || url, url }]);
              }}
            />
          )}
        </div>
      );
    }
    default: {
      const type = kind === "phone" ? "tel" : kind === "email" ? "email" : kind === "url" ? "url" : "text";
      return <input id={id} aria-label={label} disabled={disabled} type={type} autoComplete="off" placeholder={placeholder} value={typeof value === "object" && value !== null ? "" : value ?? ""} onChange={(e) => draft(e.target.value)} onBlur={(e) => onCommit(e.target.value)} className={box} />;
    }
  }
}
