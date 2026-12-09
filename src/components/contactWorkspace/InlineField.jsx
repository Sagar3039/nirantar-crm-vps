/**
 * One field of the contact panel, edited in place like GHL: the value is a button; a click (or Enter / Space) turns it
 * into an input; Enter or leaving the field saves, Esc cancels and puts the old value back. While it saves the new value
 * already shows; a small tick says it was saved, and a failed save shows the old value again with the reason.
 *
 *   <InlineField label="Email" value={v} editor="email" validate={(v) => msg} onSave={async (v) => ({ ok, message })} />
 *
 * editor: text | email | tel | url | date | select | textarea | custom. "custom" renders renderEditor({ value, onDraft,
 * onCommit, id, inputClassName }) (a custom field control or the phone box); its own commits save without closing, and
 * leaving it closes it.
 */
import { useEffect, useId, useRef, useState } from "react";
import { Check, Loader2, Pencil } from "lucide-react";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";

export const panelInput =
  "h-8 w-full rounded-lg border border-line-2 bg-surface-1 px-2.5 text-[13px] text-ink placeholder:text-ink-4 transition-[border-color,box-shadow] focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25";

const SAVED_MS = 1800;

export default function InlineField({
  label,
  value,
  display, // what the button shows (a formatted value); defaults to the value
  editor = "text",
  options = [], // select: [{ value, label }]
  placeholder = "",
  required = false,
  validate, // (value) => error text, "" when fine
  onSave, // async (value) => { ok, message? }
  renderEditor,
  autoComplete,
  action = null, // a small control beside the label (e.g. "+" for another email)
  hint = null, // a line under the value
  disabled = false,
  testId,
}) {
  const { t } = useTranslation("conversations");
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value ?? "");
  const [status, setStatus] = useState("idle"); // idle | saving | saved | error
  const [error, setError] = useState("");
  const draftRef = useRef(value ?? "");
  const viewRef = useRef(null);
  const wrapRef = useRef(null);
  const refocus = useRef(false);
  const savedTimer = useRef(null);
  const open = useRef(false); // editing, for the blur that follows a select's change (already closed by then)
  const lastSent = useRef(null); // the value this edit already saved (a control's own commit, then leaving it)

  useEffect(() => () => clearTimeout(savedTimer.current), []);
  // Back to the value after Enter / Esc, so keyboard users stay on the field.
  useEffect(() => {
    if (!editing && refocus.current) { refocus.current = false; viewRef.current?.focus(); }
  }, [editing]);
  // The custom editors (no autoFocus prop): focus their first control.
  useEffect(() => {
    if (editing && editor === "custom") wrapRef.current?.querySelector("input, select, textarea, button, [tabindex]")?.focus();
  }, [editing, editor]);

  const setDraftValue = (v) => { draftRef.current = v; setDraft(v); if (error) setError(""); };

  const start = () => {
    if (disabled) return;
    draftRef.current = value ?? "";
    setDraft(value ?? "");
    setError("");
    open.current = true;
    lastSent.current = JSON.stringify(value ?? "");
    setEditing(true);
  };

  const cancel = () => {
    open.current = false;
    refocus.current = true;
    setError("");
    setEditing(false);
  };

  const save = async (next, { close = true, keyboard = false } = {}) => {
    if (!open.current) return;
    const v = next;
    const same = JSON.stringify(v ?? "") === lastSent.current;
    const problem = !same && validate ? validate(v) : "";
    if (problem) { setError(problem); return; }
    if (close) { open.current = false; refocus.current = keyboard; setEditing(false); }
    if (same) return;
    lastSent.current = JSON.stringify(v ?? "");
    setStatus("saving");
    let r;
    try { r = await onSave?.(v); } catch (e) { r = { ok: false, message: e?.message }; }
    if (r && r.ok === false) {
      lastSent.current = JSON.stringify(value ?? ""); // the same value may be tried again
      setStatus("error");
      setError(r.message || t("panel.inline.save_failed"));
      return;
    }
    setStatus("saved");
    clearTimeout(savedTimer.current);
    savedTimer.current = setTimeout(() => setStatus("idle"), SAVED_MS);
  };

  const keys = (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); cancel(); return; }
    if (e.key === "Enter" && (editor !== "textarea" || e.metaKey || e.ctrlKey)) { e.preventDefault(); save(draftRef.current, { keyboard: true }); }
  };

  // Leaving a wrapper editor (custom / phone) closes it, saving what was typed.
  const leaveWrapper = (e) => {
    if (wrapRef.current && e.relatedTarget && wrapRef.current.contains(e.relatedTarget)) return;
    // portalled pickers (a date / select popover) are outside the wrapper but still part of the editor
    if (e.relatedTarget?.closest?.("[data-radix-popper-content-wrapper], [role='listbox'], [role='dialog']")) return;
    save(draftRef.current);
  };

  const shown = display ?? (Array.isArray(value) ? value.join(", ") : value);
  const empty = shown === undefined || shown === null || shown === "";
  const labelId = `${id}-label`;
  // Stable hooks for tests: contact-<key> on the shown value, contact-<key>-editor on the editor.
  const valueTestId = testId ? `contact-${testId}` : undefined;
  const editorTestId = testId ? `contact-${testId}-editor` : undefined;
  const errorId = `${id}-error`;

  let input = null;
  if (editing) {
    const common = {
      id,
      "aria-labelledby": labelId,
      "aria-invalid": Boolean(error) || undefined,
      "aria-describedby": error ? errorId : undefined,
      "data-testid": editorTestId,
      onKeyDown: keys,
      className: cn(panelInput, error && "border-red-500/60"),
    };
    if (editor === "select") {
      input = (
        <select {...common} autoFocus value={draft ?? ""} onChange={(e) => { setDraftValue(e.target.value); save(e.target.value); }} onBlur={() => save(draftRef.current)} className={cn(common.className, "cursor-pointer")}>
          <option value="">{placeholder || t("panel.inline.not_set")}</option>
          {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      );
    } else if (editor === "textarea") {
      input = <textarea {...common} autoFocus rows={3} value={draft ?? ""} placeholder={placeholder} onChange={(e) => setDraftValue(e.target.value)} onBlur={() => save(draftRef.current)} className={cn(common.className, "h-auto resize-y py-1.5 leading-5")} />;
    } else if (editor === "custom") {
      input = (
        <div ref={wrapRef} onKeyDown={keys} onBlur={leaveWrapper} aria-labelledby={labelId} role="group" data-testid={editorTestId}>
          {renderEditor?.({
            id,
            value: draft,
            inputClassName: cn(panelInput, error && "border-red-500/60"),
            onDraft: setDraftValue,
            onCommit: (v) => { setDraftValue(v); save(v, { close: false }); },
          })}
        </div>
      );
    } else {
      const type = editor === "tel" ? "tel" : editor === "email" ? "email" : editor === "url" ? "url" : editor === "date" ? "date" : "text";
      input = (
        <input
          {...common}
          autoFocus
          type={type}
          inputMode={editor === "email" ? "email" : editor === "tel" ? "tel" : editor === "url" ? "url" : undefined}
          autoComplete={autoComplete || "off"}
          spellCheck={editor === "text" ? undefined : false}
          placeholder={placeholder}
          value={draft ?? ""}
          onChange={(e) => setDraftValue(e.target.value)}
          onBlur={() => save(draftRef.current)}
        />
      );
    }
  }

  return (
    <div className="group/field space-y-1" data-field={testId}>
      <div className="flex min-h-[18px] items-center justify-between gap-2">
        <span id={labelId} className="text-[12px] font-medium text-ink-3">
          {label}{required && <span aria-hidden="true" className="ml-0.5 text-red-400">*</span>}
        </span>
        <span className="flex items-center gap-1">
          <span aria-live="polite" className="inline-flex items-center">
            {status === "saving" && <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin text-ink-4" />}
            {status === "saved" && (
              <span className="inline-flex items-center gap-0.5 text-[11px] text-emerald-400" data-saved="">
                <Check aria-hidden="true" className="h-3 w-3" />{t("panel.inline.saved")}
              </span>
            )}
          </span>
          {action}
        </span>
      </div>
      {editing ? input : (
        <button
          ref={viewRef}
          type="button"
          data-inline-value=""
          data-testid={valueTestId}
          onClick={start}
          disabled={disabled}
          aria-describedby={error ? errorId : undefined}
          aria-label={t("panel.inline.edit", { label, value: empty ? t("panel.inline.empty") : String(shown) })}
          className={cn(
            "flex min-h-8 w-full items-center gap-2 rounded-lg border border-transparent px-2.5 py-1 text-left text-[13px] transition-colors",
            "hover:border-line-2 hover:bg-surface-2 focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25",
            disabled && "cursor-default opacity-70 hover:border-transparent hover:bg-transparent",
          )}
        >
          <span className={cn("min-w-0 flex-1 break-words", empty ? "text-ink-4" : "text-ink")}>{empty ? (placeholder || t("panel.inline.empty")) : shown}</span>
          {!disabled && <Pencil aria-hidden="true" className="h-3 w-3 shrink-0 text-ink-4 opacity-0 transition-opacity group-hover/field:opacity-100" />}
        </button>
      )}
      {error && <p id={errorId} role="alert" className="text-[11.5px] text-red-400">{error}</p>}
      {hint}
    </div>
  );
}
