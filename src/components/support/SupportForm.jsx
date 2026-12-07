import { BRAND } from "@/lib/brand";
import { useEffect, useState } from "react";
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
import { createRequest, getEntitlement, kb } from "@/lib/supportApi";
import { newSessionId } from "@/lib/helpCenterModel";
import { TIER_LABELS } from "@/lib/supportDeskModel";
import UpgradePrompt from "./desk/UpgradePrompt";
import { FormError } from "./parts";
import { ScreenshotPicker, useScreenshots } from "./Screenshots";
import ArticleSuggestions from "./kb/ArticleSuggestions";
import ArticleDialog from "./kb/ArticleDialog";

const EMPTY = { topic: "question", subject: "", message: "", severity: "" };
/** What the customer picks; the team confirms the severity at triage. */
const URGENCY = [
  ["", "Let the support team decide"], ["P1", "Critical: the CRM is down or data is lost"], ["P2", "High: a main feature is broken, no workaround"],
  ["P3", "Medium: something works badly, there is a workaround"], ["P4", "Low: a question or a small issue"],
];

/** "Send us a message". fromPath: the page the person came from (its ids never leave the browser). onSent(request). */
export default function SupportForm({ accountId = "", fromPath = "", onSent, onOpen }) {
  const [draft, setDraft] = useState(EMPTY);
  const [errors, setErrors] = useState({});
  const [failure, setFailure] = useState(null);
  const [sending, setSending] = useState(false);
  const pictures = useScreenshots();
  // Deflection (docs/vps/HELP_CENTER.md): one id per visit of the form; matching articles show while the subject is typed.
  const [session, setSession] = useState(newSessionId);
  const [reading, setReading] = useState(null);
  // The plan's support (Free: the upgrade prompt instead of the form). Unknown (an old server, an error): the form.
  const [entitlement, setEntitlement] = useState(null);
  useEffect(() => {
    let live = true;
    getEntitlement(accountId || undefined).then((r) => { if (live) setEntitlement(r?.entitlement || null); }, () => {});
    return () => { live = false; };
  }, [accountId]);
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
      const { severity, ...rest } = draft;
      const { request } = await createRequest({
        ...rest, ...(severity ? { severity } : {}), path: stripPath(fromPath), version: BUILD_ID,
        ...(accountId ? { accountId } : {}), ...(pictures.payload.length ? { screenshots: pictures.payload } : {}), kbSession: session,
      });
      setDraft(EMPTY);
      setSession(newSessionId());
      pictures.clear();
      toast.success("Sent. You will be told here, in the bell and by email when we answer.");
      onSent(request);
    } catch (err) {
      if (err.details?.upgrade) setEntitlement((e) => ({ ...(e || {}), tier: err.details.tier || "free", capabilities: { ...(e?.capabilities || {}), open_case: false } }));
      else setFailure({ message: err.message, requestId: isCode(err, "already-exists") ? err.details?.requestId : null });
    } finally {
      setSending(false);
    }
  };

  if (entitlement?.capabilities && entitlement.capabilities.open_case === false) return <UpgradePrompt entitlement={entitlement} />;
  const plan = entitlement?.capabilities?.sla && !entitlement.staff
    ? `${TIER_LABELS[entitlement.tier] || entitlement.tier} support${entitlement.chat_hours ? `: ${entitlement.chat_hours === "24x7" ? "24x7" : entitlement.chat_hours}` : ""}. We reply within your plan's response times.${entitlement.status === "grace" ? ` Your payment is overdue: support continues${entitlement.grace_until ? ` until ${new Date(entitlement.grace_until).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}` : " during the grace period"}, then new cases pause until it is paid.` : ""}`
    : "";
  return (
    <Section title="Send us a message" description={`Only you and the ${BRAND.name} support team can read it.`}>
      <form onSubmit={submit} className="space-y-4" noValidate aria-label="Send us a message">
        <Field label="Topic" error={errors.topic}>
          <NativeSelect value={draft.topic} onChange={(e) => set({ topic: e.target.value })}>
            {TOPICS.map((t) => <option key={t} value={t}>{topicLabel(t)}</option>)}
          </NativeSelect>
        </Field>
        <Field label="How much does it block you?">
          <NativeSelect value={draft.severity} onChange={(e) => set({ severity: e.target.value })}>
            {URGENCY.map(([v, l]) => <option key={v || "none"} value={v}>{l}</option>)}
          </NativeSelect>
        </Field>
        <Field label="Subject" required error={errors.subject}>
          <Input value={draft.subject} maxLength={LIMITS.subjectMax} onChange={(e) => set({ subject: e.target.value })} placeholder="e.g. Invoice e-mails are not sent" autoComplete="off" />
        </Field>
        <ArticleSuggestions subject={draft.subject} session={session} accountId={accountId} onOpen={(a) => setReading(a.id)} />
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
          {plan && <p className="w-full text-[12px] text-ink-3" data-testid="support-plan">{plan}</p>}
        </div>
      </form>
      <ArticleDialog
        articleId={reading}
        accountId={accountId}
        session={session}
        onClose={() => setReading(null)}
        onSolved={() => {
          kb.deflect(session, { solved: true }).catch(() => {});
          setReading(null);
          toast.success("Glad that helped. You don't need to send the form.");
        }}
      />
    </Section>
  );
}
