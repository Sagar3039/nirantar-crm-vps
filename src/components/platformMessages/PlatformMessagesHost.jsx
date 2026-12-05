import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { AlertTriangle, Megaphone, X } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { bannerHighlights, highlightFor, linkTarget, maintenanceText, menuHighlights, nextPopup } from "@/lib/platformEventsModel";
import { markPlatformMessage, myPlatformMessages, platformMessagesOn, platformNotices } from "@/lib/platformEventsApi";
import { setMenuHighlights } from "./menuHighlights";

const RELOAD_MS = 60000;
const HIDDEN_KEY = "pm_hidden_maintenance";

function hiddenNotices() {
  try { return new Set(JSON.parse(sessionStorage.getItem(HIDDEN_KEY) || "[]")); } catch { return new Set(); }
}

/**
 * Platform messages in the app shell (Layout, SubAccountLayout, PlatformLayout):
 *   - the scheduled maintenance banner (public notices: everyone sees it, hidden for the session with ×)
 *   - highlight banners (System workflows / broadcasts), until dismissed or clicked
 *   - one pop-up on page load: "once" pop-ups never show again after they were seen; "until dismissed" ones come back
 *     on the next page load until "Don't show again"
 *   - menu highlights (a "New" mark on a sidebar link, MenuHighlightDot), cleared when that page is opened
 * Read on mount, on navigation (at most once a minute) and every 5 minutes.
 */
export default function PlatformMessagesHost({ api = null }) {
  const io = useMemo(() => api || { fetchMessages: myPlatformMessages, fetchNotices: platformNotices, mark: markPlatformMessage, enabled: platformMessagesOn() }, [api]);
  const location = useLocation();
  const navigate = useNavigate();
  const [state, setState] = useState({ popups: [], highlights: [], notices: [] });
  const [popup, setPopup] = useState(null);
  const [hidden, setHidden] = useState(hiddenNotices);
  const shown = useRef(new Set());
  const lastLoad = useRef(0);
  const alive = useRef(true);

  const load = useCallback(async (force = false) => {
    if (!io.enabled) return;
    if (!force && Date.now() - lastLoad.current < RELOAD_MS) return;
    lastLoad.current = Date.now();
    const [m, n] = await Promise.all([io.fetchMessages().catch(() => null), io.fetchNotices().catch(() => ({ maintenance: [] }))]);
    if (!alive.current) return;
    setState((s) => ({ popups: m?.popups ?? s.popups, highlights: m?.highlights ?? s.highlights, notices: n?.maintenance || [] }));
  }, [io]);

  useEffect(() => {
    alive.current = true;
    const t = setInterval(() => load(true), 5 * RELOAD_MS);
    return () => { alive.current = false; clearInterval(t); setMenuHighlights(new Map()); };
  }, [load]);
  useEffect(() => { load(); }, [load, location.pathname]);

  const mark = useCallback((id, what) => { io.mark(id, what).catch(() => {}); }, [io]);
  const drop = useCallback((id) => setState((s) => ({ ...s, popups: s.popups.filter((p) => p.id !== id), highlights: s.highlights.filter((h) => h.id !== id) })), []);

  // the pop-up of this page load
  useEffect(() => {
    if (popup) return;
    const next = nextPopup(state.popups, shown.current);
    if (!next) return;
    shown.current.add(next.id);
    setPopup(next);
    mark(next.id, "seen");
  }, [state.popups, popup, mark]);

  // menu highlights: published for the sidebars; opening the page they name clears them
  const byPath = useMemo(() => menuHighlights(state.highlights), [state.highlights]);
  useEffect(() => { setMenuHighlights(byPath); }, [byPath]);
  useEffect(() => {
    const h = highlightFor(byPath, location.pathname);
    if (h) { mark(h.id, "click"); drop(h.id); }
  }, [byPath, location.pathname, mark, drop]);

  const open = (m) => {
    const t = linkTarget(m.link);
    if (!t) return;
    if (t.internal) navigate(t.to);
    else window.open(t.href, "_blank", "noopener,noreferrer");
  };
  const closePopup = (what) => {
    if (!popup) return;
    if (what) { mark(popup.id, what); drop(popup.id); }
    else if ((popup.options?.popup_mode || "once") === "once") drop(popup.id);
    setPopup(null);
  };
  const hideNotice = (id) => {
    const next = new Set(hidden).add(id);
    setHidden(next);
    try { sessionStorage.setItem(HIDDEN_KEY, JSON.stringify([...next])); } catch { /* private mode */ }
  };

  const notices = state.notices.filter((n) => !hidden.has(n.id));
  const banners = bannerHighlights(state.highlights);

  return (
    <>
      {notices.map((n) => (
        <div key={n.id} role="status" data-testid="maintenance-banner" className="flex flex-shrink-0 items-start gap-2 border-b border-amber-500/25 bg-amber-500/10 px-4 py-2 text-[12.5px] text-amber-200 sm:px-6">
          <AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" />
          <span className="min-w-0 flex-1">{maintenanceText(n)}</span>
          <button type="button" aria-label="Hide this notice" onClick={() => hideNotice(n.id)} className="rounded p-0.5 text-amber-200/80 hover:text-amber-100">
            <X aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
      {banners.map((h) => (
        <div key={h.id} role="status" data-testid="highlight-banner" className="flex flex-shrink-0 items-center gap-2 border-b border-primary/25 bg-primary/10 px-4 py-2 text-[12.5px] text-blue-200 sm:px-6">
          <Megaphone aria-hidden="true" className="h-3.5 w-3.5 flex-shrink-0" />
          <span className="min-w-0 flex-1">
            <span className="font-medium text-ink">{h.title}</span>
            {h.body ? <span className="ml-1 text-ink-3">{h.body}</span> : null}
          </span>
          {linkTarget(h.link) && (
            <button type="button" onClick={() => { mark(h.id, "click"); drop(h.id); open(h); }} className="whitespace-nowrap font-medium text-blue-300 hover:underline">
              {h.cta_label || "Open"}
            </button>
          )}
          <button type="button" aria-label={`Dismiss: ${h.title}`} onClick={() => { mark(h.id, "dismiss"); drop(h.id); }} className="rounded p-0.5 text-ink-3 hover:text-ink">
            <X aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
      <Dialog open={Boolean(popup)} onOpenChange={(o) => { if (!o) closePopup(null); }}>
        {popup && (
          <DialogContent className="max-w-md">
            <DialogTitle className="text-[16px] font-semibold text-ink">{popup.title}</DialogTitle>
            <DialogDescription asChild>
              <div className="space-y-2 whitespace-pre-line text-[13.5px] leading-6 text-ink-2">{popup.body}</div>
            </DialogDescription>
            <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
              {(popup.options?.popup_mode || "once") === "until_dismissed" && (
                <Button type="button" variant="ghost" onClick={() => closePopup("dismiss")}>Don&apos;t show again</Button>
              )}
              <Button type="button" variant="outline" onClick={() => closePopup(null)}>Close</Button>
              {linkTarget(popup.link) && (
                <Button type="button" onClick={() => { const p = popup; closePopup("click"); open(p); }}>{popup.cta_label || "Open"}</Button>
              )}
            </div>
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}
