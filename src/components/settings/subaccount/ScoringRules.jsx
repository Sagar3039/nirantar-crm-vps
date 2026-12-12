import { useEffect, useState } from "react";
import { Target, Plus, Trash2, Loader2, RefreshCw, Eye } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SkeletonTable } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { SingleTagInput } from "@/components/common/TagSuggestInput";
import useAccountTags from "@/hooks/useAccountTags";
import { Section, EmptyState, Field, NativeSelect, FormDialog } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import LockedButton from "@/components/access/LockedButton";
import RequestAccessButton from "@/components/access/RequestAccessButton";
import { toast } from "sonner";
import { loadSubAccount, saveSubAccountFields, recomputeContactScores, errorText } from "./api";
import { useTranslation } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";

const REQUEST_KEY = "settings:manage-scoring";

/** Rule types understood by the agencyContactScore trigger (functions/src/wave/agency.js). Labels: settings:scoring.types.<value>. */
const TYPES = [
  { value: "has_tag", needs: ["tag"] },
  { value: "field_equals", needs: ["field", "value"] },
  { value: "field_present", needs: ["field"] },
  { value: "source_equals", needs: ["value"] },
  { value: "email_present", needs: [] },
  { value: "phone_present", needs: [] },
];
const TYPE = Object.fromEntries(TYPES.map((ty) => [ty.value, ty]));

function describe(rule, t) {
  switch (rule.type) {
    case "has_tag": return t("scoring.describe.has_tag", { tag: rule.tag });
    case "field_equals": return t("scoring.describe.field_equals", { field: rule.field, value: rule.value });
    case "field_present": return t("scoring.describe.field_present", { field: rule.field });
    case "source_equals": return t("scoring.describe.source_equals", { value: rule.value });
    case "email_present": return t("scoring.describe.email_present");
    case "phone_present": return t("scoring.describe.phone_present");
    default: return rule.type;
  }
}

const newRule = () => ({ id: `r_${Date.now().toString(36)}`, type: "has_tag", tag: "", field: "", value: "", points: 10 });

/**
 * Contact scoring: SubAccount.scoring_rules = [{ id, type, tag?, field?, value?, points }].
 * A Firestore trigger adds up the points of every matching rule into Contact.score on each contact write;
 * "Recompute Scores" re-scores existing contacts after the rules change.
 * Admins only (`canEdit`): everyone else sees the rules read-only, with "Add Rule" locked and a "Request edit access" note.
 */
export default function ScoringRules({ accountId, canEdit }) {
  const { t } = useTranslation("settings");
  const { tags: knownTags } = useAccountTags(accountId);
  const [rules, setRules] = useState([]);
  const [loading, setLoading] = useState(true);
  const [dialog, setDialog] = useState(null);
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [recomputing, setRecomputing] = useState(false);

  useEffect(() => {
    let cancelled = false;
    loadSubAccount(accountId)
      .then((acc) => { if (!cancelled) setRules(Array.isArray(acc?.scoring_rules) ? acc.scoring_rules : []); })
      .catch((err) => toast.error(errorText(err, t("scoring.load_failed"))))
      .finally(() => !cancelled && setLoading(false));
    return () => { cancelled = true; };
  }, [accountId]);

  const persist = async (next, message) => {
    setSaving(true);
    try {
      await saveSubAccountFields(accountId, { scoring_rules: next });
      setRules(next);
      toast.success(message);
      return true;
    } catch (err) {
      toast.error(errorText(err, t("scoring.save_failed")));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const submit = async () => {
    const r = dialog;
    const errs = {};
    for (const k of TYPE[r.type].needs) if (!String(r[k] || "").trim()) errs[k] = t("scoring.required");
    const points = Number(r.points);
    if (!Number.isFinite(points) || points === 0 || Math.abs(points) > 1000) errs.points = t("scoring.points_invalid");
    setErrors(errs);
    if (Object.keys(errs).length) return;
    const clean = { id: r.id, type: r.type, points: Math.round(points) };
    for (const k of TYPE[r.type].needs) clean[k] = String(r[k]).trim();
    const exists = rules.some((x) => x.id === r.id);
    const next = exists ? rules.map((x) => (x.id === r.id ? clean : x)) : [...rules, clean];
    if (await persist(next, exists ? t("scoring.updated") : t("scoring.added"))) setDialog(null);
  };

  const remove = async (rule) => {
    const ok = await confirmAction({ title: t("scoring.delete_title"), description: t("scoring.delete_body", { rule: describe(rule, t) }), confirmText: t("scoring.delete"), tone: "danger" });
    if (ok) persist(rules.filter((x) => x.id !== rule.id), t("scoring.deleted"));
  };

  const recompute = async () => {
    setRecomputing(true);
    try {
      const res = await recomputeContactScores(accountId);
      if (res?.queued) toast.success(t("scoring.recompute_queued", { count: Number(res.total ?? 0), n: formatNumber(Number(res.total ?? 0)) }));
      else toast.success(t("scoring.recompute_done", { count: Number(res?.updated ?? res?.processed ?? 0), n: formatNumber(Number(res?.updated ?? res?.processed ?? 0)) }));
    } catch (err) {
      toast.error(errorText(err, t("scoring.recompute_failed")));
    } finally {
      setRecomputing(false);
    }
  };

  if (loading) return <Section flush title={t("scoring.title")}><SkeletonTable rows={4} cols={2} header={false} label={t("common:status.loading")} /></Section>;

  const maxScore = rules.reduce((s, r) => s + Math.max(0, Number(r.points) || 0), 0);
  const lockProps = { accountId, requestKey: REQUEST_KEY, help: t("scoring.admin_only") };

  return (
    <>
      {!canEdit && (
        <div role="note" className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12.5px] text-ink-2">
          <Eye aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-3" />
          <span className="min-w-0 flex-1">{t("scoring.view_only")}</span>
          <RequestAccessButton variant="outline" size="sm" className="h-7 shrink-0 px-2" accountId={accountId} requestKey={REQUEST_KEY} label={t("scoring.edit_label")}>
            {t("scoring.request_edit_access")}
          </RequestAccessButton>
        </div>
      )}
      <Section
        flush
        title={t("scoring.title")}
        description={rules.length ? t("scoring.description_max", { max: maxScore }) : t("scoring.description_empty")}
        actions={canEdit ? (
          <div className="flex gap-2">
            {rules.length > 0 && (
              <Button variant="outline" size="sm" onClick={recompute} disabled={recomputing}>
                {recomputing ? <Loader2 aria-hidden="true" className="animate-spin" /> : <RefreshCw aria-hidden="true" />}
                {recomputing ? t("scoring.recomputing") : t("scoring.recompute")}
              </Button>
            )}
            <Button size="sm" onClick={() => { setErrors({}); setDialog(newRule()); }}><Plus aria-hidden="true" />{t("scoring.add")}</Button>
          </div>
        ) : (
          <LockedButton variant="default" size="sm" icon={Plus} label={t("scoring.edit_label")} {...lockProps}>{t("scoring.add")}</LockedButton>
        )}
      >
        {rules.length === 0 ? (
          <EmptyState
            icon={Target}
            title={t("scoring.empty_title")}
            body={t("scoring.empty_body")}
            action={canEdit
              ? <Button size="sm" onClick={() => { setErrors({}); setDialog(newRule()); }}>{t("scoring.add")}</Button>
              : <LockedButton variant="default" size="sm" label={t("scoring.edit_label")} {...lockProps}>{t("scoring.add")}</LockedButton>}
          />
        ) : (
          <ul className="divide-y divide-line">
            {rules.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-4 px-5 py-3">
                <p className="min-w-0 truncate text-[13.5px] text-ink">{describe(r, t)}</p>
                <div className="flex shrink-0 items-center gap-2">
                  <span className={`text-[13px] font-semibold tabular-nums ${r.points < 0 ? "text-red-300" : "text-emerald-300"}`}>{r.points > 0 ? `+${r.points}` : r.points}</span>
                  {canEdit && (
                    <>
                      <Button variant="ghost" size="sm" onClick={() => { setErrors({}); setDialog({ ...newRule(), ...r }); }}>{t("common:actions.edit")}</Button>
                      <Button variant="ghost" size="icon" className="h-8 w-8 hover:text-red-300" aria-label={t("scoring.delete_rule_label", { rule: describe(r, t) })} onClick={() => remove(r)} disabled={saving}><Trash2 aria-hidden="true" /></Button>
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <FormDialog
        open={Boolean(dialog)}
        onOpenChange={(o) => { if (!o) setDialog(null); }}
        title={dialog && rules.some((x) => x.id === dialog.id) ? t("scoring.dialog_edit") : t("scoring.dialog_add")}
        onSubmit={submit}
        submitText={t("scoring.save")}
        submitting={saving}
      >
        {dialog && (
          <div className="space-y-4">
            <Field label={t("scoring.when")}>
              <NativeSelect value={dialog.type} onChange={(e) => setDialog((d) => ({ ...d, type: e.target.value }))}>
                {TYPES.map((ty) => <option key={ty.value} value={ty.value}>{t(`scoring.types.${ty.value}`)}</option>)}
              </NativeSelect>
            </Field>
            {TYPE[dialog.type].needs.includes("tag") && (
              <Field label={t("scoring.tag")} required error={errors.tag}>
                <SingleTagInput as={Input} value={dialog.tag} onChange={(tag) => setDialog((d) => ({ ...d, tag }))} tags={knownTags} placeholder="hot-lead" />
              </Field>
            )}
            {TYPE[dialog.type].needs.includes("field") && (
              <Field label={t("scoring.field")} hint={t("scoring.field_hint")} error={errors.field}>
                <Input value={dialog.field} onChange={(e) => setDialog((d) => ({ ...d, field: e.target.value }))} placeholder="company" autoComplete="off" spellCheck={false} className="font-mono" />
              </Field>
            )}
            {TYPE[dialog.type].needs.includes("value") && (
              <Field label={t("scoring.value")} hint={t("scoring.value_hint")} error={errors.value}>
                <Input value={dialog.value} onChange={(e) => setDialog((d) => ({ ...d, value: e.target.value }))} placeholder={dialog.type === "source_equals" ? "Facebook Ads" /* i18n-ignore */ : t("scoring.value")} autoComplete="off" />
              </Field>
            )}
            <Field label={t("scoring.points")} hint={t("scoring.points_hint")} error={errors.points}>
              <Input type="number" inputMode="numeric" step="1" value={dialog.points} onChange={(e) => setDialog((d) => ({ ...d, points: e.target.value }))} />
            </Field>
          </div>
        )}
      </FormDialog>
    </>
  );
}
