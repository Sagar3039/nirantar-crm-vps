import { BRAND } from "@/lib/brand";
import { useState } from "react";
import { Loader2, Send } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field, NativeSelect, Section } from "@/components/app/kit";
import { BUILD_ID } from "@/lib/errorReporting";
import { stripPath } from "@/lib/suggestionModel";
import { isCode } from "@/lib/suggestionsApi";
import { LIMITS, TOPICS, draftErrors, topicLabel } from "@/lib/supportModel";
import { createRequest } from "@/lib/supportApi";
import { FormError } from "./parts";
import { ScreenshotPicker, useScreenshots } from "./Screenshots";

const EMPTY = { topic: "question", subject: "", message: "" };

/** "Send us a message". fromPath: the page the person came from (its ids never leave the browser). onSent(request). */
export default function SupportForm({ accountId = "", fromPath = "", onSent, onOpen }) {
  const [draft, setDraft] = useState(EMPTY);
  const [errors, setErrors] = useState({});
  const [failure, setFailure] = useState(null);
  const [sending, setSending] = useState(false);
  const pictures = useScreenshots();
  const set = (patch) => { setDraft((d) => ({ ...d, ...patch })); setErrors({}); setFailure(null); };

  const submit = async (e) => {
    e.preventDefault();
    if (sending) return;
    const found = draftErrors(draft);
    setErrors(found);
    if (Object.keys(found).length) return;
    setSending(true);
    setFailure(null);
    try {
      const { request } = await createRequest({
        ...draft, path: stripPath(fromPath), version: BUILD_ID,
        ...(accountId ? { accountId } : {}), ...(pictures.payload.length ? { screenshots: pictures.payload } : {}),
      });
      setDraft(EMPTY);
      pictures.clear();
      toast.success("Sent. You will be told here, in the bell and by email when we answer.");
      onSent(request);
    } catch (err) {
      setFailure({ message: err.message, requestId: isCode(err, "already-exists") ? err.details?.requestId : null });
    } finally {
      setSending(false);
    }
  };

  return (
    <Section title="Send us a message" description={`Only you and the ${BRAND.name} support team can read it.`}>
      <form onSubmit={submit} className="space-y-4" noValidate aria-label="Send us a message">
        <Field label="Topic" error={errors.topic}>
          <NativeSelect value={draft.topic} onChange={(e) => set({ topic: e.target.value })}>
            {TOPICS.map((t) => <option key={t} value={t}>{topicLabel(t)}</option>)}
          </NativeSelect>
        </Field>
        <Field label="Subject" required error={errors.subject}>
          <Input value={draft.subject} maxLength={LIMITS.subjectMax} onChange={(e) => set({ subject: e.target.value })} placeholder="e.g. Invoice e-mails are not sent" autoComplete="off" />
        </Field>
        <Field label="Message" required error={errors.message} hint="What did you want to do, what happened instead, and since when?">
          <Textarea rows={7} maxLength={LIMITS.messageMax} value={draft.message} onChange={(e) => set({ message: e.target.value })} />
        </Field>
        <ScreenshotPicker state={pictures} disabled={sending} />
        {failure && (
          <FormError>
            {failure.message}{" "}
            {failure.requestId && <button type="button" className="font-medium text-ink underline underline-offset-2" onClick={() => onOpen(failure.requestId)}>Open it</button>}
          </FormError>
        )}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button type="submit" disabled={sending || pictures.preparing}>
            {sending ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Send aria-hidden="true" />} Send Message
          </Button>
          <p className="text-[12px] text-ink-3">The page you came from, the app version and your browser are sent along.</p>
        </div>
      </form>
    </Section>
  );
}
