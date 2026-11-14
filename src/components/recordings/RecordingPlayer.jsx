import { useEffect, useRef, useState } from "react";
import { Play, Pause, Download, Loader2, AlertCircle, RotateCcw, RotateCw } from "lucide-react";
import { cn } from "@/lib/utils";
import useRecordingAudio from "@/hooks/useRecordingAudio";
import { fetchRecordingBlob, formatDuration, recordingFileName } from "@/lib/recordingService";

const SPEEDS = [1, 1.25, 1.5, 2, 0.75];

/**
 * Audio player for one recording. Audio is only fetched once the user asks to
 * play (or download) so a long list doesn't download every call up front.
 * `compact` is the small variant used inside the dialer popup.
 */
export default function RecordingPlayer({ recording, compact = false, autoLoad = false, className }) {
  const recordingSid = recording?.recording_sid || recording?.last_recording_sid || recording?.id;
  const directAudioUrl = recording?.recording_url || recording?.media_url || recording?.audio_url || null;
  const [wanted, setWanted] = useState(autoLoad);
  const { url: proxyUrl, blob, loading, error: proxyError } = useRecordingAudio(wanted && !directAudioUrl ? recordingSid : null);
  const url = directAudioUrl || proxyUrl;
  const error = directAudioUrl ? null : proxyError;
  const audioRef = useRef(null);
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(Number(recording?.duration_seconds) || 0);
  const [speed, setSpeed] = useState(1);
  const [pendingPlay, setPendingPlay] = useState(false);

  // reset when the user switches to a different recording
  useEffect(() => {
    setWanted(autoLoad);
    setPlaying(false);
    setCurrent(0);
    setSpeed(1);
    setPendingPlay(autoLoad);
    setDuration(Number(recording?.duration_seconds) || 0);
  }, [recording?.id, recording?.recording_sid]);

  // start playing as soon as the audio has loaded after the first press of Play
  useEffect(() => {
    if (url && pendingPlay && audioRef.current) {
      audioRef.current.play().catch(() => {});
      setPendingPlay(false);
    }
  }, [url, pendingPlay]);

  const ready = recording.status === "completed" || recording.status === undefined;
  const processing = !ready && recording.status !== "failed";

  const togglePlay = () => {
    if (!wanted) {
      setWanted(true);
      setPendingPlay(true);
      return;
    }
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) el.play().catch(() => {});
    else el.pause();
  };

  const seekBy = (delta) => {
    const el = audioRef.current;
    if (!el) return;
    el.currentTime = Math.min(Math.max(0, el.currentTime + delta), el.duration || Infinity);
  };

  const cycleSpeed = () => {
    const next = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length];
    setSpeed(next);
    if (audioRef.current) audioRef.current.playbackRate = next;
  };

  const download = async () => {
    if (directAudioUrl) {
      const a = document.createElement("a");
      a.href = directAudioUrl;
      a.download = recordingFileName(recording);
      a.target = "_blank";
      document.body.appendChild(a);
      a.click();
      a.remove();
      return;
    }
    let data = blob;
    if (!data) {
      // make sure we have the bytes (also caches them for playback)
      try {
        data = await fetchRecordingBlob(recordingSid || recording.id);
      } catch {
        setWanted(true); // surfaces the real error message through the hook
        return;
      }
    }
    const href = URL.createObjectURL(data);
    const a = document.createElement("a");
    a.href = href;
    a.download = recordingFileName(recording);
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 2000);
  };

  if (processing) {
    return (
      <div className={cn("flex items-center gap-2 text-[12.5px] text-amber-300", className)}>
        <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" />
        {recording.status === "in-progress" || recording.status === "paused"
          ? "Recording in progress…"
          : "Processing audio…"}
      </div>
    );
  }
  if (recording.status === "failed") {
    return (
      <div className={cn("flex items-center gap-2 text-[12.5px] text-red-300", className)}>
        <AlertCircle aria-hidden="true" className="w-3.5 h-3.5" /> This recording failed and has no audio.
      </div>
    );
  }

  const max = duration || 0;

  return (
    <div className={cn("w-full", className)}>
      {url && (
        <audio
          ref={audioRef}
          src={url}
          preload="metadata"
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)}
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
          aria-label={playing ? "Pause" : "Play"}
          className={cn(
            "flex-shrink-0 rounded-full bg-primary hover:bg-[#3b76f6] disabled:opacity-60 text-white flex items-center justify-center transition-[background-color,transform] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas",
            compact ? "w-7 h-7" : "w-9 h-9"
          )}
        >
          {loading ? (
            <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" />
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
            aria-label="Seek"
            onChange={(e) => {
              const t = Number(e.target.value);
              setCurrent(t);
              if (audioRef.current) audioRef.current.currentTime = t;
            }}
            className="w-full h-1.5 accent-[#2563eb] cursor-pointer disabled:cursor-default"
          />
          <div className="flex justify-between text-[11px] text-ink-3 tabular-nums mt-0.5">
            <span>{formatDuration(current)}</span>
            <span>{formatDuration(max)}</span>
          </div>
        </div>

        {!compact && (
          <div className="hidden sm:flex items-center gap-0.5 flex-shrink-0">
            <button aria-label="Back 10s" type="button" onClick={() => seekBy(-10)} disabled={!url} title="Back 10s" className="p-1.5 rounded-md text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink disabled:opacity-40">
              <RotateCcw aria-hidden="true" className="w-4 h-4" />
            </button>
            <button aria-label="Forward 10s" type="button" onClick={() => seekBy(10)} disabled={!url} title="Forward 10s" className="p-1.5 rounded-md text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink disabled:opacity-40">
              <RotateCw aria-hidden="true" className="w-4 h-4" />
            </button>
            <button type="button" onClick={cycleSpeed} disabled={!url} title="Playback speed" aria-label={`Playback speed ${speed}x`} className="px-1.5 py-1 rounded-md text-[12px] font-medium tabular-nums text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink disabled:opacity-40 min-w-[38px]">
              {speed}×
            </button>
          </div>
        )}

        <button type="button" onClick={download} title="Download MP3" aria-label="Download recording" className="p-1.5 rounded-md text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink flex-shrink-0">
          <Download aria-hidden="true" className="w-4 h-4" />
        </button>
      </div>
      {error && (
        <p className="mt-1.5 flex items-center gap-1.5 text-[11px] text-red-400">
          <AlertCircle aria-hidden="true" className="w-3 h-3 flex-shrink-0" /> {error}
        </p>
      )}
    </div>
  );
}
