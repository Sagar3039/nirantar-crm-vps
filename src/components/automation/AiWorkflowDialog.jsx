/**
 * Build with AI (Workflows list) and Change with AI (builder): describe the workflow in plain words, review the steps
 * the AI drafted (and what it couldn't add or find), then create it as a DRAFT / apply it to the draft. Nothing is
 * saved or published until the person confirms, and publishing stays the builder's Publish switch.
 *   mode "create": onUse(draft, prompt) creates the workflow (the caller opens the builder).
 *   mode "change": current = the builder's working copy; onUse(draft, prompt) applies it (one undo step).
 */
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "@/i18n/react";
import { AlertTriangle, Info, Loader2, RotateCcw, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { FormDialog } from "@/components/app/kit";
import { draftWorkflowWithAi } from "@/lib/aiAssistApi";
import { useAiAssistStatus } from "@/components/ai/useAiAssist";
import { useAuth } from "@/lib/AuthContext";
import { useEntitlements } from "@/lib/EntitlementsContext";
import { getScopedUser, isAgencyOwnerHere } from "@/lib/permissions";
import { EXAMPLE_KEYS, MAX_PROMPT_CHARS, currentForAi, issueRows, previewRows } from "./aiWorkflowModel";

const ERROR_KEYS = {
  "ai-disabled": "ai.errors.disabled",
  "ai-not-configured": "ai.errors.notConfigured",
  "payment-required": "ai.errors.wallet",
  "resource-exhausted": "ai.errors.tooFast",
  "permission-denied": "ai.errors.permission",
  "plan-required": "ai.errors.plan",
  refused: "ai.errors.refused",
};

function DetailValue({ row, t }) {
  if (row.valueKey) return <span className={cn(row.warn && "font-medium text-amber-300")}>{t(row.valueKey, { count: row.count })}</span>;
  return <span className="break-words">{row.value || "—"}</span>;
}

function Preview({ rows, t }) {
  return (
    <ol className="space-y-1.5" aria-label={t("ai.preview.label")}>
      {rows.map((r, i) => (
        <li key={r.id || i} style={{ marginLeft: `${r.depth * 16}px` }} className={cn("rounded-lg border px-3 py-2", r.kind === "trigger" ? "border-primary/30 bg-primary/5" : "border-line bg-surface-1", r.warn && "border-amber-500/30 bg-amber-500/10")}>
          <div className="flex items-baseline gap-2 text-[13px]">
            <span className="shrink-0 text-[11px] font-semibold uppercase tracking-wide text-ink-3">{r.kind === "trigger" ? t("ai.preview.when") : r.kind === "else" ? "" : `${rows.slice(0, i + 1).filter((x) => x.kind !== "trigger" && x.kind !== "else").length}.`}</span>
            <span className="font-medium text-ink">{t(r.titleKey, { ...(r.titleValues || {}), defaultValue: r.fallback || "" })}</span>
          </div>
          {r.details.length > 0 && (
            <dl className="mt-1 grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5 text-[12.5px] text-ink-2">
              {r.details.map((dRow, j) => (
                <div key={j} className="contents">
                  <dt className="text-ink-3">{t(dRow.label)}</dt>
                  <dd className="min-w-0"><DetailValue row={dRow} t={t} /></dd>
                </div>
              ))}
            </dl>
          )}
        </li>
      ))}
    </ol>
  );
}

export default function AiWorkflowDialog({ open, onOpenChange, accountId, mode = "create", current = null, lookups = {}, onUse }) {
  const { t } = useTranslation("automation");
  const ai = useAiAssistStatus(accountId);
  const { user } = useAuth();
  const { accountHasModule, source } = useEntitlements();
  const [prompt, setPrompt] = useState("");
  const [phase, setPhase] = useState("describe"); // describe | loading | review | error
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const run = useRef(0);
  const box = useRef(null);

  useEffect(() => {
    if (!open) { run.current += 1; return; }
    setPhase("describe"); setResult(null); setError(null); setSaving(false);
  }, [open]);

  const generate = async () => {
    const text = prompt.trim();
    if (!text || text.length > MAX_PROMPT_CHARS) return;
    const id = ++run.current;
    setPhase("loading"); setError(null);
    try {
      const out = await draftWorkflowWithAi(accountId, { prompt: text, current: mode === "change" ? currentForAi(current) : null });
      if (id !== run.current) return;
      setResult(out); setPhase("review");
    } catch (err) {
      if (id !== run.current) return;
      setError({ key: ERROR_KEYS[err?.code] || null, message: err?.message || "" }); setPhase("error");
    }
  };

  const confirm = async () => {
    if (!result?.workflow) return;
    setSaving(true);
    try {
      await onUse?.(result.workflow, prompt.trim());
    } finally {
      setSaving(false);
    }
  };

  const rows = result ? previewRows(result.workflow, lookups) : [];
  const notices = result ? issueRows(result.issues) : [];
  const reason = ai.flag && !ai.available && ai.status ? ai.reason : null;
  // The plan has no AI: the agency's own owner hears what they can do about it (the server's text says "ask your owner").
  const ownerCanAdd = !accountHasModule("ai_agents") && isAgencyOwnerHere(getScopedUser(user, accountId));
  const unavailable = reason && (ownerCanAdd ? t(source === "saas" ? "ai.ownerSaasPlan" : "ai.ownerPlan") : t("ai.unavailable", { reason }));
  const tooLong = prompt.length > MAX_PROMPT_CHARS;
  const reviewing = phase === "review";

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title={mode === "change" ? t("ai.titleChange") : t("ai.titleCreate")}
      description={mode === "change" ? t("ai.descriptionChange") : t("ai.descriptionCreate")}
      submitText={reviewing ? (mode === "change" ? t("ai.apply") : t("ai.create")) : t("ai.generate")}
      submitting={saving || phase === "loading"}
      submitDisabled={reviewing ? !result?.workflow : !prompt.trim() || tooLong || Boolean(unavailable) || phase === "loading"}
      cancelText={t("ai.cancel")}
      onSubmit={reviewing ? confirm : generate}
    >
      {(phase === "describe" || phase === "error") && (
        <div className="space-y-3">
          {unavailable && (
            <div role="status" className="flex items-start gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12.5px] text-ink-2">
              <Info aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-ink-3" /> <span>{unavailable}</span>
            </div>
          )}
          <label htmlFor="ai-workflow-prompt" className="block text-[12.5px] font-medium text-ink">{mode === "change" ? t("ai.promptLabelChange") : t("ai.promptLabel")}</label>
          <textarea
            id="ai-workflow-prompt"
            ref={box}
            rows={5}
            autoFocus
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); generate(); } }}
            placeholder={mode === "change" ? t("ai.placeholderChange") : t("ai.placeholder")}
            aria-describedby="ai-workflow-count"
            aria-invalid={tooLong || undefined}
            className="block w-full resize-y rounded-lg border border-line-2 bg-surface-1 px-3 py-2 text-[13.5px] text-ink placeholder:text-ink-4 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("ai.examplesLabel")}>
              {mode === "create" && EXAMPLE_KEYS.map((k) => (
                <button key={k} type="button" onClick={() => { setPrompt(t(`ai.examples.${k}`)); box.current?.focus(); }} className="rounded-full border border-line-2 bg-surface-1 px-2.5 py-1 text-[12px] text-ink-2 transition-colors hover:border-primary/40 hover:bg-primary/5 hover:text-ink">
                  {t(`ai.exampleChips.${k}`)}
                </button>
              ))}
            </div>
            <span id="ai-workflow-count" className={cn("text-[11.5px] tabular-nums text-ink-3", tooLong && "font-medium text-red-600")}>{t("ai.count", { used: prompt.length, max: MAX_PROMPT_CHARS })}</span>
          </div>
          <p className="text-[12px] text-ink-3">{t("ai.privacy")}</p>
          {phase === "error" && error && (
            <div role="alert" className="flex flex-wrap items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[12.5px] text-red-300">
              <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="min-w-0 flex-1">{error.key ? t(error.key) : error.message || t("ai.errors.generic")}</span>
              <Button type="button" size="sm" variant="outline" className="h-7" onClick={generate}>{t("ai.tryAgain")}</Button>
            </div>
          )}
        </div>
      )}
      {phase === "loading" && (
        <div role="status" aria-live="polite" className="flex flex-col items-center justify-center gap-3 py-12 text-[13px] text-ink-2">
          <Loader2 aria-hidden="true" className="h-6 w-6 animate-spin text-primary" />
          {mode === "change" ? t("ai.loadingChange") : t("ai.loading")}
        </div>
      )}
      {reviewing && result && (
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-[13px] text-ink">
            <Sparkles aria-hidden="true" className="h-4 w-4 text-primary" />
            <span className="font-semibold">{result.workflow.name}</span>
            <span className="rounded-full border border-line-2 bg-surface-2 px-2 py-0.5 text-[11px] font-medium text-ink-2">{t("ai.draftBadge")}</span>
          </div>
          {notices.length > 0 && (
            <ul className="space-y-1" aria-label={t("ai.noticesLabel")}>
              {notices.map((n, i) => (
                <li key={i} className={cn("flex items-start gap-2 rounded-lg px-3 py-1.5 text-[12.5px]", n.tone === "warn" ? "border border-amber-500/30 bg-amber-500/10 text-amber-300" : "bg-surface-2 text-ink-2")}>
                  {n.tone === "warn" ? <AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <Info aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
                  <span>{t(n.key, { ...n.values, kind: n.kindKey ? t(n.kindKey) : n.values.kind })}</span>
                </li>
              ))}
            </ul>
          )}
          <Preview rows={rows} t={t} />
          <p className="text-[12px] text-ink-3">{mode === "change" ? t("ai.reviewHintChange") : t("ai.reviewHint")}</p>
          <div className="flex flex-wrap gap-1">
            <Button type="button" variant="ghost" size="sm" onClick={() => setPhase("describe")}>{t("ai.editDescription")}</Button>
            <Button type="button" variant="ghost" size="sm" onClick={generate}><RotateCcw aria-hidden="true" className="!size-3.5" /> {t("ai.tryAgain")}</Button>
          </div>
        </div>
      )}
    </FormDialog>
  );
}
