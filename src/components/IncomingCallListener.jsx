import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Phone, PhoneOff, Mic, MicOff, Circle, Square, User } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { functions } from "@/lib/firebase";
import { httpsCallable } from "@/lib/callable";
import { getTwilioVoiceToken } from "@/lib/twilioTokenGenerator";

/**
 * Answers inbound calls in the browser. While someone is inside a sub-account, one Twilio Device is registered
 * for them (identity = their uid, set by the server), so the inbound webhook's <Dial><Client> rings here.
 * Shows an incoming-call panel (accept / decline) and, once answered, mute, record and hang up.
 * Silent when browser calling isn't set up or the person may not take calls (the token is refused).
 */
const fmt = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

export default function IncomingCallListener({ accountId }) {
  const deviceRef = useRef(null);
  const [incoming, setIncoming] = useState(null); // { call, from, contactName, contactId }
  const [active, setActive] = useState(null); // same shape, once answered
  const [muted, setMuted] = useState(false);
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);

  const clear = useCallback(() => {
    setIncoming(null);
    setActive(null);
    setMuted(false);
    setRecording(false);
    setSeconds(0);
  }, []);

  useEffect(() => {
    if (!accountId) return undefined;
    let cancelled = false;
    let device = null;

    const start = async () => {
      let token;
      try {
        token = await getTwilioVoiceToken(accountId);
      } catch (err) {
        // Not configured, no permission, or wallet empty: no inbound calls in the browser. Not an error to show.
        console.info("[calls] inbound calling not available here:", err?.message || err);
        return;
      }
      if (cancelled || !token) return;
      const { Device } = await import("@twilio/voice-sdk");
      if (cancelled) return;
      device = new Device(token, {
        codecPreferences: ["opus", "pcmu"],
        edge: ["roaming", "ashburn", "singapore", "umatilla", "dublin", "frankfurt"],
        enableImprovedSignalingErrorPrecision: true,
        allowIncomingWhileBusy: false,
        closeProtection: "A call is in progress. Leaving will hang it up.",
        logLevel: "warn",
      });
      device.on("incoming", (call) => {
        const p = call.customParameters || new Map();
        const info = {
          call,
          from: call.parameters?.From || "Unknown number",
          contactName: p.get("contactName") || "",
          contactId: p.get("contactId") || "",
        };
        setIncoming(info);
        const end = () => clear();
        call.on("cancel", end);
        call.on("reject", end);
        call.on("disconnect", end);
        call.on("error", (err) => { console.warn("[calls] call error:", err); });
      });
      device.on("tokenWillExpire", async () => {
        try { device.updateToken(await getTwilioVoiceToken(accountId)); } catch (err) { console.warn("[calls] token refresh failed:", err?.message); }
      });
      device.on("error", (err) => console.warn("[calls] device error:", err?.code, err?.message));
      try {
        await device.register();
        if (!cancelled) deviceRef.current = device;
      } catch (err) {
        console.warn("[calls] could not register for inbound calls:", err?.message);
      }
    };

    // Start once the page is idle so it never competes with the first render.
    const idle = window.requestIdleCallback || ((cb) => setTimeout(cb, 1500));
    const handle = idle(() => { start(); });
    return () => {
      cancelled = true;
      if (window.cancelIdleCallback && typeof handle === "number") window.cancelIdleCallback(handle);
      try { device?.destroy(); } catch { /* already gone */ }
      deviceRef.current = null;
      clear();
    };
  }, [accountId, clear]);

  useEffect(() => {
    if (!active) return undefined;
    const t = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [active]);

  const accept = async () => {
    if (!incoming) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((t) => t.stop());
    } catch {
      toast.error("Allow microphone access to answer calls in the browser.");
      return;
    }
    incoming.call.accept();
    setActive(incoming);
    setIncoming(null);
  };

  const decline = () => {
    incoming?.call.reject();
    clear();
  };

  const hangUp = () => {
    active?.call.disconnect();
    clear();
  };

  const toggleMute = () => {
    if (!active) return;
    const next = !muted;
    active.call.mute(next);
    setMuted(next);
  };

  const toggleRecording = async () => {
    const callSid = active?.call.parameters?.CallSid;
    if (!callSid) return;
    try {
      const res = await httpsCallable(functions, "invoke")({ action: recording ? "stopRecording" : "startRecording", accountId, callSid });
      if (res.data?.data?.success === false) throw new Error(res.data.data.error);
      setRecording(!recording);
      toast.success(recording ? "Recording stopped" : "Recording started");
    } catch (err) {
      toast.error(err?.message || "Could not change the recording.");
    }
  };

  const shown = incoming || active;
  if (!shown) return null;
  const who = shown.contactName && shown.contactName !== shown.from ? shown.contactName : shown.from;

  return (
    <div role="dialog" aria-live="assertive" aria-label={active ? "Call in progress" : "Incoming call"}
      className="fixed bottom-4 right-4 z-[60] w-[min(340px,calc(100vw-2rem))] rounded-xl border border-line bg-surface-1 p-4 shadow-2xl">
      <div className="flex items-center gap-3">
        <div aria-hidden="true" className={`grid h-10 w-10 shrink-0 place-items-center rounded-full ${active ? "bg-emerald-500/15 text-emerald-400" : "bg-blue-500/15 text-blue-400 animate-pulse"}`}>
          <Phone className="h-5 w-5" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-[12px] text-ink-3">{active ? `On call · ${fmt(seconds)}` : "Incoming call"}</p>
          <p className="truncate text-[14px] font-semibold text-ink">{who}</p>
          {who !== shown.from && <p className="truncate font-mono text-[12px] text-ink-3">{shown.from}</p>}
        </div>
        {shown.contactId && (
          <Link to={`/account/${accountId}/contacts/${shown.contactId}`} title="Open contact" aria-label="Open contact"
            className="grid h-8 w-8 place-items-center rounded-lg text-ink-3 hover:bg-surface-3 hover:text-ink">
            <User className="h-4 w-4" aria-hidden="true" />
          </Link>
        )}
      </div>
      {!active ? (
        <div className="mt-3 grid grid-cols-2 gap-2">
          <Button type="button" variant="outline" onClick={decline}><PhoneOff aria-hidden="true" /> Decline</Button>
          <Button type="button" className="bg-emerald-600 hover:bg-emerald-500" onClick={accept}><Phone aria-hidden="true" /> Answer</Button>
        </div>
      ) : (
        <div className="mt-3 grid grid-cols-3 gap-2">
          <Button type="button" variant="outline" onClick={toggleMute} aria-pressed={muted}>
            {muted ? <MicOff aria-hidden="true" /> : <Mic aria-hidden="true" />} {muted ? "Unmute" : "Mute"}
          </Button>
          <Button type="button" variant="outline" onClick={toggleRecording} aria-pressed={recording}>
            {recording ? <Square aria-hidden="true" /> : <Circle aria-hidden="true" className="text-rose-400" />} {recording ? "Stop" : "Record"}
          </Button>
          <Button type="button" variant="destructive" onClick={hangUp}><PhoneOff aria-hidden="true" /> End</Button>
        </div>
      )}
    </div>
  );
}
