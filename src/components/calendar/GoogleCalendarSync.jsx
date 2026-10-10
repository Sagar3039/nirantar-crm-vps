import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Calendar, Check, Loader2, Link2, RefreshCw, X } from "lucide-react";
import { cn } from "@/lib/utils";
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
        toast.error("Google Calendar session expired. Please reconnect.");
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
      toast.error(err.message || "Failed to connect to Google Calendar");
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
      toast.success("Google Calendar disconnected");
    } catch (err) {
      toast.error("Failed to disconnect");
    }
  };

  return (
    <div className="flex items-center justify-between gap-3 bg-card border border-border rounded-2xl px-5 py-3.5 shadow-2xs">
      <div className="flex items-center gap-3.5 min-w-0">
        <div className="w-10 h-10 rounded-xl bg-blue-500/10 flex items-center justify-center flex-shrink-0 text-blue-600 dark:text-blue-400 border border-blue-500/20 shadow-2xs">
          <Calendar className="w-5 h-5" />
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h4 className="text-xs font-bold text-foreground">
              Google Calendar Sync
            </h4>
            {connected && (
              <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-600 bg-emerald-50 dark:bg-emerald-950 dark:text-emerald-400 px-2 py-0.5 rounded-full border border-emerald-200 dark:border-emerald-800">
                <Check className="w-3 h-3" /> Connected
              </span>
            )}
          </div>
          <p className="text-xs text-muted-foreground truncate">
            {loading
              ? "Checking calendar sync..."
              : connected
              ? `Syncing ${eventCount} event${eventCount === 1 ? "" : "s"} from ${connectedEmail || "Google"}`
              : "Connect your Google account to sync meetings and appointments bi-directionally."}
          </p>
        </div>
      </div>

      <div className="flex items-center gap-2 flex-shrink-0">
        {connected && (
          <button
            type="button"
            onClick={() => {
              const stored = getStoredGoogleCalendarToken();
              if (stored?.token) syncEvents(stored.token);
            }}
            disabled={loading}
            className="p-2 text-muted-foreground hover:text-foreground hover:bg-muted rounded-xl transition-colors disabled:opacity-50 cursor-pointer"
            title="Refresh events from Google"
          >
            <RefreshCw className={cn("w-4 h-4", loading && "animate-spin")} />
          </button>
        )}

        {connected ? (
          <button
            type="button"
            onClick={handleDisconnect}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold border border-border rounded-xl text-muted-foreground hover:text-destructive hover:border-destructive/40 hover:bg-destructive/10 transition-colors cursor-pointer"
          >
            <X className="w-3.5 h-3.5" /> Disconnect
          </button>
        ) : (
          <button
            type="button"
            onClick={handleConnect}
            disabled={connecting || loading}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold bg-blue-600 text-white rounded-xl hover:bg-blue-700 disabled:opacity-60 transition-all shadow-xs cursor-pointer active:scale-95"
          >
            {connecting || loading ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Link2 className="w-3.5 h-3.5" />
            )}
            <span>{connecting ? "Connecting..." : "Connect Google Calendar"}</span>
          </button>
        )}
      </div>
    </div>
  );
}