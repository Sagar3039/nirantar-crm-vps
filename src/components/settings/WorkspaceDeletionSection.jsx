import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { Loader2, ShieldAlert, Trash2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Section } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import LockedButton from "@/components/access/LockedButton";
import { requestWorkspaceDeletion, undoWorkspaceDeletion, workspaceDeletionStatus } from "@/lib/dataRightsApi";
import { deletionConfirmWord, formatDeletionDate, timeLeftLabel } from "@/lib/dataRightsModel";

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * "Delete this workspace" for admins of a sub-account (the server checks): schedules the deletion through the same
 * daily purge the agency uses, with an undo window, and says plainly what goes, when, and how to undo.
 * `onChanged` runs after a request or an undo (the lock screen refreshes access with it).
 * `compact`: only the pending-deletion notice and Undo (for the lock screen); renders nothing when not scheduled.
 */
export default function WorkspaceDeletionSection({ accountId, onChanged, compact = false }) {
  const [st, setSt] = useState(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    setFailed(false);
    return workspaceDeletionStatus(accountId).then(setSt).catch(() => setFailed(true));
  }, [accountId]);
  useEffect(() => { load(); }, [load]);

  if (compact && (!st || !st.pending)) return null;
  if (!st) {
    if (compact) return null;
    return (
      <Section title="Delete this workspace" className="mt-6">
        <p className="text-[12.5px] text-ink-3">{failed ? "Could not load the deletion settings. Refresh the page to try again." : "Loading…"}</p>
      </Section>
    );
  }

  const undo = async () => {
    setBusy(true);
    try {
      await undoWorkspaceDeletion(accountId);
      toast.success("Deletion cancelled. Nothing was removed.", { description: "Published workflows were moved to draft when the deletion was requested. Publish the ones you need again." });
      await load();
      onChanged?.();
    } catch (e) {
      toast.error(e?.message || "Could not undo the deletion");
    } finally {
      setBusy(false);
    }
  };

  const request = async () => {
    // The name, or the workspace's id when it has no name: never nothing (the server checks the same word).
    const word = st.confirm_name || deletionConfirmWord(st.name, accountId);
    const named = Boolean(String(st.name || "").trim());
    const ok = await confirmAction({
      title: `Delete "${named ? st.name.trim() : word}" permanently?`,
      description: [
        `Everyone except the agency owner is locked out right away, and published workflows stop.`,
        `In ${st.grace_label}, everything in this workspace is permanently deleted: contacts, conversations, opportunities, appointments, workflows, sites, payment records, uploaded files and call recordings.`,
        `Until then, you or the agency owner can undo it. The agency owner is told now.`,
        "",
        named ? "Type the name of the workspace to confirm." : "This workspace has no name: type its ID to confirm.",
      ].join("\n"),
      confirmText: "Delete Workspace",
      typeToConfirm: word,
    });
    if (!ok) return;
    setBusy(true);
    try {
      const res = await requestWorkspaceDeletion(accountId, word);
      toast.success("Workspace scheduled for deletion", { description: `It will be deleted on ${formatDeletionDate(res.purge_at)} unless someone undoes it.` });
      await load();
      onChanged?.();
    } catch (e) {
      toast.error(e?.message || "Could not schedule the deletion");
    } finally {
      setBusy(false);
    }
  };

  if (st.pending) {
    // The agency asked (or the deletion predates the record of who asked): only the agency can undo it, not this caller.
    const agencyAsked = Boolean(st.undo_locked);
    const notice = (
      <div role="status" className="rounded-lg border border-red-500/25 bg-red-500/10 px-4 py-3 text-left text-[13px] leading-5 text-red-200">
        <p className="font-semibold">
          This workspace will be permanently deleted on {formatDeletionDate(st.purge_at)} ({timeLeftLabel(st.purge_at)}).
        </p>
        <p className="mt-1 text-red-200/90">
          {st.requested_by ? `${st.requested_by} asked for it. ` : ""}
          {agencyAsked
            ? "Until then nothing has been removed. The agency asked for this deletion, so only the agency owner can undo it."
            : "Until then nothing has been removed, and an admin of this workspace or the agency owner can undo it."}
        </p>
        {st.can_undo ? (
          <Button size="sm" variant="outline" className="mt-3" disabled={busy} onClick={undo}>
            {busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Undo2 aria-hidden="true" />}
            Undo Deletion
          </Button>
        ) : st.undo_locked ? (
          <LockedButton
            icon={Undo2}
            label="Undo Deletion"
            accountId={accountId}
            kind="plan"
            requestKey="billing:keep_account"
            requestText="Ask to keep it"
            reason="The agency asked for this deletion, so only the agency owner can undo it."
            help="Ask them to keep this workspace before the deletion date."
            size="sm"
            className="mt-3"
          >
            Undo Deletion
          </LockedButton>
        ) : (
          <p className="mt-2 text-red-200/90">The deletion has started and can no longer be undone.</p>
        )}
      </div>
    );
    return compact ? notice : <Section title="Delete this workspace" className="mt-6">{notice}</Section>;
  }

  const held = st.legal_holds > 0;
  return (
    <Section title="Delete this workspace" description="Permanently remove this workspace and everything in it." className="mt-6">
      <div className="space-y-3 text-[12.5px] leading-5 text-ink-3">
        <ul className="list-disc space-y-1 pl-5">
          <li>
            <span className="text-ink-2">What is deleted:</span> every contact, company, opportunity, conversation, appointment, task,
            workflow, site, form, membership, invoice and payment record, uploaded file, and the phone and email settings.
            Call recording audio is deleted from the phone provider too.
          </li>
          <li>
            <span className="text-ink-2">When:</span> {st.grace_label} after you confirm. From the moment you confirm, everyone except
            the agency owner is locked out and published workflows stop.
          </li>
          <li>
            <span className="text-ink-2">How to undo:</span> until that date, an admin of this workspace or the agency owner can choose
            Undo Deletion here or on the screen people see when they sign in. The agency owner gets a notification and an email.
          </li>
          <li>
            <span className="text-ink-2">What stays:</span> team members keep their logins (they just lose access to this workspace), and
            the audit log keeps a record of the deletion.
          </li>
        </ul>
        <p>Download an export first (above): once the workspace is deleted, nothing can be recovered.</p>
        {held && (
          <p role="alert" className="flex items-start gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-amber-200">
            <ShieldAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              {plural(st.legal_holds, "call recording")} {st.legal_holds === 1 ? "is" : "are"} on legal hold, so this workspace cannot be deleted.
              Release each hold first in <Link className="underline underline-offset-2" to={`/account/${accountId}/recordings`}>Call Recordings</Link>.
            </span>
          </p>
        )}
        <Button variant="destructive" disabled={busy || held} onClick={request}>
          {busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Trash2 aria-hidden="true" />}
          Delete This Workspace
        </Button>
      </div>
    </Section>
  );
}
