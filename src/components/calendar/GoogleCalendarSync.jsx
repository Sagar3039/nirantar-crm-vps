import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Calendar, Check, Loader2, Link2, RefreshCw, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import {
  connectGoogleCalendar,
  disconnectGoogleCalendar,
  fetchGoogleCalendarEvents,
  getStoredGoogleCalendarToken
} from "@/lib/googleCalendarService";

/**
 * Google Calendar connection banner for the CRM Calendars page.
 * Provides real OAuth connection, live event synchronization, and token management.
 */
export default function GoogleCalendarSync({ subAccountId, onEvents, onConnectedChange }) {
  const { t } = useTranslation("calendar");
  const [connected, setConnected] = useState(false);
  const [connectedEmail, setConnectedEmail] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [loading, setLoading] = useState(true);
  const [eventCount, setEventCount] = useState(0);

  const syncEvents = async (token, silent = false) => {
    if (!silent) setLoading(true);
    try {
      const events = await fetchGoogleCalendarEvents(token);
      setConnected(true);
      setEventCount(events.length);
      onConnectedChange?.(true);
      onEvents?.(events);
    } catch (err) {
      console.warn("Failed to fetch Google Calendar events:", err);
      if (err.message?.includes("expired")) {
        toast.error(t("google_sync.toasts.expired"));
        setConnected(false);
        onConnectedChange?.(false);
        onEvents?.([]);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const stored = getStoredGoogleCalendarToken();
    if (stored?.token && !stored.isExpired) {
      setConnected(true);
      setConnectedEmail(stored.email || "");
      syncEvents(stored.token, true);
    } else {
      setConnected(false);
      setLoading(false);
      onConnectedChange?.(false);
    }
  }, [subAccountId]);

  const handleConnect = async () => {
    if (connecting) return;
    setConnecting(true);
    try {
      const { accessToken, email } = await connectGoogleCalendar(subAccountId);
      setConnected(true);
      setConnectedEmail(email);
      await syncEvents(accessToken);
    } catch (err) {
      toast.error(err.message || t("google_sync.toasts.connect_failed"));
    } finally {
      setConnecting(false);
    }
  };

  const handleDisconnect = async () => {
    try {
      await disconnectGoogleCalendar(subAccountId);
      setConnected(false);
      setConnectedEmail("");
      setEventCount(0);
      onConnectedChange?.(false);
      onEvents?.([]);
      toast.success(t("google_sync.toasts.disconnected"));
    } catch (err) {
      toast.error(t("google_sync.toasts.disconnect_failed"));
    }
  };

  return (
    <div className="flex items-center justify-between gap-3 bg-surface-1 border border-line rounded-xl px-5 py-3.5">
      <div className="flex items-center gap-3.5 min-w-0">
        <div className="w-10 h-10 rounded-lg bg-surface-3 flex items-center justify-center flex-shrink-0 text-ink-3 border border-line">
          <Calendar aria-hidden="true" className="w-5 h-5" />
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h4 className="text-xs font-semibold text-ink">
              {t("google_sync.title")}
            </h4>
            {connected && (
              <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-500/30">
                <Check aria-hidden="true" className="w-3 h-3" /> {t("google_sync.connected")}
              </span>
            )}
          </div>
          <p className="text-xs text-ink-3 truncate">
            {loading
              ? t("google_sync.checking")
              : connected
              ? t("google_sync.syncing", { count: eventCount, source: connectedEmail || "Google" }) // i18n-ignore
              : t("google_sync.connect_hint")}
          </p>
        </div>
      </div>

      <div className="flex items-center gap-2 flex-shrink-0">
        {connected && (
          <button aria-label={t("google_sync.refresh")}
            type="button"
            onClick={() => {
              const stored = getStoredGoogleCalendarToken();
              if (stored?.token) syncEvents(stored.token);
            }}
            disabled={loading}
            className="p-2 text-ink-3 hover:text-ink hover:bg-surface-3 rounded-xl transition-colors disabled:opacity-50 cursor-pointer"
            title={t("google_sync.refresh")}
          >
            <RefreshCw aria-hidden="true" className={cn("w-4 h-4", loading && "animate-spin")} />
          </button>
        )}

        {connected ? (
          <button
            type="button"
            onClick={handleDisconnect}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold border border-line rounded-xl text-ink-3 hover:text-destructive hover:border-destructive/40 hover:bg-destructive/10 transition-colors cursor-pointer"
          >
            <X aria-hidden="true" className="w-3.5 h-3.5" /> {t("google_sync.disconnect")}
          </button>
        ) : (
          <button
            type="button"
            onClick={handleConnect}
            disabled={connecting || loading}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-primary text-white rounded-lg hover:bg-[#3b76f6] disabled:opacity-60 transition-[background-color,transform] cursor-pointer active:scale-[0.98]"
          >
            {connecting || loading ? (
              <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Link2 aria-hidden="true" className="w-3.5 h-3.5" />
            )}
            <span>{connecting ? t("google_sync.connecting") : t("google_sync.connect")}</span>
          </button>
        )}
      </div>
    </div>
  );
}