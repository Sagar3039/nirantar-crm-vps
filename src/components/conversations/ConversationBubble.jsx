import React from "react";
import { useParams } from "react-router-dom";
import {
  Check, CheckCheck, Clock, AlertCircle,
  Mail, Lock, FileText, PhoneIncoming, PhoneOutgoing,
  PhoneMissed, Timer,
  Mic, Loader2,
  MessageSquare, MessagesSquare, Facebook, Instagram
} from "lucide-react";
import { cn } from "@/lib/utils";
import { renderTemplate } from "@/lib/templateRender";
import { db } from "@/lib/firebase";
import { collection, query, where, limit, getDocs, doc, getDoc } from "firebase/firestore";
import RecordingPlayer from "@/components/recordings/RecordingPlayer";
import { formatBytes } from "@/lib/conversationMessaging";
import { channelLabel } from "@/lib/conversationChannels";
import { useAuth } from "@/lib/AuthContext";
import { getScopedUser } from "@/lib/permissions";
import { canAccessRecordings } from "@/lib/recordingService";

const IMAGE_TYPE = /^image\/(png|jpe?g|gif|webp|bmp|heic|heif)/i;
const IMAGE_EXT = /\.(jpe?g|png|gif|webp|bmp)(\?|$)/i;

/** Message attachments: images as thumbnails (open full size), everything else as a file chip. */
export function AttachmentList({ attachments = [], mediaUrl = "", tone = "in" }) {
  const list = [...(attachments || [])];
  if (mediaUrl && !list.some((a) => a.url === mediaUrl)) list.push({ url: mediaUrl, name: "Attachment" });
  if (!list.length) return null;
  const border = tone === "out" ? "border-primary/20" : "border-line";
  return (
    <div className={cn("mt-2 flex flex-wrap gap-2 border-t pt-2", border)} data-attachments>
      {list.map((a, i) => {
        const isImage = a.url && (IMAGE_TYPE.test(a.content_type || "") || IMAGE_EXT.test(a.url));
        const label = a.name || `Attachment ${i + 1}`;
        if (!a.url) {
          return (
            <span key={i} className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-line bg-surface-1 px-2 py-1 text-[12px] text-ink-3" title="This file was not stored">
              <FileText aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{label}</span>
              {a.size ? <span className="tabular-nums text-ink-4">{formatBytes(a.size)}</span> : null}
            </span>
          );
        }
        return isImage ? (
          <a key={i} href={a.url} target="_blank" rel="noreferrer" aria-label={`Open ${label}`} className={cn("block overflow-hidden rounded-lg border transition-opacity hover:opacity-90", border)}>
            <img src={a.url} alt={label} loading="lazy" className="max-h-56 max-w-[240px] object-cover" />
          </a>
        ) : (
          <a key={i} href={a.url} target="_blank" rel="noreferrer" className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-line bg-surface-1 px-2 py-1 text-[12px] text-ink-2 transition-colors hover:border-line-2 hover:text-ink">
            <FileText aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-3" />
            <span className="truncate">{label}</span>
            {a.size ? <span className="tabular-nums text-ink-4">{formatBytes(a.size)}</span> : null}
          </a>
        );
      })}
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
  const tag = CHANNEL_TAG[type];
  if (!tag) return null;
  const Icon = tag.icon;
  return (
    <span className={cn("inline-flex items-center gap-1 text-[11px] font-medium", tag.className)} data-channel-tag={type}>
      <Icon aria-hidden="true" className="h-3 w-3" />
      {channelLabel(type)}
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

  let hours = d.getHours();
  const minutes = String(d.getMinutes()).padStart(2, "0");
  const ampm = hours >= 12 ? "pm" : "am";
  hours = hours % 12;
  hours = hours ? hours : 12;

  return `${hours}:${minutes} ${ampm}`;
}

// Format session pill header: "Session 03: Feb 14, 2025"
export function formatSessionDateHeader(dateVal, sessionIndex = 1) {
  if (!dateVal) return `Session ${String(sessionIndex).padStart(2, "0")}`;
  let d;
  if (dateVal?.toDate && typeof dateVal.toDate === "function") {
    d = dateVal.toDate();
  } else if (dateVal?.seconds) {
    d = new Date(dateVal.seconds * 1000);
  } else {
    d = new Date(dateVal);
  }

  if (isNaN(d.getTime())) return `Session ${String(sessionIndex).padStart(2, "0")}`;

  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const month = months[d.getMonth()];
  const day = d.getDate();
  const year = d.getFullYear();

  return `Session ${String(sessionIndex).padStart(2, "0")}: ${month} ${day}, ${year}`;
}

// User avatar matching the screenshot circular photos
export function BubbleAvatar({ name = "", photoUrl = "", isMe = false, size = "w-7 h-7" }) {
  const [imgError, setImgError] = React.useState(false);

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

  if (photoUrl && !imgError) {
    return (
      <img
        src={photoUrl}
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
  if (s === "completed") return { label: "Completed", color: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30", accent: "border-l-emerald-500", bg: "bg-emerald-500/5" };
  if (s === "no-answer" || s === "no_answer") return { label: "No Answer", color: "bg-amber-500/15 text-amber-300 border-amber-500/30", accent: "border-l-amber-500", bg: "bg-amber-500/5" };
  if (s === "missed") return { label: "Missed", color: "bg-red-500/15 text-red-300 border-red-500/30", accent: "border-l-red-500", bg: "bg-red-500/5" };
  if (s === "busy") return { label: "Busy", color: "bg-amber-500/15 text-amber-300 border-amber-500/30", accent: "border-l-amber-500", bg: "bg-amber-500/5" };
  if (s === "failed" || s === "canceled") return { label: s === "canceled" ? "Canceled" : "Failed", color: "bg-red-500/15 text-red-300 border-red-500/30", accent: "border-l-red-500", bg: "bg-red-500/5" };
  if (s === "ringing" || s === "initiated" || s === "in-progress") return { label: s === "ringing" ? "Ringing" : s === "initiated" ? "Dialing" : "In Progress", color: "bg-blue-500/15 text-blue-300 border-blue-500/30", accent: "border-l-blue-500", bg: "bg-blue-500/5" };
  if (s === "voicemail") return { label: "Voicemail", color: "bg-blue-500/15 text-blue-300 border-blue-500/30", accent: "border-l-blue-400", bg: "bg-blue-500/5" };
  return { label: status || "Call", color: "bg-surface-3 text-ink-2 border-line", accent: "border-l-line-2", bg: "bg-surface-2/50" };
}

function CallBubble({ message, time, currentUser, accountId }) {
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

  // Recording extraction
  const directSid =
    message.recording_sid ||
    message.last_recording_sid ||
    (typeof message.description === "string" ? message.description.match(/\b(RE[0-9a-fA-F]{32})\b/)?.[1] : null);

  const directUrl =
    message.recording_url ||
    message.audio_url ||
    message.media_url ||
    (typeof message.description === "string" ? message.description.match(/https:\/\/[^\s)]+\.(?:mp3|wav)/i)?.[0] : null);

  const callSid =
    message.call_sid ||
    message.provider_sid ||
    (typeof message.id === "string" && message.id.startsWith("call_") ? message.id.replace("call_", "") : null) ||
    (typeof message.description === "string" ? message.description.match(/\b(CA[0-9a-fA-F]{32})\b/)?.[1] : null);

  const [recording, setRecording] = React.useState(() => {
    if (directSid || directUrl) {
      return {
        id: directSid || message.id,
        recording_sid: directSid,
        recording_url: directUrl,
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
    if (directSid || directUrl) {
      setRecording({
        id: directSid || message.id,
        recording_sid: directSid,
        recording_url: directUrl,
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
        // Query 1: by call_sid in CallRecording. The rules only allow tenant-scoped queries, so it must
        // filter on sub_account_id too (equality-only filters: no composite index needed).
        if (callSid && canReadRecordings) {
          const q = query(
            collection(db, "CallRecording"),
            where("sub_account_id", "==", effectiveAccountId),
            where("call_sid", "==", callSid),
            limit(1)
          );
          const snap = await attempt("CallRecording by call_sid", () => getDocs(q));
          if (cancelled) return;
          if (snap && !snap.empty) {
            const d = snap.docs[0];
            const data = d.data();
            setRecording({
              id: d.id,
              recording_sid: data.recording_sid || d.id,
              recording_url: data.recording_url,
              duration_seconds: data.duration_seconds ?? message.duration_seconds ?? 0,
              contact_name: data.contact_name || message.contact_name,
              from_number: data.from_number || message.from_number,
              to_number: data.to_number || message.to_number,
              status: data.status || "completed",
            });
            return;
          }
        }

        // Query 2: by Activity doc if message.id exists and might have has_recording or last_recording_sid
        if (message.id && !message.has_recording) {
          const actSnap = await attempt("Activity", () => getDoc(doc(db, "Activity", message.id)));
          if (cancelled) return;
          if (actSnap?.exists()) {
            const actData = actSnap.data();
            const actSid = actData.last_recording_sid || actData.recording_sid;
            const actUrl = actData.recording_url || actData.audio_url;
            if (actSid || actUrl) {
              setRecording({
                id: actSid || actSnap.id,
                recording_sid: actSid,
                recording_url: actUrl,
                duration_seconds: actData.duration_seconds ?? message.duration_seconds ?? 0,
                contact_name: actData.contact_name || message.contact_name,
                from_number: actData.from_number || message.from_number,
                to_number: actData.to_number || message.to_number,
                status: "completed",
              });
              return;
            }
          }
        }

        // Query 3: if effectiveAccountId and phone number available, check recent recordings for this account
        if (canReadRecordings && (message.from_number || message.to_number)) {
          const targetNum = (message.to_number || message.from_number || "").replace(/\D/g, "");
          if (targetNum.length >= 7) {
            const q = query(
              collection(db, "CallRecording"),
              where("sub_account_id", "==", effectiveAccountId),
              limit(25)
            );
            const snap = await attempt("recent CallRecording", () => getDocs(q));
            if (cancelled) return;
            if (snap && !snap.empty) {
              const matched = snap.docs.find((d) => {
                const r = d.data();
                const rFrom = (r.from_number || "").replace(/\D/g, "");
                const rTo = (r.to_number || "").replace(/\D/g, "");
                const numMatch = (rFrom && targetNum.includes(rFrom)) || (rTo && targetNum.includes(rTo)) || (rFrom && rFrom.includes(targetNum)) || (rTo && rTo.includes(targetNum));
                if (!numMatch) return false;
                if (message.rawDate && r.created_date) {
                  const diffMs = Math.abs(new Date(message.rawDate).getTime() - new Date(r.created_date).getTime());
                  return diffMs < 2 * 60 * 60 * 1000;
                }
                return true;
              });
              if (matched) {
                const data = matched.data();
                setRecording({
                  id: matched.id,
                  recording_sid: data.recording_sid || matched.id,
                  recording_url: data.recording_url,
                  duration_seconds: data.duration_seconds ?? message.duration_seconds ?? 0,
                  contact_name: data.contact_name || message.contact_name,
                  from_number: data.from_number || message.from_number,
                  to_number: data.to_number || message.to_number,
                  status: data.status || "completed",
                });
                return;
              }
            }
          }
        }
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
    directUrl,
    callSid,
    message.id,
    message.has_recording,
    effectiveAccountId,
    canReadRecordings,
    message.to_number,
    message.from_number,
    message.rawDate,
  ]);

  return (
    <div className="flex justify-center w-full my-1">
      <div className="w-full max-w-[85%] sm:max-w-[68%] overflow-hidden rounded-xl border border-line bg-surface-1">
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
                  {isInbound ? "Inbound Call" : "Outbound Call"}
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
                  Voice Recording
                </span>
                {recording.duration_seconds > 0 && (
                  <span className="text-[10px] font-mono text-ink-3">
                    {formatCallDurationShort(recording.duration_seconds)}
                  </span>
                )}
              </div>
              <div className="rounded-lg border border-line bg-surface-2 p-2.5">
                <RecordingPlayer recording={recording} compact={false} />
              </div>
            </div>
          )}

          {!recording && loadingRecording && (message.has_recording || callSid) && (
            <div className="mt-2.5 pt-2 border-t border-line/50 flex items-center gap-1.5 text-[11px] text-ink-3">
              <Loader2 aria-hidden="true" className="w-3 h-3 animate-spin text-ink-3" />
              <span>Checking voice recording…</span>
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
                  <span className="font-medium text-ink-2">Notes:</span> {message.call_notes}
                </p>
              )}
            </div>
          )}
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
  accountId,
}) {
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
    return <CallBubble message={message} time={time} currentUser={currentUser} accountId={accountId} />;
  }

  // Render Internal Note
  if (isNote) {
    return (
      <div className="flex flex-col items-center my-2 w-full">
        <div className="w-full max-w-[85%] sm:max-w-[72%] rounded-xl border border-amber-500/25 bg-amber-500/[0.06] px-3.5 py-2.5">
          <div className="flex items-center justify-between gap-3 mb-1 text-[12px] text-amber-300 font-medium">
            <span className="flex items-center gap-1.5">
              <Lock aria-hidden="true" className="w-3 h-3" />
              Internal Note · {resolved.name || message.sender || message.contact_name || message.owner_email?.split("@")[0] || "Team Member"}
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
      <div className="flex flex-col items-start w-full group">
        {/* Header: [Avatar] Name Time */}
        <div className="flex items-center gap-2 mb-1">
          <BubbleAvatar name={contactName} photoUrl={contactPhoto} isMe={false} size="w-6 h-6" />
          <span className="text-[12.5px] font-medium text-ink-2">{contactName}</span>
          <ChannelTag type={message.type} />
          {time && <span className="text-[11.5px] text-ink-4 tabular-nums">{time}</span>}
        </div>

        {/* Message Bubble indented beneath name */}
        <div className="ml-8 max-w-[85%] sm:max-w-[68%]">
          <div className="rounded-xl rounded-tl-md bg-surface-2 border border-line px-3.5 py-2 text-ink text-[13.5px] leading-relaxed select-text">
            {isEmail && message.title && (
              <div className="text-[12.5px] font-medium text-ink pb-1.5 mb-1.5 border-b border-line flex items-center gap-1.5">
                <Mail aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />
                <span>{message.title}</span>
              </div>
            )}

            <p className="whitespace-pre-wrap break-words">{text}</p>

            <AttachmentList attachments={message.attachments} mediaUrl={message.mediaUrl} tone="in" />
          </div>
        </div>
      </div>
    );
  }

  // RIGHT: Outgoing Message from Agent / Me (e.g. Devon Lane (Me) or John Doe)
  return (
    <div className="flex flex-col items-end w-full group">
      {/* Header: Name Time [Avatar] */}
      <div className="flex items-center gap-2 mb-1.5">
        <span className="text-[12.5px] font-medium text-ink-2">{displayName}</span>
        <ChannelTag type={message.type} />
        {time && <span className="text-[11.5px] text-ink-4 tabular-nums">{time}</span>}

        {/* Delivery Status Indicator */}
        {status === "sending" && (
          <Clock aria-label="Sending" className="w-3 h-3 text-ink-4 animate-pulse" />
        )}
        {status === "sent" && (
          <Check aria-label="Sent" className="w-3.5 h-3.5 text-ink-4" />
        )}
        {(status === "delivered" || status === "completed") && (
          <CheckCheck aria-label="Delivered" className="w-3.5 h-3.5 text-blue-400" />
        )}
        {(status === "failed" || status === "undelivered") && (
          <button
            type="button"
            onClick={() => onRetry?.(message)}
            className="flex items-center gap-1 rounded px-1 text-[11.5px] text-red-300 hover:bg-red-500/10 font-medium"
            title="Not delivered. Click to retry."
          >
            <AlertCircle aria-hidden="true" className="w-3 h-3" />
            Retry
          </button>
        )}

        <BubbleAvatar name={effectiveSenderName} photoUrl={effectiveSenderPhoto} isMe={effectiveIsMe} size="w-6 h-6" />
      </div>

      {/* Message Bubble aligned to right */}
      <div className="mr-8 max-w-[85%] sm:max-w-[68%]">
        <div className="rounded-xl rounded-tr-md bg-primary/[0.12] border border-primary/25 px-3.5 py-2 text-ink text-[13.5px] leading-relaxed select-text">
          {isEmail && message.title && (
            <div className="text-[12.5px] font-medium text-ink pb-1.5 mb-1.5 border-b border-primary/20 flex items-center gap-1.5">
              <Mail aria-hidden="true" className="w-3.5 h-3.5 text-blue-300" />
              <span>{message.title}</span>
            </div>
          )}

          <p className="whitespace-pre-wrap break-words">{text}</p>

          <AttachmentList attachments={message.attachments} mediaUrl={message.mediaUrl} tone="out" />
        </div>
      </div>
    </div>
  );
}

