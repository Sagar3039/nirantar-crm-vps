import { Mail, MailOpen, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { Checkbox } from "@/components/ui/checkbox";
import NotificationIcon from "./NotificationIcon";
import { fullTime, timeAgo } from "./notificationUtils";
import { useTranslation } from "@/i18n/react";

function RowAction({ label, onClick, children, disabled }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className="grid h-6 w-6 place-items-center rounded-md text-ink-4 transition-colors hover:bg-surface-4 hover:text-ink focus-visible:bg-surface-4 focus-visible:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60 disabled:pointer-events-none disabled:opacity-40"
    >
      {children}
    </button>
  );
}

/**
 * One notification: the main button opens it (and marks it read); the small buttons on the right flip read/unread
 * and remove it. Used by the bell (compact) and the Notifications page (selectable, roomier).
 */
export default function NotificationRow({
  n,
  now,
  onOpen,
  onToggleRead,
  onRemove,
  selectable = false,
  selected = false,
  onSelectChange,
  compact = false,
  busy = false,
}) {
  const { t } = useTranslation("notifications");
  const title = n.title || t("row.untitled");
  return (
    <li
      className={cn(
        "group relative flex items-start gap-2 rounded-md transition-colors hover:bg-surface-2 focus-within:bg-surface-2",
        compact ? "px-2 py-2" : "px-3 py-2.5",
        !n.read && "bg-surface-2/50",
        selected && "bg-primary/10 hover:bg-primary/15"
      )}
    >
      {selectable && (
        <Checkbox
          checked={selected}
          onCheckedChange={(v) => onSelectChange?.(n, v === true)}
          aria-label={t("row.select", { title })}
          className="mt-1.5 border-line-2 data-[state=checked]:border-primary"
        />
      )}
      <button
        type="button"
        onClick={() => onOpen?.(n)}
        className="flex min-w-0 flex-1 items-start gap-2.5 rounded-sm text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60"
      >
        <NotificationIcon type={n.type} className="mt-0.5" />
        <span className="min-w-0 flex-1">
          <span className={cn("block truncate", compact ? "text-[13px]" : "text-[13.5px]", n.read ? "text-ink-2" : "font-medium text-ink")}>
            {title}
            {!n.read && <span className="sr-only">{t("row.unread_sr")}</span>}
          </span>
          {n.body && <span className={cn("mt-0.5 block text-ink-3", compact ? "line-clamp-2 text-[12px]" : "line-clamp-3 text-[12.5px]")}>{n.body}</span>}
          {n.sub_account_name && <span className="mt-0.5 block truncate text-[11px] text-ink-4">{n.sub_account_name}</span>}
        </span>
      </button>
      <div className="flex flex-shrink-0 flex-col items-end gap-1 pt-0.5">
        <span className="flex items-center gap-1.5">
          <time dateTime={typeof n.created_at === "string" ? n.created_at : undefined} title={fullTime(n.created_at)} className="text-[11px] tabular-nums text-ink-4">
            {timeAgo(n.created_at, now)}
          </time>
          <span aria-hidden="true" className={cn("h-1.5 w-1.5 rounded-full", n.read ? "bg-transparent" : "bg-primary")} />
        </span>
        <span className="flex items-center gap-0.5 opacity-70 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
          {onToggleRead && (
            <RowAction label={n.read ? t("row.mark_unread", { title }) : t("row.mark_read", { title })} onClick={() => onToggleRead(n)} disabled={busy}>
              {n.read ? <Mail aria-hidden="true" className="h-3.5 w-3.5" /> : <MailOpen aria-hidden="true" className="h-3.5 w-3.5" />}
            </RowAction>
          )}
          {onRemove && (
            <RowAction label={t("row.remove", { title })} onClick={() => onRemove(n)} disabled={busy}>
              <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
            </RowAction>
          )}
        </span>
      </div>
    </li>
  );
}
