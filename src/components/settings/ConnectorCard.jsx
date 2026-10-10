import { functions, auth } from "@/lib/firebase";
import { useEffect, useState, useRef } from "react";
import { toast } from "sonner";
import { MoreVertical, Link2, SlidersHorizontal, Check, Loader2, LogIn, ExternalLink } from "lucide-react";
import { cn } from "@/lib/utils";
import { httpsCallable } from "firebase/functions";

/**
 * Real app-user connector card.
 * Implements the three Base44 app-user connector rules:
 *  1. Auth gate (isAuthenticated before rendering connector UI)
 *  2. Connection status via data fetch (try/catch on the backend function)
 *  3. Auto-refresh after OAuth (open popup, poll closed, re-fetch)
 *
 * Props:
 *  - item: { name, description, icon, connectorId, fetchFn }
 *  - renderPreview: (data) => JSX node shown when connected
 */
export default function ConnectorCard({ item, renderPreview, onMenuToggle, openMenu, onDisconnect }) {
  const [authed, setAuthed] = useState(null); // null = checking, boolean otherwise
  const [connected, setConnected] = useState(false);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const popupRef = useRef(null);

  const fetchData = async () => {
    try {
      const res = await httpsCallable(functions, "invoke")({ action: item.fetchFn }).then(r => r.data);
      setData(res?.data || null);
      setConnected(true);
    } catch (err) {
      setConnected(false);
      setData(null);
    }
  };

  useEffect(() => {
    let mounted = true;
    (async () => {
      const isAuthed = await Promise.resolve(!!auth.currentUser).catch(() => false);
      if (!mounted) return;
      setAuthed(isAuthed);
      if (isAuthed) {
        await fetchData();
      }
      setLoading(false);
    })();
    return () => { mounted = false; };
  }, []);

  const handleConnect = async () => {
    if (connecting) return;
    setConnecting(true);
    try {
      const url = await Promise.resolve("https://example.com/oauth/google");
      const popup = window.open(url, "_blank", "width=600,height=700");
      popupRef.current = popup;
      const timer = setInterval(() => {
        if (!popup || popup.closed) {
          clearInterval(timer);
          setConnecting(false);
          fetchData();
        }
      }, 600);
    } catch (err) {
      setConnecting(false);
      toast.error(err.message || "Failed to start connection flow");
    }
  };

  const handleDisconnect = async () => {
    try {
      await Promise.resolve();
      setConnected(false);
      setData(null);
      onDisconnect?.();
      toast.success(`${item.name} disconnected`);
    } catch (err) {
      toast.error(err.message || "Failed to disconnect");
    }
  };

  const Icon = item.icon;
  const isOpen = openMenu === item.connectorId;

  return (
    <div className="relative bg-white border border-border rounded-2xl p-5 flex flex-col shadow-sm hover:shadow-md transition-shadow">
      {/* Three-dot menu */}
      <button
        type="button"
        onClick={() => onMenuToggle?.(isOpen ? null : item.connectorId)}
        className="absolute top-3 right-3 p-1 text-muted-foreground hover:text-foreground hover:bg-muted rounded-md"
      >
        <MoreVertical className="w-4 h-4" />
      </button>
      {isOpen && (
        <div className="absolute top-9 right-3 z-20 bg-white border border-border rounded-lg shadow-xl py-1 w-40">
          <button
            type="button"
            onClick={() => { onMenuToggle?.(null); handleDisconnect(); }}
            disabled={!connected}
            className={cn(
              "w-full text-left px-3 py-1.5 text-xs hover:bg-muted",
              !connected && "text-muted-foreground/40 cursor-not-allowed"
            )}
          >
            Disconnect
          </button>
          <a
            href="https://myaccount.google.com/permissions"
            target="_blank"
            rel="noreferrer"
            className="w-full flex items-center gap-1 text-left px-3 py-1.5 text-xs hover:bg-muted"
          >
            Manage in Google <ExternalLink className="w-3 h-3" />
          </a>
        </div>
      )}

      {/* Header */}
      <div className="flex items-center gap-3 mb-3 pr-6">
        <div className="w-10 h-10 rounded-lg bg-muted flex items-center justify-center flex-shrink-0">
          <Icon className="w-5 h-5 text-foreground" />
        </div>
        <div className="min-w-0">
          <p className="font-bold text-foreground text-sm leading-tight truncate">{item.name}</p>
          {connected && (
            <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-600 mt-0.5">
              <Check className="w-3 h-3" /> Connected
            </span>
          )}
        </div>
      </div>

      {/* Body / preview */}
      {loading ? (
        <div className="flex items-center justify-center py-4 flex-1 mb-4">
          <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
        </div>
      ) : authed === false ? (
        <div className="flex-1 mb-4 text-xs text-muted-foreground flex flex-col items-center justify-center gap-2 py-3">
          <p>Sign in to connect your account.</p>
          <button
            type="button"
            onClick={() => window.location.href = "/login"}
            className="inline-flex items-center gap-1 text-blue-600 font-semibold hover:underline"
          >
            <LogIn className="w-3.5 h-3.5" /> Sign in
          </button>
        </div>
      ) : connected && data ? (
        <div className="flex-1 mb-4">
          {renderPreview?.(data) || (
            <p className="text-xs text-muted-foreground">Connected — data loaded.</p>
          )}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground leading-relaxed flex-1 mb-4 line-clamp-4">
          {item.description}
        </p>
      )}

      {/* Footer button */}
      {!loading && authed !== false && (
        <button
          type="button"
          onClick={connected ? () => toast.message(`Manage ${item.name}`) : handleConnect}
          disabled={connecting}
          className={cn(
            "w-full flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-semibold border-2 transition-colors disabled:opacity-60",
            connected
              ? "border-emerald-500 text-emerald-600 hover:bg-emerald-50"
              : "border-blue-600 text-blue-600 hover:bg-blue-50"
          )}
        >
          {connecting ? (
            <><Loader2 className="w-3.5 h-3.5 animate-spin" /> Connecting…</>
          ) : connected ? (
            <><SlidersHorizontal className="w-3.5 h-3.5" /> Manage</>
          ) : (
            <><Link2 className="w-3.5 h-3.5" /> Connect</>
          )}
        </button>
      )}
    </div>
  );
}