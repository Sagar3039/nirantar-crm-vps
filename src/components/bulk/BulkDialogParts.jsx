import { useRef, useState } from "react";
import { ImagePlus, Link2, Paperclip, Plus, Tags, X } from "lucide-react";
import { avatarsOf, CONSENT_TEXT, MAX_ACTION_NAME, skipSummary } from "@/lib/bulkMessagingModel";
import { MERGE_TAGS } from "@/lib/templateRender";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import EmojiPickerDropdown from "@/components/snippets/EmojiPickerDropdown";
import { formatBytes } from "@/lib/conversationMessaging";
import { cn } from "@/lib/utils";

/** "Send SMS to selected contacts" with the first avatars and "+N". */
export function SelectedAvatars({ contacts = [], title, summary }) {
  const { shown, more } = avatarsOf(contacts, 10);
  return (
    <div className="space-y-2">
      <p className="text-[14px] font-medium text-ink">{title}</p>
      <div className="flex items-center" aria-label={`${contacts.length} selected contact${contacts.length === 1 ? "" : "s"}`}>
        {shown.map((a, i) => (
          <span key={a.id} title={a.name} className={cn("-ml-1.5 grid h-8 w-8 place-items-center rounded-full border-2 border-surface-1 text-[11px] font-semibold first:ml-0", a.tone)} style={{ zIndex: 20 - i }}>
            {a.initials}
          </span>
        ))}
        {more > 0 && <span className="-ml-1.5 grid h-8 min-w-8 place-items-center rounded-full border-2 border-surface-1 bg-surface-3 px-1.5 text-[11px] font-semibold text-ink-2">+{more}</span>}
      </div>
      {summary && (summary.skipped > 0 ? (
        <p className="text-[12px] text-amber-300" aria-live="polite">
          {summary.eligible.toLocaleString("en-US")} will receive it · {summary.skipped.toLocaleString("en-US")} skipped ({skipSummary(summary.counts)})
        </p>
      ) : (
        <p className="text-[12px] text-ink-3" aria-live="polite">All {summary.eligible.toLocaleString("en-US")} selected contact{summary.eligible === 1 ? "" : "s"} can receive it.</p>
      ))}
    </div>
  );
}

/** "Action name *" with the 0 / 256 counter. */
export function ActionNameField({ id, value, onChange, disabled }) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-[12.5px] font-medium text-ink-2">Action name<span aria-hidden="true" className="ml-0.5 text-red-400">*</span></label>
      <div className="relative">
        <input
          id={id}
          value={value}
          maxLength={MAX_ACTION_NAME}
          autoComplete="off"
          disabled={disabled}
          required
          aria-describedby={`${id}-count`}
          placeholder="Write a name for the action (to be shown in tracking report)"
          onChange={(e) => onChange(e.target.value)}
          className="h-10 w-full rounded-lg border border-line-2 bg-surface-1 pl-3 pr-20 text-[13.5px] text-ink placeholder:text-ink-4 focus-visible:border-primary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25"
        />
        <span id={`${id}-count`} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[12px] tabular-nums text-ink-3">{value.length} / {MAX_ACTION_NAME}</span>
      </div>
    </div>
  );
}

/** The required consent checkbox. */
export function ConsentCheckbox({ id, checked, onChange, disabled }) {
  return (
    <label htmlFor={id} className="flex cursor-pointer items-start gap-2.5 text-[13px] leading-5 text-ink-2">
      <input id={id} type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 h-4 w-4 shrink-0 accent-[hsl(var(--primary))]" />
      <span>{CONSENT_TEXT}</span>
    </label>
  );
}

const GROUPS = [
  { name: "Contact", test: (t) => t.startsWith("contact.") || ["first_name", "last_name", "full_name", "name", "email", "phone", "company", "company_name", "job_title"].includes(t) },
  { name: "Assigned user", test: (t) => t.startsWith("user.") },
  { name: "Business", test: (t) => t.startsWith("location.") },
  { name: "Date", test: (t) => t.startsWith("right_now.") },
];

/**
 * The toolbar under the message box: insert media (Media Storage), emoji, merge tags / custom values, more (trigger
 * links, attach a file). Inserts at the cursor of `targetRef`.
 */
export function MessageToolbar({ targetRef, value, onChange, customValues = [], triggerLinks = [], onPickMedia, onAttach, disabled, allowMedia = true }) {
  const insert = (text) => {
    const el = targetRef?.current;
    const cur = String(value ?? "");
    const start = el && typeof el.selectionStart === "number" ? el.selectionStart : cur.length;
    const end = el && typeof el.selectionEnd === "number" ? el.selectionEnd : cur.length;
    onChange(`${cur.slice(0, start)}${text}${cur.slice(end)}`);
    if (el) requestAnimationFrame(() => { try { el.focus(); el.setSelectionRange(start + text.length, start + text.length); } catch { /* not a text field */ } });
  };
  const btn = "grid h-7 w-7 place-items-center rounded text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink disabled:opacity-40";
  return (
    <div className="flex items-center gap-1 border-t border-line bg-surface-2 px-2 py-1.5">
      {allowMedia && (
        <button type="button" className={btn} title="Insert image or file from Media Storage" aria-label="Insert media" onClick={onPickMedia} disabled={disabled}>
          <ImagePlus aria-hidden="true" className="h-4 w-4" />
        </button>
      )}
      <EmojiPickerDropdown onSelect={(e) => insert(e)} />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" className={btn} title="Merge tags and custom values" aria-label="Insert merge tag" disabled={disabled}>
            <Tags aria-hidden="true" className="h-4 w-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="max-h-80 w-60 overflow-y-auto">
          {GROUPS.map((g) => {
            const items = MERGE_TAGS.filter((t) => g.test(t.tag));
            return items.length ? (
              <div key={g.name}>
                <DropdownMenuLabel className="text-[11px] text-ink-3">{g.name}</DropdownMenuLabel>
                {items.map((t) => <DropdownMenuItem key={t.tag} onSelect={() => insert(`{{${t.tag}}}`)}>{t.label}</DropdownMenuItem>)}
              </div>
            ) : null;
          })}
          {customValues.filter((v) => v.key).length > 0 && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-[11px] text-ink-3">Custom values</DropdownMenuLabel>
              {customValues.filter((v) => v.key).map((v) => <DropdownMenuItem key={v.id || v.key} onSelect={() => insert(`{{custom_values.${v.key}}}`)}>{v.name}</DropdownMenuItem>)}
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" className={btn} title="More" aria-label="More options" disabled={disabled}>
            <Plus aria-hidden="true" className="h-4 w-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="max-h-80 w-60 overflow-y-auto">
          {onAttach && <DropdownMenuItem onSelect={onAttach}><Paperclip aria-hidden="true" className="mr-2 h-3.5 w-3.5" />Attach a file</DropdownMenuItem>}
          {triggerLinks.length > 0 && <DropdownMenuLabel className="text-[11px] text-ink-3">Trigger links</DropdownMenuLabel>}
          {triggerLinks.map((l) => <DropdownMenuItem key={l.id} onSelect={() => insert(`{{trigger_link.${l.key}}}`)}><Link2 aria-hidden="true" className="mr-2 h-3.5 w-3.5" />{l.name}</DropdownMenuItem>)}
          {!onAttach && !triggerLinks.length && <DropdownMenuItem disabled>No trigger links yet</DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** "Attach files (max 5 MB each)" with the chosen files. onFiles(FileList); onRemove(index). */
export function AttachFiles({ files = [], onFiles, onRemove, uploading = false, disabled }) {
  const input = useRef(null);
  const [drag, setDrag] = useState(false);
  return (
    <div className="space-y-2" onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={(e) => { e.preventDefault(); setDrag(false); if (!disabled) onFiles(e.dataTransfer.files); }}>
      <input ref={input} type="file" multiple className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(e) => { onFiles(e.target.files); e.target.value = ""; }} />
      <button type="button" disabled={disabled || uploading} onClick={() => input.current?.click()} className={cn("flex items-center gap-2 rounded-md px-1 py-1 text-[13px] text-ink-2 hover:text-ink disabled:opacity-50", drag && "text-blue-300")}>
        <Paperclip aria-hidden="true" className="h-4 w-4" />
        {uploading ? "Uploading…" : "Attach files (max 5 MB each)"}
      </button>
      {files.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {files.map((f, i) => (
            <li key={`${f.url}-${i}`} className="flex max-w-[16rem] items-center gap-1.5 rounded-md border border-line bg-surface-2 py-1 pl-2 pr-1 text-[12px] text-ink-2">
              <span className="truncate" title={f.name}>{f.name}</span>
              {f.size ? <span className="shrink-0 tabular-nums text-ink-4">{formatBytes(f.size)}</span> : null}
              <button type="button" aria-label={`Remove ${f.name}`} onClick={() => onRemove(i)} className="grid h-5 w-5 shrink-0 place-items-center rounded text-ink-3 hover:bg-surface-3 hover:text-ink">
                <X aria-hidden="true" className="h-3 w-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
