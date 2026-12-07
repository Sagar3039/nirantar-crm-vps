import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { ArrowRight, Bell, BellOff, CheckCheck, Loader2, Settings2 } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/lib/AuthContext";
import { cn } from "@/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import NotificationRow from "./NotificationRow";
import { cancelArrivals, queueArrivals, registerAnnouncer, useUnreadTitle } from "./notificationAlerts";
import { deleteNotifications, markAllNotificationsRead, pollVps, setNotificationsRead, vpsFeedPage } from "./notificationsApi";
import {
  NOTIFICATION_LIMIT, createArrivalTracker, groupByDay, notificationsPathFor, patchRead, safeLink, sortNewestFirst, unreadLabel, useAlertPrefs,
  writeFailureMessage,
} from "./notificationUtils";
import { useNow, useUnreadIds } from "./useNotifications";
import { useTranslation } from "@/i18n/react";

/**
 * Top-bar bell: the signed-in user's Notification docs (written by Cloud Functions, e.g. automation/staffNotify.js),
 * newest first, live. Clicking one opens its link and marks it read; each row can also be marked read/unread or
 * removed. Notifications that arrive while the app is open pop up as a toast (and, if switched on for this device,
 * a desktop notification / chime). The unread count also shows in the tab title.
 */
export default function NotificationBell({ className }) {
  const { t } = useTranslation("notifications");
  const { user } = useAuth();
  const uid = user?.uid || null;
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [markingAll, setMarkingAll] = useState(false);
  const [busyIds, setBusyIds] = useState(() => new Set());
  const unreadIds = useUnreadIds(uid);
  const [alertPrefs] = useAlertPrefs();
  const now = useNow(60_000, open);
  const headingId = useId();
  const allPath = notificationsPathFor(pathname);

  // The announcer reads the latest prefs / navigate without re-subscribing the list query.
  const contextRef = useRef(null);

  const markRead = useCallback(async (n, read = true) => {
    if (!n || Boolean(n.read) === read) return;
    setItems((prev) => patchRead(prev, [n.id], read));
    let res;
    try {
      res = await setNotificationsRead([n.id], read);
    } catch (err) {
      res = { done: [], failed: [{ id: n.id, code: err?.code || "unknown" }] };
    }
    if (res.failed.length) {
      setItems((prev) => patchRead(prev, [n.id], !read));
      toast.error(writeFailureMessage(res, read ? "read" : "unread"));
    }
  }, []);

  const openItem = useCallback(
    (n) => {
      markRead(n, true);
      setOpen(false);
      const link = safeLink(n.link);
      if (link) navigate(link);
    },
    [markRead, navigate]
  );

  contextRef.current = { prefs: alertPrefs, onOpen: openItem, onViewAll: () => navigate(allPath) };
  useEffect(() => registerAnnouncer(() => contextRef.current), []);

  // Latest N for the list (+ arrival detection: anything new after the first snapshot is announced).
  useEffect(() => {
    if (!uid) return undefined;
    setLoading(true);
    setError("");
    const tracker = createArrivalTracker({ windowSize: NOTIFICATION_LIMIT });
    // The bell on the VPS, polled (server/src/admin/notifications.js). The first answer is the baseline: only ids
    // that appear after it are announced.
    let ready = false;
    const stop = pollVps(async () => {
      try {
        const list = (await vpsFeedPage("all", null, NOTIFICATION_LIMIT)).items.slice(0, NOTIFICATION_LIMIT);
        setItems(list);
        setLoading(false);
        setError("");
        const fresh = tracker.take(list);
        if (ready && fresh.length) queueArrivals(fresh);
        ready = true;
      } catch (err) {
        if (!ready) { setError(t("bell.load_failed")); setLoading(false); }
        throw err;
      }
    });
    return () => {
      stop();
      cancelArrivals(); // signed out / another user: never announce the previous user's notifications
    };
  }, [uid]);

  const unread = unreadIds.length;
  useUnreadTitle(uid ? unread : 0, pathname);

  if (!uid) return null;

  const setBusy = (id, on) =>
    setBusyIds((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const removeItem = async (n) => {
    setBusy(n.id, true);
    setItems((prev) => prev.filter((x) => x.id !== n.id));
    let res;
    try {
      res = await deleteNotifications([n.id]);
    } catch (err) {
      res = { done: [], failed: [{ id: n.id, code: err?.code || "unknown" }] };
    }
    if (res.failed.length) {
      // Put it back (the live query also restores it once the server refuses the delete).
      setItems((prev) => (prev.some((x) => x.id === n.id) ? prev : sortNewestFirst([...prev, n])));
      toast.error(writeFailureMessage(res, "remove"));
    }
    setBusy(n.id, false);
  };

  const markAllRead = async () => {
    if (!unread) return;
    setMarkingAll(true);
    try {
      const res = await markAllNotificationsRead(uid);
      if (res.failed.length) toast.error(writeFailureMessage({ done: [], failed: res.failed }, "read"));
    } catch (err) {
      console.warn("[notifications] mark all read failed:", err?.code || err?.message);
      toast.error(t("bell.mark_all_failed"));
    } finally {
      setMarkingAll(false);
    }
  };

  const badge = unreadLabel(unread);
  const groups = groupByDay(sortNewestFirst(items), now);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={unread ? t("bell.button_unread", { badge }) : t("bell.title")}
          className={cn(
            "relative grid h-8 w-8 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink",
            open && "bg-surface-3 text-ink",
            className
          )}
        >
          <Bell aria-hidden="true" className="h-4 w-4" />
          {badge && (
            <span
              aria-hidden="true"
              className="absolute -right-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-none tabular-nums text-white ring-2 ring-canvas"
            >
              {badge}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={6}
        aria-labelledby={headingId}
        className="flex max-h-[min(75vh,560px)] w-[min(calc(100vw-2rem),400px)] flex-col overflow-hidden rounded-xl border-line-2 bg-surface-1 p-0 text-ink shadow-[0_16px_48px_var(--shade-50)]"
      >
        <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2.5">
          <h2 id={headingId} className="text-[13px] font-semibold text-ink">
            {t("bell.title")}
            {unread > 0 && <span className="ml-1.5 text-[12px] font-normal tabular-nums text-ink-3">{t("bell.unread", { badge })}</span>}
          </h2>
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={markAllRead}
              disabled={!unread || markingAll}
              className="flex h-7 items-center gap-1.5 rounded-md px-2 text-[12px] font-medium text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink disabled:pointer-events-none disabled:opacity-50"
            >
              {markingAll ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : <CheckCheck aria-hidden="true" className="h-3.5 w-3.5" />}
              {t("bell.mark_all_read")}
            </button>
            <Link
              to={`${allPath}#preferences`}
              onClick={() => setOpen(false)}
              aria-label={t("bell.settings")}
              title={t("bell.settings")}
              className="grid h-7 w-7 place-items-center rounded-md text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
            >
              <Settings2 aria-hidden="true" className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-1">
          {loading ? (
            <div role="status" className="flex items-center justify-center gap-2 py-10 text-[12.5px] text-ink-3">
              <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> {t("common:status.loading")}
            </div>
          ) : error ? (
            <p role="alert" className="px-4 py-10 text-center text-[12.5px] text-ink-3">{error}</p>
          ) : groups.length === 0 ? (
            <div className="flex flex-col items-center px-4 py-10 text-center">
              <BellOff aria-hidden="true" className="mb-2 h-5 w-5 text-ink-4" />
              <p className="text-[13px] font-medium text-ink-2">{t("bell.empty_title")}</p>
              <p className="mt-0.5 text-[12px] text-ink-3">{t("bell.empty_body")}</p>
            </div>
          ) : (
            groups.map((g) => (
              <div key={g.key} role="group" aria-labelledby={`${headingId}-${g.key}`}>
                <p id={`${headingId}-${g.key}`} className="px-2 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wide text-ink-4">
                  {g.label}
                </p>
                <ul className="flex flex-col gap-px">
                  {g.items.map((n) => (
                    <NotificationRow
                      key={n.id}
                      n={n}
                      now={now}
                      compact
                      busy={busyIds.has(n.id)}
                      onOpen={openItem}
                      onToggleRead={(x) => markRead(x, !x.read)}
                      onRemove={removeItem}
                    />
                  ))}
                </ul>
              </div>
            ))
          )}
        </div>

        <div className="border-t border-line p-1">
          <Link
            to={allPath}
            onClick={() => setOpen(false)}
            className="flex h-8 items-center justify-center gap-1.5 rounded-md text-[12.5px] font-medium text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink"
          >
            {t("bell.view_all")}
            <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
          </Link>
        </div>
      </PopoverContent>
    </Popover>
  );
}
