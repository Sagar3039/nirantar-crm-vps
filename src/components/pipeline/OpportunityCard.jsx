import React, { useId, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  MoreHorizontal,
  Check,
  User,
  Calendar,
  CalendarPlus,
  Trophy,
  XCircle,
  Archive,
  RotateCcw,
  Trash2,
  Pencil,
  Eye,
  ArrowRightCircle,
  Phone,
  MessageSquare,
  Mail,
  StickyNote,
  CheckSquare,
  Tag,
  AlertTriangle,
  Lock
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";
import {
  getInitials,
  getAvatarBgColor,
  STATUS_CONFIG,
  DEFAULT_CARD_FIELDS,
  migrateOldCardFields
} from "./pipelineConstants";
import { sanitizeCardConfig, cardFieldLabel } from "./card/cardConfig";
import { calendarDaysUntil, relativeDays } from "./card/cardSignalsModel";
import { findStage, dealProbability, daysInStage, isDealStale, formatMoney } from "@/lib/pipelineOps";
import { cn } from "@/lib/utils";
import { StatusPill } from "@/components/app/kit";
import TagBadge from "@/components/common/TagBadge";
import { requestDialer } from "@/lib/dialerStore";
import { toast } from "sonner";
import { useTranslation } from "@/i18n/react";
import { t as tr } from "@/i18n";
import { formatDate as fmtDate, formatDateTime, formatTime } from "@/i18n/format";

/** A stored date as a Date: "YYYY-MM-DD" is a local calendar day (not UTC midnight), Firestore Timestamps too. */
function toDate(val) {
  if (!val) return null;
  if (typeof val?.toDate === "function") return val.toDate();
  if (typeof val === "string" && /^\d{4}-\d{2}-\d{2}$/.test(val)) {
    const [y, m, d] = val.split("-").map(Number);
    return new Date(y, m - 1, d);
  }
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? null : d;
}

function formatDate(val) {
  const d = toDate(val);
  if (!d) return null;
  return fmtDate(d, {
    month: "short",
    day: "numeric",
    year: d.getFullYear() !== new Date().getFullYear() ? "numeric" : undefined
  });
}

/** Whole days since a timestamp, as "Today" / "1 day" / "5 days" (null when the record has no such timestamp). */
function daysSince(val) {
  const d = toDate(val);
  if (!d) return null;
  const days = Math.max(0, Math.floor((Date.now() - d.getTime()) / 86400000));
  return days === 0 ? tr("pipeline:card.today") : tr("pipeline:card.days", { count: days });
}

const time = (d) => formatTime(d, { hour: "numeric", minute: "2-digit" });

/** Short label for the next appointment chip ("Today 3:00 PM", "Tomorrow 9:30 AM", "Nov 18") + the full text. */
function appointmentLabel(d) {
  const days = calendarDaysUntil(d);
  const full = formatDateTime(d, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  if (days === 0) return { short: tr("pipeline:card.appt_today", { time: time(d) }), full };
  if (days === 1) return { short: tr("pipeline:card.appt_tomorrow", { time: time(d) }), full };
  return { short: formatDate(d), full };
}

function CountBadge({ n, tone = "neutral", dot = false }) {
  if (dot && !(n > 0)) {
    return <span aria-hidden="true" className="pointer-events-none absolute right-0 top-0 h-2 w-2 rounded-full border border-surface-2 bg-primary" />;
  }
  if (!n || n < 1) return null;
  return (
    <span
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute -right-1 -top-1 grid h-3.5 min-w-[14px] place-items-center rounded-full px-[3px] text-[9px] font-semibold leading-none tabular-nums",
        tone === "red" ? "bg-red-500 text-white" : tone === "blue" ? "bg-primary text-white" : "border border-line-2 bg-surface-4 text-ink-2"
      )}
    >
      {n > 99 ? "99+" : n}
    </span>
  );
}

/**
 * One opportunity on the board. The card is an <article>: its title is the button that opens the opportunity (so
 * keyboard and screen-reader users get one clear control) and every quick action is its own button; clicking anywhere
 * else on the card opens it too. Drag it to another stage (people who may edit only), or use "Move to Stage" in the
 * "…" menu, which is always visible on touch screens and when the card has keyboard focus.
 *
 * `signals` (from useCardSignals, loaded for all visible cards at once): { openTasks, overdueTasks, nextTaskDue,
 * notes, upcomingAppointments, nextAppointment, unread, unreadMessages }; null / missing = not loaded (shows nothing).
 */
export default function OpportunityCard({
  deal,
  stages = [],
  cardConfig = null,
  cardFields = DEFAULT_CARD_FIELDS,
  isBeingDragged = false,
  accountId: accountIdProp = null,
  currency = "USD",
  pipelineName = "",
  signals = null,
  canEdit = true,
  canDelete = true,
  onDragStart,
  onDragEnd,
  onEdit,
  onStatusChange,
  onMoveToStage,
  onDelete
}) {
  const { t } = useTranslation("pipeline");
  const navigate = useNavigate();
  const params = useParams();
  const accountId = accountIdProp || params.accountId;
  const [menuOpen, setMenuOpen] = useState(false);
  const titleId = useId();

  const config = useMemo(
    () => sanitizeCardConfig(cardConfig && Array.isArray(cardConfig.enabledFields) ? cardConfig : cardFields ? migrateOldCardFields(cardFields) : null),
    [cardConfig, cardFields]
  );
  const { layout, enabledFields, quickActions } = config;
  const shows = (key) => enabledFields.includes(key);

  const title = deal.title || t("card.untitled");
  const status = String(deal.status || "open").toLowerCase();
  const statusInfo = STATUS_CONFIG[status] || STATUS_CONFIG.open;
  const money = formatMoney(deal.value, deal.currency || currency);
  const stage = findStage(deal, stages);
  const stageName = stage?.name || deal.stage || "";
  const days = daysInStage(deal);
  const stale = isDealStale(deal, stages);
  const knowsStageTime = Number.isFinite(Date.parse(deal.last_stage_change || deal.created_at || deal.created_date || ""));
  const created = deal.created_at || deal.createdAt || deal.created_date;
  const phone = deal.contact_phone || deal.phone || "";
  const email = deal.contact_email || "";
  const contactId = deal.contact_id || null;
  const tags = Array.isArray(deal.tags) ? deal.tags.filter(Boolean) : [];

  // Contact signals (null = still loading or could not be read).
  const s = signals || null;
  const nextTaskDays = s?.nextTaskDue ? calendarDaysUntil(s.nextTaskDue) : null;
  const nextAppt = s?.nextAppointment ? toDate(s.nextAppointment) : null;
  const upcomingAppt = nextAppt && nextAppt.getTime() >= Date.now() ? nextAppt : null;
  const apptDays = upcomingAppt ? calendarDaysUntil(upcomingAppt) : null;

  const open = (tab = "details") => onEdit?.(deal, tab);

  // Clicks on the card body open it. Clicks on its own controls, and clicks inside menus / dialogs rendered in a
  // portal (React still bubbles those through the card), do not.
  const handleCardClick = (e) => {
    if (!e.currentTarget.contains(e.target)) return;
    if (e.target.closest("button, a, input, [role='menuitem'], [data-no-card-click]")) return;
    open();
  };

  const callContact = () => {
    if (phone) requestDialer(phone, true);
    else toast.error(t("card.no_phone"));
  };

  const openConversation = () => {
    if (contactId && accountId) navigate(`/account/${accountId}/conversations?contactId=${encodeURIComponent(contactId)}`);
  };

  const viewContact = () => {
    if (contactId && accountId) navigate(`/account/${accountId}/contacts/${contactId}`);
  };

  // Field values for the configurable part of the card (null = nothing to show).
  const getFieldValue = (key) => {
    switch (key) {
      case "business_name":
        return deal.contact_company || deal.business_name || deal.company || null;
      case "primary_company":
        return deal.contact_company || deal.business_name || null;
      case "source":
        return deal.source || null;
      case "lost_reason":
        return status === "lost" ? deal.lost_reason || null : null;
      case "contact_email":
        return email || null;
      case "contact_phone":
        return phone || null;
      case "expected_close_date":
        return formatDate(deal.close_date || deal.expected_close_date);
      case "forecast_probability":
        return `${dealProbability(deal, stages)}%`;
      case "pipeline":
        return pipelineName || null;
      case "stage":
        return stageName || null;
      case "created_on":
        return formatDate(created);
      case "updated_on":
        return formatDate(deal.updated_at || deal.updatedAt);
      case "last_status_change":
        return formatDate(deal.last_status_change || created);
      case "last_stage_change":
        return formatDate(deal.last_stage_change || created);
      case "days_since_stage_change":
        return daysSince(deal.last_stage_change || created);
      case "days_since_status_change":
        return daysSince(deal.last_status_change || created);
      case "days_since_update":
        return daysSince(deal.updated_at || created);
      case "next_task_due":
        return s?.nextTaskDue ? formatDate(s.nextTaskDue) : null;
      case "days_until_next_task":
        return relativeDays(nextTaskDays, { t });
      case "days_until_next_appointment":
        return relativeDays(apptDays, { t });
      default:
        return null;
    }
  };
  const fieldTone = (key) => ((key === "next_task_due" || key === "days_until_next_task") && nextTaskDays !== null && nextTaskDays < 0 ? "text-red-300" : "text-ink-2");

  // Value, contact, status, owner, tags and the name have a fixed place on the card.
  const FIXED = new Set(["opportunity_name", "smart_tags", "opportunity_owner", "value", "contact", "status"]);
  const bodyFields = enabledFields
    .filter((key) => !FIXED.has(key))
    .map((key) => ({ key, val: getFieldValue(key) }))
    .filter((f) => f.val !== null && f.val !== undefined && f.val !== "");

  const ownerName = deal.owner_name || null;
  const showStatusPill = status !== "open" || shows("status");
  const unreadN = s?.unreadMessages || 0;
  const hasUnread = Boolean(s?.unread);
  const unreadText = hasUnread ? (unreadN > 0 ? t("card.unread", { count: unreadN }) : t("card.marked_unread")) : "";

  const iconBtn =
    "relative grid h-6 w-6 shrink-0 place-items-center rounded-md text-ink-4 transition-colors hover:bg-surface-4 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50";

  // Quick actions (Customize Card > Quick Actions).
  const actions = [];
  if (quickActions.call) {
    actions.push(
      <button key="call" type="button" onClick={callContact} className={cn(iconBtn, !phone && "opacity-50")}
        aria-label={phone ? t("card.call", { phone }) : t("card.call_none")} title={phone ? t("card.call", { phone }) : t("card.no_phone_title")}>
        <Phone aria-hidden="true" className="h-3.5 w-3.5" />
      </button>
    );
  }
  if (quickActions.chat && contactId) {
    const badge = hasUnread ? <CountBadge n={unreadN} tone="blue" dot /> : null;
    const suffix = hasUnread ? ` (${unreadText.toLowerCase()})` : "";
    if (phone) {
      actions.push(
        <button key="sms" type="button" onClick={openConversation} className={cn(iconBtn, hasUnread && "text-blue-300")}
          aria-label={t("card.sms_label", { suffix })} title={t("card.sms_title", { suffix: hasUnread ? ` · ${unreadText}` : "" })}>
          <MessageSquare aria-hidden="true" className="h-3.5 w-3.5" />
          {badge}
        </button>
      );
    }
    if (email) {
      actions.push(
        <button key="email" type="button" onClick={openConversation} className={iconBtn}
          aria-label={t("card.email_label", { suffix: phone ? "" : suffix })} title={t("card.email_title", { email })}>
          <Mail aria-hidden="true" className="h-3.5 w-3.5" />
          {!phone && badge}
        </button>
      );
    }
    if (!phone && !email) {
      actions.push(
        <button key="conv" type="button" onClick={openConversation} className={cn(iconBtn, hasUnread && "text-blue-300")}
          aria-label={t("card.conv_label", { suffix })} title={t("card.conv_title", { suffix: hasUnread ? ` · ${unreadText}` : "" })}>
          <MessageSquare aria-hidden="true" className="h-3.5 w-3.5" />
          {badge}
        </button>
      );
    }
  }
  if (quickActions.notes) {
    const n = s?.notes || 0;
    actions.push(
      <button key="notes" type="button" onClick={() => open("notes")} className={iconBtn}
        aria-label={n ? t("card.notes_label", { n }) : t("card.add_note")} title={n ? t("card.notes_title", { count: n }) : t("card.add_note")}>
        <StickyNote aria-hidden="true" className="h-3.5 w-3.5" />
        <CountBadge n={n} />
      </button>
    );
  }
  if (quickActions.tasks) {
    const n = s?.openTasks || 0;
    const overdue = s?.overdueTasks || 0;
    const due = s?.nextTaskDue ? t("card.next_due", { date: formatDate(s.nextTaskDue) }) : "";
    const label = n ? `${t("card.open_tasks", { count: n })}${overdue ? t("card.overdue", { n: overdue }) : ""}${due}` : "";
    actions.push(
      <button key="tasks" type="button" onClick={() => open("tasks")} className={cn(iconBtn, overdue > 0 && "text-red-300")}
        aria-label={n ? t("card.tasks_label", { label }) : t("card.add_task")} title={n ? t("card.tasks_title", { label }) : t("card.add_task")}>
        <CheckSquare aria-hidden="true" className="h-3.5 w-3.5" />
        <CountBadge n={n} tone={overdue > 0 ? "red" : "neutral"} />
      </button>
    );
  }
  if (quickActions.appointment && !upcomingAppt) {
    actions.push(
      <button key="appt" type="button" onClick={() => open("appointments")} className={iconBtn} aria-label={t("card.book")} title={t("card.book")}>
        <CalendarPlus aria-hidden="true" className="h-3.5 w-3.5" />
      </button>
    );
  }
  if (quickActions.tags && tags.length > 0 && !shows("smart_tags")) {
    actions.push(
      <span key="tags" className="inline-flex h-6 shrink-0 items-center gap-1 px-1 text-[11px] text-ink-4 tabular-nums" title={t("card.tags_title", { tags: tags.join(", ") })}>
        <Tag aria-hidden="true" className="h-3.5 w-3.5" />
        {tags.length}
        <span className="sr-only">{t("card.tag_word", { count: tags.length })}</span>
      </span>
    );
  }
  const appt = quickActions.appointment && upcomingAppt ? appointmentLabel(upcomingAppt) : null;

  const menuItem = "gap-2";
  const canMove = canEdit && stages.length > 1;

  const smartTags = useMemo(() => {
    const list = [];
    const val = Number(deal.monetary_value ?? deal.value ?? deal.amount ?? 0);
    const createdAt = deal.created_at || deal.created_date;
    const ageDays = createdAt ? (Date.now() - new Date(createdAt).getTime()) / (1000 * 60 * 60 * 24) : 999;
    const hasOwner = Boolean(deal.owner_id || deal.assigned_to || deal.owner);

    if (val >= 10000) {
      list.push({ label: t("card.smart.high_value"), color: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30" });
    } else if (val >= 5000 && ageDays <= 7) {
      list.push({ label: t("card.smart.hot_deal"), color: "bg-amber-500/15 text-amber-300 border-amber-500/30" });
    }
    if (ageDays <= 3) {
      list.push({ label: t("card.smart.new_lead"), color: "bg-blue-500/15 text-blue-300 border-blue-500/30" });
    }
    if (!hasOwner && status === "open") {
      list.push({ label: t("card.smart.unassigned"), color: "bg-surface-3 text-ink-2 border-line-2" });
    }
    if (stale) {
      list.push({ label: t("card.smart.stale"), color: "bg-red-500/15 text-red-300 border-red-500/30" });
    }
    return list;
  }, [deal, status, stale, t]);

  return (
    <article
      aria-labelledby={titleId}
      draggable={canEdit}
      onDragStart={canEdit ? (e) => onDragStart?.(e, deal) : undefined}
      onDragEnd={canEdit ? onDragEnd : undefined}
      onClick={handleCardClick}
      className={cn(
        "group/card relative select-none overflow-hidden rounded-lg border bg-surface-2 pl-3.5 pr-2.5",
        layout === "compact" ? "py-2" : "py-2.5",
        canEdit ? "cursor-grab active:cursor-grabbing" : "cursor-pointer",
        "transition-[border-color,background-color,opacity,transform] duration-150 hover:bg-surface-3 focus-within:border-line-2",
        stale ? "border-amber-500/30 hover:border-amber-500/50" : "border-line hover:border-line-2",
        isBeingDragged ? "scale-[0.98] border-primary/50 opacity-40" : "opacity-100"
      )}
    >
      {/* Stage color on the card edge */}
      <span aria-hidden="true" className="absolute inset-y-0 left-0 w-[3px]" style={{ background: stage?.color || "hsl(var(--line-2))" }} />

      {/* Title row */}
      <div className="flex items-start gap-1.5">
        <div className="min-w-0 flex-1">
          <h4 className="text-[13px] font-medium leading-5 text-ink">
            <button
              type="button"
              id={titleId}
              onClick={() => open()}
              title={title}
              className="block max-w-full truncate rounded-sm text-left hover:underline hover:decoration-ink-4 hover:underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
            >
              {title}
            </button>
          </h4>
          {(deal.contact_name || deal.contact_company) && (
            <p className="truncate text-[12px] leading-4 text-ink-3">
              {deal.contact_name || ""}
              {deal.contact_name && deal.contact_company ? " · " : ""}
              {deal.contact_company || ""}
            </p>
          )}
        </div>

        {shows("opportunity_owner") && ownerName && (
          <span
            className={cn(
              "mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full border border-line-2 text-[9.5px] font-semibold text-ink-2",
              getAvatarBgColor(ownerName)
            )}
            title={t("card.owner", { name: ownerName })}
          >
            <span aria-hidden="true">{getInitials(ownerName)}</span>
            <span className="sr-only">{t("card.owner", { name: ownerName })}</span>
          </span>
        )}

        <div data-no-card-click className="-mr-1 shrink-0">
          <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className={cn(
                  "grid h-6 w-6 place-items-center rounded-md text-ink-4 transition-opacity hover:bg-surface-4 hover:text-ink",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
                  // Hidden until hover only where hovering exists; always there on touch screens and with keyboard focus.
                  "opacity-0 group-hover/card:opacity-100 group-focus-within/card:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100"
                )}
                aria-label={t("card.actions_for", { title })}
              >
                <MoreHorizontal aria-hidden="true" className="h-4 w-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              <DropdownMenuItem onSelect={() => open()} className={menuItem}>
                {canEdit ? <Pencil aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" /> : <Eye aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />}
                <span>{canEdit ? t("card.edit") : t("card.view")}</span>
              </DropdownMenuItem>
              {contactId && accountId && (
                <>
                  <DropdownMenuItem onSelect={viewContact} className={menuItem}>
                    <User aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
                    <span>{t("card.view_contact")}</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={openConversation} className={menuItem}>
                    <MessageSquare aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
                    <span>{t("card.open_conversation")}</span>
                  </DropdownMenuItem>
                </>
              )}

              {canEdit && (
                <>
                  <DropdownMenuSeparator />
                  {status !== "won" && (
                    <DropdownMenuItem onSelect={() => onStatusChange?.(deal, "won")} className={menuItem}>
                      <Trophy aria-hidden="true" className="h-3.5 w-3.5 text-emerald-400" />
                      <span>{t("card.mark_won")}</span>
                    </DropdownMenuItem>
                  )}
                  {status !== "lost" && (
                    <DropdownMenuItem onSelect={() => onStatusChange?.(deal, "lost")} className={menuItem}>
                      <XCircle aria-hidden="true" className="h-3.5 w-3.5 text-red-400" />
                      <span>{t("card.mark_lost")}</span>
                    </DropdownMenuItem>
                  )}
                  {status !== "abandoned" && (
                    <DropdownMenuItem onSelect={() => onStatusChange?.(deal, "abandoned")} className={menuItem}>
                      <Archive aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
                      <span>{t("card.mark_abandoned")}</span>
                    </DropdownMenuItem>
                  )}
                  {status !== "open" && (
                    <DropdownMenuItem onSelect={() => onStatusChange?.(deal, "open")} className={menuItem}>
                      <RotateCcw aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
                      <span>{t("card.reopen")}</span>
                    </DropdownMenuItem>
                  )}
                </>
              )}

              {canMove && (
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger className={menuItem}>
                    <ArrowRightCircle aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
                    <span>{t("card.move_to_stage")}</span>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="w-52">
                    {stages.map((st) => {
                      const isCurrent = stage ? st.id === stage.id : st.name === stageName;
                      return (
                        <DropdownMenuItem
                          key={st.id || st.name}
                          disabled={isCurrent}
                          onSelect={() => onMoveToStage?.(deal, st)}
                          className={menuItem}
                        >
                          <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ background: st.color || "hsl(var(--line-2))" }} />
                          <span className="truncate">{st.name}</span>
                          {isCurrent && <Check aria-label={t("card.current_stage")} className="ml-auto h-3.5 w-3.5 text-blue-400" />}
                        </DropdownMenuItem>
                      );
                    })}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              )}

              {canDelete ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onSelect={() => onDelete?.(deal)}
                    className="gap-2 text-red-300 focus:bg-red-500/10 focus:text-red-300"
                  >
                    <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                    <span>{t("card.delete")}</span>
                  </DropdownMenuItem>
                </>
              ) : (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem disabled title={t("card.locked")} className="cursor-not-allowed gap-2 data-[disabled]:pointer-events-auto">
                    <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                    <span>{t("card.delete")}</span>
                    <Lock aria-hidden="true" className="ml-auto !size-3 text-ink-4" /><span className="sr-only">{t("card.locked_sr")}</span>
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {/* Value, status, time in stage */}
      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
        {shows("value") && <span className="text-[13px] font-medium tabular-nums text-ink">{money}</span>}
        {showStatusPill && (
          <StatusPill tone={statusInfo.tone} className="py-0 text-[11px]">
            {t(`modal.status.${status}`, { defaultValue: statusInfo.label })}
          </StatusPill>
        )}
        {stale ? (
          <span
            className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-1.5 text-[11px] font-medium leading-[18px] text-amber-300"
            title={stage?.rot_days ? t("card.stale_title_rot", { days: t("card.days", { count: days }), rot: t("card.days", { count: stage.rot_days }) }) : t("card.stale_title", { days: t("card.days", { count: days }) })}
          >
            <AlertTriangle aria-hidden="true" className="h-3 w-3" />
            {t("card.stale_badge", { days: t("card.days", { count: days }) })}
          </span>
        ) : knowsStageTime ? (
          <span className="text-[11.5px] tabular-nums text-ink-4" title={stageName ? t("card.in_stage_title", { days: t("card.days", { count: days }), stage: stageName }) : t("card.in_this_stage_title", { days: t("card.days", { count: days }) })}>
            {days === 0 ? t("card.new_in_stage") : t("card.days_in_stage", { n: days })}
          </span>
        ) : null}
        {hasUnread && !(quickActions.chat && contactId) && (
          <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-blue-300">
            <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-blue-400" />
            {unreadText}
          </span>
        )}
      </div>

      {status === "lost" && deal.lost_reason && !shows("lost_reason") && (
        <p className="mt-1.5 truncate text-[12px] text-ink-3" title={deal.lost_note ? `${deal.lost_reason}: ${deal.lost_note}` : deal.lost_reason}>
          <span className="text-ink-4">{t("card.lost_reason")}</span> {deal.lost_reason}
        </p>
      )}

      {/* Smart Tags & Standard Tags */}
      {shows("smart_tags") && (smartTags.length > 0 || tags.length > 0) && (
        <div className="mt-2 flex flex-wrap items-center gap-1">
          {smartTags.map((st) => (
            <span
              key={st.label}
              className={cn("inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold leading-3", st.color)}
            >
              {st.label}
            </span>
          ))}
          {tags.slice(0, 3).map((tag, idx) => (
            <TagBadge key={`${tag}-${idx}`} tag={tag} showParent={true} size="xs" />
          ))}
          {tags.length > 3 && (
            <span className="text-[11px] tabular-nums text-ink-4" title={tags.slice(3).join(", ")}>+{tags.length - 3}</span>
          )}
        </div>
      )}

      {/* Fields chosen in Customize Card */}
      {bodyFields.length > 0 && (
        <dl
          className={cn(
            "mt-2 grid gap-y-0.5 text-[12px] leading-[18px]",
            layout === "unlabeled" ? "grid-cols-1" : "grid-cols-[auto_minmax(0,1fr)] gap-x-2",
            layout === "compact" && "text-[11.5px] leading-4"
          )}
        >
          {bodyFields.map(({ key, val }) => {
            const label = cardFieldLabel(key, t);
            if (layout === "unlabeled") {
              return (
                <div key={key} className="min-w-0">
                  <dt className="sr-only">{label}</dt>
                  <dd className={cn("truncate", fieldTone(key))} title={`${label}: ${val}`}>{val}</dd>
                </div>
              );
            }
            return (
              <React.Fragment key={key}>
                <dt className="max-w-[110px] truncate text-ink-4" title={label}>{label}</dt>
                <dd className={cn("truncate tabular-nums", fieldTone(key))} title={String(val)}>{val}</dd>
              </React.Fragment>
            );
          })}
        </dl>
      )}

      {/* Quick actions */}
      {(actions.length > 0 || appt) && (
        <div data-no-card-click className="mt-2 flex items-center gap-0.5 border-t border-line pt-1.5">
          {actions}
          {appt && (
            <button
              type="button"
              onClick={() => open("appointments")}
              className="ml-auto inline-flex h-6 min-w-0 items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-2 text-[11px] font-medium text-blue-300 transition-colors hover:bg-primary/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
              aria-label={s?.upcomingAppointments > 1 ? t("card.next_appt_label_more", { when: appt.full, n: s.upcomingAppointments }) : t("card.next_appt_label", { when: appt.full })}
              title={t("card.next_appt_title", { when: appt.full })}
            >
              <Calendar aria-hidden="true" className="h-3 w-3 shrink-0" />
              <span className="truncate tabular-nums">{appt.short}</span>
            </button>
          )}
        </div>
      )}
    </article>
  );
}
