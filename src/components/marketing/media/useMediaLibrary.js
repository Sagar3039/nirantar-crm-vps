import { useCallback, useEffect, useState } from "react";
import { mediaStatus } from "./mediaApi";
import { pgWatchMedia } from "@/lib/marketingApi";

const OFF = (missing = []) => ({ configured: false, missing, connected: false });

/**
 * The sub-account's library, live: every MediaFile and MediaFolder (teammates' changes and server imports appear on
 * their own), plus what the server has set up (stock, AI, Google Drive, Canva) and the plan's storage limit.
 */
export function useMediaLibrary(accountId, { enabled = true } = {}) {
  const [files, setFiles] = useState([]);
  const [folders, setFolders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [status, setStatus] = useState(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!enabled || !accountId) return undefined;
    setLoading(true);
    setError("");
    // the library is read from the API and again on every media change (live stream)
    return pgWatchMedia(
      accountId,
      (lib) => { setFiles(lib.files); setFolders(lib.folders); setLoading(false); },
      (err) => { setError(err?.code === "permission-denied" ? "You don't have access to this account's Media Storage." : err?.message || "Could not load media."); setLoading(false); }
    );
  }, [accountId, enabled, nonce]);

  const refreshStatus = useCallback(async () => {
    if (!accountId) return null;
    try {
      const s = await mediaStatus(accountId);
      const next = { limitBytes: null, stock: OFF(), ai: OFF(), drive: OFF(), canva: OFF(), ...(s || {}) };
      setStatus(next);
      return next;
    } catch (err) {
      // The server is not reachable (not deployed yet, offline): everything outside the library fails closed.
      const why = err?.message || "Media services are not reachable.";
      const next = { error: why, limitBytes: null, stock: OFF(), ai: OFF(), drive: OFF(), canva: OFF() };
      setStatus(next);
      return next;
    }
  }, [accountId]);

  useEffect(() => {
    if (enabled && accountId) refreshStatus();
  }, [enabled, accountId, refreshStatus]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);

  return { files, folders, loading, error, status, refreshStatus, reload, setFiles, setFolders };
}
