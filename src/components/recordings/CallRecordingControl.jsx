import { useCallback, useEffect, useRef, useState } from "react";
import { Circle, Pause, Play, Square, Loader2, AlertCircle } from "lucide-react";
import { toast } from "sonner";
import { useTranslation } from "@/i18n/react";
import { cn } from "@/lib/utils";
import { useAuth } from "@/lib/AuthContext";
import { getScopedUser } from "@/lib/permissions";
import LockedButton from "@/components/access/LockedButton";
import { canControlRecording, controlRecording, formatDuration } from "@/lib/recordingService";
import { elapsedSince, recordingErrorMessage, recordingStartFrom } from "@/lib/recordingPlayback";

/**
 * Record / Pause / Stop controls shown during a live call (the dialer and the inbound-call panel).
 *
 * Twilio records the call on its side (both parties, separate channels), so
 * this works regardless of the browser. State is read from Twilio when the
 * call connects, so a call that is already being recorded automatically shows
 * as recording and can be paused or stopped here as well.
 *
 * props:
 *   accountId      - sub-account the call belongs to
 *   callRef        - ref to the Twilio Call (its parameters.CallSid is used), or pass `callSid` directly
 *   connected      - true once the call is bridged
 *   onStateChange  - called with "recording" | "paused" whenever a recording is running on the call
 *   className      - wrapper classes (defaults to the dialer's padding)
 */
export default function CallRecordingControl({ accountId, callRef, callSid: callSidProp, connected, onStateChange, className = "px-4 pb-3" }) {
  const { t } = useTranslation("recordings");
  const { user } = useAuth();
  // The sub-account's own role/permissions decide, like everywhere else inside a sub-account.
  const allowed = canControlRecording(getScopedUser(user, accountId));
  const [state, setState] = useState("idle"); // idle | recording | paused
  const [busy, setBusy] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [problem, setProblem] = useState(null); // last refusal from the server, shown inline
  const stateRef = useRef("idle");
  const syncedRef = useRef(false);
  // Latest callback in a ref: parents often pass an inline arrow, and a new identity must not restart (and so cancel)
  // the one-shot recording-state sync below.
  const onStateChangeRef = useRef(onStateChange);
  useEffect(() => {
    onStateChangeRef.current = onStateChange;
  }, [onStateChange]);

  const apply = useCallback((next) => {
    stateRef.current = next;
    setState(next);
    if (next !== "idle") onStateChangeRef.current?.(next);
  }, []);

  const getCallSid = useCallback(
    () => callSidProp || callRef?.current?.parameters?.CallSid || null,
    [callSidProp, callRef]
  );

  // Pick up a recording that is already running (automatic recording policy).
  useEffect(() => {
    if (!allowed || !connected || !accountId || syncedRef.current) return undefined;
    let cancelled = false;
    const sync = async () => {
      const callSid = getCallSid();
      if (!callSid) return;
      try {
        const res = await controlRecording("getRecordingState", accountId, callSid);
        if (!cancelled && res.state && res.state !== "idle" && stateRef.current === "idle") {
          // count from when the server says the recording began (0 if it didn't say)
          setElapsed(elapsedSince(recordingStartFrom(res)));
          apply(res.state);
        }
      } catch (err) {
        console.warn("Could not read recording state:", err?.message);
      }
    };
    syncedRef.current = true;
    let retryFinished = false;
    sync();
    // an auto-recording can begin a moment after the call is bridged
    const retry = setTimeout(() => {
      sync().finally(() => {
        retryFinished = true;
      });
    }, 4000);
    return () => {
      cancelled = true;
      clearTimeout(retry);
      // Stopped before both checks finished (an input changed mid-call): let the next run check again.
      if (!retryFinished) syncedRef.current = false;
    };
  }, [allowed, connected, accountId, apply, getCallSid]); // apply is stable (callback kept in a ref)

  // elapsed recording time (counts only while actively recording)
  useEffect(() => {
    if (state !== "recording") return undefined;
    const timer = setInterval(() => setElapsed((s) => s + 1), 1000);
    return () => clearInterval(timer);
  }, [state]);

  const run = async (action, successState, successMessage) => {
    const callSid = getCallSid();
    if (!callSid) {
      toast.error(t("control.call_not_ready"));
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      const res = await controlRecording(action, accountId, callSid);
      const next = res.state || successState;
      if (action === "startRecording") setElapsed(res.alreadyRecording ? elapsedSince(recordingStartFrom(res)) : 0);
      apply(next);
      if (action === "startRecording" && res.alreadyRecording) toast.info(t("control.already_recording"));
      else if (successMessage) toast.success(successMessage);
    } catch (err) {
      console.error(`${action} failed:`, err);
      // e.g. the recording notice didn't play (consent), or only an admin may stop a policy recording
      const message = recordingErrorMessage(err);
      setProblem(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  };

  if (!allowed) {
    return (
      <div className={className}>
        <LockedButton
          icon={Circle}
          label={t("control.locked_label")}
          requestKey="conversations:make_calls"
          accountId={accountId}
          size="sm"
          className="w-full"
        >
          {t("control.record_call")}
        </LockedButton>
      </div>
    );
  }

  const active = state !== "idle";
  const problemLine = problem && (
    <p role="alert" className="mt-1.5 flex items-start gap-1.5 text-[11.5px] leading-4 text-red-300">
      <AlertCircle aria-hidden="true" className="mt-px h-3 w-3 flex-shrink-0" />
      {problem}
    </p>
  );

  if (!active) {
    return (
      <div className={className}>
        <button
          type="button"
          onClick={() =>
            run("startRecording", "recording", t("control.started"))
          }
          disabled={!connected || busy}
          title={connected ? t("control.record_this_call") : t("control.available_when_connected")}
          className="w-full flex items-center justify-center gap-2 h-8 rounded-lg border border-red-500/30 bg-red-500/10 hover:bg-red-500/20 disabled:opacity-50 disabled:cursor-not-allowed text-red-300 text-[12.5px] font-medium transition-[background-color,transform] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400/50"
        >
          {busy ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin motion-reduce:animate-none" /> : <Circle aria-hidden="true" className="w-3.5 h-3.5 fill-current" />}
          {t("control.record_call")}
        </button>
        {problemLine}
      </div>
    );
  }

  const paused = state === "paused";
  return (
    <div className={className}>
      <div className={cn("flex items-center gap-2 rounded-lg border px-3 py-2", paused ? "border-amber-500/30 bg-amber-500/10" : "border-red-500/30 bg-red-500/10")}>
        <span aria-hidden="true" className={cn("w-2 h-2 rounded-full flex-shrink-0", paused ? "bg-amber-500" : "bg-red-600 animate-pulse motion-reduce:animate-none")} />
        <div className="flex-1 min-w-0">
          <p className={cn("text-[12px] font-medium leading-tight", paused ? "text-amber-300" : "text-red-300")}>
            {paused ? t("control.state_paused") : t("control.state_recording")}
          </p>
          <p className="text-[11.5px] tabular-nums text-ink-3">{formatDuration(elapsed)}</p>
        </div>
        <button
          type="button"
          onClick={() => (paused ? run("resumeRecording", "recording") : run("pauseRecording", "paused"))}
          disabled={busy}
          title={paused ? t("control.resume") : t("control.pause")}
          aria-label={paused ? t("control.resume") : t("control.pause")}
          className="w-7 h-7 rounded-full bg-surface-1 border border-line-2 text-ink-2 flex items-center justify-center transition-colors hover:bg-surface-3 hover:text-ink disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
        >
          {busy ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin motion-reduce:animate-none" /> : paused ? <Play aria-hidden="true" className="w-3.5 h-3.5" /> : <Pause aria-hidden="true" className="w-3.5 h-3.5" />}
        </button>
        <button
          type="button"
          onClick={() => run("stopRecording", "idle", t("control.stopped"))}
          disabled={busy}
          title={t("control.stop")}
          aria-label={t("control.stop")}
          className="w-7 h-7 rounded-full bg-red-600 text-white flex items-center justify-center transition-colors hover:bg-red-700 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400/50"
        >
          <Square aria-hidden="true" className="w-3 h-3 fill-current" />
        </button>
      </div>
      {problemLine}
    </div>
  );
}
