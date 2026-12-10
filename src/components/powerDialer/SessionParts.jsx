import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useOutletContext } from "react-router-dom";
import { ExternalLink } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Section, StatCard, StatGrid, StatusPill } from "@/components/app/kit";
import { OUTCOMES } from "@/lib/powerDialerApi";
import { renderTemplate } from "@/lib/templateRender";
import { useAuth } from "@/lib/AuthContext";
import { useTranslation } from "@/i18n/react";
import { formatDateTime, formatTime } from "@/i18n/format";
import { formatCallTimer } from "@/lib/callUtils";

const outcomeLabel = (t, value) => {
  const o = OUTCOMES.find((x) => x.value === value);
  return o ? t(`powerDialer.outcomes.${o.key}`) : value;
};

export function CallTimer({ since }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const i = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(i);
  }, []);
  return <span className="text-[13px] tabular-nums text-ink-2">{formatCallTimer(Math.max(0, Math.floor((now - since) / 1000)))}</span>;
}

const timeThere = (zone) => {
  try { return zone ? formatTime(new Date(), { hour: "numeric", minute: "2-digit", timeZone: zone }) : ""; } catch { return ""; }
};

/** Who is being called: name, phone, details, last notes. */
export function ContactCard({ accountId, contact, notes }) {
  const { t } = useTranslation("conversations");
  if (!contact) return <p className="text-[13px] text-ink-3">{t("powerDialer.run.contact_hidden")}</p>;
  const name = `${contact.first_name || ""} ${contact.last_name || ""}`.trim() || contact.company || contact.phone;
  const rows = [
    [t("powerDialer.card.email"), contact.email],
    [t("powerDialer.card.company"), [contact.job_title, contact.company].filter(Boolean).join(", ")],
    [t("powerDialer.card.place"), [contact.city, contact.state, contact.country].filter(Boolean).join(", ")],
    [t("powerDialer.card.local_time"), timeThere(contact.timezone)],
    [t("powerDialer.card.tags"), (contact.tags || []).join(", ")],
  ].filter(([, v]) => v);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="break-words text-[20px] font-semibold leading-7 tracking-[-0.01em] text-ink">{name}</h3>
          <p className="text-[15px] tabular-nums text-ink-2">{contact.phone}</p>
        </div>
        <Link to={`/account/${accountId}/contacts/${contact.id}`} target="_blank" rel="noopener" className="inline-flex items-center gap-1 rounded-md text-[12.5px] font-medium text-blue-300 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60">
          {t("powerDialer.card.open")} <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />
        </Link>
      </div>
      {rows.length > 0 && (
        <dl className="grid gap-x-6 gap-y-1.5 text-[13px] sm:grid-cols-2">
          {rows.map(([k, v]) => (
            <div key={k} className="flex min-w-0 gap-2">
              <dt className="shrink-0 text-ink-3">{k}</dt>
              <dd className="min-w-0 break-words text-ink-2">{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {notes.length > 0 && (
        <div>
          <p className="text-[12.5px] font-medium text-ink-3">{t("powerDialer.card.notes")}</p>
          <ul className="mt-1 space-y-1">
            {notes.map((n) => (
              <li key={n.id} className="whitespace-pre-line break-words rounded-lg bg-surface-2 px-2.5 py-1.5 text-[13px] text-ink-2">
                {n.body} <span className="text-[12px] text-ink-4">{formatDateTime(n.created_at, { dateStyle: "medium" })}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** What the agent says, with the contact's details filled in. */
export function ScriptBox({ script, contact, onSave, readOnly }) {
  const { t } = useTranslation("conversations");
  const { user } = useAuth();
  const account = useOutletContext()?.account || null;
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(script);
  const shown = useMemo(() => (contact ? renderTemplate(script, { contact, user: user || {}, location: account }) : script), [script, contact, user, account]);
  const edit = !readOnly && !editing && (
    <Button size="sm" variant="ghost" onClick={() => { setText(script); setEditing(true); }}>{script ? t("common:actions.edit") : t("powerDialer.script.add")}</Button>
  );
  let body = <p className="text-[13px] text-ink-3">{t("powerDialer.script.empty")}</p>;
  if (editing) {
    body = (
      <div className="space-y-2">
        <Textarea rows={6} maxLength={10000} aria-label={t("powerDialer.script.title")} value={text} onChange={(e) => setText(e.target.value)} />
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="outline" onClick={() => setEditing(false)}>{t("common:actions.cancel")}</Button>
          <Button size="sm" onClick={() => { onSave(text); setEditing(false); }}>{t("common:actions.save")}</Button>
        </div>
      </div>
    );
  } else if (script) {
    body = <p className="whitespace-pre-line break-words text-[13.5px] leading-6 text-ink-2">{shown}</p>;
  }
  return <Section title={t("powerDialer.script.title")} actions={edit}>{body}</Section>;
}

const ITEM_TONE = { pending: "neutral", calling: "blue", done: "green", skipped: "amber" };

/** The whole list, with what happened to each contact. */
export function Queue({ items }) {
  const { t } = useTranslation("conversations");
  const now = useRef(null);
  const callingId = items.find((i) => i.status === "calling")?.id;
  useEffect(() => { now.current?.scrollIntoView?.({ block: "nearest" }); }, [callingId]);
  const under = (i) => {
    if (i.status === "done") return i.disposition ? outcomeLabel(t, i.disposition) : t("powerDialer.queue.no_outcome");
    if (i.status === "skipped") return t(`powerDialer.skip_reasons.${i.skip_reason || "agent"}`);
    return i.phone;
  };
  return (
    <Section title={t("powerDialer.queue.title")} flush>
      <ol className="max-h-[420px] divide-y divide-line overflow-y-auto border-t border-line" aria-label={t("powerDialer.queue.title")}>
        {items.map((i) => (
          <li key={i.id} ref={i.status === "calling" ? now : undefined} aria-current={i.status === "calling" ? "step" : undefined} className={cn("flex items-center gap-3 px-4 py-2", i.status === "calling" && "bg-surface-3")}>
            <span className="w-6 shrink-0 text-right text-[12px] tabular-nums text-ink-4">{i.seq}</span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] text-ink">{i.name || t("powerDialer.run.contact_hidden")}</p>
              <p className="truncate text-[12px] tabular-nums text-ink-3">{under(i)}</p>
            </div>
            <StatusPill tone={ITEM_TONE[i.status]}>{t(`powerDialer.queue.status.${i.status}`)}</StatusPill>
          </li>
        ))}
      </ol>
    </Section>
  );
}

export function Summary({ session, items }) {
  const { t } = useTranslation("conversations");
  const by = new Map();
  for (const i of items) if (i.status === "done") by.set(i.disposition || "", (by.get(i.disposition || "") || 0) + 1);
  return (
    <Section title={t("powerDialer.summary.title")}>
      <StatGrid>
        <StatCard label={t("powerDialer.summary.called")} value={session.done} />
        <StatCard label={t("powerDialer.summary.skipped")} value={session.skipped} />
        <StatCard label={t("powerDialer.summary.waiting")} value={session.waiting} />
        <StatCard label={t("powerDialer.summary.total")} value={session.total} />
      </StatGrid>
      {by.size > 0 && (
        <ul className="mt-4 space-y-1.5" aria-label={t("powerDialer.summary.outcomes")}>
          {[...by].sort((a, b) => b[1] - a[1]).map(([k, n]) => (
            <li key={k} className="flex justify-between gap-3 text-[13px] text-ink-2">
              <span>{k ? outcomeLabel(t, k) : t("powerDialer.queue.no_outcome")}</span>
              <span className="tabular-nums text-ink">{n}</span>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
