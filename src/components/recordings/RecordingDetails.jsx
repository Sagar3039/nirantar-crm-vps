import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Link2, MessageSquare, User } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/app/kit";
import RecordingPlayer from "@/components/recordings/RecordingPlayer";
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

/**
 * Everything about one recording: player, numbers, agent, trigger, caller notice, timing, retention, and the call's
 * disposition and notes (read once from the call's Activity doc when it is readable).
 */
export default function RecordingDetails({ recording: r, accountId, timeZone, agentName, retentionDays = 0, id, className }) {
  const [activity, setActivity] = useState(null);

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
      </div>
    </div>
  );
}
