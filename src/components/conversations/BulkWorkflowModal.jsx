import { useEffect, useState } from "react";
import { Workflow, Loader2, AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { collection, getDocs, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { enrollContactsInWorkflow } from "@/lib/workflowEnrollApi";
import { cn } from "@/lib/utils";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/app/kit";

/**
 * Conversations bulk bar → Add to workflow. Lists the published workflows of this sub-account and enrols the selected
 * contacts into the one chosen. `contacts` are real Contact records (unsaved numbers are excluded by the caller).
 */
export default function BulkWorkflowModal({ open, onClose, accountId, contacts = [], unsavedCount = 0, onComplete }) {
  const [workflows, setWorkflows] = useState([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [workflowId, setWorkflowId] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open || !accountId) return undefined;
    let alive = true;
    setWorkflowId(""); setSaving(false); setLoadError(""); setLoading(true);
    getDocs(query(collection(db, "Automation"), where("sub_account_id", "==", accountId)))
      .then((snap) => {
        if (!alive) return;
        const list = snap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .filter((w) => w.status === "active" && !w.deleted_at)
          .sort((a, b) => (a.name || "").localeCompare(b.name || ""));
        setWorkflows(list);
      })
      .catch(() => alive && setLoadError("Could not load your workflows."))
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [open, accountId]);

  if (!open) return null;

  const chosen = workflows.find((w) => w.id === workflowId);
  const n = contacts.length;
  const problems = [
    n === 0 && "None of the selected conversations belong to a saved contact.",
    n > 500 && "Add at most 500 contacts to a workflow at once.",
  ].filter(Boolean);

  const handleAdd = async () => {
    if (!chosen || problems.length) return;
    setSaving(true);
    try {
      const res = await enrollContactsInWorkflow({ accountId, automationId: chosen.id, contactIds: contacts.map((c) => c.id), source: "conversations" });
      const parts = [`${res.enrolled} added to "${res.workflowName || chosen.name}"`];
      if (res.skipped) parts.push(`${res.skipped} already in it`);
      if (res.failed) parts.push(`${res.failed} failed`);
      if (res.notFound) parts.push(`${res.notFound} not found`);
      (res.failed ? toast.warning : toast.success)(parts.join(" · "));
      onComplete?.(res);
      onClose();
    } catch (err) {
      console.error("Add to workflow failed:", err);
      toast.error(err?.message || "Could not add the contacts to the workflow.");
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !saving) onClose(); }}>
      <DialogContent className="flex max-h-[88vh] max-w-md flex-col gap-0 p-0">
        <div className="border-b border-line px-5 py-4 pr-12">
          <DialogTitle className="text-[15px] font-semibold text-ink">Add Contacts to Workflow</DialogTitle>
          <DialogDescription className="mt-0.5 text-[12.5px] text-ink-3">
            Add {n} selected contact{n === 1 ? "" : "s"} to a published workflow. The workflow runs from its first step for each contact.
          </DialogDescription>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
          {unsavedCount > 0 && (
            <p className="flex items-start gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-300">
              <AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {unsavedCount} selected conversation{unsavedCount === 1 ? " is" : "s are"} not a saved contact yet and will be left out.
            </p>
          )}

          {loading ? (
            <div role="status" className="flex items-center justify-center gap-2 py-8 text-[13px] text-ink-3">
              <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> Loading workflows…
            </div>
          ) : loadError ? (
            <p role="alert" className="text-[12.5px] text-red-400">{loadError} Close this dialog and try again.</p>
          ) : workflows.length === 0 ? (
            <EmptyState
              compact
              icon={Workflow}
              title="No published workflows"
              body="Publish a workflow under Automation first, then add contacts to it here."
            />
          ) : (
            <fieldset>
              <legend className="mb-1.5 block text-[12.5px] font-medium text-ink-2">Workflow</legend>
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
                    <span className="truncate font-medium">{w.name || "Untitled workflow"}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}

          {problems[0] && <p role="alert" className="text-[12.5px] text-red-400">{problems[0]}</p>}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="button" onClick={handleAdd} disabled={saving || !chosen || problems.length > 0}>
            {saving && <Loader2 aria-hidden="true" className="animate-spin" />}
            {saving ? "Adding…" : n ? `Add ${n} Contact${n === 1 ? "" : "s"}` : "Add Contacts"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
