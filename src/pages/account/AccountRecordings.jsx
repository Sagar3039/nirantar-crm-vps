import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  Mic, Voicemail, PhoneIncoming, PhoneOutgoing, Search, Trash2, Settings2, Loader2,
  ChevronDown, ChevronUp, ShieldAlert, X, User, Clock, ListMusic,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useAuth } from "@/lib/AuthContext";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import RecordingPlayer from "@/components/recordings/RecordingPlayer";
import RecordingSettingsPanel from "@/components/recordings/RecordingSettingsPanel";
import {
  canAccessRecordings, canManageRecordings, subscribeToRecordings, deleteRecordings, formatDuration,
} from "@/lib/recordingService";

const PAGE_SIZE = 40;
const DAY = 86400000;

const RANGES = [
  { value: "all", label: "All time" },
  { value: "today", label: "Today" },
  { value: "7", label: "Last 7 days" },
  { value: "30", label: "Last 30 days" },
  { value: "90", label: "Last 90 days" },
];

function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function formatWhen(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleString(undefined, {
    month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }),
    hour: "numeric", minute: "2-digit",
  });
}

const TRIGGER_LABEL = { manual: "Recorded by agent", auto: "Auto-recorded", voicemail: "Voicemail" };

function Chip({ active, onClick, children }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors cursor-pointer",
        active ? "bg-blue-600 text-white border-blue-600" : "bg-white text-muted-foreground border-border hover:bg-muted"
      )}
    >
      {children}
    </button>
  );
}

function Stat({ icon: Icon, label, value }) {
  return (
    <div className="bg-white border border-border rounded-xl px-4 py-3 flex items-center gap-3">
      <div className="w-9 h-9 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center flex-shrink-0">
        <Icon className="w-4 h-4" />
      </div>
      <div className="min-w-0">
        <p className="text-lg font-bold text-foreground leading-tight">{value}</p>
        <p className="text-xs text-muted-foreground">{label}</p>
      </div>
    </div>
  );
}

export default function AccountRecordings() {
  const { accountId } = useParams();
  const { user } = useAuth();
  const allowed = canAccessRecordings(user);
  const isAdmin = canManageRecordings(user);

  const [tab, setTab] = useState("recordings");
  const [recordings, setRecordings] = useState(null); // null = loading
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState("all");
  const [direction, setDirection] = useState("all");
  const [range, setRange] = useState("all");
  const [expandedId, setExpandedId] = useState(null);
  const [selected, setSelected] = useState(() => new Set());
  const [visible, setVisible] = useState(PAGE_SIZE);
  const [confirmIds, setConfirmIds] = useState(null); // array of SIDs awaiting delete confirmation
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (!allowed || !accountId) return undefined;
    setRecordings(null);
    setError("");
    return subscribeToRecordings(
      accountId,
      (list) => setRecordings(list),
      (err) => {
        console.error("Recordings listener failed:", err);
        setError(err?.code === "permission-denied"
          ? "You don't have permission to view call recordings."
          : "Could not load recordings. Please refresh and try again.");
        setRecordings([]);
      }
    );
  }, [accountId, allowed]);

  // clear stale selection when the list changes underneath us
  useEffect(() => {
    if (!recordings) return;
    setSelected((prev) => {
      const ids = new Set(recordings.map((r) => r.id));
      const next = new Set([...prev].filter((id) => ids.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [recordings]);

  useEffect(() => setVisible(PAGE_SIZE), [search, kind, direction, range]);

  const filtered = useMemo(() => {
    if (!recordings) return [];
    const q = search.trim().toLowerCase();
    const qDigits = q.replace(/\D/g, "");
    const since = range === "all" ? 0 : range === "today" ? startOfToday() : Date.now() - Number(range) * DAY;
    return recordings.filter((r) => {
      if (kind !== "all" && (r.kind || "call") !== kind) return false;
      if (direction !== "all" && r.direction !== direction) return false;
      if (since && new Date(r.created_date).getTime() < since) return false;
      if (q) {
        const hay = [r.contact_name, r.from_number, r.to_number, r.started_by_email].filter(Boolean).join(" ").toLowerCase();
        const digits = [r.from_number, r.to_number].filter(Boolean).join(" ").replace(/\D/g, "");
        if (!hay.includes(q) && !(qDigits.length >= 3 && digits.includes(qDigits))) return false;
      }
      return true;
    });
  }, [recordings, search, kind, direction, range]);

  const stats = useMemo(() => {
    const list = recordings || [];
    return {
      total: list.length,
      voicemails: list.filter((r) => r.kind === "voicemail").length,
      seconds: list.reduce((sum, r) => sum + (Number(r.duration_seconds) || 0), 0),
    };
  }, [recordings]);

  const shown = filtered.slice(0, visible);
  const allShownSelected = shown.length > 0 && shown.every((r) => selected.has(r.id));
  const filtersActive = search || kind !== "all" || direction !== "all" || range !== "all";

  const toggleSelect = (id) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const toggleSelectAll = () =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (allShownSelected) shown.forEach((r) => next.delete(r.id));
      else shown.forEach((r) => next.add(r.id));
      return next;
    });

  const confirmDelete = async () => {
    const ids = confirmIds || [];
    setDeleting(true);
    try {
      let deleted = 0;
      const failed = [];
      // the server caps one request at 100 recordings
      for (let i = 0; i < ids.length; i += 100) {
        const res = await deleteRecordings(accountId, ids.slice(i, i + 100));
        deleted += res?.deleted || 0;
        failed.push(...(res?.failed || []));
      }
      if (deleted > 0) toast.success(`Deleted ${deleted} recording${deleted === 1 ? "" : "s"}`);
      if (failed.length > 0) toast.error(`${failed.length} recording${failed.length === 1 ? "" : "s"} could not be deleted. Try again.`);
      setSelected(new Set());
      if (ids.includes(expandedId)) setExpandedId(null);
    } catch (err) {
      toast.error(err?.message || "Could not delete recordings.");
    } finally {
      setDeleting(false);
      setConfirmIds(null);
    }
  };

  if (!allowed) {
    return (
      <div className="max-w-xl mx-auto mt-16 text-center px-6">
        <div className="w-14 h-14 rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center mx-auto mb-4">
          <ShieldAlert className="w-7 h-7" />
        </div>
        <h1 className="text-xl font-bold text-foreground">Call recordings are restricted</h1>
        <p className="text-sm text-muted-foreground mt-2">
          Ask an admin to give you the “Access Call Recordings” permission in Team settings.
        </p>
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
            <Mic className="w-6 h-6 text-blue-600" /> Call Recordings
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Listen to, download and manage your call recordings and voicemails.
          </p>
        </div>
        {isAdmin && (
          <div className="inline-flex bg-muted rounded-lg p-1">
            {[
              { id: "recordings", label: "Recordings", icon: ListMusic },
              { id: "settings", label: "Settings", icon: Settings2 },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={cn(
                  "px-3 py-1.5 rounded-md text-sm font-semibold flex items-center gap-1.5 cursor-pointer transition-colors",
                  tab === t.id ? "bg-white text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
                )}
              >
                <t.icon className="w-4 h-4" /> {t.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {tab === "settings" && isAdmin ? (
        <div className="bg-white border border-border rounded-2xl p-5 sm:p-6">
          <RecordingSettingsPanel accountId={accountId} />
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Stat icon={Mic} label="Recordings" value={recordings ? stats.total : "—"} />
            <Stat icon={Clock} label="Total recorded time" value={recordings ? formatDuration(stats.seconds) : "—"} />
            <Stat icon={Voicemail} label="Voicemails" value={recordings ? stats.voicemails : "—"} />
          </div>

          <div className="bg-white border border-border rounded-2xl p-3 sm:p-4 space-y-3">
            <div className="relative">
              <Search className="w-4 h-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by name or phone number…"
                className="w-full pl-9 pr-9 py-2 text-sm border border-border rounded-lg outline-none focus:ring-1 focus:ring-blue-500 bg-white"
              />
              {search && (
                <button type="button" onClick={() => setSearch("")} aria-label="Clear search" className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer">
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Chip active={kind === "all"} onClick={() => setKind("all")}>All</Chip>
              <Chip active={kind === "call"} onClick={() => setKind("call")}>Calls</Chip>
              <Chip active={kind === "voicemail"} onClick={() => setKind("voicemail")}>Voicemails</Chip>
              <span className="w-px h-5 bg-border mx-1 hidden sm:block" />
              <Chip active={direction === "inbound"} onClick={() => setDirection(direction === "inbound" ? "all" : "inbound")}>Inbound</Chip>
              <Chip active={direction === "outbound"} onClick={() => setDirection(direction === "outbound" ? "all" : "outbound")}>Outbound</Chip>
              <select
                value={range}
                onChange={(e) => setRange(e.target.value)}
                aria-label="Date range"
                className="ml-auto text-xs font-semibold border border-border rounded-lg px-2.5 py-1.5 bg-white outline-none focus:ring-1 focus:ring-blue-500 cursor-pointer"
              >
                {RANGES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
              </select>
            </div>
          </div>

          {isAdmin && selected.size > 0 && (
            <div className="flex items-center justify-between gap-3 bg-blue-50 border border-blue-100 rounded-xl px-4 py-2.5">
              <span className="text-sm font-semibold text-blue-800">{selected.size} selected</span>
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => setSelected(new Set())} className="text-xs font-semibold text-blue-700 hover:underline cursor-pointer">Clear</button>
                <button
                  type="button"
                  onClick={() => setConfirmIds([...selected])}
                  className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Delete
                </button>
              </div>
            </div>
          )}

          {error && <p className="text-sm text-red-600 bg-red-50 border border-red-100 rounded-lg px-3 py-2">{error}</p>}

          <div className="bg-white border border-border rounded-2xl overflow-hidden">
            {recordings === null ? (
              <div className="flex justify-center py-16"><Loader2 className="w-6 h-6 animate-spin text-muted-foreground" /></div>
            ) : filtered.length === 0 ? (
              <div className="text-center py-16 px-6">
                <div className="w-12 h-12 rounded-2xl bg-muted flex items-center justify-center mx-auto mb-3">
                  <Mic className="w-6 h-6 text-muted-foreground" />
                </div>
                <p className="font-semibold text-foreground">
                  {filtersActive ? "No recordings match your filters" : "No recordings yet"}
                </p>
                <p className="text-sm text-muted-foreground mt-1 max-w-sm mx-auto">
                  {filtersActive
                    ? "Try clearing the search or widening the date range."
                    : "Press the Record button during a call in the dialer, or turn on automatic recording in Settings. Voicemails appear here too."}
                </p>
                {filtersActive && (
                  <button type="button" onClick={() => { setSearch(""); setKind("all"); setDirection("all"); setRange("all"); }} className="mt-3 text-sm font-semibold text-blue-600 hover:underline cursor-pointer">
                    Clear filters
                  </button>
                )}
              </div>
            ) : (
              <>
                {isAdmin && (
                  <div className="flex items-center gap-3 px-4 py-2 border-b border-border bg-muted/40 text-xs font-semibold text-muted-foreground">
                    <input type="checkbox" checked={allShownSelected} onChange={toggleSelectAll} aria-label="Select all" className="w-4 h-4 rounded cursor-pointer" />
                    <span>{filtered.length} recording{filtered.length === 1 ? "" : "s"}</span>
                  </div>
                )}
                <ul className="divide-y divide-border">
                  {shown.map((r) => {
                    const open = expandedId === r.id;
                    const isVm = r.kind === "voicemail";
                    const DirIcon = isVm ? Voicemail : r.direction === "inbound" ? PhoneIncoming : PhoneOutgoing;
                    const number = r.direction === "inbound" ? r.from_number : r.to_number;
                    const name = r.contact_name || number || "Unknown";
                    return (
                      <li key={r.id} className={cn(open && "bg-blue-50/30")}>
                        <div className="flex items-center gap-3 px-4 py-3">
                          {isAdmin && (
                            <input type="checkbox" checked={selected.has(r.id)} onChange={() => toggleSelect(r.id)} aria-label={`Select recording with ${name}`} className="w-4 h-4 rounded flex-shrink-0 cursor-pointer" />
                          )}
                          <button type="button" onClick={() => setExpandedId(open ? null : r.id)} className="flex-1 min-w-0 flex items-center gap-3 text-left cursor-pointer">
                            <div className={cn(
                              "w-9 h-9 rounded-full flex items-center justify-center flex-shrink-0",
                              isVm ? "bg-purple-50 text-purple-600" : r.direction === "inbound" ? "bg-emerald-50 text-emerald-600" : "bg-blue-50 text-blue-600"
                            )}>
                              <DirIcon className="w-4 h-4" />
                            </div>
                            <div className="min-w-0 flex-1">
                              <p className="text-sm font-semibold text-foreground truncate">{name}</p>
                              <p className="text-xs text-muted-foreground truncate">
                                {number && r.contact_name ? `${number} · ` : ""}{formatWhen(r.created_date)}
                              </p>
                            </div>
                            <div className="hidden sm:flex flex-col items-end gap-1 flex-shrink-0">
                              <span className="text-[11px] font-semibold text-muted-foreground bg-muted rounded-full px-2 py-0.5">
                                {TRIGGER_LABEL[r.trigger] || "Recording"}
                              </span>
                              {r.started_by_email && <span className="text-[11px] text-muted-foreground flex items-center gap-1"><User className="w-3 h-3" />{r.started_by_email}</span>}
                            </div>
                            <span className="text-sm font-mono text-foreground w-14 text-right flex-shrink-0">
                              {r.status === "completed" ? formatDuration(r.duration_seconds) : "…"}
                            </span>
                            {open ? <ChevronUp className="w-4 h-4 text-muted-foreground flex-shrink-0" /> : <ChevronDown className="w-4 h-4 text-muted-foreground flex-shrink-0" />}
                          </button>
                          {isAdmin && (
                            <button type="button" onClick={() => setConfirmIds([r.id])} title="Delete recording" aria-label="Delete recording" className="p-1.5 rounded-md text-muted-foreground hover:text-red-600 hover:bg-red-50 flex-shrink-0 cursor-pointer">
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                        {open && (
                          <div className="px-4 pb-4 pl-4 sm:pl-16 space-y-2">
                            <RecordingPlayer recording={r} />
                            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                              {r.channels === 2 && <span>Stereo — agent and customer on separate channels</span>}
                              {r.contact_id && (
                                <Link to={`/account/${accountId}/contacts/${r.contact_id}`} className="font-semibold text-blue-600 hover:underline">
                                  Open contact
                                </Link>
                              )}
                            </div>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
                {filtered.length > visible && (
                  <div className="p-3 border-t border-border text-center">
                    <button type="button" onClick={() => setVisible((v) => v + PAGE_SIZE)} className="text-sm font-semibold text-blue-600 hover:underline cursor-pointer">
                      Show more ({filtered.length - visible} remaining)
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
          {recordings && recordings.length >= 500 && (
            <p className="text-xs text-muted-foreground text-center">Showing your 500 most recent recordings.</p>
          )}
        </>
      )}

      <AlertDialog open={Boolean(confirmIds)} onOpenChange={(o) => !o && !deleting && setConfirmIds(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Delete {confirmIds?.length === 1 ? "this recording" : `${confirmIds?.length} recordings`}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              The audio is permanently deleted, including from Twilio. This can't be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={deleting}
              onClick={(e) => { e.preventDefault(); confirmDelete(); }}
              className="bg-red-600 hover:bg-red-700 text-white"
            >
              {deleting ? <Loader2 className="w-4 h-4 animate-spin" /> : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
