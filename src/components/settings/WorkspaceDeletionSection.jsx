import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { Loader2, ShieldAlert, Trash2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SkeletonLines } from "@/components/ui/skeleton";
import { Section } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import LockedButton from "@/components/access/LockedButton";
import { requestWorkspaceDeletion, undoWorkspaceDeletion, workspaceDeletionStatus } from "@/lib/dataRightsApi";
import { deletionConfirmWord, formatDeletionDate, timeLeftLabel } from "@/lib/dataRightsModel";
import { useTranslation, Trans } from "@/i18n/react";

/**
 * "Delete this workspace" for admins of a sub-account (the server checks): schedules the deletion through the same
 * daily purge the agency uses, with an undo window, and says plainly what goes, when, and how to undo.
 * `onChanged` runs after a request or an undo (the lock screen refreshes access with it).
 * `compact`: only the pending-deletion notice and Undo (for the lock screen); renders nothing when not scheduled.
 */
export default function WorkspaceDeletionSection({ accountId, onChanged, compact = false }) {
  const { t } = useTranslation("settings");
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
      <Section title={t("workspace.title")} className="mt-6">
        {failed ? <p className="text-[12.5px] text-ink-3">{t("workspace.load_failed")}</p> : <SkeletonLines lines={4} label={t("common:status.loading")} />}
      </Section>
    );
  }

  const undo = async () => {
    setBusy(true);
    try {
      await undoWorkspaceDeletion(accountId);
      toast.success(t("workspace.toasts.undone"), { description: t("workspace.toasts.undone_description") });
      await load();
      onChanged?.();
    } catch (e) {
      toast.error(e?.message || t("workspace.toasts.undo_failed"));
    } finally {
      setBusy(false);
    }
  };

  const request = async () => {
    // The name, or the workspace's id when it has no name: never nothing (the server checks the same word).
    const word = st.confirm_name || deletionConfirmWord(st.name, accountId);
    const named = Boolean(String(st.name || "").trim());
    const ok = await confirmAction({
      title: t("workspace.confirm.title", { name: named ? st.name.trim() : word }),
      description: [
        t("workspace.confirm.locked_out"),
        t("workspace.confirm.in_grace", { grace: st.grace_label }),
        t("workspace.confirm.until_then"),
        "",
        named ? t("workspace.confirm.type_name") : t("workspace.confirm.type_id"),
      ].join("\n"),
      confirmText: t("workspace.confirm.button"),
      typeToConfirm: word,
    });
    if (!ok) return;
    setBusy(true);
    try {
      const res = await requestWorkspaceDeletion(accountId, word);
      toast.success(t("workspace.toasts.scheduled"), { description: t("workspace.toasts.scheduled_description", { date: formatDeletionDate(res.purge_at) }) });
      await load();
      onChanged?.();
    } catch (e) {
      toast.error(e?.message || t("workspace.toasts.schedule_failed"));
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
          {t("workspace.pending.will_be_deleted", { date: formatDeletionDate(st.purge_at), left: timeLeftLabel(st.purge_at) })}
        </p>
        <p className="mt-1 text-red-200/90">
          {st.requested_by ? `${t("workspace.pending.asked_by", { name: st.requested_by })} ` : ""}
          {agencyAsked
            ? t("workspace.pending.agency_asked")
            : t("workspace.pending.admin_can_undo")}
        </p>
        {st.can_undo ? (
          <Button size="sm" variant="outline" className="mt-3" disabled={busy} onClick={undo}>
            {busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Undo2 aria-hidden="true" />}
            {t("workspace.undo")}
          </Button>
        ) : st.undo_locked ? (
          <LockedButton
            icon={Undo2}
            label={t("workspace.undo")}
            accountId={accountId}
            kind="plan"
            requestKey="billing:keep_account"
            requestText={t("workspace.locked.request")}
            reason={t("workspace.locked.reason")}
            help={t("workspace.locked.help")}
            size="sm"
            className="mt-3"
          >
            {t("workspace.undo")}
          </LockedButton>
        ) : (
          <p className="mt-2 text-red-200/90">{t("workspace.pending.started")}</p>
        )}
      </div>
    );
    return compact ? notice : <Section title={t("workspace.title")} className="mt-6">{notice}</Section>;
  }

  const held = st.legal_holds > 0;
  return (
    <Section title={t("workspace.title")} description={t("workspace.description")} className="mt-6">
      <div className="space-y-3 text-[12.5px] leading-5 text-ink-3">
        <ul className="list-disc space-y-1 pl-5">
          <li>
            <span className="text-ink-2">{t("workspace.facts.what_label")}</span> {t("workspace.facts.what")}
          </li>
          <li>
            <span className="text-ink-2">{t("workspace.facts.when_label")}</span> {t("workspace.facts.when", { grace: st.grace_label })}
          </li>
          <li>
            <span className="text-ink-2">{t("workspace.facts.undo_label")}</span> {t("workspace.facts.undo")}
          </li>
          <li>
            <span className="text-ink-2">{t("workspace.facts.stays_label")}</span> {t("workspace.facts.stays")}
          </li>
        </ul>
        <p>{t("workspace.export_first")}</p>
        {held && (
          <p role="alert" className="flex items-start gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-amber-200">
            <ShieldAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              {t("workspace.legal_hold", { count: st.legal_holds })}{" "}
              <Trans t={t} i18nKey="workspace.release_holds" components={{ link: <Link className="underline underline-offset-2" to={`/account/${accountId}/recordings`} /> }} />
            </span>
          </p>
        )}
        <Button variant="destructive" disabled={busy || held} onClick={request}>
          {busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Trash2 aria-hidden="true" />}
          {t("workspace.delete_button")}
        </Button>
      </div>
    </Section>
  );
}
