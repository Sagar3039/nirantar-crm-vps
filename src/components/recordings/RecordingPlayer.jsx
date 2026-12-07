import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Play, Pause, Download, Loader2, AlertCircle, RotateCcw, RotateCw, Lock, MicOff } from "lucide-react";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import useRecordingAudio from "@/hooks/useRecordingAudio";
import RequestAccessButton from "@/components/access/RequestAccessButton";
import { fetchRecordingBlob, formatDuration, recordingFileName } from "@/lib/recordingService";
import { classifyRecordingStatus, playerKeyAction, seekValueText, stepSpeed } from "@/lib/recordingPlayback";

const SPEEDS = [1, 1.25, 1.5, 2, 0.75];

// Only one recording plays at a time anywhere in the app: starting one pauses whichever was playing.
let activeAudio = null;
function claimPlayback(el) {
  if (activeAudio && activeAudio !== el) {
    try {
      activeAudio.pause();
    } catch {
      /* element already gone */
    }
  }
  activeAudio = el;
}
function releasePlayback(el) {
  if (activeAudio === el) activeAudio = null;
}

const iconButton =
  "p-1.5 rounded-md text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60";

/** Shown instead of a player to people who may not listen to recordings in this sub-account. */
export function RecordingLockedNotice({ accountId, className }) {
  const { t } = useTranslation("recordings");
  return (
    <div className={cn("flex flex-wrap items-center gap-2 text-[12.5px] text-ink-3", className)}>
      <Lock aria-hidden="true" className="h-3.5 w-3.5 flex-shrink-0 text-ink-4" />
      <span>{t("player.locked")}</span>
      <RequestAccessButton
        accountId={accountId || null}
        kind="role"
        requestKey="recordings"
        label={t("player.locked_request_label")}
        size="sm"
        variant="outline"
      />
    </div>
  );
}

function StatusLine({ tone = "muted", icon: Icon, spin = false, children, className }) {
  return (
    <div
      role="status"
      className={cn(
        "flex items-center gap-2 text-[12.5px]",
        tone === "warn" ? "text-amber-300" : tone === "error" ? "text-red-300" : "text-ink-3",
        className
      )}
    >
      <Icon aria-hidden="true" className={cn("w-3.5 h-3.5 flex-shrink-0", spin && "animate-spin motion-reduce:animate-none")} />
      {children}
    </div>
  );
}

/**
 * Audio player for one recording. Audio only ever comes from the authenticated proxy, by recording SID - never
 * from a URL stored on the document. It is fetched once the user asks to play (or download), so a long list
 * doesn't download every call up front. `compact` is the small variant used inside the dialer popup.
 */
export default function RecordingPlayer({ recording, accountId = null, compact = false, autoLoad = false, className }) {
  const { t } = useTranslation("recordings");
  const recordingSid = recording?.recording_sid || recording?.last_recording_sid || recording?.id || null;
  // The sub-account of the recording (conversations, contact timeline, dialer): its signed audio link is asked there.
  const ownerAccountId = accountId || recording?.sub_account_id || null;
  const [wanted, setWanted] = useState(autoLoad);
  const { url, loading, error: loadError, retry } = useRecordingAudio(wanted ? recordingSid : null, ownerAccountId);
  const audioRef = useRef(null);
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(Number(recording?.duration_seconds) || 0);
  const [speed, setSpeed] = useState(1);
  const [pendingPlay, setPendingPlay] = useState(false);
  const [mediaError, setMediaError] = useState(null);
  const [playHint, setPlayHint] = useState(null); // autoplay was blocked: ask for one more press
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState(null);
  const hintId = useId();

  // reset when the user switches to a different recording
  useEffect(() => {
    setWanted(autoLoad);
    setPlaying(false);
    setCurrent(0);
    setSpeed(1);
    setPendingPlay(autoLoad);
    setMediaError(null);
    setPlayHint(null);
    setDownloadError(null);
    setDuration(Number(recording?.duration_seconds) || 0);
  }, [recordingSid]);

  // stop owning the app-wide "now playing" slot when this player goes away
  useEffect(() => {
    const el = audioRef.current;
    return () => releasePlayback(el);
  }, [url]);

  const startPlayback = useCallback((el) => {
    if (!el) return;
    setPlayHint(null);
    claimPlayback(el);
    const p = el.play();
    if (p && typeof p.catch === "function") {
      p.catch((err) => {
        if (err?.name === "AbortError") return; // a pause() interrupted it - not a failure
        if (err?.name === "NotAllowedError") {
          setPlayHint(t("player.press_again"));
          return;
        }
        console.warn("Recording playback failed:", err);
        setMediaError(err?.name === "NotSupportedError" ? t("player.not_supported") : t("player.start_failed"));
      });
    }
  }, [t]);

  // start playing as soon as the audio has loaded after the first press of Play
  useEffect(() => {
    if (url && pendingPlay && audioRef.current) {
      startPlayback(audioRef.current);
      setPendingPlay(false);
    }
  }, [url, pendingPlay, startPlayback]);

  const kind = classifyRecordingStatus(recording);
  const error = loadError || mediaError;

  const togglePlay = () => {
    if (!wanted) {
      setWanted(true);
      setPendingPlay(true);
      return;
    }
    const el = audioRef.current;
    if (!el) {
      if (error) handleRetry();
      return;
    }
    if (el.paused) startPlayback(el);
    else el.pause();
  };

  const seekBy = (delta) => {
    const el = audioRef.current;
    if (!el) return;
    el.currentTime = Math.min(Math.max(0, el.currentTime + delta), el.duration || Infinity);
  };

  const applySpeed = (next) => {
    setSpeed(next);
    if (audioRef.current) audioRef.current.playbackRate = next;
  };
  const cycleSpeed = () => applySpeed(SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]);

  function handleRetry() {
    setMediaError(null);
    setPlayHint(null);
    setPendingPlay(true);
    if (!wanted) setWanted(true);
    else retry();
  }

  const onKeyDown = (e) => {
    const action = playerKeyAction({
      key: e.key,
      shiftKey: e.shiftKey,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      altKey: e.altKey,
      targetTag: e.target?.tagName,
    });
    if (!action) return;
    e.preventDefault();
    if (action.type === "toggle") togglePlay();
    else if (action.type === "seek") seekBy(action.delta);
    else if (action.type === "speed") applySpeed(stepSpeed(speed, action.direction));
  };

  const download = async () => {
    if (!recordingSid || downloading) return;
    setDownloading(true);
    setDownloadError(null);
    try {
      // Server-side audited download (not the cached playback copy).
      const data = await fetchRecordingBlob(recordingSid, { download: true, accountId: ownerAccountId });
      const href = URL.createObjectURL(data);
      const a = document.createElement("a");
      a.href = href;
      a.download = recordingFileName(recording);
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(href), 2000);
    } catch (err) {
      console.warn("Recording download failed:", err);
      setDownloadError(err?.message || t("player.download_failed"));
    } finally {
      setDownloading(false);
    }
  };

  if (kind === "recording" || kind === "processing") {
    return (
      <StatusLine tone="warn" icon={Loader2} spin className={className}>
        {kind === "recording" ? t("player.in_progress") : t("player.processing")}
      </StatusLine>
    );
  }
  if (kind === "failed") {
    return (
      <StatusLine tone="error" icon={AlertCircle} className={className}>
        {t("player.failed")}
      </StatusLine>
    );
  }
  if (!recordingSid) {
    return (
      <StatusLine icon={MicOff} className={className}>
        {t("player.none")}
      </StatusLine>
    );
  }

  const max = duration || 0;
  const shownError = error || downloadError;

  return (
    <div
      role="group"
      aria-label={t("player.group_label")}
      aria-describedby={hintId}
      onKeyDown={onKeyDown}
      className={cn("w-full", className)}
    >
      <p id={hintId} className="sr-only">
        {t("player.shortcuts")}
      </p>
      {url && (
        <audio
          ref={audioRef}
          src={url}
          preload="metadata"
          onPlay={(e) => {
            claimPlayback(e.currentTarget);
            setPlaying(true);
            setPlayHint(null);
          }}
          onPause={(e) => {
            releasePlayback(e.currentTarget);
            setPlaying(false);
          }}
          onEnded={(e) => {
            releasePlayback(e.currentTarget);
            setPlaying(false);
          }}
          onError={() => {
            setPlaying(false);
            setMediaError(t("player.play_failed"));
          }}
          onTimeUpdate={(e) => setCurrent(e.currentTarget.currentTime)}
          onLoadedMetadata={(e) => {
            const d = e.currentTarget.duration;
            if (Number.isFinite(d) && d > 0) setDuration(d);
            e.currentTarget.playbackRate = speed;
          }}
        />
      )}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={togglePlay}
          disabled={loading}
          aria-label={loading ? t("player.loading") : playing ? t("player.pause") : t("player.play")}
          className={cn(
            "flex-shrink-0 rounded-full bg-primary hover:bg-[#3b76f6] disabled:opacity-60 text-white flex items-center justify-center transition-[background-color,transform] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas",
            compact ? "w-7 h-7" : "w-9 h-9"
          )}
        >
          {loading ? (
            <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin motion-reduce:animate-none" />
          ) : playing ? (
            <Pause aria-hidden="true" className="w-4 h-4" />
          ) : (
            <Play aria-hidden="true" className="w-4 h-4 ml-0.5" />
          )}
        </button>

        <div className="flex-1 min-w-0">
          <input
            type="range"
            min={0}
            max={max || 1}
            step={0.1}
            value={Math.min(current, max || 1)}
            disabled={!url}
            aria-label={t("player.seek")}
            aria-valuetext={seekValueText(current, max)}
            onChange={(e) => {
              const time = Number(e.target.value);
              setCurrent(time);
              if (audioRef.current) audioRef.current.currentTime = time;
            }}
            className="w-full h-1.5 accent-[#2563eb] cursor-pointer disabled:cursor-default rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
          />
          <div className="flex justify-between text-[11px] text-ink-3 tabular-nums mt-0.5">
            <span>{formatDuration(current)}</span>
            <span>{formatDuration(max)}</span>
          </div>
        </div>

        <div className="flex items-center gap-0.5 flex-shrink-0">
          {!compact && (
            <>
              <button aria-label={t("player.back")} type="button" onClick={() => seekBy(-10)} disabled={!url} title={t("player.back_title")} className={iconButton}>
                <RotateCcw aria-hidden="true" className="w-4 h-4" />
              </button>
              <button aria-label={t("player.forward")} type="button" onClick={() => seekBy(10)} disabled={!url} title={t("player.forward_title")} className={iconButton}>
                <RotateCw aria-hidden="true" className="w-4 h-4" />
              </button>
            </>
          )}
          <button
            type="button"
            onClick={cycleSpeed}
            disabled={!url}
            title={t("player.speed")}
            aria-label={t("player.speed_aria", { speed })}
            className={cn(iconButton, "px-1.5 py-1 text-[12px] font-medium tabular-nums", compact ? "min-w-[34px]" : "min-w-[38px]")}
          >
            {speed}×
          </button>
          <button
            type="button"
            onClick={download}
            disabled={downloading}
            aria-busy={downloading || undefined}
            title={t("player.download_title")}
            aria-label={downloading ? t("player.downloading") : t("player.download")}
            className={iconButton}
          >
            {downloading ? (
              <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin motion-reduce:animate-none" />
            ) : (
              <Download aria-hidden="true" className="w-4 h-4" />
            )}
          </button>
        </div>
      </div>
      {playHint && !shownError && (
        <p role="status" className="mt-1.5 text-[11.5px] text-ink-3">
          {playHint}
        </p>
      )}
      {shownError && (
        <div role="alert" className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-red-400">
          <span className="flex items-center gap-1.5">
            <AlertCircle aria-hidden="true" className="w-3 h-3 flex-shrink-0" /> {shownError}
          </span>
          <button
            type="button"
            onClick={() => (error ? handleRetry() : download())}
            className="rounded px-1.5 py-0.5 font-medium text-ink-2 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
          >
            {t("common:actions.retry")}
          </button>
        </div>
      )}
    </div>
  );
}
