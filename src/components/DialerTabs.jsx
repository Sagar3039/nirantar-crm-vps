import { useState, useEffect, useMemo, useRef } from "react";
import {
  Phone,
  Search,
  Loader2,
  Clock,
  Voicemail,
  List,
  Users,
  Mic,
  Plus,
  Trash2,
  UserPlus,
  PhoneCall,
  RefreshCw,
  X,
  Lock,
} from "lucide-react";
import { toast } from "react-hot-toast";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { EmptyState, SearchInput, fieldClass } from "@/components/app/kit";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc, orderBy, limit, startAfter } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { readMessages as pgReadMessages, usesPostgresConversations } from "@/lib/conversationsApi";
import { formatCallDuration } from "@/lib/callUtils";
import RecordingPlayer, { RecordingLockedNotice } from "@/components/recordings/RecordingPlayer";
import RequestAccessButton from "@/components/access/RequestAccessButton";
import { canAccessRecordings, fetchRecordingsPage, subscribeFirstPage } from "@/lib/recordingService";
import { carryOverflow } from "@/components/recordings/recordingsQuery";
import { activityRecordingSid, mergeUniqueById } from "@/lib/recordingPlayback";
import { useAuth } from "@/lib/AuthContext";
import { getScopedUser } from "@/lib/permissions";
import { useContactPicker } from "@/hooks/useContactPicker";
import { SMALL_ACCOUNT_MAX } from "@/lib/contactsData";
import { totalLabel } from "@/lib/accountStatsModel";


import { confirmAction } from "@/components/app/confirm";

const _addDoc = async (coll, data) => {
  const ref = await addDoc(collection(db, coll), data);
  return { id: ref.id, ...data };
};
const _updateDoc = async (coll, id, data) => {
  await updateDoc(doc(db, coll, id), data);
  return { id, ...data };
};
const _deleteDoc = async (coll, id) => {
  await deleteDoc(doc(db, coll, id));
  return true;
};
const _getDoc = async (coll, id) => {
  const snap = await getDoc(doc(db, coll, id));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
};

function EmptyTab({ icon, label, body, action }) {
  return <EmptyState compact icon={icon} title={label} body={body} action={action} className="h-full" />;
}

function TabLoading({ label = "Loading…" }) {
  return (
    <div role="status" className="flex h-full items-center justify-center gap-2 text-[12.5px] text-ink-3">
      <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin text-ink-4" />
      {label}
    </div>
  );
}

/* Dense 44px list rows, Linear style. */
const rowBase =
  "flex items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors hover:bg-surface-2";
const rowButton =
  "flex min-w-0 flex-1 items-center gap-2.5 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60";
const iconBtn =
  "grid h-7 w-7 flex-shrink-0 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 disabled:opacity-50";
const avatar =
  "grid h-8 w-8 flex-shrink-0 place-items-center rounded-full bg-surface-3 text-[11px] font-semibold text-ink-2 ring-1 ring-line";

/** Section header used by the voicemail and queue tabs. */
function TabHeader({ title, count, children }) {
  return (
    <div className="mb-1 flex items-center justify-between gap-2 px-1 pb-2">
      <div className="flex items-center gap-1.5">
        <h4 className="text-[13px] font-semibold text-ink">{title}</h4>
        <span className="rounded-full bg-surface-3 px-1.5 text-[11px] leading-4 tabular-nums text-ink-3">{count}</span>
      </div>
      <div className="flex items-center gap-1">{children}</div>
    </div>
  );
}

const RECENTS_PAGE = 50;
const RECENTS_FALLBACK_MAX = 1000;
const isMissingIndex = (err) => err?.code === "failed-precondition" || /requires an index/i.test(String(err?.message || ""));
const newestFirst = (a, b) => String(b.created_date || "").localeCompare(String(a.created_date || ""));

/**
 * One page of the sub-account's calls, newest first: { items, cursor, hasMore, local }.
 * Needs the Activity (sub_account_id, type, created_date desc) index; until it is deployed it reads a bounded,
 * unordered set and sorts it here (local: true - "Load more" then pages through that set).
 */
async function fetchRecentCalls(accountId, cursor) {
  if (usesPostgresConversations(accountId)) {
    // VPS: GET /messages?types=call, cursor pages newest first
    const r = await pgReadMessages(accountId, { types: ["call"] }, RECENTS_PAGE, cursor?._cursor || null);
    return { items: r.docs.map((d) => ({ id: d.id, ...d.data() })), cursor: r.docs[r.docs.length - 1] || null, hasMore: Boolean(r.docs[r.docs.length - 1]?._cursor), local: false };
  }
  const base = [where("sub_account_id", "==", accountId), where("type", "==", "call")];
  try {
    const after = cursor ? [startAfter(cursor)] : [];
    const snap = await getDocs(query(collection(db, "Activity"), ...base, orderBy("created_date", "desc"), ...after, limit(RECENTS_PAGE)));
    return {
      items: snap.docs.map((d) => ({ id: d.id, ...d.data() })),
      cursor: snap.docs.length ? snap.docs[snap.docs.length - 1] : null,
      hasMore: snap.docs.length === RECENTS_PAGE,
      local: false,
    };
  } catch (err) {
    if (cursor || !isMissingIndex(err)) throw err;
    console.warn("Activity (sub_account_id, type, created_date) index not deployed yet - sorting recent calls in the browser.");
    const snap = await getDocs(query(collection(db, "Activity"), ...base, limit(RECENTS_FALLBACK_MAX)));
    return { items: snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort(newestFirst), cursor: null, hasMore: false, local: true };
  }
}

/** "Load more" row under a paged list. */
function LoadMoreButton({ onClick, loading, label = "Load more" }) {
  return (
    <li className="px-1 pt-1">
      <Button type="button" variant="ghost" size="sm" onClick={onClick} disabled={loading} className="w-full">
        {loading && <Loader2 aria-hidden="true" className="animate-spin motion-reduce:animate-none" />}
        {loading ? "Loading…" : label}
      </Button>
    </li>
  );
}

export function RecentsTab({ accountId, onDial, isExpanded }) {
  const { user } = useAuth();
  const canPlay = canAccessRecordings(getScopedUser(user, accountId));
  const [calls, setCalls] = useState(null);
  const [cursor, setCursor] = useState(null);
  const [hasMore, setHasMore] = useState(false);
  const [local, setLocal] = useState(false);
  const [visible, setVisible] = useState(RECENTS_PAGE);
  const [loadingMore, setLoadingMore] = useState(false);
  const [openRecId, setOpenRecId] = useState(null);
  const requestRef = useRef(0);

  useEffect(() => {
    if (!accountId) return;
    const req = ++requestRef.current;
    setCalls(null);
    setVisible(RECENTS_PAGE);
    fetchRecentCalls(accountId, null)
      .then((res) => {
        if (req !== requestRef.current) return;
        setCalls(res.items);
        setCursor(res.cursor);
        setHasMore(res.hasMore);
        setLocal(res.local);
      })
      .catch((err) => {
        if (req !== requestRef.current) return;
        console.warn("Could not load recent calls:", err?.code || err);
        setCalls([]);
        setHasMore(false);
      });
  }, [accountId]);

  const loadMore = async () => {
    if (local) {
      setVisible((v) => v + RECENTS_PAGE);
      return;
    }
    if (!cursor || loadingMore) return;
    const req = requestRef.current;
    setLoadingMore(true);
    try {
      const res = await fetchRecentCalls(accountId, cursor);
      if (req !== requestRef.current) return;
      setCalls((prev) => mergeUniqueById(prev || [], res.items));
      setCursor(res.cursor);
      setHasMore(res.hasMore);
      setVisible((v) => v + res.items.length);
    } catch (err) {
      console.warn("Could not load more calls:", err?.code || err);
      toast.error("Couldn't load more calls. Try again.");
    } finally {
      if (req === requestRef.current) setLoadingMore(false);
    }
  };

  if (calls === null) return <TabLoading label="Loading calls…" />;
  if (calls.length === 0)
    return <EmptyTab icon={Clock} label="No recent calls" body="Calls you make from this account show up here." />;

  const shown = calls.slice(0, visible);
  const canLoadMore = local ? calls.length > visible : hasMore;

  return (
    <ul className="-mx-1 h-full space-y-px overflow-y-auto px-1">
      {shown.map((call) => {
        const number = (call.title || "").replace(/.*to /i, "").replace(/\D/g, "") || "";
        const recSid = activityRecordingSid(call);
        const hasRec = Boolean(call.has_recording || recSid);
        const isOpen = openRecId === call.id;
        const missed = call.status === "missed";
        const name = call.contact_name || call.title?.replace("Outbound Call to ", "") || "Unknown";

        return (
          <li key={call.id}>
            <div className={rowBase}>
              <button
                type="button"
                onClick={() => number && onDial(number)}
                disabled={!number}
                aria-label={number ? `Call ${name}` : undefined}
                className={cn(rowButton, "disabled:cursor-default")}
              >
                <span aria-hidden="true" className={avatar}>
                  <Phone className={cn("h-3.5 w-3.5", missed ? "text-red-400" : "text-ink-3")} />
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className={cn("truncate text-[13px] font-medium text-ink", isExpanded ? "max-w-[220px]" : "max-w-[160px]")}>
                    {name}
                  </span>
                  <span className="text-[12px] tabular-nums text-ink-4">
                    {new Date(call.created_date).toLocaleDateString()}{" "}
                    {new Date(call.created_date).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                  </span>
                </span>
                <span className="flex flex-shrink-0 flex-col items-end gap-0.5">
                  <span className={cn("text-[12px] font-medium capitalize", missed ? "text-red-400" : "text-ink-3")}>
                    {call.status || "completed"}
                  </span>
                  {(call.duration_seconds != null || call.duration != null) && (
                    <span className="text-[11.5px] tabular-nums text-ink-4">
                      {formatCallDuration(call.duration_seconds ?? call.duration)}
                    </span>
                  )}
                </span>
              </button>
              {hasRec && (
                <button
                  type="button"
                  onClick={() => setOpenRecId(isOpen ? null : call.id)}
                  aria-label={isOpen ? "Hide recording" : "Play recording"}
                  aria-expanded={isOpen}
                  title={isOpen ? "Hide recording" : "Play recording"}
                  className={cn(iconBtn, isOpen && "bg-surface-3 text-ink")}
                >
                  <Mic aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            {isOpen && hasRec && (
              <div className="px-2 pb-2">
                {canPlay ? (
                  <RecordingPlayer
                    recording={{
                      id: recSid,
                      recording_sid: recSid,
                      duration_seconds: call.duration_seconds ?? call.duration ?? 0,
                      contact_name: call.contact_name,
                      from_number: call.from_number,
                      to_number: call.to_number,
                      created_date: call.created_date,
                      kind: "call",
                    }}
                    compact
                    autoLoad
                    className="mt-1"
                  />
                ) : (
                  <RecordingLockedNotice accountId={accountId} className="mt-1" />
                )}
              </div>
            )}
          </li>
        );
      })}
      {canLoadMore && <LoadMoreButton onClick={loadMore} loading={loadingMore} label="Load more calls" />}
    </ul>
  );
}

/** Contacts that can be called, and the text filter over a loaded list. */
const hasPhone = (c) => Boolean(c.phone);
const matchesNameOrPhone = (c, text) => `${c.first_name || ""} ${c.last_name || ""} ${c.phone || ""}`.toLowerCase().includes(text.toLowerCase());

export function ContactsTab({ accountId, onDial, isExpanded }) {
  const [q, setQ] = useState("");
  // The whole list of a small sub-account; the newest contacts and a search in a large one.
  const picker = useContactPicker(accountId, { query: q, match: matchesNameOrPhone, filter: hasPhone, max: SMALL_ACCOUNT_MAX });

  if (picker.loading) return <TabLoading label="Loading contacts…" />;

  const filtered = picker.options;

  return (
    <div className="flex h-full flex-col">
      <div className="pb-2">
        <SearchInput value={q} onChange={setQ} placeholder="Search contacts…" className="min-w-0" />
        {!picker.complete && !q.trim() && filtered.length > 0 && (
          <p className="px-1 pt-1.5 text-[11.5px] text-ink-4">Newest of {totalLabel(picker)} contacts. Search to find anyone else.</p>
        )}
      </div>
      <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1">
        {filtered.length === 0 && picker.searching ? (
          <TabLoading label="Searching…" />
        ) : filtered.length === 0 ? (
          <EmptyTab
            icon={q.trim() ? Search : Users}
            label={q.trim() ? "No matching contacts" : "No contacts with phone numbers"}
            body={q.trim() ? "Try a different name or number." : "Add a phone number to a contact to call it from here."}
          />
        ) : (
          <ul className="space-y-px">
            {filtered.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  onClick={() => onDial(c.phone)}
                  className={cn(rowBase, "w-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60")}
                >
                  <span aria-hidden="true" className={avatar}>
                    {((c.first_name || "")[0] || "") + ((c.last_name || "")[0] || "")}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-[13px] font-medium text-ink">
                      {c.first_name} {c.last_name}
                    </span>
                    <span className="text-[12px] tabular-nums text-ink-4">{c.phone}</span>
                  </span>
                  <Phone aria-hidden="true" className="h-3.5 w-3.5 flex-shrink-0 text-ink-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

const VOICEMAIL_PAGE = 50;
const EMPTY_VOICEMAIL_MORE = { items: [], cursor: null, hasMore: false, degraded: false, loaded: false };

export function VoicemailTab({ accountId, onDial, onViewAll, isExpanded }) {
  const { user } = useAuth();
  // Voicemails are CallRecording docs: only admins and staff with "Access Call Recordings" may read them.
  const allowed = canAccessRecordings(getScopedUser(user, accountId));
  // The first page is live (a new voicemail shows up by itself); older ones come from "Load more".
  const [page1, setPage1] = useState(null); // null = loading; { items, cursor, hasMore, degraded }
  const [more, setMore] = useState(EMPTY_VOICEMAIL_MORE);
  const [openId, setOpenId] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const requestRef = useRef(0);
  const page1Ref = useRef(null);
  const moreLoadedRef = useRef(false);

  // Another sub-account: start from a clean list.
  useEffect(() => {
    setPage1(null);
    setOpenId(null);
  }, [accountId]);

  useEffect(() => {
    if (!accountId || !allowed) return undefined;
    const req = ++requestRef.current;
    page1Ref.current = null;
    moreLoadedRef.current = false;
    setMore(EMPTY_VOICEMAIL_MORE);
    setLoadingMore(false);
    setLoadError(null);
    setRefreshing(true);
    return subscribeFirstPage(
      { accountId, kind: "voicemail", pageSize: VOICEMAIL_PAGE },
      (res) => {
        if (req !== requestRef.current) return;
        const prev = page1Ref.current;
        page1Ref.current = res;
        // Rows a new voicemail pushed off the end of the live page stay visible with the older pages.
        if (prev && moreLoadedRef.current) {
          const carried = carryOverflow(prev.items, res.items, res.hasMore);
          if (carried.length) setMore((m) => ({ ...m, items: mergeUniqueById(carried, m.items) }));
        }
        setLoadError(null);
        setRefreshing(false);
        setPage1(res);
      },
      (err) => {
        if (req !== requestRef.current) return;
        console.error("Error loading voicemails:", err);
        setLoadError("Couldn't load voicemails.");
        setRefreshing(false);
        setPage1((p) => p || { items: [], cursor: null, hasMore: false, degraded: false });
      }
    );
  }, [accountId, allowed, reloadNonce]);

  const reload = () => setReloadNonce((n) => n + 1);

  // Keyed by recording id: a voicemail in both the live page and a loaded page is listed once.
  const voicemails = useMemo(() => {
    if (!page1) return null;
    return more.loaded ? mergeUniqueById(page1.items, more.items) : mergeUniqueById([], page1.items);
  }, [page1, more]);
  const hasMore = page1 ? (more.loaded ? more.hasMore : Boolean(page1.hasMore && page1.cursor)) : false;

  const loadMore = async () => {
    if (!page1 || loadingMore) return;
    const cursor = more.loaded ? more.cursor : page1.cursor;
    if (!cursor) return;
    const req = requestRef.current;
    setLoadingMore(true);
    try {
      const res = await fetchRecordingsPage({
        accountId, kind: "voicemail", pageSize: VOICEMAIL_PAGE, cursor, degraded: Boolean(page1.degraded || more.degraded),
      });
      if (req !== requestRef.current) return;
      moreLoadedRef.current = true;
      setMore((m) => ({
        items: mergeUniqueById(m.items, res.items),
        cursor: res.cursor || cursor,
        hasMore: Boolean(res.hasMore && res.cursor),
        degraded: Boolean(m.degraded || res.degraded),
        loaded: true,
      }));
    } catch (err) {
      console.error("Error loading more voicemails:", err);
      toast.error("Couldn't load more voicemails. Try again.");
    } finally {
      if (req === requestRef.current) setLoadingMore(false);
    }
  };

  if (!allowed) {
    return (
      <EmptyTab
        icon={Lock}
        label="Voicemails are locked"
        body="Recording available - ask an admin for access to call recordings."
        action={
          <RequestAccessButton accountId={accountId || null} kind="role" requestKey="recordings" label="Call recordings" size="sm" variant="outline" />
        }
      />
    );
  }

  if (voicemails === null) return <TabLoading label="Loading voicemails…" />;

  return (
    <div className="flex h-full flex-col">
      <TabHeader title="Voicemails" count={hasMore ? `${voicemails.length}+` : voicemails.length}>
        <button
          aria-label="Refresh voicemails"
          type="button"
          onClick={reload}
          disabled={refreshing}
          title="Refresh voicemails"
          className={iconBtn}
        >
          <RefreshCw aria-hidden="true" className={cn("h-3.5 w-3.5", refreshing && "animate-spin motion-reduce:animate-none")} />
        </button>
      </TabHeader>

      {loadError && (
        <p role="alert" className="mb-2 px-1 text-[12px] text-red-400">
          {loadError}{" "}
          <button type="button" onClick={reload} className="font-medium text-ink-2 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60">
            Retry
          </button>
        </p>
      )}

      {voicemails.length === 0 ? (
        <EmptyTab icon={Voicemail} label="No voicemails yet" body="Voicemails left on your numbers appear here." />
      ) : (
        <ul className="-mx-1 min-h-0 flex-1 space-y-px overflow-y-auto px-1">
          {voicemails.map((vm) => {
            const open = openId === vm.id;
            const number = vm.from_number || vm.to_number;
            return (
              <li key={vm.id} className="rounded-lg transition-colors hover:bg-surface-2">
                <div className="flex items-center gap-2 px-2 py-1.5">
                  <button
                    type="button"
                    onClick={() => setOpenId(open ? null : vm.id)}
                    aria-expanded={open}
                    className={rowButton}
                  >
                    <span aria-hidden="true" className={avatar}>
                      <Voicemail className="h-3.5 w-3.5 text-ink-3" />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-[13px] font-medium text-ink">
                      {vm.contact_name || number || "Unknown caller"}
                    </span>
                    <span className="text-[12px] tabular-nums text-ink-4">
                      {vm.created_date
                        ? new Date(vm.created_date).toLocaleString([], {
                            month: "short",
                            day: "numeric",
                            hour: "numeric",
                            minute: "2-digit",
                          })
                        : ""}
                      {vm.duration_seconds
                        ? ` · ${formatCallDuration(vm.duration_seconds)}`
                        : vm.status === "completed"
                        ? " · Completed"
                        : ""}
                    </span>
                    </span>
                  </button>
                  {number && onDial && (
                    <button
                      aria-label={`Call back ${number}`}
                      type="button"
                      onClick={() => onDial(number)}
                      title={`Call back ${number}`}
                      className={iconBtn}
                    >
                      <Phone aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                {open && (
                  <div className="px-2 pb-2">
                    <RecordingPlayer recording={vm} compact autoLoad />
                  </div>
                )}
              </li>
            );
          })}
          {hasMore && <LoadMoreButton onClick={loadMore} loading={loadingMore} label="Load more voicemails" />}
        </ul>
      )}

      {onViewAll && (
        <div className="mt-auto border-t border-line pt-2">
          <Button type="button" variant="ghost" size="sm" onClick={onViewAll} className="w-full">
            View All Recordings
          </Button>
        </div>
      )}
    </div>
  );
}

/** "Import Missed" looks through this many missed calls at most. */
const MISSED_CALLS_MAX = 500;

export function QueueTab({ accountId, onDial, isExpanded }) {
  const [queue, setQueue] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showAddDrawer, setShowAddDrawer] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [manualName, setManualName] = useState("");
  const [manualPhone, setManualPhone] = useState("");
  const [importing, setImporting] = useState(false);

  const storageKey = `nirantar_dialer_queue_${accountId || "default"}`;

  const picker = useContactPicker(accountId, { query: searchQuery, enabled: showAddDrawer, preload: false, match: matchesNameOrPhone, filter: hasPhone, max: 5 });
  const filteredContacts = searchQuery.trim() ? picker.options : [];

  // Load saved queue
  useEffect(() => {
    if (!accountId) return;
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved) {
        setQueue(JSON.parse(saved));
      } else {
        setQueue([]);
      }
    } catch (e) {
      setQueue([]);
    }
    setLoading(false);
  }, [accountId, storageKey]);

  // Persist queue
  const saveQueue = (newQueue) => {
    setQueue(newQueue);
    try {
      localStorage.setItem(storageKey, JSON.stringify(newQueue));
    } catch (e) {
      console.warn("DialerTabs: failed to save queue to localStorage:", e);
    }
  };


  const addToQueue = (item) => {
    const cleanNum = (item.phone || "").replace(/\D/g, "");
    if (!cleanNum) {
      toast.error("Please provide a valid phone number");
      return;
    }
    const exists = queue.some((q) => (q.phone || "").replace(/\D/g, "") === cleanNum);
    if (exists) {
      toast("Contact is already in the queue");
      return;
    }
    const updated = [
      ...queue,
      {
        id: `q_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        name: item.name || item.phone,
        phone: item.phone,
        reason: item.reason || "Manual addition",
        created_at: new Date().toISOString(),
      },
    ];
    saveQueue(updated);
    toast.success(`Added ${item.name || item.phone} to queue`);
  };

  const removeFromQueue = (id) => {
    saveQueue(queue.filter((item) => item.id !== id));
  };

  const clearQueue = async () => {
    if (!(await confirmAction({ title: "Clear the call queue?", description: "Every number waiting in the queue is removed. Your call history is kept.", confirmText: "Clear Queue" }))) return;
    saveQueue([]);
    toast.success("Queue cleared");
  };

  const handleDialQueueItem = (item) => {
    // Remove the item being dialed from the queue
    saveQueue(queue.filter((q) => q.id !== item.id));
    if (onDial && item.phone) {
      onDial(item.phone);
    }
  };

  const handleDialNext = () => {
    if (queue.length === 0) return;
    const nextItem = queue[0];
    handleDialQueueItem(nextItem);
  };

  const importMissedCalls = async () => {
    if (!accountId || importing) return;
    setImporting(true);
    try {
      const snap = usesPostgresConversations(accountId)
        ? await pgReadMessages(accountId, { types: ["call"] }, MISSED_CALLS_MAX).then((r) => ({ docs: r.docs.filter((d) => d.data().status === "missed") })).catch(() => ({ docs: [] }))
        : await getDocs(
          query(
            collection(db, "Activity"),
            where("sub_account_id", "==", accountId),
            where("status", "==", "missed"),
            limit(MISSED_CALLS_MAX)
          )
        ).catch(() => ({ docs: [] }));

      const existingPhones = new Set(queue.map((q) => (q.phone || "").replace(/\D/g, "")));
      const newItems = [];

      snap.docs.forEach((d) => {
        const data = d.data();
        const number = (data.from_number || data.title?.replace(/.*from\s+/i, "") || "").trim();
        const digits = number.replace(/\D/g, "");
        if (digits && digits.length >= 7 && !existingPhones.has(digits)) {
          existingPhones.add(digits);
          newItems.push({
            id: `q_missed_${d.id}`,
            name: data.contact_name || number || "Missed Caller",
            phone: number,
            reason: "Missed Call Callback",
            created_at: data.created_date || new Date().toISOString(),
          });
        }
      });

      if (newItems.length === 0) {
        toast("No new missed calls found to import");
      } else {
        const merged = [...queue, ...newItems];
        saveQueue(merged);
        toast.success(`Imported ${newItems.length} missed call callback${newItems.length > 1 ? "s" : ""}`);
      }
    } catch (err) {
      console.error("Error importing missed calls:", err);
      toast.error("Failed to import missed calls");
    } finally {
      setImporting(false);
    }
  };


  if (loading) return <TabLoading label="Loading queue…" />;

  const closeAddDrawer = () => {
    setShowAddDrawer(false);
    setSearchQuery("");
    setManualName("");
    setManualPhone("");
  };

  return (
    <div className="flex h-full flex-col">
      <TabHeader title="Call Queue" count={queue.length}>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={importMissedCalls}
          disabled={importing}
          title="Import missed calls as callbacks"
          className="h-7 gap-1.5 px-2 text-[12px]"
        >
          <RefreshCw aria-hidden="true" className={cn("!size-3.5", importing && "animate-spin")} />
          Import Missed
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => setShowAddDrawer((s) => !s)}
          aria-expanded={showAddDrawer}
          title="Add a number to the queue"
          className="h-7 gap-1.5 px-2 text-[12px]"
        >
          <Plus aria-hidden="true" className="!size-3.5" />
          Add
        </Button>
        {queue.length > 0 && (
          <button
            aria-label="Clear queue"
            type="button"
            onClick={clearQueue}
            title="Clear queue"
            className={cn(iconBtn, "hover:bg-red-500/10 hover:text-red-400")}
          >
            <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        )}
      </TabHeader>

      {/* Add to queue */}
      {showAddDrawer && (
        <div className="mb-2 space-y-2 rounded-lg border border-line bg-surface-2 p-2.5">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-[12.5px] font-medium text-ink-2">
              <UserPlus aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" /> Add to Queue
            </span>
            <button aria-label="Close add to queue" type="button" onClick={closeAddDrawer} className={iconBtn}>
              <X aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          </div>

          <SearchInput
            value={searchQuery}
            onChange={setSearchQuery}
            placeholder="Search contacts by name or phone…"
            className="min-w-0"
          />

          {searchQuery.trim() && filteredContacts.length === 0 && (picker.loading || picker.searching) && (
            <p role="status" className="px-1 text-[12px] text-ink-4">Searching…</p>
          )}
          {filteredContacts.length > 0 && (
            <ul className="max-h-28 divide-y divide-line overflow-y-auto rounded-lg border border-line bg-surface-1">
              {filteredContacts.map((c) => (
                <li key={c.id} className="flex items-center justify-between gap-2 px-2 py-1.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[12.5px] font-medium text-ink">
                      {c.first_name} {c.last_name}
                    </p>
                    <p className="text-[11.5px] tabular-nums text-ink-4">{c.phone}</p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 px-2 text-[12px]"
                    aria-label={`Add ${`${c.first_name || ""} ${c.last_name || ""}`.trim() || c.phone} to queue`}
                    onClick={() => {
                      addToQueue({
                        name: `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.phone,
                        phone: c.phone,
                        reason: "Contact List",
                      });
                      setSearchQuery("");
                    }}
                  >
                    Add
                  </Button>
                </li>
              ))}
            </ul>
          )}

          {/* Manual entry */}
          <div className="flex gap-1.5 border-t border-line pt-2">
            <input
              value={manualName}
              onChange={(e) => setManualName(e.target.value)}
              placeholder="Name (optional)"
              aria-label="Name (optional)"
              autoComplete="off"
              className={cn(fieldClass, "h-8 min-w-0 flex-1 text-[12.5px]")}
            />
            <input
              type="tel"
              autoComplete="off"
              value={manualPhone}
              onChange={(e) => setManualPhone(e.target.value.replace(/[^0-9+*#]/g, ""))}
              placeholder="Phone number"
              aria-label="Phone number"
              className={cn(fieldClass, "h-8 min-w-0 flex-1 text-[12.5px] tabular-nums")}
            />
            <Button
              type="button"
              size="sm"
              disabled={!manualPhone}
              className="h-8 flex-shrink-0 px-2.5"
              onClick={() => {
                addToQueue({ name: manualName.trim() || manualPhone, phone: manualPhone, reason: "Manual Entry" });
                setManualName("");
                setManualPhone("");
              }}
            >
              Add
            </Button>
          </div>
        </div>
      )}

      {/* Dial next */}
      {queue.length > 0 && (
        <Button type="button" onClick={handleDialNext} className="mb-2 w-full">
          <PhoneCall aria-hidden="true" />
          <span className="truncate">Call Next: {queue[0].name || queue[0].phone}</span>
        </Button>
      )}

      {/* Queue list */}
      {queue.length === 0 ? (
        <EmptyTab
          icon={List}
          label="Queue is empty"
          body="Import missed calls or add contacts to call them one after another."
          action={
            <>
              <Button type="button" variant="outline" size="sm" onClick={importMissedCalls} disabled={importing}>
                <RefreshCw aria-hidden="true" className={cn(importing && "animate-spin")} />
                Import Missed
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={() => setShowAddDrawer(true)}>
                <Plus aria-hidden="true" />
                Add Contact
              </Button>
            </>
          }
        />
      ) : (
        <ol className="-mx-1 min-h-0 flex-1 space-y-px overflow-y-auto px-1">
          {queue.map((item, idx) => (
            <li key={item.id} className={cn(rowBase, idx === 0 && "bg-surface-2")}>
              <span
                aria-hidden="true"
                className={cn(
                  "grid h-5 w-5 flex-shrink-0 place-items-center rounded-full text-[11px] font-semibold tabular-nums",
                  idx === 0 ? "bg-primary/20 text-blue-300" : "bg-surface-3 text-ink-3"
                )}
              >
                {idx + 1}
              </span>
              <div className="flex min-w-0 flex-1 flex-col">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate text-[13px] font-medium text-ink">{item.name}</span>
                  {item.reason && (
                    <span className="truncate rounded-md bg-surface-3 px-1.5 text-[11px] leading-4 text-ink-3">{item.reason}</span>
                  )}
                </div>
                <span className="text-[12px] tabular-nums text-ink-4">{item.phone}</span>
              </div>
              <div className="flex flex-shrink-0 items-center gap-0.5">
                <button
                  aria-label={`Call ${item.name || item.phone}`}
                  type="button"
                  onClick={() => handleDialQueueItem(item)}
                  title={`Call ${item.name || item.phone}`}
                  className={iconBtn}
                >
                  <Phone aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
                <button
                  aria-label={`Remove ${item.name || item.phone} from queue`}
                  type="button"
                  onClick={() => removeFromQueue(item.id)}
                  title="Remove from queue"
                  className={cn(iconBtn, "hover:bg-red-500/10 hover:text-red-400")}
                >
                  <X aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
