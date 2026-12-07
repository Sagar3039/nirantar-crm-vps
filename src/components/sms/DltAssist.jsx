/**
 * India DLT helper under an SMS composer (Conversations, workflow "Send SMS", bulk SMS). Renders nothing unless the
 * sub-account sends SMS through MSG91 (Settings → SMS Provider). Then it shows, as you type, which approved DLT template
 * the text matches - or why it would be refused - and offers the approved templates to start from.
 *
 * The check is the same code the server runs before sending (src/lib/smsDlt.js = functions/src/sms/dlt.js), so what
 * it says here is what happens on Send. `draft`: {{merge tags}} may fill a template's variables (checked per contact
 * when each message is sent).
 */
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { CheckCircle2, AlertTriangle, Clock, FileText, Search } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { StatusPill } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import { findTemplate, sendTiming } from "@/lib/smsDlt";
import { dltCategoryLabel } from "@/lib/smsDltText";
import { useSmsProvider } from "@/lib/smsProviderApi";

const categoryLabel = (c) => dltCategoryLabel(c) || "No category";

function TemplateList({ templates, onPick }) {
  const [q, setQ] = useState("");
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    const list = s ? templates.filter((t) => `${t.name} ${t.template_id} ${t.content}`.toLowerCase().includes(s)) : templates;
    return list.slice(0, 100);
  }, [q, templates]);
  return (
    <div className="flex max-h-[360px] flex-col">
      <div className="flex items-center gap-2 border-b border-line px-2.5 py-2">
        <Search aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-4" />
        <input
          aria-label="Search DLT templates"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search templates…"
          className="w-full bg-transparent text-[13px] text-ink placeholder:text-ink-4 focus-visible:outline-none"
        />
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto p-1">
        {shown.length === 0 && <li className="px-2 py-3 text-[12.5px] text-ink-3">No template matches your search.</li>}
        {shown.map((t) => (
          <li key={t.id}>
            <button
              type="button"
              onClick={() => onPick(t)}
              className="w-full rounded-lg px-2 py-2 text-left hover:bg-surface-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
            >
              <span className="flex items-center justify-between gap-2">
                <span className="truncate text-[13px] font-medium text-ink">{t.name || t.template_id}</span>
                <span className="shrink-0 text-[11px] text-ink-3">{categoryLabel(t.category)}</span>
              </span>
              <span className="mt-0.5 line-clamp-2 block text-[12px] text-ink-3">{t.content}</span>
              {!t.msg91_template_id && <span className="mt-0.5 block text-[11px] text-amber-300">Not linked to MSG91 yet: it cannot be sent.</span>}
            </button>
          </li>
        ))}
      </ul>
      <p className="border-t border-line px-2.5 py-2 text-[11.5px] text-ink-3">Replace each {"{#var#}"} with the real text (up to 30 characters each). Everything else must stay exactly as approved.</p>
    </div>
  );
}

export default function DltAssist({ accountId, text, onUseTemplate, draft = true, className }) {
  const { isMsg91, templates, loading, error } = useSmsProvider(accountId);
  const [open, setOpen] = useState(false);
  const result = useMemo(() => (isMsg91 ? findTemplate(text, templates, { draft }) : null), [isMsg91, text, templates, draft]);
  if (!isMsg91 || loading || error) return null;

  const t = result?.ok ? result.template : null;
  const timing = t ? sendTiming(t.category, new Date()) : null;
  let line;
  if (result.code === "no_templates") {
    line = (
      <span className="flex items-start gap-1.5 text-amber-300">
        <AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>SMS here goes through MSG91 and needs approved DLT templates. <Link className="underline underline-offset-2 hover:text-amber-200" to={`/account/${accountId}/settings-account?tab=compliance`}>Add them in Compliance</Link>.</span>
      </span>
    );
  } else if (result.code === "empty") {
    line = <span className="text-ink-3">SMS goes through MSG91: start from an approved DLT template.</span>;
  } else if (t && !t.msg91_template_id) {
    line = (
      <span className="flex items-start gap-1.5 text-amber-300">
        <AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>Matches “{t.name || t.template_id}”, but that template is not linked to an MSG91 template yet, so it will not send.</span>
      </span>
    );
  } else if (t) {
    line = (
      <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-ink-2">
        <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
        <span>Matches DLT template “{t.name || t.template_id}”</span>
        <StatusPill dot={false} className="px-1.5 py-0 text-[10.5px]">{categoryLabel(t.category)}</StatusPill>
        {t.headers?.length ? <span className="text-ink-3">from {t.headers.join(" / ")}</span> : null}
        {timing && !timing.now && (
          <span className="flex items-center gap-1 text-amber-300"><Clock aria-hidden="true" className="h-3 w-3" />Promotional: waits until 10:00 IST</span>
        )}
      </span>
    );
  } else {
    line = (
      <span className="flex items-start gap-1.5 text-amber-300">
        <AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>Won&apos;t send: {result.message}</span>
      </span>
    );
  }

  return (
    <div role="status" aria-live="polite" className={cn("flex items-start justify-between gap-3 text-[12px]", className)}>
      <div className="min-w-0 flex-1">{line}</div>
      {templates.length > 0 && (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <button type="button" className="inline-flex shrink-0 items-center gap-1 rounded-lg px-1.5 py-0.5 text-[12px] font-medium text-blue-300 hover:bg-surface-3 hover:text-blue-200">
              <FileText aria-hidden="true" className="h-3.5 w-3.5" />
              DLT templates
            </button>
          </PopoverTrigger>
          <PopoverContent className="w-[340px] p-0" align="end">
            <TemplateList templates={templates} onPick={(tpl) => { onUseTemplate?.(tpl.content); setOpen(false); }} />
          </PopoverContent>
        </Popover>
      )}
    </div>
  );
}
