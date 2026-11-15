import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { collection, doc, limit, onSnapshot, orderBy, query, updateDoc, where, writeBatch } from "firebase/firestore";
import {
  Bell, BellOff, CalendarCheck, CalendarX, CheckCheck, CheckSquare, GitBranch, Loader2, MessageSquare, UserPlus,
} from "lucide-react";
import { toast } from "sonner";
import { db } from "@/lib/firebase";
import { useAuth } from "@/lib/AuthContext";
import { cn } from "@/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { NOTIFICATION_LIMIT, UNREAD_CAP, safeLink, sortNewestFirst, timeAgo, unreadLabel } from "./notificationUtils";

const TYPE_ICON = {
  new_lead: UserPlus,
  new_deal: GitBranch,
  appointment_booked: CalendarCheck,
  appointment_cancelled: CalendarX,
  task_assigned: CheckSquare,
  client_reply: MessageSquare,
};

/**
 * Top-bar bell: the signed-in user's Notification docs (written by functions/src/automation/staffNotify.js),
 * newest first, live. Clicking one opens its link and marks it read. Rules let a user flip only `read`/`read_at`
 * on their own docs.
 */
export default function NotificationBell({ className }) {
  const { user } = useAuth();
  const uid = user?.uid || null;
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState([]);
  const [unreadIds, setUnreadIds] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [markingAll, setMarkingAll] = useState(false);

  // Latest N for the list.
  useEffect(() => {
    if (!uid) return undefined;
    setLoading(true);
    setError("");
    const q = query(collection(db, "Notification"), where("user_id", "==", uid), orderBy("created_at", "desc"), limit(NOTIFICATION_LIMIT));
    return onSnapshot(
      q,
      (snap) => {
        setItems(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
        setLoading(false);
      },
      (err) => {
        console.warn("[notifications] list failed:", err?.code || err?.message);
        setError(err?.code === "failed-precondition" ? "Notifications are still being set up. Try again shortly." : "Couldn't load notifications.");
        setLoading(false);
      }
    );
  }, [uid]);

  // Unread ids (badge + "Mark all read"). Equality-only query: no composite index needed.
  useEffect(() => {
    if (!uid) return undefined;
    const q = query(collection(db, "Notification"), where("user_id", "==", uid), where("read", "==", false), limit(UNREAD_CAP + 1));
    return onSnapshot(
      q,
      (snap) => setUnreadIds(snap.docs.map((d) => d.id)),
      (err) => console.warn("[notifications] unread count failed:", err?.code || err?.message)
    );
  }, [uid]);

  if (!uid) return null;

  const markRead = async (n) => {
    if (n.read) return;
    setItems((prev) => prev.map((x) => (x.id === n.id ? { ...x, read: true } : x)));
    setUnreadIds((prev) => prev.filter((id) => id !== n.id));
    try {
      await updateDoc(doc(db, "Notification", n.id), { read: true, read_at: new Date().toISOString() });
    } catch (err) {
      console.warn("[notifications] mark read failed:", err?.code || err?.message);
    }
  };

  const openItem = (n) => {
    markRead(n);
    setOpen(false);
    const link = safeLink(n.link);
    if (link) navigate(link);
  };

  const markAllRead = async () => {
    if (!unreadIds.length) return;
    setMarkingAll(true);
    const ids = unreadIds;
    const at = new Date().toISOString();
    try {
      for (let i = 0; i < ids.length; i += 400) {
        const batch = writeBatch(db);
        ids.slice(i, i + 400).forEach((id) => batch.update(doc(db, "Notification", id), { read: true, read_at: at }));
        await batch.commit();
      }
      setItems((prev) => prev.map((x) => ({ ...x, read: true })));
    } catch (err) {
      console.warn("[notifications] mark all read failed:", err?.code || err?.message);
      toast.error("Couldn't mark notifications as read.");
    } finally {
      setMarkingAll(false);
    }
  };

  const unread = unreadIds.length;
  const badge = unreadLabel(unread);
  const list = sortNewestFirst(items);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={unread ? `Notifications, ${badge} unread` : "Notifications"}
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
        className="flex max-h-[min(70vh,520px)] w-[min(calc(100vw-2rem),380px)] flex-col overflow-hidden rounded-xl border-line-2 bg-surface-1 p-0 text-ink shadow-[0_16px_48px_rgb(0_0_0/0.5)]"
      >
        <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2.5">
          <p className="text-[13px] font-semibold text-ink">
            Notifications
            {unread > 0 && <span className="ml-1.5 text-[12px] font-normal tabular-nums text-ink-3">{badge} unread</span>}
          </p>
          <button
            type="button"
            onClick={markAllRead}
            disabled={!unread || markingAll}
            className="flex h-7 items-center gap-1.5 rounded-md px-2 text-[12px] font-medium text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink disabled:pointer-events-none disabled:opacity-50"
          >
            {markingAll ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : <CheckCheck aria-hidden="true" className="h-3.5 w-3.5" />}
            Mark all read
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-1" role="list" aria-label="Notifications">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-10 text-[12.5px] text-ink-3">
              <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> Loading…
            </div>
          ) : error ? (
            <p role="alert" className="px-4 py-10 text-center text-[12.5px] text-ink-3">{error}</p>
          ) : list.length === 0 ? (
            <div className="flex flex-col items-center px-4 py-10 text-center">
              <BellOff aria-hidden="true" className="mb-2 h-5 w-5 text-ink-4" />
              <p className="text-[13px] font-medium text-ink-2">You're all caught up</p>
              <p className="mt-0.5 text-[12px] text-ink-3">New leads, replies, tasks and bookings assigned to you show up here.</p>
            </div>
          ) : (
            list.map((n) => {
              const Icon = TYPE_ICON[n.type] || Bell;
              return (
                <div role="listitem" key={n.id}>
                  <button
                    type="button"
                    onClick={() => openItem(n)}
                    className={cn(
                      "flex w-full items-start gap-2.5 rounded-md px-2 py-2 text-left transition-colors hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:outline-none",
                      !n.read && "bg-surface-2/50"
                    )}
                  >
                    <span className="mt-0.5 grid h-7 w-7 flex-shrink-0 place-items-center rounded-md border border-line bg-surface-2">
                      <Icon aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-2">
                        <span className={cn("min-w-0 flex-1 truncate text-[13px]", n.read ? "text-ink-2" : "font-medium text-ink")}>{n.title}</span>
                        <span className="flex-shrink-0 text-[11px] tabular-nums text-ink-4">{timeAgo(n.created_at)}</span>
                      </span>
                      {n.body && <span className="mt-0.5 line-clamp-2 block text-[12px] text-ink-3">{n.body}</span>}
                      {n.sub_account_name && <span className="mt-0.5 block truncate text-[11px] text-ink-4">{n.sub_account_name}</span>}
                    </span>
                    {!n.read && (
                      <>
                        <span aria-hidden="true" className="mt-2 h-1.5 w-1.5 flex-shrink-0 rounded-full bg-primary" />
                        <span className="sr-only">Unread</span>
                      </>
                    )}
                  </button>
                </div>
              );
            })
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
