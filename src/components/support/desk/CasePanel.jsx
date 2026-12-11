import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowUpCircle, BookPlus, GitMerge, Loader2, Lock, Send, Siren } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { EmptyState, Field, NativeSelect, StatusPill } from "@/components/app/kit";
import { desk, kbDesk, team } from "@/lib/supportApi";
import {
  CHANNEL_LABELS, MODULES, MODULE_LABELS, SEVERITIES, SEVERITY_LABELS, STATE_LABELS, TIER_LABELS, eventText, severityTone, slaCountdown, stateMeta,
} from "@/lib/supportDeskModel";
import MessageList, { withOlder } from "../MessageList";
import { SkeletonRequest, When } from "../parts";
import { useTranslation } from "@/i18n/react";

function Block({ title, children, className = "" }) {
  return (
    <section className={`space-y-3 border-t border-line px-5 py-4 ${className}`} aria-label={title}>
      <h3 className="text-[13.5px] font-semibold text-ink">{title}</h3>
      {children}
    </section>
  );
}

/** A breached milestone: the agent says why (Support Desk > Settings lists the reasons; Reports counts them). */
function BreachReason({ m, reasons, onSave, busy }) {
  const { t } = useTranslation("support");
  const [pick, setPick] = useState({ reason: m.breach_reason || "", note: m.breach_note || "" });
  const changed = pick.reason && (pick.reason !== (m.breach_reason || "") || pick.note !== (m.breach_note || ""));
  return (
    <div className="mt-2 space-y-1.5">
      <NativeSelect size="sm" aria-label={m.kind === "first_response" ? t("casePanel.breach.why_first_response") : t("casePanel.breach.why_resolution")} value={pick.reason} disabled={busy} onChange={(e) => setPick((p) => ({ ...p, reason: e.target.value }))}>
        <option value="">{t("casePanel.breach.pick")}</option>
        {reasons.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
        {m.breach_reason && !reasons.some((r) => r.id === m.breach_reason) && <option value={m.breach_reason}>{m.breach_reason_label}</option>}
      </NativeSelect>
      {pick.reason && <Input className="h-8 text-[12.5px]" aria-label={t("casePanel.breach.note_label")} placeholder={t("casePanel.breach.note_placeholder")} maxLength={500} value={pick.note} disabled={busy} onChange={(e) => setPick((p) => ({ ...p, note: e.target.value }))} />}
      {changed && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => onSave(m.kind, pick.reason, pick.note)}>{t("casePanel.breach.save")}</Button>}
    </div>
  );
}

/** The SLA countdowns of a case; they tick every 30 seconds. With onReason, a breached one asks why it was missed. */
export function SlaClocks({ sla, reasons = [], onReason = null, busy = false }) {
  const { t } = useTranslation("support");
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(timer); }, []);
  if (!sla?.length) return <p className="text-[12.5px] text-ink-3">{t("casePanel.sla.none")}</p>;
  return (
    <div className="grid gap-2 sm:grid-cols-2" aria-label="SLA">
      {sla.map((m) => {
        const c = slaCountdown(m, now);
        return (
          <div key={m.kind} className="rounded-lg border border-line px-3 py-2">
            <p className="text-[11.5px] text-ink-3">{t("casePanel.sla.target", { label: c.label, target: m.target })}</p>
            <StatusPill tone={c.tone}>{c.text}</StatusPill>
            <p className="mt-1 text-[11px] text-ink-4">{m.calendar}</p>
            {onReason && m.breached_at && <BreachReason m={m} reasons={reasons} onSave={onReason} busy={busy} />}
            {!onReason && m.breach_reason && <p className="mt-1 text-[11.5px] text-ink-3">{t("casePanel.sla.reason", { reason: m.breach_reason_label })}</p>}
          </div>
        );
      })}
    </div>
  );
}

const THEN = ["waiting_on_customer", "in_progress", "resolved"];

/**
 * One case in the agent console: SLA countdowns, status / assignee / severity / module, reply (with macros), internal
 * notes, escalation with the handoff summary, merge, war room, the thread, the timeline and the customer's context.
 */
export default function CasePanel({ caseId, people = [], macros = [], onClose, onSaved }) {
  const { t } = useTranslation("support");
  const [, setParams] = useSearchParams();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState("");
  const [reply, setReply] = useState({ text: "", then: "waiting_on_customer", summary: "" });
  const [note, setNote] = useState("");
  const [move, setMove] = useState({ to: "", reason: "duplicate", summary: "" });
  const [esc, setEsc] = useState({ to: "L2", summary: "", war: false });
  const [mergeInto, setMergeInto] = useState("");
  const no = useRef(0);

  const load = useCallback(async () => {
    if (!caseId) return;
    const n = ++no.current;
    try {
      const d = await desk.get(caseId);
      if (n === no.current) { setData(d); setError(null); }
    } catch (err) {
      if (n === no.current) setError(err);
    }
  }, [caseId]);
  useEffect(() => { setData(null); setError(null); load(); }, [load]);

  const run = async (what, fn, ok) => {
    setBusy(what);
    try {
      const d = await fn();
      if (d?.case) { setData(d); onSaved?.(d.case); }
      if (ok) toast.success(ok);
      return true;
    } catch (err) {
      toast.error(err.message);
      return false;
    } finally {
      setBusy("");
    }
  };

  const [loadingMore, setLoadingMore] = useState(false);
  const older = async () => {
    setLoadingMore(true);
    try {
      const page = await team.messages(caseId, data.messages.nextCursor);
      setData((d) => (d ? { ...d, messages: withOlder(d.messages, page) } : d));
    } catch (err) {
      toast.error(err.message);
    } finally {
      setLoadingMore(false);
    }
  };

  const c = data?.case;
  const ctx = data?.context;
  return (
    <Sheet open={Boolean(caseId)} onOpenChange={(v) => { if (!v) onClose(); }}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 overflow-y-auto border-line bg-surface-1 p-0 text-ink sm:max-w-3xl">
        {error && !data ? (
          <>
            <SheetTitle className="sr-only">{t("casePanel.error.sr_title")}</SheetTitle>
            <SheetDescription className="sr-only">{t("casePanel.error.sr_description")}</SheetDescription>
            <EmptyState icon={AlertTriangle} title={t("casePanel.error.title")} body={error.message} action={<Button size="sm" variant="outline" onClick={load}>{t("casePanel.error.try_again")}</Button>} />
          </>
        ) : !c ? (
          <>
            <SheetTitle className="sr-only">{t("casePanel.loading.sr_title")}</SheetTitle>
            <SheetDescription className="sr-only">{t("common:status.loading")}</SheetDescription>
            <SkeletonRequest messages={4} label={t("casePanel.loading.label")} />
          </>
        ) : (
          <>
            <header className="px-5 pb-4 pt-5">
              <div className="flex flex-wrap items-center gap-1.5 pr-8">
                <span className="text-[12px] font-semibold text-ink-3">{t("casePanel.header.number", { number: c.number })}</span>
                <StatusPill tone={stateMeta(c.status).tone}>{stateMeta(c.status).label}</StatusPill>
                <StatusPill tone={severityTone(c.severity)} dot={false}>{c.severity}</StatusPill>
                <StatusPill tone={c.tier === "platinum" ? "blue" : "neutral"} dot={false}>{TIER_LABELS[c.tier]}</StatusPill>
                <StatusPill tone="neutral" dot={false}>{c.level}</StatusPill>
                {c.war_room && <StatusPill tone="red"><Siren aria-hidden="true" className="h-3 w-3" /> {t("casePanel.header.war_room")}</StatusPill>}
                {c.manager_escalated && <StatusPill tone="red" dot={false}>{t("casePanel.header.manager")}</StatusPill>}
                {!c.verified && <StatusPill tone="amber" dot={false}>{t("casePanel.header.unverified")}</StatusPill>}
                {c.sla_state === "breached" && <StatusPill tone="red" dot={false}>{t("casePanel.header.sla_breached")}</StatusPill>}
              </div>
              <SheetTitle className="mt-2 break-words text-[16px] font-semibold leading-6 text-ink">{c.subject}</SheetTitle>
              <SheetDescription className="mt-1 text-[12.5px] text-ink-3">
                {CHANNEL_LABELS[c.channel]} · {MODULE_LABELS[c.product_module]} · {c.requester_name || c.requester_email || t("casePanel.header.no_name")} · {t("casePanel.header.opened")} <When at={c.created_at} />
                {c.merged_into ? ` · ${t("casePanel.header.merged")}` : ""}
              </SheetDescription>
            </header>

            <Block title="SLA">
              <SlaClocks sla={data.sla} reasons={data.breach_reasons || []} busy={Boolean(busy)} onReason={(milestone, reason, note) => run("breach", () => desk.breachReason(c.id, milestone, reason, note), t("casePanel.toasts.reason_saved"))} />
            </Block>

            <Block title={t("casePanel.case.title")}>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label={t("casePanel.case.assignee")}>
                  <NativeSelect size="sm" value={c.assignee_uid || ""} disabled={Boolean(busy)} onChange={(e) => run("assign", () => desk.assign(c.id, e.target.value || null), t("casePanel.toasts.assignee_changed"))}>
                    <option value="">{t("casePanel.case.nobody")}</option>
                    {people.map((p) => <option key={p.uid} value={p.uid}>{p.name}</option>)}
                  </NativeSelect>
                </Field>
                <Field label={t("casePanel.case.severity")}>
                  <NativeSelect size="sm" value={c.severity} disabled={Boolean(busy)} onChange={(e) => run("severity", () => desk.update(c.id, { severity: e.target.value }), t("casePanel.toasts.severity_changed"))}>
                    {SEVERITIES.map((s) => <option key={s} value={s}>{SEVERITY_LABELS[s]}</option>)}
                  </NativeSelect>
                </Field>
                <Field label={t("casePanel.case.module")}>
                  <NativeSelect size="sm" value={c.product_module} disabled={Boolean(busy)} onChange={(e) => run("module", () => desk.update(c.id, { product_module: e.target.value }), t("casePanel.toasts.module_changed"))}>
                    {MODULES.map((m) => <option key={m} value={m}>{MODULE_LABELS[m]}</option>)}
                  </NativeSelect>
                </Field>
              </div>
              <form
                className="flex flex-wrap items-end gap-2"
                aria-label={t("casePanel.move.form")}
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!move.to) return;
                  const done = await run("move", () => desk.transition(c.id, move.to, { reason: move.to === "closed" ? move.reason : "", summary: move.summary }), t("casePanel.toasts.moved", { status: STATE_LABELS[move.to] }));
                  if (done) setMove({ to: "", reason: "duplicate", summary: "" });
                }}
              >
                <Field label={t("casePanel.move.to")} className="min-w-[180px]">
                  <NativeSelect size="sm" value={move.to} onChange={(e) => setMove((m) => ({ ...m, to: e.target.value }))}>
                    <option value="">{t("casePanel.move.choose")}</option>
                    {(data.allowed || []).map((s) => <option key={s} value={s}>{STATE_LABELS[s]}</option>)}
                  </NativeSelect>
                </Field>
                {move.to === "closed" && ["resolved", "closed"].includes(c.status) === false && (
                  <Field label={t("casePanel.move.reason")}>
                    <NativeSelect size="sm" value={move.reason} onChange={(e) => setMove((m) => ({ ...m, reason: e.target.value }))}>
                      <option value="duplicate">{t("casePanel.move.reasons.duplicate")}</option><option value="spam">{t("casePanel.move.reasons.spam")}</option><option value="no_response">{t("casePanel.move.reasons.no_response")}</option>
                    </NativeSelect>
                  </Field>
                )}
                {move.to === "resolved" && (
                  <Field label={t("casePanel.move.summary")} className="min-w-[260px] flex-1">
                    <Input value={move.summary} maxLength={4000} onChange={(e) => setMove((m) => ({ ...m, summary: e.target.value }))} placeholder={t("casePanel.move.summary_placeholder")} />
                  </Field>
                )}
                <Button type="submit" size="sm" variant="outline" disabled={!move.to || Boolean(busy)}>{busy === "move" && <Loader2 aria-hidden="true" className="animate-spin" />} {t("casePanel.move.submit")}</Button>
                <Button type="button" size="sm" variant="ghost" disabled={Boolean(busy)} onClick={() => run("war", () => desk.update(c.id, { war_room: !c.war_room }), c.war_room ? t("casePanel.toasts.war_closed") : t("casePanel.toasts.war_opened"))}>
                  <Siren aria-hidden="true" /> {c.war_room ? t("casePanel.move.close_war") : t("casePanel.move.open_war")}
                </Button>
              </form>
            </Block>

            <Block title={t("casePanel.reply.title")}>
              <form
                className="space-y-3"
                aria-label={t("casePanel.reply.title")}
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (reply.text.trim().length < 2) { toast.error(t("casePanel.toasts.reply_empty")); return; }
                  const done = await run("reply", () => desk.reply(c.id, reply.text, reply.then, reply.summary), t("casePanel.toasts.reply_sent"));
                  if (done) setReply({ text: "", then: "waiting_on_customer", summary: "" });
                }}
              >
                {macros.length > 0 && (
                  <Field label={t("casePanel.reply.macro")}>
                    <NativeSelect size="sm" value="" disabled={Boolean(busy)} onChange={(e) => e.target.value && run("macro", () => desk.applyMacro(c.id, e.target.value), t("casePanel.toasts.macro_applied"))}>
                      <option value="">{t("casePanel.reply.apply_macro")}</option>
                      {macros.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                    </NativeSelect>
                  </Field>
                )}
                <Field label={t("casePanel.reply.reply")}>
                  <Textarea rows={4} maxLength={5000} value={reply.text} onChange={(e) => setReply((r) => ({ ...r, text: e.target.value }))} />
                </Field>
                <div className="flex flex-wrap items-end gap-2">
                  <Field label={t("casePanel.reply.then")}>
                    <NativeSelect size="sm" value={reply.then} onChange={(e) => setReply((r) => ({ ...r, then: e.target.value }))}>
                      {THEN.map((v) => <option key={v} value={v}>{t(`casePanel.reply.then_options.${v}`)}</option>)}
                    </NativeSelect>
                  </Field>
                  {reply.then === "resolved" && (
                    <Field label={t("casePanel.move.summary")} className="min-w-[240px] flex-1">
                      <Input value={reply.summary} maxLength={4000} onChange={(e) => setReply((r) => ({ ...r, summary: e.target.value }))} />
                    </Field>
                  )}
                  <Button type="submit" size="sm" disabled={Boolean(busy)}>{busy === "reply" ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Send aria-hidden="true" />} {t("casePanel.reply.send")}</Button>
                </div>
              </form>
            </Block>

            <Block title={t("casePanel.note.title")}>
              <form
                className="flex flex-col gap-2"
                aria-label={t("casePanel.note.title")}
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!note.trim()) return;
                  if (await run("note", () => desk.note(c.id, note), t("casePanel.toasts.note_added"))) setNote("");
                }}
              >
                <Textarea rows={2} maxLength={2000} aria-label={t("casePanel.note.label")} placeholder={t("casePanel.note.placeholder")} value={note} onChange={(e) => setNote(e.target.value)} />
                <Button type="submit" size="sm" variant="outline" className="self-start" disabled={!note.trim() || Boolean(busy)}><Lock aria-hidden="true" /> {t("casePanel.note.add")}</Button>
              </form>
            </Block>

            <Block title={t("casePanel.escalate.title")}>
              <form
                className="space-y-2"
                aria-label={t("casePanel.escalate.title")}
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (await run("escalate", () => desk.escalate(c.id, esc.to, esc.summary, esc.war), t("casePanel.toasts.escalated"))) setEsc({ to: "L2", summary: "", war: false });
                }}
              >
                <div className="flex flex-wrap items-end gap-2">
                  <Field label={t("casePanel.escalate.to")}>
                    <NativeSelect size="sm" value={esc.to} onChange={(e) => setEsc((x) => ({ ...x, to: e.target.value }))}>
                      <option value="L2">{t("casePanel.escalate.l2")}</option><option value="L3">{t("casePanel.escalate.l3")}</option><option value="manager">{t("casePanel.escalate.manager")}</option>
                    </NativeSelect>
                  </Field>
                  <label className="flex items-center gap-2 pb-2 text-[12.5px] text-ink-2"><input type="checkbox" checked={esc.war} onChange={(e) => setEsc((x) => ({ ...x, war: e.target.checked }))} /> {t("casePanel.escalate.war")}</label>
                </div>
                <Field label={t("casePanel.escalate.summary")} hint={t("casePanel.escalate.summary_hint")}>
                  <Textarea rows={3} maxLength={4000} value={esc.summary} onChange={(e) => setEsc((x) => ({ ...x, summary: e.target.value }))} />
                </Field>
                <Button type="submit" size="sm" variant="outline" disabled={Boolean(busy)}><ArrowUpCircle aria-hidden="true" /> {t("casePanel.escalate.submit")}</Button>
              </form>
              <form
                className="flex flex-wrap items-end gap-2 pt-2"
                aria-label={t("casePanel.merge.form")}
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (mergeInto.trim() && await run("merge", () => desk.merge(c.id, mergeInto.trim()), t("casePanel.toasts.merged"))) setMergeInto("");
                }}
              >
                <Field label={t("casePanel.merge.into")}><Input value={mergeInto} placeholder="#1042" onChange={(e) => setMergeInto(e.target.value)} className="w-32" /></Field>
                <Button type="submit" size="sm" variant="outline" disabled={!mergeInto.trim() || Boolean(busy)}><GitMerge aria-hidden="true" /> {t("casePanel.merge.submit")}</Button>
              </form>
              {["resolved", "closed"].includes(c.status) && (
                <div className="flex flex-wrap items-center gap-2 pt-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={Boolean(busy)}
                    onClick={async () => {
                      try {
                        const r = await kbDesk.fromCase(c.id);
                        toast.success(t("casePanel.toasts.article_created"));
                        setParams({ article: r.article.id });
                      } catch (err) {
                        toast.error(err.message);
                      }
                    }}
                  ><BookPlus aria-hidden="true" /> {t("casePanel.article.create")}</Button>
                  <span className="text-[12px] text-ink-3">{t("casePanel.article.hint")}</span>
                </div>
              )}
            </Block>

            <Block title={t("casePanel.conversation")}>
              <div className="-mx-5"><MessageList team requestId={c.id} requester={c.requester_name} messages={data.messages || { items: [], nextCursor: null }} loadingMore={loadingMore} onMore={older} /></div>
            </Block>

            <Block title={t("casePanel.customer.title")}>
              <dl className="grid gap-2 text-[13px] sm:grid-cols-2">
                <div><dt className="text-[11.5px] text-ink-3">{t("casePanel.customer.person")}</dt><dd className="text-ink-2">{ctx?.requester ? `${ctx.requester.name || ""} ${ctx.requester.email ? `<${ctx.requester.email}>` : ""} · ${ctx.requester.role || ctx.requester.status}` : t("casePanel.customer.unknown")}</dd></div>
                <div><dt className="text-[11.5px] text-ink-3">{t("casePanel.customer.agency")}</dt><dd className="text-ink-2">{ctx?.agency ? `${ctx.agency.name} (${ctx.agency.status})` : t("casePanel.customer.none")}</dd></div>
                <div><dt className="text-[11.5px] text-ink-3">{t("casePanel.customer.sub_account")}</dt><dd className="text-ink-2">{ctx?.sub_account ? `${ctx.sub_account.name}${ctx.sub_account.plan ? ` · ${t("casePanel.customer.plan", { plan: ctx.sub_account.plan })}` : ""}` : t("casePanel.customer.none")}</dd></div>
                <div><dt className="text-[11.5px] text-ink-3">{t("casePanel.customer.support_plan")}</dt><dd className="text-ink-2">{ctx?.entitlement ? `${TIER_LABELS[ctx.entitlement.tier]}${ctx.entitlement.status !== "active" ? ` (${ctx.entitlement.status})` : ""}` : t("casePanel.customer.unknown")}</dd></div>
              </dl>
              <div>
                <h4 className="text-[12px] font-medium text-ink-3">{t("casePanel.customer.recent_errors")}</h4>
                {ctx?.recent_errors?.length ? (
                  <ul className="mt-1 space-y-1 text-[12.5px] text-ink-2">{ctx.recent_errors.map((e, i) => <li key={i}>{e.type}: {e.error || e.title || t("casePanel.customer.failed")} · <When at={e.at} /></li>)}</ul>
                ) : <p className="mt-1 text-[12.5px] text-ink-4">{t("casePanel.customer.none")}</p>}
              </div>
              {ctx?.other_cases?.length > 0 && (
                <div>
                  <h4 className="text-[12px] font-medium text-ink-3">{t("casePanel.customer.other_cases")}</h4>
                  <ul className="mt-1 space-y-1 text-[12.5px] text-ink-2">{ctx.other_cases.map((o) => <li key={o.id}>#{o.number} {o.subject} · {STATE_LABELS[o.status]} · {o.severity}</li>)}</ul>
                </div>
              )}
            </Block>

            <Block title={t("casePanel.timeline")}>
              <ol className="space-y-1.5 text-[12.5px]" aria-label={t("casePanel.timeline")}>
                {data.timeline.map((e) => (
                  <li key={e.id} className="flex gap-2">
                    <span className="w-28 flex-shrink-0 text-ink-4"><When at={e.at} /></span>
                    <span className="text-ink-2">{eventText(e)}{e.actor_name ? <span className="text-ink-4"> · {e.actor_name}</span> : e.actor_type === "system" ? <span className="text-ink-4"> · {t("casePanel.system")}</span> : null}</span>
                  </li>
                ))}
              </ol>
            </Block>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
