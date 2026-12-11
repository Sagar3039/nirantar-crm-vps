/**
 * What the Team Chat and Group Messages views share: the two-pane layout (one pane at a time on phones), the list
 * button, one message, the composer and the searchable pick list.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Loader2, Paperclip, SendHorizontal, X } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { SearchInput } from "@/components/app/kit";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { insertMention, memberName, mentionQuery, mentionSuggestions, mentionedUids } from "@/lib/noteMentions";
import { formatBytes } from "@/lib/conversationMessaging";
import { formatDateTime } from "@/i18n/format";
import { useTranslation } from "@/i18n/react";

export const initialsOf = (name) => String(name || "?").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "?";

export function Avatar({ name, className }) {
  return <span aria-hidden="true" className={cn("grid h-8 w-8 shrink-0 place-items-center rounded-full bg-surface-4 text-[11px] font-semibold text-ink-2", className)}>{initialsOf(name)}</span>;
}

/** List beside the open thread; on phones the one or the other. */
export function ChatLayout({ phone, open, list, thread }) {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
      {(!phone || !open) && <div className={cn("flex min-h-0 flex-col border-r border-line bg-surface-1", phone ? "w-full" : "w-72 shrink-0")}>{list}</div>}
      {(!phone || open) && <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-canvas">{thread}</div>}
    </div>
  );
}

export function ThreadHeader({ title, subtitle, onBack, children }) {
  const { t } = useTranslation("conversations");
  return (
    <div className="flex items-center gap-2 border-b border-line px-4 py-2.5">
      {onBack && <Button type="button" variant="ghost" size="icon" className="h-10 w-10 shrink-0" aria-label={t("teamChat.back")} onClick={onBack}><ArrowLeft aria-hidden="true" /></Button>}
      <div className="min-w-0 flex-1">
        <h2 className="truncate text-[14px] font-semibold text-ink">{title}</h2>
        {subtitle && <p className="truncate text-[12px] text-ink-3">{subtitle}</p>}
      </div>
      {children}
    </div>
  );
}

/** One row of the chat list. */
export function ChatListItem({ icon, name, preview, unread = 0, active, onClick }) {
  const { t } = useTranslation("conversations");
  return (
    <button
      type="button"
      aria-current={active ? "true" : undefined}
      onClick={onClick}
      className={cn("flex min-h-12 w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-surface-3 focus-visible:bg-surface-3", active && "bg-surface-3")}
    >
      {icon}
      <span className="min-w-0 flex-1">
        <span className={cn("block truncate text-[13px] text-ink", unread ? "font-semibold" : "font-medium")}>{name}</span>
        {preview ? <span className="block truncate text-[12px] text-ink-3">{preview}</span> : null}
      </span>
      {unread > 0 && <span className="rounded-full bg-primary px-1.5 text-[11px] font-semibold leading-[18px] text-white tabular-nums" aria-label={t("teamChat.unread", { count: unread })}>{unread > 99 ? "99+" : unread}</span>}
    </button>
  );
}

const URL_RE = /(https?:\/\/[^\s<>"]+)/g;
/** Message text with its web links clickable. */
function LinkedText({ text }) {
  return String(text || "").split(URL_RE).map((part, i) => (i % 2
    ? <a key={i} href={part} target="_blank" rel="noopener noreferrer" className="break-all text-blue-300 underline">{part}</a>
    : part));
}

/** One message: author, time, text, files; `actions` show on hover / focus (always on touch). */
export function ChatMessage({ message, own, edited = false, deletedText = "", children, actions, footer }) {
  const { t } = useTranslation("conversations");
  return (
    <div className="group flex gap-2.5 px-4 py-1.5 hover:bg-surface-2/40" data-message={message.id}>
      <Avatar name={message.sender_name} className="mt-0.5" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-[13px] font-semibold text-ink">{own ? t("teamChat.you") : message.sender_name}</span>
          <time dateTime={message.created_at} className="text-[11.5px] text-ink-4 tabular-nums">{formatDateTime(message.created_at, { dateStyle: "medium", timeStyle: "short" })}</time>
          {edited && <span className="text-[11.5px] text-ink-4">{t("teamChat.edited")}</span>}
          {actions && <span className="ml-auto flex gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">{actions}</span>}
        </div>
        {deletedText
          ? <p className="text-[13px] italic text-ink-4">{deletedText}</p>
          : children || (message.body ? <p className="whitespace-pre-wrap break-words text-[13.5px] leading-relaxed text-ink-2"><LinkedText text={message.body} /></p> : null)}
        {!deletedText && (message.attachments || []).map((a, i) => (
          <a key={a.path || a.sid || i} href={a.url || undefined} target="_blank" rel="noopener noreferrer" className="mt-1.5 block w-fit max-w-full rounded-lg border border-line bg-surface-2 text-[12.5px] text-ink-2 hover:border-line-3">
            {a.url && /^image\/(?!svg)/.test(a.content_type || "")
              ? <img src={a.url} alt={a.name} loading="lazy" className="max-h-64 max-w-full rounded-lg object-contain" />
              : <span className="flex items-center gap-2 px-3 py-2"><Paperclip aria-hidden="true" className="h-3.5 w-3.5 shrink-0" /><span className="truncate">{a.name}</span><span className="shrink-0 text-ink-4">{formatBytes(a.size)}</span></span>}
          </a>
        ))}
        {footer}
      </div>
    </div>
  );
}

/** The scrolling messages: keeps the newest in view, and the place when older ones are added above. */
export function MessageScroller({ lastKey, label, hasMore, loadingMore, onLoadMore, children }) {
  const { t } = useTranslation("conversations");
  const ref = useRef(null);
  const before = useRef(null);
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lastKey]);
  useEffect(() => {
    const el = ref.current;
    if (!loadingMore && before.current !== null && el) {
      el.scrollTop = el.scrollHeight - before.current;
      before.current = null;
    }
  }, [loadingMore]);
  const more = () => {
    if (ref.current) before.current = ref.current.scrollHeight - ref.current.scrollTop;
    onLoadMore();
  };
  return (
    <div ref={ref} role="log" aria-live="polite" aria-label={label} tabIndex={0} className="min-h-0 flex-1 overflow-y-auto py-3 focus-visible:outline-none">
      {hasMore && (
        <div className="flex justify-center pb-2">
          <Button type="button" variant="outline" size="sm" disabled={loadingMore} onClick={more}>
            {loadingMore && <Loader2 aria-hidden="true" className="animate-spin" />}
            {t("teamChat.load_older")}
          </Button>
        </div>
      )}
      {children}
    </div>
  );
}

/**
 * The messages of a chat that is opening, shaped like ChatMessage. In a box of its own: the messages then take its place
 * at once instead of fading in one after the other.
 */
export function MessagesSkeleton() {
  return (
    <div>
      <SkeletonGroup>
        {["w-[46%]", "w-[68%]", "w-[34%]", "w-[58%]", "w-[41%]"].map((w) => (
          <div key={w} className="flex gap-2.5 px-4 py-1.5">
            <Skeleton className="mt-0.5 h-8 w-8 shrink-0 rounded-full" />
            <div className="min-w-0 flex-1 space-y-2.5 py-1">
              <Skeleton className="h-3 w-28" />
              <Skeleton className={cn("h-3 opacity-60", w)} />
            </div>
          </div>
        ))}
      </SkeletonGroup>
    </div>
  );
}

/**
 * Text box + send. onSend({ body, mentions, attachments }) -> promise; the text stays when it fails.
 * upload(file) -> attachment (no files without it); members: people who can be @mentioned.
 */
export function ChatComposer({ placeholder, label, onSend, upload = null, members = [], maxFile = 25 * 1024 * 1024, maxLength = 5000, disabled = false }) {
  const { t } = useTranslation("conversations");
  const [text, setText] = useState("");
  const [caret, setCaret] = useState(0);
  const [closedAt, setClosedAt] = useState(-1);
  const [files, setFiles] = useState([]);
  const [uploading, setUploading] = useState(0);
  const [sending, setSending] = useState(false);
  const box = useRef(null);
  const fileRef = useRef(null);
  const mention = members.length ? mentionQuery(text, caret) : null;
  const hits = mention && mention.start !== closedAt ? mentionSuggestions(members, mention.query) : [];
  const ready = !disabled && !sending && !uploading && (text.trim() || files.length > 0);

  const pick = (m) => {
    const next = insertMention(text, mention.start, caret, m);
    setText(next.text);
    setCaret(next.caret);
    requestAnimationFrame(() => { box.current?.focus(); box.current?.setSelectionRange(next.caret, next.caret); });
  };
  const send = async () => {
    if (!ready) return;
    setSending(true);
    try {
      await onSend({ body: text.trim(), mentions: mentionedUids(text, members), attachments: files });
      setText("");
      setFiles([]);
    } catch (err) {
      toast.error(err?.message || t("teamChat.errors.send"));
    } finally {
      setSending(false);
      box.current?.focus();
    }
  };
  const addFiles = async (list) => {
    for (const f of [...list].slice(0, 10 - files.length)) {
      if (f.size > maxFile) { toast.error(t("teamChat.errors.file_too_big", { size: formatBytes(maxFile) })); continue; }
      setUploading((n) => n + 1);
      try {
        const a = await upload(f);
        setFiles((p) => [...p, a]);
      } catch (err) {
        toast.error(err?.message || t("teamChat.errors.upload"));
      } finally {
        setUploading((n) => n - 1);
      }
    }
  };
  return (
    <div className="relative border-t border-line bg-surface-1 px-3 py-2.5">
      {hits.length > 0 && (
        <div role="listbox" aria-label={t("thread.composer.mention")} className="absolute bottom-full left-3 z-20 mb-1 w-64 overflow-hidden rounded-lg border border-line-2 bg-surface-1 py-1 shadow-xl">
          {hits.map((m, i) => (
            <button key={m.id} type="button" role="option" aria-selected={i === 0} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(m)} className={cn("block w-full truncate px-3 py-1.5 text-left text-[12.5px] text-ink hover:bg-surface-3", i === 0 && "bg-surface-2")}>{memberName(m)}</button>
          ))}
        </div>
      )}
      {files.length > 0 && (
        <ul className="mb-2 flex flex-wrap gap-1.5">
          {files.map((f, i) => (
            <li key={f.path} className="flex max-w-60 items-center gap-1.5 rounded-md border border-line bg-surface-2 py-1 pl-2 pr-1 text-[12px] text-ink-2">
              <span className="truncate">{f.name}</span>
              <button type="button" aria-label={t("teamChat.remove_file", { name: f.name })} onClick={() => setFiles((p) => p.filter((_, x) => x !== i))} className="grid h-6 w-6 place-items-center rounded text-ink-4 hover:bg-surface-3 hover:text-ink"><X aria-hidden="true" className="h-3 w-3" /></button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-end gap-2">
        {upload && (
          <>
            <input ref={fileRef} type="file" multiple hidden aria-hidden="true" tabIndex={-1} onChange={(e) => { addFiles(e.target.files || []); e.target.value = ""; }} />
            <Button type="button" variant="ghost" size="icon" className="h-9 w-9 shrink-0" aria-label={t("teamChat.attach")} title={t("teamChat.attach")} disabled={disabled || uploading > 0 || files.length >= 10} onClick={() => fileRef.current?.click()}>
              {uploading > 0 ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Paperclip aria-hidden="true" />}
            </Button>
          </>
        )}
        <textarea
          ref={box}
          rows={2}
          maxLength={maxLength}
          aria-label={label}
          placeholder={placeholder}
          value={text}
          disabled={disabled}
          onChange={(e) => { setText(e.target.value); setCaret(e.target.selectionStart ?? e.target.value.length); }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? text.length)}
          onKeyDown={(e) => {
            if (hits.length && (e.key === "Enter" || e.key === "Tab")) { e.preventDefault(); pick(hits[0]); return; }
            if (hits.length && e.key === "Escape") { e.preventDefault(); setClosedAt(mention.start); return; }
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent?.isComposing) { e.preventDefault(); send(); }
          }}
          className="min-h-[44px] w-full resize-none rounded-lg border border-line-2 bg-surface-2 px-3 py-2 text-[13.5px] leading-relaxed text-ink placeholder:text-ink-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25 disabled:opacity-50"
        />
        <Button type="button" size="icon" className="h-9 w-9 shrink-0" aria-label={t("teamChat.send")} title={t("teamChat.send")} disabled={!ready} onClick={send}>
          {sending ? <Loader2 aria-hidden="true" className="animate-spin" /> : <SendHorizontal aria-hidden="true" />}
        </Button>
      </div>
    </div>
  );
}

/** Search box over a list of tick boxes. items: [{ id, name, hint }]; filter off when the server already searched. */
export function PickList({ items, picked, onToggle, search = null, onSearch = null, label, empty }) {
  const { t } = useTranslation("conversations");
  const [own, setOwn] = useState("");
  const q = onSearch ? search : own;
  const shown = useMemo(() => {
    const term = onSearch ? "" : own.trim().toLowerCase();
    return term ? items.filter((i) => `${i.name} ${i.hint || ""}`.toLowerCase().includes(term)) : items;
  }, [items, own, onSearch]);
  return (
    <div>
      <SearchInput size="md" value={q} onChange={onSearch || setOwn} placeholder={label} aria-label={label} />
      <ul className="mt-2 max-h-64 overflow-y-auto rounded-lg border border-line" aria-label={label}>
        {shown.length === 0 && <li className="px-3 py-6 text-center text-[12.5px] text-ink-3">{empty || t("teamChat.nobody")}</li>}
        {shown.map((i) => (
          <li key={i.id}>
            <label className={cn("flex min-h-11 items-center gap-2.5 px-3 py-1.5 hover:bg-surface-3", i.disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer")}>
              <Checkbox checked={picked.includes(i.id)} disabled={i.disabled} onCheckedChange={() => onToggle(i.id)} aria-label={i.name} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] text-ink">{i.name}</span>
                {i.hint && <span className="block truncate text-[12px] text-ink-3">{i.hint}</span>}
              </span>
            </label>
          </li>
        ))}
      </ul>
    </div>
  );
}
