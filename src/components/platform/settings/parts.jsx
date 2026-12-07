/**
 * Pieces every Platform Settings section is built from: the save bar, unsaved-changes tracking,
 * switch rows, a write-only secret field with "Replace", and copy rows. See src/pages/platform/PlatformSettings.jsx.
 */
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from "react";
import { Check, Copy, KeyRound, Loader2, RefreshCw, Save, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";

// ------------------------------------------------------------------------------------------- unsaved changes --

/**
 * Which sections have changes that are not saved yet. The page asks before switching away from one, and
 * useAbandonGuard asks before leaving the page or closing the tab.
 */
export const DirtyContext = createContext({ report: () => {}, dirty: {} });

/** A section reports whether it has unsaved changes; it is forgotten when the section closes. */
export function useReportDirty(key, isDirty) {
  const { report } = useContext(DirtyContext);
  useEffect(() => { report(key, Boolean(isDirty)); }, [key, isDirty, report]);
  useEffect(() => () => report(key, false), [key, report]);
}

export function useDirtyRegistry() {
  const [dirty, setDirty] = useState({});
  const report = useCallback((key, on) => {
    setDirty((d) => (Boolean(d[key]) === on ? d : { ...d, [key]: on }));
  }, []);
  return { dirty, report, any: Object.values(dirty).some(Boolean) };
}

// ---------------------------------------------------------------------------------------------- frame --

/**
 * The footer of a form: what is not saved yet, Discard, Save. Sticks to the bottom of the screen while there are
 * changes, so Save is always in reach on long forms.
 */
export function SaveBar({ dirty, saving, onDiscard, saveText, savedText, disabled = false, hint }) {
  const { t } = useTranslation("platform");
  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-3",
        dirty && "sticky bottom-0 z-10 rounded-b-xl bg-surface-1 shadow-[0_-8px_24px_var(--shade-50)]"
      )}
    >
      <p role="status" aria-live="polite" className={cn("text-[12.5px]", dirty ? "text-amber-300" : "text-ink-3")}>
        {dirty ? t("settings.parts.unsaved") : hint || savedText || t("settings.parts.all_saved")}
      </p>
      <div className="flex items-center gap-2">
        <Button type="button" variant="ghost" disabled={!dirty || saving} onClick={onDiscard}>{t("settings.parts.discard")}</Button>
        <Button type="submit" disabled={saving || disabled}>
          {saving ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Save aria-hidden="true" />}
          {saving ? t("common:status.saving") : saveText || t("common:actions.save_changes")}
        </Button>
      </div>
    </div>
  );
}

/**
 * A setting with a switch: label and help on the left, the switch on the right. The label (the switch's name) toggles
 * it too; the help text is its description, so screen readers hear a short name and then the details.
 */
export function SwitchRow({ id, label, description, checked, onChange, disabled, busy = false, children }) {
  const auto = useId();
  const sid = id || `sw-${auto}`;
  return (
    <div className="px-5 py-4">
      <div className="flex items-start justify-between gap-6">
        <div className="min-w-0">
          <label htmlFor={sid} className="block cursor-pointer text-[13.5px] font-medium text-ink">{label}</label>
          {description && <p id={`${sid}-desc`} className="mt-0.5 text-[12.5px] leading-5 text-ink-3">{description}</p>}
        </div>
        <span className="flex shrink-0 items-center gap-2 pt-0.5">
          {busy && <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin text-ink-3" />}
          <Switch id={sid} checked={Boolean(checked)} disabled={disabled} onCheckedChange={(v) => onChange(Boolean(v))} aria-describedby={description ? `${sid}-desc` : undefined} />
        </span>
      </div>
      {children}
    </div>
  );
}

/** Error with a way out, for a section that could not load. */
export function LoadError({ message, onRetry }) {
  const { t } = useTranslation("platform");
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 px-5 py-5 text-[13px] text-red-300">
      <span className="min-w-0 break-words">{message}</span>
      {onRetry && <Button type="button" size="sm" variant="outline" onClick={onRetry}><RefreshCw aria-hidden="true" /> {t("settings.parts.try_again")}</Button>}
    </div>
  );
}

/** Grey placeholder rows while a section loads. */
export function LoadingRows({ rows = 3, label: labelProp }) {
  const { t } = useTranslation("platform");
  const label = labelProp || t("common:status.loading");
  return (
    <div role="status" aria-label={label} className="space-y-3 px-5 py-5">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="space-y-2">
          <div className="h-3 w-40 animate-pulse rounded bg-surface-3 motion-reduce:animate-none" />
          <div className="h-9 w-full animate-pulse rounded-lg bg-surface-2 motion-reduce:animate-none" />
        </div>
      ))}
      <span className="sr-only">{label}</span>
    </div>
  );
}

// --------------------------------------------------------------------------------------------- secrets --

/** Kept out of password managers, spell checkers and autofill. */
// "new-password": Chrome ignores "off" on password fields and fills a saved login (and the field before it as the
// username), so a platform admin could save their own password as an app secret without noticing.
const SECRET_PROPS = { autoComplete: "new-password", autoCorrect: "off", autoCapitalize: "off", spellCheck: false, "data-1p-ignore": "", "data-lpignore": "true", "data-bwignore": "" };

/**
 * A secret that is typed once and never comes back from the server. Saved: "Saved" and a Replace button, no field at
 * all. Not saved, or replacing: an uncontrolled password field (the value never sits in React state); the form reads
 * `inputRef.current.value` on save and calls clear() afterwards.
 *   saved   the server has one
 *   hint    what the server says about it ("ends in 4f2a"), never the secret
 *   onTyped(bool)  whether something is typed (for unsaved-changes), never the value
 *   savedVersion   changes after each save, which closes the field
 */
export function SecretInput({ id, label, saved, hint, inputRef, disabled, required = false, error, onTyped, help, savedVersion }) {
  const { t } = useTranslation("platform");
  const [replacing, setReplacing] = useState(false);
  const show = !saved || replacing;
  const set = (v) => { setReplacing(v); if (!v) onTyped?.(false); };
  // A new save (savedVersion changes) closes the field again: the new secret is now the saved one.
  useEffect(() => { setReplacing(false); }, [saved, savedVersion]);
  const hintId = `${id}-hint`;
  const errId = `${id}-err`;
  return (
    <div className="space-y-1.5">
      <label htmlFor={show ? id : `${id}-replace`} className="block text-[12.5px] font-medium text-ink-2">
        {label}{required && !saved ? <span aria-hidden="true" className="ml-0.5 text-red-400">*</span> : null}
      </label>
      {show ? (
        <div className="flex items-center gap-2">
          <Input
            ref={inputRef}
            id={id}
            type="password"
            disabled={disabled}
            className="font-mono"
            placeholder={replacing ? t("settings.parts.paste_new") : ""}
            aria-invalid={error ? true : undefined}
            aria-describedby={[hintId, error ? errId : null].filter(Boolean).join(" ")}
            onInput={(e) => onTyped?.(Boolean(e.currentTarget.value))}
            {...SECRET_PROPS}
          />
          {replacing && (
            <Button type="button" variant="ghost" size="icon" aria-label={t("settings.parts.keep_saved", { label: label.toLowerCase() })} onClick={() => { if (inputRef?.current) inputRef.current.value = ""; set(false); }} disabled={disabled}>
              <X aria-hidden="true" />
            </Button>
          )}
        </div>
      ) : (
        <div className="flex items-center gap-2">
          <p className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-lg border border-line bg-surface-2 px-3 text-[13px] text-ink-2">
            <KeyRound aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-4" />
            <span className="truncate">{hint ? t("settings.parts.saved_hint", { hint }) : t("settings.parts.saved")}</span>
          </p>
          <Button id={`${id}-replace`} type="button" variant="outline" size="sm" onClick={() => set(true)} disabled={disabled} aria-describedby={hintId}>{t("settings.parts.replace")}</Button>
        </div>
      )}
      <p id={hintId} className="text-[12px] text-ink-3">
        {show ? (help || t("settings.parts.secret_help")) : t("settings.parts.secret_saved_help")}
      </p>
      {error && <p id={errId} role="alert" className="text-[12px] text-red-400">{error}</p>}
    </div>
  );
}

// -------------------------------------------------------------------------------------------------- copy --

/** A value to paste somewhere else (webhook URLs, redirect URIs, verify tokens) with a Copy button. */
export function CopyRow({ label, value, hint, emptyText }) {
  const { t } = useTranslation("platform");
  const [copied, setCopied] = useState(false);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error(t("settings.parts.copy_failed"));
    }
  };
  return (
    <div className="space-y-1.5">
      <p className="text-[12.5px] font-medium text-ink-2">{label}</p>
      <div className="flex items-center gap-2">
        <code translate="no" className="min-w-0 flex-1 break-all rounded-lg border border-line bg-surface-2 px-3 py-2 font-mono text-[12.5px] leading-5 text-ink">
          {value || <span className="font-sans text-ink-4">{emptyText || t("settings.parts.save_first")}</span>}
        </code>
        <Button type="button" size="sm" variant="outline" onClick={copy} disabled={!value} aria-label={copied ? t("settings.parts.copied_label", { label }) : t("settings.parts.copy_label", { label })} className="shrink-0">
          {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          <span className="hidden sm:inline">{copied ? t("settings.parts.copied") : t("common:actions.copy")}</span>
        </Button>
      </div>
      {hint && <p className="text-[12px] text-ink-3">{hint}</p>}
    </div>
  );
}

/** Numbered set-up steps, folded away once the thing is set up. */
export function SetupGuide({ title, steps, open = false }) {
  const { t } = useTranslation("platform");
  return (
    <details open={open} className="group border-t border-line px-5 py-4">
      <summary className="cursor-pointer select-none text-[13px] font-semibold text-ink marker:text-ink-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 rounded">
        {title || t("settings.parts.how_to")}
      </summary>
      <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-[12.5px] leading-5 text-ink-2 [&_code]:rounded [&_code]:bg-surface-3 [&_code]:px-1 [&_code]:text-[12px]">
        {steps.map((s, i) => <li key={i}>{s}</li>)}
      </ol>
    </details>
  );
}
