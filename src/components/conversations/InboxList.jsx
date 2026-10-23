import React from "react";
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
  CheckSquare,
  Square,
  Building2
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";

const AVATAR_COLORS = [
  "bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300",
  "bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300",
  "bg-purple-100 text-purple-700 dark:bg-purple-950 dark:text-purple-300",
  "bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300",
  "bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300",
  "bg-cyan-100 text-cyan-700 dark:bg-cyan-950 dark:text-cyan-300",
  "bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300"
];

function getAvatarColor(name = "") {
  let h = 0;
  for (let i = 0; i < name.length; i++) h += name.charCodeAt(i);
  return AVATAR_COLORS[Math.abs(h) % AVATAR_COLORS.length];
}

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

const TABS = [
  { id: "Recent", label: "Recent" },
  { id: "All", label: "All" },
  { id: "Unread", label: "Unread" },
  { id: "Starred", label: "Starred" },
];

export default function InboxList({
  items,
  selectedId,
  onSelect,
  tab,
  setTab,
  checked,
  onToggleCheck,
  onToggleCheckAll,
  starred,
  onToggleStar,
  unreadCount,
  search,
  setSearch,
  onBulkMarkRead,
  onBulkStar,
  onBulkDelete,
  onBulkExport,
  onBulkAssign,
  onBulkAddTag,
  onClearSelection,
  className,
}) {
  const allChecked = items.length > 0 && items.every((i) => checked.includes(i.contact.id));
  const isBulkActive = checked.length > 0;

  return (
    <TooltipProvider delayDuration={150}>
      <div className={cn("w-[320px] lg:w-[360px] flex-shrink-0 border-r border-border bg-card flex flex-col min-h-0 h-full select-none", className)}>
        {/* Header with Title and Search Input */}
        <div className="p-4 border-b border-border space-y-3 flex-shrink-0">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <h2 className="text-base font-extrabold text-foreground tracking-tight">Conversations</h2>
              {items.length > 0 && (
                <span className="text-xs font-mono font-bold bg-muted text-muted-foreground px-2 py-0.5 rounded-full">
                  {items.length}
                </span>
              )}
            </div>
          </div>

          {/* Search Bar */}
          <div className="relative">
            <Search className="w-4 h-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search contacts, messages, phones..."
              className="w-full bg-muted/60 border border-input rounded-xl pl-9 pr-8 py-2 text-xs text-foreground placeholder:text-muted-foreground outline-none focus:ring-1 focus:ring-primary focus:bg-background transition-all"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground p-0.5 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Filter Pills */}
          <div className="flex items-center gap-1 bg-muted/60 p-1 rounded-xl">
            {TABS.map((t) => {
              const isActive = tab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  className={cn(
                    "flex-1 py-1.5 text-xs font-semibold rounded-lg transition-all flex items-center justify-center gap-1.5 cursor-pointer",
                    isActive
                      ? "bg-card text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  <span>{t.label}</span>
                  {t.id === "Unread" && unreadCount > 0 && (
                    <span className="text-[10px] font-bold text-white bg-blue-600 rounded-full px-1.5 py-0.2">
                      {unreadCount}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* BULK ACTIONS TOOLBAR (Appears when items are selected) */}
        {isBulkActive ? (
          <div className="px-3 py-2 border-b border-primary/30 bg-primary/10 flex items-center justify-between gap-1 flex-shrink-0 animate-in fade-in-0 duration-150">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onToggleCheckAll}
                className="text-primary hover:opacity-80 transition-opacity cursor-pointer p-0.5"
                title={allChecked ? "Deselect All" : "Select All"}
              >
                {allChecked ? <CheckSquare className="w-4 h-4 text-primary" /> : <Square className="w-4 h-4 text-primary" />}
              </button>
              <span className="text-xs font-bold text-primary whitespace-nowrap">
                {checked.length} Selected
              </span>
            </div>

            {/* Action Icon Buttons */}
            <div className="flex items-center gap-1">
              {/* Mark as Read */}
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={onBulkMarkRead}
                    className="p-1.5 rounded-lg bg-card hover:bg-muted text-foreground border border-border/80 shadow-2xs transition-colors cursor-pointer"
                  >
                    <MailOpen className="w-3.5 h-3.5" />
                  </button>
                </TooltipTrigger>
                <TooltipContent className="text-xs">Mark as Read</TooltipContent>
              </Tooltip>

              {/* Star / Unstar */}
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={onBulkStar}
                    className="p-1.5 rounded-lg bg-card hover:bg-muted text-amber-500 border border-border/80 shadow-2xs transition-colors cursor-pointer"
                  >
                    <Star className="w-3.5 h-3.5 fill-amber-500" />
                  </button>
                </TooltipTrigger>
                <TooltipContent className="text-xs">Star Selected</TooltipContent>
              </Tooltip>

              {/* Assign Staff */}
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={onBulkAssign}
                    className="p-1.5 rounded-lg bg-card hover:bg-muted text-foreground border border-border/80 shadow-2xs transition-colors cursor-pointer"
                  >
                    <UserCheck className="w-3.5 h-3.5" />
                  </button>
                </TooltipTrigger>
                <TooltipContent className="text-xs">Assign Staff</TooltipContent>
              </Tooltip>

              {/* Add Tag */}
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={onBulkAddTag}
                    className="p-1.5 rounded-lg bg-card hover:bg-muted text-foreground border border-border/80 shadow-2xs transition-colors cursor-pointer"
                  >
                    <Tag className="w-3.5 h-3.5" />
                  </button>
                </TooltipTrigger>
                <TooltipContent className="text-xs">Add Tag</TooltipContent>
              </Tooltip>

              {/* Export Selected */}
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={onBulkExport}
                    className="p-1.5 rounded-lg bg-card hover:bg-muted text-foreground border border-border/80 shadow-2xs transition-colors cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                  </button>
                </TooltipTrigger>
                <TooltipContent className="text-xs">Export CSV</TooltipContent>
              </Tooltip>

              {/* Delete Selected */}
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={onBulkDelete}
                    className="p-1.5 rounded-lg bg-card hover:bg-destructive/15 text-destructive border border-border/80 shadow-2xs transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </TooltipTrigger>
                <TooltipContent className="text-xs">Delete Threads</TooltipContent>
              </Tooltip>

              {/* Clear Selection */}
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={onClearSelection}
                    className="p-1.5 rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </TooltipTrigger>
                <TooltipContent className="text-xs">Deselect All</TooltipContent>
              </Tooltip>
            </div>
          </div>
        ) : (
          /* Normal Select All Row */
          <div className="px-4 py-2 border-b border-border/70 flex items-center justify-between text-xs text-muted-foreground bg-muted/20 flex-shrink-0">
            <label className="flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={allChecked}
                onChange={onToggleCheckAll}
                className="rounded text-primary h-3.5 w-3.5 border-input cursor-pointer"
              />
              <span className="text-xs font-medium">Select All</span>
            </label>
            <span className="text-[11px] text-muted-foreground">
              {items.length} conversation{items.length === 1 ? "" : "s"}
            </span>
          </div>
        )}

        {/* Contact Conversation List */}
        <div className="flex-1 overflow-y-auto divide-y divide-border/60">
          {items.length === 0 ? (
            <div className="text-center py-16 px-4 space-y-2 text-muted-foreground">
              <MessageSquare className="w-8 h-8 mx-auto opacity-30" />
              <p className="text-sm font-semibold text-foreground">No conversations found</p>
              <p className="text-xs">Incoming messages and replies will appear here.</p>
            </div>
          ) : (
            items.map(({ contact: c, last, isUnread: itemIsUnread }) => {
              const name = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.name || c.phone || "Unnamed Contact";
              const isSelected = selectedId === c.id || (Array.isArray(c._allIds) && c._allIds.includes(selectedId));
              const initials = name.split(/\s+/).map((n) => n[0]).join("").slice(0, 2).toUpperCase();
              const isUnread = isSelected ? false : (itemIsUnread !== undefined ? itemIsUnread : Boolean(last && (last.isIncoming || last.from === "contact") && !last.read));
              const channelType = last?.type || "sms";

              return (
                <div
                  key={c.id}
                  onClick={() => onSelect(c)}
                  className={cn(
                    "flex items-start gap-3 p-3.5 transition-all cursor-pointer group relative",
                    isSelected
                      ? "bg-primary/5 border-l-3 border-l-primary shadow-xs"
                      : "hover:bg-muted/40",
                    checked.includes(c.id) && "bg-primary/5"
                  )}
                >
                  {/* Selection Checkbox */}
                  <input
                    type="checkbox"
                    checked={checked.includes(c.id)}
                    onClick={(e) => e.stopPropagation()}
                    onChange={() => onToggleCheck(c.id)}
                    className="mt-1 rounded text-primary h-3.5 w-3.5 border-input cursor-pointer flex-shrink-0"
                  />

                  {/* Avatar */}
                  <div
                    className={cn(
                      "w-10 h-10 rounded-full flex items-center justify-center text-xs font-extrabold flex-shrink-0 shadow-xs",
                      getAvatarColor(name)
                    )}
                  >
                    {initials}
                  </div>

                  {/* Main Card Content */}
                  <div className="flex-1 min-w-0 space-y-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <p className={cn("text-xs truncate text-foreground", isUnread ? "font-extrabold text-foreground" : "font-semibold")}>
                          {name}
                        </p>
                        {(c.company || c.business_name) && (
                          <span
                            className="inline-flex items-center gap-0.5 text-[10px] font-medium text-muted-foreground/90 bg-muted/60 px-1.5 py-0.2 rounded truncate max-w-[110px]"
                            title={c.company || c.business_name}
                          >
                            <Building2 className="w-2.5 h-2.5 flex-shrink-0 text-muted-foreground/70" />
                            <span className="truncate">{c.company || c.business_name}</span>
                          </span>
                        )}
                      </div>
                      <span className="text-[11px] text-muted-foreground font-mono flex-shrink-0">
                        {formatMsgTime(last?.timestamp)}
                      </span>
                    </div>

                    <p className={cn("text-xs line-clamp-1 leading-snug", isUnread ? "font-semibold text-foreground" : "text-muted-foreground")}>
                      {last?.text || c.phone || "Click to start conversation"}
                    </p>

                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <div className="flex items-center gap-1.5">
                        {channelType === "whatsapp" && (
                          <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-600 bg-emerald-50 dark:bg-emerald-950 dark:text-emerald-400 px-1.5 py-0.2 rounded">
                            <MessageSquare className="w-2.5 h-2.5" /> WhatsApp
                          </span>
                        )}
                        {channelType === "email" && (
                          <span className="inline-flex items-center gap-1 text-[10px] font-bold text-purple-600 bg-purple-50 dark:bg-purple-950 dark:text-purple-400 px-1.5 py-0.2 rounded">
                            <Mail className="w-2.5 h-2.5" /> Email
                          </span>
                        )}
                        {(channelType === "sms" || !channelType) && (
                          <span className="inline-flex items-center gap-1 text-[10px] font-bold text-blue-600 bg-blue-50 dark:bg-blue-950 dark:text-blue-400 px-1.5 py-0.2 rounded">
                            <MessageCircle className="w-2.5 h-2.5" /> SMS
                          </span>
                        )}
                      </div>

                      {/* Star Button */}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleStar(c.id);
                        }}
                        className="p-1 hover:bg-muted rounded text-muted-foreground hover:text-amber-500 transition-colors"
                      >
                        <Star
                          className={cn(
                            "w-3.5 h-3.5",
                            starred.includes(c.id) ? "text-amber-500 fill-amber-500" : "text-muted-foreground/40"
                          )}
                        />
                      </button>
                    </div>
                  </div>

                  {/* Unread Blue Dot Indicator */}
                  {isUnread && (
                    <span className="w-2 h-2 rounded-full bg-blue-600 absolute right-3 top-3.5 ring-2 ring-card" />
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </TooltipProvider>
  );
}