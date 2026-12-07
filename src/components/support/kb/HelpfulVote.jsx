import { useState } from "react";
import { ThumbsDown, ThumbsUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/i18n/react";

/** "Was this helpful?" Yes / No under an article. vote(helpful) -> Promise. */
export default function HelpfulVote({ vote }) {
  const { t } = useTranslation("support");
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
    <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4" role="group" aria-label={t("kb.vote.question")}>
      {state.sent === null ? (
        <>
          <span className="text-[13px] font-medium text-ink">{t("kb.vote.question")}</span>
          <Button size="sm" variant="outline" disabled={state.busy} onClick={() => send(true)}><ThumbsUp aria-hidden="true" /> {t("common:actions.yes")}</Button>
          <Button size="sm" variant="outline" disabled={state.busy} onClick={() => send(false)}><ThumbsDown aria-hidden="true" /> {t("common:actions.no")}</Button>
        </>
      ) : (
        <p className="text-[13px] text-ink-3" role="status">{state.sent ? t("kb.vote.thanks_yes") : t("kb.vote.thanks_no")}</p>
      )}
      {state.error && <p role="alert" className="w-full text-[12.5px] text-red-300">{state.error}</p>}
    </div>
  );
}
