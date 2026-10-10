import { useCallback, useEffect, useMemo, useState } from "react";
import { listMailboxConnections } from "@/lib/mailboxService";

/**
 * Loads the signed-in user's synchronized mailboxes and tracks which one is
 * selected as the sending account in a composer. The selection defaults to
 * the user's default mailbox (set on the profile page), else the first
 * connected one. `selectedProvider === null` means no mailbox is connected
 * and the workspace SendGrid sender is used.
 */
export function useConnectedMailboxes({ enabled = true } = {}) {
  const [loading, setLoading] = useState(enabled);
  const [connections, setConnections] = useState([]);
  const [configured, setConfigured] = useState({ google: false, microsoft: false });
  const [error, setError] = useState(null);
  const [selectedProvider, setSelectedProvider] = useState(null);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await listMailboxConnections();
      setConnections(Array.isArray(data?.connections) ? data.connections : []);
      setConfigured(data?.configured || { google: false, microsoft: false });
    } catch (err) {
      console.warn("Could not load synchronized mailboxes:", err);
      setError(err?.message || "Could not load synchronized mailboxes");
      setConnections([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (enabled) reload();
  }, [enabled, reload]);

  // Keep the selection valid whenever the list changes.
  useEffect(() => {
    if (!connections.length) {
      setSelectedProvider(null);
      return;
    }
    setSelectedProvider((current) => {
      if (current && connections.some((c) => c.provider === current)) return current;
      return (connections.find((c) => c.is_default) || connections[0]).provider;
    });
  }, [connections]);

  const selectedMailbox = useMemo(
    () => connections.find((c) => c.provider === selectedProvider) || null,
    [connections, selectedProvider]
  );

  return {
    loading,
    error,
    connections,
    configured,
    selectedProvider,
    setSelectedProvider,
    selectedMailbox,
    reload,
  };
}

export default useConnectedMailboxes;
