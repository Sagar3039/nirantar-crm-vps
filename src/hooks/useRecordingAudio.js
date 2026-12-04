import { useCallback, useEffect, useState } from "react";
import { fetchRecordingBlob } from "@/lib/recordingService";

/**
 * Loads a recording's audio (through the authenticated proxy, by recording SID only) and exposes it as an object
 * URL an <audio> element can play. Cleans up after itself. `retry()` fetches again after an error. `accountId`: the
 * sub-account the recording belongs to (the conversation / contact it is shown in); without it the audio link is only
 * known for recordings listed on the Recordings page first.
 */
export default function useRecordingAudio(recordingSid, accountId = null) {
  const [state, setState] = useState({ url: null, blob: null, loading: false, error: null });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    if (!recordingSid) {
      setState({ url: null, blob: null, loading: false, error: null });
      return undefined;
    }
    let cancelled = false;
    let objectUrl = null;
    const controller = new AbortController();
    setState({ url: null, blob: null, loading: true, error: null });

    fetchRecordingBlob(recordingSid, { signal: controller.signal, accountId })
      .then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setState({ url: objectUrl, blob, loading: false, error: null });
      })
      .catch((err) => {
        if (cancelled || err?.name === "AbortError") return;
        setState({ url: null, blob: null, loading: false, error: err?.message || "Could not load the recording." });
      });

    return () => {
      cancelled = true;
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [recordingSid, accountId, attempt]);

  return { ...state, retry };
}
