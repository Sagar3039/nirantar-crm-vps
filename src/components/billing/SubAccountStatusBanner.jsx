import { useState } from "react";
import { httpsCallable } from "@/lib/callable";
import { toast } from "sonner";
import { PauseCircle, Trash2 } from "lucide-react";
import { functions } from "@/lib/firebase";
import { useEntitlements } from "@/lib/EntitlementsContext";

/**
 * GHL: when an agency pauses (or schedules deletion of) a sub-account, its own users are locked
 * out but agency admins can still open it - with this banner saying so.
 */
export default function SubAccountStatusBanner({ accountId }) {
  const ent = useEntitlements();
  const [busy, setBusy] = useState(false);
  if (!ent.accountPaused || !ent.agencyWide) return null;
  const deleting = ent.accountLifecycle === "pending_deletion";

  const act = async (action, ok) => {
    setBusy(true);
    try {
      await httpsCallable(functions, "subAccountLifecycle")({ accountId, action });
      toast.success(ok);
      window.dispatchEvent(new Event("billing:changed"));
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div role="status" className={`flex min-h-9 items-center gap-2.5 border-b px-4 py-1.5 text-[12.5px] ${deleting ? "border-red-500/20 bg-red-500/[0.06]" : "border-line bg-surface-2"}`}>
      {deleting ? <Trash2 aria-hidden="true" className="w-3.5 h-3.5 shrink-0 text-red-300" /> : <PauseCircle aria-hidden="true" className="w-3.5 h-3.5 shrink-0 text-ink-3" />}
      <span className="flex-1 text-ink-2">
        {deleting
          ? "This sub-account is scheduled for deletion. Its users are locked out and its data will be permanently deleted when the undo window ends (see Sub-Accounts for the date)."
          : "This sub-account is paused. Its users cannot log in and its published workflows were moved to draft. You can still open it as an agency admin."}
      </span>
      <button type="button" disabled={busy} onClick={() => (deleting ? act("undo_delete", "Deletion undone") : act("resume", "Sub-account resumed"))}
        className="whitespace-nowrap rounded-md px-2 py-1 font-medium text-ink transition-colors hover:bg-surface-3 disabled:opacity-50">
        {busy ? "Working…" : deleting ? "Undo Delete" : "Resume Sub-account"}
      </button>
    </div>
  );
}
