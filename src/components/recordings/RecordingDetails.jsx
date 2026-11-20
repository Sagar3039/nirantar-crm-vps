import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Link2, Loader2, MessageSquare, ShieldCheck, ShieldOff, User } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/app/kit";
import RecordingPlayer from "@/components/recordings/RecordingPlayer";
import LockedButton from "@/components/access/LockedButton";
import { promptText } from "@/components/app/confirm";
import { setRecordingLegalHold } from "@/lib/dataRightsApi";
import { holdPlacedText, releaseHoldConsequence } from "@/lib/dataRightsModel";
import { fetchCallActivity, formatDuration } from "@/lib/recordingService";
import {
  agentLabel, channelsLabel, directionLabel, formatRecordingDate, noticeLabel, retentionDaysLeft, statusLabel,
  triggerLabel,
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

const HOLD_HELP = "Only admins of this account can place or release a legal hold.";

/**
 * Everything about one recording: player, numbers, agent, trigger, caller notice, timing, retention, legal hold, and
 * the call's disposition and notes (read once from the call's Activity doc when it is readable).
 * `canManage`: the person is an admin here (may place / release a legal hold; others see the control locked).
 * `onHoldChange(id, patch)`: after a hold was placed or released, so the list can show it without a reload.
 */
export default function RecordingDetails({
  recording, accountId, timeZone, agentName, retentionDays = 0, id, className, canManage = false, onHoldChange,
}) {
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
      toast.success("Link copied");
    } catch {
      toast.error("Could not copy the link. Copy it from the address bar instead.");
    }
  };

  const held = r.legal_hold === true;
  const changeHold = async () => {
    const reason = await promptText(held
      ? {
        title: "Release the legal hold?",
        description: releaseHoldConsequence(r, retentionDays),
        label: "Why is the hold being released? (optional, saved in the audit log)",
        placeholder: "For example: case closed",
        confirmText: "Release Hold",
        required: false,
      }
      : {
        title: "Place a legal hold",
        description: "While on hold, this recording cannot be deleted by anyone, is skipped by the retention period, and is kept even if this account is deleted. This account cannot be deleted while it is on hold.",
        label: "Reason (optional, shown here and saved in the audit log)",
        placeholder: "For example: dispute with the customer, case 2291",
        confirmText: "Place Hold",
        required: false,
      });
    if (reason === null) return;
    setHoldBusy(true);
    try {
      const res = await setRecordingLegalHold(accountId, r.id, !held, reason);
      const patch = Object.fromEntries(Object.entries(res || {}).filter(([k]) => k.startsWith("legal_hold")));
      setHoldPatch({ id: r.id, patch });
      onHoldChange?.(r.id, patch);
      toast.success(held ? "Legal hold released" : "Recording placed on legal hold");
    } catch (e) {
      toast.error(e?.message || "Could not change the legal hold");
    } finally {
      setHoldBusy(false);
    }
  };
  const HoldIcon = held ? ShieldOff : ShieldCheck;
  const holdLabel = held ? "Release Legal Hold" : "Place Legal Hold";

  const agent = agentLabel(r, agentName);
  const notice = noticeLabel(r);
  const daysLeft = retentionDaysLeft(r, retentionDays);
  const durationKnown = r.duration_seconds !== undefined && r.duration_seconds !== null;

  return (
    <div id={id} className={cn("space-y-3", className)}>
      <RecordingPlayer recording={r} />

      <dl className="grid grid-cols-2 gap-x-6 gap-y-2.5 sm:grid-cols-3">
        <Meta label="From">{r.from_number || "—"}</Meta>
        <Meta label="To">{r.to_number || "—"}</Meta>
        <Meta label="Direction">{directionLabel(r)}</Meta>
        <Meta label="Agent">
          {agent || <span className="text-ink-4">Not recorded</span>}
        </Meta>
        <Meta label="Trigger">{triggerLabel(r)}</Meta>
        <Meta label="Caller notice">
          <StatusPill tone={notice === "Announced" ? "green" : notice === "Not announced" ? "amber" : "neutral"}>
            {notice}
          </StatusPill>
        </Meta>
        <Meta label="Recorded">{formatRecordingDate(r.created_date, timeZone)}</Meta>
        <Meta label="Duration">{durationKnown ? formatDuration(r.duration_seconds) : "—"}</Meta>
        <Meta label="Status">{statusLabel(r)}</Meta>
        <Meta label="Channels">{channelsLabel(r)}</Meta>
        <Meta label="Retention">
          {r.legal_hold === true ? (
            <StatusPill tone="blue">On hold - never auto-deleted</StatusPill>
          ) : daysLeft === null ? (
            "Kept until deleted"
          ) : daysLeft === 0 ? (
            "Deletes today"
          ) : (
            `Deletes in ${daysLeft} day${daysLeft === 1 ? "" : "s"}`
          )}
        </Meta>
        {held ? (
          <Meta label="Legal hold" wide>
            {r.legal_hold_reason ? <span className="whitespace-pre-wrap">{r.legal_hold_reason}</span> : <span className="text-ink-4">No reason given</span>}
            {holdPlacedText(r, timeZone) ? <span className="block text-[11.5px] text-ink-4">{holdPlacedText(r, timeZone)}</span> : null}
          </Meta>
        ) : null}
        {activity?.disposition ? <Meta label="Disposition">{activity.disposition}</Meta> : null}
        {activity?.notes ? (
          <Meta label="Call notes" wide>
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
                Open Contact
              </Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link to={`/account/${accountId}/conversations?contactId=${encodeURIComponent(r.contact_id)}`}>
                <MessageSquare aria-hidden="true" />
                Open Conversation
              </Link>
            </Button>
          </>
        )}
        <Button type="button" variant="ghost" size="sm" onClick={copyLink}>
          <Link2 aria-hidden="true" />
          Copy Link
        </Button>
        {canManage ? (
          <Button type="button" variant="ghost" size="sm" disabled={holdBusy} onClick={changeHold}>
            {holdBusy ? <Loader2 aria-hidden="true" className="animate-spin" /> : <HoldIcon aria-hidden="true" />}
            {holdLabel}
          </Button>
        ) : (
          <LockedButton variant="ghost" size="sm" icon={HoldIcon} label="Legal hold" requestKey="recordings" accountId={accountId} help={HOLD_HELP}>
            {holdLabel}
          </LockedButton>
        )}
      </div>
    </div>
  );
}
