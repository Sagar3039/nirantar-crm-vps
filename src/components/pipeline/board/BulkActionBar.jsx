import { useEffect, useState } from "react";
import {
  CircleDot,
  Columns3,
  ArrowRightLeft,
  UserRound,
  Tag,
  Workflow,
  Download,
  Trash2,
  X,
  Loader2,
  ChevronDown
} from "lucide-react";
import { collection, getDocs, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";
import { FormDialog, Field, fieldClass, EmptyState } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import PipelineStageDialog from "./PipelineStageDialog";
import LockedButton from "@/components/access/LockedButton";

const barBtn =
  "inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[12.5px] font-medium text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink disabled:pointer-events-none disabled:opacity-40 data-[state=open]:bg-surface-3";

const parseTags = (text) => [...new Set(String(text || "").split(/[,\n]/).map((t) => t.trim()).filter(Boolean))].slice(0, 50);

function TagsDialog({ open, onOpenChange, count, onSubmit }) {
  const [add, setAdd] = useState("");
  const [remove, setRemove] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => { if (open) { setAdd(""); setRemove(""); setSaving(false); } }, [open]);
  const addList = parseTags(add);
  const removeList = parseTags(remove);
  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => { if (!saving) onOpenChange(v); }}
      size="sm"
      title="Add or Remove Tags"
      description={`Changes the tags on ${count} selected ${count === 1 ? "opportunity" : "opportunities"}. Separate tags with commas.`}
      submitText="Update Tags"
      submitting={saving}
      submitDisabled={!addList.length && !removeList.length}
      onSubmit={async () => {
        setSaving(true);
        try {
          await onSubmit({ add: addList, remove: removeList });
          onOpenChange(false);
        } finally {
          setSaving(false);
        }
      }}
    >
      <div className="space-y-4">
        <Field label="Add these tags">
          <input type="text" value={add} onChange={(e) => setAdd(e.target.value)} placeholder="e.g. vip, follow-up" className={cn(fieldClass, "h-9")} />
        </Field>
        <Field label="Remove these tags">
          <input type="text" value={remove} onChange={(e) => setRemove(e.target.value)} placeholder="e.g. cold" className={cn(fieldClass, "h-9")} />
        </Field>
      </div>
    </FormDialog>
  );
}

function WorkflowDialog({ open, onOpenChange, accountId, contactCount, missingCount, onSubmit }) {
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
        setWorkflows(snap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .filter((w) => w.status === "active" && !w.deleted_at)
          .sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""))));
      })
      .catch((err) => alive && setLoadError(err?.code === "permission-denied" ? "You do not have access to workflows." : "Could not load your workflows. Close this and try again."))
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [open, accountId]);

  const chosen = workflows.find((w) => w.id === workflowId);
  const tooMany = contactCount > 500;

  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => { if (!saving) onOpenChange(v); }}
      size="sm"
      title="Add to Workflow"
      description={`Adds the contacts of the selected opportunities (${contactCount} ${contactCount === 1 ? "contact" : "contacts"}) to a published workflow. Contacts already in it are skipped.`}
      submitText={contactCount ? `Add ${contactCount} ${contactCount === 1 ? "Contact" : "Contacts"}` : "Add Contacts"}
      submitting={saving}
      submitDisabled={!chosen || !contactCount || tooMany}
      onSubmit={async () => {
        setSaving(true);
        try {
          await onSubmit(chosen);
          onOpenChange(false);
        } catch {
          /* the board already showed what went wrong; keep the dialog open to retry */
        } finally {
          setSaving(false);
        }
      }}
    >
      <div className="space-y-3">
        {missingCount > 0 && (
          <p className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-300">
            {missingCount} selected {missingCount === 1 ? "opportunity has" : "opportunities have"} no contact and will be left out.
          </p>
        )}
        {tooMany && <p role="alert" className="text-[12.5px] text-red-400">Add at most 500 contacts to a workflow at once. Select fewer opportunities.</p>}
        {loading ? (
          <p role="status" className="flex items-center justify-center gap-2 py-6 text-[13px] text-ink-3">
            <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> Loading workflows…
          </p>
        ) : loadError ? (
          <p role="alert" className="text-[12.5px] text-red-400">{loadError}</p>
        ) : workflows.length === 0 ? (
          <EmptyState compact icon={Workflow} title="No published workflows" body="Publish a workflow under Automation first, then add contacts to it here." />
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
                  <input type="radio" name="opp-bulk-workflow" value={w.id} checked={workflowId === w.id} onChange={() => setWorkflowId(w.id)} className="h-3.5 w-3.5 accent-primary" />
                  <span className="truncate font-medium">{w.name || "Untitled workflow"}</span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
      </div>
    </FormDialog>
  );
}

/**
 * Floating bar for the selected opportunities. Each action calls back into the board, which writes the change
 * (in batches) and records it in the Bulk Actions history.
 */
export default function BulkActionBar({
  count,
  busy = false,
  progress = null,
  hidden = false,
  accountId,
  stages = [],
  otherPipelines = [],
  assignees = [],
  canDelete = false,
  lockReason,
  contactCount = 0,
  missingContactCount = 0,
  onClear,
  onStatus,
  onStage,
  onMovePipeline,
  onOwner,
  onTags,
  onWorkflow,
  onExport,
  onDelete
}) {
  const [dialog, setDialog] = useState(null); // "pipeline" | "tags" | "workflow"
  if (!count) return null;

  return (
    <>
      <div
        role="toolbar"
        aria-label={`Bulk actions for ${count} selected`}
        className={cn(
          "fixed inset-x-3 bottom-4 z-40 mx-auto flex max-w-max flex-wrap items-center gap-1 rounded-xl border border-line-2 bg-surface-2 p-1.5 shadow-2xl transition-[transform,opacity] duration-200",
          hidden ? "pointer-events-none translate-y-24 opacity-0" : "translate-y-0 opacity-100"
        )}
      >
        <span className="flex h-8 items-center gap-2 px-2 text-[12.5px] font-medium text-ink tabular-nums">
          {busy && <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin text-ink-3" />}
          {busy && progress ? `Working… ${progress.done}/${progress.total}` : `${count} selected`}
        </span>
        <span aria-hidden="true" className="mx-0.5 h-5 w-px bg-line-2" />

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className={barBtn} disabled={busy}>
              <CircleDot aria-hidden="true" className="h-3.5 w-3.5" /> Status <ChevronDown aria-hidden="true" className="h-3 w-3 text-ink-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" side="top" className="w-40">
            <DropdownMenuItem onClick={() => onStatus("open")}>Open</DropdownMenuItem>
            <DropdownMenuItem onClick={() => onStatus("won")}>Won</DropdownMenuItem>
            <DropdownMenuItem onClick={() => onStatus("lost")}>Lost…</DropdownMenuItem>
            <DropdownMenuItem onClick={() => onStatus("abandoned")}>Abandoned</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className={barBtn} disabled={busy || !stages.length}>
              <Columns3 aria-hidden="true" className="h-3.5 w-3.5" /> Stage <ChevronDown aria-hidden="true" className="h-3 w-3 text-ink-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" side="top" className="max-h-72 w-52 overflow-y-auto">
            {stages.map((s) => (
              <DropdownMenuItem key={s.id} onClick={() => onStage(s)} className="gap-2">
                <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ background: s.color || "#64748b" }} />
                <span className="truncate">{s.name}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>

        <button type="button" className={barBtn} disabled={busy || !otherPipelines.length} onClick={() => setDialog("pipeline")} title={otherPipelines.length ? undefined : "There is no other pipeline"}>
          <ArrowRightLeft aria-hidden="true" className="h-3.5 w-3.5" /> Pipeline
        </button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className={barBtn} disabled={busy}>
              <UserRound aria-hidden="true" className="h-3.5 w-3.5" /> Owner <ChevronDown aria-hidden="true" className="h-3 w-3 text-ink-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" side="top" className="max-h-72 w-56 overflow-y-auto">
            <DropdownMenuItem onClick={() => onOwner(null)} className="text-ink-3">Unassigned</DropdownMenuItem>
            {assignees.length > 0 && <DropdownMenuSeparator />}
            {assignees.map((a) => (
              <DropdownMenuItem key={a.id} onClick={() => onOwner(a)}>
                <span className="truncate">{a.name || a.email || "Team member"}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>

        <button type="button" className={barBtn} disabled={busy} onClick={() => setDialog("tags")}>
          <Tag aria-hidden="true" className="h-3.5 w-3.5" /> Tags
        </button>
        <button type="button" className={barBtn} disabled={busy} onClick={() => setDialog("workflow")}>
          <Workflow aria-hidden="true" className="h-3.5 w-3.5" /> Workflow
        </button>
        <button type="button" className={barBtn} disabled={busy} onClick={onExport}>
          <Download aria-hidden="true" className="h-3.5 w-3.5" /> Export
        </button>
        {canDelete ? (
          <button type="button" className={cn(barBtn, "text-red-300 hover:bg-red-500/10 hover:text-red-300")} disabled={busy} onClick={onDelete}>
            <Trash2 aria-hidden="true" className="h-3.5 w-3.5" /> Delete
          </button>
        ) : (
          <LockedButton variant="ghost" size="sm" className={cn(barBtn, "[&_svg]:size-3.5")} icon={Trash2} label="Delete opportunities" requestKey="opportunities:delete_deals" accountId={accountId} reason={lockReason}>
            Delete
          </LockedButton>
        )}
        <span aria-hidden="true" className="mx-0.5 h-5 w-px bg-line-2" />
        <button type="button" aria-label="Clear selection" title="Clear selection" className={cn(barBtn, "w-8 justify-center px-0")} disabled={busy} onClick={onClear}>
          <X aria-hidden="true" className="h-3.5 w-3.5" />
        </button>
      </div>

      <PipelineStageDialog
        open={dialog === "pipeline"}
        onOpenChange={(v) => { if (!v) setDialog(null); }}
        title="Move to Another Pipeline"
        description={`Moves ${count} selected ${count === 1 ? "opportunity" : "opportunities"} into the pipeline and stage you pick.`}
        submitText={`Move ${count}`}
        pipelines={otherPipelines}
        onSubmit={({ pipeline, stage }) => onMovePipeline(pipeline, stage)}
      />
      <TagsDialog open={dialog === "tags"} onOpenChange={(v) => { if (!v) setDialog(null); }} count={count} onSubmit={onTags} />
      <WorkflowDialog
        open={dialog === "workflow"}
        onOpenChange={(v) => { if (!v) setDialog(null); }}
        accountId={accountId}
        contactCount={contactCount}
        missingCount={missingContactCount}
        onSubmit={onWorkflow}
      />
    </>
  );
}
