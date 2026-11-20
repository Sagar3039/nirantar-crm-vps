import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { Download, Loader2, ShieldAlert, Trash2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PageHeader, Section } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { agencyDeletionStatus, requestAgencyDeletion, undoAgencyDeletion } from "@/lib/dataRightsApi";
import { formatDeletionDate, timeLeftLabel } from "@/lib/dataRightsModel";

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * Agency Settings > Data & Deletion (agency owners; the server checks): export each sub-account, or ask for the
 * whole agency to be deleted after a 14-day undo window. The deletion itself is done by the daily lifecycle job.
 */
export default function AgencyDataDeletion({ agencyId }) {
  const [st, setSt] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    setError("");
    return agencyDeletionStatus(agencyId).then(setSt).catch((e) => setError(e?.message || "Could not load this page."));
  }, [agencyId]);
  useEffect(() => { load(); }, [load]);

  const request = async () => {
    const ok = await confirmAction({
      title: `Delete "${st.name}" and everything in it?`,
      description: [
        `Nothing changes today. In ${st.grace_days} days the agency, its ${plural(st.sub_accounts.length, "sub-account")}, all their data and uploaded files, and every team login are permanently deleted.`,
        "Every agency owner gets a notification and an email now, and any owner can undo it until then.",
        "",
        "Type the name of the agency to confirm.",
      ].join("\n"),
      confirmText: "Delete Agency",
      typeToConfirm: st.name,
    });
    if (!ok) return;
    setBusy(true);
    try {
      const res = await requestAgencyDeletion(agencyId, st.name);
      toast.success("Agency scheduled for deletion", { description: `It will be deleted on ${formatDeletionDate(res.purge_at)} unless an owner undoes it.` });
      await load();
    } catch (e) {
      toast.error(e?.message || "Could not schedule the deletion");
    } finally {
      setBusy(false);
    }
  };

  const undo = async () => {
    setBusy(true);
    try {
      await undoAgencyDeletion(agencyId);
      toast.success("Deletion cancelled. Nothing was removed.");
      await load();
    } catch (e) {
      toast.error(e?.message || "Could not undo the deletion");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader title="Data & Deletion" description="Take your data with you, or have the agency permanently deleted." />
      {error && <p role="alert" className="mb-4 text-[13px] text-red-300">{error}</p>}
      {!st && !error && <p className="text-[13px] text-ink-3">Loading…</p>}
      {st && (
        <>
          <Section title="Export your data" description="Each sub-account is exported on its own, as one zip file.">
            {st.sub_accounts.length === 0 ? (
              <p className="text-[12.5px] text-ink-3">This agency has no sub-accounts.</p>
            ) : (
              <ul className="divide-y divide-line rounded-lg border border-line">
                {st.sub_accounts.map((s) => (
                  <li key={s.id} className="flex items-center justify-between gap-3 px-3 py-2 text-[13px]">
                    <span className="truncate text-ink">{s.name}</span>
                    <Button asChild size="sm" variant="outline">
                      <Link to={`/account/${s.id}/settings-account?tab=data`}><Download aria-hidden="true" /> Export</Link>
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section title="Delete this agency" className="mt-6">
            {st.pending ? (
              <div role="status" className="rounded-lg border border-red-500/25 bg-red-500/10 px-4 py-3 text-[13px] leading-5 text-red-200">
                <p className="font-semibold">
                  This agency will be permanently deleted on {formatDeletionDate(st.purge_at)} ({timeLeftLabel(st.purge_at)}).
                </p>
                <p className="mt-1 text-red-200/90">
                  {st.requested_by ? `${st.requested_by} asked for it. ` : ""}Everything keeps working until then, and any agency owner can undo it.
                </p>
                {st.can_undo ? (
                  <Button size="sm" variant="outline" className="mt-3" disabled={busy} onClick={undo}>
                    {busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Undo2 aria-hidden="true" />}
                    Undo Deletion
                  </Button>
                ) : (
                  <p className="mt-2 text-red-200/90">The deletion has started and can no longer be undone.</p>
                )}
              </div>
            ) : (
              <div className="space-y-3 text-[12.5px] leading-5 text-ink-3">
                <ul className="list-disc space-y-1 pl-5">
                  <li>
                    <span className="text-ink-2">What is deleted:</span> the agency, its {plural(st.sub_accounts.length, "sub-account")} with
                    everything in them (contacts, conversations, opportunities, calendars, workflows, sites, payment records, uploaded files,
                    call recordings), snapshots, API keys, and every team login of the agency.
                  </li>
                  <li>
                    <span className="text-ink-2">When:</span> {st.grace_days} days after you confirm. Nothing changes until then.
                  </li>
                  <li>
                    <span className="text-ink-2">How to undo:</span> any agency owner can come back here and choose Undo Deletion before that date.
                  </li>
                  <li>
                    <span className="text-ink-2">What stays:</span> invoices and payments of your own subscription (accounting records) and the
                    audit log. Cancel the subscription separately in Billing if you do not want to be charged again.
                  </li>
                </ul>
                <p>Export each sub-account first: once the agency is deleted, nothing can be recovered.</p>
                {st.legal_holds > 0 && (
                  <p role="alert" className="flex items-start gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-amber-200">
                    <ShieldAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>
                      {plural(st.legal_holds, "call recording")} in {st.legal_hold_sub_accounts.join(", ")} {st.legal_holds === 1 ? "is" : "are"} on
                      legal hold, so the agency cannot be deleted. Release each hold first (open the sub-account, then Call Recordings).
                    </span>
                  </p>
                )}
                <Button variant="destructive" disabled={busy || st.legal_holds > 0} onClick={request}>
                  {busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Trash2 aria-hidden="true" />}
                  Delete This Agency
                </Button>
              </div>
            )}
          </Section>
        </>
      )}
    </>
  );
}
