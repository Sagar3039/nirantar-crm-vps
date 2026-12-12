import { useEffect, useState } from "react";
import { toast } from "sonner";
import { FormDialog, SearchInput } from "@/components/app/kit";
import { team } from "@/lib/suggestionsApi";
import { SkeletonList } from "@/components/ui/skeleton";
import { useTranslation } from "@/i18n/react";
import { SuggestionStatus } from "../parts";

/** Picks the suggestion a duplicate is merged into. Starts with a search for the duplicate's own title. */
export default function MergeDialog({ idea, open, onOpenChange, onMerged }) {
  const { t } = useTranslation("suggestions");
  const [search, setSearch] = useState("");
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [choice, setChoice] = useState(null);
  const [saving, setSaving] = useState(false);

  const title = idea?.title || "";
  useEffect(() => { if (open) { setSearch(title); setChoice(null); setError(""); } }, [open, title]);
  useEffect(() => {
    if (!open) return undefined;
    let live = true;
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        const res = await team.list(search.trim() ? { search, limit: 10 } : { sort: "top", limit: 10 });
        if (live) { setItems((res.items || []).filter((i) => i.id !== idea.id)); setError(""); }
      } catch (err) {
        if (live) setError(err.message);
      } finally {
        if (live) setLoading(false);
      }
    }, 350);
    return () => { live = false; clearTimeout(timer); };
  }, [open, search, idea?.id]);

  const submit = async () => {
    setSaving(true);
    try {
      const res = await team.merge(idea.id, choice);
      toast.success(t("team.merge.done", { count: res.moved, already: res.already }));
      onOpenChange(false);
      onMerged(res.idea);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("team.merge.title")}
      description={t("team.merge.description", { title })}
      submitText={t("team.merge.submit")}
      submitting={saving}
      submitDisabled={!choice}
      onSubmit={submit}
      size="lg"
      danger
    >
      <SearchInput value={search} onChange={setSearch} placeholder={t("team.merge.search")} size="md" />
      <fieldset className="mt-3" aria-busy={loading}>
        <legend className="sr-only">{t("team.merge.legend")}</legend>
        {error ? (
          <p role="alert" className="text-[13px] text-red-400">{error}</p>
        ) : items.length === 0 && loading ? (
          <SkeletonList rows={4} dense avatar={false} className="rounded-xl border border-line" label={t("team.merge.searching")} />
        ) : items.length === 0 ? (
          <p className="py-6 text-center text-[13px] text-ink-3">{t("team.merge.none")}</p>
        ) : (
          <ul className="divide-y divide-line rounded-xl border border-line">
            {items.map((i) => (
              <li key={i.id}>
                <label className="flex cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-surface-2">
                  <input type="radio" name="merge-into" value={i.id} checked={choice === i.id} onChange={() => setChoice(i.id)} className="h-4 w-4 accent-blue-600" />
                  <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{i.title}</span>
                  <span className="text-[12px] tabular-nums text-ink-3">{t("team.merge.votes", { count: Number(i.votes) || 0 })}</span>
                  <SuggestionStatus status={i.status} />
                </label>
              </li>
            ))}
          </ul>
        )}
      </fieldset>
    </FormDialog>
  );
}
