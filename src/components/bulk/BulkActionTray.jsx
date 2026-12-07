import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AlertCircle, Ban, CheckCircle2, ChevronDown, ChevronUp, Layers, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { controlBulkAction } from "@/lib/bulkMessagingApi";
import { isLocalBulkAction, requestLocalCancel, useBulkActionTray } from "@/lib/bulkActions";
import { importPhaseLine, useBackgroundImport } from "@/lib/backgroundImport";
import { bulkActionUrl, canCancel, isMessaging, progressOf, scheduleLine, statusMeta, summaryLine, trayItems, freshTrayIds, TRAY_PEEK_MS } from "@/lib/bulkActionModel";
import { canPause, canResume } from "@/lib/bulkMessagingModel";
import { confirmAction } from "@/components/app/confirm";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";

const ALL_KEY = "bulkTray:showAll";
const dismissedKey = (accountId) => `bulkTray:dismissed:${accountId}`;

function readJson(key, fallback) {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : JSON.parse(v);
  } catch {
    return fallback;
  }
}
function writeJson(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode: not remembered */ }
}

function StatusIcon({ view }) {
  if (view.running) return <Loader2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0 animate-spin text-blue-400" />;
  if (view.status === "completed") return <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-emerald-400" />;
  if (view.status === "cancelled") return <Ban aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-3" />;
  return <AlertCircle aria-hidden="true" className={cn("h-3.5 w-3.5 shrink-0", view.status === "failed" ? "text-red-400" : "text-amber-400")} />;
}

/**
 * Floating "Bulk actions" tray, mounted once in the sub-account layout. It reads BulkAction records (live), not page
 * state, so it shows every running bulk action the current user started - imports, deletes, tags, messages, opportunity
 * edits - on every page and after a reload. Admins can switch to everyone's running actions. Finished ones stay with
 * their result for 30 minutes (or until dismissed) with a link to their details in the Bulk Actions tab.
 */
export default function BulkActionTray({ accountId, uid, canSeeAll = false }) {
  const { t } = useTranslation("bulk");
  const navigate = useNavigate();
  const { items, loading } = useBulkActionTray(accountId);
  const { importJob } = useBackgroundImport(); // the contact import this tab is still sending rows for
  // Collapsed to the chip by default. A bulk action that starts while the page is open opens the panel for
  // TRAY_PEEK_MS ("peek"), then it shrinks back by itself; the work goes on on the server either way.
  const [expanded, setExpanded] = useState(false);
  const [peek, setPeek] = useState(0); // > 0 while an automatic opening is counting down (bumped per new start)
  const [hold, setHold] = useState(false); // pointer over / focus inside the panel: don't shrink under the person
  const [showAll, setShowAll] = useState(() => readJson(ALL_KEY, false));
  const [dismissed, setDismissed] = useState(() => readJson(dismissedKey(accountId), []));
  const [now, setNow] = useState(Date.now());
  const seenStatus = useRef(new Map());
  const known = useRef({ accountId, ids: null }); // ids this page has seen; null until the first load

  useEffect(() => setDismissed(readJson(dismissedKey(accountId), [])), [accountId]);
  useEffect(() => writeJson(ALL_KEY, showAll), [showAll]);

  const shown = useMemo(
    () => trayItems(items, { uid, showAll: canSeeAll && showAll, dismissed, now }),
    [items, uid, canSeeAll, showAll, dismissed, now],
  );
  const running = shown.filter((v) => v.running);

  // A bulk action just started (here or in another tab): show the panel, then let it shrink after a few seconds.
  useEffect(() => {
    if (known.current.accountId !== accountId) {
      known.current = { accountId, ids: null }; // switched sub-account: its first load is not "new"
      return;
    }
    if (loading) return;
    const fresh = freshTrayIds(shown, known.current.ids);
    known.current.ids = new Set([...(known.current.ids || []), ...shown.map((v) => v.id)]);
    if (fresh.length) {
      setExpanded(true);
      setPeek((n) => n + 1);
    }
  }, [shown, loading, accountId]);

  useEffect(() => {
    if (!peek || hold) return undefined;
    const timer = setTimeout(() => { setExpanded(false); setPeek(0); }, TRAY_PEEK_MS);
    return () => clearTimeout(timer);
  }, [peek, hold]);

  const open = () => { setPeek(0); setExpanded(true); };
  const collapse = () => { setPeek(0); setHold(false); setExpanded(false); };

  // Ticks while something runs (elapsed time, recent items ageing out).
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), running.length ? 1000 : 30000);
    return () => clearInterval(timer);
  }, [running.length]);

  // A run that finishes while we watch: refresh contact lists, and say so when it was one of mine.
  useEffect(() => {
    for (const v of items) {
      const before = seenStatus.current.get(v.id);
      seenStatus.current.set(v.id, v.status);
      if (!before || !v.final || before === v.status || !["queued", "preparing", "scheduled", "in_progress", "paused"].includes(before)) continue;
      if (v.module === "contacts" && !isMessaging(v)) window.dispatchEvent(new CustomEvent("crm-contacts-updated", { detail: { bulkActionId: v.id } }));
      if (v.createdBy?.uid === uid && v.runner !== "browser") {
        const m = statusMeta(v.status);
        (v.status === "completed" ? toast.success : v.status === "cancelled" ? toast.info : toast.warning)(t("tray.toast_finished", { title: v.title, status: m.label.toLowerCase(), summary: summaryLine(v) }), {
          duration: 7000,
          action: { label: t("tray.details"), onClick: () => navigate(bulkActionUrl(accountId, v)) },
        });
      }
    }
  }, [items, uid, accountId, navigate, t]);

  if (!accountId || !shown.length) return null;

  const dismiss = (id) => {
    const next = [...dismissed.filter((x) => x !== id), id].slice(-100);
    setDismissed(next);
    writeJson(dismissedKey(accountId), next);
  };
  const clearFinished = () => {
    const next = [...dismissed, ...shown.filter((v) => v.final).map((v) => v.id)].slice(-100);
    setDismissed(next);
    writeJson(dismissedKey(accountId), next);
  };
  const cancel = async (v) => {
    if (!(await confirmAction({ title: t("tray.cancel_confirm.title", { title: v.title }), description: t("tray.cancel_confirm.body"), confirmText: t("tray.cancel_confirm.confirm"), cancelText: t("tray.cancel_confirm.keep") }))) return;
    if (requestLocalCancel(v.id)) {
      toast.success(t("tray.toasts.stopping"));
      return;
    }
    try {
      const res = await controlBulkAction(accountId, v.id, "cancel");
      toast.success(res?.stopping ? t("tray.toasts.stopping") : t("tray.toasts.cancelled"));
    } catch (err) {
      toast.error(err?.message || t("tray.toasts.cancel_failed"));
    }
  };

  const pauseResume = async (v, op) => {
    try {
      await controlBulkAction(accountId, v.id, op);
      toast.success(op === "pause" ? t("tray.toasts.paused") : t("tray.toasts.resumed"));
    } catch (err) {
      toast.error(err?.message || t("tray.toasts.control_failed"));
    }
  };

  const overall = running.length
    ? Math.floor(running.reduce((n, v) => n + progressOf(v).percent, 0) / running.length)
    : 100;

  if (!expanded) {
    return (
      <button
        type="button"
        onClick={open}
        data-bulk-tray-chip=""
        className="fixed bottom-5 right-5 z-[55] flex items-center gap-2 rounded-full border border-line-2 bg-surface-1 px-3 py-1.5 text-[12px] text-ink-2 shadow-xl transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        aria-label={running.length ? t("tray.chip.show_running", { count: running.length, percent: overall }) : t("tray.chip.show")}
        title={t("tray.chip.hint")}
      >
        {running.length ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin text-blue-400" /> : <Layers aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />}
        <span className="font-medium">
          {running.length ? t("tray.chip.running", { count: running.length, percent: overall }) : t("tray.chip.finished", { count: shown.length })}
        </span>
        <ChevronUp aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
      </button>
    );
  }

  return (
    <section
      aria-label={t("tray.title")}
      data-bulk-tray-panel=""
      onMouseEnter={() => setHold(true)}
      onMouseLeave={() => setHold(false)}
      onFocus={() => setHold(true)}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setHold(false); }}
      onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); collapse(); } }}
      className="fixed bottom-5 right-5 z-[55] flex max-h-[min(460px,calc(100vh-6rem))] w-[22rem] max-w-[calc(100vw-2.5rem)] flex-col overflow-hidden rounded-xl border border-line-2 bg-surface-1 shadow-2xl"
    >
      <header className="flex items-center justify-between gap-2 border-b border-line px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <Layers aria-hidden="true" className="h-4 w-4 text-ink-3" />
          <h2 className="text-[13px] font-semibold text-ink">{t("tray.title")}</h2>
          {running.length > 0 && <span className="rounded-full bg-primary/15 px-1.5 text-[11px] font-medium tabular-nums text-blue-300">{t("tray.running_badge", { count: running.length })}</span>}
        </div>
        <div className="flex items-center gap-1">
          {canSeeAll && (
            <button type="button" onClick={() => setShowAll((v) => !v)} className="rounded-md px-1.5 py-0.5 text-[11.5px] text-ink-3 hover:bg-surface-3 hover:text-ink" aria-pressed={showAll} title={t("tray.scope.hint")}>
              {showAll ? t("tray.scope.everyone") : t("tray.scope.mine")}
            </button>
          )}
          <button type="button" aria-label={t("tray.minimize")} onClick={collapse} className="grid h-6 w-6 place-items-center rounded text-ink-3 hover:bg-surface-3 hover:text-ink">
            <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        </div>
      </header>

      {running.length > 0 && importJob?.phase !== "uploading" && importJob?.phase !== "preparing" && (
        <p className="border-b border-line px-3.5 py-1.5 text-[11.5px] text-ink-3">{t("tray.server_note")}</p>
      )}
      <ul className="flex-1 divide-y divide-line overflow-y-auto" aria-live="polite">
        {shown.map((v) => {
          const p = progressOf(v);
          const cancelable = canCancel(v, { local: isLocalBulkAction(v.id), now });
          const plan = !v.running ? "" : importJob?.bulkActionId === v.id ? importPhaseLine(importJob) : scheduleLine(v, { now });
          return (
            <li key={v.id} className="px-3.5 py-2.5">
              <div className="flex items-start gap-2">
                <span className="mt-0.5"><StatusIcon view={v} /></span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[12.5px] font-medium text-ink" title={v.title}>{v.title}</p>
                  <p className="truncate text-[11.5px] text-ink-3">
                    {v.running
                      ? t("tray.item.progress", { status: statusMeta(v.status, { cancelRequested: v.cancelRequested }).label, done: formatNumber(p.done), total: formatNumber(v.total) })
                      : `${statusMeta(v.status).label} · ${summaryLine(v)}`}
                    {showAll && v.createdBy?.uid !== uid ? ` · ${v.createdBy.name}` : ""}
                  </p>
                  {plan && <p className={cn("truncate text-[11.5px] tabular-nums", v.pausedReason === "wallet" ? "text-amber-300" : "text-blue-300")} title={plan}>{plan}</p>}
                </div>
                {v.final && (
                  <button type="button" aria-label={t("tray.item.dismiss", { title: v.title })} onClick={() => dismiss(v.id)} className="grid h-5 w-5 shrink-0 place-items-center rounded text-ink-4 hover:bg-surface-3 hover:text-ink">
                    <X aria-hidden="true" className="h-3 w-3" />
                  </button>
                )}
              </div>
              {v.running && (
                <div className="mt-1.5 flex items-center gap-2">
                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-3" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={p.percent} aria-label={`${v.title}: ${p.percent}%`}>
                    <div className="h-full rounded-full bg-blue-500 transition-[width] duration-500 ease-out" style={{ width: `${Math.max(2, p.percent)}%` }} />
                  </div>
                  <span className="w-9 text-right text-[11px] font-medium tabular-nums text-blue-300">{p.percent}%</span>
                </div>
              )}
              <div className="mt-1.5 flex items-center gap-3 text-[11.5px]">
                <button type="button" onClick={() => navigate(bulkActionUrl(accountId, v))} className="font-medium text-blue-400 hover:text-blue-300 hover:underline">{t("tray.item.view_details")}</button>
                {v.running && canPause(v.raw) && <button type="button" onClick={() => pauseResume(v, "pause")} className="text-ink-2 hover:underline">{t("tray.item.pause")}</button>}
                {canResume(v.raw) && <button type="button" onClick={() => pauseResume(v, "resume")} className="text-ink-2 hover:underline">{t("tray.item.resume")}</button>}
                {cancelable && <button type="button" onClick={() => cancel(v)} className="text-red-300 hover:underline">{t("common:actions.cancel")}</button>}
                {v.running && v.runner === "browser" && isLocalBulkAction(v.id) && <span className="text-ink-4">{t("tray.item.keep_tab_open")}</span>}
              </div>
            </li>
          );
        })}
      </ul>

      {shown.some((v) => v.final) && (
        <footer className="border-t border-line px-3.5 py-1.5 text-right">
          <button type="button" onClick={clearFinished} className="text-[11.5px] text-ink-3 hover:text-ink">{t("tray.clear_finished")}</button>
        </footer>
      )}
    </section>
  );
}
