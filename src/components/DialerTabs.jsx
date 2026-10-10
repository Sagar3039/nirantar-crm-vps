import { useState, useEffect } from "react";
import { Phone, Search, Loader2, Clock, Voicemail, List, Users, Mic } from "lucide-react";
import { cn } from "@/lib/utils";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { formatCallDuration } from "@/lib/callUtils";
import { useAuth } from "@/lib/AuthContext";
import RecordingPlayer from "@/components/recordings/RecordingPlayer";
import { canAccessRecordings, subscribeToRecordings } from "@/lib/recordingService";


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
    <div className="flex flex-col items-center justify-center h-40 text-muted-foreground">
      <Icon className="w-8 h-8 mb-2 opacity-20" />
      <p className="text-xs">{label}</p>
    </div>
  );
}

export function RecentsTab({ accountId, onDial }) {
  const [calls, setCalls] = useState(null);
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
      <div className="flex justify-center p-4">
        <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
      </div>
    );
  if (calls.length === 0) return <EmptyTab icon={Clock} label="No recent calls" />;

  return (
    <div className="h-[260px] overflow-y-auto -mx-2 px-2">
      {calls.map((call) => {
        const number = (call.title || "").replace(/.*to /i, "").replace(/\D/g, "") || "";
        return (
          <button
            key={call.id}
            onClick={() => number && onDial(number)}
            className="w-full flex items-center justify-between py-2.5 px-2 border-b border-border/40 last:border-0 hover:bg-muted/30 rounded-lg transition-colors text-left"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div
                className={cn(
                  "w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0",
                  call.status === "missed" ? "bg-red-100 text-red-600" : "bg-green-100 text-green-600"
                )}
              >
                <Phone className="w-3.5 h-3.5" />
              </div>
              <div className="flex flex-col min-w-0">
                <span className="text-xs font-semibold text-foreground truncate max-w-[130px] flex items-center gap-1">
                  {call.contact_name || call.title?.replace("Outbound Call to ", "") || "Unknown"}
                  {call.has_recording && <Mic className="w-3 h-3 text-red-500 flex-shrink-0" title="Recorded" />}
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
                  "text-[9px] font-semibold uppercase tracking-wide",
                  call.status === "missed" ? "text-red-500" : "text-green-600"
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
          </button>
        );
      })}
    </div>
  );
}

export function ContactsTab({ accountId, onDial }) {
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
      <div className="flex justify-center p-4">
        <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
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
    <div className="flex flex-col h-[260px]">
      <div className="px-2 pb-2">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search contacts"
            className="w-full pl-8 pr-3 py-1.5 text-xs bg-muted rounded-lg outline-none"
          />
        </div>
      </div>
      <div className="flex-1 overflow-y-auto -mx-2 px-2">
        {filtered.length === 0 ? (
          <EmptyTab icon={Users} label="No contacts with phone numbers" />
        ) : (
          filtered.map((c) => (
            <button
              key={c.id}
              onClick={() => onDial(c.phone)}
              className="w-full flex items-center gap-3 py-2 px-2 border-b border-border/40 last:border-0 hover:bg-muted/30 rounded-lg text-left"
            >
              <div className="w-8 h-8 rounded-full bg-slate-200 text-slate-700 text-[10px] font-bold flex items-center justify-center flex-shrink-0">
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

export function VoicemailTab({ accountId, onDial, onViewAll }) {
  const { user } = useAuth();
  const allowed = canAccessRecordings(user);
  const [voicemails, setVoicemails] = useState(null); // null = loading
  const [openId, setOpenId] = useState(null);

  useEffect(() => {
    if (!allowed || !accountId) return undefined;
    setVoicemails(null);
    return subscribeToRecordings(
      accountId,
      (list) => setVoicemails(list.filter((r) => r.kind === "voicemail").slice(0, 30)),
      () => setVoicemails([]),
      200
    );
  }, [accountId, allowed]);

  if (!allowed) return <EmptyTab icon={Voicemail} label="Voicemails are visible to users with recording access" />;
  if (voicemails === null) {
    return (
      <div className="flex items-center justify-center h-40">
        <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (voicemails.length === 0) return <EmptyTab icon={Voicemail} label="No voicemails" />;

  return (
    <div className="max-h-72 overflow-y-auto">
      {voicemails.map((vm) => {
        const open = openId === vm.id;
        const number = vm.from_number || vm.to_number;
        return (
          <div key={vm.id} className="border-b border-border/40 px-3 py-2">
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => setOpenId(open ? null : vm.id)} className="flex-1 min-w-0 text-left cursor-pointer">
                <p className="text-xs font-semibold text-foreground truncate">{vm.contact_name || number || "Unknown caller"}</p>
                <p className="text-[10px] text-muted-foreground">
                  {vm.created_date ? new Date(vm.created_date).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : ""}
                  {vm.status === "completed" ? ` · ${formatCallDuration(vm.duration_seconds || 0)}` : ""}
                </p>
              </button>
              {number && onDial && (
                <button type="button" onClick={() => onDial(number)} title="Call back" className="p-1.5 rounded-full hover:bg-green-50 text-green-600 cursor-pointer">
                  <Phone className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            {open && <RecordingPlayer recording={vm} compact autoLoad className="mt-2" />}
          </div>
        );
      })}
      {onViewAll && (
        <button type="button" onClick={onViewAll} className="w-full py-2 text-[11px] font-bold text-blue-600 hover:bg-muted/50 cursor-pointer">
          View all recordings
        </button>
      )}
    </div>
  );
}

export function QueueTab() {
  return <EmptyTab icon={List} label="Queue is empty" />;
}