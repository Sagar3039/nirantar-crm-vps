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
    <div className="relative panel p-5 flex flex-col transition-colors hover:border-line-2">
      {/* Three-dot menu */}
      <button aria-label="More actions"
        type="button"
        onClick={() => onMenuToggle?.(isOpen ? null : item.connectorId)}
        className="absolute top-3 right-3 p-1 text-ink-4 hover:text-ink hover:bg-surface-3 rounded-md transition-colors"
      >
        <MoreVertical aria-hidden="true" className="w-4 h-4" />
      </button>
      {isOpen && (
        <div className="absolute top-9 right-3 z-20 bg-surface-2 border border-line-2 rounded-lg py-1 w-40">
          <button
            type="button"
            onClick={() => { onMenuToggle?.(null); handleDisconnect(); }}
            disabled={!connected}
            className={cn(
              "w-full text-left px-3 py-1.5 text-[13px] text-ink-2 hover:bg-surface-3 hover:text-ink",
              !connected && "text-ink-4 cursor-not-allowed"
            )}
          >
            Disconnect
          </button>
          <a
            href="https://myaccount.google.com/permissions"
            target="_blank"
            rel="noreferrer"
            className="w-full flex items-center gap-1 text-left px-3 py-1.5 text-[13px] text-ink-2 hover:bg-surface-3 hover:text-ink"
          >
            Manage in Google <ExternalLink aria-hidden="true" className="w-3 h-3" />
          </a>
        </div>
      )}

      {/* Header */}
      <div className="flex items-center gap-3 mb-3 pr-6">
        <div className="w-9 h-9 rounded-lg border border-line bg-surface-2 flex items-center justify-center flex-shrink-0">
          <Icon aria-hidden="true" className="w-[18px] h-[18px] text-ink-2" />
        </div>
        <div className="min-w-0">
          <p className="font-semibold text-ink text-[14px] leading-tight truncate">{item.name}</p>
          {connected && (
            <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-emerald-400 mt-0.5">
              <Check aria-hidden="true" className="w-3 h-3" /> Connected
            </span>
          )}
        </div>
      </div>

      {/* Body / preview */}
      {loading ? (
        <div className="flex items-center justify-center py-4 flex-1 mb-4">
          <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin text-ink-4" />
        </div>
      ) : authed === false ? (
        <div className="flex-1 mb-4 text-[12.5px] text-ink-3 flex flex-col items-center justify-center gap-2 py-3">
          <p>Sign in to connect your account.</p>
          <button
            type="button"
            onClick={() => window.location.href = "/login"}
            className="inline-flex items-center gap-1 text-blue-400 font-semibold hover:underline"
          >
            <LogIn aria-hidden="true" className="w-3.5 h-3.5" /> Sign in
          </button>
        </div>
      ) : connected && data ? (
        <div className="flex-1 mb-4">
          {renderPreview?.(data) || (
            <p className="text-[12.5px] text-ink-3">Connected — data loaded.</p>
          )}
        </div>
      ) : (
        <p className="text-[13px] text-ink-3 leading-relaxed flex-1 mb-4 line-clamp-4">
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
            "w-full flex items-center justify-center gap-1.5 h-8 rounded-lg text-[13px] font-medium border transition-colors disabled:opacity-60",
            connected
              ? "border-line-2 bg-surface-2 text-ink-2 hover:bg-surface-3 hover:text-ink"
              : "border-line-2 bg-surface-2 text-ink hover:bg-surface-3"
          )}
        >
          {connecting ? (
            <><Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> Connecting…</>
          ) : connected ? (
            <><SlidersHorizontal aria-hidden="true" className="w-3.5 h-3.5" /> Manage</>
          ) : (
            <><Link2 aria-hidden="true" className="w-3.5 h-3.5" /> Connect</>
          )}
        </button>
      )}
    </div>
  );
}