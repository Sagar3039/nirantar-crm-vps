import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { CalendarPlus, Zap } from "lucide-react";
import { toast } from "sonner";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { calList } from "@/lib/calendarsApi";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { useTranslation } from "@/i18n/react";

/** The public page a client books on (the same address the Calendars page shares). */
export const bookingLink = (accountId, cal, origin = window.location.origin) => `${origin}/book/${accountId}/${cal.slug || cal.id}`;

const ITEM = "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] text-ink-2 hover:bg-surface-3 hover:text-ink";

/**
 * The composer's lightning button: the public booking link of each active calendar, and a ready-made call-back line.
 * onInsert(text) adds a line to the message. Calendars are read when the menu opens.
 */
export default function QuickLinks({ accountId, onInsert, triggerClassName }) {
  const { t } = useTranslation("conversations");
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [state, setState] = useState({ status: "loading", calendars: [] });

  useEffect(() => {
    if (!open || !accountId) return undefined;
    let live = true;
    setState((s) => (s.status === "ready" ? s : { status: "loading", calendars: [] }));
    calList(accountId, "BookingCalendar")
      .then((list) => { if (live) setState({ status: "ready", calendars: (list || []).filter((c) => c && c.active !== false && !c.deleted_at) }); })
      .catch(() => { if (live) setState({ status: "failed", calendars: [] }); });
    return () => { live = false; };
  }, [open, accountId]);

  const insert = (text) => {
    onInsert(text);
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button aria-label={t("thread.composer.quick_link")} type="button" className={triggerClassName} title={t("thread.composer.quick_link")}>
          <Zap aria-hidden="true" className="h-4 w-4" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-1.5" align="start" data-quick-links="">
        <p className="eyebrow px-2 pb-1 pt-1">{t("thread.composer.booking_links")}</p>
        {state.status === "loading" ? (
          <SkeletonGroup label={t("thread.composer.booking_loading")}>
            {["w-3/5", "w-2/5"].map((w) => <div key={w} className="flex h-8 items-center px-2"><Skeleton className={`h-3 ${w}`} /></div>)}
          </SkeletonGroup>
        ) : state.status === "failed" ? (
          <p role="alert" className="px-2 py-1.5 text-[12.5px] text-ink-3">{t("thread.composer.booking_failed")}</p>
        ) : state.calendars.length === 0 ? (
          <button type="button" onClick={() => navigate(`/account/${accountId}/settings-account?tab=calendars&new=1`)} className={ITEM}>
            <CalendarPlus aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-4" />
            {t("thread.composer.create_calendar")}
          </button>
        ) : (
          <div className="max-h-56 overflow-y-auto">
            {state.calendars.map((cal) => (
              <button
                key={cal.id}
                type="button"
                data-booking-link={cal.id}
                onClick={() => {
                  insert(t("thread.composer.book_here", { link: bookingLink(accountId, cal) }));
                  toast.success(t("thread.composer.calendar_added"));
                }}
                className={ITEM}
              >
                <span className="truncate">{cal.title || cal.name || cal.slug}</span>
              </button>
            ))}
          </div>
        )}
        <p className="eyebrow mt-1 border-t border-line px-2 pb-1 pt-2">{t("thread.composer.other_links")}</p>
        <button type="button" onClick={() => insert(t("thread.composer.callback_text"))} className={ITEM}>
          {t("thread.composer.callback")}
        </button>
      </PopoverContent>
    </Popover>
  );
}
