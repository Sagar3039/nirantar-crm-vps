import { BRAND } from "@/lib/brand";
import { useEffect, useRef, useState } from "react";
import { ImagePlus, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field, FormDialog, NativeSelect } from "@/components/app/kit";
import { CATEGORIES, LIMITS, draftErrors, labelOf, similarText, stripPath, withVote } from "@/lib/suggestionModel";
import { createSuggestion, isCode, prepareScreenshot, similarSuggestions, updateSuggestion, voteSuggestion } from "@/lib/suggestionsApi";
import { BUILD_ID } from "@/lib/errorReporting";
import TagInput from "./TagInput";
import { SuggestionRow } from "./parts";

const EMPTY = { title: "", body: "", category: "other", tags: [] };

/** Existing suggestions about the same thing, looked up while the title and keywords are typed. */
function useSimilar(title, tags, { enabled, exceptId }) {
  const [state, setState] = useState({ items: [], loading: false });
  const key = tags.join(",");
  useEffect(() => {
    if (!enabled || !similarText(title, tags)) {
      setState({ items: [], loading: false });
      return undefined;
    }
    let live = true;
    setState((s) => ({ ...s, loading: true }));
    const t = setTimeout(async () => {
      try {
        const res = await similarSuggestions(title, tags, exceptId);
        if (live) setState({ items: res.items || [], loading: false });
      } catch {
        if (live) setState({ items: [], loading: false }); // only a hint: posting works without it
      }
    }, 450);
    return () => { live = false; clearTimeout(t); };
  }, [title, key, enabled, exceptId]);
  return [state, setState];
}

function Screenshots({ shots, kept, onKept, onAdd, onRemove, busy, editing }) {
  const input = useRef(null);
  const total = shots.length + kept.length;
  return (
    <div className="space-y-1.5">
      <p className="text-[12.5px] font-medium text-ink-2" id="suggestion-shots">Screenshots <span className="font-normal text-ink-4">(optional)</span></p>
      <div className="flex flex-wrap items-center gap-2" aria-labelledby="suggestion-shots" role="group">
        {kept.map((s, i) => (
          <div key={s.url} className="relative">
            <img src={s.url} alt={`Screenshot ${i + 1}`} className="h-16 w-24 rounded-lg border border-line object-cover" />
            <button type="button" aria-label={`Remove screenshot ${i + 1}`} onClick={() => onKept(kept.filter((x) => x !== s))} className="absolute -right-1.5 -top-1.5 grid h-5 w-5 place-items-center rounded-full border border-line-2 bg-surface-3 text-ink-2 hover:text-ink"><X aria-hidden="true" className="h-3 w-3" /></button>
          </div>
        ))}
        {shots.map((s, i) => (
          <div key={s.preview} className="relative">
            <img src={s.preview} alt={s.name || `New screenshot ${i + 1}`} className="h-16 w-24 rounded-lg border border-line object-cover" />
            <button type="button" aria-label={`Remove ${s.name || `new screenshot ${i + 1}`}`} onClick={() => onRemove(s)} className="absolute -right-1.5 -top-1.5 grid h-5 w-5 place-items-center rounded-full border border-line-2 bg-surface-3 text-ink-2 hover:text-ink"><X aria-hidden="true" className="h-3 w-3" /></button>
          </div>
        ))}
        {!editing && total < LIMITS.screenshots && (
          <>
            <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" multiple className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(e) => { onAdd([...e.target.files]); e.target.value = ""; }} />
            <Button type="button" variant="outline" size="sm" onClick={() => input.current?.click()} disabled={busy}>
              {busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : <ImagePlus aria-hidden="true" />} Add Screenshot
            </Button>
          </>
        )}
        {editing && total === 0 && <p className="text-[12.5px] text-ink-3">None. Screenshots can only be added when posting.</p>}
      </div>
      {!editing && <p className="text-[12px] text-ink-3">PNG, JPG or WebP, up to {LIMITS.screenshots}. Hide names, numbers and other customer details first.</p>}
    </div>
  );
}

/**
 * Post a suggestion, or edit your own (`editing`: the full post). While the title and keywords are typed, similar
 * suggestions are shown so a vote can replace a duplicate. fromPath: the page the person came from.
 */
export default function SuggestionFormDialog({ open, onOpenChange, editing = null, popular = [], fromPath = "", initial = null, onSaved, onOpenExisting }) {
  const [draft, setDraft] = useState(EMPTY);
  const [errors, setErrors] = useState({});
  const [shots, setShots] = useState([]);
  const [kept, setKept] = useState([]);
  const [preparing, setPreparing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState(null);
  const [similar, setSimilar] = useSimilar(draft.title, draft.tags, { enabled: open, exceptId: editing?.id });

  // Only when it opens: typing must not be reset by a list refresh behind the dialog.
  useEffect(() => {
    if (!open) return;
    setDraft(editing ? { title: editing.title, body: editing.body || "", category: editing.category, tags: editing.tags || [] } : { ...EMPTY, ...(initial || {}) });
    setKept(editing?.screenshots || []);
    setShots([]);
    setErrors({});
    setFailure(null);
  }, [open]);

  const set = (patch) => { setDraft((d) => ({ ...d, ...patch })); setErrors({}); setFailure(null); };

  const addShots = async (files) => {
    const room = LIMITS.screenshots - shots.length - kept.length;
    if (files.length > room) toast.error(`Up to ${LIMITS.screenshots} screenshots.`);
    setPreparing(true);
    for (const file of files.slice(0, room)) {
      try {
        const shot = await prepareScreenshot(file);
        setShots((s) => [...s, shot]);
      } catch (err) {
        toast.error(err.message);
      }
    }
    setPreparing(false);
  };
  const removeShot = (s) => { URL.revokeObjectURL(s.preview); setShots((list) => list.filter((x) => x !== s)); };

  const vote = async (item, up) => {
    setSimilar((s) => ({ ...s, items: s.items.map((i) => (i.id === item.id ? withVote(i, up) : i)) }));
    try {
      const { idea } = await voteSuggestion(item.id, up);
      setSimilar((s) => ({ ...s, items: s.items.map((i) => (i.id === idea.id ? idea : i)) }));
      onSaved?.(idea, { voted: true });
      if (up) toast.success("Your vote is counted. You will hear when its status changes.");
    } catch (err) {
      setSimilar((s) => ({ ...s, items: s.items.map((i) => (i.id === item.id ? item : i)) }));
      toast.error(err.message);
    }
  };

  const submit = async () => {
    const found = draftErrors(draft);
    setErrors(found);
    if (Object.keys(found).length) return;
    setSaving(true);
    setFailure(null);
    try {
      const payload = { title: draft.title, body: draft.body, category: draft.category, tags: draft.tags };
      const { idea } = editing
        ? await updateSuggestion(editing.id, { ...payload, screenshots: kept.map((s) => s.url) })
        : await createSuggestion({ ...payload, path: stripPath(fromPath), version: BUILD_ID, ...(shots.length ? { screenshots: shots.map((s) => ({ data: s.data })) } : {}) });
      shots.forEach((s) => URL.revokeObjectURL(s.preview));
      toast.success(editing ? "Suggestion updated." : "Thank you. Your suggestion is on the board and your vote is counted.");
      onOpenChange(false);
      onSaved?.(idea, { created: !editing });
    } catch (err) {
      setFailure({ message: err.message, ideaId: isCode(err, "already-exists") ? err.details?.ideaId : null });
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={editing ? "Edit your suggestion" : "Suggest an improvement"}
      description={editing ? "You can edit it until the team starts working on it." : `Everyone who uses ${BRAND.name} can see it, vote and comment. The ${BRAND.name} team reads every one.`}
      submitText={editing ? "Save Changes" : "Post Suggestion"}
      submitting={saving}
      submitDisabled={preparing}
      onSubmit={submit}
      size="lg"
    >
      <div className="space-y-4">
        <Field label="Title" required error={errors.title} hint="What should be better, in one line.">
          <Input value={draft.title} maxLength={LIMITS.titleMax} onChange={(e) => set({ title: e.target.value })} placeholder="e.g. Bulk edit opportunities" autoComplete="off" />
        </Field>

        <div aria-live="polite">
          {similar.items.length > 0 && (
            <section aria-label="Similar suggestions" className="rounded-xl border border-line bg-surface-2 px-4 py-3">
              <h3 className="text-[13px] font-semibold text-ink">Already suggested - vote instead?</h3>
              <ul className="divide-y divide-line">
                {similar.items.map((i) => (
                  <SuggestionRow key={i.id} item={i} compact onVote={vote} onOpen={(x) => { onOpenChange(false); onOpenExisting?.(x.id); }} onTag={() => {}} />
                ))}
              </ul>
            </section>
          )}
        </div>

        <Field label="Keywords" hint={`Up to ${LIMITS.tags}. They help others find your suggestion.`}>
          <TagInput value={draft.tags} onChange={(tags) => set({ tags })} popular={popular} />
        </Field>
        <Field label="Category">
          <NativeSelect value={draft.category} onChange={(e) => set({ category: e.target.value })}>
            {CATEGORIES.map((c) => <option key={c} value={c}>{labelOf(c)}</option>)}
          </NativeSelect>
        </Field>
        <Field label="Description" error={errors.body} hint={`Please leave out customer names, phone numbers and e-mail addresses: every company on ${BRAND.name} can read this.`}>
          <Textarea rows={6} maxLength={LIMITS.bodyMax} value={draft.body} onChange={(e) => set({ body: e.target.value })} placeholder="What are you trying to do, and what gets in the way today?" />
        </Field>
        <Screenshots shots={shots} kept={kept} onKept={setKept} onAdd={addShots} onRemove={removeShot} busy={preparing} editing={Boolean(editing)} />

        {failure && (
          <p role="alert" className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[12.5px] text-red-300">
            {failure.message}{" "}
            {failure.ideaId && <button type="button" className="font-medium text-ink underline underline-offset-2" onClick={() => { onOpenChange(false); onOpenExisting?.(failure.ideaId); }}>Open it</button>}
          </p>
        )}
      </div>
    </FormDialog>
  );
}
