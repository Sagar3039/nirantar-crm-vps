import { useEffect, useState } from "react";
import { Workflow, Loader2, AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { listLiveWorkflows } from "@/lib/workflowsStore";
import { enrollContactsInWorkflow } from "@/lib/workflowEnrollApi";
import { cn } from "@/lib/utils";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/app/kit";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { useTranslation } from "@/i18n/react";

/**
 * Conversations bulk bar → Add to workflow. Lists the published workflows of this sub-account and enrols the selected
 * contacts into the one chosen. `contacts` are real Contact records (unsaved numbers are excluded by the caller).
 */
export default function BulkWorkflowModal({ open, onClose, accountId, contacts = [], unsavedCount = 0, onComplete }) {
  const { t } = useTranslation("conversations");
  const [workflows, setWorkflows] = useState([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [workflowId, setWorkflowId] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open || !accountId) return undefined;
    let alive = true;
    setWorkflowId(""); setSaving(false); setLoadError(""); setLoading(true);
    // Firestore, or the VPS API for a sub-account on the VPS (src/lib/workflowsStore.js)
    listLiveWorkflows(accountId)
      .then((docs) => {
        if (!alive) return;
        const list = docs
          .filter((w) => w.status === "active" && !w.deleted_at)
          .sort((a, b) => (a.name || "").localeCompare(b.name || ""));
        setWorkflows(list);
      })
      .catch(() => alive && setLoadError(t("inbox.bulk_workflow.load_failed")))
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [open, accountId, t]);

  if (!open) return null;

  const chosen = workflows.find((w) => w.id === workflowId);
  const n = contacts.length;
  const problems = [
    n === 0 && t("inbox.bulk_workflow.none_saved"),
    n > 500 && t("inbox.bulk_workflow.over_limit", { max: 500 }),
  ].filter(Boolean);

  const handleAdd = async () => {
    if (!chosen || problems.length) return;
    setSaving(true);
    try {
      const res = await enrollContactsInWorkflow({ accountId, automationId: chosen.id, contactIds: contacts.map((c) => c.id), source: "conversations" });
      const parts = [t("inbox.bulk_workflow.result_added", { count: res.enrolled, name: res.workflowName || chosen.name })];
      if (res.skipped) parts.push(t("inbox.bulk_workflow.result_skipped", { count: res.skipped }));
      if (res.failed) parts.push(t("inbox.bulk_workflow.result_failed", { count: res.failed }));
      if (res.notFound) parts.push(t("inbox.bulk_workflow.result_not_found", { count: res.notFound }));
      (res.failed ? toast.warning : toast.success)(parts.join(" · "));
      onComplete?.(res);
      onClose();
    } catch (err) {
      console.error("Add to workflow failed:", err);
      toast.error(err?.message || t("inbox.bulk_workflow.add_failed"));
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !saving) onClose(); }}>
      <DialogContent className="flex max-h-[88vh] max-w-md flex-col gap-0 p-0">
        <div className="border-b border-line px-5 py-4 pr-12">
          <DialogTitle className="text-[15px] font-semibold text-ink">{t("inbox.bulk_workflow.title")}</DialogTitle>
          <DialogDescription className="mt-0.5 text-[12.5px] text-ink-3">
            {t("inbox.bulk_workflow.description", { count: n })}
          </DialogDescription>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
          {unsavedCount > 0 && (
            <p className="flex items-start gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-300">
              <AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {t("inbox.bulk_workflow.unsaved_left_out", { count: unsavedCount })}
            </p>
          )}

          {loading ? (
            <SkeletonGroup label={t("inbox.bulk_workflow.loading")} className="flex flex-col gap-1">
              <Skeleton className="mb-2 mt-0.5 h-3 w-20" />
              {["w-2/5", "w-3/5", "w-1/2", "w-1/3"].map((w) => (
                <div key={w} className="flex h-10 items-center gap-2.5 rounded-lg border border-line px-3">
                  <Skeleton className="h-3.5 w-3.5 shrink-0 rounded-full" />
                  <Skeleton className={cn("h-3", w)} />
                </div>
              ))}
            </SkeletonGroup>
          ) : loadError ? (
            <p role="alert" className="text-[12.5px] text-red-400">{loadError} {t("inbox.bulk_workflow.load_failed_hint")}</p>
          ) : workflows.length === 0 ? (
            <EmptyState
              compact
              icon={Workflow}
              title={t("inbox.bulk_workflow.empty_title")}
              body={t("inbox.bulk_workflow.empty_body")}
            />
          ) : (
            <fieldset>
              <legend className="mb-1.5 block text-[12.5px] font-medium text-ink-2">{t("inbox.bulk_workflow.workflow_label")}</legend>
              <div role="radiogroup" className="max-h-64 space-y-1 overflow-y-auto">
                {workflows.map((w) => (
                  <label
                    key={w.id}
                    className={cn(
                      "flex h-10 cursor-pointer items-center gap-2.5 rounded-lg border px-3 text-[13px] transition-colors",
                      workflowId === w.id ? "border-primary/50 bg-primary/10 text-ink" : "border-line text-ink-2 hover:bg-surface-2"
                    )}
                  >
                    <input
                      type="radio"
                      name="bulk-workflow"
                      value={w.id}
                      checked={workflowId === w.id}
                      onChange={() => setWorkflowId(w.id)}
                      className="h-3.5 w-3.5 accent-primary"
                    />
                    <span className="truncate font-medium">{w.name || t("inbox.bulk_workflow.untitled")}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}

          {problems[0] && <p role="alert" className="text-[12.5px] text-red-400">{problems[0]}</p>}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>{t("common:actions.cancel")}</Button>
          <Button type="button" onClick={handleAdd} disabled={saving || !chosen || problems.length > 0}>
            {saving && <Loader2 aria-hidden="true" className="animate-spin" />}
            {saving ? t("inbox.bulk_workflow.adding") : n ? t("inbox.bulk_workflow.add_n", { count: n }) : t("inbox.bulk_workflow.add_contacts")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
