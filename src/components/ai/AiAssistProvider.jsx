/**
 * The global "Ask AI" command (docs/vps/AI_ASSIST.md): Ctrl+J (Cmd+J on a Mac) opens AI assist for the text box you
 * are typing in, on any page of a sub-account, including boxes that have no AI button of their own. The result goes
 * back into that box (as if typed, so the page's own state updates); nothing is sent or saved by the AI.
 * Mounted once in SubAccountLayout. Renders nothing extra unless VITE_AI_ASSIST=on.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { isAssistableField } from "@/lib/aiAssistModel";
import AiAssistPanel from "./AiAssistPanel";
import { useAiAssistStatus } from "./useAiAssist";

const SURFACE_BY_PATH = [
  [/\/conversations/, "conversations"], [/\/(marketing|campaigns|email)/, "campaigns"], [/\/(automation|workflows)/, "workflows"],
  [/\/payments/, "payments"], [/\/documents/, "documents"], [/\/(opportunities|pipeline)/, "opportunities"], [/\/contacts/, "contacts"],
  [/\/(sites|funnels|websites)/, "sites"], [/\/reputation/, "reputation"], [/\/dashboard/, "dashboard"],
];
export const surfaceForPath = (path) => SURFACE_BY_PATH.find(([re]) => re.test(path))?.[1] || "general";

/** Writes into a React-controlled input / textarea the way typing does (native setter + input event). */
export function setFieldValue(el, value) {
  const proto = el.tagName === "TEXTAREA" ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

const fieldName = (el) => `${el?.getAttribute?.("aria-label") || ""} ${el?.name || ""} ${el?.placeholder || ""}`;

export default function AiAssistProvider({ accountId, children }) {
  const { flag, accountId: acc, reason } = useAiAssistStatus(accountId);
  const location = useLocation();
  const lastField = useRef(null);
  const [target, setTarget] = useState(null); // { el, value, field }

  const openFor = useCallback((el) => {
    const field = el && el.isConnected && isAssistableField(el) ? el : null;
    setTarget({ el: field, value: field ? field.value : "", field: field && field.tagName === "INPUT" && /subject/i.test(fieldName(field)) ? "subject" : "body" });
  }, []);

  useEffect(() => {
    if (!flag || !acc) return undefined;
    const onFocus = (e) => {
      if (e.target?.closest?.("[data-ai-assist-dialog]")) return;
      if (isAssistableField(e.target)) lastField.current = e.target;
    };
    const onKey = (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || String(e.key).toLowerCase() !== "j") return;
      if (document.querySelector("[data-ai-assist-dialog]")) return;
      e.preventDefault();
      const active = document.activeElement;
      openFor(isAssistableField(active) ? active : lastField.current);
    };
    document.addEventListener("focusin", onFocus);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("focusin", onFocus); document.removeEventListener("keydown", onKey); };
  }, [flag, acc, openFor]);

  const close = () => {
    const el = target?.el;
    setTarget(null);
    if (el?.isConnected) setTimeout(() => el.focus(), 0);
  };

  return (
    <>
      {children}
      {flag && acc ? (
        <Dialog open={Boolean(target)} onOpenChange={(o) => { if (!o) close(); }}>
          <DialogContent className="max-w-[400px] p-0" data-ai-assist-dialog="">
            <DialogTitle className="sr-only">Ask AI</DialogTitle>
            <DialogDescription className="sr-only">AI actions for the text box you were typing in.</DialogDescription>
            {target && !target.el ? (
              <div className="p-4 text-[13px] text-ink-2" role="status">
                <p className="mb-1 text-[14px] font-semibold text-ink">Ask AI</p>
                Click into a text box (a message, note, email or description), then press Ctrl+J to rewrite, fix, shorten, expand or translate what you wrote.
              </div>
            ) : target ? (
              <AiAssistPanel
                accountId={acc}
                value={target.value}
                onApply={(v) => { if (target.el?.isConnected) setFieldValue(target.el, v); }}
                surface={surfaceForPath(location.pathname)}
                field={target.field}
                reason={reason}
                onDone={close}
                autoFocus
              />
            ) : null}
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}
