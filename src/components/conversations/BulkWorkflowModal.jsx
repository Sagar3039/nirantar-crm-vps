import { useEffect, useState } from "react";
import { Workflow, X, Loader2, AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { collection, getDocs, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { enrollContactsInWorkflow } from "@/lib/workflowEnrollApi";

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
      const res = await enrollContactsInWorkflow({ accountId, automationId: chosen.id, contactIds: contacts.map((c) => c.id) });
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
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4" onClick={() => !saving && onClose()} role="dialog" aria-modal="true" aria-label="Add to workflow">
      <div className="bg-card border border-border rounded-xl p-6 w-full max-w-md shadow-2xl space-y-4 animate-in zoom-in-95 duration-150" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between pb-2 border-b border-border">
          <div className="flex items-center gap-2">
            <Workflow aria-hidden="true" className="w-4 h-4 text-primary" />
            <h3 className="text-sm font-semibold text-foreground">Add to workflow</h3>
          </div>
          <button type="button" onClick={onClose} disabled={saving} aria-label="Close" className="text-muted-foreground hover:text-foreground cursor-pointer disabled:opacity-50"><X aria-hidden="true" className="w-4 h-4" /></button>
        </div>

        <p className="text-xs text-muted-foreground leading-relaxed">
          Add {n} selected contact{n === 1 ? "" : "s"} to a published workflow. The workflow runs from its first step for each contact.
        </p>
        {unsavedCount > 0 && (
          <p className="flex items-start gap-1.5 text-xs text-amber-300"><AlertTriangle aria-hidden="true" className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />{unsavedCount} selected conversation{unsavedCount === 1 ? " is" : "s are"} not a saved contact yet and will be left out.</p>
        )}

        {loading ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground py-6 justify-center"><Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" /> Loading workflows…</div>
        ) : loadError ? (
          <p className="text-xs text-red-400">{loadError}</p>
        ) : workflows.length === 0 ? (
          <p className="text-xs text-muted-foreground py-4 text-center">No published workflows yet. Publish one under Automation first.</p>
        ) : (
          <div className="max-h-64 overflow-y-auto space-y-1.5 pr-1">
            {workflows.map((w) => (
              <label key={w.id} className={`flex items-center gap-2.5 rounded-xl border px-3 py-2 text-xs cursor-pointer transition-colors ${workflowId === w.id ? "border-primary bg-primary/5" : "border-border hover:bg-muted/40"}`}>
                <input type="radio" name="bulk-workflow" value={w.id} checked={workflowId === w.id} onChange={() => setWorkflowId(w.id)} className="accent-primary" />
                <span className="font-semibold text-foreground truncate">{w.name || "Untitled workflow"}</span>
              </label>
            ))}
          </div>
        )}

        {problems[0] && <p className="text-xs text-red-400">{problems[0]}</p>}

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
          <button type="button" onClick={onClose} disabled={saving} className="px-3.5 py-1.5 text-xs font-semibold rounded-lg border border-border hover:bg-muted cursor-pointer disabled:opacity-50">Cancel</button>
          <button type="button" onClick={handleAdd} disabled={saving || !chosen || problems.length > 0} className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 cursor-pointer disabled:opacity-50">
            {saving && <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" />}
            Add {n || ""} contact{n === 1 ? "" : "s"}
          </button>
        </div>
      </div>
    </div>
  );
}
