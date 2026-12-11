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
import { scopedList } from "@/lib/accountDocs";
import { storeAdd, storeDelete } from "@/lib/accountStore";
import { countdownTimerEmbedUrl } from "@/lib/functionsBaseUrl";
import { Button } from "@/components/ui/button";
import { EmptyState, StatCard, StatGrid } from "@/components/app/kit";
import { toast } from "sonner";
import { DateTimePicker } from "@/components/ui/date-time-picker";
import { SkeletonCards, SkeletonInline } from "@/components/ui/skeleton";
import { useTranslation } from "@/i18n/react";
import { formatDateTime } from "@/i18n/format";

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

const embedSnippet = (id, accountId) => `<iframe src="${countdownTimerEmbedUrl(id, accountId)}" width="100%" height="90" frameborder="0" scrolling="no" title="Countdown timer"></iframe>`;

export default function CountdownTimersView({ accountId }) {
  const { t } = useTranslation("marketing");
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
      // Firestore, or the VPS (account records) for a sub-account on the VPS
      const listed = await scopedList("CountdownTimer", accountId);
      setTimers(listed);
    } catch (err) {
      console.error("Error loading countdown timers:", err);
    } finally {
      setLoading(false);
    }
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    if (!newTitle.trim()) {
      toast.error(t("timers.errors.title"));
      return;
    }
    setSubmitting(true);
    try {
      let targetEnd = null;
      if (newType === "fixed") {
        const when = new Date(newEndDate); // datetime-local = the browser's time zone; stored as an absolute instant
        if (Number.isNaN(when.getTime()) || when.getTime() <= Date.now()) {
          toast.error(t("timers.errors.future"));
          setSubmitting(false);
          return;
        }
        targetEnd = when.toISOString();
      } else if (!(Number(newMinutes) >= 1)) {
        toast.error(t("timers.errors.minutes"));
        setSubmitting(false);
        return;
      }
      let redirect = newRedirectUrl.trim();
      if (redirect && !/^https?:\/\//i.test(redirect)) {
        toast.error(t("timers.errors.url"));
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
      const docRef = await storeAdd("CountdownTimer", accountId, newTimer);
      setTimers((prev) => [{ id: docRef.id, ...newTimer }, ...prev]);
      toast.success(t("timers.toasts.created"));
      setNewTitle("");
      setNewEndDate("");
      setNewRedirectUrl("");
      setShowCreateModal(false);
    } catch (err) {
      console.error("Failed to create timer:", err);
      toast.error(t("timers.toasts.createFailed"));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (id) => {
    try {
      await storeDelete("CountdownTimer", accountId, id);
      setTimers((prev) => prev.filter((t) => t.id !== id));
      toast.success(t("timers.toasts.removed"));
    } catch (err) {
      console.error(err);
      toast.error(t("timers.toasts.deleteFailed"));
    }
  };

  const handleCopyEmbed = (timer) => {
    const embedCode = embedSnippet(timer.id, accountId);
    navigator.clipboard.writeText(embedCode);
    setCopiedId(timer.id);
    toast.success(t("timers.toasts.copied"));
    setTimeout(() => setCopiedId(null), 2000);
  };

  // Evergreen timers never expire for everyone at once: each visitor has their own deadline.
  const activeCount = timers.filter((t) => {
    if (t.type === "evergreen") return t.status === "active";
    const end = Date.parse(t.endDate);
    return t.status === "active" && Number.isFinite(end) && end > now;
  }).length;

  const expiredCount = timers.length - activeCount;

  const tile = (value) => (loading && !timers.length ? <SkeletonInline className="w-10" /> : value);

  return (
    <div className="flex flex-col gap-6">
      {/* Header & Stats */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-[72ch] text-[13px] text-ink-3">{t("timers.intro")}</p>
        <Button
          onClick={() => setShowCreateModal(true)}
          size="sm"
        >
          <Plus aria-hidden="true" className="w-3.5 h-3.5" /> {t("timers.create")}
        </Button>
      </div>

      {/* KPI Cards */}
      <StatGrid className="lg:grid-cols-3">
        <StatCard label={t("timers.stats.total")} value={tile(timers.length)} />
        <StatCard label={t("timers.stats.active")} icon={Flame} value={tile(activeCount)} />
        <StatCard label={t("timers.stats.expired")} icon={Clock} value={tile(expiredCount)} />
      </StatGrid>

      {/* Loading state or Empty State or Timers Grid */}
      {loading ? (
        <SkeletonCards count={3} lines={4} grid="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3" label={t("timers.loading")} />
      ) : timers.length === 0 ? (
        <section className="panel">
          <EmptyState
            icon={Timer}
            title={t("timers.empty.title")}
            body={t("timers.empty.body")}
            action={
              <Button size="sm" variant="outline" onClick={() => setShowCreateModal(true)}>
                <Plus aria-hidden="true" /> {t("timers.create")}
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
                      {isExpired ? t("timers.badge.expired") : t(`timers.badge.${timer.type === "evergreen" ? "evergreen" : "fixed"}`)}
                    </span>
                  </div>

                  {/* Countdown Display */}
                  <div className="my-3">
                    <div className="grid grid-cols-4 gap-2 text-center">
                      <div className="bg-surface-1 rounded-lg p-2 border border-line">
                        <span className="text-[18px] font-semibold tabular-nums text-ink">{days}</span>
                        <p className="text-[11px] text-ink-3">{t("timers.units.days")}</p>
                      </div>
                      <div className="bg-surface-1 rounded-lg p-2 border border-line">
                        <span className="text-[18px] font-semibold tabular-nums text-ink">{hours}</span>
                        <p className="text-[11px] text-ink-3">{t("timers.units.hours")}</p>
                      </div>
                      <div className="bg-surface-1 rounded-lg p-2 border border-line">
                        <span className="text-[18px] font-semibold tabular-nums text-ink">{minutes}</span>
                        <p className="text-[11px] text-ink-3">{t("timers.units.mins")}</p>
                      </div>
                      <div className="bg-surface-1 rounded-lg p-2 border border-line">
                        <span className="text-[18px] font-semibold tabular-nums text-ink">{seconds}</span>
                        <p className="text-[11px] text-ink-3">{t("timers.units.secs")}</p>
                      </div>
                    </div>
                  </div>

                  {isEvergreen ? (
                    <p className="flex items-center justify-between gap-2 text-[11px] text-ink-3">
                      <span className="truncate">
                        {diffMs === 0 ? t("timers.evergreenEnded", { minutes: evergreenMinutes(timer) }) : t("timers.evergreen", { minutes: evergreenMinutes(timer) })}
                      </span>
                      <button
                        type="button"
                        onClick={() => restartPreview(timer)}
                        className="shrink-0 rounded px-1 text-ink-2 transition-colors hover:text-ink"
                      >
                        {t("timers.restart")}
                      </button>
                    </p>
                  ) : (
                    <p className="text-[11px] text-ink-3 truncate">
                      {Number.isFinite(endMs)
                        ? t("timers.target", { when: formatDateTime(targetDate) })
                        : t("timers.noDeadline")}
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
                        <Check aria-hidden="true" className="w-3.5 h-3.5 text-emerald-400" /> {t("timers.copied")}
                      </>
                    ) : (
                      <>
                        <Copy aria-hidden="true" className="w-3.5 h-3.5" /> {t("timers.copyCode")}
                      </>
                    )}
                  </Button>

                  <div className="flex items-center gap-1">
                    <button aria-label={t("timers.viewEmbed")}
                      type="button"
                      onClick={() => setEmbedModalTimer(timer)}
                      className="p-1.5 text-ink-3 hover:text-ink rounded-lg transition-colors"
                      title={t("timers.viewEmbed")}
                    >
                      <Code2 aria-hidden="true" className="w-4 h-4" />
                    </button>
                    <button aria-label={t("timers.delete")}
                      type="button"
                      onClick={() => handleDelete(timer.id)}
                      className="p-1.5 text-ink-3 hover:text-destructive rounded-lg transition-colors"
                      title={t("timers.delete")}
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
              <h3 className="text-[15px] font-semibold text-ink">{t("timers.form.title")}</h3>
              <button aria-label={t("common:actions.close")}
                onClick={() => setShowCreateModal(false)}
                className="text-ink-3 hover:text-ink p-1 rounded-lg"
              >
                <X aria-hidden="true" className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreate} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-ink mb-1">{t("timers.form.name")}</label>
                <input
                  type="text"
                  required
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  className="w-full border border-line rounded-xl px-3 py-2 text-sm bg-canvas focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50"
                  placeholder={t("timers.form.namePlaceholder")}
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-ink mb-1">{t("timers.form.type")}</label>
                <select
                  value={newType}
                  onChange={(e) => setNewType(e.target.value)}
                  className="w-full border border-line rounded-xl px-3 py-2 text-sm bg-canvas focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50"
                >
                  <option value="fixed">{t("timers.form.fixed")}</option>
                  <option value="evergreen">{t("timers.form.evergreen")}</option>
                </select>
              </div>

              {newType === "evergreen" ? (
              <div>
                <label className="block text-xs font-medium text-ink mb-1">{t("timers.form.minutes")}</label>
                <input type="number" min="1" max="129600" value={newMinutes} onChange={(e) => setNewMinutes(e.target.value)} className="w-full border border-line rounded-xl px-3 py-2 text-sm bg-canvas focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50" />
                <p className="text-[11px] text-ink-3 mt-1">{t("timers.form.minutesHint")}</p>
              </div>
              ) : (
              <div>
                <label className="block text-xs font-medium text-ink mb-1">{t("timers.form.expires")}</label>
                <DateTimePicker aria-label={t("timers.form.expiresAria")} required value={newEndDate} onChange={setNewEndDate} />
              </div>
              )}

              <div>
                <label className="block text-xs font-medium text-ink mb-1">{t("timers.form.redirect")}</label>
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
                  {t("common:actions.cancel")}
                </Button>
                <Button type="submit" size="sm" disabled={submitting} className="rounded-xl">
                  {submitting ? t("timers.form.creating") : t("timers.create")}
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
                <Code2 aria-hidden="true" className="w-4 h-4 text-primary" /> {t("timers.embed.title")}
              </h3>
              <button aria-label={t("common:actions.close")}
                onClick={() => setEmbedModalTimer(null)}
                className="text-ink-3 hover:text-ink p-1 rounded-lg"
              >
                <X aria-hidden="true" className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-ink-3 mb-3">
              {t("timers.embed.body")}
            </p>
            <div className="bg-surface-3 p-3 rounded-xl border border-line font-mono text-xs break-all select-all text-ink">
              {embedSnippet(embedModalTimer.id, accountId)}
            </div>
            <div className="mt-4 flex justify-end">
              <Button
                size="sm"
                onClick={() => {
                  handleCopyEmbed(embedModalTimer);
                  setEmbedModalTimer(null);
                }}
              >
                {t("timers.embed.copyClose")}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
