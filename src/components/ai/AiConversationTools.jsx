/**
 * AI tools of a conversation (docs/vps/AI_ASSIST.md), shown above the composer: Suggest Replies (3 options in the
 * channel's style), Draft Reply (streamed into a preview), Analyse (summary, intent, sentiment, open questions, next
 * steps). Picking a reply only puts it in the composer: a person still clicks Send.
 *
 * Props: accountId, contact ({ id, _allIds, name / first_name }), messages (ChatThread messages), channel, message,
 * setMessage.
 */
import React, { useEffect, useRef, useState } from "react";
import { Loader2, MessageSquareText, ScanText, Sparkles, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { channelOf, conversationBody, errorText } from "@/lib/aiAssistModel";
import { runAiAction, streamAiText } from "@/lib/aiAssistApi";
import { useAiAssistStatus } from "./useAiAssist";
import { backendEnv } from "@/lib/backendEnv";

const SENTIMENT_TONE = { positive: "text-emerald-300", negative: "text-red-300", mixed: "text-amber-300", neutral: "text-ink-2" };
const pill = "inline-flex h-7 items-center gap-1.5 rounded-full border border-line-2 bg-surface-1 px-2.5 text-[12px] font-medium text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-40";

export default function AiConversationTools({ accountId, contact, messages, channel, message = "", setMessage }) {
  const { flag, accountId: acc, reason } = useAiAssistStatus(accountId);
  const [panel, setPanel] = useState(null); // null | "replies" | "draft" | "analysis"
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [replies, setReplies] = useState([]);
  const [draft, setDraft] = useState("");
  const [analysis, setAnalysis] = useState(null);
  const abortRef = useRef(null);
  const contactKey = contact?.id || "";

  useEffect(() => { abortRef.current?.abort(); setPanel(null); setReplies([]); setAnalysis(null); setDraft(""); setError(""); }, [contactKey]);
  useEffect(() => () => abortRef.current?.abort(), []);

  if (!flag || !acc || !contact?.id) return null;
  const env = backendEnv; // live backend switch (src/lib/backendEnv.js): which sub-accounts are on PostgreSQL
  const isNote = channelOf(channel) === "note";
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

  const suggest = async () => {
    const ctrl = begin("replies");
    setReplies([]);
    try {
      const out = await runAiAction(acc, { action: "suggest_replies", surface: "conversations", channel: channelOf(channel), text: message || undefined, ...conv() }, { signal: ctrl.signal });
      if (out.status === "refused") setError(out.message);
      else setReplies(out.result?.suggestions || []);
    } catch (err) { if (err?.name !== "AbortError") setError(errorText(err)); } finally { end(ctrl); }
  };
  const draftReply = async () => {
    const ctrl = begin("draft");
    setDraft("");
    try {
      const out = await streamAiText(acc, { action: "draft_reply", surface: "conversations", channel: channelOf(channel), text: message || undefined, ...conv() }, { signal: ctrl.signal, onText: setDraft });
      if (out.status === "refused") setError(out.message);
    } catch (err) { if (err?.name !== "AbortError") setError(errorText(err)); } finally { end(ctrl); }
  };
  const analyse = async () => {
    const ctrl = begin("analysis");
    setAnalysis(null);
    try {
      const out = await runAiAction(acc, { action: "analyze_conversation", surface: "conversations", ...conv() }, { signal: ctrl.signal });
      if (out.status === "refused") setError(out.message);
      else setAnalysis(out.result || null);
    } catch (err) { if (err?.name !== "AbortError") setError(errorText(err)); } finally { end(ctrl); }
  };
  const use = (text) => {
    setMessage?.(text);
    toast.success("Reply added to the message box. Review it, then send.");
  };
  const close = () => { abortRef.current?.abort(); setBusy(false); setPanel(null); setError(""); };

  return (
    <div className="mb-2" data-testid="ai-conversation-tools">
      <div className="flex flex-wrap items-center gap-1.5" role="toolbar" aria-label="AI tools for this conversation">
        <span className="eyebrow mr-0.5 flex items-center gap-1"><Sparkles aria-hidden="true" className="h-3.5 w-3.5" />AI</span>
        <button type="button" className={pill} disabled={Boolean(reason) || isNote} title={reason || (isNote ? "Pick a channel to reply on" : undefined)} onClick={suggest}>
          <MessageSquareText aria-hidden="true" className="h-3.5 w-3.5" />Suggest Replies
        </button>
        <button type="button" className={pill} disabled={Boolean(reason) || isNote} title={reason || undefined} onClick={draftReply}>Draft Reply</button>
        <button type="button" className={pill} disabled={Boolean(reason)} title={reason || undefined} onClick={analyse}>
          <ScanText aria-hidden="true" className="h-3.5 w-3.5" />Analyse
        </button>
        {reason ? <span className="text-[11.5px] text-ink-4">{reason}</span> : null}
      </div>

      {panel && (
        <div className="mt-2 rounded-xl border border-line bg-surface-1 p-3" role="region" aria-label="AI result" aria-busy={busy}>
          <div className="mb-2 flex items-center justify-between gap-2">
            <p className="text-[13px] font-semibold text-ink">{panel === "replies" ? "Suggested Replies" : panel === "draft" ? "Draft Reply" : "Conversation Analysis"}</p>
            <button type="button" aria-label="Close AI result" onClick={close} className="grid h-7 w-7 place-items-center rounded-md text-ink-3 hover:bg-surface-3 hover:text-ink">
              <X aria-hidden="true" className="h-4 w-4" />
            </button>
          </div>
          {busy && !(panel === "draft" && draft) && (
            <p className="flex items-center gap-1.5 text-[12.5px] text-ink-3" role="status"><Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />{panel === "analysis" ? "Reading the conversation…" : "Writing…"}</p>
          )}
          {error && <p role="alert" className="text-[12.5px] text-red-300">{error}</p>}

          {panel === "replies" && replies.length > 0 && (
            <ul className="space-y-1.5">
              {replies.map((r, i) => (
                <li key={i}>
                  <button type="button" onClick={() => use(r.text)} className="w-full rounded-lg border border-line bg-surface-2 px-3 py-2 text-left transition-colors hover:border-line-2 hover:bg-surface-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
                    {r.label ? <span className="eyebrow block pb-0.5">{r.label}</span> : null}
                    <span className="whitespace-pre-wrap text-[13px] text-ink-2">{r.text}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          {panel === "draft" && (draft || !busy) && (
            <>
              <div aria-live="polite" className="max-h-52 overflow-auto whitespace-pre-wrap rounded-lg border border-line bg-surface-2 px-3 py-2 text-[13.5px] text-ink">{draft}</div>
              <div className="mt-2 flex gap-1.5">
                <Button size="sm" disabled={busy || !draft} onClick={() => { use(draft); close(); }}>Use Draft</Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={draftReply}>Try Again</Button>
              </div>
            </>
          )}

          {panel === "analysis" && analysis && (
            <div className="space-y-2.5 text-[13px] text-ink-2">
              <p>{analysis.summary}</p>
              <dl className="grid grid-cols-[auto,1fr] gap-x-3 gap-y-1 text-[12.5px]">
                <dt className="text-ink-3">Customer wants</dt><dd>{analysis.customer_intent}</dd>
                <dt className="text-ink-3">Sentiment</dt>
                <dd><span className={cn("font-medium capitalize", SENTIMENT_TONE[analysis.sentiment])}>{analysis.sentiment}</span>{analysis.sentiment_reason ? ` — ${analysis.sentiment_reason}` : ""}</dd>
                <dt className="text-ink-3">Urgency</dt><dd className="capitalize">{analysis.urgency}</dd>
              </dl>
              {analysis.open_questions?.length > 0 && <List title="Open Questions" items={analysis.open_questions} />}
              {analysis.next_steps?.length > 0 && <List title="Suggested Next Steps" items={analysis.next_steps} />}
            </div>
          )}
          <p className="mt-2 text-[11.5px] text-ink-4">AI suggestions only. Nothing is sent until you click Send.</p>
        </div>
      )}
    </div>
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
