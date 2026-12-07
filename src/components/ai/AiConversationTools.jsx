/**
 * AI tools of a conversation (docs/vps/AI_ASSIST.md), shown above the composer: Suggest Replies (3 options in the
 * channel's style), Draft Reply (streamed into a preview), Analyse (summary, intent, sentiment, open questions, next
 * steps). Picking a reply only puts it in the composer: a person still clicks Send.
 *
 * The toolbar is one row that never changes height; results open in the shared AI card (AiCard.jsx) floating above
 * the composer, so the message list and the composer never move. Switching contact or channel closes the card and
 * aborts its request. When AI is unavailable the toolbar is one quiet line with the full reason.
 *
 * Props: accountId, contact ({ id, _allIds, name / first_name }), messages (ChatThread messages), channel, message,
 * setMessage, onUsed() (after a reply was put in the composer, e.g. to focus it).
 */
import React, { useEffect, useRef, useState } from "react";
import { Copy, MessageSquareText, PenLine, RotateCcw, ScanText, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Popover, PopoverAnchor } from "@radix-ui/react-popover";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { AI_PANEL_TITLES, aiToolbarState, channelOf, conversationBody, errorText } from "@/lib/aiAssistModel";
import { runAiAction, streamAiText } from "@/lib/aiAssistApi";
import { backendEnv } from "@/lib/backendEnv";
import { useAiAssistStatus } from "./useAiAssist";
import { AiCardBody, AiCardContent, AiCardFooter, AiCardHeader, AiEmpty, AiError, AiLoading, useAiSurface } from "./AiCard";
import { useTranslation } from "@/i18n/react";

const SENTIMENT_TONE = { positive: "text-emerald-300", negative: "text-red-300", mixed: "text-amber-300", neutral: "text-ink-2" };
const URGENCIES = ["low", "medium", "high"];
const pill = "inline-flex h-7 items-center gap-1.5 rounded-full border border-line-2 bg-surface-1 px-2.5 text-[12px] font-medium text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary aria-disabled:cursor-not-allowed aria-disabled:opacity-40 aria-disabled:hover:bg-surface-1 aria-disabled:hover:text-ink-2";
const pillOn = "border-primary/50 bg-surface-3 text-ink";
// Loading labels: ai:assist.conversation.loading.<panel>.

export default function AiConversationTools({ accountId, contact, messages, channel, message = "", setMessage, onUsed }) {
  const { t } = useTranslation("ai");
  const { flag, accountId: acc, reason } = useAiAssistStatus(accountId);
  const [panel, setPanel] = useState(null); // null | "replies" | "draft" | "analysis"
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [replies, setReplies] = useState(null);
  const [draft, setDraft] = useState("");
  const [analysis, setAnalysis] = useState(null);
  const abortRef = useRef(null);
  const triggerRefs = useRef({});
  const reset = () => { abortRef.current?.abort(); abortRef.current = null; setBusy(false); setPanel(null); setError(""); };
  const focusRef = useAiSurface(Boolean(panel), reset);
  const resetKey = `${contact?.id || ""}|${channelOf(channel) || ""}`;

  // Another contact or channel: close and abort (what was written was for the old one).
  useEffect(() => { reset(); setReplies(null); setAnalysis(null); setDraft(""); }, [resetKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => abortRef.current?.abort(), []);

  if (!flag || !acc || !contact?.id) return null;
  const state = aiToolbarState({ reason, channel });

  if (state.mode !== "ready") {
    // One quiet line with the whole reason (it wraps, never cut), the same height as the toolbar when it fits.
    return (
      <div className="mb-2 flex min-h-7 items-start gap-1.5 text-[12px] text-ink-4" data-testid="ai-conversation-tools" data-ai-state={state.mode} role="status">
        <span className="eyebrow flex h-7 shrink-0 items-center gap-1 text-ink-4"><Sparkles aria-hidden="true" className="h-3.5 w-3.5" />AI</span>
        <span className="min-w-0 py-[0.4rem] leading-snug">{state.mode === "checking" ? t("assist.conversation.checking") : state.reason}</span>
      </div>
    );
  }

  const env = backendEnv; // live backend switch (src/lib/backendEnv.js): which sub-accounts are on PostgreSQL
  const conv = () => conversationBody(acc, {
    contactId: contact.id,
    contactIds: Array.isArray(contact._allIds) && contact._allIds.length > 1 ? contact._allIds : undefined,
    contactName: contact.name || contact.full_name || [contact.first_name, contact.last_name].filter(Boolean).join(" "),
    messages,
  }, env);

  const begin = (which) => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setPanel(which);
    setError("");
    setBusy(true);
    return ctrl;
  };
  const end = (ctrl) => { if (abortRef.current === ctrl) setBusy(false); };
  const failed = (ctrl, err) => { if (err?.name !== "AbortError" && !ctrl.signal.aborted) setError(errorText(err)); };

  const suggest = async () => {
    const ctrl = begin("replies");
    setReplies(null);
    try {
      const out = await runAiAction(acc, { action: "suggest_replies", surface: "conversations", channel: channelOf(channel), text: message || undefined, ...conv() }, { signal: ctrl.signal });
      if (ctrl.signal.aborted) return;
      if (out.status === "refused") setError(out.message);
      else setReplies(out.result?.suggestions || []);
    } catch (err) { failed(ctrl, err); } finally { end(ctrl); }
  };
  const draftReply = async () => {
    const ctrl = begin("draft");
    setDraft("");
    try {
      const out = await streamAiText(acc, { action: "draft_reply", surface: "conversations", channel: channelOf(channel), text: message || undefined, ...conv() }, { signal: ctrl.signal, onText: (text) => { if (!ctrl.signal.aborted) setDraft(text); } });
      if (!ctrl.signal.aborted && out.status === "refused") setError(out.message);
    } catch (err) { failed(ctrl, err); } finally { end(ctrl); }
  };
  const analyse = async () => {
    const ctrl = begin("analysis");
    setAnalysis(null);
    try {
      const out = await runAiAction(acc, { action: "analyze_conversation", surface: "conversations", ...conv() }, { signal: ctrl.signal });
      if (ctrl.signal.aborted) return;
      if (out.status === "refused") setError(out.message);
      else setAnalysis(out.result || null);
    } catch (err) { failed(ctrl, err); } finally { end(ctrl); }
  };
  const RUN = { replies: suggest, draft: draftReply, analysis: analyse };

  /** A toolbar button opens its result; pressed again while its result is open, it closes it. */
  const toggle = (which) => {
    if (panel === which) { focusRef.current = "trigger"; reset(); return; }
    RUN[which]();
  };
  const closeToTrigger = () => { focusRef.current = "trigger"; reset(); };
  const use = (text) => {
    setMessage?.(text);
    focusRef.current = onUsed ? "none" : "trigger";
    reset();
    if (onUsed) requestAnimationFrame(() => onUsed());
    toast.success(t("assist.conversation.reply_added"));
  };

  const tools = [
    { id: "replies", label: t("assist.conversation.tools.replies"), icon: MessageSquareText, gate: state.actions.suggest },
    { id: "draft", label: t("assist.conversation.tools.draft"), icon: PenLine, gate: state.actions.draft },
    { id: "analysis", label: t("assist.conversation.tools.analysis"), icon: ScanText, gate: state.actions.analyse },
  ];

  return (
    <Popover open={Boolean(panel)} onOpenChange={(o) => { if (!o) reset(); }}>
      <TooltipProvider delayDuration={150}>
        <PopoverAnchor asChild>
          <div className="mb-2 flex min-h-7 flex-wrap items-center gap-1.5" role="toolbar" aria-label={t("assist.conversation.toolbar")} data-testid="ai-conversation-tools" data-ai-state="ready" data-ai-toolbar="">
            <span className="eyebrow mr-0.5 flex items-center gap-1"><Sparkles aria-hidden="true" className="h-3.5 w-3.5" />AI</span>
            {tools.map(({ id, label, icon: Icon, gate }) => {
              const b = (
                <button
                  key={id}
                  ref={(n) => { triggerRefs.current[id] = n; }}
                  type="button"
                  className={cn(pill, panel === id && pillOn)}
                  aria-disabled={gate.disabled || undefined}
                  aria-expanded={panel === id}
                  aria-haspopup="dialog"
                  data-ai-trigger={id}
                  onClick={() => { if (!gate.disabled) toggle(id); }}
                >
                  <Icon aria-hidden="true" className="h-3.5 w-3.5" />{label}
                </button>
              );
              if (!gate.disabled) return b;
              // Disabled but still focusable, so the reason is reachable by keyboard and mouse alike.
              return (
                <Tooltip key={id}>
                  <TooltipTrigger asChild>{b}</TooltipTrigger>
                  <TooltipContent side="top" className="max-w-[280px] text-[12px] leading-snug">{gate.why}</TooltipContent>
                </Tooltip>
              );
            })}
          </div>
        </PopoverAnchor>
      </TooltipProvider>

      {panel ? (
        <AiCardContent
          label={AI_PANEL_TITLES[panel]}
          kind="composer"
          side="top"
          align="start"
          focusRef={focusRef}
          returnFocus={() => triggerRefs.current[panel]?.focus()}
          isTrigger={(el) => Boolean(el.closest?.("[data-ai-toolbar]"))}
          data-testid="ai-conversation-result"
        >
          <AiCardHeader title={AI_PANEL_TITLES[panel]} onClose={closeToTrigger} closeLabel={t("assist.conversation.close_result")} />
          <AiCardBody busy={busy}>
            {error ? (
              <AiError message={error} onRetry={busy ? undefined : RUN[panel]} />
            ) : busy && !(panel === "draft" && draft) ? (
              <AiLoading label={t(`assist.conversation.loading.${panel}`)} />
            ) : null}

            {panel === "replies" && !busy && !error && Array.isArray(replies) ? (replies.length ? (
              <ul className="space-y-1.5" aria-label={t("assist.conversation.suggested_replies")}>
                {replies.map((r, i) => (
                  <li key={i}>
                    <button
                      type="button"
                      data-ai-autofocus={i === 0 ? "" : undefined}
                      onClick={() => use(r.text)}
                      className="group w-full rounded-lg border border-line bg-surface-2 px-3 py-2 text-left transition-colors hover:border-line-2 hover:bg-surface-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                    >
                      <span className="flex items-center justify-between gap-2 pb-0.5">
                        <span className="eyebrow">{r.label || t("assist.conversation.option", { n: i + 1 })}</span>
                        <span aria-hidden="true" className="text-[11.5px] font-medium text-ink-4 group-hover:text-ink-2 group-focus-visible:text-ink-2">{t("assist.conversation.use")}</span>
                      </span>
                      <span className="block whitespace-pre-wrap text-[13px] text-ink-2">{r.text}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : <AiEmpty>{t("assist.conversation.no_suggestions")}</AiEmpty>) : null}

            {panel === "draft" && (draft || (!busy && !error)) ? (
              <div aria-live="polite" data-testid="ai-draft" className="whitespace-pre-wrap rounded-lg border border-line bg-surface-2 px-3 py-2 text-[13.5px] leading-relaxed text-ink">
                {draft || <span className="text-ink-4">{t("assist.conversation.no_draft")}</span>}
              </div>
            ) : null}

            {panel === "analysis" && !busy && !error ? (analysis ? (
              <div className="space-y-2.5 text-[13px] text-ink-2">
                {analysis.summary ? <p>{analysis.summary}</p> : null}
                <dl className="grid grid-cols-[auto,1fr] gap-x-3 gap-y-1 text-[12.5px]">
                  {analysis.customer_intent ? <><dt className="text-ink-3">{t("assist.conversation.customer_wants")}</dt><dd>{analysis.customer_intent}</dd></> : null}
                  {analysis.sentiment ? (
                    <>
                      <dt className="text-ink-3">{t("assist.conversation.sentiment")}</dt>
                      <dd><span className={cn("font-medium capitalize", SENTIMENT_TONE[analysis.sentiment])}>{SENTIMENT_TONE[analysis.sentiment] ? t(`assist.conversation.sentiments.${analysis.sentiment}`) : analysis.sentiment}</span>{analysis.sentiment_reason ? ` — ${analysis.sentiment_reason}` : ""}</dd>
                    </>
                  ) : null}
                  {analysis.urgency ? <><dt className="text-ink-3">{t("assist.conversation.urgency")}</dt><dd className="capitalize">{URGENCIES.includes(analysis.urgency) ? t(`assist.conversation.urgencies.${analysis.urgency}`) : analysis.urgency}</dd></> : null}
                </dl>
                {analysis.open_questions?.length > 0 && <List title={t("assist.conversation.open_questions")} items={analysis.open_questions} />}
                {analysis.next_steps?.length > 0 && <List title={t("assist.conversation.next_steps")} items={analysis.next_steps} />}
              </div>
            ) : <AiEmpty>{t("assist.conversation.no_analysis")}</AiEmpty>) : null}
          </AiCardBody>
          <AiCardFooter>
            {panel === "draft" ? (
              <>
                <Button size="sm" disabled={busy || !draft} onClick={() => use(draft)} data-ai-autofocus="">{t("assist.conversation.use_draft")}</Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={draftReply}><RotateCcw aria-hidden="true" className="mr-1.5 h-3.5 w-3.5" />{t("assist.try_again")}</Button>
                <Button size="sm" variant="ghost" aria-label={t("assist.conversation.copy_draft")} disabled={busy || !draft} onClick={() => { navigator.clipboard?.writeText(draft).then(() => toast.success(t("assist.copied"))).catch(() => {}); }}>
                  <Copy aria-hidden="true" className="h-3.5 w-3.5" />
                </Button>
              </>
            ) : (
              <Button size="sm" variant="ghost" disabled={busy} onClick={RUN[panel]}><RotateCcw aria-hidden="true" className="mr-1.5 h-3.5 w-3.5" />{panel === "analysis" ? t("assist.conversation.analyse_again") : t("assist.try_again")}</Button>
            )}
          </AiCardFooter>
        </AiCardContent>
      ) : null}
    </Popover>
  );
}

function List({ title, items }) {
  return (
    <div>
      <p className="mb-0.5 text-[12px] font-medium text-ink-3">{title}</p>
      <ul className="list-disc space-y-0.5 pl-5">{items.map((x, i) => <li key={i}>{x}</li>)}</ul>
    </div>
  );
}
