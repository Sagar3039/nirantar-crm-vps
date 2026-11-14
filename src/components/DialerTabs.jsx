import { useState, useEffect, useMemo } from "react";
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
} from "lucide-react";
import { toast } from "react-hot-toast";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { EmptyState, SearchInput, fieldClass } from "@/components/app/kit";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { formatCallDuration } from "@/lib/callUtils";
import RecordingPlayer from "@/components/recordings/RecordingPlayer";
import { subscribeToRecordings } from "@/lib/recordingService";


import { confirmAction } from "@/components/app/confirm";
const _getDocs = async (coll, filters) => {
  let q = collection(db, coll);
  if (filters) {
    for (const [k, v] of Object.entries(filters)) {
      if (v !== undefined) q = query(q, where(k, '==', v));
    }
  }
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
};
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

export function RecentsTab({ accountId, onDial, isExpanded }) {
  const [calls, setCalls] = useState(null);
  const [openRecId, setOpenRecId] = useState(null);
  useEffect(() => {
    if (!accountId) return;
    _getDocs("Activity", { type: "call", sub_account_id: accountId })
      .then((c) =>
        setCalls((c || []).sort((a, b) => new Date(b.created_date) - new Date(a.created_date)))
      )
      .catch(() => setCalls([]));
  }, [accountId]);

  if (calls === null) return <TabLoading label="Loading calls…" />;
  if (calls.length === 0)
    return <EmptyTab icon={Clock} label="No recent calls" body="Calls you make from this account show up here." />;

  return (
    <ul className="-mx-1 h-full space-y-px overflow-y-auto px-1">
      {calls.map((call) => {
        const number = (call.title || "").replace(/.*to /i, "").replace(/\D/g, "") || "";
        const hasRec = Boolean(call.has_recording || call.last_recording_sid || call.recording_sid);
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
                <RecordingPlayer
                  recording={{
                    id: call.last_recording_sid || call.recording_sid || call.id,
                    recording_sid: call.last_recording_sid || call.recording_sid,
                    recording_url: call.recording_url || call.audio_url,
                    duration_seconds: call.duration_seconds ?? call.duration ?? 0,
                  }}
                  compact
                  autoLoad
                  className="mt-1"
                />
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function ContactsTab({ accountId, onDial, isExpanded }) {
  const [contacts, setContacts] = useState(null);
  const [q, setQ] = useState("");

  useEffect(() => {
    if (!accountId) return;
    _getDocs("Contact", { sub_account_id: accountId })
      .then(setContacts)
      .catch(() => setContacts([]));
  }, [accountId]);

  if (contacts === null) return <TabLoading label="Loading contacts…" />;

  const filtered = contacts
    .filter((c) => c.phone)
    .filter((c) => {
      if (!q.trim()) return true;
      const s = `${c.first_name || ""} ${c.last_name || ""} ${c.phone || ""}`.toLowerCase();
      return s.includes(q.toLowerCase());
    });

  return (
    <div className="flex h-full flex-col">
      <div className="pb-2">
        <SearchInput value={q} onChange={setQ} placeholder="Search contacts…" className="min-w-0" />
      </div>
      <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1">
        {filtered.length === 0 ? (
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

export function VoicemailTab({ accountId, onDial, onViewAll, isExpanded }) {
  const [voicemails, setVoicemails] = useState(null); // null = loading
  const [openId, setOpenId] = useState(null);
  const [refreshing, setRefreshing] = useState(false);

  const loadVoicemails = async () => {
    if (!accountId) return;
    setRefreshing(true);
    try {
      // 1. Fetch from CallRecording
      const recSnap = await getDocs(
        query(collection(db, "CallRecording"), where("sub_account_id", "==", accountId))
      ).catch(() => ({ docs: [] }));

      const recItems = recSnap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .filter((r) => r.kind === "voicemail" || r.recording_type === "voicemail" || r.trigger === "voicemail");

      // 2. Fetch from Activity (where status == "voicemail" or has_voicemail == true or type == "voicemail")
      const actSnap = await getDocs(
        query(collection(db, "Activity"), where("sub_account_id", "==", accountId))
      ).catch(() => ({ docs: [] }));

      const actItems = actSnap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .filter((a) => a.status === "voicemail" || a.type === "voicemail" || a.has_voicemail === true)
        .map((a) => {
          const directMatch = (a.description || "").match(/https:\/\/[^\s)]+\.(?:mp3|wav)/i);
          return {
            id: a.id,
            recording_sid: a.recording_sid || a.provider_sid || a.id,
            recording_url: a.recording_url || a.audio_url || (directMatch ? directMatch[0] : null),
            contact_name: a.contact_name || a.title?.replace(/.*from\s+/i, "") || "Unknown caller",
            from_number: a.from_number,
            to_number: a.to_number,
            duration_seconds: a.voicemail_duration_seconds || a.duration_seconds || 0,
            created_date: a.created_date || a.timestamp,
            status: "completed",
            kind: "voicemail",
          };
        });

      // Merge and deduplicate by recording_sid or id
      const seen = new Set();
      const combined = [];
      [...recItems, ...actItems].forEach((item) => {
        const key = item.recording_sid || item.id;
        if (key && !seen.has(key)) {
          seen.add(key);
          combined.push(item);
        }
      });

      combined.sort((a, b) => new Date(b.created_date || 0) - new Date(a.created_date || 0));
      setVoicemails(combined);
    } catch (err) {
      console.error("Error loading voicemails:", err);
      setVoicemails([]);
    } finally {
      setRefreshing(false);
    }
  };

  useEffect(() => {
    loadVoicemails();
    // Real-time listener for CallRecording
    const unsub = subscribeToRecordings(
      accountId,
      () => {
        loadVoicemails();
      },
      () => {},
      100
    );
    return () => unsub?.();
  }, [accountId]);

  if (voicemails === null) return <TabLoading label="Loading voicemails…" />;

  return (
    <div className="flex h-full flex-col">
      <TabHeader title="Voicemails" count={voicemails.length}>
        <button
          aria-label="Refresh voicemails"
          type="button"
          onClick={loadVoicemails}
          disabled={refreshing}
          title="Refresh voicemails"
          className={iconBtn}
        >
          <RefreshCw aria-hidden="true" className={cn("h-3.5 w-3.5", refreshing && "animate-spin")} />
        </button>
      </TabHeader>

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

export function QueueTab({ accountId, onDial, isExpanded }) {
  const [queue, setQueue] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showAddDrawer, setShowAddDrawer] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [contacts, setContacts] = useState([]);
  const [manualName, setManualName] = useState("");
  const [manualPhone, setManualPhone] = useState("");
  const [importing, setImporting] = useState(false);

  const storageKey = `nirantar_dialer_queue_${accountId || "default"}`;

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

  // Pre-load contacts for quick search
  useEffect(() => {
    if (!accountId) return;
    _getDocs("Contact", { sub_account_id: accountId })
      .then(setContacts)
      .catch(() => setContacts([]));
  }, [accountId]);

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
      const snap = await getDocs(
        query(
          collection(db, "Activity"),
          where("sub_account_id", "==", accountId),
          where("status", "==", "missed")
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

  const filteredContacts = useMemo(() => {
    if (!searchQuery.trim()) return [];
    const q = searchQuery.toLowerCase();
    return contacts
      .filter((c) => c.phone)
      .filter((c) => {
        const full = `${c.first_name || ""} ${c.last_name || ""} ${c.phone || ""}`.toLowerCase();
        return full.includes(q);
      })
      .slice(0, 5);
  }, [contacts, searchQuery]);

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
