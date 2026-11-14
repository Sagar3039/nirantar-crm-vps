import { useCallback, useEffect, useRef, useState } from "react";
import { Circle, Pause, Play, Square, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useAuth } from "@/lib/AuthContext";
import { canControlRecording, controlRecording, formatDuration } from "@/lib/recordingService";

/**
 * Record / Pause / Stop controls shown in the dialer during a live call.
 *
 * Twilio records the call on its side (both parties, separate channels), so
 * this works regardless of the browser. State is read from Twilio when the
 * call connects, so a call that is already being recorded automatically shows
 * as recording and can be paused or stopped here as well.
 */
export default function CallRecordingControl({ accountId, callRef, connected, onStateChange }) {
  const { user } = useAuth();
  const allowed = canControlRecording(user);
  const [state, setState] = useState("idle"); // idle | recording | paused
  const [busy, setBusy] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const stateRef = useRef("idle");
  const syncedRef = useRef(false);

  const apply = useCallback(
    (next) => {
      stateRef.current = next;
      setState(next);
      if (next !== "idle") onStateChange?.(next);
    },
    [onStateChange]
  );

  const getCallSid = () => callRef?.current?.parameters?.CallSid || null;

  // Pick up a recording that is already running (automatic recording policy).
  useEffect(() => {
    if (!allowed || !connected || !accountId || syncedRef.current) return undefined;
    let cancelled = false;
    const sync = async () => {
      const callSid = getCallSid();
      if (!callSid) return;
      try {
        const res = await controlRecording("getRecordingState", accountId, callSid);
        if (!cancelled && res.state !== "idle" && stateRef.current === "idle") apply(res.state);
      } catch (err) {
        console.warn("Could not read recording state:", err?.message);
      }
    };
    syncedRef.current = true;
    sync();
    // an auto-recording can begin a moment after the call is bridged
    const retry = setTimeout(sync, 4000);
    return () => {
      cancelled = true;
      clearTimeout(retry);
    };
  }, [allowed, connected, accountId, apply]);

  // elapsed recording time (counts only while actively recording)
  useEffect(() => {
    if (state !== "recording") return undefined;
    const t = setInterval(() => setElapsed((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [state]);

  const run = async (action, successState, successMessage) => {
    const callSid = getCallSid();
    if (!callSid) {
      toast.error("The call isn't ready yet — try again in a moment.");
      return;
    }
    setBusy(true);
    try {
      const res = await controlRecording(action, accountId, callSid);
      apply(res.state || successState);
      if (successMessage) toast.success(successMessage);
      if (action === "startRecording" && res.alreadyRecording) toast.info("This call is already being recorded.");
    } catch (err) {
      console.error(`${action} failed:`, err);
      toast.error(err?.message || "Recording action failed. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  if (!allowed) return null;

  const active = state !== "idle";

  if (!active) {
    return (
      <div className="px-4 pb-3">
        <button
          type="button"
          onClick={() =>
            run(
              "startRecording",
              "recording",
              "Recording started — let the other person know this call is being recorded."
            )
          }
          disabled={!connected || busy}
          title={connected ? "Record this call" : "Available once the call connects"}
          className="w-full flex items-center justify-center gap-2 h-8 rounded-lg border border-red-500/30 bg-red-500/10 hover:bg-red-500/20 disabled:opacity-50 disabled:cursor-not-allowed text-red-300 text-[12.5px] font-medium transition-[background-color,transform] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400/50"
        >
          {busy ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : <Circle aria-hidden="true" className="w-3.5 h-3.5 fill-current" />}
          Record Call
        </button>
      </div>
    );
  }

  const paused = state === "paused";
  return (
    <div className="px-4 pb-3">
      <div className={cn("flex items-center gap-2 rounded-lg border px-3 py-2", paused ? "border-amber-500/30 bg-amber-500/10" : "border-red-500/30 bg-red-500/10")}>
        <span aria-hidden="true" className={cn("w-2 h-2 rounded-full flex-shrink-0", paused ? "bg-amber-500" : "bg-red-600 animate-pulse")} />
        <div className="flex-1 min-w-0">
          <p className={cn("text-[12px] font-medium leading-tight", paused ? "text-amber-300" : "text-red-300")}>
            {paused ? "Recording paused" : "Recording"}
          </p>
          <p className="text-[11.5px] tabular-nums text-ink-3">{formatDuration(elapsed)}</p>
        </div>
        <button
          type="button"
          onClick={() => (paused ? run("resumeRecording", "recording") : run("pauseRecording", "paused"))}
          disabled={busy}
          title={paused ? "Resume recording" : "Pause recording"}
          aria-label={paused ? "Resume recording" : "Pause recording"}
          className="w-7 h-7 rounded-full bg-surface-1 border border-line-2 text-ink-2 flex items-center justify-center transition-colors hover:bg-surface-3 hover:text-ink disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
        >
          {busy ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : paused ? <Play aria-hidden="true" className="w-3.5 h-3.5" /> : <Pause aria-hidden="true" className="w-3.5 h-3.5" />}
        </button>
        <button
          type="button"
          onClick={() => run("stopRecording", "idle", "Recording stopped and saved.")}
          disabled={busy}
          title="Stop recording"
          aria-label="Stop recording"
          className="w-7 h-7 rounded-full bg-red-600 text-white flex items-center justify-center transition-colors hover:bg-red-700 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400/50"
        >
          <Square aria-hidden="true" className="w-3 h-3 fill-current" />
        </button>
      </div>
    </div>
  );
}
