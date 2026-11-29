/**
 * The AI assist panel for one text box (docs/vps/AI_ASSIST.md): rewrite tone, fix grammar, shorten, expand, translate,
 * continue writing, subject lines. The answer streams in; the person then replaces the text, adds it below, tries
 * again or discards it. Nothing is ever sent from here.
 * Used by AiAssistMenu (a button beside a text box) and the Ctrl+J dialog (AiAssistProvider).
 *
 * Props: accountId, value, onApply(nextValue), surface, channel, field ("body" | "subject"), subjectSource (email body
 * for subject lines), conversation ({ contactId, contactIds, contactName, messages } for tone), reason (why it is
 * unavailable), onDone() (close), autoFocus.
 */
import React, { useEffect, useRef, useState } from "react";
import { ArrowLeft, Copy, Loader2, RotateCcw, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { TONES, LANGUAGES, QUICK_ACTIONS, actionTitle, applyText, appendText, channelOf, errorText, conversationBody } from "@/lib/aiAssistModel";
import { streamAiText, runAiAction } from "@/lib/aiAssistApi";
import { backendEnv } from "@/lib/backendEnv";

const chip = "rounded-full border border-line-2 bg-surface-2 px-2.5 py-1 text-[12px] font-medium text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-40";
const row = "flex w-full items-center rounded-md px-2 py-1.5 text-left text-[13px] text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-40";

export default function AiAssistPanel({ accountId, value = "", onApply, surface = "general", channel, field = "body", subjectSource = "", conversation = null, draftAction = null, reason = null, onDone = () => {}, autoFocus = false }) {
  const [view, setView] = useState("menu"); // menu | result | subjects
  const [job, setJob] = useState(null); // { action, tone, language }
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [subjects, setSubjects] = useState([]);
  const [otherLang, setOtherLang] = useState("");
  const abortRef = useRef(null);
  const firstRef = useRef(null);
  const hasText = String(value || "").trim().length > 0;
  const env = backendEnv; // live backend switch (src/lib/backendEnv.js): which sub-accounts are on PostgreSQL

  useEffect(() => () => abortRef.current?.abort(), []);
  useEffect(() => { if (autoFocus) firstRef.current?.focus(); }, [autoFocus]);

  const baseBody = () => ({
    surface,
    channel: channelOf(channel),
    field,
    ...(conversation?.contactId || conversation?.contactIds?.length ? conversationBody(accountId, conversation, env) : {}),
  });

  const start = async (action, opts = {}) => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setJob({ action, ...opts });
    setView("result");
    setText("");
    setError("");
    setBusy(true);
    try {
      const out = await streamAiText(accountId, { ...baseBody(), action, text: value, ...opts }, { signal: ctrl.signal, onText: setText });
      if (out.status === "refused") setError(out.message || "The AI declined to help with this text.");
    } catch (err) {
      if (err?.name !== "AbortError") setError(errorText(err));
    } finally {
      if (abortRef.current === ctrl) setBusy(false);
    }
  };

  const suggestSubjects = async () => {
    setView("subjects");
    setSubjects([]);
    setError("");
    setBusy(true);
    try {
      const out = await runAiAction(accountId, { ...baseBody(), action: "subject_lines", field: "subject", text: subjectSource || value || "", count: 5 });
      if (out.status === "refused") setError(out.message);
      else setSubjects(out.result?.suggestions || []);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const apply = (next) => {
    onApply?.(next);
    toast.success("AI text added. Review it before you send.");
    onDone();
  };
  const back = () => { abortRef.current?.abort(); setBusy(false); setView("menu"); setError(""); };

  if (reason) {
    return (
      <div className="p-3 text-[13px] text-ink-3" role="status">
        <p className="eyebrow mb-1">AI Assist</p>
        {reason}
      </div>
    );
  }

  if (view === "subjects") {
    return (
      <div className="p-2">
        <Header title="Subject Lines" onBack={back} />
        {busy && <Writing />}
        {error && <p role="alert" className="px-2 py-1.5 text-[12.5px] text-red-300">{error}</p>}
        <div className="space-y-0.5">
          {subjects.map((s, i) => (
            <button key={i} type="button" className={cn(row, "flex-col items-start gap-0.5")} onClick={() => apply(s.text)}>
              <span className="font-medium text-ink">{s.text}</span>
              {s.preview ? <span className="text-[12px] text-ink-3">{s.preview}</span> : null}
            </button>
          ))}
        </div>
        {!busy && <Button variant="ghost" size="sm" className="mt-1" onClick={suggestSubjects}><RotateCcw aria-hidden="true" className="mr-1.5 h-3.5 w-3.5" />Try Again</Button>}
      </div>
    );
  }

  if (view === "result") {
    const isContinue = job?.action === "continue";
    return (
      <div className="p-2">
        <Header title={actionTitle(job?.action, job || {})} onBack={back} />
        <div
          role="status"
          aria-live="polite"
          aria-busy={busy}
          data-testid="ai-result"
          className="max-h-64 min-h-[72px] overflow-auto whitespace-pre-wrap rounded-lg border border-line bg-surface-2 px-3 py-2 text-[13.5px] leading-relaxed text-ink"
        >
          {text || (busy ? <Writing inline /> : null)}
        </div>
        {error && <p role="alert" className="mt-1.5 px-1 text-[12.5px] text-red-300">{error}</p>}
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <Button size="sm" disabled={busy || !text} onClick={() => apply(applyText(job.action, value, text))}>{isContinue ? "Add to Text" : "Replace Text"}</Button>
          {!isContinue && field !== "subject" && (
            <Button size="sm" variant="outline" disabled={busy || !text} onClick={() => apply(appendText(value, text))}>Insert Below</Button>
          )}
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => { const { action, ...opts } = job; start(action, opts); }}>
            <RotateCcw aria-hidden="true" className="mr-1.5 h-3.5 w-3.5" />Try Again
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-label="Copy AI text"
            disabled={busy || !text}
            onClick={() => { navigator.clipboard?.writeText(text).then(() => toast.success("Copied")).catch(() => {}); }}
          >
            <Copy aria-hidden="true" className="h-3.5 w-3.5" />
          </Button>
          <Button size="sm" variant="ghost" className="ml-auto" onClick={() => { abortRef.current?.abort(); onDone(); }}>Discard</Button>
        </div>
        <p className="mt-1.5 px-1 text-[11.5px] text-ink-4">AI can make mistakes. Check names, prices and dates before sending.</p>
      </div>
    );
  }

  return (
    <div className="p-2">
      <p className="eyebrow flex items-center gap-1.5 px-2 pb-1.5 pt-1"><Sparkles aria-hidden="true" className="h-3.5 w-3.5" />AI Assist</p>
      {draftAction ? (
        <div className="px-2 pb-2">
          <Button size="sm" className="w-full" onClick={() => start(draftAction.action, { records: draftAction.records })}>
            <Sparkles aria-hidden="true" className="mr-1.5 h-3.5 w-3.5" />{draftAction.label || "Write It for Me"}
          </Button>
        </div>
      ) : null}
      {!hasText && field !== "subject" && <p className="px-2 pb-2 text-[12.5px] text-ink-3">{draftAction ? "Or write a few words, then pick what the AI should do with them." : "Write a few words first, then pick what the AI should do with them."}</p>}
      <div className="px-2 pb-2">
        <p className="mb-1 text-[12px] font-medium text-ink-3" id="ai-tone-label">Rewrite Tone</p>
        <div className="flex flex-wrap gap-1.5" role="group" aria-labelledby="ai-tone-label">
          {TONES.map((t, i) => (
            <button key={t.id} ref={i === 0 ? firstRef : undefined} type="button" className={chip} disabled={!hasText} onClick={() => start("rewrite", { tone: t.id })}>{t.label}</button>
          ))}
        </div>
      </div>
      <div className="border-t border-line pt-1" role="group" aria-label="Edit">
        {QUICK_ACTIONS.map((a) => (
          <button key={a.id} type="button" className={row} disabled={!hasText} onClick={() => start(a.id)}>{a.label}</button>
        ))}
        {field === "subject" || subjectSource ? (
          <button type="button" className={row} onClick={suggestSubjects}>Suggest Subject Lines</button>
        ) : null}
      </div>
      <div className="border-t border-line px-2 pb-1 pt-2">
        <p className="mb-1 text-[12px] font-medium text-ink-3" id="ai-lang-label">Translate</p>
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-labelledby="ai-lang-label">
          {LANGUAGES.map((l) => (
            <button key={l.id} type="button" className={chip} disabled={!hasText} onClick={() => start("translate", { language: l.id })}>{l.label}</button>
          ))}
          <form
            className="flex items-center gap-1"
            onSubmit={(e) => { e.preventDefault(); if (otherLang.trim()) start("translate", { language: otherLang.trim() }); }}
          >
            <input
              aria-label="Other language"
              value={otherLang}
              onChange={(e) => setOtherLang(e.target.value)}
              placeholder="Other…"
              maxLength={40}
              disabled={!hasText}
              className="h-7 w-24 rounded-lg border border-line-2 bg-surface-3 px-2 text-[12px] text-ink placeholder:text-ink-4 disabled:opacity-40"
            />
            <button type="submit" className={chip} disabled={!hasText || !otherLang.trim()}>Go</button>
          </form>
        </div>
      </div>
      <p className="px-2 pt-1.5 text-[11.5px] text-ink-4">Tip: press Ctrl+J in any text box.</p>
    </div>
  );
}

function Header({ title, onBack }) {
  return (
    <div className="mb-1.5 flex items-center gap-1">
      <button type="button" aria-label="Back to AI actions" onClick={onBack} className="grid h-7 w-7 place-items-center rounded-md text-ink-3 hover:bg-surface-3 hover:text-ink">
        <ArrowLeft aria-hidden="true" className="h-4 w-4" />
      </button>
      <p className="text-[13px] font-semibold text-ink">{title}</p>
    </div>
  );
}

function Writing({ inline = false }) {
  return (
    <span className={cn("flex items-center gap-1.5 text-[12.5px] text-ink-3", !inline && "px-2 py-1.5")}>
      <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />Writing…
    </span>
  );
}
