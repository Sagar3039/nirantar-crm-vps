/**
 * The CRM's own spell and grammar check in a message box (server: server/src/aiAssist/spellcheck.js; pure parts:
 * src/lib/spellcheckModel.js). Used with a plain <textarea>:
 *
 *   const spell = useAiSpellcheck({ accountId, targetRef: textareaRef, value: message, onChange: setMessage });
 *   <textarea ref={textareaRef} spellCheck={spell.spellCheck} ... />
 *   {spell.layer}                 right after the textarea, in the same parent (draws the underlines)
 *   {spell.control}               anywhere near it (the toolbar): count, Fix all, on/off for this person
 *
 * As the person types (800 ms after the last key) the lines that changed are sent; the answer comes back as words to
 * underline (red: spelling, blue: grammar, amber: style). A click on an underlined word shows the suggestions with
 * Ignore and Add to dictionary. The browser's own spell check is off while this one runs, and comes back when the
 * person switches this one off (saved on their profile), when AI assist is off for the sub-account or not in its plan,
 * when the wallet is empty, or on any other refusal: silently, the box keeps working.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { SpellCheck } from "lucide-react";
import { toast } from "sonner";
import { useTranslation } from "@/i18n/react";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { useAuth } from "@/lib/AuthContext";
import { auth } from "@/lib/firebase";
import { writeOwnProfile } from "@/lib/tenancyWrites";
import { checkSpelling, addSpellWord } from "@/lib/aiAssistApi";
import {
  DEBOUNCE_MS, splitChunks, nextBatch, placeIssues, applySuggestion, applyAll, issueAt, segments, ignoreKey, disablesSpellcheck, spellcheckWanted,
} from "@/lib/spellcheckModel";
import { useAiAssistStatus } from "./useAiAssist";

const COLORS = { spelling: "#e5484d", grammar: "#3e63dd", style: "#d9a400" };
const MIRROR_PROPS = [
  "boxSizing", "fontFamily", "fontSize", "fontWeight", "fontStyle", "fontVariant", "letterSpacing", "lineHeight", "textTransform", "textIndent",
  "wordSpacing", "tabSize", "textAlign", "direction", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
  "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth", "wordBreak", "overflowWrap",
];
const MAX_KNOWN = 400;

function useSignedInUser() {
  try {
    return useAuth()?.user || null;
  } catch {
    return null; // outside the app's AuthProvider (tests, embeds)
  }
}

export function useAiSpellcheck({ accountId: accountIdProp, targetRef, value, onChange, disabled = false }) {
  const { t } = useTranslation("ai");
  const user = useSignedInUser();
  const { flag, accountId, available } = useAiAssistStatus(accountIdProp);
  const [choice, setChoice] = useState(null); // this visit's on/off before the profile catches up
  const wanted = choice ?? spellcheckWanted(user);
  const [broken, setBroken] = useState(false);
  const offered = Boolean(flag && available && accountId && !broken);
  const active = offered && wanted && !disabled;

  const known = useRef(new Map());
  const pending = useRef(new Set());
  const valueRef = useRef(value);
  valueRef.current = value;
  const [version, setVersion] = useState(0);
  const [skip, setSkip] = useState(() => new Set());
  const [words, setWords] = useState(() => new Set());
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(null); // the issue whose suggestions are shown
  const timer = useRef(null);
  const pauseUntil = useRef(0);
  const ctrl = useRef(null);

  useEffect(() => () => { clearTimeout(timer.current); ctrl.current?.abort(); }, []);

  // The browser's own spell check is off only while this one runs; then the box gets back what the caller set (a code
  // box keeps spellCheck={false}). Every render: the box may mount after this hook (a dialog's content).
  useEffect(() => {
    const el = targetRef?.current;
    if (!el?.setAttribute) return;
    const ours = el.dataset.aiSpell === "1";
    if (active && !ours) {
      el.dataset.aiSpellPrev = el.getAttribute("spellcheck") ?? "";
      el.dataset.aiSpell = "1";
      el.setAttribute("spellcheck", "false");
    } else if (!active && ours) {
      const prev = el.dataset.aiSpellPrev;
      if (prev) el.setAttribute("spellcheck", prev); else el.removeAttribute("spellcheck");
      delete el.dataset.aiSpell;
      delete el.dataset.aiSpellPrev;
    }
  });

  const run = useCallback(async () => {
    if (!active || Date.now() < pauseUntil.current) return;
    const batch = nextBatch(splitChunks(valueRef.current), known.current, pending.current);
    if (!batch.length) return;
    batch.forEach((c) => pending.current.add(c));
    ctrl.current = ctrl.current || new AbortController();
    setBusy(true);
    try {
      const { results } = await checkSpelling(accountId, batch, { signal: ctrl.current.signal });
      batch.forEach((c, i) => known.current.set(c, Array.isArray(results?.[i]?.issues) ? results[i].issues : []));
      while (known.current.size > MAX_KNOWN) known.current.delete(known.current.keys().next().value);
      setVersion((v) => v + 1);
      timer.current = setTimeout(run, 50); // more lines waiting?
    } catch (err) {
      if (err?.name === "AbortError") return;
      if (disablesSpellcheck(err?.status)) setBroken(true);
      else pauseUntil.current = Date.now() + (err?.status === 429 ? 30000 : 10000);
    } finally {
      batch.forEach((c) => pending.current.delete(c));
      setBusy(pending.current.size > 0);
    }
  }, [active, accountId]);

  useEffect(() => {
    if (!active) return undefined;
    clearTimeout(timer.current);
    timer.current = setTimeout(run, DEBOUNCE_MS);
    return () => clearTimeout(timer.current);
  }, [value, active, run]);

  const issues = useMemo(
    () => (active ? placeIssues(splitChunks(value), known.current, { skip, words }) : []),
    // `version` says the answers in `known` changed
    [active, value, version, skip, words],
  );
  const issuesRef = useRef(issues);
  issuesRef.current = issues;

  // A click on an underlined word (the caret lands inside it) shows its suggestions.
  useEffect(() => {
    const el = targetRef?.current;
    if (!el || !active) return undefined;
    const onClick = () => {
      if (el.selectionStart !== el.selectionEnd) return;
      setOpen(issueAt(issuesRef.current, el.selectionStart) || null);
    };
    const onKey = (e) => { if (e.key !== "Escape") setOpen(null); };
    el.addEventListener("click", onClick);
    el.addEventListener("keydown", onKey);
    return () => { el.removeEventListener("click", onClick); el.removeEventListener("keydown", onKey); };
  }, [targetRef, active]);

  const put = useCallback((text, caret) => {
    onChange?.(text);
    requestAnimationFrame(() => {
      const el = targetRef?.current;
      if (!el) return;
      el.focus();
      if (caret != null) { try { el.setSelectionRange(caret, caret); } catch { /* not a text field */ } }
    });
  }, [onChange, targetRef]);

  const accept = (issue, suggestion) => {
    const r = applySuggestion(valueRef.current, issue, suggestion);
    setOpen(null);
    if (r) put(r.text, r.caret);
  };
  const ignore = (issue) => { setSkip((s) => new Set(s).add(ignoreKey(issue))); setOpen(null); targetRef?.current?.focus(); };
  const addWord = async (issue) => {
    setWords((w) => new Set(w).add(String(issue.text).toLocaleLowerCase()));
    setOpen(null);
    targetRef?.current?.focus();
    try { await addSpellWord(accountId, issue.text); } catch { /* still hidden in this visit; the next visit asks again */ }
  };
  const fixAll = () => {
    const r = applyAll(valueRef.current, issues);
    if (r.count) put(r.text, null);
  };
  const setWanted = async (on) => {
    setChoice(on);
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    try { await writeOwnProfile(uid, { ai_spellcheck: on }, { merge: false }); } catch { toast.error(t("spellcheck.save_failed")); }
  };

  const layer = active ? (
    <SpellLayer targetRef={targetRef} value={value} issues={issues} open={open} onOpenChange={(o) => { if (!o) setOpen(null); }}
      onAccept={accept} onIgnore={ignore} onAddWord={addWord} t={t} />
  ) : null;
  const fixable = issues.filter((i) => i.suggestions?.length).length;
  const control = offered && !disabled ? (
    <SpellControl t={t} on={wanted} busy={busy} count={issues.length} fixable={fixable} onFixAll={fixAll} onToggle={setWanted} />
  ) : null;

  return { active, spellCheck: !active, issues, layer, control, fixAll };
}

/* ---- the underlines ------------------------------------------------------------------------------------------- */

function SpellLayer({ targetRef, value, issues, open, onOpenChange, onAccept, onIgnore, onAddWord, t }) {
  const boxRef = useRef(null);
  const innerRef = useRef(null);
  const [box, setBox] = useState(null);

  useLayoutEffect(() => {
    const el = targetRef?.current;
    if (!el) return undefined;
    const measure = () => {
      const cs = getComputedStyle(el);
      const style = {};
      for (const p of MIRROR_PROPS) style[p] = cs[p];
      const borders = parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth);
      const scrollbar = Math.max(0, el.offsetWidth - el.clientWidth - borders);
      style.paddingRight = `${parseFloat(cs.paddingRight) + scrollbar}px`;
      setBox({ top: el.offsetTop, left: el.offsetLeft, width: el.offsetWidth, height: el.offsetHeight, style });
    };
    const sync = () => { if (innerRef.current) innerRef.current.style.transform = `translate(${-el.scrollLeft}px, ${-el.scrollTop}px)`; };
    measure();
    sync();
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => { measure(); sync(); }) : null;
    ro?.observe(el);
    el.addEventListener("scroll", sync);
    window.addEventListener("resize", measure);
    return () => { ro?.disconnect(); el.removeEventListener("scroll", sync); window.removeEventListener("resize", measure); };
  }, [targetRef]);

  useLayoutEffect(() => {
    const el = targetRef?.current;
    if (el && innerRef.current) innerRef.current.style.transform = `translate(${-el.scrollLeft}px, ${-el.scrollTop}px)`;
  });

  const anchor = useMemo(() => ({
    current: {
      getBoundingClientRect: () => {
        const mark = open && boxRef.current?.querySelector(`[data-spell-id="${CSS.escape(open.id)}"]`);
        return (mark || targetRef?.current || document.body).getBoundingClientRect();
      },
    },
  }), [open, targetRef]);

  if (!box) return null;
  const parts = segments(value, issues);
  return (
    <>
      <div
        ref={boxRef}
        aria-hidden="true"
        data-spell-layer=""
        style={{ position: "absolute", top: box.top, left: box.left, width: box.width, height: box.height, overflow: "hidden", pointerEvents: "none", borderColor: "transparent", borderStyle: "solid", ...box.style, paddingTop: 0, paddingRight: 0, paddingBottom: 0, paddingLeft: 0, borderWidth: 0 }}
      >
        <div
          ref={innerRef}
          style={{ ...box.style, borderStyle: "solid", borderColor: "transparent", width: box.width, minHeight: box.height, whiteSpace: "pre-wrap", overflowWrap: "break-word", color: "transparent" }}
        >
          {parts.map((p, i) => (p.issue ? (
            <span key={i} data-spell-id={p.issue.id} data-spell-kind={p.issue.kind} style={{ textDecorationLine: "underline", textDecorationStyle: "wavy", textDecorationColor: COLORS[p.issue.kind] || COLORS.spelling, textDecorationThickness: "1.5px", textDecorationSkipInk: "none", textUnderlineOffset: "3px" }}>{p.text}</span>
          ) : <span key={i}>{p.text}</span>))}
          {"​"}
        </div>
      </div>
      <Popover open={Boolean(open)} onOpenChange={onOpenChange}>
        <PopoverAnchor virtualRef={anchor} />
        <PopoverContent align="start" side="bottom" sideOffset={6} className="w-64 p-2" onOpenAutoFocus={(e) => e.preventDefault()} data-spell-popover="">
          {open && (
            <div className="space-y-1.5 text-[12.5px]">
              <p className="px-1 text-[11px] font-medium uppercase tracking-wide text-ink-4">{t(`spellcheck.kind.${open.kind}`)}</p>
              {open.note && <p className="px-1 text-ink-3">{open.note}</p>}
              {open.suggestions?.length ? (
                <div className="flex flex-wrap gap-1">
                  {open.suggestions.map((s) => (
                    <button key={s} type="button" onClick={() => onAccept(open, s)} className="rounded-md bg-surface-2 px-2 py-1 font-semibold text-ink hover:bg-surface-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={t("spellcheck.accept", { word: s })}>
                      {s || t("spellcheck.remove")}
                    </button>
                  ))}
                </div>
              ) : <p className="px-1 text-ink-4">{t("spellcheck.no_suggestions")}</p>}
              <div className="flex gap-1 border-t border-border pt-1.5">
                <button type="button" onClick={() => onIgnore(open)} className="rounded-md px-2 py-1 text-ink-3 hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{t("spellcheck.ignore")}</button>
                {open.kind === "spelling" && (
                  <button type="button" onClick={() => onAddWord(open)} className="rounded-md px-2 py-1 text-ink-3 hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{t("spellcheck.add_word")}</button>
                )}
              </div>
            </div>
          )}
        </PopoverContent>
      </Popover>
    </>
  );
}

/* ---- the toolbar control -------------------------------------------------------------------------------------- */

function SpellControl({ t, on, busy, count, fixable, onFixAll, onToggle }) {
  const label = !on ? t("spellcheck.off") : busy ? t("spellcheck.checking") : count ? t("spellcheck.count", { count }) : t("spellcheck.none");
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label={label} title={label} data-spell-control="" className={cn("relative inline-flex h-7 w-7 items-center justify-center rounded-md text-ink-3 hover:bg-surface-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", !on && "opacity-60")}>
          <SpellCheck aria-hidden="true" className="h-4 w-4" />
          {on && count > 0 && (
            <span aria-hidden="true" className="absolute -right-0.5 -top-0.5 min-w-[15px] rounded-full bg-[#e5484d] px-1 text-center text-[10px] font-semibold leading-[15px] text-white">{count > 99 ? "99+" : count}</span>
          )}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-60">
        <DropdownMenuLabel className="text-[12px] font-normal text-ink-3">{label}</DropdownMenuLabel>
        {on && (
          <DropdownMenuItem disabled={!fixable} onSelect={onFixAll}>{t("spellcheck.fix_all", { count: fixable })}</DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuCheckboxItem checked={on} onCheckedChange={(v) => onToggle(Boolean(v))}>{t("spellcheck.use_crm")}</DropdownMenuCheckboxItem>
        <p className="px-2 pb-1 text-[11px] leading-snug text-ink-4">{on ? t("spellcheck.use_crm_hint_on") : t("spellcheck.use_crm_hint_off")}</p>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
