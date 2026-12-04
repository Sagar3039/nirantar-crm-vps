import React, { useEffect, useMemo, useState } from "react";
import {
  Star,
  Search,
  MessageSquare,
  MessageCircle,
  Mail,
  X,
  Trash2,
  MailOpen,
  UserCheck,
  Tag,
  Download,
  Inbox,
  SearchX,
  EyeOff,
  Workflow,
  Sparkles,
  Phone,
  MessagesSquare,
  Facebook,
  Instagram,
  ChevronDown,
  Loader2,
  ListFilter,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { unreadBadge } from "@/lib/conversationReadModel";
import { INBOX_CHANNEL_FILTERS, channelLabel } from "@/lib/conversationChannels";
import { Segmented, EmptyState } from "@/components/app/kit";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";

function formatMsgTime(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  const now = new Date();
  const isToday = d.toDateString() === now.toDateString();
  if (isToday) {
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

/** Channel badge of a conversation row: the channel of its latest message. */
const CHANNEL_BADGE = {
  sms: { icon: MessageCircle, className: "text-blue-300 bg-blue-500/10" },
  whatsapp: { icon: MessageSquare, className: "text-emerald-300 bg-emerald-500/10" },
  email: { icon: Mail, className: "text-sky-300 bg-sky-500/10" },
  call: { icon: Phone, className: "text-orange-300 bg-orange-500/10" },
  live_chat: { icon: MessagesSquare, className: "text-violet-300 bg-violet-500/10" },
  facebook: { icon: Facebook, className: "text-blue-300 bg-blue-500/10" },
  instagram: { icon: Instagram, className: "text-pink-300 bg-pink-500/10" },
};

export function ChannelBadge({ type, className }) {
  const badge = CHANNEL_BADGE[type] || CHANNEL_BADGE.sms;
  const Icon = badge.icon;
  const label = channelLabel(type);
  return (
    <span title={label} className={cn("grid h-4 w-4 shrink-0 place-items-center rounded", badge.className, className)} data-channel={type || "sms"}>
      <Icon aria-hidden="true" className="h-2.5 w-2.5" />
      <span className="sr-only">{label}</span>
    </span>
  );
}

// GoHighLevel's Team inbox order; the page opens on Unread (src/lib/conversationInboxTab.js).
const TABS = [
  { id: "Unread", label: "Unread" },
  { id: "All", label: "All" },
  { id: "Recent", label: "Recent" },
  { id: "Starred", label: "Starred" },
];

/** Rows drawn at a time; scrolling to the end (or "Show more") draws the next ones. */
const ROWS_STEP = 60;

function ToolbarButton({ label, onClick, className, children }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={onClick}
          aria-label={label}
          className={cn("grid h-7 w-7 place-items-center rounded-md text-ink-3 transition-colors hover:bg-surface-4 hover:text-ink", className)}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent className="text-xs">{label}</TooltipContent>
    </Tooltip>
  );
}

export default function InboxList({
  items,
  selectedId,
  onSelect,
  tab,
  setTab,
  channelFilter = "all",
  setChannelFilter,
  sortBy = "latest",
  setSortBy,
  checked,
  onToggleCheck,
  onToggleCheckAll,
  starred, // Set of conversation ids
  onToggleStar,
  unreadCount,
  loading = false, // the first messages are still on their way
  failed = false, // they could not be read
  searching = false, // the server is looking for contacts that are not loaded
  hasOlder = false,
  loadingOlder = false,
  onLoadOlder,
  search,
  setSearch,
  onToggleRead,
  onBulkMarkRead,
  onBulkMarkUnread,
  onMarkAllRead,
  onBulkSms,
  onBulkEmail,
  onBulkWorkflow,
  onOpenGroups,
  groupCount = 0,
  onBulkStar,
  onBulkDelete,
  onBulkExport,
  onBulkAssign,
  onBulkAddTag,
  onClearSelection,
  // The Filters drawer (contact fields, last message): chips of what is applied, each with its own x, and Clear all.
  filterCount = 0,
  filterChips = [],
  onOpenFilters,
  onClearFilter,
  onClearFilters,
  filterSearching = false, // the server is still looking for matching conversations
  filterHasMore = false,
  onLoadMoreMatches,
  className,
}) {
  const checkedIds = useMemo(() => new Set(checked), [checked]);
  const allChecked = items.length > 0 && items.every((i) => checkedIds.has(i.contact.id));
  const isBulkActive = checked.length > 0;

  const [rowLimit, setRowLimit] = useState(ROWS_STEP);
  useEffect(() => { setRowLimit(ROWS_STEP); }, [tab, search, channelFilter, sortBy, filterCount]);
  const filtered = filterCount > 0;
  const visible = useMemo(() => items.slice(0, rowLimit), [items, rowLimit]);
  const showMore = () => setRowLimit((n) => n + ROWS_STEP);
  const onScroll = (e) => {
    const el = e.currentTarget;
    if (visible.length < items.length && el.scrollTop + el.clientHeight > el.scrollHeight - 400) showMore();
  };

  return (
    <TooltipProvider delayDuration={150}>
      <div className={cn("w-[320px] lg:w-[360px] flex-shrink-0 border-r border-line bg-surface-1 flex flex-col min-h-0 h-full select-none", className)}>
        {/* Header: title, search, filter */}
        <div className="flex-shrink-0 space-y-2.5 border-b border-line px-3 pb-3 pt-3">
          <div className="flex items-center justify-between px-1">
            <div className="flex min-w-0 items-center gap-1">
              <h2 className="text-[13px] font-semibold text-ink">
                Inbox
                <span className="ml-1.5 font-normal text-ink-4 tabular-nums" title={hasOlder ? "Loaded conversations. There are older ones." : undefined}>{items.length}{hasOlder || filterHasMore ? "+" : ""}</span>
              </h2>
              {onOpenFilters && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={onOpenFilters}
                      aria-label={filtered ? `Filters, ${filterCount} applied` : "Filters"}
                      data-open-filters=""
                      className={cn(
                        "relative grid h-7 w-7 place-items-center rounded-md transition-colors hover:bg-surface-3 hover:text-ink",
                        filtered ? "text-blue-300" : "text-ink-3"
                      )}
                    >
                      <ListFilter aria-hidden="true" className="h-4 w-4" />
                      {filtered && (
                        <span aria-hidden="true" className="absolute -right-0.5 -top-0.5 grid h-3.5 min-w-3.5 place-items-center rounded-full bg-primary px-0.5 text-[9.5px] font-semibold leading-none text-white tabular-nums">
                          {filterCount}
                        </span>
                      )}
                    </button>
                  </TooltipTrigger>
                  <TooltipContent className="text-xs">Filters</TooltipContent>
                </Tooltip>
              )}
            </div>
            {onOpenGroups && (
              <button
                type="button"
                onClick={onOpenGroups}
                className="inline-flex h-6 items-center gap-1.5 rounded-md px-1.5 text-[12px] text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
                title="Find contacts who asked the same question"
              >
                <Sparkles aria-hidden="true" className="h-3.5 w-3.5" />
                Group by Question
                {groupCount > 0 && <span className="text-ink-4 tabular-nums">{groupCount}</span>}
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <div className="relative min-w-0 flex-1">
              <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-4" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search name, message or phone…"
                aria-label="Search conversations"
                className="h-8 w-full rounded-lg border border-line-2 bg-surface-2 pl-8 pr-7 text-[13px] text-ink placeholder:text-ink-4 transition-colors focus:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 [&::-webkit-search-cancel-button]:hidden"
              />
              {search && (
                <button
                  aria-label="Clear search"
                  type="button"
                  onClick={() => setSearch("")}
                  className="absolute right-1.5 top-1/2 grid h-5 w-5 -translate-y-1/2 place-items-center rounded text-ink-4 hover:text-ink"
                >
                  <X aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            {setChannelFilter && (
              <div className="relative shrink-0">
                <select
                  aria-label="Filter by channel"
                  value={channelFilter}
                  onChange={(e) => setChannelFilter(e.target.value)}
                  className={cn(
                    "h-8 max-w-[110px] cursor-pointer appearance-none rounded-lg border bg-surface-2 pl-2 pr-6 text-[12px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30",
                    channelFilter !== "all" ? "border-primary/50 text-ink" : "border-line-2 text-ink-2"
                  )}
                >
                  {INBOX_CHANNEL_FILTERS.map((f) => (
                    <option key={f.key} value={f.key}>{f.label}</option>
                  ))}
                </select>
                <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-1.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-4" />
              </div>
            )}
            {setSortBy && (
              <div className="relative shrink-0">
                <select
                  aria-label="Sort conversations"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value)}
                  className="h-8 max-w-[95px] cursor-pointer appearance-none rounded-lg border border-line-2 bg-surface-2 pl-2 pr-6 text-[12px] text-ink-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
                >
                  <option value="latest">Latest</option>
                  <option value="oldest">Oldest</option>
                  <option value="unread_first">Unread</option>
                </select>
                <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-1.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-4" />
              </div>
            )}
          </div>

          {filtered && (
            <div data-filter-chips="" className="flex flex-wrap items-center gap-1">
              {filterChips.map((chip) => (
                <span key={chip.key} data-filter-chip="" className="inline-flex max-w-full items-center gap-1 rounded-full border border-primary/40 bg-primary/10 py-0.5 pl-2 pr-0.5 text-[11.5px] text-ink">
                  <span className="truncate">{chip.label}</span>
                  <button
                    type="button"
                    aria-label={`Remove filter: ${chip.label}`}
                    onClick={() => onClearFilter?.(chip)}
                    className="grid h-4 w-4 shrink-0 place-items-center rounded-full text-ink-3 hover:bg-surface-4 hover:text-ink"
                  >
                    <X aria-hidden="true" className="h-3 w-3" />
                  </button>
                </span>
              ))}
              <button type="button" onClick={onClearFilters} className="px-1 text-[11.5px] font-medium text-blue-300 hover:text-blue-200">
                Clear all
              </button>
              {filterSearching && <Loader2 aria-label="Finding matching conversations" className="h-3.5 w-3.5 animate-spin text-ink-4" />}
            </div>
          )}

          <Segmented
            className="flex w-full [&>button]:flex-1"
            value={tab}
            onChange={setTab}
            items={TABS.map((t) => ({
              key: t.id,
              label:
                t.id === "Unread" && unreadCount > 0 ? (
                  <span className="inline-flex items-center gap-1">
                    {t.label}
                    <span className="text-blue-300 tabular-nums">{unreadCount}</span>
                  </span>
                ) : (
                  t.label
                )
            }))}
          />
        </div>

        {/* Selection bar */}
        {isBulkActive ? (
          <div data-bulk-bar="" className="flex-shrink-0 space-y-2 border-b border-line bg-surface-2 px-3 py-2">
            <div className="flex items-center justify-between gap-2">
              <label className="flex cursor-pointer items-center gap-2 text-[12.5px] font-medium text-ink">
                <input
                  type="checkbox"
                  checked={allChecked}
                  onChange={onToggleCheckAll}
                  aria-label={allChecked ? "Deselect all" : "Select all"}
                  className="h-3.5 w-3.5 cursor-pointer rounded border-line-2 accent-[#2563eb]"
                />
                <span className="tabular-nums">{checked.length} selected</span>
              </label>
              <ToolbarButton label="Clear selection" onClick={onClearSelection}>
                <X aria-hidden="true" className="h-3.5 w-3.5" />
              </ToolbarButton>
            </div>
            <div className="flex flex-wrap items-center gap-0.5">
              <ToolbarButton label="Mark as Read" onClick={onBulkMarkRead}><MailOpen aria-hidden="true" className="h-3.5 w-3.5" /></ToolbarButton>
              <ToolbarButton label="Mark as Unread" onClick={onBulkMarkUnread}><EyeOff aria-hidden="true" className="h-3.5 w-3.5" /></ToolbarButton>
              <span className="mx-1 h-4 w-px bg-line" aria-hidden="true" />
              <ToolbarButton label="Send SMS" onClick={onBulkSms}><MessageCircle aria-hidden="true" className="h-3.5 w-3.5" /></ToolbarButton>
              <ToolbarButton label="Send Email" onClick={onBulkEmail}><Mail aria-hidden="true" className="h-3.5 w-3.5" /></ToolbarButton>
              <ToolbarButton label="Add to Workflow" onClick={onBulkWorkflow}><Workflow aria-hidden="true" className="h-3.5 w-3.5" /></ToolbarButton>
              <span className="mx-1 h-4 w-px bg-line" aria-hidden="true" />
              <ToolbarButton label="Add Tag" onClick={onBulkAddTag}><Tag aria-hidden="true" className="h-3.5 w-3.5" /></ToolbarButton>
              <ToolbarButton label="Assign Staff" onClick={onBulkAssign}><UserCheck aria-hidden="true" className="h-3.5 w-3.5" /></ToolbarButton>
              <ToolbarButton label="Star Selected" onClick={onBulkStar}><Star aria-hidden="true" className="h-3.5 w-3.5" /></ToolbarButton>
              <span className="mx-1 h-4 w-px bg-line" aria-hidden="true" />
              <ToolbarButton label="Export CSV" onClick={onBulkExport}><Download aria-hidden="true" className="h-3.5 w-3.5" /></ToolbarButton>
              <ToolbarButton label="Delete Threads" onClick={onBulkDelete} className="hover:bg-red-500/10 hover:text-red-300"><Trash2 aria-hidden="true" className="h-3.5 w-3.5" /></ToolbarButton>
            </div>
          </div>
        ) : (
          items.length > 0 && (
            <div className="flex flex-shrink-0 items-center justify-between border-b border-line px-4 py-1.5 text-[12px] text-ink-3">
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={allChecked}
                  onChange={onToggleCheckAll}
                  className="h-3.5 w-3.5 cursor-pointer rounded border-line-2 accent-[#2563eb]"
                />
                Select All
              </label>
              {tab === "Unread" && unreadCount > 0 && onMarkAllRead && (
                <button
                  type="button"
                  onClick={onMarkAllRead}
                  className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
                >
                  <MailOpen aria-hidden="true" className="h-3.5 w-3.5" /> Mark All as Read
                </button>
              )}
            </div>
          )
        )}

        {/* Conversation rows */}
        <div className="flex-1 overflow-y-auto" onScroll={onScroll}>
          {items.length === 0 && (loading || searching || filterSearching) ? (
            <p role="status" className="flex items-center justify-center gap-2 py-10 text-[12.5px] text-ink-3">
              <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> {loading ? "Loading conversations…" : searching ? "Searching contacts…" : "Finding matching conversations…"}
            </p>
          ) : items.length === 0 ? (
            <EmptyState
              compact
              icon={search || channelFilter !== "all" || filtered ? SearchX : Inbox}
              title={failed ? "Conversations Could Not Be Loaded" : search || filtered ? "No Matching Conversations" : channelFilter !== "all" ? `No ${channelLabel(channelFilter)} Conversations` : tab === "Unread" ? "You're All Caught Up" : tab === "Starred" ? "No Starred Conversations" : "No Conversations Yet"}
              body={
                failed
                  ? "Check your connection and reload the page. If it keeps happening, ask an administrator whether you have access to this sub-account."
                  : search
                  ? "Try a different name, phone number or message text."
                  : filtered
                  ? "No conversation matches these filters. Change them or choose Clear all."
                  : channelFilter !== "all"
                    ? "Nothing here on this channel. Choose All channels to see every conversation."
                    : tab === "Starred"
                      ? "Star a conversation to keep it here."
                      : "Messages and replies from your contacts will show up here."
              }
              className="px-6"
            />
          ) : (
            visible.map(({ contact: c, last, isUnread: itemIsUnread, unreadMessages }) => {
              const name = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.name || c.phone || "Unnamed Contact";
              const isSelected = selectedId === c.id || (Array.isArray(c._allIds) && c._allIds.includes(selectedId));
              const initials = name.split(/\s+/).map((n) => n[0]).join("").slice(0, 2).toUpperCase();
              // The read state comes from the shared model. The open conversation is no exception: opening it does not read it.
              const isUnread = itemIsUnread !== undefined ? itemIsUnread : Boolean(last && (last.isIncoming || last.from === "contact") && !last.read);
              const channelType = last?.type || "sms";
              const isChecked = checkedIds.has(c.id);
              const isStarred = starred.has(c.id);
              const badge = unreadBadge({ isUnread, unreadMessages });

              return (
                <div
                  role="button"
                  tabIndex={0}
                  data-conversation-row=""
                  data-selected={isSelected ? "true" : "false"}
                  data-unread={badge ? "true" : "false"}
                  aria-current={isSelected ? "true" : undefined}
                  aria-label={`${name}${isUnread ? ", unread" : ""}`}
                  onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.currentTarget.click(); } }}
                  key={c.id}
                  onClick={() => onSelect(c)}
                  className={cn(
                    "group relative flex cursor-pointer items-start gap-2.5 border-b border-line/60 py-2.5 pl-2 pr-3 transition-colors",
                    isSelected ? "bg-surface-3" : isChecked ? "bg-surface-2" : "hover:bg-surface-2"
                  )}
                >
                  {isSelected && <span aria-hidden="true" className="absolute inset-y-0 left-0 w-0.5 bg-primary" />}

                  {/* Unread dot / checkbox column */}
                  <div className="relative mt-2 grid h-3.5 w-3.5 shrink-0 place-items-center">
                    {badge && !isChecked && (
                      <span
                        aria-hidden="true"
                        className={cn("h-2 w-2 rounded-full bg-blue-400", !isBulkActive && "group-hover:opacity-0")}
                      />
                    )}
                    <input
                      type="checkbox"
                      checked={isChecked}
                      aria-label={`Select ${name}`}
                      onClick={(e) => e.stopPropagation()}
                      onChange={() => onToggleCheck(c.id)}
                      className={cn(
                        "absolute inset-0 h-3.5 w-3.5 cursor-pointer rounded border-line-2 accent-[#2563eb] transition-opacity",
                        isChecked || isBulkActive ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                      )}
                    />
                  </div>

                  {/* Avatar */}
                  <div
                    aria-hidden="true"
                    className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-line-2 bg-surface-4 text-[11px] font-semibold text-ink-2"
                  >
                    {initials}
                  </div>

                  {/* Content: name + preview. min-w-0 so the preview truncates before the right column. */}
                  <div className="min-w-0 flex-1">
                    <p className={cn("min-w-0 truncate text-[13px]", isUnread ? "font-semibold text-ink" : "font-medium text-ink-2")}>
                      {name}
                    </p>
                    <div className="mt-0.5 flex min-w-0 items-center gap-1.5">
                      <ChannelBadge type={channelType} />
                      <p data-row-preview="" className={cn("min-w-0 flex-1 truncate text-[12.5px]", isUnread ? "text-ink-2" : "text-ink-3")}>
                        {last?.text || (last?.attachments?.length ? `Attachment: ${last.attachments[0].name || "file"}` : "") || c.phone || "No messages yet"}
                      </p>
                    </div>
                  </div>

                  {/* Fixed right column: the time, and under it the unread count (or the hover actions / star). */}
                  <div data-row-meta="" className="flex w-[4.5rem] shrink-0 flex-col items-end gap-0.5">
                    <span className={cn("whitespace-nowrap text-[11.5px] leading-[18px] tabular-nums", isUnread ? "text-ink-2" : "text-ink-4")}>
                      {formatMsgTime(last?.timestamp)}
                    </span>
                    <div className="flex h-5 items-center justify-end gap-1">
                      {badge && (
                        <span
                          data-unread-count={badge.count}
                          className="min-w-[1.25rem] rounded-full bg-primary px-1.5 text-center text-[10.5px] font-semibold leading-4 text-white tabular-nums group-hover:hidden group-focus-within:hidden"
                          aria-label={`${badge.count} unread message${badge.count === "1" ? "" : "s"}`}
                        >
                          {badge.count}
                        </span>
                      )}
                      {isStarred && (
                        <Star aria-label="Starred" className="h-3 w-3 shrink-0 fill-amber-400 text-amber-400 group-hover:hidden group-focus-within:hidden" />
                      )}

                      {/* Row actions (hover) */}
                      <div className="hidden shrink-0 items-center group-hover:flex group-focus-within:flex">
                        {onToggleRead && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onToggleRead(c.id);
                            }}
                            title={isUnread ? "Mark as read" : "Mark as unread"}
                            aria-label={isUnread ? "Mark as read" : "Mark as unread"}
                            className="grid h-5 w-5 place-items-center rounded text-ink-4 hover:bg-surface-4 hover:text-ink"
                          >
                            {isUnread ? <MailOpen aria-hidden="true" className="h-3.5 w-3.5" /> : <Mail aria-hidden="true" className="h-3.5 w-3.5" />}
                          </button>
                        )}
                        <button
                          aria-label={isStarred ? "Unstar conversation" : "Star conversation"}
                          aria-pressed={isStarred}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleStar(c.id);
                          }}
                          className="grid h-5 w-5 place-items-center rounded text-ink-4 hover:bg-surface-4 hover:text-ink"
                        >
                          <Star aria-hidden="true" className={cn("h-3.5 w-3.5", isStarred && "fill-amber-400 text-amber-400")} />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })
          )}
          {visible.length < items.length ? (
            <button
              type="button"
              onClick={showMore}
              className="block w-full py-3 text-center text-[12.5px] text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink"
            >
              Show {Math.min(ROWS_STEP, items.length - visible.length)} more
            </button>
          ) : filtered && filterHasMore && onLoadMoreMatches ? (
            <button
              type="button"
              data-load-more-matches=""
              onClick={onLoadMoreMatches}
              disabled={filterSearching}
              className="flex w-full items-center justify-center gap-2 py-3 text-[12.5px] text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink disabled:opacity-60"
            >
              {filterSearching && <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />}
              {filterSearching ? "Loading…" : "Load more matching conversations"}
            </button>
          ) : hasOlder && !loading && (
            <button
              type="button"
              data-load-older=""
              onClick={onLoadOlder}
              disabled={loadingOlder}
              className="flex w-full items-center justify-center gap-2 py-3 text-[12.5px] text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink disabled:opacity-60"
            >
              {loadingOlder && <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />}
              {loadingOlder ? "Loading…" : "Load older conversations"}
            </button>
          )}
        </div>
      </div>
    </TooltipProvider>
  );
}
