import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { AlertTriangle, BellOff, CheckCheck, Loader2, MailOpen, Mail, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { useTranslation } from "@/i18n/react";
import { useAuth } from "@/lib/AuthContext";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Page, PageHeader, PageTabs, Section, EmptyState } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import NotificationRow from "@/components/notifications/NotificationRow";
import NotificationPreferences from "@/components/notifications/NotificationPreferences";
import PlatformMessagePreferences from "@/components/notifications/PlatformMessagePreferences";
import { useNotificationFeed, useNow, useUnreadIds } from "@/components/notifications/useNotifications";
import {
  deleteNotifications, isIndexMissing, markAllNotificationsRead, setNotificationsRead,
} from "@/components/notifications/notificationsApi";
import {
  NOTIFICATION_CATEGORIES, categoryLabel, filterNotifications, groupByDay, mergePages, safeLink, unreadLabel, writeFailureMessage,
} from "@/components/notifications/notificationUtils";

/** Runs a notificationsApi write; an unexpected throw counts as every id failing. */
async function settle(write, ids) {
  try {
    return await write();
  } catch (err) {
    console.warn("[notifications] write failed:", err?.code || err?.message);
    return { done: [], failed: ids.map((id) => ({ id, code: err?.code || "unknown" })) };
  }
}


function FilterChip({ active, onClick, children }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "h-7 rounded-full border px-3 text-[12.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60",
        active ? "border-primary/40 bg-primary/15 text-ink" : "border-line-2 bg-surface-1 text-ink-3 hover:bg-surface-3 hover:text-ink"
      )}
    >
      {children}
    </button>
  );
}

/**
 * Every notification for the signed-in user (all sub-accounts), with All / Unread tabs, type filters, bulk actions
 * and the alert preferences. Reached from the bell's "View all" (/notifications in the agency view,
 * /account/:accountId/notifications inside a sub-account).
 */
export default function Notifications() {
  const { t } = useTranslation("pages");
  const { user } = useAuth();
  const uid = user?.uid || null;
  const navigate = useNavigate();
  const location = useLocation();
  const [tab, setTab] = useState("all");
  const [category, setCategory] = useState("all");
  const [unreadIndexMissing, setUnreadIndexMissing] = useState(false);
  const [selected, setSelected] = useState(() => new Set());
  const [busy, setBusy] = useState(""); // "", "read", "unread", "delete", "all"

  // Unread uses its own query (newest unread first); until its index exists, it filters the "All" pages instead.
  const serverUnread = tab === "unread" && !unreadIndexMissing;
  const feed = useNotificationFeed(uid, serverUnread ? "unread" : "all");
  const unreadIds = useUnreadIds(uid);
  const unreadCount = unreadIds.length;
  const now = useNow(60_000);

  useEffect(() => {
    if (serverUnread && isIndexMissing(feed.error)) {
      console.warn("[notifications] unread index not ready yet; filtering loaded notifications instead.");
      setUnreadIndexMissing(true);
    }
  }, [serverUnread, feed.error]);

  // The bell's settings link lands on #preferences.
  useEffect(() => {
    if (location.hash !== "#preferences") return undefined;
    const timer = setTimeout(() => document.getElementById("preferences")?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
    return () => clearTimeout(timer);
  }, [location.hash]);

  useEffect(() => {
    setSelected(new Set());
  }, [tab, category]);

  const visible = useMemo(
    () => filterNotifications(feed.items, { unreadOnly: tab === "unread", category }),
    [feed.items, tab, category]
  );
  const groups = useMemo(() => groupByDay(visible, now, { yesterday: true }), [visible, now]);
  const selectedVisible = visible.filter((n) => selected.has(n.id));
  const allSelected = visible.length > 0 && selectedVisible.length === visible.length;
  const someSelected = selectedVisible.length > 0 && !allSelected;

  const setSelectedFor = (n, on) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(n.id);
      else next.delete(n.id);
      return next;
    });

  const toggleAll = (on) => setSelected(on ? new Set(visible.map((n) => n.id)) : new Set());

  /** Optimistic read/unread for loaded rows (older pages are not live); only the ids that failed are rolled back. */
  const applyRead = async (ids, read) => {
    const targets = feed.items.filter((n) => ids.includes(n.id) && Boolean(n.read) !== read);
    if (!targets.length) return true;
    const previous = new Map(targets.map((n) => [n.id, n]));
    const at = read ? new Date().toISOString() : null;
    feed.patchItems((list) => list.map((n) => (previous.has(n.id) ? { ...n, read, read_at: at } : n)));
    const res = await settle(() => setNotificationsRead([...previous.keys()], read), [...previous.keys()]);
    if (!res.failed.length) return true;
    const failed = new Set(res.failed.map((f) => f.id));
    feed.patchItems((list) =>
      list.map((n) => (failed.has(n.id) ? { ...n, read: previous.get(n.id).read, read_at: previous.get(n.id).read_at ?? null } : n))
    );
    toast.error(writeFailureMessage(res, read ? "read" : "unread"));
    return false;
  };

  const removeIds = async (ids, { ask = false } = {}) => {
    if (!ids.length) return;
    if (ask) {
      const ok = await confirmAction({
        title: t("notifications.delete_title", { count: ids.length }),
        description: t("notifications.delete_body"),
        confirmText: t("notifications.delete"),
        tone: "danger",
      });
      if (!ok) return;
    }
    const idSet = new Set(ids);
    const removed = feed.items.filter((n) => idSet.has(n.id));
    feed.patchItems((list) => list.filter((n) => !idSet.has(n.id)));
    setSelected((prev) => new Set([...prev].filter((id) => !idSet.has(id))));
    const res = await settle(() => deleteNotifications(ids), ids);
    if (res.failed.length) {
      const failed = new Set(res.failed.map((f) => f.id));
      feed.patchItems((list) => mergePages(list, removed.filter((n) => failed.has(n.id))));
      toast.error(writeFailureMessage(res, "remove"));
    } else if (res.done.length > 1) {
      toast.success(t("notifications.deleted", { count: res.done.length }));
    }
  };

  const openItem = (n) => {
    if (!n.read) applyRead([n.id], true);
    const link = safeLink(n.link);
    if (link) navigate(link);
  };

  const bulk = async (kind) => {
    const ids = selectedVisible.map((n) => n.id);
    if (!ids.length) return;
    setBusy(kind);
    try {
      if (kind === "delete") await removeIds(ids, { ask: true });
      else if (await applyRead(ids, kind === "read")) setSelected(new Set());
    } finally {
      setBusy("");
    }
  };

  const markAllRead = async () => {
    if (!uid) return;
    setBusy("all");
    try {
      const { count, failed } = await markAllNotificationsRead(uid);
      if (!failed.length) feed.patchItems((list) => list.map((n) => (n.read ? n : { ...n, read: true })));
      if (failed.length) toast.error(writeFailureMessage({ done: Array(count).fill(""), failed }, "read"));
      else toast.success(count ? t("notifications.marked", { count }) : t("notifications.all_read"));
    } catch (err) {
      console.warn("[notifications] mark all read failed:", err?.code || err?.message);
      toast.error(t("notifications.mark_failed"));
    } finally {
      setBusy("");
    }
  };

  const loadMore = async () => {
    try {
      await feed.loadMore();
    } catch {
      toast.error(t("notifications.older_failed"));
    }
  };

  const tabs = [
    { key: "all", label: t("notifications.tabs.all") },
    { key: "unread", label: t("notifications.tabs.unread"), count: unreadCount ? unreadLabel(unreadCount) : null },
  ];

  const loadMoreButton = (
    <Button variant="outline" size="sm" onClick={loadMore} disabled={feed.loadingMore}>
      {feed.loadingMore && <Loader2 aria-hidden="true" className="animate-spin" />}
      {t("notifications.load_more")}
    </Button>
  );

  // While the Unread query waits on its index, the effect above switches to filtering instead: keep the spinner.
  const switchingToFallback = serverUnread && isIndexMissing(feed.error);
  let body;
  if (feed.loading || switchingToFallback) {
    body = (
      <div role="status" className="flex items-center justify-center gap-2 py-16 text-[13px] text-ink-3">
        <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> {t("notifications.loading")}
      </div>
    );
  } else if (feed.error) {
    body = (
      <EmptyState
        icon={AlertTriangle}
        title={t("notifications.load_failed")}
        body={isIndexMissing(feed.error) ? t("notifications.setting_up") : t("notifications.check_connection")}
        action={<Button variant="outline" size="sm" onClick={feed.retry}>{t("notifications.try_again")}</Button>}
      />
    );
  } else if (visible.length === 0) {
    const filtered = category !== "all";
    const label = categoryLabel(category).toLowerCase();
    let title;
    let text;
    if (filtered) {
      title = tab === "unread" ? t("notifications.none_unread_type", { label }) : t("notifications.none_type", { label });
      text = feed.hasMore ? t("notifications.load_more_search") : t("notifications.none_of_type");
    } else if (tab === "unread") {
      title = t("notifications.caught_up");
      text = feed.hasMore ? t("notifications.load_more_search") : t("notifications.no_unread");
    } else {
      title = t("notifications.none");
      text = t("notifications.none_body");
    }
    body = (
      <EmptyState
        icon={tab === "unread" && !filtered ? CheckCheck : BellOff}
        title={title}
        body={text}
        action={feed.hasMore ? loadMoreButton : null}
      />
    );
  } else {
    body = (
      <>
        {groups.map((g) => (
          <div key={g.key} role="group" aria-labelledby={`notif-group-${g.key}`} className="px-2 pb-1">
            <p id={`notif-group-${g.key}`} className="px-3 pb-1 pt-3 text-[11px] font-medium uppercase tracking-wide text-ink-4">
              {g.label}
            </p>
            <ul className="flex flex-col gap-px">
              {g.items.map((n) => (
                <NotificationRow
                  key={n.id}
                  n={n}
                  now={now}
                  selectable
                  selected={selected.has(n.id)}
                  onSelectChange={setSelectedFor}
                  onOpen={openItem}
                  onToggleRead={(x) => applyRead([x.id], !x.read)}
                  onRemove={(x) => removeIds([x.id])}
                />
              ))}
            </ul>
          </div>
        ))}
        <div className="flex items-center justify-center border-t border-line px-4 py-3">
          {feed.hasMore ? loadMoreButton : <p className="text-[12px] text-ink-4">{t("notifications.no_older")}</p>}
        </div>
      </>
    );
  }

  const showListBar = !feed.loading && !feed.error && visible.length > 0;

  return (
    <Page>
      <PageHeader
        title={t("notifications.title")}
        description={t("notifications.desc")}
        actions={
          <Button variant="outline" size="sm" onClick={markAllRead} disabled={!unreadCount || busy === "all"}>
            {busy === "all" ? <Loader2 aria-hidden="true" className="animate-spin" /> : <CheckCheck aria-hidden="true" />}
            {t("notifications.mark_all")}
          </Button>
        }
      >
        <PageTabs items={tabs} value={tab} onChange={setTab} />
      </PageHeader>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-3">
          <div role="group" aria-label={t("notifications.filter_label")} className="flex flex-wrap items-center gap-1.5">
            <FilterChip active={category === "all"} onClick={() => setCategory("all")}>{t("notifications.all_types")}</FilterChip>
            {NOTIFICATION_CATEGORIES.map((c) => (
              <FilterChip key={c.key} active={category === c.key} onClick={() => setCategory(c.key)}>
                {c.label}
              </FilterChip>
            ))}
          </div>

          <Section flush>
            {showListBar && (
              <div className="flex min-h-[44px] flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-2">
                <label className="flex items-center gap-2.5 text-[12.5px] text-ink-3">
                  <Checkbox
                    checked={allSelected ? true : someSelected ? "indeterminate" : false}
                    onCheckedChange={(v) => toggleAll(v === true)}
                    aria-label={allSelected ? t("notifications.clear_selection") : t("notifications.select_all")}
                    className="border-line-2 data-[state=checked]:border-primary data-[state=indeterminate]:border-primary data-[state=indeterminate]:bg-primary"
                  />
                  {selectedVisible.length ? t("notifications.selected", { n: selectedVisible.length }) : t("notifications.shown", { count: visible.length })}
                </label>
                {selectedVisible.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1">
                    <Button variant="ghost" size="sm" onClick={() => bulk("read")} disabled={Boolean(busy)}>
                      <MailOpen aria-hidden="true" /> {t("notifications.mark_read")}
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => bulk("unread")} disabled={Boolean(busy)}>
                      <Mail aria-hidden="true" /> {t("notifications.mark_unread")}
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => bulk("delete")} disabled={Boolean(busy)} className="text-red-300 hover:text-red-200">
                      <Trash2 aria-hidden="true" /> {t("notifications.delete")}
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())} aria-label={t("notifications.clear_selection")}>
                      <X aria-hidden="true" />
                    </Button>
                  </div>
                )}
              </div>
            )}
            {body}
          </Section>
        </div>

        <div className="space-y-4 lg:sticky lg:top-6 lg:self-start">
          <NotificationPreferences />
          <PlatformMessagePreferences />
        </div>
      </div>
    </Page>
  );
}
