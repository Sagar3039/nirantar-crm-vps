import { useEffect, useState } from "react";
import { toast } from "sonner";
import { FormDialog, SearchInput } from "@/components/app/kit";
import { team } from "@/lib/suggestionsApi";
import { SuggestionStatus } from "../parts";

/** Picks the suggestion a duplicate is merged into. Starts with a search for the duplicate's own title. */
export default function MergeDialog({ idea, open, onOpenChange, onMerged }) {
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
    const t = setTimeout(async () => {
      try {
        const res = await team.list(search.trim() ? { search, limit: 10 } : { sort: "top", limit: 10 });
        if (live) { setItems((res.items || []).filter((i) => i.id !== idea.id)); setError(""); }
      } catch (err) {
        if (live) setError(err.message);
      } finally {
        if (live) setLoading(false);
      }
    }, 350);
    return () => { live = false; clearTimeout(t); };
  }, [open, search, idea?.id]);

  const submit = async () => {
    setSaving(true);
    try {
      const res = await team.merge(idea.id, choice);
      toast.success(`Merged. ${res.moved} vote${res.moved === 1 ? "" : "s"} moved, ${res.already} voted on both.`);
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
      title="Merge duplicate"
      description={`"${title}" leaves the board. Its votes and followers move to the suggestion you choose; nobody counts twice. This cannot be undone.`}
      submitText="Merge Suggestion"
      submitting={saving}
      submitDisabled={!choice}
      onSubmit={submit}
      size="lg"
      danger
    >
      <SearchInput value={search} onChange={setSearch} placeholder="Search the suggestion to keep…" size="md" />
      <fieldset className="mt-3" aria-busy={loading}>
        <legend className="sr-only">Merge into</legend>
        {error ? (
          <p role="alert" className="text-[13px] text-red-400">{error}</p>
        ) : items.length === 0 ? (
          <p className="py-6 text-center text-[13px] text-ink-3">{loading ? "Searching…" : "No other suggestion matches."}</p>
        ) : (
          <ul className="divide-y divide-line rounded-xl border border-line">
            {items.map((i) => (
              <li key={i.id}>
                <label className="flex cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-surface-2">
                  <input type="radio" name="merge-into" value={i.id} checked={choice === i.id} onChange={() => setChoice(i.id)} className="h-4 w-4 accent-blue-600" />
                  <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{i.title}</span>
                  <span className="text-[12px] tabular-nums text-ink-3">{i.votes} votes</span>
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
