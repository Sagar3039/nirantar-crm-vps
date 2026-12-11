import React, { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  MoreVertical, Info, Copy, Reply, RotateCw, History, ExternalLink, FileText, Loader2,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { StatusPill } from "@/components/app/kit";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { formatBytes } from "@/lib/conversationMessaging";
import { browserTimeZone } from "@/lib/localeDefaults";
import { buildMessageInfo, formatInfoTime, messageSource, toMs } from "@/lib/messageInfoModel";
import { loadMessageExtras } from "@/lib/messageInfo";
import { useTranslation } from "@/i18n/react";
import { t as tr } from "@/i18n";
import { formatNumber } from "@/i18n/format";

const ICONS = { info: Info, copy: Copy, reply: Reply, resend: RotateCw, activity: History, origin: ExternalLink };

/** Copies `text` and says so (the Clipboard API is missing on insecure origins and some embedded browsers). */
export async function copyToClipboard(text, what) {
  try {
    await navigator.clipboard.writeText(String(text));
    toast.success(tr("conversations:thread.info.copied", { what: what || tr("conversations:thread.info.text") }));
    return true;
  } catch {
    toast.error(tr("conversations:thread.info.copy_failed"));
    return false;
  }
}

/**
 * The "⋮" button beside a chat bubble and its menu. Hidden until the message is hovered or focused where hovering
 * exists; always shown on touch screens; a normal button for the keyboard. `items` come from messageMenuItems().
 */
export function MessageMenu({ items = [], onSelect, align = "end", busyKey = "" }) {
  // "Reply" puts the cursor in the composer: the menu must not take focus back to its button when it closes.
  const focusMovesOn = useRef(false);
  const { t } = useTranslation("conversations");
  if (!items.length) return null;
  const first = items.filter((i) => !["activity", "origin"].includes(i.key));
  const links = items.filter((i) => ["activity", "origin"].includes(i.key));
  const row = (item) => {
    const Icon = ICONS[item.key] || Info;
    const busy = busyKey === item.key;
    const body = (
      <>
        {busy ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin text-ink-3" /> : <Icon aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />}
        <span>{item.label}</span>
      </>
    );
    if (item.href && !item.resolve) {
      return (
        <DropdownMenuItem key={item.key} asChild className="gap-2">
          <Link to={item.href} data-menu-item={item.key}>{body}</Link>
        </DropdownMenuItem>
      );
    }
    return (
      <DropdownMenuItem
        key={item.key}
        disabled={busy}
        onSelect={() => { focusMovesOn.current = item.key === "reply"; onSelect?.(item); }}
        className="gap-2"
        data-menu-item={item.key}
      >
        {body}
      </DropdownMenuItem>
    );
  };
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={t("thread.info.options")}
          data-message-menu
          className={cn(
            "grid h-7 w-7 place-items-center rounded-md text-ink-4 transition-[opacity,background-color,color] hover:bg-surface-3 hover:text-ink",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
            "opacity-0 group-hover/msg:opacity-100 group-focus-within/msg:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100"
          )}
        >
          <MoreVertical aria-hidden="true" className="h-4 w-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={align}
        className="w-52"
        onCloseAutoFocus={(e) => { if (focusMovesOn.current) { e.preventDefault(); focusMovesOn.current = false; } }}
      >
        {first.map(row)}
        {links.length > 0 && first.length > 0 && <DropdownMenuSeparator />}
        {links.map(row)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const STEP_DOT = { neutral: "bg-ink-4", green: "bg-emerald-400", amber: "bg-amber-400", red: "bg-red-400" };

function Row({ label, children, testId }) {
  return (
    <div className="grid grid-cols-[112px_minmax(0,1fr)] gap-3 py-1.5" data-info-row={testId || label}>
      <dt className="text-ink-3">{label}</dt>
      <dd className="min-w-0 break-words text-ink">{children}</dd>
    </div>
  );
}

/** "Message Info": a drawer with everything stored about one message. `message` null = closed. */
export function MessageInfoSheet({ message, contactName = "", accountId = "", onClose }) {
  return (
    <Sheet open={Boolean(message)} onOpenChange={(v) => { if (!v) onClose?.(); }}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 border-line bg-surface-1 p-0 text-ink sm:max-w-md" data-message-info>
        {message && <InfoBody key={String(message.id)} message={message} contactName={contactName} accountId={accountId} />}
      </SheetContent>
    </Sheet>
  );
}

function InfoBody({ message, contactName, accountId }) {
  const { t } = useTranslation("conversations");
  const src = useMemo(() => messageSource(message), [message]);
  const needsExtras = Boolean(src.stored && accountId && (src.campaign_recipient_id || src.bulk_recipient_id || src.campaign_id || src.bulk_action_id));
  // Read once per message (the thread re-maps every message on each Activity change; that must not read again).
  const extrasKey = needsExtras ? [src.campaign_recipient_id, src.bulk_recipient_id, src.campaign_id, src.bulk_action_id, src.contact_id].join("|") : "";
  const [extras, setExtras] = useState({ recipient: null, origin: null, loading: needsExtras });
  useEffect(() => {
    if (!extrasKey) return undefined;
    let live = true;
    loadMessageExtras(src, accountId)
      .then((x) => { if (live) setExtras({ ...x, loading: false }); })
      .catch(() => { if (live) setExtras({ recipient: null, origin: null, loading: false }); });
    return () => { live = false; };
  }, [extrasKey, accountId]);

  const info = useMemo(
    () => buildMessageInfo({ message, contactName, accountId, recipient: extras.recipient, origin: extras.origin }),
    [message, contactName, accountId, extras.recipient, extras.origin]
  );
  const tz = useMemo(() => browserTimeZone(), []);
  const when = formatInfoTime(toMs(src.created_date), tz);
  const last = info.timeline[info.timeline.length - 1];

  return (
    <>
      <div className="border-b border-line px-5 pb-4 pt-5 pr-12">
        <div className="flex flex-wrap items-center gap-2">
          {last && <StatusPill tone={last.tone === "neutral" ? "neutral" : last.tone}>{last.label}</StatusPill>}
          <span className="text-[12px] text-ink-3">{info.channelLabel}</span>
        </div>
        <SheetTitle className="mt-2 text-[16px] font-semibold leading-6 text-ink">{t("thread.info.title")}</SheetTitle>
        <SheetDescription className="mt-0.5 text-[12.5px] text-ink-3">
          {info.heading}{when ? ` · ${when}` : ""}
        </SheetDescription>
      </div>

      <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4 text-[12.5px]">
        {info.text && (
          <p className="line-clamp-4 whitespace-pre-wrap break-words rounded-lg border border-line bg-surface-2 px-3 py-2 text-[13px] leading-relaxed text-ink-2">
            {info.text}
          </p>
        )}

        <section aria-labelledby="msg-info-status">
          <h3 id="msg-info-status" className="mb-2 text-[13px] font-semibold text-ink">{t("thread.info.status")}</h3>
          {info.timeline.length === 0 ? (
            <p className="text-ink-3">{t("thread.info.no_updates")}</p>
          ) : (
            <ol className="space-y-2.5" data-info-timeline>
              {info.timeline.map((step) => (
                <li key={step.key} className="flex gap-2.5" data-step={step.key}>
                  <span aria-hidden="true" className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", STEP_DOT[step.tone] || STEP_DOT.neutral)} />
                  <div className="min-w-0">
                    <p className="text-ink">
                      <span className="font-medium">{step.label}</span>
                      {!step.untimed && (
                        <span className="ml-2 tabular-nums text-ink-3">{step.at ? formatInfoTime(step.at, tz) : t("thread.info.no_time")}</span>
                      )}
                    </p>
                    {step.count > 1 && (
                      <p className="text-ink-3">{step.lastAt ? t("thread.info.times_last", { count: step.count, n: formatNumber(step.count), last: formatInfoTime(step.lastAt, tz) }) : t("thread.info.times", { count: step.count, n: formatNumber(step.count) })}</p>
                    )}
                    {step.until && step.key === "queued" && src.status === "queued" && (
                      <p className="text-ink-3">{t("thread.info.sends_at", { when: formatInfoTime(step.until, tz) })}</p>
                    )}
                    {step.detail && <p className={cn(step.tone === "red" ? "text-red-300" : "text-ink-3")}>{step.detail.charAt(0).toUpperCase() + step.detail.slice(1)}</p>}
                    {step.code && <p className="text-ink-3">{t("thread.info.error_code")} <span className="font-mono">{step.code}</span></p>}
                  </div>
                </li>
              ))}
            </ol>
          )}
          {extras.loading && (
            <SkeletonGroup label={t("thread.info.loading_email")} className="mt-2.5 flex flex-col gap-2.5">
              {["w-44", "w-36"].map((w) => (
                <div key={w} className="flex h-[19px] items-center gap-2.5">
                  <Skeleton className="h-2 w-2 shrink-0 rounded-full" />
                  <Skeleton className={cn("h-2.5", w)} />
                </div>
              ))}
            </SkeletonGroup>
          )}
        </section>

        <section aria-labelledby="msg-info-details">
          <h3 id="msg-info-details" className="mb-1 text-[13px] font-semibold text-ink">{t("thread.info.details")}</h3>
          <dl className="divide-y divide-line/60">
            <Row label={t("thread.info.channel")} testId="channel">{info.channelLabel} · {info.directionLabel}</Row>
            <Row label={info.direction === "inbound" ? t("thread.info.from_contact") : t("thread.info.sent_by")} testId="sender">
              <span>{info.sender.label}</span>
              {info.sender.detail && <span className="block text-ink-3">{info.sender.detail}</span>}
              {info.link && !info.link.resolve && (
                <Link to={info.link.href} className="mt-0.5 inline-flex items-center gap-1 text-blue-300 hover:text-blue-200 hover:underline">
                  {info.link.label} <ExternalLink aria-hidden="true" className="h-3 w-3" />
                </Link>
              )}
            </Row>
            {info.parties.map((p) => (
              <Row key={p.key} label={p.label} testId={p.key}>
                <span className="tabular-nums">{p.value}</span>
                {p.hint && <span className="block text-ink-3">{p.hint}</span>}
              </Row>
            ))}
            {info.provider && <Row label={t("thread.info.provider")} testId="provider">{info.provider.label}</Row>}
            {info.providerId && (
              <Row label={info.providerId.label} testId="provider_id">
                <span className="flex items-start gap-1.5">
                  <code className="min-w-0 break-all font-mono text-[11.5px] text-ink-2">{info.providerId.value}</code>
                  <button
                    type="button"
                    aria-label={t("thread.info.copy_label", { what: info.providerId.label })}
                    onClick={() => copyToClipboard(info.providerId.value, info.providerId.label)}
                    className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                  >
                    <Copy aria-hidden="true" className="h-3.5 w-3.5" />
                  </button>
                </span>
              </Row>
            )}
            {info.details.map((d) => (
              <Row key={d.key} label={d.label} testId={d.key}>
                {d.mono ? <code className="font-mono text-[11.5px] text-ink-2">{d.value}</code> : d.value}
              </Row>
            ))}
          </dl>
        </section>

        {info.attachments.length > 0 && (
          <section aria-labelledby="msg-info-files">
            <h3 id="msg-info-files" className="mb-2 text-[13px] font-semibold text-ink">{t("thread.info.attachments")}</h3>
            <ul className="space-y-1.5">
              {info.attachments.map((a, i) => (
                <li key={i} className="flex min-w-0 items-center gap-2">
                  <FileText aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-3" />
                  {a.url ? (
                    <a href={a.url} target="_blank" rel="noreferrer" className="truncate text-ink-2 hover:text-ink hover:underline">{a.name}</a>
                  ) : (
                    <span className="truncate text-ink-3" title={t("thread.info.not_stored")}>{a.name}</span>
                  )}
                  {a.size ? <span className="shrink-0 tabular-nums text-ink-4">{formatBytes(a.size)}</span> : null}
                </li>
              ))}
            </ul>
          </section>
        )}

        <p className="text-[11.5px] text-ink-4">{t("thread.info.time_zone_note", { tz })}</p>
      </div>
    </>
  );
}
