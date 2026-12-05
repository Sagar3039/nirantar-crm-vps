import { useState } from "react";
import { ThumbsDown, ThumbsUp } from "lucide-react";
import { Button } from "@/components/ui/button";

/** "Was this helpful?" Yes / No under an article. vote(helpful) -> Promise. */
export default function HelpfulVote({ vote }) {
  const [state, setState] = useState({ sent: null, busy: false, error: "" });
  const send = async (helpful) => {
    if (state.busy) return;
    setState({ sent: null, busy: true, error: "" });
    try {
      await vote(helpful);
      setState({ sent: helpful, busy: false, error: "" });
    } catch (err) {
      setState({ sent: null, busy: false, error: err.message });
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4" role="group" aria-label="Was this helpful?">
      {state.sent === null ? (
        <>
          <span className="text-[13px] font-medium text-ink">Was this helpful?</span>
          <Button size="sm" variant="outline" disabled={state.busy} onClick={() => send(true)}><ThumbsUp aria-hidden="true" /> Yes</Button>
          <Button size="sm" variant="outline" disabled={state.busy} onClick={() => send(false)}><ThumbsDown aria-hidden="true" /> No</Button>
        </>
      ) : (
        <p className="text-[13px] text-ink-3" role="status">{state.sent ? "Thanks for letting us know." : "Thanks. We will use this to improve the article."}</p>
      )}
      {state.error && <p role="alert" className="w-full text-[12.5px] text-red-300">{state.error}</p>}
    </div>
  );
}
