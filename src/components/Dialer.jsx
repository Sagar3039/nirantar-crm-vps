import { db, functions, auth } from "@/lib/firebase";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc, setDoc } from "firebase/firestore";
import { useState, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { describeTwilioError } from '@/lib/twilioError';
import { formatCallDuration, formatCallTimer } from '@/lib/callUtils';
import { HoldAudioManager } from "@/utils/holdAudio";
import { renderTemplate } from "@/lib/templateRender";

// --- Web Audio tone helpers ---

const _getDocs = async (coll, filters) => {
  let q = collection(db, coll);
  if (filters) {
    for (const [k, v] of Object.entries(filters)) {
      if (v !== undefined) q = query(q, where(k, '==', v));
    }
  }
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
};
const _addDoc = async (coll, data) => {
  const ref = await addDoc(collection(db, coll), data);
  return { id: ref.id, ...data };
};
const _updateDoc = async (coll, id, data) => {
  await updateDoc(doc(db, coll, id), data);
  return { id, ...data };
};
const _deleteDoc = async (coll, id) => {
  await deleteDoc(doc(db, coll, id));
  return true;
};
const _getDoc = async (coll, id) => {
  const snap = await getDoc(doc(db, coll, id));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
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

const SCRIPTS = {
  intro: [
    "👋 Greeting: 'Hi [Name], this is [My Name] calling from [Company]. How are you doing today?'",
    "🎯 Purpose: 'I am following up on your inquiry about our CRM automation platform.'",
    "⏱️ Hook: 'Do you have 2 minutes to talk about streamlining your client pipeline?'"
  ],
  discovery: [
    "❓ 'What is your primary bottleneck right now when converting leads to appointments?'",
    "❓ 'How much time does your team currently spend on manual follow-ups each week?'",
    "❓ 'Are you looking to integrate automated SMS and WebRTC calling directly into your workflow?'"
  ],
  objections: [
    "💰 Price Concern: 'I completely understand budget is top of mind. Most of our clients see an ROI in week 1 from recovered missed calls.'",
    "⏰ No Time: 'Understood. That's exactly why we automated follow-ups so you save 10+ hours a week.'",
    "🔄 Using Competitor: 'Many clients switched over because our unified inbox and sub-account workflows are built for agencies.'"
  ],
  closing: [
    "📅 Next Step: 'Would tomorrow at 2:00 PM or Thursday at 11:00 AM work better for a 15-minute walkthrough?'",
    "📧 Confirmation: 'I'll shoot you an invite with our calendar link right now over SMS and email.'"
  ]
};

import { getTwilioVoiceToken } from "@/lib/twilioTokenGenerator";
import { useParams, useNavigate } from "react-router-dom";
import { useAuth } from "@/lib/AuthContext";
import { toast } from "sonner";
import useTwilioNumbers from "@/hooks/useTwilioNumbers";
import { subscribeDialer } from "@/lib/dialerStore";
import { RecentsTab, ContactsTab, VoicemailTab, QueueTab } from "./DialerTabs";
import CallRecordingControl from "@/components/recordings/CallRecordingControl";
import { assignTwilioNumber } from "@/lib/twilioCredentialsService";
import {
  Phone, PhoneOff, X, Delete, ChevronDown,
  Clock, Users, Grid3X3, Voicemail, List, GripHorizontal,
  Pin, Maximize2, Minimize2, Check, MessageSquare, FileText,
  ArrowRightLeft, Pause, Play, Mic, MicOff, BookOpen, Hash, Loader2, AlertCircle,
  Send, Settings, ExternalLink, Plus, PhoneCall
} from "lucide-react";
import { cn } from "@/lib/utils";
import { httpsCallable } from "firebase/functions";

const KEYS = [
  ["1", ""], ["2", "ABC"], ["3", "DEF"],
  ["4", "GHI"], ["5", "JKL"], ["6", "MNO"],
  ["7", "PQRS"], ["8", "TUV"], ["9", "WXYZ"],
  ["*", ""], ["0", "+"], ["#", ""],
];

const TABS = [
  { id: "recents", label: "Recents", icon: Clock },
  { id: "contacts", label: "Contacts", icon: Users },
  { id: "keypad", label: "Keypad", icon: Grid3X3 },
  { id: "voicemail", label: "Voicemail", icon: Voicemail },
  { id: "queue", label: "Queue", icon: List },
];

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
  const [activeDrawer, setActiveDrawer] = useState(null); // 'notes' | 'message' | 'scripts' | 'blind_transfer' | 'warm_transfer'
  const [showDtmf, setShowDtmf] = useState(false);
  const [transferNum, setTransferNum] = useState("");
  const [transferring, setTransferring] = useState(false);
  const [smsText, setSmsText] = useState("");
  const [sendingSms, setSendingSms] = useState(false);
  const [savingNote, setSavingNote] = useState(false);
  const [scriptTab, setScriptTab] = useState("intro");
  const [quickContacts, setQuickContacts] = useState([]);
  const { user } = useAuth();

  useEffect(() => {
    if (!accountId) return;
    _getDocs("Contact", { sub_account_id: accountId })
      .then((res) => setQuickContacts((res || []).filter((c) => c.phone)))
      .catch(() => {});
  }, [accountId]);

  const initials = getInitials(callee);
  const now = new Date();
  const timeStr = now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const stateLabel = held ? "On Hold" : callState === "connected" ? "Connected" : callState === "ringing" ? "Ringing…" : "Dialing…";
  const stateDot = held ? "bg-amber-500" : callState === "connected" ? "bg-green-500" : "bg-yellow-400";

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
      toast.error("Transfer failed: " + (e?.message || "unknown error"));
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
      toast.success("Note saved to Quick Notes");
    } catch (e) {
      console.error("Failed to save note:", e);
      toast.error("Could not save note");
    } finally {
      setSavingNote(false);
    }
  };

  const handleSendQuickSms = async () => {
    if (!smsText.trim() || !accountId || sendingSms) return;
    setSendingSms(true);
    const renderedMsg = renderTemplate(smsText.trim(), {
      contact: { phone: callee, name: callee },
      user: user || auth?.currentUser || {},
      location: { name: accountId }
    });
    try {
      const res = await httpsCallable(functions, "sendSms")({
        accountId,
        to: callee,
        message: renderedMsg,
        from: callingFrom,
      });
      if (res?.data?.success) {
        toast.success(`SMS sent to ${callee}`);
        setSmsText("");
        setActiveDrawer(null);
      } else {
        toast.error(res?.data?.error || "Failed to send SMS");
      }
    } catch (e) {
      console.error("SMS error:", e);
      toast.error(e?.message || "Could not send SMS");
    } finally {
      setSendingSms(false);
    }
  };

  const toggleDrawer = (name) => {
    setActiveDrawer(prev => (prev === name ? null : name));
    setShowDtmf(false);
  };

  const actionBtns = [
    { label: "Message", icon: MessageSquare, active: activeDrawer === "message", onClick: () => toggleDrawer("message") },
    { label: "Notes", icon: FileText, active: activeDrawer === "notes", onClick: () => toggleDrawer("notes") },
    { label: "Blind Transfer", icon: ArrowRightLeft, active: activeDrawer === "blind_transfer", onClick: () => toggleDrawer("blind_transfer") },
    { label: "Warm Transfer", icon: PhoneCall, active: activeDrawer === "warm_transfer", onClick: () => toggleDrawer("warm_transfer") },
  ];

  const controlBtns = [
    { label: held ? "Resume" : "Hold", icon: held ? Play : Pause, active: held, onClick: () => onHold(!held) },
    { label: muted ? "Unmute" : "Mute", icon: muted ? MicOff : Mic, active: muted, onClick: () => onToggleMute(!muted) },
    { label: "Scripts", icon: BookOpen, active: activeDrawer === "scripts", onClick: () => toggleDrawer("scripts") },
    { label: "Dial", icon: Hash, active: showDtmf, onClick: () => { setShowDtmf(s => !s); setActiveDrawer(null); } },
  ];

  return (
    <div className={cn("flex flex-col bg-surface-1", isExpanded ? "min-h-[500px]" : "min-h-[440px]")}>
      {/* Header bar */}
      <div className="px-4 py-2.5 border-b border-border/50 bg-surface-1">
        <div className="flex items-center gap-2">
          <div className={`w-4 h-4 rounded-full ${stateDot} flex items-center justify-center flex-shrink-0`}>
            {callState === "ringing" ? <Loader2 aria-hidden="true" className="w-2.5 h-2.5 text-white animate-spin" /> : <Phone aria-hidden="true" className="w-2.5 h-2.5 text-white" />}
          </div>
          <div>
            <p className="text-xs font-semibold text-foreground">{stateLabel}</p>
            <p className="text-[10px] text-muted-foreground font-mono">{callee} • {callingFrom}</p>
          </div>
        </div>
      </div>

      <div className="flex items-center gap-1.5 px-4 py-1.5 bg-orange-500/10 border-b border-orange-500/30">
        <Clock aria-hidden="true" className="w-3 h-3 text-orange-400" />
        <span className="text-[10px] text-orange-400">{timeStr} Local Time</span>
      </div>

      {/* Held Banner */}
      {held && (
        <div className="mx-4 mt-3 px-3 py-2 bg-amber-500/10 border border-amber-500/30 rounded-xl flex items-center justify-between animate-pulse">
          <div className="flex items-center gap-2">
            <Pause aria-hidden="true" className="w-4 h-4 text-amber-400 flex-shrink-0" />
            <div>
              <p className="text-xs font-semibold text-amber-300 leading-tight">CALL ON HOLD</p>
              <p className="text-[10px] text-amber-400">Playing hold announcement to caller</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onHold(false)}
            className="px-2.5 py-1 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-xs font-semibold transition-colors cursor-pointer"
          >
            Resume
          </button>
        </div>
      )}

      {/* Callee Center Info */}
      <div className="flex flex-col items-center pt-4 pb-3 px-4">
        <div className="w-14 h-14 rounded-full bg-primary flex items-center justify-center mb-2">
          <span className="text-white text-base font-semibold">{initials}</span>
        </div>
        <div className="flex items-center gap-1.5 mb-0.5">
          <Users aria-hidden="true" className="w-3.5 h-3.5 text-muted-foreground" />
          <p className="text-sm font-semibold text-foreground">{callee}</p>
        </div>
        <p className="text-[11px] text-muted-foreground font-mono mb-1">{callee}</p>
        {callState === "connected" ? (
          <p className="text-xs text-green-400 font-mono font-semibold">{timer}</p>
        ) : (
          <p className="text-xs text-yellow-400 font-medium animate-pulse">{stateLabel}</p>
        )}
      </div>

      {/* Action Buttons Row */}
      <div className="grid grid-cols-4 gap-1 px-4 pb-2">
        {actionBtns.map(({ label, icon: Icon, active, onClick }) => (
          <button
            key={label}
            type="button"
            onClick={onClick}
            className={cn(
              "flex flex-col items-center gap-1 py-1.5 rounded-xl transition-colors cursor-pointer",
              active ? "bg-blue-500/10 text-blue-400 font-semibold" : "hover:bg-muted text-muted-foreground"
            )}
          >
            <div className={cn(
              "w-8 h-8 rounded-full border flex items-center justify-center transition-[color,background-color,border-color,box-shadow]",
              active ? "bg-blue-600 text-white border-blue-600" : "border-border/60 bg-surface-1"
            )}>
              <Icon aria-hidden="true" className={cn("w-3.5 h-3.5", active ? "text-white" : "text-muted-foreground")} />
            </div>
            <span className="text-[9px] leading-tight text-center">{label}</span>
          </button>
        ))}
      </div>

      {/* Control Buttons Row */}
      <div className="grid grid-cols-4 gap-1 px-4 pb-3">
        {controlBtns.map(({ label, icon: Icon, active, onClick }) => (
          <button
            key={label}
            type="button"
            onClick={onClick}
            className="flex flex-col items-center gap-1 py-1.5 hover:bg-muted rounded-xl transition-colors cursor-pointer"
          >
            <div className={cn(
              "w-8 h-8 rounded-full border flex items-center justify-center transition-colors",
              active ? "bg-primary/10 border-primary text-primary" : "border-border/60 bg-surface-1"
            )}>
              <Icon aria-hidden="true" className={cn("w-3.5 h-3.5", active ? "text-primary" : "text-muted-foreground")} />
            </div>
            <span className="text-[9px] text-muted-foreground leading-tight text-center">{label}</span>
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

      {/* Drawer: In-Call Notes */}
      {activeDrawer === "notes" && (
        <div className="px-4 py-3 bg-surface-2 border-t border-b border-border/60 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-ink flex items-center gap-1.5">
              <FileText aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" /> In-Call Notes
            </span>
            <button aria-label="Close" type="button" onClick={() => setActiveDrawer(null)} className="p-1 hover:bg-surface-4 rounded-md cursor-pointer">
              <X aria-hidden="true" className="w-3 h-3 text-ink-3" />
            </button>
          </div>
          <textarea
            value={callNotes}
            onChange={(e) => setCallNotes(e.target.value)}
            placeholder="Type notes for this call (auto-saves to summary)…"
            rows={isExpanded ? 5 : 3}
            className="w-full text-xs p-2 bg-surface-1 border border-line rounded-lg outline-none focus:ring-1 focus:ring-blue-500 resize-none font-sans"
          />
          <div className="flex items-center justify-between gap-1 flex-wrap">
            <div className="flex gap-1">
              {["Interested", "Follow up", "Callback", "Voicemail"].map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => setCallNotes((prev) => (prev ? prev + " | " + tag : tag))}
                  className="text-[10px] px-1.5 py-0.5 bg-surface-4/80 hover:bg-line-2 text-ink-2 rounded-md transition-colors cursor-pointer"
                >
                  +{tag}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={handleSaveQuickNote}
              disabled={!callNotes.trim() || savingNote}
              className="px-2.5 py-1 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer"
            >
              {savingNote ? "Saving…" : "Save Note"}
            </button>
          </div>
        </div>
      )}

      {/* Drawer: In-Call Quick SMS */}
      {activeDrawer === "message" && (
        <div className="px-4 py-3 bg-surface-2 border-t border-b border-border/60 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-ink flex items-center gap-1.5">
              <MessageSquare aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" /> Quick SMS to {callee}
            </span>
            <button aria-label="Close" type="button" onClick={() => setActiveDrawer(null)} className="p-1 hover:bg-surface-4 rounded-md cursor-pointer">
              <X aria-hidden="true" className="w-3 h-3 text-ink-3" />
            </button>
          </div>
          <div className="flex flex-col gap-1 max-h-24 overflow-y-auto pr-1">
            {[
              "Calling you right now, please pick up.",
              "Could you please call me back when free?",
              "Thanks for speaking with me today!",
              "Sent the information over to your email.",
            ].map((tmpl) => (
              <button
                key={tmpl}
                type="button"
                onClick={() => setSmsText(tmpl)}
                className="text-[10px] px-2 py-1 bg-surface-1 border border-line hover:bg-blue-500/10 text-ink-2 rounded-md transition-colors text-left cursor-pointer truncate"
              >
                {tmpl}
              </button>
            ))}
          </div>
          <textarea
            value={smsText}
            onChange={(e) => setSmsText(e.target.value)}
            placeholder="Type SMS text…"
            rows={2}
            className="w-full text-xs p-2 bg-surface-1 border border-line rounded-lg outline-none focus:ring-1 focus:ring-blue-500 resize-none font-sans"
          />
          <div className="flex justify-end">
            <button
              type="button"
              onClick={handleSendQuickSms}
              disabled={!smsText.trim() || sendingSms}
              className="px-3 py-1 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold rounded-lg transition-colors flex items-center gap-1 cursor-pointer"
            >
              <Send aria-hidden="true" className="w-3 h-3" />
              {sendingSms ? "Sending…" : "Send SMS"}
            </button>
          </div>
        </div>
      )}

      {/* Drawer: In-Call Scripts */}
      {activeDrawer === "scripts" && (
        <div className={cn("px-4 py-3 bg-surface-2 border-t border-b border-border/60 space-y-2 overflow-y-auto", isExpanded ? "max-h-72" : "max-h-52")}>
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-ink flex items-center gap-1.5">
              <BookOpen aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" /> Call Scripts & Prompts
            </span>
            <button aria-label="Close" type="button" onClick={() => setActiveDrawer(null)} className="p-1 hover:bg-surface-4 rounded-md cursor-pointer">
              <X aria-hidden="true" className="w-3 h-3 text-ink-3" />
            </button>
          </div>
          <div className="flex gap-1 border-b border-line pb-1">
            {["intro", "discovery", "objections", "closing"].map((tabKey) => (
              <button
                key={tabKey}
                type="button"
                onClick={() => setScriptTab(tabKey)}
                className={cn(
                  "text-[10px] px-2 py-0.5 rounded capitalize font-medium transition-colors cursor-pointer",
                  scriptTab === tabKey ? "bg-blue-600 text-white font-semibold" : "text-ink-2 hover:bg-surface-4"
                )}
              >
                {tabKey}
              </button>
            ))}
          </div>
          <div className="text-[11px] text-ink-2 leading-relaxed bg-surface-1 p-2.5 rounded-lg border border-line space-y-1.5">
            {SCRIPTS[scriptTab]?.map((line, idx) => (
              <p key={idx}>{line}</p>
            ))}
          </div>
        </div>
      )}

      {/* Drawer: Blind Transfer */}
      {activeDrawer === "blind_transfer" && (
        <div className="px-4 py-3 bg-surface-2 border-t border-b border-border/60 space-y-2.5">
          <div className="flex items-center justify-between">
            <div>
              <span className="text-xs font-semibold text-ink flex items-center gap-1.5">
                <ArrowRightLeft aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" /> Blind Transfer
              </span>
              <p className="text-[10px] text-muted-foreground">
                Redirects caller directly to the target destination and hangs up your line.
              </p>
            </div>
            <button aria-label="Close"
              type="button"
              onClick={() => setActiveDrawer(null)}
              className="p-1 hover:bg-surface-4 rounded-md cursor-pointer"
            >
              <X aria-hidden="true" className="w-3 h-3 text-ink-3" />
            </button>
          </div>

          <div className="space-y-1">
            <input
              type="tel"
              autoComplete="off"
              value={transferNum}
              onChange={(e) => setTransferNum(e.target.value.replace(/[^0-9+*#]/g, ""))}
              placeholder="Destination phone number"
              className="w-full px-3 py-1.5 text-xs border border-border rounded-lg outline-none font-mono bg-surface-1 focus:border-blue-500 focus-visible:ring-1 focus-visible:ring-blue-500"
            />
            {quickContacts.length > 0 && !transferNum && (
              <div className="flex items-center gap-1 overflow-x-auto py-1">
                <span className="text-[9px] text-muted-foreground whitespace-nowrap">Quick:</span>
                {quickContacts.slice(0, 3).map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setTransferNum(c.phone)}
                    className="text-[10px] px-2 py-0.5 bg-surface-1 border border-line hover:border-blue-400 rounded-md text-ink-2 whitespace-nowrap truncate max-w-[110px] cursor-pointer"
                  >
                    {c.first_name || c.phone}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="flex gap-2 pt-1">
            <button
              type="button"
              onClick={() => setActiveDrawer(null)}
              className="flex-1 py-1.5 rounded-lg border border-border text-xs font-semibold hover:bg-muted cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => handleExecuteTransfer("blind")}
              disabled={!transferNum || transferring}
              className="flex-1 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold disabled:opacity-40 cursor-pointer flex items-center justify-center gap-1"
            >
              <ArrowRightLeft aria-hidden="true" className="w-3 h-3" />
              {transferring ? "Transferring…" : "Transfer Now"}
            </button>
          </div>
        </div>
      )}

      {/* Drawer: Warm Transfer */}
      {activeDrawer === "warm_transfer" && (
        <div className="px-4 py-3 bg-surface-2 border-t border-b border-border/60 space-y-2.5">
          <div className="flex items-center justify-between">
            <div>
              <span className="text-xs font-semibold text-ink flex items-center gap-1.5">
                <PhoneCall aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" /> Warm Transfer (Attended)
              </span>
              <p className="text-[10px] text-muted-foreground">
                Hold caller, consult with recipient, then bridge caller or resume.
              </p>
            </div>
            <button aria-label="Close"
              type="button"
              onClick={() => setActiveDrawer(null)}
              className="p-1 hover:bg-surface-4 rounded-md cursor-pointer"
            >
              <X aria-hidden="true" className="w-3 h-3 text-ink-3" />
            </button>
          </div>

          {/* Hold Status Badge */}
          <div
            className={cn(
              "p-2 rounded-lg text-xs flex items-center justify-between",
              held ? "bg-amber-500/10 text-amber-300 border border-amber-500/30" : "bg-surface-3 text-ink-2"
            )}
          >
            <div className="flex items-center gap-1.5">
              <Pause aria-hidden="true" className={cn("w-3.5 h-3.5", held ? "text-amber-300 animate-pulse" : "text-ink-3")} />
              <span className="text-[11px] font-semibold">
                {held ? "Caller is on hold with announcement" : "Caller is active on line"}
              </span>
            </div>
            {!held && (
              <button
                type="button"
                onClick={() => onHold(true)}
                className="px-2 py-0.5 bg-amber-600 hover:bg-amber-700 text-white text-[10px] font-semibold rounded cursor-pointer"
              >
                Put on Hold
              </button>
            )}
          </div>

          <div className="space-y-1">
            <label className="text-[11px] font-medium uppercase tracking-[0.06em] text-ink-3">
              Transfer Destination:
            </label>
            <input
              type="tel"
              autoComplete="off"
              value={transferNum}
              onChange={(e) => setTransferNum(e.target.value.replace(/[^0-9+*#]/g, ""))}
              placeholder="Enter destination phone number"
              className="w-full px-3 py-1.5 text-xs border border-border rounded-lg outline-none font-mono bg-surface-1 focus:border-blue-500 focus-visible:ring-1 focus-visible:ring-blue-500"
            />
            {quickContacts.length > 0 && !transferNum && (
              <div className="flex items-center gap-1 overflow-x-auto py-1">
                <span className="text-[9px] text-muted-foreground whitespace-nowrap">Quick:</span>
                {quickContacts.slice(0, 3).map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setTransferNum(c.phone)}
                    className="text-[10px] px-2 py-0.5 bg-surface-1 border border-line hover:border-blue-400 rounded-md text-ink-2 whitespace-nowrap truncate max-w-[110px] cursor-pointer"
                  >
                    {c.first_name || c.phone}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-col gap-1.5 pt-1">
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  if (held) onHold(false);
                  setActiveDrawer(null);
                }}
                className="flex-1 py-1.5 rounded-lg border border-border text-xs font-semibold hover:bg-muted cursor-pointer text-ink-2"
              >
                {held ? "Resume Caller" : "Cancel"}
              </button>
              <button
                type="button"
                onClick={() => handleExecuteTransfer("warm")}
                disabled={!transferNum || transferring}
                className="flex-1 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold disabled:opacity-40 cursor-pointer flex items-center justify-center gap-1"
              >
                <PhoneCall aria-hidden="true" className="w-3 h-3" />
                {transferring ? "Completing…" : "Complete Transfer"}
              </button>
            </div>
            {held && (
              <p className="text-[10px] text-center text-ink-3">
                Clicking Complete Transfer will redirect the held caller to the recipient.
              </p>
            )}
          </div>
        </div>
      )}

      {/* DTMF Pad */}
      {showDtmf && (
        <div className="px-4 pb-3">
          <div className="grid grid-cols-3 gap-1.5">
            {KEYS.map(([key, sub]) => (
              <button
                key={key + sub}
                type="button"
                onClick={() => sendDigit(key)}
                className="flex flex-col items-center justify-center w-full aspect-square bg-muted hover:bg-surface-4 active:scale-95 rounded-full transition-[background-color,transform] max-w-[44px] mx-auto cursor-pointer"
              >
                <span className="text-sm font-medium text-foreground leading-none">{key}</span>
                {sub && <span className="text-[7px] text-muted-foreground mt-0.5 leading-none">{sub}</span>}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Hangup Button */}
      <div className="px-4 pb-4">
        <button
          type="button"
          onClick={onHangup}
          className="w-full flex items-center justify-center gap-2 py-2.5 bg-red-500 hover:bg-red-600 active:scale-95 rounded-xl text-white text-xs font-semibold transition-[background-color,transform] cursor-pointer"
        >
          <PhoneOff aria-hidden="true" className="w-4 h-4" />
          End Call
        </button>
      </div>
    </div>
  );
}

const DISPOSITIONS = [
  ["Connected", "Voicemail"],
  ["Follow Up Needed", "Appointment Booked"],
  ["Not Interested", "Wrong / Invalid Number"],
];

function AfterCallView({ callee, callingFrom, duration, initialNotes, onDone, hadRecording, onViewRecordings, isExpanded = false }) {
  const [selected, setSelected] = useState(null);
  const [notes, setNotes] = useState(initialNotes || "");

  return (
    <div className={cn("flex flex-col bg-surface-1", isExpanded ? "min-h-[500px]" : "min-h-[440px]")}>
      {/* Header */}
      <div className="px-4 py-2.5 border-b border-border/50">
        <div className="flex items-center gap-2">
          <div className="w-5 h-5 rounded-full bg-primary flex items-center justify-center flex-shrink-0">
            <Phone aria-hidden="true" className="w-3 h-3 text-white" />
          </div>
          <div>
            <p className="text-xs font-semibold text-foreground">Call Summary</p>
            <p className="text-[10px] text-muted-foreground font-mono">{callingFrom} • {callee}</p>
          </div>
        </div>
      </div>

      {/* Contact Row */}
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-border/50">
        <span className="text-xs font-semibold text-foreground truncate max-w-[120px]">{callee}</span>
        <div className="flex items-center gap-2">
          <span className="flex items-center gap-1 text-[10px] text-red-500 font-medium">
            <PhoneOff aria-hidden="true" className="w-3 h-3" /> Call Ended
          </span>
          <span className="flex items-center gap-1 text-[10px] text-green-400 font-medium">
            <Check aria-hidden="true" className="w-3 h-3" /> Completed
          </span>
        </div>
      </div>

      {/* Duration */}
      <div className="flex flex-col items-center justify-center py-2.5 bg-surface-2 border-b border-border/40">
        <span className="text-[11px] font-medium uppercase tracking-[0.06em] text-ink-3 mb-0.5">
          Call Duration
        </span>
        <div className="flex items-center gap-1.5">
          <Clock aria-hidden="true" className="w-3.5 h-3.5 text-emerald-400 flex-shrink-0" />
          <p className="text-xs font-semibold text-ink font-mono tracking-wide">
            {formatCallDuration(duration)}
          </p>
        </div>
      </div>

      {hadRecording && (
        <div className="mx-4 mt-2 mb-1 px-3 py-2 bg-red-500/10 border border-red-500/30 rounded-xl flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold text-red-300 flex items-center gap-1.5">
            <Mic aria-hidden="true" className="w-3.5 h-3.5" /> This call was recorded
          </span>
          {onViewRecordings && (
            <button type="button" onClick={onViewRecordings} className="text-[11px] font-semibold text-blue-400 hover:underline cursor-pointer">
              View recording
            </button>
          )}
        </div>
      )}

      {/* In-Call Notes in Summary */}
      <div className="px-4 pb-2">
        <label className="text-[11px] font-medium uppercase tracking-[0.06em] text-ink-3 block mb-1">
          Call Notes
        </label>
        <textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Add notes for this call summary…"
          rows={isExpanded ? 4 : 2}
          className="w-full text-xs p-2 bg-surface-2 border border-line rounded-lg outline-none focus:ring-1 focus:ring-blue-500 resize-none font-sans"
        />
      </div>

      {/* Disposition */}
      <div className="px-4 pb-2">
        <div className="flex items-center gap-1.5 mb-1.5">
          <p className="text-xs font-semibold text-foreground">Select Disposition</p>
        </div>
        <div className="space-y-1.5">
          {DISPOSITIONS.map((row, ri) => (
            <div key={ri} className="grid grid-cols-2 gap-1.5">
              {row.map((label) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => setSelected(label)}
                  className={cn(
                    "py-1.5 px-2.5 rounded-lg border text-xs font-medium transition-colors text-left truncate cursor-pointer",
                    selected === label
                      ? "border-blue-600 bg-blue-500/10 text-blue-300 font-semibold"
                      : "border-border bg-surface-1 text-foreground hover:bg-muted"
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          ))}
        </div>
      </div>

      {/* Done */}
      <div className="px-4 py-3 border-t border-border/40">
        <button
          type="button"
          onClick={() => onDone(selected, notes)}
          className="w-full py-2 bg-blue-600 hover:bg-blue-700 text-xs font-semibold text-white rounded-xl transition-colors cursor-pointer"
        >
          Save & Log Call
        </button>
      </div>
    </div>
  );
}

export default function Dialer({ accountId: propAccountId }) {
  const { accountId: urlAccountId } = useParams();
  const { user, activeAgencyId } = useAuth();
  const navigate = useNavigate();

  const [agencySubAccounts, setAgencySubAccounts] = useState([]);
  const [selectedAccountId, setSelectedAccountId] = useState(() => {
    return propAccountId || urlAccountId || localStorage.getItem("nirantar_last_active_account") || user?.assigned_subaccounts?.[0] || null;
  });

  const accountId = selectedAccountId || propAccountId || urlAccountId;
  const { numbers: phoneNumbers, availableNumbers = [], defaultNumber, loading: loadingNumbers, refetch: refetchNumbers } = useTwilioNumbers(accountId);
  const [assigningNumber, setAssigningNumber] = useState(null);

  useEffect(() => {
    if (urlAccountId) {
      setSelectedAccountId(urlAccountId);
      localStorage.setItem("nirantar_last_active_account", urlAccountId);
    }
  }, [urlAccountId]);

  useEffect(() => {
    if (!user) return;
    let isMounted = true;
    let q = collection(db, "SubAccount");
    const targetAgency = activeAgencyId || user.agency_id;
    if (targetAgency && !user.isPlatformAdmin) {
      q = query(q, where("agency_id", "==", targetAgency));
    }
    getDocs(q).then((snap) => {
      if (!isMounted) return;
      let accs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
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
  const currentCallSidRef = useRef(null);
  const recordedThisCallRef = useRef(false); // true once a recording started/was running on the current call
  const twilioDeviceRef = useRef(null);
  const twilioCallRef = useRef(null);
  const heldRef = useRef(false);
  const holdAudioManagerRef = useRef(null);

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

  const redirectToAssignNumber = () => {
    setCallState(null);
    setOpen(false);
    toast.error("No Twilio phone number assigned. Redirecting to Phone System Settings…", {
      duration: 4500
    });
    if (accountId) {
      navigate(`/account/${accountId}/phone-system`);
    } else {
      navigate(`/settings`);
    }
  };

  const goToPhoneSettings = () => {
    setShowNumberPicker(false);
    setOpen(false);
    if (accountId) {
      navigate(`/account/${accountId}/phone-system`);
    } else {
      navigate(`/settings`);
    }
  };

  const handleQuickAssign = async (numToAssign) => {
    if (!accountId || assigningNumber) return;
    setAssigningNumber(numToAssign);
    try {
      await assignTwilioNumber(accountId, numToAssign);
      toast.success(`Assigned ${numToAssign} to this account`);
      if (typeof refetchNumbers === "function") {
        await refetchNumbers();
      }
      setSelectedNumber(numToAssign);
      localStorage.setItem("nirantar_last_caller_number", numToAssign);
      setShowNumberPicker(false);
    } catch (err) {
      console.error("Failed to assign number:", err);
      toast.error(err?.message || "Failed to assign number");
    } finally {
      setAssigningNumber(null);
    }
  };

  const dialNumber = async (numToDial) => {
    const target = numToDial || input;
    if (!target) return;
    setInput(String(target));

    const fromNum = selectedNumber || defaultNumber || phoneNumbers[0];

    // Check if a real Twilio number is available
    if (!fromNum || phoneNumbers.length === 0) {
      redirectToAssignNumber();
      return;
    }

    setCallState("dialing");
    callAttemptStartRef.current = Date.now();
    callStartRef.current = null;
    callDurationRef.current = 0;

    // Unlock audio playback within user gesture
    unlockAudio();

    try {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach(t => t.stop());
      } catch (micErr) {
        console.warn("Microphone check:", micErr);
        toast.warning("Microphone access requested. Please allow microphone permissions in your browser.");
      }

      // Fetch Real Twilio Voice Access Token (with fallback)
      const token = await getTwilioVoiceToken(accountId);
      if (!token) {
        throw new Error("Could not generate Twilio Voice token. Please verify your Twilio credentials.");
      }
      // The Twilio Voice SDK is ~170 kB, so it is downloaded the first time a call is placed, not with the app.
      const { Device } = await import('@twilio/voice-sdk');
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
        console.error("Twilio Voice device error:", err);
        const code = err?.code || err?.originalError?.code;
        if (code === 20101) {
          toast.error("Twilio Voice Error (20101): Invalid Access Token. Your Twilio account may be suspended or unfunded on console.twilio.com, or the Voice API Key needs regeneration. Go to Settings → Phone Integration to check status or click 'Regenerate WebRTC Keys'.", {
            duration: 9000
          });
        } else if (code === 31002) {
          // The signaling gateway reached your TwiML App but the call was
          // declined - almost always because your Voice Request URL
          // (webhooks/voice-outbound) returned an error or invalid TwiML,
          // not a credentials problem.
          toast.error("Twilio declined the call (31002): your TwiML App's Voice Request URL rejected or errored on this request. Check the Cloud Functions logs for voiceOutbound.", {
            duration: 7000
          });
        } else if (code === 31204 || code === 31205) {
          toast.error(`Twilio Access Token ${code === 31205 ? "expired" : "invalid"} (${code}): the API Key/Secret used to sign this token no longer matches what's on your Twilio account. Re-save your Twilio credentials in Phone Settings.`, {
            duration: 7000
          });
        } else if (code === 31005 || code === 31000 || code === 53000) {
          toast.error("Twilio Connection Error (31005): To make browser calls, ensure a TwiML App SID (AP...) and API Key (SK...) are configured in Phone Settings.", {
            duration: 6000
          });
        } else if (code === 31603) {
          toast.error(
            "Call Declined (31603): Twilio rejected this call before it could connect. " +
            "If you're on a Twilio Trial account, you can only call verified numbers. " +
            "Otherwise, check the Cloud Functions logs for errors in the voiceOutbound webhook.",
            { duration: 8000 }
          );
        } else {
          toast.error(`Twilio Device Error: ${describeTwilioError(err)}`);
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
      twilioDeviceRef.current = device;

      recordedThisCallRef.current = false;
      const params = { To: target, From: fromNum, accountId };
      const call = await device.connect({ params });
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
        hangup();
      });

      call.on('error', (err) => {
        console.error("Twilio call error:", err);
        toast.error(`Call Failed: ${describeTwilioError(err)}`);
        hangup();
      });

    } catch (err) {
      console.error("Twilio Call Error:", err);
      hangup();
      const msg = err?.message || (typeof err === "string" ? err : null);
      if (msg) {
        toast.error(`Call failed: ${msg}`);
      } else {
        toast.error(`Call failed: Could not connect to Twilio. Check your Twilio settings.`);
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
        toast.success("Dialer pinned — stays open while navigating");
      } else {
        toast.info("Dialer unpinned (closes on outside click)");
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

  const hangup = () => {
    const callSid = twilioCallRef.current?.parameters?.CallSid || currentCallSidRef.current;
    if (callSid) {
      currentCallSidRef.current = callSid;
    }
    const wasHeld = heldRef.current;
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
    setAfterCall(true);
    setHeld(false);
    heldRef.current = false;
    setMuted(false);
    if (wasHeld && callSid && accountId) {
      httpsCallable(functions, "invoke")({ action: "endCall", accountId, callSid }).then(r => r.data).catch(() => {});
    }
  };

  const handleTransferCall = async (target, type = "blind") => {
    const callSid = twilioCallRef.current?.parameters?.CallSid || currentCallSidRef.current || twilioCallRef.current?.sid;
    if (!callSid) {
      toast.error("No active call found to transfer");
      throw new Error("No active call to transfer");
    }
    const cleanTarget = (target || "").replace(/[^0-9+*#]/g, "");
    if (!cleanTarget) {
      toast.error("Please provide a valid destination number");
      throw new Error("No destination number provided");
    }
    const fromNum = selectedNumber || defaultNumber || phoneNumbers[0];
    const action = type === "warm" ? "warmTransfer" : "blindTransfer";
    const res = await httpsCallable(functions, "invoke")({
      action,
      accountId,
      callSid,
      target: cleanTarget,
      callerId: fromNum,
    }).then((r) => r.data);

    if (res?.data?.error) {
      toast.error(`Transfer failed: ${res.data.error}`);
      throw new Error(res.data.error);
    }
    toast.success(`Call successfully transferred to ${cleanTarget}`);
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
      httpsCallable(functions, "invoke")({ action: "setCallHold", accountId, callSid, hold }).catch((e) => {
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

  const doneAfterCall = async (disposition, notes) => {
    const duration = Math.max(0, Number(callDurationRef.current) || 0);
    const dialed = input;
    const finalNotes = notes || callNotes;
    const callSid = currentCallSidRef.current;
    recordedThisCallRef.current = false;
    setAfterCall(false);
    setInput("");
    setCallNotes("");

    try {
      // Find matching contact
      const contacts = await _getDocs("Contact", { sub_account_id: accountId });
      const cleanDialed = dialed.replace(/\D/g, "");
      const contact = contacts?.find(c => {
        const cleanPhone = (c.phone || "").replace(/\D/g, "");
        return cleanPhone && (cleanPhone.includes(cleanDialed) || cleanDialed.includes(cleanPhone));
      });

      const user = await auth.currentUser;
      const formattedDuration = formatCallDuration(duration);

      const activityData = {
        type: 'call',
        title: 'Outbound Call to ' + dialed,
        description: `Duration: ${formattedDuration}. Disposition: ${disposition || 'Completed'}.${finalNotes ? ` Notes: ${finalNotes}` : ''}`,
        contact_id: contact?.id || null,
        contact_name: contact ? `${contact.first_name || ""} ${contact.last_name || ""}`.trim() : dialed,
        sub_account_id: accountId,
        owner_email: user?.email || '',
        status: 'completed',
        duration_seconds: duration,
        notes: finalNotes || '',
        disposition: disposition || 'Completed',
        from_number: selectedNumber || '',
        to_number: dialed,
        call_sid: callSid || '',
        provider_sid: callSid || '',
        has_recording: Boolean(recordedThisCallRef.current),
        created_date: new Date().toISOString()
      };

      if (callSid) {
        try {
          const docRef = doc(db, "Activity", `call_${callSid}`);
          await setDoc(docRef, activityData, { merge: true });
          return;
        } catch (e) {
          console.warn("Could not setDoc on call_${callSid}:", e);
        }
      }

      // Save to database
      await _addDoc("Activity", activityData);
    } catch (err) {
      console.error("Failed to log call:", err);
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

  return (
    <>
      <button
        ref={triggerBtnRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        className={cn(
          "w-9 h-9 rounded-xl border border-line/80 bg-surface-1 hover:bg-surface-2 flex items-center justify-center transition-[color,background-color,border-color,box-shadow] cursor-pointer relative",
          open
            ? "border-emerald-500 bg-emerald-500/7 text-emerald-400 ring-2 ring-emerald-500/20"
            : "text-ink-3 hover:text-ink"
        )}
        title={open ? "Close phone dialer" : "Open phone dialer"}
      >
        <Phone aria-hidden="true" className={cn("w-4 h-4", open ? "text-emerald-400" : "text-ink-2")} />
        <span
          className={cn(
            "absolute top-1.5 right-1.5 w-2 h-2 rounded-full ring-2 ring-surface-1",
            phoneNumbers.length > 0 ? "bg-emerald-500" : "bg-blue-400"
          )}
        />
      </button>

      {open && typeof document !== "undefined" && createPortal(
        <div
          ref={dialerRef}
          style={dialerStyle}
          className={cn(
            "bg-surface-1 border border-border rounded-xl shadow-2xl overflow-visible select-none transition-[width] duration-200 ease-out",
            isExpanded ? "w-[440px]" : "w-[340px]"
          )}
        >
          {/* Header / Drag Bar */}
          <div
            className="flex items-center justify-between px-3.5 py-2.5 border-b border-border/50 cursor-grab active:cursor-grabbing rounded-t-2xl bg-surface-1 select-none"
            onMouseDown={onMouseDown}
            onDoubleClick={() => setPosition({ x: null, y: null })}
            title="Drag to reposition dialer • Double-click to reset position"
          >
            <div className="flex items-center gap-2">
              <GripHorizontal aria-hidden="true" className="w-4 h-4 text-muted-foreground/50 hover:text-muted-foreground transition-colors" />
              <span className="text-[11px] font-semibold text-ink-2 tracking-wide">Phone</span>
              {isPinned && (
                <span className="text-[9px] font-semibold text-blue-400 bg-blue-500/10 px-1.5 py-0.2 rounded border border-blue-500/30">
                  Pinned
                </span>
              )}
            </div>
            <div className="flex items-center gap-1" onMouseDown={(e) => e.stopPropagation()}>
              <button aria-label={isPinned ? "Unpin dialer" : "Pin dialer"}
                type="button"
                onClick={togglePin}
                className={cn(
                  "p-1.5 rounded-lg transition-colors cursor-pointer",
                  isPinned
                    ? "bg-blue-500/15 text-blue-400 dark:bg-blue-900/50 dark:text-blue-300"
                    : "hover:bg-muted text-muted-foreground hover:text-foreground"
                )}
                title={isPinned ? "Unpin dialer (closes on outside click)" : "Pin dialer to stay open on screen"}
              >
                <Pin aria-hidden="true" className={cn("w-3.5 h-3.5 transition-transform", isPinned && "rotate-45 fill-current")} />
              </button>
              <button aria-label={isExpanded ? "Collapse dialer" : "Expand dialer"}
                type="button"
                onClick={toggleExpand}
                className={cn(
                  "p-1.5 rounded-lg transition-colors cursor-pointer",
                  isExpanded
                    ? "bg-blue-500/15 text-blue-400 dark:bg-blue-900/50 dark:text-blue-300"
                    : "hover:bg-muted text-muted-foreground hover:text-foreground"
                )}
                title={isExpanded ? "Collapse dialer (compact view)" : "Expand dialer (wide view)"}
              >
                {isExpanded ? (
                  <Minimize2 aria-hidden="true" className="w-3.5 h-3.5" />
                ) : (
                  <Maximize2 aria-hidden="true" className="w-3.5 h-3.5" />
                )}
              </button>
              <button aria-label="Close dialer"
                type="button"
                onClick={() => setOpen(false)}
                className="p-1.5 hover:bg-muted text-muted-foreground hover:text-foreground rounded-lg transition-colors cursor-pointer"
                title="Close dialer"
              >
                <X aria-hidden="true" className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Views */}
          {callState ? (
            <InCallView
              callee={input}
              callingFrom={selectedNumber}
              onHangup={hangup}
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
              onRecordingStateChange={() => {
                recordedThisCallRef.current = true;
              }}
            />
          ) : afterCall ? (
            <AfterCallView
              callee={input}
              callingFrom={selectedNumber}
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
              {/* Calling From with Single Dropdown Selector */}
              <div className="px-4 py-2.5 border-b border-border/50 relative bg-surface-2/50" ref={pickerRef}>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-[11px] font-medium uppercase tracking-[0.06em] text-ink-3">Calling From</span>
                  {phoneNumbers.length > 1 && (
                    <span className="text-[10px] text-muted-foreground font-medium">
                      {phoneNumbers.length} numbers
                    </span>
                  )}
                </div>

                {phoneNumbers.length === 0 ? (
                  <button
                    type="button"
                    onClick={redirectToAssignNumber}
                    className="flex items-center gap-1.5 text-xs text-amber-400 hover:text-amber-300 font-medium transition-colors cursor-pointer"
                  >
                    <AlertCircle aria-hidden="true" className="w-3.5 h-3.5 flex-shrink-0" />
                    <span className="underline underline-offset-2">No number assigned — Click to set up</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setShowNumberPicker(p => !p)}
                    className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg border border-border/70 bg-surface-1 hover:bg-surface-2 hover:border-line-2 transition-colors cursor-pointer group text-left"
                    title="Click to switch caller ID number"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <div className="w-2 h-2 rounded-full bg-emerald-500 flex-shrink-0" />
                      <span className="text-xs font-mono font-semibold text-foreground group-hover:text-primary transition-colors truncate">
                        {selectedNumber || phoneNumbers[0]}
                      </span>
                      {defaultNumber === (selectedNumber || phoneNumbers[0]) && (
                        <span className="text-[9px] px-1.5 py-0.2 bg-surface-3 text-muted-foreground font-sans rounded border border-line/60 font-medium">Default</span>
                      )}
                    </div>
                    <ChevronDown aria-hidden="true" className={cn("w-3.5 h-3.5 text-muted-foreground group-hover:text-primary transition-transform flex-shrink-0", showNumberPicker && "rotate-180")} />
                  </button>
                )}

                {/* Popover / Dropdown Menu for Number Selection */}
                {showNumberPicker && (
                  <div className="absolute left-2 right-2 top-full mt-1 bg-surface-1 border border-border rounded-xl shadow-2xl z-50 overflow-hidden flex flex-col max-h-80">
                    {/* Header */}
                    <div className="px-3 py-2 bg-surface-2 border-b border-border/50 flex items-center justify-between">
                      <span className="text-[11px] font-medium uppercase tracking-[0.06em] text-ink-3">
                        Caller ID Settings
                      </span>
                      <button aria-label="Close number picker"
                        type="button"
                        onClick={() => setShowNumberPicker(false)}
                        className="p-0.5 hover:bg-surface-4 rounded text-ink-3 cursor-pointer"
                      >
                        <X aria-hidden="true" className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    {/* Account Switcher if multiple accounts */}
                    {agencySubAccounts.length > 1 && (
                      <div className="px-3 py-2 bg-surface-2/60 border-b border-border/50 flex items-center justify-between gap-2">
                        <span className="text-[11px] font-medium uppercase tracking-[0.06em] text-ink-3">Account</span>
                        <select
                          value={accountId || ""}
                          onChange={(e) => {
                            setSelectedAccountId(e.target.value);
                            localStorage.setItem("nirantar_last_active_account", e.target.value);
                          }}
                          className="bg-surface-1 border border-border text-xs font-semibold text-foreground rounded px-1.5 py-0.5 outline-none focus-visible:ring-1 focus-visible:ring-ring cursor-pointer max-w-[150px] truncate"
                        >
                          {agencySubAccounts.map((acc) => (
                            <option key={acc.id} value={acc.id}>
                              {acc.name || acc.id}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    <div className="overflow-y-auto divide-y divide-border/40 flex-1">
                      {/* Section: Assigned Numbers */}
                      <div>
                        <div className="px-3 py-1 bg-surface-3/70 text-[11px] font-medium uppercase tracking-[0.06em] text-ink-3 flex items-center justify-between">
                          <span>Assigned Numbers ({phoneNumbers.length})</span>
                          {phoneNumbers.length > 0 && <span className="text-[9px] text-ink-3 font-normal">Click to switch</span>}
                        </div>
                        {phoneNumbers.length === 0 ? (
                          <div className="p-3 text-center text-xs text-muted-foreground">
                            No numbers assigned to this account yet.
                          </div>
                        ) : (
                          phoneNumbers.map((n) => (
                            <button
                              type="button"
                              key={n}
                              onClick={() => {
                                setSelectedNumber(n);
                                localStorage.setItem("nirantar_last_caller_number", n);
                                setShowNumberPicker(false);
                              }}
                              className={cn(
                                "w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-muted/70 transition-colors cursor-pointer",
                                (selectedNumber || phoneNumbers[0]) === n && "bg-primary/5"
                              )}
                            >
                              <Phone aria-hidden="true" className={cn("w-3.5 h-3.5 flex-shrink-0", (selectedNumber || phoneNumbers[0]) === n ? "text-primary" : "text-muted-foreground")} />
                              <div className="flex-1 min-w-0">
                                <span className={cn("text-xs font-mono block truncate", (selectedNumber || phoneNumbers[0]) === n ? "font-semibold text-primary" : "text-foreground")}>
                                  {n}
                                </span>
                                {defaultNumber === n && (
                                  <span className="text-[9px] text-muted-foreground font-sans">Default caller ID</span>
                                )}
                              </div>
                              {(selectedNumber || phoneNumbers[0]) === n && (
                                <Check aria-hidden="true" className="w-3.5 h-3.5 text-primary flex-shrink-0" />
                              )}
                            </button>
                          ))
                        )}
                      </div>

                      {/* Section: Available Twilio Pool Numbers */}
                      {availableNumbers && availableNumbers.length > 0 && (
                        <div>
                          <div className="px-3 py-1 bg-primary/10 text-[11px] font-medium uppercase tracking-[0.06em] text-ink-3 flex items-center justify-between">
                            <span>Twilio Pool ({availableNumbers.length})</span>
                            <span className="text-[9px] text-blue-500 font-normal">Unassigned</span>
                          </div>
                          {availableNumbers.map((n) => (
                            <div
                              key={n}
                              className="flex items-center justify-between gap-1.5 px-3 py-1.5 hover:bg-muted/40 transition-colors"
                            >
                              <div className="flex items-center gap-1.5 min-w-0 flex-1">
                                <Phone aria-hidden="true" className="w-3 h-3 text-muted-foreground flex-shrink-0" />
                                <span className="text-xs font-mono text-muted-foreground truncate">{n}</span>
                              </div>
                              <button
                                type="button"
                                disabled={assigningNumber === n}
                                onClick={() => handleQuickAssign(n)}
                                className="px-2 py-0.5 text-[10px] font-semibold bg-primary text-white hover:bg-primary/90 rounded transition-colors cursor-pointer disabled:opacity-50 flex items-center gap-1"
                              >
                                {assigningNumber === n ? (
                                  <>
                                    <Loader2 aria-hidden="true" className="w-2.5 h-2.5 animate-spin" />
                                    <span>Assigning</span>
                                  </>
                                ) : (
                                  <>
                                    <Plus aria-hidden="true" className="w-2.5 h-2.5" />
                                    <span>Assign & Use</span>
                                  </>
                                )}
                              </button>
                            </div>
                          ))}
                        </div>
                      )}

                      {/* Note if only 1 number and 0 available */}
                      {phoneNumbers.length === 1 && availableNumbers.length === 0 && (
                        <div className="p-2.5 text-[11px] text-muted-foreground bg-surface-2/50">
                          <p>Only 1 phone number is assigned to this account. You can assign or buy more numbers in Phone System Settings.</p>
                        </div>
                      )}
                    </div>

                    {/* Footer: Manage in Phone System */}
                    <div className="p-2 border-t border-border/50 bg-surface-2">
                      <button
                        type="button"
                        onClick={goToPhoneSettings}
                        className="w-full flex items-center justify-center gap-1.5 py-1.5 px-2 bg-surface-1 hover:bg-surface-3 border border-line text-ink-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer"
                      >
                        <Settings aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />
                        <span>Manage Numbers in Phone System</span>
                        <ExternalLink aria-hidden="true" className="w-3 h-3 text-ink-3" />
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Keypad & Tab Content */}
              <div className={cn("px-4 pt-3 pb-2 bg-surface-1 flex flex-col", isExpanded ? "h-[450px]" : "h-[390px]")}>
                {tab === "keypad" && (
                  <div className="h-full flex flex-col justify-between">
                    <div className="flex items-center justify-center min-h-10 mb-2">
                      <input
                        type="tel"
                        autoComplete="off"
                        value={input}
                        onChange={(e) => setInput(e.target.value.replace(/[^0-9+*#]/g, ""))}
                        onPaste={(e) => {
                          e.preventDefault();
                          const text = e.clipboardData.getData("text");
                          const digits = text.replace(/[^0-9+*#]/g, "");
                          if (digits) setInput(digits);
                        }}
                        placeholder="Enter number"
                        className={cn(
                          "font-medium text-foreground tracking-widest font-mono text-center bg-transparent outline-none rounded-md focus-visible:ring-2 focus-visible:ring-ring w-full placeholder:text-muted-foreground/30 placeholder:text-base",
                          isExpanded ? "text-[26px]" : "text-2xl"
                        )}
                      />
                    </div>
                    <div className="grid grid-cols-3 gap-2 flex-1 items-center max-w-[280px] mx-auto w-full">
                      {KEYS.map(([key, sub]) => (
                        <button
                          key={key + sub}
                          type="button"
                          onClick={() => pressKey(key)}
                          className={cn(
                            "flex flex-col items-center justify-center w-full aspect-square bg-muted hover:bg-surface-4 active:scale-95 rounded-full transition-[background-color,transform] mx-auto cursor-pointer",
                            isExpanded ? "max-w-[64px]" : "max-w-[54px]"
                          )}
                        >
                          <span className={cn("font-medium text-foreground leading-none", isExpanded ? "text-lg" : "text-base")}>{key}</span>
                          {sub && <span className={cn("text-muted-foreground mt-0.5 leading-none", isExpanded ? "text-[9px]" : "text-[8px]")}>{sub}</span>}
                        </button>
                      ))}
                    </div>
                    <div className="flex items-center justify-center gap-8 mt-2 mb-1">
                      <div className={isExpanded ? "w-11 h-11" : "w-10 h-10"} />
                      <button aria-label="Call"
                        type="button"
                        onClick={dial}
                        disabled={!input}
                        className={cn(
                          "rounded-full flex items-center justify-center transition-[background-color,opacity,transform,width,height] shadow-md active:scale-95 cursor-pointer",
                          isExpanded ? "w-14 h-14" : "w-12 h-12",
                          input ? "bg-green-500 hover:bg-green-600" : "bg-muted cursor-not-allowed opacity-60"
                        )}
                      >
                        <Phone aria-hidden="true" className={cn(isExpanded ? "w-6 h-6" : "w-5 h-5", input ? "text-white" : "text-muted-foreground")} />
                      </button>
                      <button aria-label="Backspace"
                        type="button"
                        onClick={backspace}
                        disabled={!input}
                        className={cn(
                          "flex items-center justify-center rounded-xl transition-colors cursor-pointer",
                          isExpanded ? "w-11 h-11" : "w-10 h-10",
                          input ? "hover:bg-muted" : "opacity-30 cursor-not-allowed"
                        )}
                      >
                        <Delete aria-hidden="true" className="w-4 h-4 text-muted-foreground" />
                      </button>
                    </div>
                  </div>
                )}
                {tab === "recents" && <RecentsTab accountId={accountId} onDial={(n) => { setInput(n); setTab("keypad"); }} isExpanded={isExpanded} />}
                {tab === "contacts" && <ContactsTab accountId={accountId} onDial={(n) => { setInput(n); setTab("keypad"); }} isExpanded={isExpanded} />}
                {tab === "voicemail" && (
                  <VoicemailTab
                    accountId={accountId}
                    onDial={(n) => { setInput(n); setTab("keypad"); }}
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

              {/* Bottom Tabs */}
              <div className="flex border-t border-border/50 bg-surface-1 rounded-b-2xl">
                {TABS.map(({ id, label, icon: Icon }) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setTab(id)}
                    className={cn(
                      "flex-1 flex flex-col items-center gap-1 py-2.5 text-[10px] transition-colors cursor-pointer",
                      tab === id ? "text-primary" : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    <Icon aria-hidden="true" className="w-4 h-4" />
                    {label}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>,
        document.body
      )}
    </>
  );
}