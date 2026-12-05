/**
 * In-app confirmation dialog that replaces window.confirm(), plus promptText() for window.prompt().
 *
 *   import { confirmAction } from "@/components/app/confirm";
 *   if (!(await confirmAction({ title: "Delete contact?", description: "…", confirmText: "Delete Contact", tone: "danger" }))) return;
 *
 * Works from any code (no hook needed). <ConfirmHost /> is mounted once in App.jsx.
 * `typeToConfirm` (optional) makes the person type a word (e.g. the account name) before the button unlocks,
 * for actions that cannot be undone and affect a lot of data.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AlertTriangle, Info, PencilLine } from "lucide-react";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogDescription,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { typeToConfirmLocked, typeToConfirmWord } from "@/lib/typeToConfirm";
import { Trans, useTranslation } from "@/i18n/react";

let current = null; // { opts, resolve, kind: "confirm" | "prompt" }
const listeners = new Set();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l) => { listeners.add(l); return () => listeners.delete(l); };
const snapshot = () => current;

/** Opens the dialog; resolves true (confirmed) or false (cancelled / dismissed). */
export function confirmAction(opts = {}) {
  const o = typeof opts === "string" ? { description: opts } : opts;
  // A second request while one is open cancels the first (never leaves a promise hanging).
  cancelOpen();
  return new Promise((resolve) => {
    current = { opts: o, resolve, kind: "confirm" };
    emit();
  });
}

/**
 * In-app replacement for window.prompt(). Resolves the trimmed text, or null when cancelled.
 *   const url = await promptText({ title: "Insert Link", label: "URL", defaultValue: "https://", inputType: "url" });
 * Options: title, description, label, placeholder, defaultValue, inputType, confirmText, required (default true).
 */
export function promptText(opts = {}) {
  const o = typeof opts === "string" ? { title: opts } : opts;
  cancelOpen();
  return new Promise((resolve) => {
    current = { opts: { tone: "default", ...o }, resolve, kind: "prompt" };
    emit();
  });
}

// A second request while one is open cancels the first (never leaves a promise hanging).
function cancelOpen() {
  if (!current) return;
  const { resolve, kind } = current;
  current = null;
  resolve(kind === "prompt" ? null : false);
}

function settle(value) {
  if (!current) return;
  const { resolve, kind } = current;
  current = null;
  emit();
  if (kind === "prompt") resolve(value === false ? null : value);
  else resolve(Boolean(value));
}

export function ConfirmHost() {
  const { t } = useTranslation("common");
  const req = useSyncExternalStore(subscribe, snapshot, snapshot);
  const [typed, setTyped] = useState("");
  const confirmRef = useRef(null);
  const isPrompt = req?.kind === "prompt";
  useEffect(() => { setTyped(isPrompt ? String(req?.opts?.defaultValue ?? "") : ""); }, [req, isPrompt]);

  const o = req?.opts || {};
  const danger = (o.tone || "danger") === "danger";
  // Compared trimmed on both sides, as the server compares names (" Acme " is typed as "Acme").
  const needWord = isPrompt ? "" : typeToConfirmWord(o.typeToConfirm);
  const locked = isPrompt ? (o.required !== false && !typed.trim()) : typeToConfirmLocked(needWord, typed);
  const Icon = isPrompt ? PencilLine : danger ? AlertTriangle : Info;

  return (
    <AlertDialog open={Boolean(req)} onOpenChange={(open) => { if (!open) settle(false); }}>
      <AlertDialogContent
        data-confirm-host=""
        className="max-w-md gap-0 p-0"
        onOpenAutoFocus={(e) => { if (!needWord && !isPrompt) { e.preventDefault(); confirmRef.current?.focus(); } }}
      >
        <form
          onSubmit={(e) => { e.preventDefault(); if (!locked) settle(isPrompt ? typed.trim() : true); }}
          className="flex flex-col"
        >
          <div className="flex gap-3.5 p-5">
            <div
              aria-hidden="true"
              className={cn(
                "grid h-9 w-9 shrink-0 place-items-center rounded-lg border",
                danger ? "border-red-500/25 bg-red-500/10 text-red-400" : "border-line bg-surface-2 text-ink-3"
              )}
            >
              <Icon className="h-[18px] w-[18px]" />
            </div>
            <div className="min-w-0 flex-1">
              <AlertDialogTitle className="text-[15px] font-semibold leading-6 text-ink">
                {o.title || t("confirm.title")}
              </AlertDialogTitle>
              <AlertDialogDescription asChild>
                <div className="mt-1 whitespace-pre-line text-[13px] leading-5 text-ink-3">
                  {o.description || (isPrompt ? "" : t("confirm.irreversible"))}
                </div>
              </AlertDialogDescription>
              {isPrompt && (
                <div className="mt-4">
                  <label htmlFor="prompt-input" className="mb-1.5 block text-[12.5px] font-medium text-ink-3">
                    {o.label || o.title}
                  </label>
                  <Input
                    id="prompt-input"
                    type={o.inputType || "text"}
                    placeholder={o.placeholder}
                    autoComplete="off"
                    spellCheck={o.inputType === "url" || o.inputType === "email" ? false : undefined}
                    value={typed}
                    onChange={(e) => setTyped(e.target.value)}
                    onFocus={(e) => e.target.select()}
                    autoFocus
                  />
                </div>
              )}
              {needWord && (
                <div className="mt-4">
                  <label htmlFor="confirm-type" className="mb-1.5 block text-[12.5px] font-medium text-ink-3">
                    <Trans t={t} i18nKey="confirm.type_to_confirm" values={{ word: needWord }} components={{ w: <span className="font-mono text-ink" /> }} />
                  </label>
                  <Input
                    id="confirm-type"
                    autoComplete="off"
                    spellCheck={false}
                    value={typed}
                    onChange={(e) => setTyped(e.target.value)}
                    autoFocus
                  />
                </div>
              )}
            </div>
          </div>
          <div className="flex flex-col-reverse gap-2 border-t border-line px-5 py-3.5 sm:flex-row sm:justify-end">
            <Button type="button" variant="outline" onClick={() => settle(false)}>
              {o.cancelText || t("actions.cancel")}
            </Button>
            <Button
              ref={confirmRef}
              type="submit"
              disabled={Boolean(locked)}
              className={danger ? "bg-red-600 text-white hover:bg-red-500" : undefined}
            >
              {o.confirmText || (isPrompt ? t("actions.save") : danger ? t("actions.delete") : t("actions.confirm"))}
            </Button>
          </div>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}
