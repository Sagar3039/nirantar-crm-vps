import { auth } from "@/lib/firebase";
import { useState, useEffect, useRef, useCallback } from "react";
import { createPortal } from "react-dom";
import { describeTwilioError } from '@/lib/twilioError';
import { formatCallDuration, formatCallTimer } from '@/lib/callUtils';
import { HoldAudioManager } from "@/utils/holdAudio";
import { renderTemplate } from "@/lib/templateRender";
import { listScoped } from "@/lib/tenantScope";
import { afterCallPatch, newCallActivity, phoneLookupCandidates } from "@/lib/callLog";
import { accountDialCode } from "@/lib/accountPhoneCountry";
import { digitsOf, matchNumber, sameNumber, storedConversationNumber } from "@/lib/conversationNumber";
import { loadAccountContacts } from "@/lib/contactsData";
// A person's own notes: /v1/me/quick-notes (src/lib/firestoreCrud.js, server/src/records/quickNotes.js).
import { _addDoc } from "@/lib/firestoreCrud";
import { useTranslation, Trans } from "@/i18n/react";
import { formatTime } from "@/i18n/format";

// --- Web Audio tone helpers ---

/** One contact in the sub-account whose phone matches the dialed number (bounded query, not a full scan). */
const findContactByPhone = async (accountId, phone) => {
  const candidates = phoneLookupCandidates(phone, accountDialCode() || "1"); // the sub-account's calling code, never the viewer's
  if (!accountId || candidates.length === 0) return null;
  try {
    // the contacts search (phone digits), then an exact match on one of the stored number forms
    const r = await vpsRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}/contacts/search`, { query: { q: String(phone || "").replace(/\D/g, "").slice(-10) } });
    return (r.contacts || []).find((c) => candidates.includes(c.phone)) || null;
  } catch (err) {
    console.warn("Contact lookup for the call log failed:", err?.code || err);
    return null;
  }
};

function createAudioCtx() {
  return new (window.AudioContext || window.webkitAudioContext)();
}
function playTone(ctx, freqs, duration, startTime = 0, gain = 0.15) {
  freqs.forEach(freq => {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.connect(g); g.connect(ctx.destination);
    osc.frequency.value = freq;
    g.gain.setValueAtTime(gain, ctx.currentTime + startTime);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + startTime + duration);
    osc.start(ctx.currentTime + startTime);
    osc.stop(ctx.currentTime + startTime + duration);
  });
}
function startRingback(ctxRef, intervalRef) {
  const ctx = createAudioCtx(); ctxRef.current = ctx;
  const ring = () => playTone(ctx, [440, 480], 2.0, 0, 0.1);
  ring();
  intervalRef.current = setInterval(ring, 6000);
}
function stopAudio(ctxRef, intervalRef) {
  clearInterval(intervalRef.current); intervalRef.current = null;
  if (ctxRef.current) { ctxRef.current.close(); ctxRef.current = null; }
}
function playConnectBeep() {
  const ctx = createAudioCtx();
  playTone(ctx, [880], 0.12, 0, 0.2);
  setTimeout(() => ctx.close(), 500);
}
function playHangupBeep() {
  const ctx = createAudioCtx();
  playTone(ctx, [480], 0.08, 0, 0.15);
  playTone(ctx, [440], 0.08, 0.1, 0.15);
  playTone(ctx, [400], 0.08, 0.2, 0.15);
  setTimeout(() => ctx.close(), 800);
}
const DTMF = {
  "1": [697,1209],"2": [697,1336],"3": [697,1477],
  "4": [770,1209],"5": [770,1336],"6": [770,1477],
  "7": [852,1209],"8": [852,1336],"9": [852,1477],
  "*": [941,1209],"0": [941,1336],"#": [941,1477],
};
function playDTMF(key) {
  const freqs = DTMF[key]; if (!freqs) return;
  const ctx = createAudioCtx();
  playTone(ctx, freqs, 0.1, 0, 0.18);
  setTimeout(() => ctx.close(), 400);
}
// Helper to guarantee a mounted, active DOM audio element exists for WebRTC stream
function getOrCreateRemoteAudio() {
  let audioEl = document.getElementById("twilio-remote-audio");
  if (!audioEl) {
    audioEl = document.createElement("audio");
    audioEl.id = "twilio-remote-audio";
    audioEl.autoplay = true;
    audioEl.playsInline = true;
    audioEl.style.display = "none";
    document.body.appendChild(audioEl);
  }
  audioEl.muted = false;
  audioEl.volume = 1.0;
  return audioEl;
}

function bindAudioStream(call) {
  if (!call) return;
  try {
    const stream = (typeof call.getRemoteStream === "function" ? call.getRemoteStream() : null) ||
                   call._remoteStream ||
                   call.mediaStream;
    if (stream) {
      const audioEl = getOrCreateRemoteAudio();
      if (audioEl.srcObject !== stream) {
        audioEl.srcObject = stream;
      }
      audioEl.muted = false;
      audioEl.volume = 1.0;
      audioEl.play().catch(err => {
        console.warn("Audio play() rejected by browser:", err);
      });
    }
  } catch (e) {
    console.warn("bindAudioStream warning:", e);
  }
}

// Unlock audio playback synchronously inside user gesture
function unlockAudio() {
  try {
    const audioEl = getOrCreateRemoteAudio();
    audioEl.play().catch(() => {});

    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) {
      const ctx = new AC();
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      g.gain.value = 0.0001;
      osc.connect(g); g.connect(ctx.destination);
      osc.start(); osc.stop(ctx.currentTime + 0.02);
      if (ctx.state === "suspended") ctx.resume();
      setTimeout(() => { try { ctx.close(); } catch (e) { console.debug("AudioContext close error:", e); } }, 1000);
    }
  } catch (e) { console.debug("AudioContext unlock error:", e); }
}

/** Call script lines, as dictionary keys (shell/dialer.json "scripts"). */
const SCRIPTS = {
  intro: ["dialer.scripts.intro.greeting", "dialer.scripts.intro.purpose", "dialer.scripts.intro.hook"],
  discovery: ["dialer.scripts.discovery.bottleneck", "dialer.scripts.discovery.time", "dialer.scripts.discovery.integrate"],
  objections: ["dialer.scripts.objections.price", "dialer.scripts.objections.no_time", "dialer.scripts.objections.competitor"],
  closing: ["dialer.scripts.closing.next_step", "dialer.scripts.closing.confirmation"],
};

import { getTwilioVoiceToken } from "@/lib/twilioTokenGenerator";
import { useParams, useNavigate } from "react-router-dom";
import { useAuth } from "@/lib/AuthContext";
import { toast } from "sonner";
import useTwilioNumbers from "@/hooks/useTwilioNumbers";
import { publishPhone, registerPhone, subscribeDialer } from "@/lib/dialerStore";
import { RecentsTab, ContactsTab, VoicemailTab, QueueTab } from "./DialerTabs";
import CallRecordingControl from "@/components/recordings/CallRecordingControl";
import {
  Phone, PhoneOff, X, Delete, ChevronDown,
  GripHorizontal,
  Pin, Maximize2, Minimize2, Check, MessageSquare, FileText,
  ArrowRightLeft, Pause, Play, Mic, MicOff, BookOpen, Hash, AlertCircle,
  Send, Settings, ExternalLink
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Segmented, StatusPill, Field, NativeSelect, fieldClass } from "@/components/app/kit";
import { callConversations, logCall as pgLogCall } from "@/lib/conversationsApi";
import { vpsRequest } from "@/lib/vpsRecords";
import { phoneExampleE164 } from "@/lib/localeDefaults";

const KEYS = [
  ["1", ""], ["2", "ABC"], ["3", "DEF"],
  ["4", "GHI"], ["5", "JKL"], ["6", "MNO"],
  ["7", "PQRS"], ["8", "TUV"], ["9", "WXYZ"],
  ["*", ""], ["0", "+"], ["#", ""],
];

const TABS = [
  { id: "keypad", labelKey: "dialer.tabs.keypad" },
  { id: "recents", labelKey: "dialer.tabs.recents" },
  { id: "contacts", labelKey: "dialer.tabs.contacts" },
  { id: "voicemail", labelKey: "dialer.tabs.voicemail" },
  { id: "queue", labelKey: "dialer.tabs.queue" },
];

/* 28px ghost icon button used in the dialer header and menus. */
const headerIconBtn =
  "grid h-7 w-7 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60";

/* Small neutral chip (note tags, quick transfer picks). */
const chipCls =
  "max-w-[120px] truncate whitespace-nowrap rounded-md border border-line bg-surface-1 px-1.5 py-0.5 text-[11.5px] text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60";

/** One quiet keypad key: surface-2, hover surface-3, press scale. */
function KeypadKey({ digit, letters, onPress, size = "md" }) {
  const { t } = useTranslation("shell");
  const h = size === "lg" ? "h-14" : size === "sm" ? "h-10" : "h-12";
  return (
    <button
      type="button"
      onClick={onPress}
      aria-label={letters ? `${digit} ${letters}` : digit === "*" ? t("dialer.keys.star") : digit === "#" ? t("dialer.keys.pound") : digit}
      className={cn(
        "flex w-full flex-col items-center justify-center rounded-lg border border-line bg-surface-2 text-ink transition-[background-color,border-color,transform] duration-100 hover:border-line-2 hover:bg-surface-3 active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60",
        h
      )}
    >
      <span aria-hidden="true" className={cn("font-medium leading-none tabular-nums", size === "sm" ? "text-[15px]" : "text-[18px]")}>
        {digit}
      </span>
      {size !== "sm" && (
        <span aria-hidden="true" className="mt-1 h-2.5 text-[9.5px] font-medium leading-none tracking-[0.12em] text-ink-4">
          {letters}
        </span>
      )}
    </button>
  );
}

/** In-call drawer shell: title row with close button, then content. */
function InCallDrawer({ title, description, onClose, children, className }) {
  const { t } = useTranslation("shell");
  return (
    <div className={cn("space-y-2.5 border-y border-line bg-surface-2 px-4 py-3", className)}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h4 className="text-[13px] font-semibold text-ink">{title}</h4>
          {description && <p className="mt-0.5 text-[12px] text-ink-3">{description}</p>}
        </div>
        <button aria-label={t("dialer.close_drawer", { title: title.toLowerCase() })} type="button" onClick={onClose} className={cn(headerIconBtn, "-mr-1 -mt-0.5")}>
          <X aria-hidden="true" className="h-3.5 w-3.5" />
        </button>
      </div>
      {children}
    </div>
  );
}

function useCallTimer(active, onTick) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!active) { setSeconds(0); return; }
    const t = setInterval(() => {
      setSeconds(s => {
        const next = s + 1;
        if (onTick) onTick(next);
        return next;
      });
    }, 1000);
    return () => clearInterval(t);
  }, [active]);

  return formatCallTimer(seconds);
}

function getInitials(num) {
  if (!num) return "?";
  const digits = num.replace(/\D/g, "");
  return digits.slice(-2);
}

function InCallView({
  callee,
  callingFrom,
  onHangup,
  callState,
  callRef,
  onTransfer,
  onHold,
  held,
  muted,
  onToggleMute,
  callNotes,
  setCallNotes,
  accountId,
  onTickTimer,
  onRecordingStateChange,
  isExpanded = false,
}) {
  const timer = useCallTimer(callState === "connected", onTickTimer);
  const [activeDrawer, setActiveDrawer] = useState(null); // 'notes' | 'message' | 'scripts' | 'blind_transfer'
  const [showDtmf, setShowDtmf] = useState(false);
  const [transferNum, setTransferNum] = useState("");
  const [transferring, setTransferring] = useState(false);
  const [smsText, setSmsText] = useState("");
  const [sendingSms, setSendingSms] = useState(false);
  const [savingNote, setSavingNote] = useState(false);
  const [scriptTab, setScriptTab] = useState("intro");
  const [quickContacts, setQuickContacts] = useState([]);
  const { user } = useAuth();
  const { t } = useTranslation("shell");

  useEffect(() => {
    if (!accountId) return;
    // Three quick-pick chips: the newest contacts are enough in a large sub-account.
    loadAccountContacts(accountId, { preview: 30 })
      .then((res) => setQuickContacts(res.contacts.filter((c) => c.phone)))
      .catch(() => {});
  }, [accountId]);

  const initials = getInitials(callee);
  const now = new Date();
  const timeStr = formatTime(now, { hour: "2-digit", minute: "2-digit" });
  const stateLabel = held ? t("dialer.state.on_hold") : callState === "connected" ? t("dialer.state.connected") : callState === "ringing" ? t("dialer.state.ringing") : t("dialer.state.dialing");

  const sendDigit = (k) => {
    playDTMF(k);
    callRef?.current?.sendDigits(k);
  };

  const handleExecuteTransfer = async (mode = "blind") => {
    if (!transferNum || transferring) return;
    setTransferring(true);
    try {
      await onTransfer(transferNum, mode);
      setActiveDrawer(null);
    } catch (e) {
      toast.error(t("dialer.toasts.transfer_failed", { error: e?.message || t("dialer.toasts.unknown_error") }));
    } finally {
      setTransferring(false);
    }
  };

  const handleSaveQuickNote = async () => {
    if (!callNotes.trim() || !user?.uid) return;
    setSavingNote(true);
    try {
      await _addDoc("QuickNote", {
        owner_uid: user.uid,
        text: `Call with ${callee}: ${callNotes.trim()}`,
        created_date: new Date().toISOString(),
        updated_date: new Date().toISOString(),
      });
      toast.success(t("dialer.toasts.note_saved"));
    } catch (e) {
      console.error("Failed to save note:", e);
      toast.error(t("dialer.toasts.note_failed"));
    } finally {
      setSavingNote(false);
    }
  };

  const handleSendQuickSms = async () => {
    if (!smsText.trim() || !accountId || sendingSms) return;
    setSendingSms(true);
    const renderedMsg = renderTemplate(smsText.trim(), {
      contact: { phone: callee, name: callee },
      user: user || auth?.currentUser || {}
    });
    try {
      const res = await callConversations("sendSms", {
        accountId,
        to: callee,
        message: renderedMsg,
        from: callingFrom,
      });
      if (res?.data?.success) {
        toast.success(t("dialer.toasts.sms_sent", { number: callee }));
        setSmsText("");
        setActiveDrawer(null);
      } else {
        toast.error(res?.data?.error || t("dialer.toasts.sms_failed"));
      }
    } catch (e) {
      console.error("SMS error:", e);
      toast.error(e?.message || t("dialer.toasts.sms_error"));
    } finally {
      setSendingSms(false);
    }
  };

  const toggleDrawer = (name) => {
    setActiveDrawer(prev => (prev === name ? null : name));
    setShowDtmf(false);
  };

  const stateTone = held ? "amber" : callState === "connected" ? "green" : "amber";

  const controls = [
    { key: "mute", label: muted ? t("dialer.unmute") : t("dialer.mute"), icon: muted ? MicOff : Mic, active: muted, onClick: () => onToggleMute(!muted) },
    { key: "hold", label: held ? t("dialer.controls.resume") : t("dialer.controls.hold"), icon: held ? Play : Pause, active: held, onClick: () => onHold(!held) },
    { key: "keypad", label: t("dialer.tabs.keypad"), icon: Hash, active: showDtmf, onClick: () => { setShowDtmf(s => !s); setActiveDrawer(null); } },
    { key: "scripts", label: t("dialer.controls.scripts"), icon: BookOpen, active: activeDrawer === "scripts", onClick: () => toggleDrawer("scripts") },
    { key: "notes", label: t("dialer.controls.notes"), icon: FileText, active: activeDrawer === "notes", onClick: () => toggleDrawer("notes") },
    { key: "message", label: t("dialer.controls.message"), icon: MessageSquare, active: activeDrawer === "message", onClick: () => toggleDrawer("message") },
    { key: "blind", label: t("dialer.controls.transfer"), icon: ArrowRightLeft, active: activeDrawer === "blind_transfer", onClick: () => toggleDrawer("blind_transfer") },
    // No "Warm Transfer": the backend can only redirect the caller (same as Transfer). A real warm transfer
    // needs a Twilio conference (hold caller, consult recipient, then bridge) - not built yet.
  ];

  const quickContactChips = quickContacts.length > 0 && !transferNum && (
    <div className="flex items-center gap-1 overflow-x-auto pt-0.5">
      <span className="whitespace-nowrap text-[11.5px] text-ink-4">{t("dialer.transfer.quick_pick")}</span>
      {quickContacts.slice(0, 3).map((c) => (
        <button key={c.id} type="button" onClick={() => setTransferNum(c.phone)} className={chipCls}>
          {c.first_name || c.phone}
        </button>
      ))}
    </div>
  );

  return (
    <div className={cn("flex flex-col", isExpanded ? "min-h-[500px]" : "min-h-[440px]")}>
      {/* Status row */}
      <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-2">
        <StatusPill tone={stateTone}>
          <span role="status">{stateLabel}</span>
        </StatusPill>
        <span className="truncate text-[12px] text-ink-4">
          <Trans t={t} i18nKey="dialer.from_at" values={{ number: callingFrom, time: timeStr }} components={{ n: <span className="tabular-nums text-ink-3" />, tm: <span className="tabular-nums" /> }} />
        </span>
      </div>

      {/* Held banner */}
      {held && (
        <div className="mx-4 mt-3 flex items-center justify-between gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <Pause aria-hidden="true" className="h-3.5 w-3.5 flex-shrink-0 text-amber-300" />
            <div className="min-w-0">
              <p className="text-[12.5px] font-medium text-amber-300">{t("dialer.hold.title")}</p>
              <p className="truncate text-[12px] text-ink-3">{t("dialer.hold.body")}</p>
            </div>
          </div>
          <Button type="button" variant="outline" size="sm" className="h-7 px-2.5 text-[12px]" onClick={() => onHold(false)}>
            {t("dialer.hold.resume")}
          </Button>
        </div>
      )}

      {/* Callee */}
      <div className="flex flex-col items-center px-4 pb-4 pt-5">
        <div aria-hidden="true" className="mb-3 grid h-12 w-12 place-items-center rounded-full bg-surface-3 text-[15px] font-semibold tabular-nums text-ink ring-1 ring-line-2">
          {initials}
        </div>
        <p className="text-[20px] font-semibold leading-7 tracking-[-0.01em] tabular-nums text-ink">{callee}</p>
        <p className={cn("mt-0.5 text-[13px] tabular-nums", callState === "connected" ? "text-ink-2" : "text-ink-3")}>
          {callState === "connected" ? <span aria-label={t("dialer.call_time", { time: timer })}>{timer}</span> : stateLabel}
        </p>
      </div>

      {/* Controls: labelled icon buttons */}
      <div className="grid grid-cols-4 gap-x-1 gap-y-2 px-3 pb-3">
        {controls.map(({ key, label, icon: Icon, active, onClick }) => (
          <button
            key={key}
            type="button"
            onClick={onClick}
            aria-pressed={active}
            className="group flex flex-col items-center gap-1.5 rounded-lg py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
          >
            <span
              aria-hidden="true"
              className={cn(
                "grid h-10 w-10 place-items-center rounded-lg border transition-[background-color,border-color,color,transform] group-active:scale-[0.96]",
                active
                  ? "border-line-2 bg-surface-4 text-ink"
                  : "border-line bg-surface-2 text-ink-3 group-hover:bg-surface-3 group-hover:text-ink"
              )}
            >
              <Icon className="h-4 w-4" />
            </span>
            <span className={cn("text-[11.5px] leading-tight", active ? "text-ink" : "text-ink-3")}>{label}</span>
          </button>
        ))}
      </div>

      {/* Call recording: Record / Pause / Stop */}
      <CallRecordingControl
        accountId={accountId}
        callRef={callRef}
        connected={callState === "connected"}
        onStateChange={onRecordingStateChange}
      />

      {/* Drawer: In-call notes */}
      {activeDrawer === "notes" && (
        <InCallDrawer title={t("dialer.notes.title")} onClose={() => setActiveDrawer(null)}>
          <Field label={t("dialer.notes.label")} className="[&>label]:sr-only">
            <Textarea
              value={callNotes}
              onChange={(e) => setCallNotes(e.target.value)}
              placeholder={t("dialer.notes.placeholder")}
              rows={isExpanded ? 5 : 3}
              className="min-h-0 resize-none text-[13px] md:text-[13px]"
            />
          </Field>
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex flex-wrap gap-1">
              {[t("dialer.notes.tags.interested"), t("dialer.notes.tags.follow_up"), t("dialer.notes.tags.callback"), t("dialer.notes.tags.voicemail")].map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => setCallNotes((prev) => (prev ? prev + " | " + tag : tag))}
                  className={chipCls}
                >
                  + {tag}
                </button>
              ))}
            </div>
            <Button type="button" size="sm" className="h-7 px-2.5 text-[12px]" onClick={handleSaveQuickNote} disabled={!callNotes.trim() || savingNote}>
              {savingNote ? t("common:status.saving") : t("notes.save")}
            </Button>
          </div>
        </InCallDrawer>
      )}

      {/* Drawer: Quick SMS */}
      {activeDrawer === "message" && (
        <InCallDrawer title={t("dialer.sms.title")} description={t("dialer.sms.to", { number: callee })} onClose={() => setActiveDrawer(null)}>
          <div className="flex max-h-24 flex-col gap-1 overflow-y-auto">
            {[
              t("dialer.sms.templates.calling_now"),
              t("dialer.sms.templates.call_back"),
              t("dialer.sms.templates.thanks"),
              t("dialer.sms.templates.sent_email"),
            ].map((tmpl) => (
              <button
                key={tmpl}
                type="button"
                onClick={() => setSmsText(tmpl)}
                className="truncate rounded-md border border-line bg-surface-1 px-2 py-1 text-left text-[12px] text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
              >
                {tmpl}
              </button>
            ))}
          </div>
          <Field label={t("dialer.controls.message")} className="[&>label]:sr-only">
            <Textarea
              value={smsText}
              onChange={(e) => setSmsText(e.target.value)}
              placeholder={t("dialer.sms.placeholder")}
              rows={2}
              className="min-h-0 resize-none text-[13px] md:text-[13px]"
            />
          </Field>
          <div className="flex justify-end">
            <Button type="button" size="sm" className="h-7 px-2.5 text-[12px]" onClick={handleSendQuickSms} disabled={!smsText.trim() || sendingSms}>
              <Send aria-hidden="true" className="!size-3.5" />
              {sendingSms ? t("common:status.sending") : t("dialer.sms.title")}
            </Button>
          </div>
        </InCallDrawer>
      )}

      {/* Drawer: Scripts */}
      {activeDrawer === "scripts" && (
        <InCallDrawer title={t("dialer.scripts.title")} onClose={() => setActiveDrawer(null)} className={cn("overflow-y-auto", isExpanded ? "max-h-72" : "max-h-56")}>
          <Segmented
            aria-label={t("dialer.scripts.section")}
            value={scriptTab}
            onChange={setScriptTab}
            className="flex w-full [&>button]:flex-1 [&>button]:px-1.5"
            items={[
              { key: "intro", label: t("dialer.scripts.tabs.intro") },
              { key: "discovery", label: t("dialer.scripts.tabs.discovery") },
              { key: "objections", label: t("dialer.scripts.tabs.objections") },
              { key: "closing", label: t("dialer.scripts.tabs.closing") },
            ]}
          />
          <div className="space-y-1.5 rounded-lg border border-line bg-surface-1 p-2.5 text-[12.5px] leading-5 text-ink-2">
            {SCRIPTS[scriptTab]?.map((line, idx) => (
              <p key={idx}>{t(line)}</p>
            ))}
          </div>
        </InCallDrawer>
      )}

      {/* Drawer: Blind transfer */}
      {activeDrawer === "blind_transfer" && (
        <InCallDrawer
          title={t("dialer.transfer.title")}
          description={t("dialer.transfer.description")}
          onClose={() => setActiveDrawer(null)}
        >
          <div className="space-y-1">
            <Field label={t("dialer.transfer.destination")}>
              <input
                type="tel"
                autoComplete="off"
                inputMode="tel"
                value={transferNum}
                onChange={(e) => setTransferNum(e.target.value.replace(/[^0-9+*#]/g, ""))}
                placeholder={phoneExampleE164()}
                className={cn(fieldClass, "h-9 tabular-nums")}
              />
            </Field>
            {quickContactChips}
          </div>
          <div className="flex gap-2 pt-1">
            <Button type="button" variant="outline" size="sm" className="flex-1" onClick={() => setActiveDrawer(null)}>
              {t("common:actions.cancel")}
            </Button>
            <Button type="button" size="sm" className="flex-1" onClick={() => handleExecuteTransfer("blind")} disabled={!transferNum || transferring}>
              <ArrowRightLeft aria-hidden="true" className="!size-3.5" />
              {transferring ? t("dialer.transfer.transferring") : t("dialer.transfer.title")}
            </Button>
          </div>
        </InCallDrawer>
      )}

      {/* DTMF keypad */}
      {showDtmf && (
        <div className="px-4 pb-3">
          <div className="mx-auto grid max-w-[240px] grid-cols-3 gap-1.5">
            {KEYS.map(([key, sub]) => (
              <KeypadKey key={key + sub} digit={key} letters={sub} onPress={() => sendDigit(key)} size="sm" />
            ))}
          </div>
        </div>
      )}

      {/* Hang up */}
      <div className="mt-auto px-4 pb-4 pt-1">
        <Button type="button" onClick={onHangup} className="h-10 w-full bg-red-600 text-white hover:bg-red-500 focus-visible:ring-red-400/60">
          <PhoneOff aria-hidden="true" />
          {t("dialer.end_call")}
        </Button>
      </div>
    </div>
  );
}

/** Outcome values are saved in English (call log); shown through these keys. */
const DISPOSITION_KEYS = {
  "Connected": "dialer.outcomes.connected",
  "Voicemail": "dialer.outcomes.voicemail",
  "Follow Up Needed": "dialer.outcomes.follow_up",
  "Appointment Booked": "dialer.outcomes.appointment",
  "Not Interested": "dialer.outcomes.not_interested",
  "Wrong / Invalid Number": "dialer.outcomes.wrong_number",
};

const DISPOSITIONS = [
  ["Connected", "Voicemail"],
  ["Follow Up Needed", "Appointment Booked"],
  ["Not Interested", "Wrong / Invalid Number"],
];

function AfterCallView({ callee, callingFrom, duration, initialNotes, onDone, hadRecording, onViewRecordings, isExpanded = false }) {
  const { t } = useTranslation("shell");
  const [selected, setSelected] = useState(null);
  const [notes, setNotes] = useState(initialNotes || "");

  return (
    <div className={cn("flex flex-col", isExpanded ? "min-h-[500px]" : "min-h-[440px]")}>
      {/* Status row */}
      <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-2">
        <StatusPill tone="neutral">{t("dialer.after.ended")}</StatusPill>
        <span className="truncate text-[12px] text-ink-4">
          <Trans t={t} i18nKey="dialer.from" values={{ number: callingFrom }} components={{ n: <span className="tabular-nums text-ink-3" /> }} />
        </span>
      </div>

      {/* Summary */}
      <div className="flex items-end justify-between gap-3 px-4 pb-3 pt-4">
        <div className="min-w-0">
          <h3 className="text-[14px] font-semibold text-ink">{t("dialer.after.summary")}</h3>
          <p className="truncate text-[13px] tabular-nums text-ink-2">{callee}</p>
        </div>
        <div className="text-right">
          <p className="text-[12px] text-ink-3">{t("dialer.after.duration")}</p>
          <p className="text-[15px] font-semibold tabular-nums text-ink">{formatCallDuration(duration)}</p>
        </div>
      </div>

      {hadRecording && (
        <div className="mx-4 mb-3 flex items-center justify-between gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2">
          <span className="flex items-center gap-1.5 text-[12.5px] text-ink-2">
            <Mic aria-hidden="true" className="h-3.5 w-3.5 text-red-400" /> {t("dialer.after.recorded")}
          </span>
          {onViewRecordings && (
            <button
              type="button"
              onClick={onViewRecordings}
              className="rounded text-[12.5px] font-medium text-blue-300 hover:text-blue-200 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
            >
              {t("dialer.after.view_recording")}
            </button>
          )}
        </div>
      )}

      {/* Notes */}
      <div className="px-4 pb-3">
        <Field label={t("dialer.after.notes_label")}>
          <Textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={t("dialer.after.notes_placeholder")}
            rows={isExpanded ? 4 : 2}
            className="min-h-0 resize-none text-[13px] md:text-[13px]"
          />
        </Field>
      </div>

      {/* Disposition */}
      <fieldset className="px-4 pb-3">
        <legend className="mb-1.5 text-[12.5px] font-medium text-ink-2">{t("dialer.after.outcome")}</legend>
        <div className="grid grid-cols-2 gap-1.5">
          {DISPOSITIONS.flat().map((label) => {
            const active = selected === label;
            return (
              <button
                key={label}
                type="button"
                onClick={() => setSelected(label)}
                aria-pressed={active}
                className={cn(
                  "flex h-8 items-center justify-between gap-1.5 truncate rounded-lg border px-2.5 text-left text-[12.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60",
                  active
                    ? "border-primary/50 bg-primary/10 text-ink"
                    : "border-line bg-surface-1 text-ink-2 hover:bg-surface-3 hover:text-ink"
                )}
              >
                <span className="truncate">{DISPOSITION_KEYS[label] ? t(DISPOSITION_KEYS[label]) : label}</span>
                {active && <Check aria-hidden="true" className="h-3.5 w-3.5 flex-shrink-0 text-blue-300" />}
              </button>
            );
          })}
        </div>
      </fieldset>

      {/* Done */}
      <div className="mt-auto border-t border-line px-4 py-3">
        <Button type="button" className="w-full" onClick={() => onDone(selected, notes)}>
          {t("dialer.after.save")}
        </Button>
      </div>
    </div>
  );
}

export default function Dialer({ accountId: propAccountId }) {
  const { accountId: urlAccountId } = useParams();
  const { user, activeAgencyId } = useAuth();
  const { t } = useTranslation("shell");
  const navigate = useNavigate();

  const [agencySubAccounts, setAgencySubAccounts] = useState([]);
  const [selectedAccountId, setSelectedAccountId] = useState(() => {
    return propAccountId || urlAccountId || localStorage.getItem("nirantar_last_active_account") || user?.assigned_subaccounts?.[0] || null;
  });

  const accountId = selectedAccountId || propAccountId || urlAccountId;
  // Caller IDs: only the numbers assigned to this sub-account in Settings > Phone System (default first). The other
  // numbers of a Twilio account shared with other sub-accounts are not offered (voiceOutbound refuses them too);
  // they are assigned in Phone System ("Manage Numbers" below).
  const { numbers: phoneNumbers, defaultNumber, loading: loadingNumbers } = useTwilioNumbers(accountId);

  useEffect(() => {
    if (urlAccountId) {
      setSelectedAccountId(urlAccountId);
      localStorage.setItem("nirantar_last_active_account", urlAccountId);
    }
  }, [urlAccountId]);

  useEffect(() => {
    if (!user) return;
    let isMounted = true;
    // listScoped reads only the sub-accounts this person may see (agency owners: their agency; staff: the ones assigned
    // to them). A whole-agency query is refused by the security rules for staff.
    listScoped("SubAccount").then((rows) => {
      if (!isMounted) return;
      let accs = rows || [];
      if (!user.isPlatformAdmin && !user.isAgencyOwner && Array.isArray(user.assigned_subaccounts) && user.assigned_subaccounts.length > 0) {
        accs = accs.filter(a => user.assigned_subaccounts.includes(a.id));
      }
      setAgencySubAccounts(accs);
      if (!selectedAccountId && accs.length > 0) {
        const matched = (urlAccountId && accs.find(a => a.id === urlAccountId)) ||
          accs.find(a => a.id === localStorage.getItem("nirantar_last_active_account")) || accs[0];
        setSelectedAccountId(matched.id);
      }
    }).catch(e => console.warn("Could not load sub-accounts for agency dialer:", e));
    return () => { isMounted = false; };
  }, [user, activeAgencyId, urlAccountId]);

  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem("nirantar_dialer_pinned") === "true";
    } catch {
      return false;
    }
  });
  const [isPinned, setIsPinned] = useState(() => {
    try {
      return localStorage.getItem("nirantar_dialer_pinned") === "true";
    } catch {
      return false;
    }
  });
  const [isExpanded, setIsExpanded] = useState(false);
  const [selectedNumber, setSelectedNumber] = useState(defaultNumber || phoneNumbers[0] || "");
  const [showNumberPicker, setShowNumberPicker] = useState(false);
  const [input, setInput] = useState("");
  // Caller ID for the number being dialled (src/lib/conversationNumber.js): picked by hand for this call (manualPick),
  // else the number that contact last talked with (callerFor), else the saved / default caller ID.
  const [manualPick, setManualPick] = useState(false);
  const manualPickRef = useRef(false);
  const [callerFor, setCallerFor] = useState({ key: "", number: "" });
  const callerForRef = useRef({ key: "", number: "" });
  const [callFrom, setCallFrom] = useState(""); // the caller ID the current / last call actually used
  const pickManually = (n) => { manualPickRef.current = true; setManualPick(true); setSelectedNumber(n); };
  const clearManualPick = () => { manualPickRef.current = false; setManualPick(false); };
  const [tab, setTab] = useState("keypad");
  const [callState, setCallState] = useState(null);
  const [afterCall, setAfterCall] = useState(false);
  const [callNotes, setCallNotes] = useState("");
  const [held, setHeld] = useState(false);
  const [muted, setMuted] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [position, setPosition] = useState({ x: null, y: null });
  const dialerRef = useRef(null);
  const triggerBtnRef = useRef(null);
  const pickerRef = useRef(null);
  const dragOffset = useRef({});
  const audioCtxRef = useRef(null);
  const audioIntervalRef = useRef(null);
  const connectTimerRef = useRef(null);
  const callAttemptStartRef = useRef(null);
  const callStartRef = useRef(null);
  const callDurationRef = useRef(0);
  const currentCallSidRef = useRef(null); // CallSid of the current / just-ended call only (cleared at every dial and after logging)
  const recordedThisCallRef = useRef(false); // true once a recording started/was running on the current call
  const attemptRef = useRef(0); // counts calls, so a late step of an older one is ignored
  const hungUpRef = useRef(0); // the attempt that was hung up last
  const managedRef = useRef(null); // the power dialer's reference of the current call, else null
  const twilioDeviceRef = useRef(null);
  const twilioCallRef = useRef(null);
  const heldRef = useRef(false);
  const holdAudioManagerRef = useRef(null);
  // Stable, so the recording control's state sync isn't restarted by every Dialer render.
  const markCallRecorded = useCallback(() => {
    recordedThisCallRef.current = true;
  }, []);

  useEffect(() => {
    return () => {
      if (holdAudioManagerRef.current) {
        holdAudioManagerRef.current.cleanup();
      }
    };
  }, []);

  useEffect(() => {
    if (phoneNumbers.length === 0) {
      setSelectedNumber("");
      return;
    }
    // If we have no selected number or current selection is not in this account's numbers:
    if (!selectedNumber || !phoneNumbers.includes(selectedNumber)) {
      const saved = localStorage.getItem("nirantar_last_caller_number");
      if (saved && phoneNumbers.includes(saved)) {
        setSelectedNumber(saved);
      } else if (defaultNumber && phoneNumbers.includes(defaultNumber)) {
        setSelectedNumber(defaultNumber);
      } else {
        setSelectedNumber(phoneNumbers[0]);
      }
    }
  }, [defaultNumber, phoneNumbers, selectedNumber]);

  // The conversation number of the contact with this phone (one bounded query), cached for the number typed.
  const conversationCallerFor = async (target) => {
    const key = digitsOf(target);
    if (key.length < 7) return "";
    if (callerForRef.current.key === key) return callerForRef.current.number;
    const contact = await findContactByPhone(accountId, String(target));
    const found = { key, number: storedConversationNumber(contact) };
    callerForRef.current = found;
    setCallerFor(found);
    return found.number;
  };

  // Look the contact up while the number is typed, so the caller ID shown is the one the call will use.
  useEffect(() => {
    const key = digitsOf(input);
    if (key.length < 7 || !accountId || callerForRef.current.key === key) return undefined;
    const t = setTimeout(() => { conversationCallerFor(input).catch(() => {}); }, 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input, accountId]);
  useEffect(() => { callerForRef.current = { key: "", number: "" }; setCallerFor({ key: "", number: "" }); }, [accountId]);

  const contactCaller = callerFor.key && callerFor.key === digitsOf(input) ? matchNumber(phoneNumbers, callerFor.number) : "";

  const goToPhoneSettings = () => {
    setShowNumberPicker(false);
    setOpen(false);
    navigate(accountId ? `/account/${accountId}/settings-account?tab=phone` : "/settings?tab=phone");
  };

  // Calling without a number: say so and offer the way to one. The person stays on their page.
  const askForNumber = () => {
    setCallState(null);
    if (loadingNumbers) {
      toast.info(t("dialer.toasts.phone_loading"));
      return;
    }
    toast.error(t("dialer.toasts.no_number"), {
      duration: 8000,
      action: { label: t("dialer.toasts.connect_phone"), onClick: goToPhoneSettings },
    });
  };

  // `ref`: the power dialer's call (src/lib/dialerStore.js startPhoneCall).
  const dialNumber = async (numToDial, ref = null) => {
    const target = numToDial || input;
    if (!target) return;
    // One call at a time: a call is being placed or is on.
    if (callAttemptStartRef.current) return;
    managedRef.current = ref;
    setInput(String(target));

    let fromNum = selectedNumber || defaultNumber || phoneNumbers[0];

    // Check if a real Twilio number is available
    if (!fromNum || phoneNumbers.length === 0) {
      if (ref) {
        managedRef.current = null;
        publishPhone({ phase: "idle", ref: null, ended: { ref, callSid: null, seconds: 0, answered: false, error: "no_number" } });
        return;
      }
      askForNumber();
      return;
    }

    setCallState("dialing");
    callAttemptStartRef.current = Date.now();
    const attempt = ++attemptRef.current;
    // Hung up (or another call started) while this one was still being set up: it must not go out.
    const gone = () => attempt !== attemptRef.current || !callAttemptStartRef.current;
    callStartRef.current = null;
    callDurationRef.current = 0;
    // A new call: forget the previous call's SID, so if this one fails before Twilio gives it a SID, its notes
    // don't land on the previous call's Activity.
    currentCallSidRef.current = null;
    recordedThisCallRef.current = false;

    // Unlock audio playback within user gesture
    unlockAudio();

    try {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach(t => t.stop());
      } catch (micErr) {
        console.warn("Microphone check:", micErr);
        toast.warning(t("dialer.toasts.mic_requested"));
      }

      // Fetch Real Twilio Voice Access Token (with fallback)
      const token = await getTwilioVoiceToken(accountId);
      if (gone()) return;
      if (!token) {
        throw new Error(t("dialer.toasts.token_failed"));
      }
      // The Twilio Voice SDK is ~170 kB, so it is downloaded the first time a call is placed, not with the app.
      const { Device } = await import('@twilio/voice-sdk');
      if (gone()) return;
      const device = new Device(token, {
        codecPreferences: ['opus', 'pcmu'],
        edge: ['roaming', 'ashburn', 'singapore', 'umatilla', 'dublin', 'frankfurt'],
        // Without this, Twilio collapses three unrelated failures
        // (declined connection, invalid JWT, expired JWT) into one
        // generic 31005 "Connection error" - making them indistinguishable
        // client-side. This unmasks the real code so the handler below
        // can react to (and report) the actual cause.
        enableImprovedSignalingErrorPrecision: true,
        sounds: {
          disconnect: false,
          incoming: false,
          outgoing: false,
          dtmf0: false,
          dtmf1: false,
          dtmf2: false,
          dtmf3: false,
          dtmf4: false,
          dtmf5: false,
          dtmf6: false,
          dtmf7: false,
          dtmf8: false,
          dtmf9: false,
          dtmfS: false,
          dtmfH: false,
        },
        disableAudioContextSounds: false,
        logLevel: 'warn'
      });

      device.on('error', (err) => {
        if (gone()) return;
        console.error("Twilio Voice device error:", err);
        const code = err?.code || err?.originalError?.code;
        if (code === 20101) {
          toast.error(t("dialer.twilio.e20101"), {
            duration: 9000
          });
        } else if (code === 31002) {
          // The signaling gateway reached your TwiML App but the call was
          // declined - almost always because your Voice Request URL
          // (webhooks/voice-outbound) returned an error or invalid TwiML,
          // not a credentials problem.
          toast.error(t("dialer.twilio.e31002"), {
            duration: 7000
          });
        } else if (code === 31204 || code === 31205) {
          toast.error(code === 31205 ? t("dialer.twilio.token_expired", { code }) : t("dialer.twilio.token_invalid", { code }), {
            duration: 7000
          });
        } else if (code === 31005 || code === 31000 || code === 53000) {
          toast.error(t("dialer.twilio.e31005"), {
            duration: 6000
          });
        } else if (code === 31603) {
          toast.error(t("dialer.twilio.e31603"), { duration: 8000 });
        } else {
          toast.error(t("dialer.twilio.device_error", { error: describeTwilioError(err) }));
        }
        hangup();
      });

      await device.register();
      try {
        if (device.audio?.speakerDevices) {
          await device.audio.speakerDevices.set('default');
        }
      } catch (e) {
        console.warn("Speaker device error:", e);
      }
      if (gone()) { device.destroy(); return; }
      twilioDeviceRef.current = device;

      recordedThisCallRef.current = false;
      currentCallSidRef.current = null;
      // Not picked by hand for this call: call from the number this contact last talked with (still assigned).
      const chosenByHand = manualPickRef.current;
      if (!chosenByHand) {
        const conv = matchNumber(phoneNumbers, await conversationCallerFor(target).catch(() => ""));
        if (conv) fromNum = conv;
      }
      setCallFrom(fromNum);
      // FromChosen: the server stores a hand-picked caller ID as this contact's number (voiceOutbound).
      const params = { To: target, From: fromNum, accountId, ...(chosenByHand ? { FromChosen: "1" } : {}) };
      if (gone()) return;
      const call = await device.connect({ params });
      if (gone()) { call.disconnect(); device.destroy(); return; }
      twilioCallRef.current = call;

      const markConnected = () => {
        setCallState("connected");
        if (!callStartRef.current) {
          callStartRef.current = Date.now();
        }
        if (call?.parameters?.CallSid) {
          currentCallSidRef.current = call.parameters.CallSid;
        }
        bindAudioStream(call);
      };

      if (call?.parameters?.CallSid) {
        currentCallSidRef.current = call.parameters.CallSid;
      }

      if (call.status && (call.status() === 'open' || call.status() === 'connected')) {
        markConnected();
      }

      call.on('audio', (remoteAudio) => {
        if (!callStartRef.current) {
          markConnected();
        }
        if (remoteAudio) {
          remoteAudio.id = "twilio-sdk-audio";
          remoteAudio.muted = false;
          remoteAudio.volume = 1.0;
          if (!document.body.contains(remoteAudio)) {
            remoteAudio.style.display = "none";
            document.body.appendChild(remoteAudio);
          }
          remoteAudio.play().catch(e => console.warn("Twilio remoteAudio play error:", e));
        }
      });

      call.on('ringing', () => {
        setCallState("ringing");
        bindAudioStream(call);
      });

      call.on('accept', () => {
        markConnected();
      });

      call.on('sample', () => {
        if (!callStartRef.current && call.status && (call.status() === 'open' || call.status() === 'connected')) {
          markConnected();
        }
        bindAudioStream(call);
      });

      call.on('disconnect', () => {
        if (!gone()) hangup();
      });

      call.on('error', (err) => {
        if (gone()) return;
        console.error("Twilio call error:", err);
        toast.error(t("dialer.twilio.call_error", { error: describeTwilioError(err) }));
        hangup();
      });

    } catch (err) {
      if (gone()) return;
      console.error("Twilio Call Error:", err);
      hangup(err?.message || "error");
      const msg = err?.message || (typeof err === "string" ? err : null);
      if (msg) {
        toast.error(t("dialer.toasts.call_failed", { error: msg }));
      } else {
        toast.error(t("dialer.toasts.call_failed_connect"));
      }
    }
  };

  const dial = () => dialNumber(input);

  // Open the dialer pre-filled when another part of the app requests a call.
  useEffect(() => {
    return subscribeDialer((number, autoDial) => {
      setOpen(true);
      setTab("keypad");
      if (number) {
        clearManualPick(); // a new contact: its own number decides the caller ID again
        setInput(String(number));
        if (autoDial) {
          dialNumber(String(number));
        }
      }
    });
  }, [selectedNumber, defaultNumber, phoneNumbers, accountId]);

  useEffect(() => {
    if (!showNumberPicker) return;
    const handler = (e) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target)) {
        setShowNumberPicker(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [showNumberPicker]);

  const togglePin = (e) => {
    e?.stopPropagation();
    setIsPinned((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("nirantar_dialer_pinned", String(next));
      } catch (err) {
        console.warn("Dialer: failed to save pinned state to localStorage:", err);
      }
      if (next) {
        toast.success(t("dialer.toasts.pinned"));
      } else {
        toast.info(t("dialer.toasts.unpinned"));
      }
      return next;
    });
  };

  const toggleExpand = (e) => {
    e?.stopPropagation();
    setIsExpanded((prev) => {
      const next = !prev;
      const targetWidth = next ? 440 : 340;
      setPosition((pos) => {
        if (pos.x === null || pos.y === null) return pos;
        const clampedX = Math.max(12, Math.min(window.innerWidth - targetWidth - 12, pos.x));
        const clampedY = Math.max(12, Math.min(window.innerHeight - 350, pos.y));
        return { x: clampedX, y: clampedY };
      });
      return next;
    });
  };

  const onMouseDown = (e) => {
    // If clicking a button, select, or input, don't initiate drag
    if (e.target.closest("button") || e.target.closest("input") || e.target.closest("select") || e.target.closest("textarea")) {
      return;
    }
    if (!dialerRef.current) return;
    const rect = dialerRef.current.getBoundingClientRect();
    dragOffset.current = {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
    setDragging(true);
    e.preventDefault();
  };

  useEffect(() => {
    if (!dragging) return;
    const onMove = (e) => {
      if (!dialerRef.current) return;
      const width = dialerRef.current.offsetWidth || (isExpanded ? 440 : 340);
      const height = dialerRef.current.offsetHeight || 480;
      const maxX = Math.max(12, window.innerWidth - width - 12);
      const maxY = Math.max(12, window.innerHeight - height - 12);
      const newX = Math.max(12, Math.min(maxX, e.clientX - dragOffset.current.x));
      const newY = Math.max(12, Math.min(maxY, e.clientY - dragOffset.current.y));
      setPosition({ x: newX, y: newY });
    };
    const onUp = () => setDragging(false);
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
    return () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    };
  }, [dragging, isExpanded]);

  // Window resize bounds check
  useEffect(() => {
    const handleResize = () => {
      if (!dialerRef.current || position.x === null || position.y === null) return;
      const width = dialerRef.current.offsetWidth || (isExpanded ? 440 : 340);
      const height = dialerRef.current.offsetHeight || 480;
      const maxX = Math.max(12, window.innerWidth - width - 12);
      const maxY = Math.max(12, window.innerHeight - height - 12);
      setPosition((prev) => {
        if (prev.x === null || prev.y === null) return prev;
        return {
          x: Math.max(12, Math.min(maxX, prev.x)),
          y: Math.max(12, Math.min(maxY, prev.y)),
        };
      });
    };
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, [isExpanded, position.x, position.y]);

  // Handle click outside to close (only when unpinned, not in a call, and not in after-call view)
  useEffect(() => {
    if (!open || isPinned || callState || afterCall) return;
    const handleOutsideClick = (e) => {
      if (document.querySelector("[data-confirm-host]")) return; // a confirm/prompt dialog is open on top
      if (dialerRef.current && dialerRef.current.contains(e.target)) return;
      if (triggerBtnRef.current && triggerBtnRef.current.contains(e.target)) return;
      if (e.target.closest("[data-radix-popper-content-wrapper]") || e.target.closest(".dialer-dropdown")) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, [open, isPinned, callState, afterCall]);

  // Keyboard shortcut: Escape to close if unpinned and not in call
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e) => {
      if (e.key === "Escape") {
        if (showNumberPicker) {
          setShowNumberPicker(false);
        } else if (!callState && !afterCall) {
          setOpen(false);
        }
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [open, showNumberPicker, callState, afterCall]);

  const pressKey = (key) => { setInput(prev => prev + key); playDTMF(key); };
  const backspace = () => setInput(prev => prev.slice(0, -1));

  const hangup = (error = null) => {
    // Already over (Twilio reports the end of a call we hang up ourselves, too).
    if (!callAttemptStartRef.current || hungUpRef.current === attemptRef.current) return;
    hungUpRef.current = attemptRef.current;
    const answered = Boolean(callStartRef.current);
    const callSid = twilioCallRef.current?.parameters?.CallSid || currentCallSidRef.current;
    if (callSid) {
      currentCallSidRef.current = callSid;
    }
    const wasHeld = heldRef.current;
    // The next call looks the contact up again (this call may have changed its number) and decides its own caller ID.
    callerForRef.current = { key: "", number: "" };
    clearManualPick();
    if (twilioCallRef.current) {
      try { twilioCallRef.current.disconnect(); } catch (e) { console.debug("Twilio call disconnect:", e); }
      twilioCallRef.current = null;
    }
    if (twilioDeviceRef.current) {
      try { twilioDeviceRef.current.destroy(); } catch (e) { console.debug("Twilio device destroy:", e); }
      twilioDeviceRef.current = null;
    }
    clearTimeout(connectTimerRef.current);
    stopAudio(audioCtxRef, audioIntervalRef);
    playHangupBeep();
    if (holdAudioManagerRef.current) {
      holdAudioManagerRef.current.cleanup();
    }

    // Clean up DOM audio elements
    const remoteEl = document.getElementById("twilio-remote-audio");
    if (remoteEl) {
      remoteEl.pause();
      remoteEl.srcObject = null;
    }
    const sdkEl = document.getElementById("twilio-sdk-audio");
    if (sdkEl) {
      sdkEl.pause();
      sdkEl.srcObject = null;
    }

    const now = Date.now();
    let computedDuration = 0;
    if (callStartRef.current) {
      computedDuration = Math.floor((now - callStartRef.current) / 1000);
    } else if (callDurationRef.current > 0) {
      computedDuration = callDurationRef.current;
    } else if (callAttemptStartRef.current) {
      computedDuration = Math.floor((now - callAttemptStartRef.current) / 1000);
    }

    callDurationRef.current = Math.max(0, computedDuration);
    callStartRef.current = null;
    callAttemptStartRef.current = null;
    setCallState(null);
    const managed = managedRef.current;
    managedRef.current = null;
    if (managed) {
      // The power dialer asks for the outcome and saves it (no after-call form here).
      currentCallSidRef.current = null;
      setInput("");
      setCallNotes("");
      publishPhone({ phase: "idle", ref: null, ended: { ref: managed, callSid: callSid || null, seconds: answered ? callDurationRef.current : 0, answered, error: typeof error === "string" ? error : null } });
    } else {
      setAfterCall(true);
    }
    setHeld(false);
    heldRef.current = false;
    setMuted(false);
    if (wasHeld && callSid && accountId) {
      callConversations("invoke", { action: "endCall", accountId, callSid }).then(r => r.data).catch(() => {});
    }
  };

  const handleTransferCall = async (target, type = "blind") => {
    const callSid = twilioCallRef.current?.parameters?.CallSid || currentCallSidRef.current || twilioCallRef.current?.sid;
    if (!callSid) {
      toast.error(t("dialer.toasts.no_active_call"));
      throw new Error(t("dialer.toasts.no_active_call_short"));
    }
    const cleanTarget = (target || "").replace(/[^0-9+*#]/g, "");
    if (!cleanTarget) {
      toast.error(t("dialer.toasts.invalid_destination"));
      throw new Error(t("dialer.toasts.no_destination"));
    }
    const fromNum = callFrom || selectedNumber || defaultNumber || phoneNumbers[0];
    const action = type === "warm" ? "warmTransfer" : "blindTransfer";
    const res = await callConversations("invoke", {
      action,
      accountId,
      callSid,
      target: cleanTarget,
      callerId: fromNum,
    }).then((r) => r.data);

    if (res?.data?.error) {
      toast.error(t("dialer.toasts.transfer_failed", { error: res.data.error }));
      throw new Error(res.data.error);
    }
    toast.success(t("dialer.toasts.transferred", { number: cleanTarget }));
    hangup();
  };

  const handleHold = async (hold) => {
    setHeld(hold);
    heldRef.current = hold;

    if (!holdAudioManagerRef.current) {
      holdAudioManagerRef.current = new HoldAudioManager();
    }

    if (hold) {
      // Start hold announcement on the caller's end
      await holdAudioManagerRef.current.startHold(twilioCallRef.current, muted);
    } else {
      // Stop hold announcement and restore agent microphone
      await holdAudioManagerRef.current.stopHold(twilioCallRef.current, muted);
    }

    const remoteEl = document.getElementById("twilio-remote-audio");
    if (remoteEl) {
      remoteEl.muted = hold;
    }
    const sdkEl = document.getElementById("twilio-sdk-audio");
    if (sdkEl) {
      sdkEl.muted = hold;
    }

    const callSid = twilioCallRef.current?.parameters?.CallSid || currentCallSidRef.current;
    if (callSid && accountId) {
      callConversations("invoke", { action: "setCallHold", accountId, callSid, hold }).catch((e) => {
        console.warn("Hold sync notice:", e);
      });
    }
  };

  const handleToggleMute = (mute) => {
    setMuted(mute);
    // When on hold, announcement is actively streaming to the caller.
    // Update mute state so when unheld, the agent's mute preference is respected.
    if (!heldRef.current && twilioCallRef.current) {
      try {
        twilioCallRef.current.mute(mute);
      } catch (e) {
        console.warn("Could not toggle mute:", e);
      }
    }
  };

  // The power dialer drives this phone through src/lib/dialerStore.js.
  const phoneControls = useRef(null);
  phoneControls.current = {
    start: ({ number, ref, accountId: forAccount }) => {
      if (forAccount !== accountId || loadingNumbers) return false;
      clearManualPick();
      dialNumber(String(number), ref);
      return true;
    },
    hangUp: () => hangup(),
    setMuted: (on) => handleToggleMute(on),
    open: () => setOpen(true),
  };
  useEffect(() => registerPhone({
    start: (c) => phoneControls.current.start(c),
    hangUp: () => phoneControls.current.hangUp(),
    setMuted: (on) => phoneControls.current.setMuted(on),
    open: () => phoneControls.current.open(),
  }), []);
  useEffect(() => {
    publishPhone({ phase: callState || (afterCall ? "wrapup" : "idle"), ref: callState ? managedRef.current : null, muted, ...(callState === "connected" ? { connectedAt: callStartRef.current } : {}) });
  }, [callState, afterCall, muted]);

  const doneAfterCall = async (disposition, notes) => {
    const duration = Math.max(0, Number(callDurationRef.current) || 0);
    const dialed = input;
    const finalNotes = notes || callNotes;
    // Both read before the reset below. No SID (the call failed before Twilio gave it one): a new Activity is
    // written below - never the previous call's.
    const callSid = currentCallSidRef.current;
    const hadRecording = Boolean(recordedThisCallRef.current);
    currentCallSidRef.current = null;
    recordedThisCallRef.current = false;
    setAfterCall(false);
    setInput("");
    setCallNotes("");

    // The after-call view is already closed, so a failed save keeps the notes in a toast the agent can copy.
    const reportNotSaved = (err) => {
      console.error("Failed to log call:", err);
      const hasNotes = Boolean(String(finalNotes || "").trim());
      toast.error(hasNotes ? t("dialer.toasts.notes_not_saved") : t("dialer.toasts.call_not_logged"), {
        duration: hasNotes ? Infinity : 8000,
        closeButton: true,
        description: hasNotes ? finalNotes : undefined,
        action: hasNotes
          ? {
              label: t("common:actions.copy"),
              onClick: (e) => {
                e?.preventDefault?.(); // keep the toast open
                Promise.resolve()
                  .then(() => navigator.clipboard.writeText(finalNotes))
                  .then(
                    () => toast.success(t("dialer.toasts.notes_copied")),
                    () => toast.error(t("dialer.toasts.copy_failed"))
                  );
              },
            }
          : undefined,
      });
    };

    try {
      // The VPS keeps the call record (the voice webhooks write it): it adds the notes, or creates the record when
      // there is none (no CallSid: the call failed before Twilio gave it one).
      const contact = callSid ? null : await findContactByPhone(accountId, dialed);
      await pgLogCall(accountId, {
        callSid,
        patch: afterCallPatch({ disposition, notes: finalNotes, hadRecording }),
        activity: newCallActivity({ dialed, fromNumber: callFrom || selectedNumber, callSid, contact, ownerEmail: auth.currentUser?.email, accountId, durationSeconds: duration, formattedDuration: formatCallDuration(duration), disposition, notes: finalNotes, hadRecording }),
      });
    } catch (err) {
      reportNotSaved(err);
    }
  };

  useEffect(() => () => {
    clearTimeout(connectTimerRef.current);
    stopAudio(audioCtxRef, audioIntervalRef);
    if (twilioCallRef.current) {
      try { twilioCallRef.current.disconnect(); } catch (e) { console.debug("Twilio call disconnect on unmount:", e); }
    }
    if (twilioDeviceRef.current) {
      try { twilioDeviceRef.current.destroy(); } catch (e) { console.debug("Twilio device destroy on unmount:", e); }
    }
    const remoteEl = document.getElementById("twilio-remote-audio");
    if (remoteEl) {
      remoteEl.pause();
      remoteEl.srcObject = null;
    }
    const sdkEl = document.getElementById("twilio-sdk-audio");
    if (sdkEl) {
      sdkEl.pause();
      sdkEl.srcObject = null;
    }
  }, []);

  const dialerWidth = isExpanded ? 440 : 340;
  const dialerStyle = position.x !== null && position.y !== null
    ? {
        position: "fixed",
        left: `${position.x}px`,
        top: `${position.y}px`,
        width: `${dialerWidth}px`,
        zIndex: 9999,
      }
    : isPinned
      ? {
          position: "fixed",
          right: "24px",
          bottom: "24px",
          width: `${dialerWidth}px`,
          zIndex: 9999,
        }
      : {
          position: "fixed",
          right: "80px",
          top: "72px",
          width: `${dialerWidth}px`,
          zIndex: 9999,
        };

  const activeNumber = (!manualPick && contactCaller) || selectedNumber || phoneNumbers[0];
  const onDialFromTab = (n) => { setInput(n); setTab("keypad"); };
  const headerStatus = callState
    ? null
    : loadingNumbers
      ? { tone: "neutral", label: t("common:status.loading") }
      : phoneNumbers.length > 0
        ? { tone: "green", label: t("dialer.status.ready") }
        : { tone: "amber", label: t("dialer.status.no_number") };

  return (
    <>
      {/* Top bar trigger: 32px ghost icon button, same as the other top bar actions */}
      <button
        ref={triggerBtnRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label={open ? t("dialer.close_dialer") : t("dialer.open_dialer")}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={open ? t("dialer.close_dialer") : t("dialer.open_dialer")}
        className={cn(
          "relative grid h-8 w-8 place-items-center rounded-lg transition-colors hover:bg-surface-3 hover:text-ink",
          open ? "bg-surface-3 text-ink" : "text-ink-3"
        )}
      >
        <Phone aria-hidden="true" className="h-4 w-4" />
        <span
          aria-hidden="true"
          className={cn(
            "absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full",
            callState ? "bg-emerald-400" : phoneNumbers.length > 0 ? "bg-emerald-400/80" : "bg-ink-4"
          )}
        />
      </button>

      {open && typeof document !== "undefined" && createPortal(
        <div
          ref={dialerRef}
          style={dialerStyle}
          role="dialog"
          aria-label={t("dialer.title_full")}
          className={cn(
            "select-none overflow-visible rounded-xl border border-line-2 bg-surface-1 text-ink shadow-[0_24px_64px_-12px_var(--shade-70),inset_0_1px_0_var(--edge-2)] transition-[width] duration-200 ease-out",
            isExpanded ? "w-[440px]" : "w-[340px]"
          )}
        >
          {/* Header / drag bar */}
          <div
            className="flex cursor-grab select-none items-center justify-between gap-2 rounded-t-xl border-b border-line py-2 pl-3 pr-2 active:cursor-grabbing"
            onMouseDown={onMouseDown}
            onDoubleClick={() => setPosition({ x: null, y: null })}
            title={t("dialer.drag_hint")}
          >
            <div className="flex min-w-0 items-center gap-2">
              <GripHorizontal aria-hidden="true" className="h-4 w-4 flex-shrink-0 text-ink-4" />
              <h2 className="text-[13px] font-semibold text-ink">{t("dialer.title")}</h2>
              {headerStatus && <StatusPill tone={headerStatus.tone}>{headerStatus.label}</StatusPill>}
              {isPinned && <StatusPill tone="blue" dot={false}>{t("dialer.status.pinned")}</StatusPill>}
            </div>
            <div className="flex items-center gap-0.5" onMouseDown={(e) => e.stopPropagation()}>
              <button
                aria-label={isPinned ? t("dialer.unpin") : t("dialer.pin")}
                aria-pressed={isPinned}
                type="button"
                onClick={togglePin}
                className={cn(headerIconBtn, isPinned && "bg-surface-3 text-ink")}
                title={isPinned ? t("dialer.unpin_hint") : t("dialer.pin_hint")}
              >
                <Pin aria-hidden="true" className={cn("h-3.5 w-3.5 transition-transform", isPinned && "rotate-45 fill-current")} />
              </button>
              <button
                aria-label={isExpanded ? t("dialer.collapse") : t("dialer.expand")}
                aria-pressed={isExpanded}
                type="button"
                onClick={toggleExpand}
                className={cn(headerIconBtn, isExpanded && "bg-surface-3 text-ink")}
                title={isExpanded ? t("dialer.collapse") : t("dialer.expand")}
              >
                {isExpanded ? <Minimize2 aria-hidden="true" className="h-3.5 w-3.5" /> : <Maximize2 aria-hidden="true" className="h-3.5 w-3.5" />}
              </button>
              <button aria-label={t("dialer.close")} type="button" onClick={() => setOpen(false)} className={headerIconBtn} title={t("dialer.close")}>
                <X aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* Views */}
          {callState ? (
            <InCallView
              callee={input}
              callingFrom={callFrom || selectedNumber}
              onHangup={() => hangup()}
              callState={callState}
              callRef={twilioCallRef}
              onTransfer={handleTransferCall}
              onHold={handleHold}
              held={held}
              muted={muted}
              onToggleMute={handleToggleMute}
              callNotes={callNotes}
              setCallNotes={setCallNotes}
              accountId={accountId}
              isExpanded={isExpanded}
              onTickTimer={(sec) => {
                callDurationRef.current = sec;
              }}
              onRecordingStateChange={markCallRecorded}
            />
          ) : afterCall ? (
            <AfterCallView
              callee={input}
              callingFrom={callFrom || selectedNumber}
              duration={callDurationRef.current}
              initialNotes={callNotes}
              onDone={doneAfterCall}
              hadRecording={recordedThisCallRef.current}
              isExpanded={isExpanded}
              onViewRecordings={() => {
                setOpen(false);
                navigate(`/account/${accountId}/recordings`);
              }}
            />
          ) : (
            <>
              {/* Calling from */}
              <div className="relative border-b border-line px-3 py-2.5" ref={pickerRef}>
                {phoneNumbers.length === 0 ? (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-2.5 py-2">
                    <span className="flex min-w-0 items-center gap-1.5 text-[12.5px] text-amber-300">
                      <AlertCircle aria-hidden="true" className="h-3.5 w-3.5 flex-shrink-0" />
                      <span className="truncate">{t("dialer.caller_id.none")}</span>
                    </span>
                    <Button type="button" variant="outline" size="sm" className="h-7 px-2.5 text-[12px]" onClick={goToPhoneSettings}>
                      {t("dialer.caller_id.set_up")}
                    </Button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setShowNumberPicker(p => !p)}
                    aria-haspopup="listbox"
                    aria-expanded={showNumberPicker}
                    aria-label={t("dialer.caller_id.calling_from", { number: activeNumber })}
                    className={cn(fieldClass, "flex h-9 items-center justify-between gap-2 text-left")}
                    title={t("dialer.caller_id.change")}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="flex-shrink-0 text-[12px] text-ink-4">{t("dialer.caller_id.from")}</span>
                      <span className="truncate text-[13px] font-medium tabular-nums text-ink">{activeNumber}</span>
                      {contactCaller && sameNumber(contactCaller, activeNumber) ? (
                        <span className="flex-shrink-0 rounded-md bg-surface-3 px-1.5 text-[11px] leading-4 text-ink-3" title={t("dialer.caller_id.last_used_hint")}>{t("dialer.caller_id.last_used")}</span>
                      ) : defaultNumber === activeNumber && (
                        <span className="flex-shrink-0 rounded-md bg-surface-3 px-1.5 text-[11px] leading-4 text-ink-3">{t("dialer.caller_id.default")}</span>
                      )}
                    </span>
                    <span className="flex flex-shrink-0 items-center gap-1.5">
                      {phoneNumbers.length > 1 && (
                        <span className="text-[11.5px] tabular-nums text-ink-4">{t("dialer.caller_id.numbers", { count: phoneNumbers.length })}</span>
                      )}
                      <ChevronDown aria-hidden="true" className={cn("h-3.5 w-3.5 text-ink-4 transition-transform", showNumberPicker && "rotate-180")} />
                    </span>
                  </button>
                )}

                {/* Caller ID menu */}
                {showNumberPicker && (
                  <div className="absolute left-2 right-2 top-full z-50 mt-1 flex max-h-80 flex-col overflow-hidden rounded-xl border border-line-2 bg-surface-1 shadow-[0_24px_64px_-12px_var(--shade-70),inset_0_1px_0_var(--edge-2)]">
                    <div className="flex items-center justify-between border-b border-line px-3 py-2">
                      <span className="text-[12.5px] font-semibold text-ink">{t("dialer.caller_id.title")}</span>
                      <button aria-label={t("dialer.caller_id.close")} type="button" onClick={() => setShowNumberPicker(false)} className={headerIconBtn}>
                        <X aria-hidden="true" className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    {agencySubAccounts.length > 1 && (
                      <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2">
                        <label htmlFor="dialer-account" className="text-[12px] font-medium text-ink-3">{t("dialer.caller_id.account")}</label>
                        <NativeSelect
                          id="dialer-account"
                          size="sm"
                          className="w-[170px]"
                          value={accountId || ""}
                          onChange={(e) => {
                            setSelectedAccountId(e.target.value);
                            localStorage.setItem("nirantar_last_active_account", e.target.value);
                          }}
                        >
                          {agencySubAccounts.map((acc) => (
                            <option key={acc.id} value={acc.id}>
                              {acc.name || acc.id}
                            </option>
                          ))}
                        </NativeSelect>
                      </div>
                    )}

                    <div className="flex-1 overflow-y-auto">
                      {/* Assigned numbers */}
                      <div className="py-1">
                        <p className="eyebrow px-3 py-1.5">
                          <Trans t={t} i18nKey="dialer.caller_id.assigned" values={{ total: phoneNumbers.length }} components={{ n: <span className="tabular-nums" /> }} />
                        </p>
                        {phoneNumbers.length === 0 ? (
                          <p className="px-3 py-2 text-[12.5px] text-ink-3">{t("dialer.caller_id.none_yet")}</p>
                        ) : (
                          <ul role="listbox" aria-label={t("dialer.caller_id.assigned_label")} className="px-1">
                            {phoneNumbers.map((n) => {
                              const isActive = activeNumber === n;
                              return (
                                <li key={n}>
                                  <button
                                    type="button"
                                    role="option"
                                    aria-selected={isActive}
                                    onClick={() => {
                                      pickManually(n);
                                      localStorage.setItem("nirantar_last_caller_number", n);
                                      setShowNumberPicker(false);
                                    }}
                                    className={cn(
                                      "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-surface-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60",
                                      isActive && "bg-surface-3"
                                    )}
                                  >
                                    <span className="min-w-0 flex-1">
                                      <span className={cn("block truncate text-[13px] tabular-nums", isActive ? "font-medium text-ink" : "text-ink-2")}>{n}</span>
                                      {contactCaller && sameNumber(contactCaller, n)
                                        ? <span className="block text-[11.5px] text-ink-4">{t("dialer.caller_id.last_used")}</span>
                                        : defaultNumber === n && <span className="block text-[11.5px] text-ink-4">{t("dialer.caller_id.default_full")}</span>}
                                    </span>
                                    {isActive && <Check aria-hidden="true" className="h-3.5 w-3.5 flex-shrink-0 text-blue-300" />}
                                  </button>
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </div>

                      <p className="border-t border-line px-3 py-2.5 text-[12px] text-ink-3">
                        {t("dialer.caller_id.only_assigned")}
                      </p>
                    </div>

                    <div className="border-t border-line p-1.5">
                      <Button type="button" variant="ghost" size="sm" className="w-full justify-between text-[12.5px]" onClick={goToPhoneSettings}>
                        <span className="flex items-center gap-1.5">
                          <Settings aria-hidden="true" className="!size-3.5 text-ink-4" />
                          {t("dialer.caller_id.manage")}
                        </span>
                        <ExternalLink aria-hidden="true" className="!size-3 text-ink-4" />
                      </Button>
                    </div>
                  </div>
                )}
              </div>

              {/* View switch */}
              <div className="px-3 pt-3">
                <Segmented
                  aria-label={t("dialer.view")}
                  value={tab}
                  onChange={setTab}
                  items={TABS.map(({ id, labelKey }) => ({ key: id, label: t(labelKey) }))}
                  className="flex w-full [&>button]:flex-1 [&>button]:px-1"
                />
              </div>

              {/* Keypad and tab content */}
              <div className={cn("flex flex-col px-3 pb-3 pt-3", isExpanded ? "h-[450px]" : "h-[390px]")}>
                {tab === "keypad" && (
                  <div className="flex h-full flex-col">
                    {/* Number display */}
                    <div className="flex h-14 items-center gap-1 px-1">
                      <span aria-hidden="true" className="w-8 flex-shrink-0" />
                      <input
                        type="tel"
                        inputMode="tel"
                        autoComplete="off"
                        aria-label={t("dialer.number_to_call")}
                        value={input}
                        onChange={(e) => setInput(e.target.value.replace(/[^0-9+*#]/g, ""))}
                        onPaste={(e) => {
                          e.preventDefault();
                          const text = e.clipboardData.getData("text");
                          const digits = text.replace(/[^0-9+*#]/g, "");
                          if (digits) setInput(digits);
                        }}
                        placeholder={t("dialer.enter_number")}
                        className={cn(
                          "min-w-0 flex-1 rounded-lg bg-transparent text-center font-medium tracking-[0.01em] tabular-nums text-ink placeholder:text-[15px] placeholder:font-normal placeholder:tracking-normal placeholder:text-ink-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
                          isExpanded ? "text-[30px] leading-10" : "text-[26px] leading-9"
                        )}
                      />
                      <button
                        aria-label={t("dialer.delete_digit")}
                        type="button"
                        onClick={backspace}
                        disabled={!input}
                        className="grid h-8 w-8 flex-shrink-0 place-items-center rounded-lg text-ink-3 transition-[background-color,color,opacity] hover:bg-surface-3 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 disabled:pointer-events-none disabled:opacity-0"
                      >
                        <Delete aria-hidden="true" className="h-4 w-4" />
                      </button>
                    </div>

                    {/* Keypad */}
                    <div className={cn("mx-auto mt-2 grid w-full grid-cols-3 gap-2", isExpanded ? "max-w-[300px]" : "max-w-[264px]")}>
                      {KEYS.map(([key, sub]) => (
                        <KeypadKey key={key + sub} digit={key} letters={sub} onPress={() => pressKey(key)} size={isExpanded ? "lg" : "md"} />
                      ))}
                    </div>

                    {/* Call */}
                    <div className={cn("mx-auto mt-auto w-full pt-3", isExpanded ? "max-w-[300px]" : "max-w-[264px]")}>
                      <Button type="button" onClick={dial} disabled={!input} className="h-10 w-full">
                        <Phone aria-hidden="true" />
                        {t("dialer.start_call")}
                      </Button>
                    </div>
                  </div>
                )}
                {tab === "recents" && <RecentsTab accountId={accountId} onDial={onDialFromTab} isExpanded={isExpanded} />}
                {tab === "contacts" && <ContactsTab accountId={accountId} onDial={onDialFromTab} isExpanded={isExpanded} />}
                {tab === "voicemail" && (
                  <VoicemailTab
                    accountId={accountId}
                    onDial={onDialFromTab}
                    onViewAll={() => { setOpen(false); navigate(`/account/${accountId}/recordings`); }}
                    isExpanded={isExpanded}
                  />
                )}
                {tab === "queue" && (
                  <QueueTab
                    accountId={accountId}
                    onDial={(n) => {
                      setInput(n);
                      setTab("keypad");
                      dialNumber(n);
                    }}
                    isExpanded={isExpanded}
                  />
                )}
              </div>
            </>
          )}
        </div>,
        document.body
      )}
    </>
  );
}