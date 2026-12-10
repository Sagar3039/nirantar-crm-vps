import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Plus, Sparkles, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field, FormDialog, NativeSelect, Segmented } from "@/components/app/kit";
import BulkScheduleFields from "@/components/bulk/BulkScheduleFields";
import { ConsentCheckbox, MessageToolbar } from "@/components/bulk/BulkDialogParts";
import { loadAiAgents } from "@/lib/appsLists";
import { listSmartLists } from "@/lib/smartListsApi";
import { pgAccountTags, pgRequest } from "@/lib/contactsApi";
import { useSubAccountTimeZone } from "@/lib/bulkActions";
import { validateScheduleForm } from "@/lib/bulkScheduleModel";
import { skipSummary } from "@/lib/bulkMessagingModel";
import { defaultSenderOf, senderLabel, senderOptions } from "@/lib/senderNumbers";
import { campaignBody, MAX_FOLLOWUPS, newForm, stepProblem } from "@/lib/aiCampaignModel";
import { estimateCampaign, previewCampaign, saveCampaign, startCampaign } from "@/lib/aiCampaignsApi";
import { useTranslation } from "@/i18n/react";
import { formatCurrency, formatNumber } from "@/i18n/format";

const STEPS = ["who", "messages", "rules", "review"];
const money = (micros, currency) => formatCurrency((micros || 0) / 1e6, currency || "USD");

/** One message: fixed text (with the bulk SMS merge fields) or written by the agent for each contact. */
function MessageEditor({ id, label, value, onChange, accountId }) {
  const { t } = useTranslation("ai");
  const ref = useRef(null);
  const set = (message) => onChange({ ...value, message });
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label htmlFor={id} className="text-[12.5px] font-medium text-ink-2">{label}</label>
        <Segmented
          aria-label={t("campaigns.wizard.message_mode", { message: label })}
          value={value.mode}
          onChange={(mode) => onChange({ ...value, mode })}
          items={[{ key: "fixed", label: t("campaigns.wizard.mode_fixed") }, { key: "ai", label: t("campaigns.wizard.mode_ai") }]}
        />
      </div>
      {value.mode === "ai" ? (
        <Textarea id={id} rows={3} maxLength={1600} value={value.message} onChange={(e) => set(e.target.value)} placeholder={t("campaigns.wizard.ai_placeholder")} />
      ) : (
        <div className="overflow-hidden rounded-lg border border-line-2 bg-surface-1 focus-within:border-primary/70 focus-within:ring-2 focus-within:ring-primary/25">
          <textarea
            id={id} ref={ref} rows={3} maxLength={1600} value={value.message} onChange={(e) => set(e.target.value)} placeholder={t("campaigns.wizard.fixed_placeholder", { field: "{{contact.first_name}}" })}
            className="block w-full resize-y bg-transparent px-3 py-2.5 text-[13.5px] text-ink placeholder:text-ink-4 focus-visible:outline-none"
          />
          <MessageToolbar targetRef={ref} value={value.message} onChange={set} accountId={accountId} allowMedia={false} />
        </div>
      )}
    </div>
  );
}

/**
 * "Start AI campaign": an AI agent texts a set of contacts and answers their replies. Four steps; nothing is sent
 * before "Start campaign" on the last one.
 *   selection: the Contacts list's ticked contacts ({ contactIds, spec, total }); campaign: a draft to continue.
 */
export default function AiCampaignWizard({ open, onOpenChange, accountId, selection = null, campaign = null, onStarted, onSaved }) {
  const { t } = useTranslation("ai");
  const tz = useSubAccountTimeZone(open ? accountId : null);
  const [step, setStep] = useState(0);
  const [f, setForm] = useState(() => newForm({ selection, campaign }));
  const [draftId, setDraftId] = useState(null);
  const [agents, setAgents] = useState([]);
  const [lists, setLists] = useState([]);
  const [tags, setTags] = useState([]);
  const [numbers, setNumbers] = useState([]);
  const [tag, setTag] = useState("");
  const [tried, setTried] = useState(false);
  const [estimate, setEstimate] = useState(null);
  const [samples, setSamples] = useState(null);
  const [previewing, setPreviewing] = useState(false);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState("");
  const set = (patch) => setForm((x) => ({ ...x, ...patch }));

  useEffect(() => {
    if (!open) return undefined;
    setStep(0); setForm(newForm({ selection, campaign })); setDraftId(campaign?.id || null); setTried(false); setConsent(false); setBusy("");
    let alive = true;
    const into = (fn) => (v) => { if (alive) fn(v); };
    loadAiAgents(accountId).then(into((rows) => {
      const usable = rows.filter((a) => a.status === "active" && (a.channels || []).includes("sms"));
      setAgents(usable);
      if (usable.length === 1) setForm((x) => ({ ...x, agentId: x.agentId || usable[0].id }));
    })).catch(() => {});
    listSmartLists(accountId).then(into(setLists)).catch(() => {});
    pgAccountTags(accountId).then(into((rows) => setTags(rows.map((r) => (typeof r === "string" ? r : r.name || r.tag || "")).filter(Boolean)))).catch(() => {});
    pgRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}/phone/numbers`).then(into((d) => {
      const options = senderOptions(d);
      setNumbers(options);
      setForm((x) => ({ ...x, fromNumber: x.fromNumber || defaultSenderOf(d, options) }));
    })).catch(() => {});
    return () => { alive = false; };
  }, [open, accountId]);

  const scheduleErrors = useMemo(() => validateScheduleForm(f.schedule, { tz }), [f.schedule, tz]);
  const problem = stepProblem(step, f);
  const problemText = problem ? t(`campaigns.problems.${problem}`) : step === 2 ? scheduleErrors[0] || "" : "";
  const body = () => campaignBody(f, { selection, tz });

  // the review step: who gets it, what is missing and what it costs
  useEffect(() => {
    if (!open || step !== 3) return undefined;
    let alive = true;
    setEstimate(null); setSamples(null);
    estimateCampaign(accountId, body()).then((r) => { if (alive) setEstimate(r); }).catch((err) => { if (alive) setEstimate({ error: err.message }); });
    return () => { alive = false; };
  }, [open, step, accountId]);

  const preview = async () => {
    setPreviewing(true);
    try {
      setSamples(await previewCampaign(accountId, body()));
    } catch (err) {
      toast.error(err.message);
    } finally {
      setPreviewing(false);
    }
  };

  const save = async () => {
    const saved = await saveCampaign(accountId, body(), draftId);
    setDraftId(saved.id);
    return saved;
  };
  const run = async (what, fn) => {
    setBusy(what);
    try {
      await fn();
      onOpenChange(false);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy("");
    }
  };
  const saveDraft = () => run("save", async () => { const c = await save(); toast.success(t("campaigns.toast.saved")); onSaved?.(c); });
  const start = () => run("start", async () => { const c = await startCampaign(accountId, (await save()).id); toast.success(t("campaigns.toast.started")); onStarted?.(c); });

  const next = () => {
    if (step === 3) return start();
    if (problemText) return setTried(true);
    setTried(false);
    return setStep(step + 1);
  };

  const sources = [
    ...(selection ? [["selected", t("campaigns.wizard.source_selected", { count: selection.total, n: formatNumber(selection.total) })]] : []),
    ...(f.saved ? [["saved", t("campaigns.wizard.source_saved")]] : []),
    ["list", t("campaigns.wizard.source_list")], ["tags", t("campaigns.wizard.source_tags")],
  ];
  const addTag = () => { if (tag.trim() && !f.tags.includes(tag.trim())) set({ tags: [...f.tags, tag.trim()] }); setTag(""); };
  const followup = (i, patch) => set({ followups: f.followups.map((x, k) => (k === i ? { ...x, ...patch } : x)) });
  const cost = estimate?.cost;
  const canStart = consent && estimate && !estimate.error && !estimate.problem && estimate.eligible > 0 && !scheduleErrors.length;

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title={t("campaigns.wizard.title")}
      description={t("campaigns.wizard.step", { n: step + 1, total: STEPS.length, name: t(`campaigns.wizard.steps.${STEPS[step]}`) })}
      onSubmit={next}
      submitText={step === 3 ? t("campaigns.wizard.start") : t("common:actions.next")}
      submitting={busy === "start"}
      submitDisabled={Boolean(busy) || (step === 3 && !canStart)}
      footerStart={(
        <>
          {step > 0 ? <Button type="button" variant="ghost" onClick={() => setStep(step - 1)}>{t("common:actions.back")}</Button> : null}
          {step === 3 ? <Button type="button" variant="ghost" disabled={Boolean(busy)} onClick={saveDraft}>{t("campaigns.wizard.save_draft")}</Button> : null}
        </>
      )}
    >
      <div className="space-y-4">
        {step === 0 ? (
          <>
            <Field label={t("campaigns.wizard.name")} required><Input value={f.name} maxLength={120} autoComplete="off" onChange={(e) => set({ name: e.target.value })} /></Field>
            <Field label={t("campaigns.wizard.agent")} required hint={agents.length ? t("campaigns.wizard.agent_hint") : t("campaigns.wizard.no_agents")}>
              <NativeSelect value={f.agentId} onChange={(e) => set({ agentId: e.target.value })}>
                <option value="">{t("campaigns.wizard.choose")}</option>
                {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </NativeSelect>
            </Field>
            <fieldset className="space-y-2">
              <legend className="mb-1.5 text-[12.5px] font-medium text-ink-2">{t("campaigns.wizard.audience")}</legend>
              {sources.map(([key, label]) => (
                <label key={key} className="flex items-center gap-2.5 text-[13px] text-ink-2">
                  <input type="radio" name="ai-campaign-source" value={key} checked={f.source === key} onChange={() => set({ source: key })} className="h-4 w-4 accent-[hsl(var(--primary))]" />
                  {label}
                </label>
              ))}
            </fieldset>
            {f.source === "list" ? (
              <Field label={t("campaigns.wizard.source_list")}>
                <NativeSelect value={f.listId} onChange={(e) => set({ listId: e.target.value })}>
                  <option value="">{t("campaigns.wizard.choose")}</option>
                  {lists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                </NativeSelect>
              </Field>
            ) : null}
            {f.source === "tags" ? (
              <div className="space-y-2">
                <div className="flex items-end gap-2">
                  <Field label={t("campaigns.wizard.tag")} className="flex-1">
                    <Input list="ai-campaign-tags" value={tag} autoComplete="off" onChange={(e) => setTag(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addTag(); } }} />
                  </Field>
                  <Button type="button" variant="outline" onClick={addTag}>{t("common:actions.add")}</Button>
                </div>
                <p className="text-[12px] text-ink-3">{t("campaigns.wizard.tags_hint")}</p>
                <ul className="flex flex-wrap gap-1.5">
                  {f.tags.map((x) => (
                    <li key={x} className="inline-flex items-center gap-1 rounded-full border border-line-2 bg-surface-3 py-0.5 pl-2.5 pr-1 text-[12px] text-ink-2">
                      {x}
                      <button type="button" aria-label={t("campaigns.wizard.remove_tag", { tag: x })} className="grid h-5 w-5 place-items-center rounded-full hover:bg-surface-4" onClick={() => set({ tags: f.tags.filter((y) => y !== x) })}><Trash2 aria-hidden="true" className="h-3 w-3" /></button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </>
        ) : null}

        {step === 1 ? (
          <>
            <Field label={t("campaigns.wizard.purpose")} hint={t("campaigns.wizard.purpose_hint")}>
              <Textarea rows={3} maxLength={2000} value={f.instructions} onChange={(e) => set({ instructions: e.target.value })} placeholder={t("campaigns.wizard.purpose_placeholder")} />
            </Field>
            <MessageEditor id="ai-campaign-opening" label={t("campaigns.wizard.opening")} value={f.opening} onChange={(opening) => set({ opening })} accountId={accountId} />
            <div className="space-y-4 border-t border-line pt-4">
              <div>
                <p className="text-[13.5px] font-medium text-ink">{t("campaigns.wizard.followups")}</p>
                <p className="text-[12px] text-ink-3">{t("campaigns.wizard.followups_hint")}</p>
              </div>
              {f.followups.map((x, i) => (
                <div key={i} className="space-y-2 rounded-lg border border-line p-3">
                  <div className="flex items-end justify-between gap-2">
                    <Field label={t("campaigns.wizard.followup_wait")} className="w-56"><Input type="number" min={1} max={720} value={x.after_hours} onChange={(e) => followup(i, { after_hours: e.target.value })} /></Field>
                    <Button type="button" variant="ghost" size="icon" aria-label={t("campaigns.wizard.remove_followup", { n: i + 1 })} onClick={() => set({ followups: f.followups.filter((_, k) => k !== i) })}><Trash2 aria-hidden="true" /></Button>
                  </div>
                  <MessageEditor id={`ai-campaign-followup-${i}`} label={t("campaigns.wizard.followup", { n: i + 1 })} value={x} onChange={(v) => followup(i, v)} accountId={accountId} />
                </div>
              ))}
              {f.followups.length < MAX_FOLLOWUPS ? (
                <Button type="button" variant="outline" size="sm" onClick={() => set({ followups: [...f.followups, { mode: f.opening.mode, message: "", after_hours: "24" }] })}><Plus aria-hidden="true" />{t("campaigns.wizard.add_followup")}</Button>
              ) : null}
            </div>
          </>
        ) : null}

        {step === 2 ? (
          <>
            {numbers.length ? (
              <Field label={t("campaigns.wizard.from")}>
                <NativeSelect value={f.fromNumber} onChange={(e) => set({ fromNumber: e.target.value })}>
                  {numbers.map((n) => <option key={n.phone_number} value={n.phone_number}>{senderLabel(n)}</option>)}
                </NativeSelect>
              </Field>
            ) : null}
            <BulkScheduleFields value={f.schedule} onChange={(schedule) => set({ schedule })} timeZone={tz} recipientCount={f.source === "selected" ? selection?.total || 0 : 0} idPrefix="ai-campaign" />
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t("campaigns.wizard.window_start")} hint={t("campaigns.wizard.window_hint")}><Input type="time" value={f.windowStart} onChange={(e) => set({ windowStart: e.target.value })} /></Field>
              <Field label={t("campaigns.wizard.window_end")}><Input type="time" value={f.windowEnd} onChange={(e) => set({ windowEnd: e.target.value })} /></Field>
              <Field label={t("campaigns.wizard.goal")} hint={t("campaigns.wizard.goal_hint")}>
                <NativeSelect value={f.goal.type} onChange={(e) => set({ goal: { ...f.goal, type: e.target.value } })}>
                  {["none", "appointment", "tag"].map((g) => <option key={g} value={g}>{t(`campaigns.goals.${g}`)}</option>)}
                </NativeSelect>
              </Field>
              {f.goal.type === "tag" ? <Field label={t("campaigns.wizard.goal_tag")}><Input value={f.goal.tag || ""} maxLength={100} list="ai-campaign-tags" onChange={(e) => set({ goal: { ...f.goal, tag: e.target.value } })} /></Field> : null}
              <Field label={t("campaigns.wizard.max_messages")}><Input type="number" min={1} max={50} value={f.maxMessages} onChange={(e) => set({ maxMessages: e.target.value })} /></Field>
              <Field label={t("campaigns.wizard.idle")}><Input type="number" min={1} max={720} value={f.idleHours} onChange={(e) => set({ idleHours: e.target.value })} /></Field>
              <Field label={t("campaigns.wizard.ai_cap")} hint={t("campaigns.wizard.ai_cap_hint")}><Input type="number" min={1} max={100000} value={f.aiCap} onChange={(e) => set({ aiCap: e.target.value })} /></Field>
            </div>
            <p className="text-[12px] text-ink-3">{t("campaigns.wizard.always_stops")}</p>
          </>
        ) : null}
        <datalist id="ai-campaign-tags">{tags.map((x) => <option key={x} value={x} />)}</datalist>

        {step === 3 ? (
          <>
            {!estimate ? <p className="flex items-center gap-2 text-[13px] text-ink-3" role="status"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />{t("campaigns.review.checking")}</p> : null}
            {estimate?.error || estimate?.problem ? <p role="alert" className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[13px] text-red-300">{estimate.error || estimate.problem}</p> : null}
            {cost ? (
              <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5 rounded-lg border border-line p-3 text-[13px] text-ink-2">
                <dt>{t("campaigns.review.contacts")}</dt><dd className="text-right tabular-nums">{formatNumber(estimate.eligible)}</dd>
                {estimate.skipped ? <><dt className="text-amber-300">{t("campaigns.review.skipped", { reasons: skipSummary(estimate.skippedBy) })}</dt><dd className="text-right tabular-nums">{formatNumber(estimate.skipped)}</dd></> : null}
                <dt>{t("campaigns.review.sms", { count: cost.segments, n: formatNumber(cost.segments) })}</dt><dd className="text-right tabular-nums">{cost.sms_billed ? money(cost.sms_micros, cost.currency) : t("campaigns.review.own_provider")}</dd>
                <dt>{t("campaigns.review.ai", { price: money(cost.ai_message_micros, cost.currency), cap: formatNumber(Number(f.aiCap)) })}</dt><dd className="text-right tabular-nums">{money(cost.ai_cap_micros, cost.currency)}</dd>
                <dt className="font-medium text-ink">{t("campaigns.review.most")}</dt><dd className="text-right font-medium tabular-nums text-ink">{money(cost.max_micros, cost.currency)}</dd>
              </dl>
            ) : null}
            {cost ? <p className="text-[12px] text-ink-3">{t("campaigns.review.note")}</p> : null}
            <div className="space-y-2">
              <Button type="button" variant="outline" size="sm" disabled={previewing} onClick={preview}>
                {previewing ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Sparkles aria-hidden="true" />}{t("campaigns.review.preview")}
              </Button>
              <ul className="space-y-2" aria-live="polite">
                {(samples || []).map((m) => (
                  <li key={m.contact_id} className="rounded-lg border border-line bg-surface-2 p-3">
                    <p className="text-[12px] text-ink-3">{m.name}</p>
                    <p className={m.error ? "text-[13px] text-red-300" : "whitespace-pre-wrap text-[13px] text-ink"}>{m.error || m.text}</p>
                  </li>
                ))}
              </ul>
            </div>
            <ConsentCheckbox id="ai-campaign-consent" checked={consent} onChange={setConsent} disabled={Boolean(busy)} />
          </>
        ) : null}

        {tried && problemText ? <p role="alert" className="text-[12.5px] text-red-400">{problemText}</p> : null}
      </div>
    </FormDialog>
  );
}
