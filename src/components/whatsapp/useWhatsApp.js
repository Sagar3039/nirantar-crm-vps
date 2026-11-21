import { useCallback, useEffect, useState } from "react";
import { whatsappCall } from "@/lib/whatsappApi";

/**
 * The sub-account's WhatsApp provider / connection (`whatsapp` callable, op "status"), shared by every component on
 * the page and refreshed when `reload()` is called. { loading, status, error, reload }
 */
const cache = new Map(); // accountId -> Promise<status>

export function useWhatsAppStatus(accountId) {
  const [state, setState] = useState({ loading: Boolean(accountId), status: null, error: null });
  const load = useCallback((fresh = false) => {
    if (!accountId) return Promise.resolve(null);
    if (fresh || !cache.has(accountId)) {
      const p = whatsappCall("status", { accountId });
      cache.set(accountId, p);
      p.catch(() => cache.delete(accountId));
    }
    return cache.get(accountId);
  }, [accountId]);

  useEffect(() => {
    let alive = true;
    if (!accountId) return undefined;
    setState((s) => ({ ...s, loading: true }));
    load().then(
      (status) => alive && setState({ loading: false, status, error: null }),
      (err) => alive && setState({ loading: false, status: null, error: err?.message || "Couldn't load the WhatsApp settings." })
    );
    return () => { alive = false; };
  }, [accountId, load]);

  const reload = useCallback(async () => {
    try {
      const status = await load(true);
      setState({ loading: false, status, error: null });
      return status;
    } catch (err) {
      setState({ loading: false, status: null, error: err?.message || "Couldn't load the WhatsApp settings." });
      return null;
    }
  }, [load]);

  return { ...state, reload };
}

/** The sub-account's WhatsApp templates (op "templates"), loaded when `enabled`. { loading, templates, error, reload } */
export function useWhatsAppTemplates(accountId, enabled = true) {
  const [state, setState] = useState({ loading: Boolean(accountId && enabled), templates: [], syncedAt: null, error: null });
  const reload = useCallback(async () => {
    if (!accountId || !enabled) return;
    setState((s) => ({ ...s, loading: true }));
    try {
      const res = await whatsappCall("templates", { accountId });
      setState({ loading: false, templates: res?.templates || [], syncedAt: res?.synced_at || null, error: null });
    } catch (err) {
      setState({ loading: false, templates: [], syncedAt: null, error: err?.message || "Couldn't load the WhatsApp templates." });
    }
  }, [accountId, enabled]);
  useEffect(() => { reload(); }, [reload]);
  return { ...state, reload };
}
