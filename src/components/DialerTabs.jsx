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
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { formatCallDuration } from "@/lib/callUtils";
import RecordingPlayer from "@/components/recordings/RecordingPlayer";
import { subscribeToRecordings } from "@/lib/recordingService";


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

function EmptyTab({ icon: Icon, label }) {
  return (
    <div className="flex flex-col items-center justify-center h-full text-muted-foreground py-10">
      <Icon aria-hidden="true" className="w-8 h-8 mb-2 opacity-20" />
      <p className="text-xs">{label}</p>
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

  if (calls === null)
    return (
      <div className="flex items-center justify-center h-full p-4">
        <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin text-muted-foreground" />
      </div>
    );
  if (calls.length === 0) return <EmptyTab icon={Clock} label="No recent calls" />;

  return (
    <div className="h-full overflow-y-auto -mx-2 px-2 divide-y divide-border/30">
      {calls.map((call) => {
        const number = (call.title || "").replace(/.*to /i, "").replace(/\D/g, "") || "";
        const hasRec = Boolean(call.has_recording || call.last_recording_sid || call.recording_sid);
        const isOpen = openRecId === call.id;

        return (
          <div key={call.id} className="py-1">
            <div
              role="button"
              tabIndex={0}
              onClick={() => number && onDial(number)}
              onKeyDown={(e) => {
                if ((e.key === "Enter" || e.key === " ") && e.target === e.currentTarget) {
                  e.preventDefault();
                  if (number) onDial(number);
                }
              }}
              className="w-full flex items-center justify-between py-2 px-2 hover:bg-muted/40 rounded-lg transition-colors text-left group cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <div className="flex items-center gap-2.5 min-w-0 flex-1 mr-2">
                <div
                  className={cn(
                    "w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0 transition-colors",
                    call.status === "missed" ? "bg-red-500/10 text-red-400" : "bg-emerald-500/10 text-emerald-400"
                  )}
                >
                  <Phone aria-hidden="true" className="w-3.5 h-3.5" />
                </div>
                <div className="flex flex-col min-w-0 flex-1">
                  <span className={cn("text-xs font-semibold text-foreground truncate flex items-center gap-1 group-hover:text-primary transition-colors", isExpanded ? "max-w-[220px]" : "max-w-[150px]")}>
                    {call.contact_name || call.title?.replace("Outbound Call to ", "") || "Unknown"}
                    {hasRec && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setOpenRecId(isOpen ? null : call.id);
                        }}
                        title={isOpen ? "Close recording" : "Play recording"}
                        className="p-0.5 hover:bg-red-500/10 rounded cursor-pointer transition-colors"
                      >
                        <Mic aria-hidden="true" className={cn("w-3.5 h-3.5 text-red-500 flex-shrink-0", isOpen && "animate-pulse")} />
                      </button>
                    )}
                  </span>
                  <span className="text-[10px] text-muted-foreground">
                    {new Date(call.created_date).toLocaleDateString()}{" "}
                    {new Date(call.created_date).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                  </span>
                </div>
              </div>
              <div className="flex flex-col items-end gap-0.5 flex-shrink-0">
                <span
                  className={cn(
                    "text-[11px] font-medium uppercase tracking-[0.06em] text-ink-3",
                    call.status === "missed" ? "text-red-500" : "text-emerald-400"
                  )}
                >
                  {call.status || "completed"}
                </span>
                {(call.duration_seconds != null || call.duration != null) && (
                  <span className="text-[9px] text-muted-foreground font-mono">
                    {formatCallDuration(call.duration_seconds ?? call.duration)}
                  </span>
                )}
              </div>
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
          </div>
        );
      })}
    </div>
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

  if (contacts === null)
    return (
      <div className="flex items-center justify-center h-full p-4">
        <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin text-muted-foreground" />
      </div>
    );

  const filtered = contacts
    .filter((c) => c.phone)
    .filter((c) => {
      if (!q.trim()) return true;
      const s = `${c.first_name || ""} ${c.last_name || ""} ${c.phone || ""}`.toLowerCase();
      return s.includes(q.toLowerCase());
    });

  return (
    <div className="flex flex-col h-full">
      <div className="px-1 pb-2">
        <div className="relative">
          <Search aria-hidden="true" className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search contacts"
            className="w-full pl-8 pr-3 py-1.5 text-xs bg-muted/60 focus:bg-surface-1 border border-transparent focus:border-border rounded-lg outline-none focus-visible:ring-1 focus-visible:ring-ring transition-colors"
          />
        </div>
      </div>
      <div className="flex-1 overflow-y-auto -mx-2 px-2 divide-y divide-border/30">
        {filtered.length === 0 ? (
          <EmptyTab icon={Users} label="No contacts with phone numbers" />
        ) : (
          filtered.map((c) => (
            <button
              key={c.id}
              onClick={() => onDial(c.phone)}
              className="w-full flex items-center gap-3 py-2 px-2 hover:bg-muted/40 rounded-lg text-left cursor-pointer transition-colors"
            >
              <div className="w-8 h-8 rounded-full bg-surface-3 text-ink-2 text-[10px] font-semibold flex items-center justify-center flex-shrink-0">
                {((c.first_name || "")[0] || "") + ((c.last_name || "")[0] || "")}
              </div>
              <div className="flex flex-col min-w-0">
                <span className="text-xs font-semibold text-foreground truncate">
                  {c.first_name} {c.last_name}
                </span>
                <span className="text-[10px] text-muted-foreground font-mono">{c.phone}</span>
              </div>
            </button>
          ))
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

  if (voicemails === null) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 aria-hidden="true" className="w-5 h-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      {/* Voicemails Header */}
      <div className="flex items-center justify-between pb-2 mb-1 border-b border-border/40 px-1">
        <div className="flex items-center gap-1.5">
          <Voicemail aria-hidden="true" className="w-3.5 h-3.5 text-primary" />
          <span className="text-xs font-semibold text-foreground">Voicemails</span>
          <span className="text-[10px] px-1.5 py-0.2 bg-muted text-muted-foreground rounded-full font-mono">
            {voicemails.length}
          </span>
        </div>
        <button aria-label="Refresh voicemails"
          type="button"
          onClick={loadVoicemails}
          disabled={refreshing}
          title="Refresh voicemails"
          className="p-1 hover:bg-muted rounded text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
        >
          <RefreshCw aria-hidden="true" className={cn("w-3 h-3", refreshing && "animate-spin")} />
        </button>
      </div>

      {voicemails.length === 0 ? (
        <EmptyTab icon={Voicemail} label="No voicemails received yet" />
      ) : (
        <div className="flex-1 overflow-y-auto divide-y divide-border/30 -mx-2 px-2">
          {voicemails.map((vm) => {
            const open = openId === vm.id;
            const number = vm.from_number || vm.to_number;
            return (
              <div key={vm.id} className="py-2 px-2 hover:bg-muted/30 rounded-lg transition-colors">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setOpenId(open ? null : vm.id)}
                    className="flex-1 min-w-0 text-left cursor-pointer group"
                  >
                    <p className="text-xs font-semibold text-foreground truncate group-hover:text-primary transition-colors">
                      {vm.contact_name || number || "Unknown caller"}
                    </p>
                    <p className="text-[10px] text-muted-foreground">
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
                    </p>
                  </button>
                  {number && onDial && (
                    <button aria-label={`Call back ${number}`}
                      type="button"
                      onClick={() => onDial(number)}
                      title={`Call back ${number}`}
                      className="p-1.5 rounded-full hover:bg-emerald-500/10 text-emerald-400 transition-colors cursor-pointer"
                    >
                      <Phone aria-hidden="true" className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
                {open && <RecordingPlayer recording={vm} compact autoLoad className="mt-2" />}
              </div>
            );
          })}
        </div>
      )}

      {onViewAll && (
        <div className="pt-2 border-t border-border/40 mt-auto">
          <button
            type="button"
            onClick={onViewAll}
            className="w-full py-1.5 text-[11px] font-semibold text-blue-400 hover:bg-blue-500/6 rounded-lg transition-colors cursor-pointer text-center"
          >
            View all recordings
          </button>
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

  const clearQueue = () => {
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

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 aria-hidden="true" className="w-5 h-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      {/* Top action toolbar */}
      <div className="flex items-center justify-between pb-2 mb-1 border-b border-border/40 px-1">
        <div className="flex items-center gap-1.5">
          <List aria-hidden="true" className="w-3.5 h-3.5 text-primary" />
          <span className="text-xs font-semibold text-foreground">Call Queue</span>
          <span className="text-[10px] px-1.5 py-0.2 bg-primary/10 text-primary font-semibold rounded-full font-mono">
            {queue.length}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={importMissedCalls}
            disabled={importing}
            title="Import missed calls as callbacks"
            className="p-1 hover:bg-muted text-ink-2 hover:text-foreground rounded flex items-center gap-1 text-[10px] font-semibold transition-colors cursor-pointer"
          >
            <RefreshCw aria-hidden="true" className={cn("w-3 h-3 text-blue-400", importing && "animate-spin")} />
            <span className="hidden sm:inline">Import Missed</span>
          </button>
          <button
            type="button"
            onClick={() => setShowAddDrawer((s) => !s)}
            title="Add contact to queue"
            className="p-1 hover:bg-muted text-ink-2 hover:text-foreground rounded flex items-center gap-1 text-[10px] font-semibold transition-colors cursor-pointer"
          >
            <Plus aria-hidden="true" className="w-3 h-3 text-emerald-400" />
            <span>Add</span>
          </button>
          {queue.length > 0 && (
            <button aria-label="Clear entire queue"
              type="button"
              onClick={clearQueue}
              title="Clear entire queue"
              className="p-1 hover:bg-red-500/10 text-ink-3 hover:text-red-400 rounded transition-colors cursor-pointer"
            >
              <Trash2 aria-hidden="true" className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {/* Add to Queue Drawer / Inline Panel */}
      {showAddDrawer && (
        <div className="p-2 mb-2 bg-surface-2 border border-line rounded-xl space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-ink-2 flex items-center gap-1">
              <UserPlus aria-hidden="true" className="w-3 h-3 text-primary" /> Add to Queue
            </span>
            <button aria-label="Close"
              type="button"
              onClick={() => {
                setShowAddDrawer(false);
                setSearchQuery("");
                setManualName("");
                setManualPhone("");
              }}
              className="p-0.5 text-ink-3 hover:text-ink-2 rounded"
            >
              <X aria-hidden="true" className="w-3 h-3" />
            </button>
          </div>

          {/* Quick Contact Search */}
          <div className="relative">
            <Search aria-hidden="true" className="w-3 h-3 text-muted-foreground absolute left-2 top-1/2 -translate-y-1/2" />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search contacts by name or phone…"
              className="w-full pl-7 pr-2 py-1 text-xs bg-surface-1 border border-line rounded-md outline-none focus:border-primary focus-visible:ring-1 focus-visible:ring-primary font-sans"
            />
          </div>

          {/* Contact Matches */}
          {filteredContacts.length > 0 && (
            <div className="divide-y divide-line bg-surface-1 rounded-md border border-line max-h-28 overflow-y-auto">
              {filteredContacts.map((c) => (
                <div
                  key={c.id}
                  className="flex items-center justify-between px-2 py-1 hover:bg-surface-2 text-left text-xs"
                >
                  <div className="min-w-0 flex-1 mr-2">
                    <p className="font-semibold text-ink truncate">
                      {c.first_name} {c.last_name}
                    </p>
                    <p className="text-[10px] text-muted-foreground font-mono">{c.phone}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      addToQueue({
                        name: `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.phone,
                        phone: c.phone,
                        reason: "Contact List",
                      });
                      setSearchQuery("");
                    }}
                    className="px-2 py-0.5 bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-semibold rounded cursor-pointer"
                  >
                    + Add
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Manual Input Fallback */}
          <div className="flex gap-1 pt-1 border-t border-line/60">
            <input
              value={manualName}
              onChange={(e) => setManualName(e.target.value)}
              placeholder="Name (optional)"
              className="w-1/2 px-2 py-1 text-xs bg-surface-1 border border-line rounded-md outline-none focus-visible:ring-1 focus-visible:ring-primary font-sans"
            />
            <input
              type="tel"
              autoComplete="off"
              value={manualPhone}
              onChange={(e) => setManualPhone(e.target.value.replace(/[^0-9+*#]/g, ""))}
              placeholder="Phone number"
              className="w-1/2 px-2 py-1 text-xs bg-surface-1 border border-line rounded-md outline-none focus-visible:ring-1 focus-visible:ring-primary font-mono"
            />
            <button
              type="button"
              disabled={!manualPhone}
              onClick={() => {
                addToQueue({ name: manualName.trim() || manualPhone, phone: manualPhone, reason: "Manual Entry" });
                setManualName("");
                setManualPhone("");
              }}
              className="px-2 py-1 bg-primary text-white text-xs font-semibold rounded-md disabled:opacity-40 cursor-pointer flex-shrink-0"
            >
              Add
            </button>
          </div>
        </div>
      )}

      {/* Primary "Dial Next" action button if items exist */}
      {queue.length > 0 && (
        <div className="mb-2">
          <button
            type="button"
            onClick={handleDialNext}
            className="w-full flex items-center justify-center gap-2 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-semibold transition-[background-color,transform] cursor-pointer active:scale-98"
          >
            <PhoneCall aria-hidden="true" className="w-3.5 h-3.5" />
            <span>Dial Next ({queue[0].name || queue[0].phone})</span>
          </button>
        </div>
      )}

      {/* Queue items list */}
      {queue.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center text-center p-4">
          <div className="w-12 h-12 rounded-full bg-surface-3 flex items-center justify-center mb-3">
            <List aria-hidden="true" className="w-6 h-6 text-ink-3" />
          </div>
          <p className="text-xs font-semibold text-ink-2 mb-1">Queue is empty</p>
          <p className="text-[11px] text-muted-foreground mb-4 max-w-[220px]">
            Import missed calls or add contacts to queue for quick sequential dialing.
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={importMissedCalls}
              disabled={importing}
              className="px-2.5 py-1.5 bg-blue-500/10 hover:bg-blue-500/15 text-blue-300 text-xs font-semibold rounded-lg flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <RefreshCw aria-hidden="true" className={cn("w-3 h-3", importing && "animate-spin")} />
              <span>Import Missed</span>
            </button>
            <button
              type="button"
              onClick={() => setShowAddDrawer(true)}
              className="px-2.5 py-1.5 bg-emerald-500/10 hover:bg-emerald-500/15 text-emerald-300 text-xs font-semibold rounded-lg flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <Plus aria-hidden="true" className="w-3 h-3" />
              <span>Add Contact</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto divide-y divide-border/30 -mx-2 px-2">
          {queue.map((item, idx) => (
            <div
              key={item.id}
              className={cn(
                "py-2 px-2 rounded-lg transition-colors flex items-center justify-between gap-2 group",
                idx === 0 ? "bg-emerald-500/5 hover:bg-emerald-500/7" : "hover:bg-muted/30"
              )}
            >
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <span
                  className={cn(
                    "w-5 h-5 rounded-full text-[10px] font-semibold flex items-center justify-center flex-shrink-0 font-mono",
                    idx === 0 ? "bg-emerald-600 text-white" : "bg-surface-4 text-ink-2"
                  )}
                >
                  {idx + 1}
                </span>
                <div className="flex flex-col min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-semibold text-foreground truncate">{item.name}</span>
                    {item.reason && (
                      <span className="text-[9px] px-1 py-0.2 bg-surface-3 text-ink-2 rounded font-normal truncate">
                        {item.reason}
                      </span>
                    )}
                  </div>
                  <span className="text-[10px] text-muted-foreground font-mono">{item.phone}</span>
                </div>
              </div>

              <div className="flex items-center gap-1 flex-shrink-0">
                <button aria-label={`Dial ${item.name || item.phone}`}
                  type="button"
                  onClick={() => handleDialQueueItem(item)}
                  title={`Dial ${item.name || item.phone}`}
                  className="p-1.5 rounded-full bg-emerald-500/10 hover:bg-emerald-500/15 text-emerald-400 transition-colors cursor-pointer"
                >
                  <Phone aria-hidden="true" className="w-3.5 h-3.5" />
                </button>
                <button aria-label="Remove from queue"
                  type="button"
                  onClick={() => removeFromQueue(item.id)}
                  title="Remove from queue"
                  className="p-1.5 rounded-full hover:bg-surface-3 text-ink-3 hover:text-red-500 transition-colors cursor-pointer"
                >
                  <Trash2 aria-hidden="true" className="w-3 h-3" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}