import { useEffect, useState } from "react";
import { Target, Plus, Trash2, Loader2, RefreshCw, Eye } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SingleTagInput } from "@/components/common/TagSuggestInput";
import useAccountTags from "@/hooks/useAccountTags";
import { Section, EmptyState, Field, NativeSelect, FormDialog } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import LockedButton from "@/components/access/LockedButton";
import RequestAccessButton from "@/components/access/RequestAccessButton";
import { toast } from "sonner";
import { loadSubAccount, saveSubAccountFields, recomputeContactScores, errorText } from "./api";

const REQUEST_KEY = "settings:manage-scoring";
const ADMIN_ONLY_HELP = "Only account admins can change this.";

/** Rule types understood by the agencyContactScore trigger (functions/src/wave/agency.js). */
const TYPES = [
  { value: "has_tag", label: "Has tag", needs: ["tag"] },
  { value: "field_equals", label: "Field equals value", needs: ["field", "value"] },
  { value: "field_present", label: "Field is filled in", needs: ["field"] },
  { value: "source_equals", label: "Lead source is", needs: ["value"] },
  { value: "email_present", label: "Has an email address", needs: [] },
  { value: "phone_present", label: "Has a phone number", needs: [] },
];
const TYPE = Object.fromEntries(TYPES.map((t) => [t.value, t]));

function describe(rule) {
  switch (rule.type) {
    case "has_tag": return `Has tag "${rule.tag}"`;
    case "field_equals": return `${rule.field} is "${rule.value}"`;
    case "field_present": return `${rule.field} is filled in`;
    case "source_equals": return `Source is "${rule.value}"`;
    case "email_present": return "Has an email address";
    case "phone_present": return "Has a phone number";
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
      .catch((err) => toast.error(errorText(err, "Could not load scoring rules.")))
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
      toast.error(errorText(err, "Could not save scoring rules."));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const submit = async () => {
    const r = dialog;
    const errs = {};
    for (const k of TYPE[r.type].needs) if (!String(r[k] || "").trim()) errs[k] = "Required.";
    const points = Number(r.points);
    if (!Number.isFinite(points) || points === 0 || Math.abs(points) > 1000) errs.points = "Enter a whole number between -1000 and 1000, not 0.";
    setErrors(errs);
    if (Object.keys(errs).length) return;
    const clean = { id: r.id, type: r.type, points: Math.round(points) };
    for (const k of TYPE[r.type].needs) clean[k] = String(r[k]).trim();
    const exists = rules.some((x) => x.id === r.id);
    const next = exists ? rules.map((x) => (x.id === r.id ? clean : x)) : [...rules, clean];
    if (await persist(next, exists ? "Rule updated" : "Rule added")) setDialog(null);
  };

  const remove = async (rule) => {
    const ok = await confirmAction({ title: "Delete this scoring rule?", description: `"${describe(rule)}" will stop adding points. Existing scores change the next time a contact is saved or you recompute.`, confirmText: "Delete Rule", tone: "danger" });
    if (ok) persist(rules.filter((x) => x.id !== rule.id), "Rule deleted");
  };

  const recompute = async () => {
    setRecomputing(true);
    try {
      const res = await recomputeContactScores(accountId);
      if (res?.queued) toast.success(`Recomputing scores for ${Number(res.total ?? 0).toLocaleString()} contacts in the background. Progress shows under Bulk Actions.`);
      else toast.success(`Scores recomputed for ${Number(res?.updated ?? res?.processed ?? 0).toLocaleString()} contacts`);
    } catch (err) {
      toast.error(errorText(err, "Could not recompute scores."));
    } finally {
      setRecomputing(false);
    }
  };

  if (loading) return <Section><p className="text-[13px] text-ink-3">Loading…</p></Section>;

  const maxScore = rules.reduce((s, r) => s + Math.max(0, Number(r.points) || 0), 0);
  const lockProps = { accountId, requestKey: REQUEST_KEY, help: ADMIN_ONLY_HELP };

  return (
    <>
      {!canEdit && (
        <div role="note" className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12.5px] text-ink-2">
          <Eye aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-3" />
          <span className="min-w-0 flex-1">View only. Only account admins can add or change scoring rules.</span>
          <RequestAccessButton variant="outline" size="sm" className="h-7 shrink-0 px-2" accountId={accountId} requestKey={REQUEST_KEY} label="Edit scoring rules">
            Request edit access
          </RequestAccessButton>
        </div>
      )}
      <Section
        flush
        title="Contact Score Rules"
        description={rules.length ? `A contact that matches every positive rule scores ${maxScore}. Scores update whenever a contact is saved.` : "Give points to contacts that match a rule. The total is the contact's score."}
        actions={canEdit ? (
          <div className="flex gap-2">
            {rules.length > 0 && (
              <Button variant="outline" size="sm" onClick={recompute} disabled={recomputing}>
                {recomputing ? <Loader2 aria-hidden="true" className="animate-spin" /> : <RefreshCw aria-hidden="true" />}
                {recomputing ? "Recomputing…" : "Recompute Scores"}
              </Button>
            )}
            <Button size="sm" onClick={() => { setErrors({}); setDialog(newRule()); }}><Plus aria-hidden="true" />Add Rule</Button>
          </div>
        ) : (
          <LockedButton variant="default" size="sm" icon={Plus} label="Edit scoring rules" {...lockProps}>Add Rule</LockedButton>
        )}
      >
        {rules.length === 0 ? (
          <EmptyState
            icon={Target}
            title="No scoring rules yet"
            body="Add a rule such as “Has tag hot-lead: +20” to rank your contacts by how likely they are to buy."
            action={canEdit
              ? <Button size="sm" onClick={() => { setErrors({}); setDialog(newRule()); }}>Add Rule</Button>
              : <LockedButton variant="default" size="sm" label="Edit scoring rules" {...lockProps}>Add Rule</LockedButton>}
          />
        ) : (
          <ul className="divide-y divide-line">
            {rules.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-4 px-5 py-3">
                <p className="min-w-0 truncate text-[13.5px] text-ink">{describe(r)}</p>
                <div className="flex shrink-0 items-center gap-2">
                  <span className={`text-[13px] font-semibold tabular-nums ${r.points < 0 ? "text-red-300" : "text-emerald-300"}`}>{r.points > 0 ? `+${r.points}` : r.points}</span>
                  {canEdit && (
                    <>
                      <Button variant="ghost" size="sm" onClick={() => { setErrors({}); setDialog({ ...newRule(), ...r }); }}>Edit</Button>
                      <Button variant="ghost" size="icon" className="h-8 w-8 hover:text-red-300" aria-label={`Delete rule ${describe(r)}`} onClick={() => remove(r)} disabled={saving}><Trash2 aria-hidden="true" /></Button>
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
        title={dialog && rules.some((x) => x.id === dialog.id) ? "Edit Scoring Rule" : "Add Scoring Rule"}
        onSubmit={submit}
        submitText="Save Rule"
        submitting={saving}
      >
        {dialog && (
          <div className="space-y-4">
            <Field label="When the contact">
              <NativeSelect value={dialog.type} onChange={(e) => setDialog((d) => ({ ...d, type: e.target.value }))}>
                {TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
              </NativeSelect>
            </Field>
            {TYPE[dialog.type].needs.includes("tag") && (
              <Field label="Tag" required error={errors.tag}>
                <SingleTagInput as={Input} value={dialog.tag} onChange={(tag) => setDialog((d) => ({ ...d, tag }))} tags={knownTags} placeholder="hot-lead" />
              </Field>
            )}
            {TYPE[dialog.type].needs.includes("field") && (
              <Field label="Contact field" hint="The field key, e.g. company, city, status or a custom field key." error={errors.field}>
                <Input value={dialog.field} onChange={(e) => setDialog((d) => ({ ...d, field: e.target.value }))} placeholder="company" autoComplete="off" spellCheck={false} className="font-mono" />
              </Field>
            )}
            {TYPE[dialog.type].needs.includes("value") && (
              <Field label="Value" hint="Compared without case." error={errors.value}>
                <Input value={dialog.value} onChange={(e) => setDialog((d) => ({ ...d, value: e.target.value }))} placeholder={dialog.type === "source_equals" ? "Facebook Ads" : "Value"} autoComplete="off" />
              </Field>
            )}
            <Field label="Points" hint="Use a negative number to lower the score." error={errors.points}>
              <Input type="number" inputMode="numeric" step="1" value={dialog.points} onChange={(e) => setDialog((d) => ({ ...d, points: e.target.value }))} />
            </Field>
          </div>
        )}
      </FormDialog>
    </>
  );
}
