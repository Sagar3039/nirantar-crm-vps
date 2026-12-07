import { useEffect, useRef, useState } from "react";
import { Bot, Loader2, Send, ThumbsDown, ThumbsUp, UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { citationParts, LIMITS } from "@/lib/helpCenterModel";
import { useTranslation } from "@/i18n/react";

/**
 * The support assistant (docs/vps/HELP_CENTER.md): answers from the help articles and links them. Used in the in-app
 * Customer Support page and on the public help center.
 *   ask(sessionId, question) -> { session_id, reply: { text, articles, ai, confident, handoff_suggested }, can_handoff }
 *   feedback(sessionId, helpful)
 *   articleLink(article, children) -> the element that opens an article (a link or a button)
 *   onHandoff(sessionId, message) -> { case: { number } }   only where a person can take over (signed in, Gold / Platinum)
 *   noHandoff: what to show instead of "Talk to a Person" when it is not available (Free plan, visitors)
 */
export default function AssistantChat({ ask, feedback, articleLink, onHandoff = null, noHandoff = null, className = "", intro = null }) {
  const { t } = useTranslation("support");
  const [turns, setTurns] = useState([]);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sessionId, setSessionId] = useState(null);
  const [canHandoff, setCanHandoff] = useState(false);
  const [voted, setVoted] = useState(null); // "helpful" | "not_helpful"
  const [handoff, setHandoff] = useState({ open: false, message: "", busy: false, done: null, error: "" });
  const endRef = useRef(null);
  useEffect(() => { endRef.current?.scrollIntoView?.({ block: "nearest" }); }, [turns.length]);

  const submit = async (e) => {
    e.preventDefault();
    const q = question.trim();
    if (busy || q.length < 2) return;
    setBusy(true);
    setError("");
    setTurns((list) => [...list, { role: "user", text: q }]);
    setQuestion("");
    try {
      const r = await ask(sessionId, q);
      setSessionId(r.session_id);
      setCanHandoff(Boolean(r.can_handoff) && Boolean(onHandoff));
      setVoted(null);
      setTurns((list) => [...list, { role: "assistant", ...r.reply }]);
    } catch (err) {
      setError(err.message);
      setTurns((list) => list.slice(0, -1));
      setQuestion(q);
    } finally {
      setBusy(false);
    }
  };

  const vote = async (helpful) => {
    setVoted(helpful ? "helpful" : "not_helpful");
    if (!helpful && canHandoff) setHandoff((h) => ({ ...h, open: true }));
    try { await feedback(sessionId, helpful); } catch { /* the answer stays; feedback is best effort */ }
  };

  const sendHandoff = async () => {
    setHandoff((h) => ({ ...h, busy: true, error: "" }));
    try {
      const r = await onHandoff(sessionId, handoff.message.trim());
      setHandoff({ open: false, message: "", busy: false, done: r, error: "" });
    } catch (err) {
      setHandoff((h) => ({ ...h, busy: false, error: err.message }));
      if (err.details?.upgrade) setCanHandoff(false);
    }
  };

  const lastBot = [...turns].reverse().find((x) => x.role === "assistant");
  const answered = Boolean(lastBot);
  const suggestPerson = Boolean(lastBot?.handoff_suggested) || voted === "not_helpful";

  return (
    <div className={cn("flex flex-col gap-3", className)} data-testid="assistant">
      {turns.length === 0 && (intro || <p className="text-[13px] text-ink-3">{t("kb.assistant.intro")}</p>)}
      {turns.length > 0 && (
        <ol className="flex max-h-[420px] flex-col gap-3 overflow-y-auto pr-1" aria-label={t("kb.assistant.conversation")} aria-live="polite">
          {turns.map((turn, i) => (
            <li key={i} className={cn("flex gap-2", turn.role === "user" && "flex-row-reverse")}>
              <span aria-hidden="true" className="mt-0.5 flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full bg-surface-3 text-ink-3">
                {turn.role === "user" ? <UserRound className="h-4 w-4" /> : <Bot className="h-4 w-4" />}
              </span>
              <div className={cn("min-w-0 max-w-[85%] rounded-xl px-3 py-2 text-[13.5px] leading-6", turn.role === "user" ? "bg-primary/15 text-ink" : "border border-line bg-surface-1 text-ink-2")}>
                <span className="sr-only">{turn.role === "user" ? t("kb.assistant.you") : t("kb.assistant.bot")}</span>
                {turn.role === "user" ? turn.text : <Answer turn={turn} articleLink={articleLink} />}
              </div>
            </li>
          ))}
          <li ref={endRef} aria-hidden="true" />
        </ol>
      )}

      {answered && !handoff.done && (
        <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-ink-3">
          {voted ? (
            <span role="status">{voted === "helpful" ? t("kb.assistant.glad") : t("kb.assistant.sorry")}</span>
          ) : (
            <>
              <span>{t("kb.assistant.did_answer")}</span>
              <Button size="sm" variant="ghost" onClick={() => vote(true)}><ThumbsUp aria-hidden="true" /> {t("common:actions.yes")}</Button>
              <Button size="sm" variant="ghost" onClick={() => vote(false)}><ThumbsDown aria-hidden="true" /> {t("common:actions.no")}</Button>
            </>
          )}
          {canHandoff && !handoff.open && <Button size="sm" variant={suggestPerson ? "default" : "outline"} className="ml-auto" onClick={() => setHandoff((h) => ({ ...h, open: true }))}><UserRound aria-hidden="true" /> {t("kb.assistant.talk_person")}</Button>}
        </div>
      )}
      {answered && !canHandoff && suggestPerson && noHandoff}

      {handoff.open && !handoff.done && (
        <div className="space-y-2 rounded-lg border border-line bg-surface-2 p-3" role="region" aria-label={t("kb.assistant.talk_person_region")}>
          <p className="text-[13px] text-ink">{t("kb.assistant.handoff_intro")}</p>
          <label htmlFor="assistant-handoff-note" className="block text-[12.5px] text-ink-3">{t("kb.assistant.handoff_note")}</label>
          <Textarea id="assistant-handoff-note" rows={3} maxLength={1000} value={handoff.message} onChange={(e) => setHandoff((h) => ({ ...h, message: e.target.value }))} />
          {handoff.error && <p role="alert" className="text-[12.5px] text-red-300">{handoff.error}</p>}
          <div className="flex gap-2">
            <Button size="sm" onClick={sendHandoff} disabled={handoff.busy}>{handoff.busy && <Loader2 aria-hidden="true" className="animate-spin" />} {t("kb.assistant.send_support")}</Button>
            <Button size="sm" variant="ghost" onClick={() => setHandoff((h) => ({ ...h, open: false }))}>{t("common:actions.cancel")}</Button>
          </div>
        </div>
      )}
      {handoff.done && (
        <p className="rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-3 py-2 text-[13px] text-ink" role="status">
          {handoff.done.case?.number ? t("kb.assistant.case_open", { number: handoff.done.case.number }) : t("kb.assistant.team_has")} {t("kb.assistant.we_answer")}
        </p>
      )}

      {!handoff.done && (
        <form onSubmit={submit} className="flex gap-2" aria-label={t("kb.assistant.ask_form")}>
          <label htmlFor="assistant-question" className="sr-only">{t("kb.assistant.your_question")}</label>
          <Input id="assistant-question" value={question} maxLength={LIMITS.questionMax} onChange={(e) => setQuestion(e.target.value)} placeholder={answered ? t("kb.assistant.follow_up") : t("kb.assistant.example")} autoComplete="off" disabled={busy} />
          <Button type="submit" disabled={busy || question.trim().length < 2}>{busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Send aria-hidden="true" />} {t("kb.assistant.ask")}</Button>
        </form>
      )}
      {error && <p role="alert" className="text-[12.5px] text-red-300">{error}</p>}
      <p className="text-[11.5px] text-ink-4">{t("kb.assistant.disclaimer")}</p>
    </div>
  );
}

function Answer({ turn, articleLink }) {
  const { t } = useTranslation("support");
  const parts = citationParts(turn.text, turn.articles || []);
  return (
    <div>
      <p className="whitespace-pre-line">
        {parts.map((p, i) => (p.article ? <sup key={i} className="mx-0.5">{articleLink(p.article, `[${p.cite}]`)}</sup> : <span key={i}>{p.text}</span>))}
      </p>
      {turn.articles?.length > 0 && (
        <ul className="mt-2 space-y-1 border-t border-line pt-2" aria-label={t("kb.assistant.help_articles")}>
          {turn.articles.map((a) => <li key={a.id} className="text-[12.5px]">{articleLink(a, a.title)}</li>)}
        </ul>
      )}
    </div>
  );
}
