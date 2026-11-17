import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  Mic, Voicemail, PhoneIncoming, PhoneOutgoing, Search, Trash2, Settings2, Loader2,
  ChevronDown, ChevronUp, X, User, Clock, ListMusic,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useAuth } from "@/lib/AuthContext";
import { getScopedUser } from "@/lib/permissions";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import AccessWall from "@/components/access/AccessWall";
import { Input } from "@/components/ui/input";
import { Page, PageHeader, PageTabs, Section, Segmented, StatCard, StatGrid, EmptyState, Toolbar } from "@/components/app/kit";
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

export default function AccountRecordings() {
  const { accountId } = useParams();
  const { user } = useAuth();
  // Same scoped role / permissions the sidebar uses (subaccount_access[accountId] wins over the global profile).
  const scopedUser = useMemo(() => getScopedUser(user, accountId), [user, accountId]);
  const allowed = canAccessRecordings(scopedUser);
  const isAdmin = canManageRecordings(scopedUser);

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
      <AccessWall
        label="Call Recordings"
        requestKey="recordings"
        accountId={accountId}
        icon={ListMusic}
        reason="Listening to call recordings isn’t part of your role."
        help="An account admin can grant 'Access Call Recordings' in Settings > My Staff."
      />
    );
  }

  const clearFilters = () => { setSearch(""); setKind("all"); setDirection("all"); setRange("all"); };
  const selectCls =
    "h-8 rounded-lg border border-line bg-surface-1 px-2.5 text-[12.5px] font-medium text-ink-2 transition-colors hover:border-line-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

  return (
    <Page>
      <PageHeader
        title="Call Recordings"
        description="Listen to, download and manage call recordings and voicemails."
      >
        {isAdmin && (
          <PageTabs
            items={[
              { key: "recordings", label: "Recordings", icon: ListMusic, count: recordings ? stats.total : undefined },
              { key: "settings", label: "Settings", icon: Settings2 },
            ]}
            value={tab}
            onChange={setTab}
          />
        )}
      </PageHeader>

      {tab === "settings" && isAdmin ? (
        <Section title="Recording Settings" description="Choose what gets recorded and who can hear it.">
          <RecordingSettingsPanel accountId={accountId} />
        </Section>
      ) : (
        <>
          <StatGrid className="lg:grid-cols-3">
            <StatCard icon={Mic} label="Recordings" value={recordings ? stats.total : "—"} />
            <StatCard icon={Clock} label="Recorded Time" value={recordings ? formatDuration(stats.seconds) : "—"} />
            <StatCard icon={Voicemail} label="Voicemails" value={recordings ? stats.voicemails : "—"} className="col-span-2 lg:col-span-1" />
          </StatGrid>

          {error && (
            <p role="alert" className="rounded-xl border border-red-500/25 bg-red-500/10 px-4 py-3 text-[13px] text-red-300">{error}</p>
          )}

          <Section flush>
            <Toolbar className="border-b border-line px-5 py-3">
              <div className="relative w-full sm:w-72">
                <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-4" />
                <Input
                  type="search"
                  autoComplete="off"
                  aria-label="Search recordings"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search name or number…"
                  className="h-8 pl-9 pr-8"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch("")}
                    aria-label="Clear search"
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-ink-4 transition-colors hover:text-ink"
                  >
                    <X aria-hidden="true" className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
                <Segmented
                  items={[{ key: "all", label: "All" }, { key: "call", label: "Calls" }, { key: "voicemail", label: "Voicemails" }]}
                  value={kind}
                  onChange={setKind}
                />
                <Segmented
                  items={[{ key: "all", label: "Any Direction" }, { key: "inbound", label: "Inbound" }, { key: "outbound", label: "Outbound" }]}
                  value={direction}
                  onChange={setDirection}
                />
                <select value={range} onChange={(e) => setRange(e.target.value)} aria-label="Date range" className={selectCls}>
                  {RANGES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
                </select>
              </div>
            </Toolbar>

            {isAdmin && selected.size > 0 && (
              <div className="flex items-center justify-between gap-3 border-b border-line bg-surface-2 px-5 py-2">
                <span className="text-[13px] font-medium text-ink">{selected.size} selected</span>
                <div className="flex items-center gap-1.5">
                  <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>Clear</Button>
                  <Button variant="destructive" size="sm" onClick={() => setConfirmIds([...selected])}>
                    <Trash2 aria-hidden="true" />
                    Delete Selected
                  </Button>
                </div>
              </div>
            )}

            {recordings === null ? (
              <ul className="divide-y divide-line" aria-label="Loading…">
                {[0, 1, 2, 3].map((i) => (
                  <li key={i} className="flex items-center gap-3 px-5 py-3.5">
                    <div className="h-4 w-4 animate-pulse rounded bg-surface-3" />
                    <div className="h-3 w-48 animate-pulse rounded bg-surface-3" />
                    <div className="ml-auto h-3 w-12 animate-pulse rounded bg-surface-3" />
                  </li>
                ))}
              </ul>
            ) : filtered.length === 0 ? (
              <EmptyState
                icon={Mic}
                title={filtersActive ? "No recordings match these filters" : "No recordings yet"}
                body={
                  filtersActive
                    ? "Clear the search or pick a wider date range."
                    : "Press Record during a call in the dialer, or turn on automatic recording in Settings. Voicemails show up here too."
                }
                action={filtersActive ? <Button variant="outline" size="sm" onClick={clearFilters}>Clear Filters</Button> : null}
              />
            ) : (
              <>
                {isAdmin && (
                  <div className="flex items-center gap-3 border-b border-line px-5 py-2 text-[12px] font-medium text-ink-3">
                    <input type="checkbox" checked={allShownSelected} onChange={toggleSelectAll} aria-label="Select all shown recordings" className="h-4 w-4 cursor-pointer rounded accent-[#2563eb]" />
                    <span className="tabular-nums">{filtered.length} recording{filtered.length === 1 ? "" : "s"}</span>
                  </div>
                )}
                <ul className="divide-y divide-line">
                  {shown.map((r) => {
                    const open = expandedId === r.id;
                    const isVm = r.kind === "voicemail";
                    const DirIcon = isVm ? Voicemail : r.direction === "inbound" ? PhoneIncoming : PhoneOutgoing;
                    const number = r.direction === "inbound" ? r.from_number : r.to_number;
                    const name = r.contact_name || number || "Unknown";
                    return (
                      <li key={r.id} className={cn("transition-colors", open ? "bg-surface-2" : "hover:bg-surface-2")}>
                        <div className="flex items-center gap-3 px-5 py-2.5">
                          {isAdmin && (
                            <input type="checkbox" checked={selected.has(r.id)} onChange={() => toggleSelect(r.id)} aria-label={`Select recording with ${name}`} className="h-4 w-4 shrink-0 cursor-pointer rounded accent-[#2563eb]" />
                          )}
                          <button
                            type="button"
                            onClick={() => setExpandedId(open ? null : r.id)}
                            aria-expanded={open}
                            className="flex min-w-0 flex-1 items-center gap-3 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                          >
                            <DirIcon aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-4" />
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-[13.5px] font-medium text-ink">{name}</p>
                              <p className="truncate text-[12px] text-ink-3">
                                {number && r.contact_name ? `${number} · ` : ""}{formatWhen(r.created_date)}
                              </p>
                            </div>
                            <div className="hidden shrink-0 flex-col items-end gap-0.5 sm:flex">
                              <span className="text-[12px] text-ink-3">{TRIGGER_LABEL[r.trigger] || "Recording"}</span>
                              {r.started_by_email && (
                                <span className="flex items-center gap-1 text-[11.5px] text-ink-4">
                                  <User aria-hidden="true" className="h-3 w-3" />
                                  {r.started_by_email}
                                </span>
                              )}
                            </div>
                            <span className="w-14 shrink-0 text-right text-[13px] tabular-nums text-ink-2">
                              {r.status === "completed" ? formatDuration(r.duration_seconds) : "…"}
                            </span>
                            {open
                              ? <ChevronUp aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-4" />
                              : <ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-4" />}
                          </button>
                          {isAdmin && (
                            <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0 hover:text-red-300" onClick={() => setConfirmIds([r.id])} title="Delete recording" aria-label={`Delete recording with ${name}`}>
                              <Trash2 aria-hidden="true" />
                            </Button>
                          )}
                        </div>
                        {open && (
                          <div className="space-y-2 px-5 pb-4 sm:pl-12">
                            <RecordingPlayer recording={r} />
                            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-ink-3">
                              {r.channels === 2 && <span>Stereo: agent and customer on separate channels</span>}
                              {r.contact_id && (
                                <Link to={`/account/${accountId}/contacts/${r.contact_id}`} className="font-medium text-blue-300 hover:underline">
                                  Open Contact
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
                  <div className="flex justify-center border-t border-line p-2">
                    <Button variant="ghost" size="sm" onClick={() => setVisible((v) => v + PAGE_SIZE)}>
                      Show More ({filtered.length - visible} remaining)
                    </Button>
                  </div>
                )}
              </>
            )}
          </Section>
          {recordings && recordings.length >= 500 && (
            <p className="text-center text-[12px] text-ink-3">Showing the 500 most recent recordings.</p>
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
              className="bg-red-600 text-white hover:bg-red-700"
            >
              {deleting ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Page>
  );
}
