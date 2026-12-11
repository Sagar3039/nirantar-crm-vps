import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, CheckCircle2, LifeBuoy, Loader2, Send } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState, Field, Section } from "@/components/app/kit";
import { isCode } from "@/lib/suggestionsApi";
import { LIMITS, messageError, topicLabel } from "@/lib/supportModel";
import { getRequest, olderMessages, rateRequest, replyToRequest, solveRequest } from "@/lib/supportApi";
import CaseRating from "./desk/CaseRating";
import MessageList, { withOlder } from "./MessageList";
import { FormError, RequestStatus, SkeletonRequest, When } from "./parts";
import { ScreenshotPicker, useScreenshots } from "./Screenshots";
import { useTranslation } from "@/i18n/react";
import { formatDate } from "@/i18n/format";

function ReplyForm({ request, onSent, reopenUntil = null }) {
  const { t } = useTranslation("support");
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [failure, setFailure] = useState("");
  const [sending, setSending] = useState(false);
  const pictures = useScreenshots();
  const submit = async (e) => {
    e.preventDefault();
    if (sending) return;
    const found = messageError(text);
    setError(found);
    if (found) return;
    setSending(true);
    setFailure("");
    try {
      const res = await replyToRequest(request.id, text, pictures.payload);
      setText("");
      pictures.clear();
      onSent(res);
    } catch (err) {
      setFailure(err.message);
    } finally {
      setSending(false);
    }
  };
  return (
    <form onSubmit={submit} noValidate className="space-y-3 border-t border-line px-5 py-4" aria-label={t("request.reply.form")}>
      <Field label={t("request.reply.label")} error={error} hint={request.status === "solved" ? (reopenUntil ? t("request.reply.reopens_until", { date: formatDate(reopenUntil, { year: "numeric", month: "numeric", day: "numeric" }) }) : t("request.reply.reopens")) : undefined}>
        <Textarea rows={4} maxLength={LIMITS.messageMax} value={text} onChange={(e) => { setText(e.target.value); setError(""); setFailure(""); }} />
      </Field>
      <ScreenshotPicker state={pictures} disabled={sending} />
      <FormError>{failure}</FormError>
      <Button type="submit" size="sm" disabled={sending || pictures.preparing}>{sending ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Send aria-hidden="true" />} {t("request.reply.send")}</Button>
    </form>
  );
}

/** One of my requests: the conversation, reply, mark solved. Opening it marks the answer as read. */
export default function RequestThread({ requestId, onBack }) {
  const { t } = useTranslation("support");
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const heading = useRef(null);
  const requestNo = useRef(0);

  const load = useCallback(async () => {
    const n = ++requestNo.current;
    try {
      const res = await getRequest(requestId);
      if (n !== requestNo.current) return;
      setError(null);
      setData(res);
    } catch (err) {
      if (n === requestNo.current) setError(err);
    }
  }, [requestId]);
  useEffect(() => { setData(null); setError(null); load(); }, [load]);
  // Somebody who comes back to this tab sees what was answered meanwhile.
  useEffect(() => {
    const onFocus = () => { if (document.visibilityState !== "hidden") load(); };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [load]);
  const loadedId = data?.request?.id;
  useEffect(() => { if (loadedId) heading.current?.focus(); }, [loadedId]);

  const sent = ({ request, message }) => {
    setData((d) => (d ? { request: { ...d.request, ...request }, messages: { ...d.messages, items: [...d.messages.items, message] } } : d));
    toast.success(t("request.thread.reply_sent"));
    load(); // also brings the "Reopened" line
  };
  const solve = async () => {
    setBusy(true);
    try {
      const { request } = await solveRequest(requestId);
      setData((d) => (d ? { ...d, request: { ...d.request, ...request } } : d));
      toast.success(t("request.thread.marked_solved"));
      load();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };
  const more = async () => {
    setLoadingMore(true);
    try {
      const page = await olderMessages(requestId, data.messages.nextCursor);
      setData((d) => (d ? { ...d, messages: withOlder(d.messages, page) } : d));
    } catch (err) {
      toast.error(err.message);
    } finally {
      setLoadingMore(false);
    }
  };

  const back = <Button type="button" variant="ghost" size="sm" className="-ml-2 self-start text-ink-3" onClick={onBack}><ArrowLeft aria-hidden="true" /> {t("request.thread.my_requests")}</Button>;
  if (error && !data) {
    const gone = isCode(error, "not-found");
    return (
      <div className="flex flex-col gap-4">
        {back}
        <Section>
          <EmptyState
            icon={LifeBuoy}
            title={gone ? t("request.thread.not_found") : t("request.thread.open_failed")}
            body={gone ? t("request.thread.not_found_body") : error.message}
            action={gone ? <Button size="sm" variant="outline" onClick={onBack}>{t("request.thread.see_my_requests")}</Button> : <Button size="sm" variant="outline" onClick={load}>{t("request.thread.try_again")}</Button>}
          />
        </Section>
      </div>
    );
  }
  if (!data) return <div className="flex flex-col gap-4">{back}<Section flush><SkeletonRequest label={t("request.thread.loading")} /></Section></div>;

  const { request, messages } = data;
  const kase = data.case || null; // the support desk's case (number, stage, reopen window, rating)
  const rate = async (score, comment) => {
    const res = await rateRequest(request.id, score, comment);
    setData((d) => (d ? { ...d, case: res.case } : d));
    toast.success(t("request.thread.rating_thanks"));
  };
  const closedForGood = kase && request.status === "solved" && kase.can_reopen === false;
  return (
    <div className="flex flex-col gap-4">
      {back}
      <Section flush>
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="min-w-[220px] flex-1">
            <h2 ref={heading} tabIndex={-1} className="break-words text-[17px] font-semibold leading-6 tracking-[-0.01em] text-ink outline-none">{request.subject}</h2>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
              <RequestStatus status={request.status} />
              <p className="text-[12px] text-ink-3">{topicLabel(request.topic)} · {t("request.thread.request_ref", { ref: request.ref })}{kase ? ` · ${t("request.thread.case_ref", { number: kase.number })} · ${kase.status_label}` : ""} · {t("request.thread.sent")} <When at={request.created_at} /></p>
            </div>
          </div>
          {request.status !== "solved" && (
            <Button type="button" size="sm" variant="outline" onClick={solve} disabled={busy}>{busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : <CheckCircle2 aria-hidden="true" />} {t("request.thread.mark_solved")}</Button>
          )}
        </div>
        <MessageList requestId={request.id} messages={messages} loadingMore={loadingMore} onMore={more} />
        {kase && (kase.can_rate || kase.csat_score) && (
          <div className="border-t border-line px-5 py-4"><CaseRating onRate={rate} done={kase.csat_score} /></div>
        )}
        {closedForGood ? (
          <p className="border-t border-line px-5 py-4 text-[13px] text-ink-3" role="status">
            {kase.merged ? t("request.thread.merged") : t("request.thread.closed")}
          </p>
        ) : <ReplyForm request={request} onSent={sent} reopenUntil={kase?.reopen_until || null} />}
      </Section>
    </div>
  );
}
