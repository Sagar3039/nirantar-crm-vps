import { useEffect, useState } from "react";
import { Bot, CalendarClock, CreditCard, FileText, Target } from "lucide-react";
import { getThreadActivities } from "@/lib/inboxApi";
import { useTranslation } from "@/i18n/react";
import { formatDateTime } from "@/i18n/format";

/**
 * The thread's "Activities" (GoHighLevel's message filter group): the contact's appointments, opportunities,
 * payments, invoices and AI agent replies, shown inline between the messages (VPS: server/src/conversations/inbox.js
 * threadActivities). Each one becomes a thread item { id, _activity, timestamp } so the thread can sort it in.
 */
export const ACTIVITY_KINDS = ["appointment", "opportunity", "payment", "invoice", "ai_log"];
const ICON = { appointment: CalendarClock, opportunity: Target, payment: CreditCard, invoice: FileText, ai_log: Bot };

export function useThreadActivities(accountId, contactId, { enabled = true } = {}) {
  const [items, setItems] = useState([]);
  useEffect(() => {
    setItems([]);
    if (!enabled || !accountId || !contactId || String(contactId).startsWith("_")) return undefined;
    let live = true;
    getThreadActivities(accountId, contactId)
      .then((list) => {
        if (!live) return;
        setItems(list.map((a) => ({ id: `activity:${a.kind}:${a.id}`, _activity: a, timestamp: a.at, created_date: a.at })));
      })
      .catch(() => { /* not a VPS sub-account: no activities */ });
    return () => { live = false; };
  }, [accountId, contactId, enabled]);
  return items;
}

/** Messages and activities in one list, oldest first (the thread's order). */
export function mergeThreadActivities(messages, activities, kind = "all") {
  const acts = kind === "all" ? activities : activities.filter((a) => a._activity.kind === kind);
  if (!acts.length) return messages;
  const time = (m) => Date.parse(m.timestamp || m.created_date || m.time || 0) || 0;
  return [...messages, ...acts].sort((a, b) => time(a) - time(b));
}

const money = (cents, currency) => {
  const v = (Number(cents) || 0) / 100;
  try { return new Intl.NumberFormat(undefined, { style: "currency", currency: currency || "USD" }).format(v); } catch { return v.toFixed(2); }
};

export function ThreadActivityRow({ activity: a }) {
  const { t } = useTranslation("conversations");
  const Icon = ICON[a.kind] || FileText;
  let text;
  if (a.kind === "appointment") text = t("thread.activities.appointment", { title: a.title || t("thread.activities.untitled"), status: t(`thread.activities.statuses.${a.status}`, { defaultValue: a.status || "" }) });
  else if (a.kind === "opportunity") text = t("thread.activities.opportunity", { title: a.title || t("thread.activities.untitled"), stage: a.stage || t(`thread.activities.statuses.${a.status}`, { defaultValue: a.status || "" }) });
  else if (a.kind === "payment") text = t("thread.activities.payment", { amount: money(a.amount_cents, a.currency), status: t(`thread.activities.statuses.${a.status}`, { defaultValue: a.status || "" }) });
  else if (a.kind === "invoice") text = t("thread.activities.invoice", { number: a.number || "—", amount: money(a.total_cents, a.currency), status: t(`thread.activities.statuses.${a.status}`, { defaultValue: a.status || "" }) });
  else text = t("thread.activities.ai_log", { channel: t(`inbox.channels.${a.channel}`, { defaultValue: a.channel || "" }), preview: a.preview || "" });
  return (
    <div data-thread-activity={a.kind} className="flex justify-center py-0.5">
      <div className="flex max-w-[85%] items-center gap-2 rounded-full border border-line bg-surface-2 px-3 py-1 text-[11.5px] text-ink-3">
        <Icon aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-4" />
        <span className="min-w-0 truncate">{text}</span>
        {a.at && <time dateTime={a.at} className="shrink-0 text-ink-4">{formatDateTime(a.at)}</time>}
      </div>
    </div>
  );
}
