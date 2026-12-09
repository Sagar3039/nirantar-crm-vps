import { useEffect, useState } from "react";
import { Check, ChevronLeft, MessageSquare, SkipForward } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { FormDialog, StatusPill } from "@/components/app/kit";
import { completeCurrent, currentId, keepOnly, previous, queueProgress, skipCurrent, startQueue } from "@/lib/manualActionQueue";
import { useTranslation } from "@/i18n/react";

/**
 * Manual Actions "Let's Start": one task at a time, Complete / Skip / Back, and "Open conversation" to call or text.
 * Rules: src/lib/manualActionQueue.js. props: open, onOpenChange, tasks (the filtered list), describe(task) ->
 * { name, type, assignee, notes, due }, onComplete(task) (marks it done), onOpenContact(contactId) (optional).
 */
export default function ManualActionsQueue({ open, onOpenChange, tasks, describe, onComplete, onOpenContact }) {
  const { t } = useTranslation("conversations");
  const [q, setQ] = useState(() => startQueue([]));
  const [busy, setBusy] = useState(false);

  // A new start each time it opens; afterwards only tasks that are gone leave it.
  useEffect(() => { if (open) setQ(startQueue(tasks.map((x) => x.id))); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (open) setQ((p) => keepOnly(p, [...tasks.map((x) => x.id), ...p.done])); }, [tasks, open]);

  const id = currentId(q);
  const task = id ? tasks.find((x) => x.id === id) : null;
  const p = queueProgress(q);
  const d = task ? describe(task) : null;

  const complete = async () => {
    if (!task) return;
    setBusy(true);
    try {
      await onComplete(task);
      setQ(completeCurrent);
    } catch (err) {
      toast.error(err?.message || t("tools.manual.queue.complete_failed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormDialog open={open} onOpenChange={onOpenChange} title={t("tools.manual.queue.title")} description={t("tools.manual.queue.progress", { position: p.position, total: p.total })} hideFooter size="md">
      {p.finished || !task ? (
        <div className="space-y-3 py-4 text-center" data-queue-finished="">
          <p className="text-[14px] font-medium text-ink">{t("tools.manual.queue.finished_title")}</p>
          <p className="text-[12.5px] text-ink-3">{t("tools.manual.queue.finished_body", { done: p.done, skipped: p.skipped })}</p>
          <Button type="button" onClick={() => onOpenChange(false)}>{t("common:actions.close")}</Button>
        </div>
      ) : (
        <div className="space-y-4" data-queue-task={task.id}>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-3" aria-hidden="true">
            <div className="h-full bg-primary transition-all" style={{ width: `${Math.round((p.done / Math.max(p.total, 1)) * 100)}%` }} />
          </div>
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <p className="min-w-0 flex-1 truncate text-[15px] font-semibold text-ink">{d.name}</p>
              <StatusPill tone="neutral" dot={false}>{d.type}</StatusPill>
            </div>
            {d.assignee && <p className="text-[12.5px] text-ink-3">{t("tools.manual.queue.assigned_to", { name: d.assignee })}</p>}
            {d.due && <p className="text-[12.5px] text-ink-3">{t("tools.manual.queue.due", { date: d.due })}</p>}
            {d.notes && <p className="whitespace-pre-wrap rounded-md border border-line bg-surface-2 p-2.5 text-[12.5px] text-ink-2">{d.notes}</p>}
          </div>
          {onOpenContact && task.contact_id && (
            <Button type="button" variant="outline" size="sm" onClick={() => onOpenContact(task.contact_id)}>
              <MessageSquare aria-hidden="true" /> {t("tools.manual.queue.open_conversation")}
            </Button>
          )}
          <div className="flex items-center gap-2 border-t border-line pt-3">
            <Button type="button" variant="ghost" size="sm" disabled={q.index === 0 || busy} onClick={() => setQ(previous)}>
              <ChevronLeft aria-hidden="true" /> {t("tools.manual.queue.back")}
            </Button>
            <div className="ml-auto flex items-center gap-2">
              <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setQ(skipCurrent)}>
                <SkipForward aria-hidden="true" /> {t("tools.manual.queue.skip")}
              </Button>
              <Button type="button" size="sm" disabled={busy} onClick={complete} data-queue-complete="">
                <Check aria-hidden="true" /> {t("tools.manual.queue.complete")}
              </Button>
            </div>
          </div>
        </div>
      )}
    </FormDialog>
  );
}
