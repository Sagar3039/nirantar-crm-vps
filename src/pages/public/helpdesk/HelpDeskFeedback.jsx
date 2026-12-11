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
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { useTranslation } from "@/i18n/react";

export default function HelpDeskFeedback() {
  // The CRM's own support desk (its readers are Inasuitcase users): the CRM's language rule (docs/vps/I18N.md).
  const { t } = useTranslation("public");
  const { token } = useParams();
  const [info, setInfo] = useState(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState(null);
  useEffect(() => { document.title = t("desk.feedback.title", { brand: BRAND.name }); }, [t]);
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
            <h1 className="mt-3 text-[18px] font-semibold">{t("desk.feedback.unusable")}</h1>
            <p className="mt-1 text-[13.5px] text-ink-3">{error}</p>
          </section>
        ) : !info ? (
          <SkeletonGroup label={t("desk.feedback.loading")} className="panel px-5 py-8 sm:px-8">
            <Skeleton className="h-5 w-56 max-w-full" />
            <Skeleton className="mt-3.5 h-3 w-72 max-w-full opacity-60" />
            <div className="mt-6 flex gap-2">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-9 w-9 rounded-lg" />)}</div>
          </SkeletonGroup>
        ) : (
          <section className="panel px-5 py-8 sm:px-8">
            <h1 className="text-[20px] font-semibold">{t("desk.feedback.heading")}</h1>
            <p className="mt-1 text-[13.5px] text-ink-3">{t("desk.feedback.case", { number: info.number, subject: info.subject })}</p>
            <div className="mt-5">
              {info.rated && !done
                ? <p className="text-[13px] text-ink-2" role="status">{t("desk.feedback.already_rated", { score: info.score })}</p>
                : <CaseRating compact onRate={rate} done={done} />}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
