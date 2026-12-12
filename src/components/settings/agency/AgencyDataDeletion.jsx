import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { Download, Loader2, ShieldAlert, Trash2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SkeletonLines, SkeletonList } from "@/components/ui/skeleton";
import { PageHeader, Section } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { agencyDeletionStatus, requestAgencyDeletion, undoAgencyDeletion } from "@/lib/dataRightsApi";
import { formatDeletionDate, timeLeftLabel } from "@/lib/dataRightsModel";
import { useTranslation } from "@/i18n/react";

/**
 * Agency Settings > Data & Deletion (agency owners; the server checks): export each sub-account, or ask for the
 * whole agency to be deleted after a 14-day undo window. The deletion itself is done by the daily lifecycle job.
 */
export default function AgencyDataDeletion({ agencyId }) {
  const { t } = useTranslation("settings");
  const [st, setSt] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    setError("");
    return agencyDeletionStatus(agencyId).then(setSt).catch((e) => setError(e?.message || t("agency.deletion.load_failed")));
  }, [agencyId]);
  useEffect(() => { load(); }, [load]);

  const request = async () => {
    const ok = await confirmAction({
      title: t("agency.deletion.confirm_title", { name: st.name }),
      description: [
        t("agency.deletion.confirm_what", { count: st.sub_accounts.length, days: st.grace_days }),
        t("agency.deletion.confirm_notify"),
        "",
        t("agency.deletion.confirm_type"),
      ].join("\n"),
      confirmText: t("agency.deletion.confirm_button"),
      typeToConfirm: st.name,
    });
    if (!ok) return;
    setBusy(true);
    try {
      const res = await requestAgencyDeletion(agencyId, st.name);
      toast.success(t("agency.deletion.scheduled"), { description: t("agency.deletion.scheduled_body", { date: formatDeletionDate(res.purge_at) }) });
      await load();
    } catch (e) {
      toast.error(e?.message || t("agency.deletion.schedule_failed"));
    } finally {
      setBusy(false);
    }
  };

  const undo = async () => {
    setBusy(true);
    try {
      await undoAgencyDeletion(agencyId);
      toast.success(t("agency.deletion.cancelled"));
      await load();
    } catch (e) {
      toast.error(e?.message || t("agency.deletion.undo_failed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader title={t("agency.deletion.title")} description={t("agency.deletion.description")} />
      {error && <p role="alert" className="mb-4 text-[13px] text-red-300">{error}</p>}
      {!st && !error && (
        <>
          <Section title={t("agency.deletion.export_title")} description={t("agency.deletion.export_body")}>
            <SkeletonList rows={3} avatar={false} dense label={t("common:status.loading")} className="rounded-lg border border-line" />
          </Section>
          <Section title={t("agency.deletion.delete_title")} className="mt-6">
            <SkeletonLines lines={5} label={t("common:status.loading")} />
          </Section>
        </>
      )}
      {st && (
        <>
          <Section title={t("agency.deletion.export_title")} description={t("agency.deletion.export_body")}>
            {st.sub_accounts.length === 0 ? (
              <p className="text-[12.5px] text-ink-3">{t("agency.deletion.no_subs")}</p>
            ) : (
              <ul className="divide-y divide-line rounded-lg border border-line">
                {st.sub_accounts.map((s) => (
                  <li key={s.id} className="flex items-center justify-between gap-3 px-3 py-2 text-[13px]">
                    <span className="truncate text-ink">{s.name}</span>
                    <Button asChild size="sm" variant="outline">
                      <Link to={`/account/${s.id}/settings-account?tab=data`}><Download aria-hidden="true" /> {t("common:actions.export")}</Link>
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section title={t("agency.deletion.delete_title")} className="mt-6">
            {st.pending ? (
              <div role="status" className="rounded-lg border border-red-500/25 bg-red-500/10 px-4 py-3 text-[13px] leading-5 text-red-200">
                <p className="font-semibold">
                  {t("agency.deletion.pending", { date: formatDeletionDate(st.purge_at), left: timeLeftLabel(st.purge_at) })}
                </p>
                <p className="mt-1 text-red-200/90">
                  {st.requested_by ? t("agency.deletion.pending_by", { name: st.requested_by }) : t("agency.deletion.pending_body")}
                </p>
                {st.can_undo ? (
                  <Button size="sm" variant="outline" className="mt-3" disabled={busy} onClick={undo}>
                    {busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Undo2 aria-hidden="true" />}
                    {t("agency.deletion.undo")}
                  </Button>
                ) : (
                  <p className="mt-2 text-red-200/90">{t("agency.deletion.started")}</p>
                )}
              </div>
            ) : (
              <div className="space-y-3 text-[12.5px] leading-5 text-ink-3">
                <ul className="list-disc space-y-1 pl-5">
                  <li>
                    <span className="text-ink-2">{t("agency.deletion.what_label")}</span> {t("agency.deletion.what", { count: st.sub_accounts.length })}
                  </li>
                  <li>
                    <span className="text-ink-2">{t("agency.deletion.when_label")}</span> {t("agency.deletion.when", { days: st.grace_days })}
                  </li>
                  <li>
                    <span className="text-ink-2">{t("agency.deletion.undo_label")}</span> {t("agency.deletion.undo_how")}
                  </li>
                  <li>
                    <span className="text-ink-2">{t("agency.deletion.stays_label")}</span> {t("agency.deletion.stays")}
                  </li>
                </ul>
                <p>{t("agency.deletion.export_first")}</p>
                {st.legal_holds > 0 && (
                  <p role="alert" className="flex items-start gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-amber-200">
                    <ShieldAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>
                      {t("agency.deletion.legal_hold", { count: st.legal_holds, subs: st.legal_hold_sub_accounts.join(", ") })}
                    </span>
                  </p>
                )}
                <Button variant="destructive" disabled={busy || st.legal_holds > 0} onClick={request}>
                  {busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Trash2 aria-hidden="true" />}
                  {t("agency.deletion.delete_button")}
                </Button>
              </div>
            )}
          </Section>
        </>
      )}
    </>
  );
}
