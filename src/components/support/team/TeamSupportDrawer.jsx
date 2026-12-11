import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { CheckCircle2, ExternalLink, LifeBuoy, Loader2, Lock, Send } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { EmptyState, Field, NativeSelect } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { labelOf } from "@/lib/suggestionModel";
import { LIMITS, PRIORITIES, STATUSES, messageError, statusMeta, topicLabel } from "@/lib/supportModel";
import { team } from "@/lib/supportApi";
import { useTranslation } from "@/i18n/react";
import MessageList, { withOlder } from "../MessageList";
import { RequestStatus, SkeletonRequest, When } from "../parts";

function Block({ title, hint, children }) {
  return (
    <section className="space-y-3 border-t border-line px-5 py-4">
      <div>
        <h3 className="text-[13.5px] font-semibold text-ink">{title}</h3>
        {hint && <p className="mt-0.5 text-[12px] text-ink-3">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

function Detail({ label, children }) {
  return children ? (
    <div className="min-w-0">
      <dt className="text-[11.5px] text-ink-3">{label}</dt>
      <dd className="break-words text-[13px] text-ink-2">{children}</dd>
    </div>
  ) : null;
}

/** One request in the inbox: who and where, the conversation with internal notes, answer, status, assignee, priority. */
export default function TeamSupportDrawer({ requestId, people = [], onClose, onSaved }) {
  const { t } = useTranslation("support");
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState("");
  const [reply, setReply] = useState("");
  const [replyError, setReplyError] = useState("");
  const [note, setNote] = useState("");
  const [loadingMore, setLoadingMore] = useState(false);
  const requestNo = useRef(0);
  const saved = useRef(onSaved);
  saved.current = onSaved;

  const load = useCallback(async () => {
    if (!requestId) return;
    const n = ++requestNo.current;
    setError(null);
    try {
      const res = await team.get(requestId);
      if (n !== requestNo.current) return;
      setData(res);
      saved.current?.({ id: requestId, unread: false }); // opening it reads it
    } catch (err) {
      if (n === requestNo.current) setError(err);
    }
  }, [requestId]);
  useEffect(() => { setData(null); setReply(""); setReplyError(""); setNote(""); load(); }, [load]);

  /** One action at a time; the panel is read again afterwards so it shows what was stored. */
  const act = async (name, fn, message) => {
    setBusy(name);
    try {
      const res = await fn();
      if (message) toast.success(typeof message === "function" ? message(res) : message);
      if (res?.request) onSaved?.(res.request);
      await load();
      return res;
    } catch (err) {
      toast.error(err.message);
      return null;
    } finally {
      setBusy("");
    }
  };

  const request = data?.request;
  const update = (name, changes, message) => act(name, () => team.update(requestId, changes), message);
  const told = (r) => (r.notified ? t("team.toasts.requester_told") : "");
  const sendReply = async (solve) => {
    const found = messageError(reply);
    setReplyError(found);
    if (found) return;
    if (await act(solve ? "solve" : "reply", () => team.reply(requestId, reply, solve), (r) => (r.notified ? t("team.toasts.reply_sent_told") : t("team.toasts.reply_sent")))) setReply("");
  };
  const addNote = async () => { if (await act("note", () => team.addNote(requestId, note), t("team.toasts.note_added"))) setNote(""); };
  const removeNote = async (m) => {
    const ok = await confirmAction({ title: t("team.note_delete.title"), description: t("team.note_delete.description"), confirmText: t("team.note_delete.confirm"), tone: "danger" });
    if (ok) act(`n-${m.id}`, () => team.deleteNote(m.id), t("team.toasts.note_deleted"));
  };
  const more = async () => {
    setLoadingMore(true);
    try {
      const page = await team.messages(requestId, data.messages.nextCursor);
      setData((d) => (d ? { ...d, messages: withOlder(d.messages, page) } : d));
    } catch (err) {
      toast.error(err.message);
    } finally {
      setLoadingMore(false);
    }
  };
  const spin = (name, Icon) => (busy === name ? <Loader2 aria-hidden="true" className="animate-spin" /> : Icon ? <Icon aria-hidden="true" /> : null);

  return (
    <Sheet open={Boolean(requestId)} onOpenChange={(v) => { if (!v) onClose(); }}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 overflow-y-auto border-line bg-surface-1 p-0 text-ink sm:max-w-2xl">
        {error ? (
          <>
            <SheetTitle className="sr-only">{t("team.sr.title")}</SheetTitle>
            <SheetDescription className="sr-only">{t("team.sr.open_failed")}</SheetDescription>
            <EmptyState icon={LifeBuoy} title={t("team.open_failed")} body={error.message} action={<Button size="sm" variant="outline" onClick={load}>{t("team.try_again")}</Button>} />
          </>
        ) : !data ? (
          <>
            <SheetTitle className="sr-only">{t("team.sr.loading")}</SheetTitle>
            <SheetDescription className="sr-only">{t("common:status.loading")}</SheetDescription>
            <div className="pt-8"><SkeletonRequest messages={4} label={t("team.loading")} /></div>
          </>
        ) : (
          <>
            <div className="px-5 pb-4 pr-12 pt-5">
              <RequestStatus status={request.status} />
              <SheetTitle className="mt-2 break-words text-[16px] font-semibold leading-6 text-ink">{request.subject}</SheetTitle>
              <SheetDescription className="mt-1 text-[12.5px] text-ink-3">{topicLabel(request.topic)} · {t("team.request_ref", { ref: request.ref })} · {t("team.sent")} <When at={request.created_at} /></SheetDescription>
            </div>

            <Block title={t("team.requester.title")}>
              <dl className="grid gap-3 sm:grid-cols-2">
                <Detail label={t("team.requester.name")}>{request.requester.name || t("team.requester.no_name")}</Detail>
                <Detail label={t("team.requester.email")}>{request.requester.email ? <a href={`mailto:${request.requester.email}`} className="text-blue-300 hover:underline">{request.requester.email}</a> : t("common:status.none")}</Detail>
                <Detail label={t("team.requester.role")}>{labelOf(request.requester.role)}{request.requester.status && request.requester.status !== "active" ? ` (${request.requester.status})` : ""}</Detail>
                <Detail label={t("team.requester.agency")}>{request.agency_name}</Detail>
                <Detail label={t("team.requester.sub_account")}>
                  {request.sub_account_id ? <Link to={`/account/${request.sub_account_id}/dashboard`} className="inline-flex items-center gap-1 text-blue-300 hover:underline">{request.sub_account_name || t("team.requester.open")} <ExternalLink aria-hidden="true" className="h-3 w-3" /></Link> : null}
                </Detail>
                <Detail label={t("team.requester.sent_from")}>{request.page_path ? <span className="font-mono text-[12px]">{request.page_path}</span> : null}</Detail>
                <Detail label={t("team.requester.browser")}>{request.browser}</Detail>
                <Detail label={t("team.requester.app_version")}>{request.app_version ? <span className="font-mono text-[12px]">{request.app_version}</span> : null}</Detail>
              </dl>
            </Block>

            <Block title={t("team.handling.title")} hint={t("team.handling.hint")}>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label={t("team.handling.status")}>
                  <NativeSelect value={request.status} disabled={Boolean(busy)} onChange={(e) => update("status", { status: e.target.value }, (r) => t("team.toasts.moved", { status: statusMeta(r.request.status).label }) + told(r))}>
                    {STATUSES.map((s) => <option key={s} value={s}>{statusMeta(s).label}</option>)}
                  </NativeSelect>
                </Field>
                <Field label={t("team.handling.priority")}>
                  <NativeSelect value={request.priority || ""} disabled={Boolean(busy)} onChange={(e) => update("priority", { priority: e.target.value || null }, t("team.toasts.saved"))}>
                    <option value="">{t("common:status.none")}</option>
                    {PRIORITIES.map((p) => <option key={p} value={p}>{labelOf(p)}</option>)}
                  </NativeSelect>
                </Field>
                <Field label={t("team.handling.assignee")}>
                  <NativeSelect value={request.assignee || ""} disabled={Boolean(busy)} onChange={(e) => update("assignee", { assignee: e.target.value || null }, t("team.toasts.saved"))}>
                    <option value="">{t("team.handling.nobody")}</option>
                    {people.map((p) => <option key={p.uid} value={p.uid}>{p.name}</option>)}
                    {request.assignee && !people.some((p) => p.uid === request.assignee) && <option value={request.assignee}>{request.assignee_name || t("team.handling.somebody_else")}</option>}
                  </NativeSelect>
                </Field>
              </div>
            </Block>

            <section aria-label={t("team.conversation")} className="border-t border-line">
              <MessageList team requestId={request.id} requester={request.requester.name} messages={data.messages} loadingMore={loadingMore} onMore={more} onDeleteNote={removeNote} busy={Boolean(busy)} />
            </section>

            <Block title={t("team.reply.title")} hint={t("team.reply.hint")}>
              <Field label={t("team.reply.label")} error={replyError}><Textarea rows={5} maxLength={LIMITS.messageMax} value={reply} onChange={(e) => { setReply(e.target.value); setReplyError(""); }} /></Field>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={() => sendReply(false)} disabled={Boolean(busy)}>{spin("reply", Send)} {t("team.reply.send")}</Button>
                <Button size="sm" variant="outline" onClick={() => sendReply(true)} disabled={Boolean(busy)}>{spin("solve", CheckCircle2)} {t("team.reply.send_solve")}</Button>
              </div>
            </Block>

            <Block title={t("team.note.title")} hint={t("team.note.hint")}>
              <Field label={t("team.note.label")}><Textarea rows={2} maxLength={LIMITS.noteMax} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
              <Button size="sm" variant="outline" onClick={addNote} disabled={Boolean(busy) || !note.trim()}>{spin("note", Lock)} {t("team.note.add")}</Button>
            </Block>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
