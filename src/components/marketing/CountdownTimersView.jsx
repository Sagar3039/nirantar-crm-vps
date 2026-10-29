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
import { toast } from "sonner";

const embedSnippet = (id) => `<iframe src="${functionsBaseUrl()}/countdownTimer/${id}" width="100%" height="90" frameborder="0" scrolling="no" title="Countdown timer"></iframe>`;

export default function CountdownTimersView({ accountId }) {
  const [timers, setTimers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [embedModalTimer, setEmbedModalTimer] = useState(null);
  const [copiedId, setCopiedId] = useState(null);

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

  const activeCount = timers.filter((t) => {
    const isPast = t.endDate ? new Date(t.endDate).getTime() < Date.now() : false;
    return t.status === "active" && !isPast;
  }).length;

  const expiredCount = timers.length - activeCount;

  return (
    <div className="space-y-6">
      {/* Header & Stats */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-foreground flex items-center gap-2">
            <Timer className="w-4 h-4 text-primary" /> Countdown Timers
          </h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            Boost conversions with urgency and scarcity countdown widgets for emails and landing pages
          </p>
        </div>
        <Button
          onClick={() => setShowCreateModal(true)}
          size="sm"
          className="rounded-xl text-xs font-medium gap-1.5 self-start sm:self-auto"
        >
          <Plus className="w-3.5 h-3.5" /> Create Timer
        </Button>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-card border border-border rounded-2xl p-4">
          <p className="text-xs text-muted-foreground font-medium">Total Timers</p>
          <p className="text-2xl font-bold text-foreground mt-1">{timers.length}</p>
        </div>
        <div className="bg-card border border-border rounded-2xl p-4">
          <p className="text-xs text-muted-foreground font-medium flex items-center gap-1.5">
            <Flame className="w-3.5 h-3.5 text-amber-500" /> Active Campaigns
          </p>
          <p className="text-2xl font-bold text-foreground mt-1">{activeCount}</p>
        </div>
        <div className="bg-card border border-border rounded-2xl p-4">
          <p className="text-xs text-muted-foreground font-medium flex items-center gap-1.5">
            <Clock className="w-3.5 h-3.5 text-blue-500" /> Expired Timers
          </p>
          <p className="text-2xl font-bold text-foreground mt-1">{expiredCount}</p>
        </div>
      </div>

      {/* Loading state or Empty State or Timers Grid */}
      {loading ? (
        <p className="text-center py-12 text-xs text-muted-foreground">Loading countdown timers...</p>
      ) : timers.length === 0 ? (
        <div className="bg-card border border-border rounded-2xl p-10 text-center space-y-3">
          <div className="w-12 h-12 rounded-2xl bg-primary/10 text-primary flex items-center justify-center mx-auto">
            <Timer className="w-6 h-6" />
          </div>
          <div>
            <h3 className="text-base font-semibold text-foreground">No countdown timers yet</h3>
            <p className="text-xs text-muted-foreground max-w-sm mx-auto mt-1">
              Create customizable countdown widgets to embed in email marketing campaigns, sales pages, and promotional funnels.
            </p>
          </div>
          <Button
            size="sm"
            onClick={() => setShowCreateModal(true)}
            className="rounded-xl text-xs font-medium gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" /> Create your first timer
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {timers.map((timer) => {
            const targetDate = new Date(timer.endDate);
            const diffMs = Math.max(0, targetDate.getTime() - Date.now());
            const days = Math.floor(diffMs / 86400000);
            const hours = Math.floor((diffMs % 86400000) / 3600000);
            const minutes = Math.floor((diffMs % 3600000) / 60000);
            const isExpired = diffMs === 0;

            return (
              <div
                key={timer.id}
                className="bg-card border border-border rounded-2xl p-5 hover:shadow-xs transition-shadow flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-start justify-between gap-2 mb-3">
                    <h4 className="font-semibold text-sm text-foreground">{timer.title}</h4>
                    <span
                      className={`text-[11px] px-2 py-0.5 rounded-full font-medium capitalize ${
                        isExpired
                          ? "bg-muted text-muted-foreground"
                          : "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300"
                      }`}
                    >
                      {isExpired ? "Expired" : timer.type || "fixed"}
                    </span>
                  </div>

                  {/* Countdown Display */}
                  <div className="bg-muted/50 border border-border/60 rounded-xl p-3 my-3">
                    <div className="grid grid-cols-3 gap-2 text-center">
                      <div className="bg-card rounded-lg p-2 border border-border/40">
                        <span className="text-lg font-bold text-foreground">{days}</span>
                        <p className="text-[10px] text-muted-foreground uppercase font-medium">Days</p>
                      </div>
                      <div className="bg-card rounded-lg p-2 border border-border/40">
                        <span className="text-lg font-bold text-foreground">{hours}</span>
                        <p className="text-[10px] text-muted-foreground uppercase font-medium">Hours</p>
                      </div>
                      <div className="bg-card rounded-lg p-2 border border-border/40">
                        <span className="text-lg font-bold text-foreground">{minutes}</span>
                        <p className="text-[10px] text-muted-foreground uppercase font-medium">Mins</p>
                      </div>
                    </div>
                  </div>

                  <p className="text-[11px] text-muted-foreground truncate">
                    Target: {targetDate.toLocaleDateString()} {targetDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </p>
                </div>

                <div className="pt-3 border-t border-border flex items-center justify-between gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => handleCopyEmbed(timer)}
                    className="rounded-xl text-xs gap-1.5 h-8"
                  >
                    {copiedId === timer.id ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-600" /> Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" /> Copy Code
                      </>
                    )}
                  </Button>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setEmbedModalTimer(timer)}
                      className="p-1.5 text-muted-foreground hover:text-foreground rounded-lg transition-colors"
                      title="View Embed Code"
                    >
                      <Code2 className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(timer.id)}
                      className="p-1.5 text-muted-foreground hover:text-destructive rounded-lg transition-colors"
                      title="Delete Timer"
                    >
                      <Trash2 className="w-4 h-4" />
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
        <div className="fixed inset-0 bg-black/50 backdrop-blur-xs flex items-center justify-center z-50 p-4">
          <div className="bg-card w-full max-w-md rounded-2xl p-6 shadow-xl border border-border animate-in fade-in zoom-in-95">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-base font-semibold text-foreground">Create Countdown Timer</h3>
              <button
                onClick={() => setShowCreateModal(false)}
                className="text-muted-foreground hover:text-foreground p-1 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreate} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-foreground mb-1">Timer Name</label>
                <input
                  type="text"
                  required
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-background focus:outline-hidden focus:ring-2 focus:ring-primary/50"
                  placeholder="e.g. Flash Sale 48-Hour Timer"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-foreground mb-1">Timer Type</label>
                <select
                  value={newType}
                  onChange={(e) => setNewType(e.target.value)}
                  className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-background focus:outline-hidden focus:ring-2 focus:ring-primary/50"
                >
                  <option value="fixed">Fixed Date / Deadline (All visitors share same deadline)</option>
                  <option value="evergreen">Evergreen / Per-visitor (starts when each visitor first sees it)</option>
                </select>
              </div>

              {newType === "evergreen" ? (
              <div>
                <label className="block text-xs font-medium text-foreground mb-1">Minutes each visitor gets</label>
                <input type="number" min="1" max="129600" value={newMinutes} onChange={(e) => setNewMinutes(e.target.value)} className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-background focus:outline-hidden focus:ring-2 focus:ring-primary/50" />
                <p className="text-[11px] text-muted-foreground mt-1">The clock starts on a visitor's first view and is remembered in their browser.</p>
              </div>
              ) : (
              <div>
                <label className="block text-xs font-medium text-foreground mb-1">Expiration Date & Time</label>
                <input
                  type="datetime-local"
                  required
                  value={newEndDate}
                  onChange={(e) => setNewEndDate(e.target.value)}
                  className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-background focus:outline-hidden focus:ring-2 focus:ring-primary/50"
                />
              </div>
              )}

              <div>
                <label className="block text-xs font-medium text-foreground mb-1">Redirect URL on Expiry (Optional)</label>
                <input
                  type="url"
                  value={newRedirectUrl}
                  onChange={(e) => setNewRedirectUrl(e.target.value)}
                  className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-background focus:outline-hidden focus:ring-2 focus:ring-primary/50"
                  placeholder="https://yourdomain.com/expired-page"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-border">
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
                  {submitting ? "Creating..." : "Create Timer"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Embed Code Modal */}
      {embedModalTimer && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-xs flex items-center justify-center z-50 p-4">
          <div className="bg-card w-full max-w-lg rounded-2xl p-6 shadow-xl border border-border animate-in fade-in zoom-in-95">
            <div className="flex justify-between items-center mb-3">
              <h3 className="text-base font-semibold text-foreground flex items-center gap-2">
                <Code2 className="w-4 h-4 text-primary" /> Embed HTML Code
              </h3>
              <button
                onClick={() => setEmbedModalTimer(null)}
                className="text-muted-foreground hover:text-foreground p-1 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-muted-foreground mb-3">
              Paste this iframe into a web page or landing page. Email apps do not run scripts, so in emails link to a page that shows the timer instead:
            </p>
            <div className="bg-muted p-3 rounded-xl border border-border font-mono text-xs break-all select-all text-foreground">
              {embedSnippet(embedModalTimer.id)}
            </div>
            <div className="mt-4 flex justify-end">
              <Button
                size="sm"
                onClick={() => {
                  handleCopyEmbed(embedModalTimer);
                  setEmbedModalTimer(null);
                }}
                className="rounded-xl text-xs"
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
