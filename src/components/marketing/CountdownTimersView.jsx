import { useState, useEffect } from "react";
import {
  Timer,
  Plus,
  Copy,
  Check,
  Flame,
  Clock,
  Trash2,
  X,
  Code2,
} from "lucide-react";
import {
  collection,
  query,
  where,
  getDocs,
  addDoc,
  deleteDoc,
  doc,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import { functionsBaseUrl } from "@/lib/functionsBaseUrl";
import { Button } from "@/components/ui/button";
import { EmptyState, StatCard, StatGrid } from "@/components/app/kit";
import { toast } from "sonner";

// Same clamp and storage key as the embed page (functions/src/tracking.js timerPage): an evergreen timer
// stores each visitor's own deadline under "nrt_<timerId>" the first time they see it.
const evergreenMinutes = (timer) => Math.min(Math.max(Number(timer.duration_minutes) || 60, 1), 60 * 24 * 90);
const evergreenKey = (id) => `nrt_${id}`;

/** This browser's per-visitor deadline for an evergreen timer (starts it on first view, like the embed). */
function evergreenEnd(timer, now) {
  let end = NaN;
  try {
    end = Number(window.localStorage.getItem(evergreenKey(timer.id)));
  } catch {
    /* storage blocked */
  }
  if (!Number.isFinite(end) || end <= 0) {
    end = now + evergreenMinutes(timer) * 60000;
    try {
      window.localStorage.setItem(evergreenKey(timer.id), String(end));
    } catch {
      /* storage blocked: preview just restarts on reload */
    }
  }
  return end;
}

const embedSnippet = (id) => `<iframe src="${functionsBaseUrl()}/countdownTimer/${id}" width="100%" height="90" frameborder="0" scrolling="no" title="Countdown timer"></iframe>`;

export default function CountdownTimersView({ accountId }) {
  const [timers, setTimers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [embedModalTimer, setEmbedModalTimer] = useState(null);
  const [copiedId, setCopiedId] = useState(null);
  // Re-render every second so the countdowns actually count down.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!timers.length) return undefined;
    const h = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(h);
  }, [timers.length]);

  const restartPreview = (timer) => {
    try {
      window.localStorage.removeItem(evergreenKey(timer.id));
    } catch {
      /* ignore */
    }
    setNow(Date.now());
  };

  // Form State
  const [newTitle, setNewTitle] = useState("");
  const [newType, setNewType] = useState("fixed");
  const [newEndDate, setNewEndDate] = useState("");
  const [newMinutes, setNewMinutes] = useState(60);
  const [newRedirectUrl, setNewRedirectUrl] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!accountId) return;
    loadTimers();
  }, [accountId]);

  const loadTimers = async () => {
    setLoading(true);
    try {
      const q = query(
        collection(db, "CountdownTimer"),
        where("sub_account_id", "==", accountId)
      );
      const snap = await getDocs(q);
      setTimers(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    } catch (err) {
      console.error("Error loading countdown timers:", err);
    } finally {
      setLoading(false);
    }
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    if (!newTitle.trim()) {
      toast.error("Please enter a timer title");
      return;
    }
    setSubmitting(true);
    try {
      let targetEnd = null;
      if (newType === "fixed") {
        const when = new Date(newEndDate); // datetime-local = the browser's time zone; stored as an absolute instant
        if (Number.isNaN(when.getTime()) || when.getTime() <= Date.now()) {
          toast.error("Choose an expiration date and time in the future.");
          setSubmitting(false);
          return;
        }
        targetEnd = when.toISOString();
      } else if (!(Number(newMinutes) >= 1)) {
        toast.error("Enter how many minutes each visitor gets.");
        setSubmitting(false);
        return;
      }
      let redirect = newRedirectUrl.trim();
      if (redirect && !/^https?:\/\//i.test(redirect)) {
        toast.error("The expiry link must start with http:// or https://");
        setSubmitting(false);
        return;
      }
      const newTimer = {
        sub_account_id: accountId,
        title: newTitle.trim(),
        type: newType,
        endDate: targetEnd,
        duration_minutes: newType === "evergreen" ? Math.round(Number(newMinutes)) : null,
        redirectUrl: redirect,
        status: "active",
        theme: "dark",
        created_at: new Date().toISOString(),
      };
      const docRef = await addDoc(collection(db, "CountdownTimer"), newTimer);
      setTimers((prev) => [{ id: docRef.id, ...newTimer }, ...prev]);
      toast.success("Countdown timer created");
      setNewTitle("");
      setNewEndDate("");
      setNewRedirectUrl("");
      setShowCreateModal(false);
    } catch (err) {
      console.error("Failed to create timer:", err);
      toast.error("Could not create timer");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (id) => {
    try {
      await deleteDoc(doc(db, "CountdownTimer", id));
      setTimers((prev) => prev.filter((t) => t.id !== id));
      toast.success("Timer removed");
    } catch (err) {
      console.error(err);
      toast.error("Could not delete timer");
    }
  };

  const handleCopyEmbed = (timer) => {
    const embedCode = embedSnippet(timer.id);
    navigator.clipboard.writeText(embedCode);
    setCopiedId(timer.id);
    toast.success("Embed HTML code copied to clipboard");
    setTimeout(() => setCopiedId(null), 2000);
  };

  // Evergreen timers never expire for everyone at once: each visitor has their own deadline.
  const activeCount = timers.filter((t) => {
    if (t.type === "evergreen") return t.status === "active";
    const end = Date.parse(t.endDate);
    return t.status === "active" && Number.isFinite(end) && end > now;
  }).length;

  const expiredCount = timers.length - activeCount;

  return (
    <div className="flex flex-col gap-6">
      {/* Header & Stats */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-[72ch] text-[13px] text-ink-3">Countdown widgets you can embed in emails and landing pages.</p>
        <Button
          onClick={() => setShowCreateModal(true)}
          size="sm"
        >
          <Plus aria-hidden="true" className="w-3.5 h-3.5" /> Create Timer
        </Button>
      </div>

      {/* KPI Cards */}
      <StatGrid className="lg:grid-cols-3">
        <StatCard label="Total Timers" value={timers.length} />
        <StatCard label="Active Campaigns" icon={Flame} value={activeCount} />
        <StatCard label="Expired Timers" icon={Clock} value={expiredCount} />
      </StatGrid>

      {/* Loading state or Empty State or Timers Grid */}
      {loading ? (
        <p className="py-12 text-center text-[13px] text-ink-3">Loading countdown timers…</p>
      ) : timers.length === 0 ? (
        <section className="panel">
          <EmptyState
            icon={Timer}
            title="No countdown timers yet"
            body="Create a timer and paste its embed code into an email or landing page."
            action={
              <Button size="sm" variant="outline" onClick={() => setShowCreateModal(true)}>
                <Plus aria-hidden="true" /> Create Timer
              </Button>
            }
          />
        </section>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          {timers.map((timer) => {
            const isEvergreen = timer.type === "evergreen";
            const endMs = isEvergreen ? evergreenEnd(timer, now) : Date.parse(timer.endDate);
            const targetDate = new Date(endMs);
            const diffMs = Number.isFinite(endMs) ? Math.max(0, endMs - now) : 0;
            const days = Math.floor(diffMs / 86400000);
            const hours = Math.floor((diffMs % 86400000) / 3600000);
            const minutes = Math.floor((diffMs % 3600000) / 60000);
            const seconds = Math.floor((diffMs % 60000) / 1000);
            // An evergreen timer only "expires" for this preview, not for the campaign.
            const isExpired = !isEvergreen && diffMs === 0;

            return (
              <div
                key={timer.id}
                className="panel flex flex-col justify-between p-4"
              >
                <div>
                  <div className="flex items-start justify-between gap-2 mb-3">
                    <h4 className="font-semibold text-sm text-ink">{timer.title}</h4>
                    <span
                      className={`text-[11px] px-2 py-0.5 rounded-full font-medium capitalize ${
                        isExpired
                          ? "bg-surface-3 text-ink-3"
                          : "bg-emerald-500/15 text-emerald-300"
                      }`}
                    >
                      {isExpired ? "Expired" : timer.type || "fixed"}
                    </span>
                  </div>

                  {/* Countdown Display */}
                  <div className="my-3">
                    <div className="grid grid-cols-4 gap-2 text-center">
                      <div className="bg-surface-1 rounded-lg p-2 border border-line">
                        <span className="text-[18px] font-semibold tabular-nums text-ink">{days}</span>
                        <p className="text-[11px] text-ink-3">Days</p>
                      </div>
                      <div className="bg-surface-1 rounded-lg p-2 border border-line">
                        <span className="text-[18px] font-semibold tabular-nums text-ink">{hours}</span>
                        <p className="text-[11px] text-ink-3">Hours</p>
                      </div>
                      <div className="bg-surface-1 rounded-lg p-2 border border-line">
                        <span className="text-[18px] font-semibold tabular-nums text-ink">{minutes}</span>
                        <p className="text-[11px] text-ink-3">Mins</p>
                      </div>
                      <div className="bg-surface-1 rounded-lg p-2 border border-line">
                        <span className="text-[18px] font-semibold tabular-nums text-ink">{seconds}</span>
                        <p className="text-[11px] text-ink-3">Secs</p>
                      </div>
                    </div>
                  </div>

                  {isEvergreen ? (
                    <p className="flex items-center justify-between gap-2 text-[11px] text-ink-3">
                      <span className="truncate">
                        {evergreenMinutes(timer)} min per visitor · your preview{diffMs === 0 ? " has ended" : ""}
                      </span>
                      <button
                        type="button"
                        onClick={() => restartPreview(timer)}
                        className="shrink-0 rounded px-1 text-ink-2 transition-colors hover:text-ink"
                      >
                        Restart preview
                      </button>
                    </p>
                  ) : (
                    <p className="text-[11px] text-ink-3 truncate">
                      {Number.isFinite(endMs)
                        ? `Target: ${targetDate.toLocaleDateString()} ${targetDate.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
                        : "No deadline set"}
                    </p>
                  )}
                </div>

                <div className="pt-3 border-t border-line flex items-center justify-between gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => handleCopyEmbed(timer)}
                    className="rounded-xl text-xs gap-1.5 h-8"
                  >
                    {copiedId === timer.id ? (
                      <>
                        <Check aria-hidden="true" className="w-3.5 h-3.5 text-emerald-400" /> Copied
                      </>
                    ) : (
                      <>
                        <Copy aria-hidden="true" className="w-3.5 h-3.5" /> Copy Code
                      </>
                    )}
                  </Button>

                  <div className="flex items-center gap-1">
                    <button aria-label="View Embed Code"
                      type="button"
                      onClick={() => setEmbedModalTimer(timer)}
                      className="p-1.5 text-ink-3 hover:text-ink rounded-lg transition-colors"
                      title="View Embed Code"
                    >
                      <Code2 aria-hidden="true" className="w-4 h-4" />
                    </button>
                    <button aria-label="Delete Timer"
                      type="button"
                      onClick={() => handleDelete(timer.id)}
                      className="p-1.5 text-ink-3 hover:text-destructive rounded-lg transition-colors"
                      title="Delete Timer"
                    >
                      <Trash2 aria-hidden="true" className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Create Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-surface-1 w-full max-w-md rounded-xl p-6 border border-line animate-in fade-in zoom-in-95">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-[15px] font-semibold text-ink">Create Countdown Timer</h3>
              <button aria-label="Close"
                onClick={() => setShowCreateModal(false)}
                className="text-ink-3 hover:text-ink p-1 rounded-lg"
              >
                <X aria-hidden="true" className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreate} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-ink mb-1">Timer Name</label>
                <input
                  type="text"
                  required
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  className="w-full border border-line rounded-xl px-3 py-2 text-sm bg-canvas focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50"
                  placeholder="e.g. Flash Sale 48-Hour Timer"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-ink mb-1">Timer Type</label>
                <select
                  value={newType}
                  onChange={(e) => setNewType(e.target.value)}
                  className="w-full border border-line rounded-xl px-3 py-2 text-sm bg-canvas focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50"
                >
                  <option value="fixed">Fixed Date / Deadline (All visitors share same deadline)</option>
                  <option value="evergreen">Evergreen / Per-visitor (starts when each visitor first sees it)</option>
                </select>
              </div>

              {newType === "evergreen" ? (
              <div>
                <label className="block text-xs font-medium text-ink mb-1">Minutes each visitor gets</label>
                <input type="number" min="1" max="129600" value={newMinutes} onChange={(e) => setNewMinutes(e.target.value)} className="w-full border border-line rounded-xl px-3 py-2 text-sm bg-canvas focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50" />
                <p className="text-[11px] text-ink-3 mt-1">The clock starts on a visitor's first view and is remembered in their browser.</p>
              </div>
              ) : (
              <div>
                <label className="block text-xs font-medium text-ink mb-1">Expiration Date & Time</label>
                <input
                  type="datetime-local"
                  required
                  value={newEndDate}
                  onChange={(e) => setNewEndDate(e.target.value)}
                  className="w-full border border-line rounded-xl px-3 py-2 text-sm bg-canvas focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50"
                />
              </div>
              )}

              <div>
                <label className="block text-xs font-medium text-ink mb-1">Redirect URL on Expiry (Optional)</label>
                <input
                  type="url"
                  value={newRedirectUrl}
                  onChange={(e) => setNewRedirectUrl(e.target.value)}
                  className="w-full border border-line rounded-xl px-3 py-2 text-sm bg-canvas focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50"
                  placeholder="https://yourdomain.com/expired-page"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-line">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setShowCreateModal(false)}
                  className="rounded-xl"
                >
                  Cancel
                </Button>
                <Button type="submit" size="sm" disabled={submitting} className="rounded-xl">
                  {submitting ? "Creating…" : "Create Timer"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Embed Code Modal */}
      {embedModalTimer && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-surface-1 w-full max-w-lg rounded-xl p-6 border border-line animate-in fade-in zoom-in-95">
            <div className="flex justify-between items-center mb-3">
              <h3 className="text-[15px] font-semibold text-ink flex items-center gap-2">
                <Code2 aria-hidden="true" className="w-4 h-4 text-primary" /> Embed HTML Code
              </h3>
              <button aria-label="Close"
                onClick={() => setEmbedModalTimer(null)}
                className="text-ink-3 hover:text-ink p-1 rounded-lg"
              >
                <X aria-hidden="true" className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-ink-3 mb-3">
              Paste this iframe into a web page or landing page. Email apps do not run scripts, so in emails link to a page that shows the timer instead:
            </p>
            <div className="bg-surface-3 p-3 rounded-xl border border-line font-mono text-xs break-all select-all text-ink">
              {embedSnippet(embedModalTimer.id)}
            </div>
            <div className="mt-4 flex justify-end">
              <Button
                size="sm"
                onClick={() => {
                  handleCopyEmbed(embedModalTimer);
                  setEmbedModalTimer(null);
                }}
              >
                Copy & Close
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
