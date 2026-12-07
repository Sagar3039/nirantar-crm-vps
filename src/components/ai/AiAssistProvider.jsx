/**
 * The global "Ask AI" command (docs/vps/AI_ASSIST.md): Ctrl+J (Cmd+J on a Mac) opens AI assist for the text box you
 * are typing in, on any page of a sub-account, including boxes that have no AI button of their own. The result goes
 * back into that box (as if typed, so the page's own state updates); nothing is sent or saved by the AI.
 * Mounted once in SubAccountLayout. Renders nothing extra unless VITE_AI_ASSIST=on.
 *
 * It opens the same AI card as the ✦ button (AiCard.jsx), anchored to that text box, on the same layer, closing the
 * other AI cards. It is modal (focus stays in it, the page behind does not react to clicks) because the text box may
 * sit inside a dialog of its own; Esc or a click outside closes it and puts the cursor back in the text box.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { Popover, PopoverAnchor } from "@radix-ui/react-popover";
import { isAssistableField } from "@/lib/aiAssistModel";
import AiAssistPanel from "./AiAssistPanel";
import { AiCardBody, AiCardContent, AiCardHeader, useAiSurface } from "./AiCard";
import { useAiAssistStatus } from "./useAiAssist";
import { useTranslation } from "@/i18n/react";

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

/** What a text box is called: its aria-label, name, placeholder, id and the text of its <label> / aria-labelledby. */
const fieldName = (el) => {
  const labelled = String(el?.getAttribute?.("aria-labelledby") || "").split(/\s+/).filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent || "").join(" ");
  const labels = Array.from(el?.labels || []).map((l) => l.textContent || "").join(" ");
  return `${el?.getAttribute?.("aria-label") || ""} ${el?.name || ""} ${el?.placeholder || ""} ${el?.id || ""} ${labels} ${labelled}`;
};

/**
 * A rich-text editor (contenteditable, e.g. the documents editor's Quill box) cannot be written like a text box, so it
 * names its own ✦ button: data-ai-assist-via="<id of an element holding that button>". Ctrl+J in it opens that button.
 */
export function viaButtonFor(el) {
  const host = el?.closest?.("[data-ai-assist-via]");
  const id = host?.getAttribute("data-ai-assist-via");
  const btn = id ? document.getElementById(id)?.querySelector("[data-ai-assist-trigger]") : null;
  return btn && !btn.disabled && btn.getClientRects().length > 0 ? btn : null; // hidden toolbar: no button to open
}

/** With no text box: a point a third of the way down the middle of the window. */
const windowPoint = () => ({
  getBoundingClientRect() {
    const x = window.innerWidth / 2;
    const y = Math.round(window.innerHeight / 3);
    return { x, y, left: x, top: y, right: x, bottom: y, width: 0, height: 0, toJSON() { return this; } };
  },
});

export default function AiAssistProvider({ accountId, children }) {
  const { t } = useTranslation("ai");
  const { flag, accountId: acc, reason } = useAiAssistStatus(accountId);
  const location = useLocation();
  const lastField = useRef(null);
  const [target, setTarget] = useState(null); // { el, value, field }
  const close = useCallback(() => setTarget(null), []);
  const focusRef = useAiSurface(Boolean(target), close);
  const anchorRef = useMemo(() => ({ current: target?.el || windowPoint() }), [target]);

  const openFor = useCallback((el) => {
    const field = el && el.isConnected && isAssistableField(el) ? el : null;
    setTarget({ el: field, value: field ? field.value : "", field: field && field.tagName === "INPUT" && /subject/i.test(fieldName(field)) ? "subject" : "body" });
  }, []);

  useEffect(() => {
    if (!flag || !acc) return undefined;
    const onFocus = (e) => {
      if (e.target?.closest?.("[data-ai-card]")) return;
      if (isAssistableField(e.target)) lastField.current = e.target;
    };
    const onKey = (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || String(e.key).toLowerCase() !== "j") return;
      if (document.querySelector("[data-ai-assist-dialog]")) return;
      e.preventDefault();
      const active = document.activeElement;
      // Inside an AI card already (its own instruction box): nothing to do.
      if (active?.closest?.("[data-ai-card]")) return;
      const via = viaButtonFor(active);
      if (via) { via.__aiReturnTo = active; via.click(); return; }
      openFor(isAssistableField(active) ? active : lastField.current);
    };
    document.addEventListener("focusin", onFocus);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("focusin", onFocus); document.removeEventListener("keydown", onKey); };
  }, [flag, acc, openFor]);

  const returnFocus = () => { const el = target?.el; if (el?.isConnected) el.focus(); };

  return (
    <>
      {children}
      {flag && acc ? (
        <Popover open={Boolean(target)} onOpenChange={(o) => { if (!o) close(); }} modal>
          <PopoverAnchor virtualRef={anchorRef} />
          {target ? (
            <AiCardContent
              label={t("assist.ask_ai.title")}
              kind="menu"
              side="bottom"
              align={target.el ? "start" : "center"}
              focusRef={focusRef}
              returnFocus={returnFocus}
              layerFrom={() => target.el}
              // Modal: a click outside only closes it, so the cursor goes back to the text box all the same.
              outsideFocus="trigger"
              data-ai-assist-dialog=""
            >
              {!target.el ? (
                <>
                  <AiCardHeader title={t("assist.ask_ai.title")} onClose={close} />
                  <AiCardBody role="status">
                    <p className="text-[13px] leading-snug text-ink-2">{t("assist.ask_ai.hint")}</p>
                  </AiCardBody>
                </>
              ) : (
                <AiAssistPanel
                  title={t("assist.ask_ai.title")}
                  accountId={acc}
                  value={target.value}
                  onApply={(v) => { if (target.el?.isConnected) setFieldValue(target.el, v); }}
                  surface={surfaceForPath(location.pathname)}
                  field={target.field}
                  reason={reason}
                  onDone={() => { focusRef.current = "trigger"; close(); }}
                />
              )}
            </AiCardContent>
          ) : null}
        </Popover>
      ) : null}
    </>
  );
}
