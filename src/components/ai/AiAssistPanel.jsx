/**
 * The AI assist panel for one text box (docs/vps/AI_ASSIST.md): rewrite tone, fix grammar, shorten, expand, translate,
 * continue writing, subject lines. The answer streams in; the person then replaces the text, adds it below, tries
 * again or discards it. Nothing is ever sent from here.
 * Rendered inside the shared AI card (AiCard.jsx) by AiAssistMenu (a button beside a text box) and the Ctrl+J card
 * (AiAssistProvider): header (title, back, close), a body that scrolls, the buttons always in view.
 *
 * Props: accountId, value, onApply(nextValue), surface, channel, field ("body" | "subject"), subjectSource (email body
 * for subject lines), conversation ({ contactId, contactIds, contactName, messages } for tone), reason (why it is
 * unavailable), onDone() (close), title (of the first view: "AI Assist", Ctrl+J says "Ask AI").
 */
import React, { useEffect, useId, useRef, useState } from "react";
import { Copy, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { TONES, LANGUAGES, QUICK_ACTIONS, actionTitle, applyText, appendText, channelOf, errorText, conversationBody } from "@/lib/aiAssistModel";
import { streamAiText, runAiAction } from "@/lib/aiAssistApi";
import { backendEnv } from "@/lib/backendEnv";
import { AiCardBody, AiCardFooter, AiCardHeader, AiEmpty, AiError, AiLoading } from "./AiCard";
import { useTranslation } from "@/i18n/react";

const chip = "rounded-full border border-line-2 bg-surface-2 px-2.5 py-1 text-[12px] font-medium text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-40";
const row = "flex w-full items-center rounded-md px-2 py-1.5 text-left text-[13px] text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-40";

export default function AiAssistPanel({ title: titleProp, accountId, value = "", onApply, surface = "general", channel, field = "body", subjectSource = "", conversation = null, draftAction = null, reason = null, onDone = () => {} }) {
  const { t } = useTranslation("ai");
  const title = titleProp ?? t("assist.panel.title");
  const [view, setView] = useState("menu"); // menu | result | subjects
  const [job, setJob] = useState(null); // { action, tone, language }
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [subjects, setSubjects] = useState(null);
  const [otherLang, setOtherLang] = useState("");
  const abortRef = useRef(null);
  const ids = useId();
  const hasText = String(value || "").trim().length > 0;
  const env = backendEnv; // live backend switch (src/lib/backendEnv.js): which sub-accounts are on PostgreSQL

  useEffect(() => () => abortRef.current?.abort(), []);

  const baseBody = () => ({
    surface,
    channel: channelOf(channel),
    field,
    ...(conversation?.contactId || conversation?.contactIds?.length ? conversationBody(accountId, conversation, env) : {}),
  });

  const fresh = () => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setError("");
    setBusy(true);
    return ctrl;
  };
  const end = (ctrl) => { if (abortRef.current === ctrl) setBusy(false); };
  const failed = (ctrl, err) => { if (err?.name !== "AbortError" && !ctrl.signal.aborted) setError(errorText(err)); };

  const start = async (action, opts = {}) => {
    const ctrl = fresh();
    setJob({ action, ...opts });
    setView("result");
    setText("");
    try {
      const out = await streamAiText(accountId, { ...baseBody(), action, text: value, ...opts }, { signal: ctrl.signal, onText: (next) => { if (!ctrl.signal.aborted) setText(next); } });
      if (!ctrl.signal.aborted && out.status === "refused") setError(out.message || t("assist.panel.declined"));
    } catch (err) { failed(ctrl, err); } finally { end(ctrl); }
  };

  const suggestSubjects = async () => {
    const ctrl = fresh();
    setView("subjects");
    setSubjects(null);
    try {
      const out = await runAiAction(accountId, { ...baseBody(), action: "subject_lines", field: "subject", text: subjectSource || value || "", count: 5 }, { signal: ctrl.signal });
      if (ctrl.signal.aborted) return;
      if (out.status === "refused") setError(out.message);
      else setSubjects(out.result?.suggestions || []);
    } catch (err) { failed(ctrl, err); } finally { end(ctrl); }
  };

  const apply = (next) => {
    onApply?.(next);
    toast.success(t("assist.panel.text_added"));
    onDone();
  };
  const back = () => { abortRef.current?.abort(); setBusy(false); setView("menu"); setError(""); };
  const close = () => { abortRef.current?.abort(); onDone(); };

  if (reason) {
    return (
      <>
        <AiCardHeader title={title} onClose={close} />
        <AiCardBody role="status"><p className="text-[13px] leading-snug text-ink-2">{reason}</p></AiCardBody>
      </>
    );
  }

  if (view === "subjects") {
    return (
      <>
        <AiCardHeader title={t("assist.panel.subject_lines")} onBack={back} onClose={close} />
        <AiCardBody busy={busy} className="px-1.5">
          {error ? <div className="px-1.5"><AiError message={error} onRetry={busy ? undefined : suggestSubjects} /></div> : null}
          {busy ? <div className="px-1.5"><AiLoading /></div> : null}
          {!busy && !error && Array.isArray(subjects) && !subjects.length ? <div className="px-1.5"><AiEmpty>{t("assist.panel.no_subjects")}</AiEmpty></div> : null}
          {!busy && Array.isArray(subjects) && subjects.length ? (
            <div className="space-y-0.5">
              {subjects.map((s, i) => (
                <button key={i} type="button" data-ai-autofocus={i === 0 ? "" : undefined} className={cn(row, "flex-col items-start gap-0.5")} onClick={() => apply(s.text)}>
                  <span className="font-medium text-ink">{s.text}</span>
                  {s.preview ? <span className="text-[12px] text-ink-3">{s.preview}</span> : null}
                </button>
              ))}
            </div>
          ) : null}
        </AiCardBody>
        <AiCardFooter note={t("assist.panel.note_subjects")}>
          <Button variant="ghost" size="sm" disabled={busy} onClick={suggestSubjects}><RotateCcw aria-hidden="true" className="mr-1.5 h-3.5 w-3.5" />{t("assist.try_again")}</Button>
        </AiCardFooter>
      </>
    );
  }

  if (view === "result") {
    const isContinue = job?.action === "continue";
    return (
      <>
        <AiCardHeader title={actionTitle(job?.action, job || {})} onBack={back} onClose={close} />
        <AiCardBody busy={busy}>
          {error ? <div className="mb-2"><AiError message={error} onRetry={busy ? undefined : () => { const { action, ...opts } = job; start(action, opts); }} /></div> : null}
          <div
            role="status"
            aria-live="polite"
            aria-busy={busy}
            data-testid="ai-result"
            className={cn("min-h-[72px] whitespace-pre-wrap rounded-lg border border-line bg-surface-2 px-3 py-2 text-[13.5px] leading-relaxed text-ink", !text && !busy && "hidden")}
          >
            {text || (busy ? <AiLoading /> : null)}
          </div>
        </AiCardBody>
        <AiCardFooter note={t("assist.panel.note_result")}>
          <Button size="sm" data-ai-autofocus="" disabled={busy || !text} onClick={() => apply(applyText(job.action, value, text))}>{isContinue ? t("assist.panel.add_to_text") : t("assist.panel.replace_text")}</Button>
          {!isContinue && field !== "subject" && (
            <Button size="sm" variant="outline" disabled={busy || !text} onClick={() => apply(appendText(value, text))}>{t("assist.panel.insert_below")}</Button>
          )}
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => { const { action, ...opts } = job; start(action, opts); }}>
            <RotateCcw aria-hidden="true" className="mr-1.5 h-3.5 w-3.5" />{t("assist.try_again")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-label={t("assist.panel.copy_text")}
            disabled={busy || !text}
            onClick={() => { navigator.clipboard?.writeText(text).then(() => toast.success(t("assist.copied"))).catch(() => {}); }}
          >
            <Copy aria-hidden="true" className="h-3.5 w-3.5" />
          </Button>
          <Button size="sm" variant="ghost" className="ml-auto" onClick={close}>{t("assist.panel.discard")}</Button>
        </AiCardFooter>
      </>
    );
  }

  return (
    <>
      <AiCardHeader title={title} onClose={close} />
      <AiCardBody className="px-1.5 py-2">
        {draftAction ? (
          <div className="px-1.5 pb-2">
            <Button size="sm" className="w-full" data-ai-autofocus="" onClick={() => start(draftAction.action, { records: draftAction.records })}>
              {draftAction.label || t("assist.panel.write_for_me")}
            </Button>
          </div>
        ) : null}
        {!hasText && field !== "subject" && <p className="px-1.5 pb-2 text-[12.5px] text-ink-3">{draftAction ? t("assist.panel.hint_or_write") : t("assist.panel.hint_write_first")}</p>}
        <div className="px-1.5 pb-2">
          <p className="mb-1 text-[12px] font-medium text-ink-3" id={`${ids}-tone`}>{t("assist.panel.rewrite_tone")}</p>
          <div className="flex flex-wrap gap-1.5" role="group" aria-labelledby={`${ids}-tone`}>
            {TONES.map((tone, i) => (
              <button key={tone.id} type="button" data-ai-autofocus={i === 0 && !draftAction ? "" : undefined} className={chip} disabled={!hasText} onClick={() => start("rewrite", { tone: tone.id })}>{tone.label}</button>
            ))}
          </div>
        </div>
        <div className="border-t border-line pt-1" role="group" aria-label={t("assist.panel.edit")}>
          {QUICK_ACTIONS.map((a) => (
            <button key={a.id} type="button" className={row} disabled={!hasText} onClick={() => start(a.id)}>{a.label}</button>
          ))}
          {field === "subject" || subjectSource ? (
            <button type="button" className={row} onClick={suggestSubjects}>{t("assist.panel.suggest_subjects")}</button>
          ) : null}
        </div>
        <div className="border-t border-line px-1.5 pb-1 pt-2">
          <p className="mb-1 text-[12px] font-medium text-ink-3" id={`${ids}-lang`}>{t("assist.panel.translate")}</p>
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-labelledby={`${ids}-lang`}>
            {LANGUAGES.map((l) => (
              <button key={l.id} type="button" className={chip} disabled={!hasText} onClick={() => start("translate", { language: l.id })}>{l.label}</button>
            ))}
            <form
              className="flex items-center gap-1"
              onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); /* React events bubble through the portal: never submit the form the ✦ button sits in */ if (otherLang.trim()) start("translate", { language: otherLang.trim() }); }}
            >
              <input
                aria-label={t("assist.panel.other_language")}
                value={otherLang}
                onChange={(e) => setOtherLang(e.target.value)}
                placeholder={t("assist.panel.other_placeholder")}
                maxLength={40}
                disabled={!hasText}
                className="h-7 w-24 rounded-lg border border-line-2 bg-surface-3 px-2 text-[12px] text-ink placeholder:text-ink-4 disabled:opacity-40"
              />
              <button type="submit" className={chip} disabled={!hasText || !otherLang.trim()}>{t("assist.panel.go")}</button>
            </form>
          </div>
        </div>
      </AiCardBody>
      <AiCardFooter note={t("assist.panel.note_menu")} />
    </>
  );
}
