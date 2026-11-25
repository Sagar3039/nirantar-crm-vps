import { useEffect, useState } from "react";
import { getEmailStatus } from "@/lib/emailService";
import { workspaceSender } from "@/lib/workspaceEmail";

const CACHE_MS = 60 * 1000;
const cache = new Map(); // accountId -> { at, value }

/**
 * Who the workspace's own email goes out as ({ address, problem }), for composers that send without a connected Gmail /
 * Outlook mailbox. null while loading or when it could not be read. Remembered for a minute per workspace.
 */
export function useWorkspaceEmail(accountId, { enabled = true } = {}) {
  const [loaded, setLoaded] = useState({ accountId: null, value: null });

  useEffect(() => {
    if (!enabled || !accountId) return undefined;
    const hit = cache.get(accountId);
    if (hit && Date.now() - hit.at < CACHE_MS) {
      setLoaded({ accountId, value: hit.value });
      return undefined;
    }
    let alive = true;
    getEmailStatus(accountId)
      .then((status) => {
        const value = workspaceSender(status);
        cache.set(accountId, { at: Date.now(), value });
        if (alive) setLoaded({ accountId, value });
      })
      .catch((err) => console.warn("Could not load the workspace email sender:", err?.message || err));
    return () => { alive = false; };
  }, [accountId, enabled]);

  return loaded.accountId === accountId ? loaded.value : null;
}

export default useWorkspaceEmail;
