import React from "react";
import { useParams } from "react-router-dom";
import {
  Check, CheckCheck, Clock, AlertCircle,
  Mail, Lock, FileText, PhoneIncoming, PhoneOutgoing,
  PhoneMissed, Timer,
  Mic, Loader2, Download,
  MessageSquare, MessagesSquare, Facebook, Instagram
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { usePhotoSrc } from "@/components/contacts/ContactPhoto";
import { renderTemplate } from "@/lib/templateRender";
import { pgRequest } from "@/lib/contactsApi";
import RecordingPlayer, { RecordingLockedNotice } from "@/components/recordings/RecordingPlayer";
import { formatBytes } from "@/lib/conversationMessaging";
import { channelLabel } from "@/lib/conversationChannels";
import { useAuth } from "@/lib/AuthContext";
import { getScopedUser } from "@/lib/permissions";
import { canAccessRecordings } from "@/lib/recordingService";
import { activityRecordingSid } from "@/lib/recordingPlayback";
import { deliveryFailureText } from "@/lib/messageInfoModel";
import { inboundEmailNote } from "@/lib/workspaceEmail";
import { backendEnv } from "@/lib/backendEnv";
import { attachmentKind, attachmentLabel, canPlayInBrowser, fileHref, isVpsFile, needsServerCopy } from "@/lib/conversationMediaModel";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useTranslation } from "@/i18n/react";
import { t as tr } from "@/i18n";
import { formatDate, formatDateTime, formatTime, isEnglish } from "@/i18n/format";

export { deliveryFailureText };

const VIDEO_STYLE = "block max-h-72 w-[280px] max-w-full rounded-lg border bg-black";

/** Copies provider media (Twilio / Meta) to the CRM file store once per message per page load. */
const copyRequests = new Map(); // `${accountId}/${messageId}` -> Promise<attachments | null>
function requestServerCopy(accountId, messageId) {
  const key = `${accountId}/${messageId}`;
  if (!copyRequests.has(key)) {
    copyRequests.set(key, pgRequest("POST", `/v1/accounts/${encodeURIComponent(accountId)}/messages/${encodeURIComponent(messageId)}/media/fetch`, { body: {} })
      .then((r) => (Array.isArray(r?.attachments) ? r.attachments : null))
      .catch(() => null));
  }
  return copyRequests.get(key);
}

function MediaUnavailable({ label, kind, border, pending = false }) {
  const { t } = useTranslation("conversations");
  return (
    <span
      data-attachment-kind={kind}
      className={cn("inline-flex max-w-full items-center gap-1.5 rounded-lg border bg-surface-1 px-2 py-1 text-[12px] text-ink-3", border)}
      title={pending ? t("thread.media.getting") : t("thread.media.gone")}
    >
      {pending ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0 animate-spin" /> : <FileText aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />}
      <span className="truncate">{label}</span>
      <span className="text-ink-4">{pending ? t("common:status.loading") : t("thread.media.not_available")}</span>
    </span>
  );
}

function DownloadLink({ href, label, size, compact = false }) {
  const { t } = useTranslation("conversations");
  return (
    <a
      href={href}
      download={label}
      target="_blank"
      rel="noreferrer"
      className={cn(
        "inline-flex max-w-full items-center gap-1.5 text-[12px] text-ink-2 transition-colors hover:text-ink",
        compact ? "" : "rounded-lg border border-line bg-surface-1 px-2 py-1 hover:border-line-2",
      )}
    >
      {compact ? <Download aria-hidden="true" className="h-3 w-3 shrink-0 text-ink-3" /> : <FileText aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-3" />}
      <span className="truncate">{compact ? t("thread.media.download_named", { name: label }) : label}</span>
      {size ? <span className="tabular-nums text-ink-4">{formatBytes(size)}</span> : null}
    </a>
  );
}

/**
 * Message attachments: pictures as thumbnails (click: full size in a lightbox), videos and voice notes / voicemail
 * audio with a player, anything else as a download. Media still on Twilio / Meta (never loadable by the browser) is
 * copied to the CRM first (POST .../messages/:id/media/fetch) and shown once it is there.
 */
export function AttachmentList({ attachments = [], mediaUrl = "", tone = "in", accountId = "", messageId = "" }) {
  const { t } = useTranslation("conversations");
  const [copied, setCopied] = React.useState(null);
  const list = React.useMemo(() => {
    const base = [...(copied || attachments || [])];
    if (mediaUrl && !base.some((a) => a?.url === mediaUrl || a?.provider_url === mediaUrl)) base.push({ url: mediaUrl, name: "Attachment" });
    return base;
  }, [attachments, mediaUrl, copied]);
  const askServer = Boolean(accountId && messageId) && needsServerCopy(list) && !copied;
  const [asking, setAsking] = React.useState(false);
  React.useEffect(() => {
    if (!askServer) return undefined;
    let alive = true;
    setAsking(true);
    requestServerCopy(accountId, messageId).then((next) => {
      if (!alive) return;
      setAsking(false);
      if (next) setCopied(next);
    });
    return () => { alive = false; };
  }, [askServer, accountId, messageId]);
  // new attachments from the live update (the copy landed on the row): show those
  const attKey = (attachments || []).map((a) => `${a?.url || ""}|${a?.wa_media_id || ""}`).join(",");
  React.useEffect(() => { setCopied(null); }, [attKey]);

  // CRM files need the file-session cookie in <img> / <video> / <audio> tags: they get their src once it is set.
  const vpsFiles = list.some((a) => isVpsFile(a?.url));
  const [session, setSession] = React.useState(0);
  React.useEffect(() => {
    if (!vpsFiles) return undefined;
    let alive = true;
    import("@/lib/marketingApi").then((m) => m.ensureFilesSession()).catch(() => {}).then(() => alive && setSession((n) => n + 1));
    return () => { alive = false; };
  }, [vpsFiles]);
  const [lightbox, setLightbox] = React.useState(null); // { src, label }

  if (!list.length) return null;
  const apiBase = backendEnv.VITE_CRM_API_URL || "";
  const border = tone === "out" ? "border-primary/20" : "border-line";
  return (
    <div className={cn("mt-2 flex flex-wrap gap-2 border-t pt-2", border)} data-attachments>
      {list.map((a, i) => {
        const label = attachmentLabel(a, i);
        let kind = attachmentKind(a);
        if (kind === "pending" && !asking && !askServer) kind = "unavailable";
        if (kind === "pending" || kind === "unavailable") return <MediaUnavailable key={i} label={label} kind={kind} border={border} pending={kind === "pending"} />;
        const href = fileHref(a.url, apiBase);
        const waiting = isVpsFile(a.url) && !session; // no cookie yet: keep the tag empty for a moment
        if (kind === "image") {
          return (
            <button
              key={i}
              type="button"
              data-attachment-kind="image"
              onClick={() => setLightbox({ src: href, label })}
              aria-label={t("thread.media.view", { name: label })}
              className={cn("block overflow-hidden rounded-lg border transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary", border)}
            >
              {waiting
                ? <SkeletonGroup as="span" label={t("common:status.loading")} className="block h-24 w-32 bg-surface-1"><Skeleton className="h-full w-full rounded-none" /></SkeletonGroup>
                : <img key={session} src={href} alt={label} loading="lazy" className="max-h-56 max-w-[240px] object-cover" />}
            </button>
          );
        }
        if (kind === "video") {
          return (
            <div key={i} data-attachment-kind="video" className="flex max-w-full flex-col gap-1">
              <video key={session} src={waiting ? undefined : href} controls preload="metadata" playsInline aria-label={label} className={cn(VIDEO_STYLE, border)} />
              <DownloadLink href={href} label={label} size={a.size} compact />
            </div>
          );
        }
        if (kind === "audio") {
          const playable = canPlayInBrowser(a.content_type);
          return (
            <div key={i} data-attachment-kind="audio" className="flex w-[280px] max-w-full flex-col gap-1">
              <span className="flex items-center gap-1.5 text-[12px] text-ink-3"><Mic aria-hidden="true" className="h-3.5 w-3.5" />{t("thread.media.voice_message")}</span>
              {playable
                ? <audio key={session} src={waiting ? undefined : href} controls preload="none" aria-label={label} className="h-9 w-full" />
                : <span className="text-[11.5px] text-ink-4">{t("thread.media.cannot_play")}</span>}
              <DownloadLink href={href} label={label} size={a.size} compact />
            </div>
          );
        }
        return (
          <span key={i} data-attachment-kind="file" className="max-w-full">
            <DownloadLink href={href} label={label} size={a.size} />
          </span>
        );
      })}
      <Dialog open={Boolean(lightbox)} onOpenChange={(open) => { if (!open) setLightbox(null); }}>
        <DialogContent className="max-w-[min(92vw,1000px)] p-3" data-attachment-lightbox>
          <DialogTitle className="truncate pr-8 text-[13px] font-medium">{lightbox?.label || t("thread.media.picture")}</DialogTitle>
          {lightbox && (
            <div className="flex flex-col items-center gap-2">
              <img src={lightbox.src} alt={lightbox.label} className="max-h-[75vh] max-w-full rounded-md object-contain" />
              <a href={lightbox.src} download={lightbox.label} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-[12px] text-ink-2 hover:text-ink">
                <Download aria-hidden="true" className="h-3.5 w-3.5" />
                {t("common:actions.download")}
              </a>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Which channel a chat-style message came in / went out on (WhatsApp, website chat, Facebook, Instagram). */
const CHANNEL_TAG = {
  whatsapp: { icon: MessageSquare, className: "text-emerald-300" },
  live_chat: { icon: MessagesSquare, className: "text-violet-300" },
  facebook: { icon: Facebook, className: "text-blue-300" },
  instagram: { icon: Instagram, className: "text-pink-300" },
};

export function ChannelTag({ type }) {
  const { t } = useTranslation("conversations");
  const tag = CHANNEL_TAG[type];
  if (!tag) return null;
  const Icon = tag.icon;
  return (
    <span className={cn("inline-flex items-center gap-1 text-[11px] font-medium", tag.className)} data-channel-tag={type}>
      <Icon aria-hidden="true" className="h-3 w-3" />
      {t(`inbox.channels.${type}`, { defaultValue: channelLabel(type) })}
    </span>
  );
}

// Format time matching screenshot: "11:53 pm"
export function formatBubbleTime(dateVal) {
  if (!dateVal) return "";
  let d;
  if (dateVal?.toDate && typeof dateVal.toDate === "function") {
    d = dateVal.toDate();
  } else if (dateVal?.seconds) {
    d = new Date(dateVal.seconds * 1000);
  } else if (typeof dateVal === "string") {
    // If it's already a time string e.g. "11:53 pm"
    if (/\d{1,2}:\d{2}\s*(am|pm)/i.test(dateVal)) {
      return dateVal.toLowerCase();
    }
    d = new Date(dateVal);
  } else {
    d = new Date(dateVal);
  }

  if (isNaN(d.getTime())) return "";
  // English keeps its "11:53 pm"; every other language gets its own clock from Intl ("23:53"), same (device) time zone.
  if (!isEnglish()) return formatTime(d);

  let hours = d.getHours();
  const minutes = String(d.getMinutes()).padStart(2, "0");
  const ampm = hours >= 12 ? "pm" : "am";
  hours = hours % 12;
  hours = hours ? hours : 12;

  return `${hours}:${minutes} ${ampm}`;
}

// Format session pill header: "Session 03: Feb 14, 2025"
export function formatSessionDateHeader(dateVal, sessionIndex = 1) {
  const session = String(sessionIndex).padStart(2, "0");
  if (!dateVal) return tr("conversations:thread.session", { n: session });
  let d;
  if (dateVal?.toDate && typeof dateVal.toDate === "function") {
    d = dateVal.toDate();
  } else if (dateVal?.seconds) {
    d = new Date(dateVal.seconds * 1000);
  } else {
    d = new Date(dateVal);
  }

  if (isNaN(d.getTime())) return tr("conversations:thread.session", { n: session });

  return tr("conversations:thread.session_date", { n: session, date: formatDate(d, { month: "short", day: "numeric", year: "numeric" }) });
}

// User avatar matching the screenshot circular photos
export function BubbleAvatar({ name = "", photoUrl = "", isMe = false, size = "w-7 h-7" }) {
  const [imgError, setImgError] = React.useState(false);
  const src = usePhotoSrc(photoUrl);

  React.useEffect(() => {
    setImgError(false);
  }, [photoUrl]);

  const initials = (name || "?")
    .replace(/\(Me\)/gi, "")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((n) => n[0])
    .join("")
    .slice(0, 2)
    .toUpperCase() || "?";

  if (src && !imgError) {
    return (
      <img
        src={src}
        alt={name}
        onError={() => setImgError(true)}
        className={cn(
          size,
          "rounded-full object-cover shrink-0 border border-line/80"
        )}
      />
    );
  }

  return (
    <div
      className={cn(
        size,
        "rounded-full flex items-center justify-center shrink-0 font-semibold select-none border",
        (size.includes("w-9") || size.includes("w-10") || size.includes("w-8")) ? "text-[11px]" : "text-[9.5px]",
        isMe
          ? "bg-primary/15 text-blue-300 border-primary/30"
          : "bg-surface-4 text-ink-2 border-line-2"
      )}
    >
      {initials}
    </div>
  );
}

/**
 * Resolves the true sender identity of a message.
 * Distinguishes whether the message was sent by the currently logged-in user (showing "(Me)")
 * or by another team member/agent (showing their actual name, WITHOUT "(Me)").
 */
export function resolveMessageSender(message, currentUser, staffList = []) {
  if (!message) {
    return { isMe: false, name: "Agent", displayName: "Agent", photo: "" };
  }

  const myUid = currentUser?.uid || currentUser?.id;
  const myEmail = (currentUser?.email || "").toLowerCase().trim();

  // 1. Check if the message was authored by the currently logged-in user
  let isMe = false;
  if (message.status === "sending") {
    isMe = true;
  } else if (message.sender_id && myUid && String(message.sender_id) === String(myUid)) {
    isMe = true;
  } else if (message.owner_email && myEmail && message.owner_email.toLowerCase().trim() === myEmail) {
    isMe = true;
  } else if (message.sender_email && myEmail && message.sender_email.toLowerCase().trim() === myEmail) {
    isMe = true;
  }

  // 2. If it is the current user:
  if (isMe) {
    const myName = currentUser?.displayName || currentUser?.name || currentUser?.full_name || (myEmail ? myEmail.split("@")[0] : "You");
    const myPhoto = currentUser?.photoURL || currentUser?.photo_url || "";
    return {
      isMe: true,
      name: myName,
      displayName: `${myName} (Me)`,
      photo: myPhoto,
    };
  }

  // 3. Sent by another team member / agent (User 1) or system
  const targetEmail = (message.owner_email || message.sender_email || "").toLowerCase().trim();
  const targetId = message.sender_id || message.user_id;

  let matchedStaff = null;
  if (Array.isArray(staffList) && staffList.length > 0) {
    matchedStaff = staffList.find((u) => {
      const uUid = u?.uid || u?.id;
      const uEmail = (u?.email || "").toLowerCase().trim();
      if (targetId && uUid && String(uUid) === String(targetId)) return true;
      if (targetEmail && uEmail && uEmail === targetEmail) return true;
      return false;
    });
  }

  let senderName = "";
  let senderPhoto = "";

  if (matchedStaff) {
    senderName =
      matchedStaff.display_name ||
      matchedStaff.name ||
      matchedStaff.full_name ||
      `${matchedStaff.first_name || ""} ${matchedStaff.last_name || ""}`.trim() ||
      (matchedStaff.email ? matchedStaff.email.split("@")[0] : null);
    senderPhoto = matchedStaff.photo_url || matchedStaff.photoURL || matchedStaff.avatar_url || "";
  }

  if (!senderName) {
    if (
      message.sender_name &&
      message.sender_name !== "You" &&
      message.sender_name !== "me" &&
      message.sender_name !== "Agent"
    ) {
      senderName = message.sender_name;
    } else if (targetEmail && targetEmail !== "system") {
      const prefix = targetEmail.split("@")[0];
      senderName = prefix
        .split(/[._-]/)
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join(" ");
    } else if (message.sender && message.sender !== "You" && message.sender !== "me") {
      senderName = message.sender;
    } else if (targetEmail === "system" || message.sender_name === "System") {
      senderName = "System";
    } else {
      senderName = "Agent";
    }
  }

  // Conversation AI auto-replies carry sender_name "AI: <agent>" (sender_id is the agent owner's uid, which would
  // otherwise show that person's name). A reply a person approved keeps the person's name plus an AI marker.
  if (message.ai_generated) {
    if (message.automated && message.sender_name) senderName = message.sender_name;
    else if (!/\bAI\b/.test(senderName)) senderName = `${senderName} (AI draft)`;
  }

  if (!senderPhoto && message.sender_photo) {
    senderPhoto = message.sender_photo;
  }

  const cleanName = senderName.replace(/\s*\(Me\)$/i, "").trim() || "Agent";

  return {
    isMe: false,
    name: cleanName,
    displayName: cleanName,
    photo: senderPhoto,
  };
}

// ---- Call-specific helpers ----

function formatCallDurationShort(totalSeconds) {
  const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  if (sec === 0) return "0:00";
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

function getCallStatusConfig(status, direction) {
  const s = (status || "").toLowerCase();
  const label = (key) => tr(`conversations:thread.call.status.${key}`);
  if (s === "completed") return { label: label("completed"), color: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30", accent: "border-l-emerald-500", bg: "bg-emerald-500/5" };
  if (s === "no-answer" || s === "no_answer") return { label: label("no_answer"), color: "bg-amber-500/15 text-amber-300 border-amber-500/30", accent: "border-l-amber-500", bg: "bg-amber-500/5" };
  if (s === "missed") return { label: label("missed"), color: "bg-red-500/15 text-red-300 border-red-500/30", accent: "border-l-red-500", bg: "bg-red-500/5" };
  if (s === "busy") return { label: label("busy"), color: "bg-amber-500/15 text-amber-300 border-amber-500/30", accent: "border-l-amber-500", bg: "bg-amber-500/5" };
  if (s === "failed" || s === "canceled") return { label: s === "canceled" ? label("canceled") : label("failed"), color: "bg-red-500/15 text-red-300 border-red-500/30", accent: "border-l-red-500", bg: "bg-red-500/5" };
  if (s === "ringing" || s === "initiated" || s === "in-progress") return { label: s === "ringing" ? label("ringing") : s === "initiated" ? label("dialing") : label("in_progress"), color: "bg-blue-500/15 text-blue-300 border-blue-500/30", accent: "border-l-blue-500", bg: "bg-blue-500/5" };
  if (s === "voicemail") return { label: label("voicemail"), color: "bg-blue-500/15 text-blue-300 border-blue-500/30", accent: "border-l-blue-400", bg: "bg-blue-500/5" };
  return { label: status || label("call"), color: "bg-surface-3 text-ink-2 border-line", accent: "border-l-line-2", bg: "bg-surface-2/50" };
}

function CallBubble({ message, time, currentUser, accountId, menu = null }) {
  const { t } = useTranslation("conversations");
  const params = useParams();
  const { user: authUser } = useAuth();
  const effectiveAccountId = accountId || message.sub_account_id || params?.accountId || "";
  // CallRecording is readable only by admins and staff granted "Access Call Recordings" in this account
  // (scoped role first, like the sidebar); everyone else skips those lookups instead of hitting permission-denied.
  const canReadRecordings = Boolean(effectiveAccountId) && canAccessRecordings(getScopedUser(authUser, effectiveAccountId));

  const isInbound = message.direction === "inbound" || message.isIncoming;
  const status = message.status || "completed";
  const config = getCallStatusConfig(status, message.direction);
  const durSec = message.duration_seconds;
  const hasDuration = durSec != null && Number(durSec) > 0;
  const isNegativeOutcome = ["no-answer", "no_answer", "missed", "busy", "failed", "canceled"].includes(status.toLowerCase());

  const DirectionIcon = isInbound
    ? (isNegativeOutcome ? PhoneMissed : PhoneIncoming)
    : PhoneOutgoing;

  const phoneNumber = isInbound
    ? (message.from_number || "")
    : (message.to_number || "");

  // Recording SID only: audio is always fetched by SID through the authenticated proxy, never from a stored URL.
  const directSid = activityRecordingSid(message);

  const callSid =
    message.call_sid ||
    message.provider_sid ||
    (typeof message.id === "string" && message.id.startsWith("call_") ? message.id.replace("call_", "") : null) ||
    (typeof message.description === "string" ? message.description.match(/\b(CA[0-9a-fA-F]{32})\b/)?.[1] : null);

  const [recording, setRecording] = React.useState(() => {
    if (directSid) {
      return {
        id: directSid,
        recording_sid: directSid,
        duration_seconds: message.duration_seconds || 0,
        contact_name: message.contact_name,
        from_number: message.from_number,
        to_number: message.to_number,
        status: "completed",
      };
    }
    return null;
  });

  const [loadingRecording, setLoadingRecording] = React.useState(false);

  React.useEffect(() => {
    if (directSid) {
      setRecording({
        id: directSid,
        recording_sid: directSid,
        duration_seconds: message.duration_seconds || 0,
        contact_name: message.contact_name,
        from_number: message.from_number,
        to_number: message.to_number,
        status: "completed",
      });
      return;
    }

    let cancelled = false;

    // Each lookup fails on its own (e.g. permission-denied) so the next fallback still runs.
    const attempt = async (label, run) => {
      try {
        return await run();
      } catch (err) {
        console.debug(`[CallBubble] ${label} lookup failed:`, err?.code || err);
        return null;
      }
    };

    async function checkCallRecording() {
      try {
        // The call's own message (call_<sid>) carries its recording sid.
        if (!message.id || message.has_recording) return;
        const m = await attempt("message", () => pgRequest("GET", `/v1/accounts/${encodeURIComponent(effectiveAccountId)}/messages/${encodeURIComponent(message.id)}`).then((r) => r.message));
        if (cancelled || !m) return;
        const sid = activityRecordingSid(m);
        if (sid) setRecording({ id: sid, recording_sid: sid, duration_seconds: m.duration_seconds ?? message.duration_seconds ?? 0, contact_name: m.contact_name || message.contact_name, from_number: m.from_number || message.from_number, to_number: m.to_number || message.to_number, status: "completed" });

        // No other fallback: matching recordings by phone number picked up other callers' recordings
        // (the business number is on every call), so a call only shows a recording tied to its own SIDs.
      } catch (err) {
        console.debug("[CallBubble] Error checking recording:", err);
      } finally {
        if (!cancelled) setLoadingRecording(false);
      }
    }

    if (!recording) {
      setLoadingRecording(true);
      checkCallRecording();
    }

    return () => {
      cancelled = true;
    };
  }, [
    directSid,
    callSid,
    message.id,
    message.has_recording,
    effectiveAccountId,
    canReadRecordings,
  ]);

  return (
    <div className="group/msg flex justify-center w-full my-1">
      <div className="relative w-full max-w-[85%] sm:max-w-[68%]">
      {menu && <div className="absolute left-full top-1 ml-1">{menu}</div>}
      <div className="w-full overflow-hidden rounded-xl border border-line bg-surface-1">
        {/* Main card content */}
        <div className="px-3.5 py-2.5">
          {/* Top row: Icon + label + status badge */}
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              {/* Direction icon */}
              <div className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-line-2 bg-surface-3">
                <DirectionIcon aria-hidden="true" className={cn("h-4 w-4", isNegativeOutcome ? "text-red-400" : "text-ink-3")} />
              </div>

              <div className="min-w-0">
                {/* Call type label */}
                <p className="text-[13px] font-medium text-ink leading-tight">
                  {isInbound ? t("thread.call.inbound") : t("thread.call.outbound")}
                </p>
                {/* Phone number and duration */}
                <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                  {phoneNumber && (
                    <span className="text-[12px] text-ink-3 tabular-nums">{phoneNumber}</span>
                  )}
                  {hasDuration && (
                    <span className="inline-flex items-center gap-1 text-[12px] text-ink-3 tabular-nums">
                      <Timer aria-hidden="true" className="w-3 h-3" />
                      {formatCallDurationShort(durSec)}
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Right side: Status badge + time */}
            <div className="flex flex-col items-end gap-1 shrink-0">
              <span className={cn(
                "inline-flex items-center text-[11.5px] font-medium rounded-full px-2 py-0.5 border leading-4",
                config.color
              )}>
                {config.label}
              </span>
              {time && (
                <span className="text-[11.5px] text-ink-4 tabular-nums">{time}</span>
              )}
            </div>
          </div>

          {/* Voice recording player */}
          {recording && (
            <div className="mt-3 pt-2.5 border-t border-line/60">
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-ink-2">
                  <Mic aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />
                  {t("thread.call.recording")}
                </span>
                {recording.duration_seconds > 0 && (
                  <span className="text-[10px] font-mono text-ink-3">
                    {formatCallDurationShort(recording.duration_seconds)}
                  </span>
                )}
              </div>
              <div className="rounded-lg border border-line bg-surface-2 p-2.5">
                {canReadRecordings ? (
                  <RecordingPlayer recording={recording} accountId={effectiveAccountId} compact={false} />
                ) : (
                  <RecordingLockedNotice accountId={effectiveAccountId} />
                )}
              </div>
            </div>
          )}

          {!recording && loadingRecording && (message.has_recording || callSid) && (
            <div className="mt-2.5 pt-2 border-t border-line/50 flex items-center gap-1.5 text-[11px] text-ink-3">
              <Loader2 aria-hidden="true" className="w-3 h-3 animate-spin motion-reduce:animate-none text-ink-3" />
              <span>{t("thread.call.checking_recording")}</span>
            </div>
          )}

          {/* Disposition & notes row */}
          {(message.disposition || message.call_notes) && (
            <div className="mt-2.5 pt-2 border-t border-line/50 flex flex-wrap items-start gap-2">
              {message.disposition && (
                <span className="inline-flex items-center text-[11px] font-medium text-ink-2 bg-surface-1 border border-line rounded-md px-2 py-0.5">
                  {message.disposition}
                </span>
              )}
              {message.call_notes && (
                <p className="text-xs text-ink-3 leading-relaxed">
                  <span className="font-medium text-ink-2">{t("thread.call.notes")}</span> {message.call_notes}
                </p>
              )}
            </div>
          )}
        </div>
      </div>
      </div>
    </div>
  );
}

export default function ConversationBubble({
  message,
  contactName = "Contact",
  contactPhoto = "",
  agentName,
  agentPhoto,
  isIncoming = false,
  isMe: isMeProp,
  currentUser,
  staffList,
  onRetry,
  canRetry = true, // false: nothing can send this failed message again from here, so no "Retry" button
  accountId,
  menu = null, // the "⋮" message menu (ChatThread), shown beside the bubble
}) {
  const { t } = useTranslation("conversations");
  const isNote = message.type === "note" || message.type === "Internal Comment";
  const isEmail = message.type === "email" || message.type === "Email";
  const isCall = message.type === "call";
  const rawText = message.text || message.content || "";
  const text = React.useMemo(() => {
    if (!rawText || !rawText.includes("{{")) return rawText;
    const cleanName = contactName && contactName !== "Contact" ? contactName : "";
    const fName = cleanName ? cleanName.split(/\s+/)[0] : "";
    const lName = cleanName ? cleanName.split(/\s+/).slice(1).join(" ") : "";
    return renderTemplate(rawText, {
      contact: {
        name: cleanName,
        first_name: fName,
        last_name: lName,
      },
      user: currentUser || {}
    });
  }, [rawText, contactName, currentUser]);
  const time = formatBubbleTime(message.timestamp || message.rawDate || message.created_date || message.time);
  const status = message.status;

  // Resolve sender identity
  const resolved = React.useMemo(() => {
    return resolveMessageSender(message, currentUser, staffList);
  }, [message, currentUser, staffList]);

  const effectiveIsMe = isMeProp !== undefined ? isMeProp : resolved.isMe;
  const effectiveSenderName = agentName !== undefined ? agentName : resolved.name;
  const effectiveSenderPhoto = agentPhoto !== undefined ? agentPhoto : resolved.photo;
  const displayName = effectiveIsMe
    ? (effectiveSenderName.includes("(Me)") ? effectiveSenderName : `${effectiveSenderName} (Me)`)
    : effectiveSenderName.replace(/\s*\(Me\)$/i, "");

  // Render Call Card
  if (isCall) {
    return <CallBubble message={message} time={time} currentUser={currentUser} accountId={accountId} menu={menu} />;
  }

  // Render Internal Note
  if (isNote) {
    return (
      <div className="group/msg flex flex-col items-center my-2 w-full">
        <div className="relative w-full max-w-[85%] sm:max-w-[72%] rounded-xl border border-amber-500/25 bg-amber-500/[0.06] px-3.5 py-2.5">
          {menu && <div className="absolute left-full top-1 ml-1">{menu}</div>}
          <div className="flex items-center justify-between gap-3 mb-1 text-[12px] text-amber-300 font-medium">
            <span className="flex items-center gap-1.5">
              <Lock aria-hidden="true" className="w-3 h-3" />
              {t("thread.note_by", { name: resolved.name || message.sender || message.contact_name || message.owner_email?.split("@")[0] || t("thread.team_member") })}
            </span>
            {time && <span className="text-[11.5px] text-ink-4 font-normal tabular-nums">{time}</span>}
          </div>
          <p className="text-[13px] text-ink-2 whitespace-pre-wrap leading-relaxed">{text}</p>
        </div>
      </div>
    );
  }

  // LEFT: Incoming Message from Contact (e.g. Dianne Russell)
  if (isIncoming) {
    return (
      <div className="flex flex-col items-start w-full group group/msg">
        {/* Header: [Avatar] Name Time */}
        <div className="flex items-center gap-2 mb-1">
          <BubbleAvatar name={contactName} photoUrl={contactPhoto} isMe={false} size="w-6 h-6" />
          <span className="text-[12.5px] font-medium text-ink-2">{contactName}</span>
          <ChannelTag type={message.type} />
          {time && <span className="text-[11.5px] text-ink-4 tabular-nums">{time}</span>}
        </div>

        {/* Message Bubble indented beneath name; the "⋮" menu sits just right of it */}
        <div className="relative ml-8 max-w-[85%] sm:max-w-[68%]">
          {menu && <div className="absolute left-full top-0.5 ml-1">{menu}</div>}
          <div className="rounded-xl rounded-tl-md bg-surface-2 border border-line px-3.5 py-2 text-ink text-[13.5px] leading-relaxed select-text">
            {isEmail && message.title && (
              <div className="text-[12.5px] font-medium text-ink pb-1.5 mb-1.5 border-b border-line flex items-center gap-1.5">
                <Mail aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />
                <span>{message.title}</span>
              </div>
            )}

            <p className="whitespace-pre-wrap break-words">{text}</p>

            <AttachmentList attachments={message.attachments} mediaUrl={message.mediaUrl} tone="in" accountId={accountId || message.sub_account_id || ""} messageId={message.id || ""} />
          </div>
          {isEmail && inboundEmailNote(message) && <p className="mt-1 text-[11.5px] leading-5 text-ink-4">{inboundEmailNote(message)}</p>}
        </div>
      </div>
    );
  }

  // RIGHT: Outgoing Message from Agent / Me (e.g. Devon Lane (Me) or John Doe)
  return (
    <div className="flex flex-col items-end w-full group group/msg">
      {/* Header: Name Time [Avatar] */}
      <div className="flex items-center gap-2 mb-1.5">
        <span className="text-[12.5px] font-medium text-ink-2">{displayName}</span>
        <ChannelTag type={message.type} />
        {time && <span className="text-[11.5px] text-ink-4 tabular-nums">{time}</span>}

        {/* Delivery Status Indicator */}
        {status === "sending" && (
          <Clock aria-label={t("thread.status.sending")} className="w-3 h-3 text-ink-4 animate-pulse" />
        )}
        {status === "queued" && (
          // India DLT: a promotional SMS through MSG91 waits for 10:00-21:00 IST (queued_until)
          <span title={message.queued_until ? t("thread.status.queued_until", { when: formatDateTime(message.queued_until, { year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" }) }) : t("thread.status.queued")} className="flex items-center gap-1 text-[11.5px] text-ink-4">
            <Clock aria-hidden="true" className="w-3 h-3" />
            {message.queued_until ? t("thread.status.waiting_10") : t("thread.status.queued")}
          </span>
        )}
        {status === "sent" && (
          <Check aria-label={t("thread.status.sent")} className="w-3.5 h-3.5 text-ink-4" />
        )}
        {(status === "delivered" || status === "completed") && (
          <CheckCheck aria-label={t("thread.status.delivered")} className="w-3.5 h-3.5 text-blue-400" />
        )}
        {status === "read" && message.direction === "outbound" && (
          <CheckCheck aria-label={t("thread.status.read")} className="w-3.5 h-3.5 text-emerald-400" />
        )}
        {(status === "failed" || status === "undelivered") && canRetry && (
          <button
            type="button"
            onClick={() => onRetry?.(message)}
            className="flex items-center gap-1 rounded px-1 text-[11.5px] text-red-300 hover:bg-red-500/10 font-medium"
            title={message.error_message ? t("thread.status.retry_reason", { reason: message.error_message }) : t("thread.status.retry_hint")}
          >
            <AlertCircle aria-hidden="true" className="w-3 h-3" />
            {t("common:actions.retry")}
          </button>
        )}

        <BubbleAvatar name={effectiveSenderName} photoUrl={effectiveSenderPhoto} isMe={effectiveIsMe} size="w-6 h-6" />
      </div>

      {/* Message Bubble aligned to right; the "⋮" menu sits just left of it (mirrored) */}
      <div className="relative mr-8 max-w-[85%] sm:max-w-[68%]">
        {menu && <div className="absolute right-full top-0.5 mr-1">{menu}</div>}
        <div className="rounded-xl rounded-tr-md bg-primary/[0.12] border border-primary/25 px-3.5 py-2 text-ink text-[13.5px] leading-relaxed select-text">
          {isEmail && message.title && (
            <div className="text-[12.5px] font-medium text-ink pb-1.5 mb-1.5 border-b border-primary/20 flex items-center gap-1.5">
              <Mail aria-hidden="true" className="w-3.5 h-3.5 text-blue-300" />
              <span>{message.title}</span>
            </div>
          )}

          <p className="whitespace-pre-wrap break-words">{text}</p>

          <AttachmentList attachments={message.attachments} mediaUrl={message.mediaUrl} tone="out" accountId={accountId || message.sub_account_id || ""} messageId={message.id || ""} />
        </div>
        {(status === "failed" || status === "undelivered") && (
          <p role="status" className="mt-1 text-right text-[11.5px] leading-5 text-red-300">
            {deliveryFailureText(message) ? t("thread.status.not_delivered_reason", { reason: deliveryFailureText(message) }) : t("thread.status.not_delivered")}
          </p>
        )}
      </div>
    </div>
  );
}
