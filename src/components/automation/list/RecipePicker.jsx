/** "Start from a recipe": categories, search and a step-by-step preview of the workflow a recipe creates. */
import { useMemo, useState } from "react";
import { BookOpen, Search } from "lucide-react";
import { cn } from "@/lib/utils";
import { FormDialog, SearchInput, EmptyState } from "@/components/app/kit";
import { useTranslation } from "@/i18n/react";
import { StepIcon } from "@/components/automation/ui";
import { WORKFLOW_TEMPLATES, RECIPE_CATEGORIES } from "@/components/automation/workflowTemplates";
import { STEP_BY_TYPE, TRIGGER_BY_TYPE, describeStep, describeTrigger, stepLabel, validateWorkflow } from "@/components/automation/workflowModel";
import { recipeCategory, recipeName } from "@/components/automation/catalogLabels";

function StepTree({ steps, depth = 0 }) {
  const { t } = useTranslation("automation");
  return (
    <ol className={cn("space-y-1.5", depth > 0 && "mt-1.5 border-l border-line pl-3")}>
      {(steps || []).map((s) => {
        const icon = STEP_BY_TYPE[s.type || s.kind]?.icon || (s.kind === "wait" ? "Clock" : s.kind === "if_else" ? "Split" : undefined);
        const summary = describeStep(s);
        return (
          <li key={s.id}>
            <div className="flex items-start gap-2 text-[12.5px]">
              <span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded border border-line bg-surface-2 text-ink-3"><StepIcon name={icon} className="h-3 w-3" /></span>
              <span className="min-w-0">
                <span className="font-medium text-ink">{stepLabel(s)}</span>
                {summary ? <span className="block truncate text-ink-3">{summary}</span> : null}
              </span>
            </div>
            {s.kind === "if_else" && (
              <div className="ml-2.5 mt-1 space-y-1">
                {(s.branches || []).map((b) => (
                  <div key={b.id}>
                    <p className="pl-3 text-[11.5px] font-medium uppercase tracking-wide text-ink-4">{t("list.recipes.if", { name: b.name })}</p>
                    {b.steps?.length ? <StepTree steps={b.steps} depth={depth + 1} /> : <p className="border-l border-line pl-3 text-[12px] text-ink-4">{t("list.recipes.nothing")}</p>}
                  </div>
                ))}
                <div>
                  <p className="pl-3 text-[11.5px] font-medium uppercase tracking-wide text-ink-4">{t("list.recipes.otherwise")}</p>
                  {s.else_steps?.length ? <StepTree steps={s.else_steps} depth={depth + 1} /> : <p className="border-l border-line pl-3 text-[12px] text-ink-4">{t("list.recipes.nothing")}</p>}
                </div>
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/**
 * props: open, onOpenChange, onUse(recipe), busy, ctx (validationContext - may be null while loading)
 */
export default function RecipePicker({ open, onOpenChange, onUse, busy, ctx }) {
  const { t } = useTranslation("automation");
  const [category, setCategory] = useState("all");
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState(WORKFLOW_TEMPLATES[0]?.id || null);

  const list = useMemo(() => {
    const q = search.trim().toLowerCase();
    return WORKFLOW_TEMPLATES.filter((r) => (category === "all" || r.category === category)
      && (!q || [r.name, recipeName(r), r.desc, r.category, recipeCategory(r.category)].some((v) => String(v || "").toLowerCase().includes(q))));
  }, [category, search]);

  const selected = list.find((r) => r.id === selectedId) || list[0] || null;
  // Built once per pick: the preview shows exactly what "Use recipe" creates (ids aside).
  const preview = useMemo(() => (selected ? selected.build() : null), [selected]);
  const needs = useMemo(() => {
    if (!preview) return [];
    return Array.from(new Set(validateWorkflow(preview, ctx || {}).map((i) => i.message)));
  }, [preview, ctx]);

  const counts = useMemo(() => Object.fromEntries(RECIPE_CATEGORIES.map((c) => [c, WORKFLOW_TEMPLATES.filter((r) => r.category === c).length])), []);

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("list.recipes.title")}
      description={t("list.recipes.body")}
      size="xl"
      submitText={t("list.recipes.use")}
      submitDisabled={!selected || busy}
      submitting={busy}
      onSubmit={() => selected && onUse(selected)}
    >
      <div className="grid gap-4 md:grid-cols-[11rem_minmax(0,1fr)_minmax(0,1.1fr)]">
        <nav aria-label={t("list.recipes.categories")} className="flex gap-1 overflow-x-auto md:flex-col md:overflow-visible">
          {[{ key: "all", label: t("list.recipes.all"), n: WORKFLOW_TEMPLATES.length }, ...RECIPE_CATEGORIES.filter((c) => counts[c]).map((c) => ({ key: c, label: recipeCategory(c), n: counts[c] }))].map((c) => (
            <button
              key={c.key}
              type="button"
              aria-pressed={category === c.key}
              onClick={() => setCategory(c.key)}
              className={cn("flex shrink-0 items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] transition-colors", category === c.key ? "bg-surface-3 text-ink" : "text-ink-3 hover:bg-surface-2 hover:text-ink")}
            >
              {c.label}<span className="text-[11.5px] tabular-nums text-ink-4">{c.n}</span>
            </button>
          ))}
        </nav>

        <div className="min-w-0 space-y-2">
          <SearchInput value={search} onChange={setSearch} placeholder={t("list.recipes.search")} size="sm" onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }} />
          {list.length === 0 ? (
            <EmptyState compact icon={Search} title={t("list.recipes.noMatch")} body={t("list.recipes.noMatchBody")} />
          ) : (
            <ul className="flex max-h-[52vh] flex-col gap-1.5 overflow-y-auto pr-1" aria-label={t("list.recipes.list")}>
              {list.map((r) => (
                <li key={r.id}>
                  <button
                    type="button"
                    aria-pressed={selected?.id === r.id}
                    onClick={() => setSelectedId(r.id)}
                    onDoubleClick={() => onUse(r)}
                    className={cn("w-full rounded-lg border p-2.5 text-left transition-colors", selected?.id === r.id ? "border-primary/50 bg-primary/10" : "border-line bg-surface-1 hover:border-line-2 hover:bg-surface-2")}
                  >
                    <span className="block text-[13px] font-medium text-ink">{recipeName(r)}</span>
                    <span className="mt-0.5 block text-[12px] leading-[1.4] text-ink-3">{r.desc}</span>
                    <span className="mt-1 block text-[11px] text-ink-4">{recipeCategory(r.category)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <section aria-label={t("list.recipes.preview")} className="min-w-0 rounded-lg border border-line bg-surface-2/40 p-3">
          {!selected || !preview ? (
            <EmptyState compact icon={BookOpen} title={t("list.recipes.pick")} body={t("list.recipes.pickBody")} />
          ) : (
            <div className="space-y-3">
              <div>
                <p className="text-[14px] font-semibold text-ink">{recipeName(selected)}</p>
                <p className="text-[12.5px] text-ink-3">{selected.desc}</p>
              </div>
              <div>
                <p className="mb-1.5 text-[11.5px] font-medium uppercase tracking-wide text-ink-4">{t("list.recipes.when")}</p>
                {preview.triggers.map((trg) => (
                  <div key={trg.id} className="flex items-start gap-2 text-[12.5px]">
                    <span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded border border-primary/30 bg-primary/10 text-blue-300"><StepIcon name={TRIGGER_BY_TYPE[trg.type]?.icon} className="h-3 w-3" /></span>
                    <span><span className="font-medium text-ink">{TRIGGER_BY_TYPE[trg.type]?.label || trg.type}</span><span className="block text-ink-3">{describeTrigger(trg)}</span></span>
                  </div>
                ))}
              </div>
              <div>
                <p className="mb-1.5 text-[11.5px] font-medium uppercase tracking-wide text-ink-4">{t("list.recipes.then")}</p>
                <StepTree steps={preview.steps} />
              </div>
              {needs.length > 0 && (
                <div className="rounded-md border border-amber-500/25 bg-amber-500/10 p-2.5 text-[12px] text-amber-200">
                  <p className="font-medium">{t("list.recipes.before")}</p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4">{needs.map((m) => <li key={m}>{m}</li>)}</ul>
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </FormDialog>
  );
}
