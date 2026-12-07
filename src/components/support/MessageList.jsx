import { BRAND } from "@/lib/brand";
import { BadgeCheck, CheckCircle2, Loader2, Lock, RotateCcw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { statusLine } from "@/lib/supportModel";
import { When } from "./parts";
import { PrivateScreenshot } from "./Screenshots";
import { useTranslation } from "@/i18n/react";

function Badge({ children, icon: Icon, tone }) {
  const tones = { team: "border-primary/30 bg-primary/10 text-blue-300", note: "border-amber-500/25 bg-amber-500/10 text-amber-300" };
  return <span className={cn("inline-flex items-center gap-1 rounded-full border px-1.5 text-[11px] font-medium leading-[18px]", tones[tone])}><Icon aria-hidden="true" className="h-3 w-3" /> {children}</span>;
}

/**
 * A thread, oldest first. Text is always text. With `team` it is the inbox: the requester has a name (`requester`), notes
 * show and can be deleted (onDeleteNote).
 */
export default function MessageList({ requestId, messages, loadingMore = false, onMore, team = false, requester = "", onDeleteNote, busy = false }) {
  const { t } = useTranslation("support");
  return (
    <>
      {messages.nextCursor && (
        <div className="border-b border-line px-5 py-3">
          <Button type="button" variant="outline" size="sm" onClick={onMore} disabled={loadingMore}>
            {loadingMore && <Loader2 aria-hidden="true" className="animate-spin" />} {t("request.messages.show_earlier")}
          </Button>
        </div>
      )}
      <ol aria-label={t("request.messages.label")} className="divide-y divide-line">
        {messages.items.map((m) => (m.kind === "status" ? (
          <li key={m.id} className="flex items-center gap-2 px-5 py-2.5 text-[12px] text-ink-3">
            {m.status === "solved" ? <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5 text-emerald-400" /> : <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />}
            <span>{statusLine(m, { mine: !team })} · <When at={m.created_at} /></span>
          </li>
        ) : (
          <li key={m.id} className={cn("px-5 py-3.5", m.kind === "team" && "bg-primary/[0.06]", m.kind === "note" && "bg-amber-500/[0.06]")}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[13px] font-medium text-ink">{team ? m.author || requester || t("request.messages.the_requester") : m.mine && !m.team ? t("request.messages.you") : m.author}</span>
              {m.kind === "team" && <Badge icon={BadgeCheck} tone="team">{t("request.messages.brand_support", { brand: BRAND.name })}</Badge>}
              {m.kind === "note" && <Badge icon={Lock} tone="note">{t("request.messages.internal_note")}</Badge>}
              <span className="text-[12px] text-ink-3"><When at={m.created_at} /></span>
              {m.kind === "note" && onDeleteNote && (
                <Button type="button" size="icon" variant="ghost" className="ml-auto h-7 w-7 text-ink-4 hover:text-red-300" aria-label={t("request.messages.delete_note")} disabled={busy} onClick={() => onDeleteNote(m)}><Trash2 aria-hidden="true" /></Button>
              )}
            </div>
            <p className="mt-1 whitespace-pre-line break-words text-[13.5px] leading-6 text-ink-2">{m.body}</p>
            {m.files.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-2">
                {m.files.map((f, i) => <PrivateScreenshot key={f.id} requestId={requestId} messageId={m.id} file={f} number={i + 1} />)}
              </div>
            )}
          </li>
        )))}
      </ol>
    </>
  );
}

/** Puts an older page in front of what is shown, without repeating anything. */
export function withOlder(messages, page) {
  const have = new Set(messages.items.map((m) => m.id));
  return { items: [...page.items.filter((m) => !have.has(m.id)), ...messages.items], nextCursor: page.nextCursor };
}
