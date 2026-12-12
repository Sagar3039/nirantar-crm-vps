import { useEffect, useState } from "react";
import { ArrowLeft, Clock, Mic, MicOff, Pause, Phone, PhoneCall, PhoneOff, Play, SkipForward, Square, Users } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState, Field, Page, PageHeader, Section, StatusPill, fieldClass } from "@/components/app/kit";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { confirmAction } from "@/components/app/confirm";
import { hangUpPhone, mutePhone, openPhone } from "@/lib/dialerStore";
import { CALL_BACK, OUTCOMES } from "@/lib/powerDialerApi";
import { useAuth } from "@/lib/AuthContext";
import { useTranslation } from "@/i18n/react";
import { formatDateTime } from "@/i18n/format";
import { usePowerDialer } from "@/components/powerDialer/usePowerDialer";
import { leftOutText } from "@/components/powerDialer/leftOut";
import NoPhoneBanner from "@/components/powerDialer/NoPhoneBanner";
import { CallTimer, ContactCard, Queue, ScriptBox, Summary } from "@/components/powerDialer/SessionParts";

const TONE = { calling: "green", countdown: "blue", outcome: "amber" };

/** One calling session: the contact in hand, the call, its outcome, and the list. phoneOff: no number to call from. */
export default function SessionRunner({ accountId, id, phoneOff = false, onBack }) {
  const { t } = useTranslation("conversations");
  const { user } = useAuth();
  const d = usePowerDialer(accountId, id);
  const { data, stage, phone, ask, count, busy } = d;
  const [disposition, setDisposition] = useState("");
  const [note, setNote] = useState("");
  const [callback, setCallback] = useState("");
  const currentId = data?.current?.id || "";
  useEffect(() => { setDisposition(""); setNote(""); setCallback(""); }, [currentId]);

  if (stage === "loading") {
    return (
      <Page>
        <SkeletonGroup label={t("common:status.loading")} className="flex flex-col gap-6">
          <div>
            <div className="flex items-start justify-between gap-6">
              <div className="min-w-0 flex-1 space-y-2.5"><Skeleton className="h-5 w-44" /><Skeleton className="h-3 w-72 max-w-full opacity-60" /></div>
              <Skeleton className="h-9 w-28 shrink-0 rounded-lg" />
            </div>
            <Skeleton className="mt-6 h-1.5 w-full rounded-full" />
          </div>
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
            <div className="panel space-y-4 p-5">
              <div className="flex items-center gap-3"><Skeleton className="h-11 w-11 shrink-0 rounded-full" /><div className="flex-1 space-y-2"><Skeleton className="h-4 w-44 max-w-full" /><Skeleton className="h-2.5 w-28 opacity-60" /></div></div>
              {["w-1/2", "w-2/5", "w-3/5"].map((w) => <Skeleton key={w} className={cn("h-3", w)} />)}
              <div className="flex gap-2 pt-2"><Skeleton className="h-9 w-24 rounded-lg" /><Skeleton className="h-9 w-24 rounded-lg" /></div>
            </div>
            <div className="panel space-y-5 p-5">
              {["w-3/5", "w-2/5", "w-1/2", "w-2/3", "w-1/3"].map((w) => <Skeleton key={w} className={cn("h-3", w)} />)}
            </div>
          </div>
        </SkeletonGroup>
      </Page>
    );
  }
  if (stage === "error") {
    return (
      <Page>
        <EmptyState
          icon={PhoneCall}
          title={d.error?.message || t("powerDialer.errors.failed")}
          action={<><Button variant="outline" onClick={onBack}>{t("powerDialer.back")}</Button><Button onClick={d.load}>{t("common:actions.retry")}</Button></>}
        />
      </Page>
    );
  }

  const { session, current, items } = data;
  const own = session.owner_id === user?.uid;
  const done = session.done + session.skipped;
  const percent = session.total ? Math.round((done / session.total) * 100) : 0;
  const c = current?.contact;
  const name = c ? `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.phone : "";
  const inHand = stage === "calling" || stage === "outcome" || stage === "contact" || (!own && Boolean(current));
  const started = done > 0 || session.status === "active";
  const statusText = () => {
    if (stage === "calling") return phone.phase === "connected" ? t("powerDialer.status.connected", { name }) : t("powerDialer.status.calling", { name });
    if (stage === "countdown") return t("powerDialer.status.countdown", { count });
    if (stage === "outcome") return t("powerDialer.status.outcome");
    if (stage === "finished") return t("powerDialer.status.finished");
    return session.status === "paused" ? t("powerDialer.status.paused") : t("powerDialer.status.ready");
  };
  const left = leftOutText(t, session.excluded);
  const noCall = busy || phoneOff; // nothing that places a call works without a number
  const save = () => d.save({ disposition, note, ...(disposition === CALL_BACK && callback ? { callback_at: new Date(callback).toISOString() } : {}) });
  const end = async () => {
    if (await confirmAction({ title: t("powerDialer.end.title"), description: t("powerDialer.end.body", { count: session.waiting }), confirmText: t("powerDialer.end.confirm") })) d.finish();
  };
  const askText = ask && (ask.reason === "hours"
    ? t("powerDialer.ask.hours", { time: ask.local_time, zone: ask.timezone, from: session.settings.hours_from, to: session.settings.hours_to })
    : t("powerDialer.ask.recent", { when: formatDateTime(ask.called_at, { dateStyle: "medium", timeStyle: "short" }) }));

  return (
    <Page>
      <PageHeader
        title={session.name || t("powerDialer.untitled")}
        description={[left && t("powerDialer.new.left_out", { list: left }), !own && t("powerDialer.run.owned_by", { name: session.owner_name })].filter(Boolean).join(" ") || undefined}
        actions={(
          <>
            <Button variant="ghost" onClick={onBack}><ArrowLeft aria-hidden="true" /> {t("powerDialer.back")}</Button>
            {own && session.status === "active" && <Button variant="outline" onClick={d.pause} disabled={busy}><Pause aria-hidden="true" /> {t("powerDialer.run.pause")}</Button>}
            {own && session.status !== "finished" && <Button variant="outline" onClick={end} disabled={busy}><Square aria-hidden="true" /> {t("powerDialer.run.end")}</Button>}
          </>
        )}
      >
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-ink-3">
            <span role="status" aria-live="polite"><StatusPill tone={TONE[stage] || "neutral"}>{statusText()}</StatusPill></span>
            <span className="tabular-nums">{t("powerDialer.run.progress", { done, total: session.total })}</span>
          </div>
          <div role="progressbar" aria-label={t("powerDialer.run.progress_label")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="h-1.5 overflow-hidden rounded-full bg-surface-3">
            <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${percent}%` }} />
          </div>
        </div>
      </PageHeader>

      {own && phoneOff && session.status !== "finished" && <NoPhoneBanner accountId={accountId} />}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-6">
          {own && stage === "other_tab" && (
            <Section>
              <EmptyState compact icon={Users} title={t("powerDialer.other_tab.title")} body={t("powerDialer.other_tab.body")} action={<Button onClick={d.takeOver} disabled={busy}>{t("powerDialer.other_tab.use_here")}</Button>} />
            </Section>
          )}

          {own && stage === "countdown" && (
            <Section>
              <EmptyState
                compact
                icon={Clock}
                title={t("powerDialer.status.countdown", { count })}
                body={t("powerDialer.run.next_up", { name: items.find((i) => i.status === "pending")?.name || "" })}
                action={(
                  <>
                    <Button variant="outline" onClick={d.stopCountdown}><Pause aria-hidden="true" /> {t("powerDialer.run.wait")}</Button>
                    <Button onClick={d.next} disabled={noCall}><Phone aria-hidden="true" /> {t("powerDialer.run.call_now")}</Button>
                  </>
                )}
              />
            </Section>
          )}
          {own && stage === "finished" && (
            <Section>
              <EmptyState
                compact
                icon={PhoneCall}
                title={t("powerDialer.status.finished")}
                body={session.waiting > 0 ? t("powerDialer.run.some_left", { count: session.waiting }) : t("powerDialer.run.all_done")}
                action={session.waiting > 0 ? <Button onClick={d.next} disabled={noCall}><Play aria-hidden="true" /> {t("powerDialer.run.resume")}</Button> : null}
              />
            </Section>
          )}
          {own && stage === "ready" && (
            <Section>
              <EmptyState
                compact
                icon={PhoneCall}
                title={started ? t("powerDialer.run.ready_again") : t("powerDialer.run.ready")}
                body={t("powerDialer.run.ready_body")}
                action={<Button onClick={d.next} disabled={noCall}><Play aria-hidden="true" /> {started ? t("powerDialer.run.resume") : t("powerDialer.run.start")}</Button>}
              />
            </Section>
          )}

          {inHand && (
            <Section>
              <ContactCard accountId={accountId} contact={current.contact} notes={current.notes} />
              {own && (
                <div className="mt-4 space-y-3 border-t border-line pt-4">
                  {stage === "calling" && (
                    <div className="flex flex-wrap items-center gap-2">
                      <Button onClick={hangUpPhone} variant="destructive"><PhoneOff aria-hidden="true" /> {t("powerDialer.run.hang_up")}</Button>
                      <Button variant="outline" aria-pressed={phone.muted} onClick={() => mutePhone(!phone.muted)}>
                        {phone.muted ? <MicOff aria-hidden="true" /> : <Mic aria-hidden="true" />} {phone.muted ? t("powerDialer.run.unmute") : t("powerDialer.run.mute")}
                      </Button>
                      <Button variant="ghost" onClick={openPhone}>{t("powerDialer.run.open_phone")}</Button>
                      {phone.phase === "connected" && phone.connectedAt && <CallTimer since={phone.connectedAt} />}
                    </div>
                  )}
                  {stage === "contact" && ask && (
                    <div role="alert" className="space-y-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2.5">
                      <p className="text-[13px] text-amber-300">{askText}</p>
                      <div className="flex flex-wrap gap-2">
                        <Button size="sm" onClick={() => d.skip()} disabled={busy}><SkipForward aria-hidden="true" /> {t("powerDialer.run.skip")}</Button>
                        <Button size="sm" variant="outline" onClick={() => d.call(ask.reason)} disabled={noCall}>{t("powerDialer.ask.call_anyway")}</Button>
                      </div>
                    </div>
                  )}
                  {stage === "contact" && !ask && (
                    <div className="flex flex-wrap gap-2">
                      <Button onClick={() => d.call()} disabled={noCall}><Phone aria-hidden="true" /> {t("powerDialer.run.call")}</Button>
                      <Button variant="outline" onClick={() => d.skip()} disabled={busy}><SkipForward aria-hidden="true" /> {t("powerDialer.run.skip")}</Button>
                    </div>
                  )}
                  {stage === "outcome" && !d.ended && <p className="text-[13px] text-ink-3">{t("powerDialer.run.reloaded")}</p>}
                  {stage === "outcome" && d.ended?.error && (
                    <p role="alert" className="text-[13px] text-red-300">{d.ended.error === "no_number" ? t("powerDialer.errors.no_number") : t("powerDialer.errors.call_failed")}</p>
                  )}
                </div>
              )}
              {own && (stage === "calling" || stage === "outcome") && (
                <form className="mt-4 space-y-4" onSubmit={(e) => { e.preventDefault(); if (stage === "outcome" && disposition) save(); }}>
                  <fieldset>
                    <legend className="mb-1.5 text-[12.5px] font-medium text-ink-2">{t("powerDialer.outcome.legend")}</legend>
                    <div className="flex flex-wrap gap-2">
                      {OUTCOMES.map((o) => (
                        <label key={o.key} className={cn("relative flex h-9 cursor-pointer items-center rounded-lg border px-3 text-[13px] font-medium transition-colors focus-within:ring-2 focus-within:ring-primary/60", disposition === o.value ? "border-primary/50 bg-primary/10 text-ink" : "border-line bg-surface-1 text-ink-2 hover:bg-surface-3 hover:text-ink")}>
                          <input type="radio" name="power-dialer-outcome" className="sr-only" value={o.value} checked={disposition === o.value} onChange={() => setDisposition(o.value)} />
                          {t(`powerDialer.outcomes.${o.key}`)}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                  {disposition === CALL_BACK && (
                    <Field label={t("powerDialer.outcome.callback")} hint={t("powerDialer.outcome.callback_hint")}>
                      <input type="datetime-local" value={callback} onChange={(e) => setCallback(e.target.value)} className={cn(fieldClass, "h-9 sm:max-w-[260px]")} />
                    </Field>
                  )}
                  <Field label={t("powerDialer.outcome.note")}>
                    <Textarea rows={3} maxLength={20000} value={note} onChange={(e) => setNote(e.target.value)} />
                  </Field>
                  <div className="flex flex-wrap gap-2">
                    <Button type="submit" disabled={busy || stage === "calling" || !disposition}>
                      {session.status === "active" && session.waiting > 1 ? t("powerDialer.outcome.save_next") : t("powerDialer.outcome.save")}
                    </Button>
                    {stage === "outcome" && (
                      <>
                        <Button type="button" variant="outline" disabled={noCall} onClick={() => d.call()}><Phone aria-hidden="true" /> {t("powerDialer.run.call_again")}</Button>
                        <Button type="button" variant="ghost" disabled={busy} onClick={() => d.skip(note)}><SkipForward aria-hidden="true" /> {t("powerDialer.run.skip")}</Button>
                      </>
                    )}
                  </div>
                </form>
              )}
            </Section>
          )}

          {(stage === "finished" || !own) && <Summary session={session} items={items} />}
          {(own || session.script) && stage !== "finished" && <ScriptBox script={session.script} contact={inHand ? current.contact : null} readOnly={!own} onSave={(script) => d.update({ script })} />}
        </div>
        <div className="min-w-0 space-y-4">
          {own && session.status !== "finished" && (
            <label className="flex items-center gap-2.5 text-[13px] text-ink-2">
              <input
                type="checkbox"
                className="h-4 w-4 accent-primary"
                checked={session.settings.auto_next}
                disabled={busy}
                onChange={(e) => { if (!e.target.checked) d.stopCountdown(); d.update({ settings: { auto_next: e.target.checked } }); }}
              />
              {t("powerDialer.new.auto_next")}
            </label>
          )}
          <Queue items={items} />
        </div>
      </div>
    </Page>
  );
}
