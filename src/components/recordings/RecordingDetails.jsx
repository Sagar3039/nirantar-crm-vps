import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Link2, Loader2, MessageSquare, ShieldCheck, ShieldOff, User } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { formatDateTime, isEnglish } from "@/i18n/format";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/app/kit";
import RecordingPlayer from "@/components/recordings/RecordingPlayer";
import LockedButton from "@/components/access/LockedButton";
import { promptText } from "@/components/app/confirm";
import { setRecordingLegalHold } from "@/lib/dataRightsApi";
import { holdPlacedText, releaseHoldConsequence } from "@/lib/dataRightsModel";
import { fetchCallActivity, formatDuration } from "@/lib/recordingService";
import {
  agentLabel, channelsKey, directionKey, isValidTimeZone, noticeKey, retentionDaysLeft, statusKey, triggerKey,
} from "@/components/recordings/recordingsQuery";

/** Absolute deep link to one recording. */
export function recordingLink(accountId, recordingId) {
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  return `${origin}/account/${accountId}/recordings/${encodeURIComponent(recordingId)}`;
}

function Meta({ label, children, wide = false }) {
  return (
    <div className={cn("min-w-0", wide && "sm:col-span-2 lg:col-span-3")}>
      <dt className="text-[11.5px] font-medium text-ink-4">{label}</dt>
      <dd className="mt-0.5 break-words text-[12.5px] text-ink-2">{children}</dd>
    </div>
  );
}

/** "Nov 19, 2026, 2:05 PM EST" in the sub-account's time zone when it has one, in the interface language. */
export function recordedAtText(iso, timeZone) {
  return formatDateTime(iso, {
    year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
    ...(isValidTimeZone(timeZone) ? { timeZone } : {}),
  }) || "—";
}

/**
 * Everything about one recording: player, numbers, agent, trigger, caller notice, timing, retention, legal hold, and
 * the call's disposition and notes (read once from the call's Activity doc when it is readable).
 * `canManage`: the person is an admin here (may place / release a legal hold; others see the control locked).
 * `onHoldChange(id, patch)`: after a hold was placed or released, so the list can show it without a reload.
 */
export default function RecordingDetails({
  recording, accountId, timeZone, agentName, retentionDays = 0, id, className, canManage = false, onHoldChange,
}) {
  const { t, i18n } = useTranslation("recordings");
  const [activity, setActivity] = useState(null);
  const [holdPatch, setHoldPatch] = useState(null); // { id, patch } after a change made here
  const [holdBusy, setHoldBusy] = useState(false);
  const r = recording && holdPatch?.id === recording.id ? { ...recording, ...holdPatch.patch } : recording;

  useEffect(() => {
    let cancelled = false;
    setActivity(null);
    if (!r?.call_sid) return undefined;
    fetchCallActivity(r.call_sid)
      .then((a) => !cancelled && setActivity(a))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [r?.call_sid]);

  if (!r) return null;

  const copyLink = async () => {
    const url = recordingLink(accountId, r.id);
    try {
      await navigator.clipboard.writeText(url);
      toast.success(t("details.link_copied"));
    } catch {
      toast.error(t("details.copy_failed"));
    }
  };

  const held = r.legal_hold === true;
  const changeHold = async () => {
    const reason = await promptText(held
      ? {
        title: t("details.release.title"),
        description: releaseHoldConsequence(r, retentionDays),
        label: t("details.release.label"),
        placeholder: t("details.release.placeholder"),
        confirmText: t("details.release.confirm"),
        required: false,
      }
      : {
        title: t("details.place.title"),
        description: t("details.place.description"),
        label: t("details.place.label"),
        placeholder: t("details.place.placeholder"),
        confirmText: t("details.place.confirm"),
        required: false,
      });
    if (reason === null) return;
    setHoldBusy(true);
    try {
      const res = await setRecordingLegalHold(accountId, r.id, !held, reason);
      const patch = Object.fromEntries(Object.entries(res || {}).filter(([k]) => k.startsWith("legal_hold")));
      setHoldPatch({ id: r.id, patch });
      onHoldChange?.(r.id, patch);
      toast.success(held ? t("details.hold_released") : t("details.hold_placed"));
    } catch (e) {
      toast.error(e?.message || t("details.hold_failed"));
    } finally {
      setHoldBusy(false);
    }
  };
  const HoldIcon = held ? ShieldOff : ShieldCheck;
  const holdLabel = held ? t("details.release_action") : t("details.place_action");

  const agent = agentLabel(r, agentName);
  const notice = noticeKey(r);
  const daysLeft = retentionDaysLeft(r, retentionDays);
  // The hold date keeps its en-GB format in English; other languages get their own date format.
  const placedText = holdPlacedText(r, timeZone, isEnglish() ? undefined : i18n.resolvedLanguage || i18n.language);
  const durationKnown = r.duration_seconds !== undefined && r.duration_seconds !== null;

  return (
    <div id={id} className={cn("space-y-3", className)}>
      <RecordingPlayer recording={r} />

      <dl className="grid grid-cols-2 gap-x-6 gap-y-2.5 sm:grid-cols-3">
        <Meta label={t("details.fields.from")}>{r.from_number || "—"}</Meta>
        <Meta label={t("details.fields.to")}>{r.to_number || "—"}</Meta>
        <Meta label={t("details.fields.direction")}>{t(`labels.direction.${directionKey(r)}`)}</Meta>
        <Meta label={t("details.fields.agent")}>
          {agent || <span className="text-ink-4">{t("details.agent_not_recorded")}</span>}
        </Meta>
        <Meta label={t("details.fields.trigger")}>{t(`labels.trigger.${triggerKey(r)}`)}</Meta>
        <Meta label={t("details.fields.notice")}>
          <StatusPill tone={notice === "announced" ? "green" : notice === "not_announced" ? "amber" : "neutral"}>
            {t(`labels.notice.${notice}`)}
          </StatusPill>
        </Meta>
        <Meta label={t("details.fields.recorded")}>{recordedAtText(r.created_date, timeZone)}</Meta>
        <Meta label={t("details.fields.duration")}>{durationKnown ? formatDuration(r.duration_seconds) : "—"}</Meta>
        <Meta label={t("details.fields.status")}>{t(`labels.status.${statusKey(r)}`)}</Meta>
        <Meta label={t("details.fields.channels")}>{t(`labels.channels.${channelsKey(r)}`)}</Meta>
        <Meta label={t("details.fields.retention")}>
          {r.legal_hold === true ? (
            <StatusPill tone="blue">{t("details.retention_on_hold")}</StatusPill>
          ) : daysLeft === null ? (
            t("details.retention_kept")
          ) : daysLeft === 0 ? (
            t("details.retention_today")
          ) : (
            t("details.retention_in_days", { count: daysLeft })
          )}
        </Meta>
        {held ? (
          <Meta label={t("details.fields.legal_hold")} wide>
            {r.legal_hold_reason ? <span className="whitespace-pre-wrap">{r.legal_hold_reason}</span> : <span className="text-ink-4">{t("details.no_reason")}</span>}
            {placedText ? <span className="block text-[11.5px] text-ink-4">{placedText}</span> : null}
          </Meta>
        ) : null}
        {activity?.disposition ? <Meta label={t("details.fields.disposition")}>{activity.disposition}</Meta> : null}
        {activity?.notes ? (
          <Meta label={t("details.fields.notes")} wide>
            <span className="whitespace-pre-wrap">{activity.notes}</span>
          </Meta>
        ) : null}
      </dl>

      <div className="flex flex-wrap items-center gap-1.5">
        {r.contact_id && (
          <>
            <Button asChild variant="outline" size="sm">
              <Link to={`/account/${accountId}/contacts/${encodeURIComponent(r.contact_id)}`}>
                <User aria-hidden="true" />
                {t("details.open_contact")}
              </Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link to={`/account/${accountId}/conversations?contactId=${encodeURIComponent(r.contact_id)}`}>
                <MessageSquare aria-hidden="true" />
                {t("details.open_conversation")}
              </Link>
            </Button>
          </>
        )}
        <Button type="button" variant="ghost" size="sm" onClick={copyLink}>
          <Link2 aria-hidden="true" />
          {t("details.copy_link")}
        </Button>
        {canManage ? (
          <Button type="button" variant="ghost" size="sm" disabled={holdBusy} onClick={changeHold}>
            {holdBusy ? <Loader2 aria-hidden="true" className="animate-spin" /> : <HoldIcon aria-hidden="true" />}
            {holdLabel}
          </Button>
        ) : (
          <LockedButton variant="ghost" size="sm" icon={HoldIcon} label={t("details.legal_hold_locked")} requestKey="recordings" accountId={accountId} help={t("details.hold_help")}>
            {holdLabel}
          </LockedButton>
        )}
      </div>
    </div>
  );
}
