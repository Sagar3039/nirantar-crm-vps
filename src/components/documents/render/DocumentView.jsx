/**
 * Renders a document (blocks + fields, see documentModel.js) on a white paper sheet. Used by the builder preview,
 * the public signing page (/sign/:token) and the PDF export (exportPdf.js).
 *
 *   mode "preview" fields are placeholders coloured by role.
 *   mode "sign"    the signer's own fields (recipientId -> role) are live: signature / initials open the
 *                  SignaturePad (or call signatureHandler(field) when given), date_signed fills in today, text /
 *                  date / checkbox are inputs. Other roles' fields show their value or "Waiting for <role>".
 *                  Optional pricing items can be switched on / off (value key: pricingKey(blockId, itemId)).
 *   mode "final"   every value; signatures with the signer's name and date underneath.
 *
 * onValueChange(fieldId, value) may be called several times in a row (one signature updates every field of that
 * kind), so the parent should use a functional state update. Each field is rendered inside
 * #docfield-<fieldId> [data-field-id]; its focusable control carries [data-field-focus] (for "Next field").
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { PenLine } from "lucide-react";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import SignaturePad from "./SignaturePad";
import { fieldsForRole } from "../documentModel";
import {
  MAX_TEXT_LENGTH, effectivePricing, fontStack, formatDate, formatMoney, isFieldFilled, normalizeSignature, pricingKey,
  readValue, safeUrl, sanitizeHtml, todayIso,
} from "./renderModel";

const EMPTY = Object.freeze({});
// keys of the documents namespace (labels of the editor's field kinds)
const KIND_LABEL = { signature: "editor.model.menu.signature", initials: "editor.model.menu.initials", date_signed: "editor.model.menu.date_signed", text: "editor.model.field.text", date: "editor.model.field.date", checkbox: "editor.model.menu.checkbox" };

const DOC_CSS = `
.docv{color:#1f2937;color-scheme:light;font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;font-size:15px;line-height:1.65;overflow-wrap:break-word;text-align:left}
.docv-sheet{background:#fff;max-width:816px;margin:0 auto;border-radius:6px;padding:56px 64px;box-shadow:0 1px 2px rgba(0,0,0,.25),0 18px 48px -16px rgba(0,0,0,.55)}
@media (max-width:640px){.docv-sheet{padding:28px 18px;border-radius:4px}}
.docv-print{background:#fff;width:100%;box-sizing:border-box;padding:0 56px}
.docv-block+.docv-block{margin-top:14px}
.docv-empty{color:#6b7280;text-align:center;padding:40px 0}
.docv-h1,.docv-h2,.docv-h3{color:#111827;margin:0;line-height:1.3}
.docv-h1{font-size:28px;font-weight:700;letter-spacing:-.01em}
.docv-h2{font-size:21px;font-weight:650;margin-top:6px}
.docv-h3{font-size:17px;font-weight:600;margin-top:4px}
.docv-rich p{margin:0 0 .75em}.docv-rich>:last-child{margin-bottom:0}
.docv-rich h1{font-size:1.75em;font-weight:700;margin:.6em 0 .35em;color:#111827;line-height:1.3}
.docv-rich h2{font-size:1.4em;font-weight:650;margin:.6em 0 .35em;color:#111827;line-height:1.3}
.docv-rich h3{font-size:1.18em;font-weight:600;margin:.5em 0 .3em;color:#111827}
.docv-rich h4,.docv-rich h5,.docv-rich h6{font-weight:600;margin:.5em 0 .3em}
.docv-rich ul{list-style:disc;padding-left:1.5em;margin:0 0 .75em}
.docv-rich ol{list-style:decimal;padding-left:1.5em;margin:0 0 .75em}
.docv-rich li{margin:.15em 0}
.docv-rich a{color:#2563eb;text-decoration:underline}
.docv-rich strong,.docv-rich b{font-weight:700}.docv-rich em,.docv-rich i{font-style:italic}
.docv-rich u{text-decoration:underline}.docv-rich s,.docv-rich strike,.docv-rich del{text-decoration:line-through}
.docv-rich blockquote{border-left:3px solid #d1d5db;padding-left:1em;color:#4b5563;margin:0 0 .75em}
.docv-rich code,.docv-rich pre{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.9em;background:#f3f4f6;border-radius:4px}
.docv-rich code{padding:.1em .3em}.docv-rich pre{padding:.75em 1em;white-space:pre-wrap;margin:0 0 .75em}
.docv-rich img{max-width:100%;height:auto}
.docv-rich hr{border:0;border-top:1px solid #e5e7eb;margin:1em 0}
.docv-rich table{border-collapse:collapse;width:100%;margin:0 0 .75em}
.docv-rich td,.docv-rich th{border:1px solid #e5e7eb;padding:6px 8px;vertical-align:top}
.docv .ql-align-center{text-align:center}.docv .ql-align-right{text-align:right}.docv .ql-align-justify{text-align:justify}
.docv .ql-indent-1{padding-left:3em}.docv .ql-indent-2{padding-left:6em}.docv .ql-indent-3{padding-left:9em}.docv .ql-indent-4{padding-left:12em}
.docv .ql-size-small{font-size:.75em}.docv .ql-size-large{font-size:1.5em}.docv .ql-size-huge{font-size:2.5em}
.docv .ql-font-serif{font-family:Georgia,"Times New Roman",serif}.docv .ql-font-monospace{font-family:ui-monospace,Menlo,Consolas,monospace}
.docv-img{display:block;max-width:100%;height:auto;margin:0 auto;border-radius:4px}
.docv-img-half{max-width:50%}
@media (max-width:640px){.docv-img-half{max-width:100%}}
.docv-img-missing{display:flex;align-items:center;justify-content:center;height:120px;border:1.5px dashed #cbd5e1;border-radius:6px;color:#94a3b8;font-size:13px}
.docv-scroll{overflow-x:auto}
.docv-print .docv-scroll{overflow:visible}
.docv-table{border-collapse:collapse;width:100%;font-size:14px}
.docv-table th,.docv-table td{border-bottom:1px solid #e5e7eb;padding:8px 10px;text-align:left;vertical-align:top}
.docv-table th{font-size:12px;font-weight:600;color:#4b5563;background:#f9fafb;text-transform:none}
.docv-table-grid td,.docv-table-grid th{border:1px solid #e5e7eb}
.docv-num{text-align:right!important;white-space:nowrap}
.docv-item-name{font-weight:600;color:#111827;display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.docv-item-name label{display:inline-flex;align-items:center;gap:8px;cursor:pointer}
.docv-item-name input{width:18px;height:18px;accent-color:#2563eb}
.docv-item-desc{color:#6b7280;font-size:13px;margin-top:2px;white-space:pre-line}
.docv-optional{font-size:11px;font-weight:600;color:#6b7280;border:1px solid #d1d5db;border-radius:999px;padding:0 6px;line-height:16px}
.docv-excluded td{color:#9ca3af}.docv-excluded .docv-item-name{color:#9ca3af}
.docv-totals{margin:10px 0 0 auto;max-width:300px;font-size:14px}
.docv-totals div{display:flex;justify-content:space-between;gap:16px;padding:3px 10px}
.docv-totals dt{color:#4b5563}.docv-totals dd{margin:0;font-variant-numeric:tabular-nums}
.docv-total{border-top:1px solid #d1d5db;margin-top:4px;padding-top:6px!important;font-weight:700;color:#111827;font-size:15px}
.docv-hr{border:0;border-top:1px solid #e5e7eb;margin:8px 0}
.docv-pagebreak{display:flex;align-items:center;gap:10px;color:#9ca3af;font-size:11px;text-transform:uppercase;letter-spacing:.08em;margin:18px 0}
.docv-pagebreak:before,.docv-pagebreak:after{content:"";flex:1;border-top:1px dashed #d1d5db}
.docv-field{margin:4px 0;max-width:100%;scroll-margin:120px}
.docv-field-label{display:flex;align-items:center;flex-wrap:wrap;gap:6px;font-size:12px;font-weight:600;color:#4b5563;margin-bottom:4px}
.docv-req{color:#dc2626}
.docv-role{font-weight:500;font-size:11px;border-radius:999px;padding:0 6px;line-height:16px;border:1px solid currentColor}
.docv-placeholder{display:inline-flex;flex-direction:column;justify-content:center;gap:2px;min-width:220px;max-width:100%;min-height:52px;padding:8px 12px;border:1.5px dashed;border-radius:6px;font-size:13px;font-weight:600;box-sizing:border-box}
.docv-placeholder small{font-weight:500;font-size:11.5px;opacity:.85}
.docv-field-sig .docv-placeholder{min-height:72px;min-width:260px}
.docv-sign-btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-width:240px;max-width:100%;min-height:72px;padding:6px 14px;border:2px solid;border-radius:6px;font-weight:600;font-size:14px;color:#1f2937;cursor:pointer;box-sizing:border-box;transition:box-shadow .15s}
.docv-sign-btn:hover{box-shadow:0 0 0 3px rgba(37,99,235,.15)}
.docv-sign-btn svg{width:18px;height:18px}
.docv-input{display:block;width:100%;max-width:420px;border:1.5px solid #cbd5e1;border-radius:6px;padding:8px 10px;font-size:16px;line-height:1.4;color:#111827;background:#fff;box-sizing:border-box}
.docv-sign-btn:focus-visible,.docv-input:focus-visible,.docv-check input:focus-visible,.docv-item-name input:focus-visible{outline:3px solid #2563eb;outline-offset:2px}
.docv-invalid{border-color:#dc2626!important;box-shadow:0 0 0 3px rgba(220,38,38,.15)}
.docv-error{color:#b91c1c;font-size:12.5px;margin-top:4px}
.docv-hint{color:#6b7280;font-size:12px;margin-top:2px}
.docv-waiting{display:inline-flex;align-items:center;min-width:220px;max-width:100%;min-height:48px;padding:8px 12px;border:1.5px dashed #cbd5e1;border-radius:6px;color:#6b7280;font-size:13px;background:#f8fafc;box-sizing:border-box}
.docv-sig{display:inline-block;min-width:240px;max-width:100%;border-bottom:1px solid #9ca3af;padding-bottom:4px}
.docv-sig-img{display:block;max-height:64px;max-width:280px;object-fit:contain}
.docv-field-initials .docv-sig-img{max-height:44px;max-width:140px}
.docv-sig-text{display:block;font-size:34px;line-height:1.25;color:#0f172a;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.docv-field-initials .docv-sig-text{font-size:26px}
.docv-field-initials .docv-sig,.docv-field-initials .docv-sign-btn,.docv-field-initials .docv-placeholder{min-width:120px}
.docv-sig-meta{font-size:11.5px;color:#6b7280;margin-top:4px;line-height:1.4}
.docv-static{display:inline-block;min-width:160px;max-width:100%;padding:2px 0;border-bottom:1px solid #e5e7eb;color:#111827;white-space:pre-wrap}
.docv-check{display:inline-flex;align-items:flex-start;gap:10px;font-size:15px;cursor:pointer}
.docv-check input{width:20px;height:20px;margin-top:2px;accent-color:#2563eb;flex-shrink:0}
.docv-box{display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;width:17px;height:17px;margin-top:3px;border:1.5px solid #6b7280;border-radius:3px;font-size:13px;line-height:1;color:#111827;font-weight:700}
`;

function tint(color, alpha) {
  const m = /^#([0-9a-f]{6})$/i.exec(String(color || ""));
  if (!m) return "transparent";
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

function RichText({ html }) {
  const clean = useMemo(() => sanitizeHtml(html), [html]);
  // Safe to inject: sanitizeHtml keeps only allowlisted tags / attributes / URLs.
  return <div className="docv-rich" dangerouslySetInnerHTML={{ __html: clean }} />;
}

function ImageBlock({ block, mode, forPrint }) {
  const { t } = useTranslation("documents");
  const src = safeUrl(block.url, { image: true });
  if (!src) return mode === "preview" ? <div className="docv-img-missing">{t("editor.model.menu.image")}</div> : null;
  return (
    <img
      src={src}
      alt={block.alt || ""}
      loading={forPrint ? "eager" : "lazy"}
      className={cn("docv-img", block.width === "half" && "docv-img-half")}
    />
  );
}

function TableBlock({ block }) {
  // In memory rows are string[]; stored / server-sent rows may be { cells } objects.
  const rows = (Array.isArray(block.rows) ? block.rows : []).map((r) => (Array.isArray(r) ? r : Array.isArray(r?.cells) ? r.cells : []));
  if (!rows.length) return null;
  const [head, ...body] = block.header ? rows : [null, ...rows];
  return (
    <div className="docv-scroll">
      <table className="docv-table docv-table-grid">
        {head ? (
          <thead>
            <tr>{head.map((c, i) => <th key={i} scope="col">{String(c ?? "")}</th>)}</tr>
          </thead>
        ) : null}
        <tbody>
          {body.map((r, ri) => (
            <tr key={ri}>{(Array.isArray(r) ? r : []).map((c, ci) => <td key={ci}>{String(c ?? "")}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PricingBlock({ block, values, currency, canToggle, onToggle }) {
  const { t } = useTranslation("documents");
  const priced = effectivePricing(block, values);
  const cur = block.currency || currency || "USD";
  const tot = priced.totals;
  const tax = Number(block.tax_percent) || 0;
  if (!priced.items.length) return <p className="docv-hint">{t("render.noItems")}</p>;
  return (
    <div>
      <div className="docv-scroll">
        <table className="docv-table">
          <thead>
            <tr>
              <th scope="col">{t("editor.pricing.item")}</th>
              <th scope="col" className="docv-num">{t("editor.pricing.qty")}</th>
              <th scope="col" className="docv-num">{t("editor.pricing.price")}</th>
              <th scope="col" className="docv-num">{t("editor.pricing.amount")}</th>
            </tr>
          </thead>
          <tbody>
            {priced.items.map((item, idx) => {
              const included = !item.optional || item.selected;
              const qty = Number(item.quantity) || 0;
              const price = Number(item.unit_price) || 0;
              const name = item.name || "Item";
              return (
                <tr key={item.id || idx} className={included ? undefined : "docv-excluded"}>
                  <td>
                    <div className="docv-item-name">
                      {item.optional && canToggle ? (
                        <label>
                          <input
                            type="checkbox"
                            checked={!!item.selected}
                            onChange={(e) => onToggle(pricingKey(block.id, item.id), e.target.checked)}
                          />
                          <span>{name}</span>
                        </label>
                      ) : (
                        <span>{name}</span>
                      )}
                      {item.optional ? <span className="docv-optional">{included ? t("editor.pricing.optional") : t("render.optionalOut")}</span> : null}
                    </div>
                    {item.description ? <div className="docv-item-desc">{String(item.description)}</div> : null}
                  </td>
                  <td className="docv-num">{qty}</td>
                  <td className="docv-num">{formatMoney(price, cur)}</td>
                  <td className="docv-num">{included ? formatMoney(qty * price, cur) : "-"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {block.show_total !== false ? (
        <dl className="docv-totals" aria-live={canToggle ? "polite" : undefined}>
          <div><dt>{t("editor.pricing.subtotal")}</dt><dd>{formatMoney(tot.subtotal, cur)}</dd></div>
          {tot.discount > 0 ? <div><dt>{t("editor.pricing.discount")}</dt><dd>-{formatMoney(tot.discount, cur)}</dd></div> : null}
          {tax > 0 ? <div><dt>{t("editor.pricing.taxN", { n: tax })}</dt><dd>{formatMoney(tot.tax, cur)}</dd></div> : null}
          <div className="docv-total"><dt>{t("editor.pricing.total")}</dt><dd>{formatMoney(tot.total, cur)}</dd></div>
        </dl>
      ) : null}
    </div>
  );
}

function SignatureMark({ sig, alt }) {
  if (sig.kind === "image") return <img src={sig.src} alt={alt} className="docv-sig-img" />;
  return (
    <span className="docv-sig-text" style={{ fontFamily: fontStack(sig.font) }}>
      {sig.text}
    </span>
  );
}

/** A filled-in value as it appears on the signed copy. */
function FilledValue({ field, raw, signer, label }) {
  const { t } = useTranslation("documents");
  const value = readValue(raw).value;
  if (field.kind === "signature" || field.kind === "initials") {
    const sig = normalizeSignature(value);
    return (
      <div>
        <div className="docv-sig">{sig ? <SignatureMark sig={sig} alt={t("render.sigOf", { label, name: signer?.name || t("render.signerLower") })} /> : null}</div>
        {signer?.name || signer?.date ? (
          <div className="docv-sig-meta">
            {signer?.name ? <div>{signer.name}</div> : null}
            {signer?.date ? <div>{formatDate(signer.date)}</div> : null}
          </div>
        ) : null}
      </div>
    );
  }
  if (field.kind === "checkbox") {
    const on = value === true || value === "true";
    return (
      <div className="docv-check" style={{ cursor: "default" }}>
        <span className="docv-box" role="img" aria-label={on ? t("render.checked") : t("render.unchecked")}>{on ? "✓" : ""}</span>
        <span>{label}</span>
      </div>
    );
  }
  if (field.kind === "date" || field.kind === "date_signed") return <span className="docv-static">{formatDate(value) || String(value)}</span>;
  return <span className="docv-static">{String(value)}</span>;
}

function FieldBlock({ field, mode, mine, viewerRole, role, raw, signer, error, onChange, onSign, forPrint }) {
  const { t } = useTranslation("documents");
  const color = role?.color || "#64748b";
  const roleLabel = role?.label || t("render.signer");
  const label = field.label || (KIND_LABEL[field.kind] ? t(KIND_LABEL[field.kind]) : t("editor.model.fieldWord"));
  const isSig = field.kind === "signature" || field.kind === "initials";
  const inputId = `docinput-${field.id}`;
  const errId = error ? `docerr-${field.id}` : undefined;
  const value = readValue(raw).value;
  const filled = isFieldFilled(field, raw);
  const wrap = {
    id: forPrint ? undefined : `docfield-${field.id}`,
    "data-field-id": field.id,
    "data-field-kind": field.kind,
    className: cn("docv-field", isSig && "docv-field-sig", field.kind === "initials" && "docv-field-initials"),
  };
  const req = field.required ? <span className="docv-req" aria-hidden="true">*</span> : null;
  const errorEl = error ? <p id={errId} className="docv-error">{error}</p> : null;

  if (mode === "preview") {
    return (
      <div {...wrap}>
        <div className="docv-placeholder" style={{ borderColor: color, background: tint(color, 0.08), color }}>
          <span>{label}{field.required ? " *" : ""}</span>
          <small>{roleLabel}{field.placeholder ? ` · ${field.placeholder}` : ""}</small>
        </div>
      </div>
    );
  }

  if (mode === "sign" && mine) {
    if (isSig) {
      const sig = normalizeSignature(value);
      const action = field.kind === "initials" ? t("render.addInitials") : t("render.clickToSign");
      return (
        <div {...wrap}>
          <div className="docv-field-label">{label}{req}</div>
          <button
            type="button"
            data-field-focus
            onClick={() => onSign(field)}
            aria-label={sig ? t("render.sigAdded", { label }) : t(field.kind === "initials" ? (field.required ? "render.toInitialsReq" : "render.toInitials") : (field.required ? "render.toSignReq" : "render.toSign"), { label })}
            aria-invalid={error ? true : undefined}
            aria-describedby={errId}
            className={cn("docv-sign-btn", error && "docv-invalid")}
            style={{ borderColor: color, background: sig ? "#fff" : "#fef9c3" }}
          >
            {sig ? <SignatureMark sig={sig} alt="" /> : (<><PenLine aria-hidden="true" />{action}</>)}
          </button>
          {errorEl}
        </div>
      );
    }
    if (field.kind === "date_signed") {
      return (
        <div {...wrap}>
          <div className="docv-field-label">{label}</div>
          <span className="docv-static" data-field-focus tabIndex={-1}>{formatDate(value || todayIso())}</span>
          <p className="docv-hint">{t("render.autoDate")}</p>
        </div>
      );
    }
    if (field.kind === "checkbox") {
      return (
        <div {...wrap}>
          <label className="docv-check">
            <input
              type="checkbox"
              data-field-focus
              checked={value === true || value === "true"}
              onChange={(e) => onChange(field.id, e.target.checked)}
              aria-required={field.required || undefined}
              aria-invalid={error ? true : undefined}
              aria-describedby={errId}
              className={cn(error && "docv-invalid")}
            />
            <span>{label}{req}</span>
          </label>
          {errorEl}
        </div>
      );
    }
    return (
      <div {...wrap}>
        <label htmlFor={inputId} className="docv-field-label">{label}{req}</label>
        <input
          id={inputId}
          data-field-focus
          type={field.kind === "date" ? "date" : "text"}
          value={typeof value === "string" ? value : value == null ? "" : String(value)}
          onChange={(e) => onChange(field.id, e.target.value)}
          placeholder={field.kind === "date" ? undefined : field.placeholder || ""}
          maxLength={field.kind === "text" ? MAX_TEXT_LENGTH : undefined}
          aria-required={field.required || undefined}
          aria-invalid={error ? true : undefined}
          aria-describedby={errId}
          className={cn("docv-input", error && "docv-invalid")}
          style={error ? undefined : { borderColor: tint(color, 0.6) }}
        />
        {errorEl}
      </div>
    );
  }

  // Someone else's field while signing, or the finished copy.
  const showLabel = field.kind !== "checkbox" || (!filled && mode === "sign");
  return (
    <div {...wrap}>
      {showLabel ? (
        <div className="docv-field-label">
          {label}
          {mode === "sign" ? <span className="docv-role" style={{ color }}>{roleLabel}</span> : null}
        </div>
      ) : null}
      {filled ? (
        <FilledValue field={field} raw={raw} signer={signer} label={label} />
      ) : mode === "sign" ? (
        <div className="docv-waiting">{viewerRole || t("render.waiting", { role: roleLabel })}</div>
      ) : field.kind === "checkbox" ? (
        <FilledValue field={field} raw={false} signer={null} label={label} />
      ) : isSig ? (
        <div className="docv-sig"><span className="docv-hint">{t("render.model.cert.notSigned")}</span></div>
      ) : (
        <span className="docv-static">-</span>
      )}
    </div>
  );
}

export default function DocumentView({
  doc,
  mode = "preview",
  recipientId,
  roleId,
  values,
  onValueChange,
  signatureHandler,
  currency,
  errors,
  forPrint = false,
  className,
}) {
  const { t } = useTranslation("documents");
  const blocks = useMemo(() => (Array.isArray(doc?.blocks) ? doc.blocks : []), [doc?.blocks]);
  const roles = doc?.roles || [];
  const recipients = doc?.recipients || [];
  const vals = values || EMPTY;
  const me = recipients.find((r) => r.id === recipientId) || null;
  const myRoleId = mode === "sign" ? roleId || me?.role_id || null : null;
  const interactive = mode === "sign" && !!myRoleId && typeof onValueChange === "function";
  const [pad, setPad] = useState(null);

  // date_signed is never typed: it is today's date for the signer (the server stamps the real time).
  useEffect(() => {
    if (!interactive) return;
    const today = todayIso();
    for (const f of fieldsForRole(blocks, myRoleId)) {
      if (f.kind === "date_signed" && !readValue(vals[f.id]).value) onValueChange(f.id, today);
    }
  }, [interactive, blocks, myRoleId, vals, onValueChange]);

  const change = useCallback((id, v) => { if (interactive) onValueChange(id, v); }, [interactive, onValueChange]);

  /** One adopted signature: keep every filled field of the same kind in step (the server applies one). */
  const applySignature = (field, value) => {
    onValueChange(field.id, value);
    for (const f of fieldsForRole(blocks, myRoleId)) {
      if (f.id !== field.id && f.kind === field.kind && normalizeSignature(vals[f.id])) onValueChange(f.id, value);
    }
  };

  const onSign = async (field) => {
    if (!interactive) return;
    if (signatureHandler) {
      const v = await signatureHandler(field);
      if (v) applySignature(field, v);
      return;
    }
    if (!normalizeSignature(vals[field.id])) {
      const adopted = fieldsForRole(blocks, myRoleId).find((f) => f.id !== field.id && f.kind === field.kind && normalizeSignature(vals[f.id]));
      if (adopted) {
        onValueChange(field.id, readValue(vals[adopted.id]).value);
        return;
      }
    }
    setPad({ field, kind: field.kind === "initials" ? "initials" : "signature" });
  };

  const roleOf = (id) => roles.find((r) => r.id === id) || null;
  const signerFor = (field, raw) => {
    const { recipientId: rid, at } = readValue(raw);
    const r = (rid && recipients.find((x) => x.id === rid)) || recipients.find((x) => x.role_id === field.role_id) || null;
    return { name: r?.name || "", date: at || r?.signed_at || null };
  };

  const renderBlock = (b) => {
    switch (b.type) {
      case "heading": {
        const level = [1, 2, 3].includes(Number(b.level)) ? Number(b.level) : 2;
        const Tag = `h${level}`;
        return <Tag className={`docv-h${level}`}>{String(b.text ?? "")}</Tag>;
      }
      case "text":
        return <RichText html={b.html} />;
      case "image":
        return <ImageBlock block={b} mode={mode} forPrint={forPrint} />;
      case "table":
        return <TableBlock block={b} />;
      case "pricing":
        return (
          <PricingBlock
            block={b}
            values={vals}
            currency={currency}
            canToggle={interactive && !forPrint}
            onToggle={change}
          />
        );
      case "field": {
        if (!b.field) return null;
        const f = b.field;
        return (
          <FieldBlock
            field={f}
            mode={mode}
            mine={interactive && f.role_id === myRoleId}
            viewerRole={myRoleId && f.role_id === myRoleId ? (me?.status === "signed" ? "Left blank" : "For you to fill in") : ""}
            role={roleOf(f.role_id)}
            raw={vals[f.id]}
            signer={signerFor(f, vals[f.id])}
            error={errors?.[f.id] || ""}
            onChange={change}
            onSign={onSign}
            forPrint={forPrint}
          />
        );
      }
      case "divider":
        return <hr className="docv-hr" />;
      case "page_break":
        return forPrint
          ? <div data-page-break="true" style={{ height: 0 }} />
          : <div role="separator" aria-label={t("editor.model.menu.page_break")} className="docv-pagebreak">{mode === "preview" ? t("editor.model.menu.page_break") : ""}</div>;
      default:
        return null;
    }
  };

  return (
    <article className={cn("docv", forPrint ? "docv-print" : "docv-sheet", className)} aria-label={doc?.name || t("render.model.fileName")}>
      <style>{DOC_CSS}</style>
      {blocks.length === 0 ? (
        <p className="docv-empty">{t("render.empty")}</p>
      ) : (
        blocks.map((b, i) => (
          <div key={b.id || i} data-doc-block={b.type} className="docv-block">
            {renderBlock(b)}
          </div>
        ))
      )}
      {pad ? (
        <SignaturePad
          open
          onOpenChange={(o) => { if (!o) setPad(null); }}
          kind={pad.kind}
          defaultName={me?.name || ""}
          onAdopt={(v) => applySignature(pad.field, v)}
        />
      ) : null}
    </article>
  );
}
