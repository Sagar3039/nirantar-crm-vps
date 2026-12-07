import { useState } from "react";
import { Loader2, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";

const WORDS = { 1: "very_poor", 2: "poor", 3: "okay", 4: "good", 5: "excellent" };

/**
 * The 1-5 satisfaction survey (CSAT) after a case is resolved: in the request thread (onRate(score, comment)) and on the
 * survey page of the e-mail. `done` shows the thank-you instead.
 */
export default function CaseRating({ onRate, done = null, compact = false }) {
  const { t } = useTranslation("support");
  const [score, setScore] = useState(0);
  const [comment, setComment] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  if (done) return <p className="text-[13px] text-ink-2" role="status">{t("desk.rating.thanks", { score: done })}</p>;
  const send = async () => {
    if (!score || sending) return;
    setSending(true);
    setError("");
    try {
      await onRate(score, comment.trim());
    } catch (err) {
      setError(err.message);
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="space-y-3" role="group" aria-label={t("desk.rating.group")}>
      {!compact && <p className="text-[13.5px] font-semibold text-ink">{t("desk.rating.question")}</p>}
      <div className="flex items-center gap-1" role="radiogroup" aria-label={t("desk.rating.scale")}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button key={n} type="button" role="radio" aria-checked={score === n} aria-label={t("desk.rating.option", { n, word: t(`desk.rating.words.${WORDS[n]}`) })} onClick={() => setScore(n)}
            className={cn("rounded p-1 text-ink-4 hover:text-amber-400 focus-visible:outline focus-visible:outline-2", n <= score && "text-amber-400")}>
            <Star aria-hidden="true" className={cn("h-6 w-6", n <= score && "fill-current")} />
          </button>
        ))}
        {score > 0 && <span className="ml-2 text-[12.5px] text-ink-3">{t(`desk.rating.words.${WORDS[score]}`)}</span>}
      </div>
      {score > 0 && <Textarea rows={2} maxLength={1000} aria-label={t("desk.rating.comment")} placeholder={t("desk.rating.comment")} value={comment} onChange={(e) => setComment(e.target.value)} />}
      {error && <p role="alert" className="text-[12.5px] text-red-300">{error}</p>}
      <Button type="button" size="sm" disabled={!score || sending} onClick={send}>{sending && <Loader2 aria-hidden="true" className="animate-spin" />} {t("desk.rating.send")}</Button>
    </div>
  );
}
