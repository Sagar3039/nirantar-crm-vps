import { MessageSquareQuote } from "lucide-react";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { EmptyState, StatusPill } from "@/components/app/kit";
import { useTranslation } from "@/i18n/react";

/**
 * "Same question" groups: conversations whose latest customer message asks the same thing. Picking a group ticks all
 * of its conversations in the inbox so the bulk bar (SMS, email, tag, workflow…) can act on them together.
 */
export default function SimilarMessagesModal({ open, onClose, groups = [], onSelectGroup }) {
  const { t } = useTranslation("conversations");
  if (!open) return null;
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="flex max-h-[88vh] max-w-lg flex-col gap-0 p-0">
        <div className="border-b border-line px-5 py-4 pr-12">
          <DialogTitle className="text-[15px] font-semibold text-ink">{t("inbox.list.group_by_question")}</DialogTitle>
          <DialogDescription className="mt-0.5 text-[12.5px] text-ink-3">{t("inbox.groups.description")}</DialogDescription>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {groups.length === 0 ? (
            <EmptyState
              compact
              icon={MessageSquareQuote}
              title={t("inbox.groups.empty_title")}
              body={t("inbox.groups.empty_body")}
            />
          ) : (
            <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line">
              {groups.map((g) => (
                <li key={g.id} className="flex items-start justify-between gap-3 px-4 py-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2">
                      <p className="truncate text-[13px] font-medium capitalize text-ink">{g.label || t("inbox.groups.similar")}</p>
                      <StatusPill tone="neutral" dot={false} className="shrink-0 tabular-nums">{t("inbox.groups.contacts", { count: g.size })}</StatusPill>
                    </div>
                    <p className="line-clamp-2 text-[12.5px] text-ink-3">“{g.sample}”</p>
                  </div>
                  <Button type="button" variant="outline" size="sm" className="shrink-0" onClick={() => onSelectGroup(g)}>
                    {t("inbox.groups.select", { count: g.size })}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">
          <Button type="button" variant="outline" onClick={onClose}>{t("common:actions.close")}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
