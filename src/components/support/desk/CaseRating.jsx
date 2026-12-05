import { useState } from "react";
import { Loader2, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

const WORDS = { 1: "Very poor", 2: "Poor", 3: "Okay", 4: "Good", 5: "Excellent" };

/**
 * The 1-5 satisfaction survey (CSAT) after a case is resolved: in the request thread (onRate(score, comment)) and on the
 * survey page of the e-mail. `done` shows the thank-you instead.
 */
export default function CaseRating({ onRate, done = null, compact = false }) {
  const [score, setScore] = useState(0);
  const [comment, setComment] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  if (done) return <p className="text-[13px] text-ink-2" role="status">Thanks for rating our support {done}/5.</p>;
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
    <div className="space-y-3" role="group" aria-label="Rate our support">
      {!compact && <p className="text-[13.5px] font-semibold text-ink">How did we do?</p>}
      <div className="flex items-center gap-1" role="radiogroup" aria-label="Rating from 1 to 5">
        {[1, 2, 3, 4, 5].map((n) => (
          <button key={n} type="button" role="radio" aria-checked={score === n} aria-label={`${n} - ${WORDS[n]}`} onClick={() => setScore(n)}
            className={cn("rounded p-1 text-ink-4 hover:text-amber-400 focus-visible:outline focus-visible:outline-2", n <= score && "text-amber-400")}>
            <Star aria-hidden="true" className={cn("h-6 w-6", n <= score && "fill-current")} />
          </button>
        ))}
        {score > 0 && <span className="ml-2 text-[12.5px] text-ink-3">{WORDS[score]}</span>}
      </div>
      {score > 0 && <Textarea rows={2} maxLength={1000} aria-label="Anything to add? (optional)" placeholder="Anything to add? (optional)" value={comment} onChange={(e) => setComment(e.target.value)} />}
      {error && <p role="alert" className="text-[12.5px] text-red-300">{error}</p>}
      <Button type="button" size="sm" disabled={!score || sending} onClick={send}>{sending && <Loader2 aria-hidden="true" className="animate-spin" />} Send Rating</Button>
    </div>
  );
}
