/**
 * /help-desk/feedback/:token - the "Rate Our Support" link of the "We resolved your case" e-mail (no sign-in). The token
 * is signed by the server (server/src/support/desk/inbox.js csatToken) and only rates that one case, once.
 */
import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { TriangleAlert } from "lucide-react";
import { BRAND } from "@/lib/brand";
import { readSurvey, sendSurvey } from "@/lib/supportPublicApi";
import CaseRating from "@/components/support/desk/CaseRating";

export default function HelpDeskFeedback() {
  const { token } = useParams();
  const [info, setInfo] = useState(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState(null);
  useEffect(() => { document.title = `Rate ${BRAND.name} Support`; }, []);
  useEffect(() => {
    let alive = true;
    readSurvey(token).then((r) => alive && setInfo(r), (err) => alive && setError(err.message));
    return () => { alive = false; };
  }, [token]);

  const rate = async (score, comment) => {
    await sendSurvey(token, score, comment);
    setDone(score);
  };

  return (
    <div className="min-h-screen bg-canvas px-4 py-10 text-ink">
      <main className="mx-auto max-w-[560px]">
        {error ? (
          <section className="panel px-6 py-12 text-center">
            <TriangleAlert aria-hidden="true" className="mx-auto h-6 w-6 text-amber-300" />
            <h1 className="mt-3 text-[18px] font-semibold">This link can’t be used</h1>
            <p className="mt-1 text-[13.5px] text-ink-3">{error}</p>
          </section>
        ) : !info ? (
          <p className="py-16 text-center text-[13px] text-ink-3">Loading…</p>
        ) : (
          <section className="panel px-5 py-8 sm:px-8">
            <h1 className="text-[20px] font-semibold">How did we do?</h1>
            <p className="mt-1 text-[13.5px] text-ink-3">Case #{info.number}: {info.subject}</p>
            <div className="mt-5">
              {info.rated && !done
                ? <p className="text-[13px] text-ink-2" role="status">You already rated this case {info.score}/5. Thank you.</p>
                : <CaseRating compact onRate={rate} done={done} />}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
