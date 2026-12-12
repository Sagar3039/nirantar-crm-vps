import { useEffect, useState } from "react";
import { CheckCircle2, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { kb } from "@/lib/supportApi";
import { articlePath } from "@/lib/helpCenterModel";
import ArticleContent from "./ArticleContent";
import HelpfulVote from "./HelpfulVote";
import { SkeletonInline, SkeletonLines } from "@/components/ui/skeleton";
import { useTranslation } from "@/i18n/react";

/**
 * A help article read inside the app (support form suggestions, the assistant's links). The server checks the person's
 * plan, so plan-limited articles open here too. session: the support form visit (opening counts as a deflection);
 * onSolved: "This Answers My Question" is offered.
 */
export default function ArticleDialog({ articleId, accountId = "", session = null, onClose, onSolved = null }) {
  const { t } = useTranslation("support");
  const [current, setCurrent] = useState(articleId);
  const [state, setState] = useState({ article: null, error: null });
  useEffect(() => { setCurrent(articleId); }, [articleId]);
  useEffect(() => {
    if (!current) return undefined;
    let live = true;
    setState({ article: null, error: null });
    kb.article(current, { accountId, session }).then((r) => { if (live) setState({ article: r.article, error: null }); }, (error) => { if (live) setState({ article: null, error }); });
    return () => { live = false; };
  }, [current, accountId, session]);
  const a = state.article;
  const everyone = a && !a.internal && !(a.plans || []).length;
  return (
    <Dialog open={Boolean(articleId)} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[88vh] max-w-[760px] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{a?.title || (state.error ? t("kb.article.not_available") : <SkeletonInline className="w-64 max-w-full" label={t("kb.article.loading")} />)}</DialogTitle>
          <DialogDescription>{a ? a.summary || a.category?.name || t("kb.article.help_article") : state.error ? state.error.message : t("kb.article.help_article")}</DialogDescription>
        </DialogHeader>
        {!a && !state.error && <SkeletonLines lines={9} className="py-2" label={t("kb.article.loading_sr")} />}
        {a && (
          <div className="space-y-5">
            <ArticleContent html={a.html} />
            {onSolved && (
              <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface-2 px-3 py-2.5">
                <span className="text-[13px] text-ink">{t("kb.article.solved_q")}</span>
                <Button size="sm" onClick={() => onSolved(a)}><CheckCircle2 aria-hidden="true" /> {t("kb.article.answers")}</Button>
              </div>
            )}
            <HelpfulVote key={a.id} vote={(helpful) => kb.vote(a.id, helpful, accountId)} />
            {a.related?.length > 0 && (
              <nav aria-label={t("kb.article.related")}>
                <h3 className="text-[13px] font-semibold text-ink">{t("kb.article.related")}</h3>
                <ul className="mt-1.5 space-y-1">
                  {a.related.map((r) => <li key={r.id}><button type="button" className="text-left text-[13px] text-primary underline-offset-2 hover:underline" onClick={() => setCurrent(r.id)}>{r.title}</button></li>)}
                </ul>
              </nav>
            )}
            {everyone && <a className="inline-flex items-center gap-1 text-[12.5px] text-ink-3 hover:text-ink" href={articlePath(a.slug)} target="_blank" rel="noopener noreferrer"><ExternalLink aria-hidden="true" className="h-3.5 w-3.5" /> {t("kb.article.open_help_center")}</a>}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
