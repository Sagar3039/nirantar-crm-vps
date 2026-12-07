import { BRAND } from "@/lib/brand";
import { useEffect, useRef, useState } from "react";
import { ImagePlus, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field, FormDialog, NativeSelect } from "@/components/app/kit";
import { useTranslation } from "@/i18n/react";
import { CATEGORIES, LIMITS, categoryLabel, draftErrors, similarText, stripPath, withVote } from "@/lib/suggestionModel";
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
    const timer = setTimeout(async () => {
      try {
        const res = await similarSuggestions(title, tags, exceptId);
        if (live) setState({ items: res.items || [], loading: false });
      } catch {
        if (live) setState({ items: [], loading: false }); // only a hint: posting works without it
      }
    }, 450);
    return () => { live = false; clearTimeout(timer); };
  }, [title, key, enabled, exceptId]);
  return [state, setState];
}

function Screenshots({ shots, kept, onKept, onAdd, onRemove, busy, editing }) {
  const { t } = useTranslation("suggestions");
  const input = useRef(null);
  const total = shots.length + kept.length;
  return (
    <div className="space-y-1.5">
      <p className="text-[12.5px] font-medium text-ink-2" id="suggestion-shots">{t("form.shots.title")} <span className="font-normal text-ink-4">{t("form.shots.optional")}</span></p>
      <div className="flex flex-wrap items-center gap-2" aria-labelledby="suggestion-shots" role="group">
        {kept.map((s, i) => (
          <div key={s.url} className="relative">
            <img src={s.url} alt={t("form.shots.alt", { n: i + 1 })} className="h-16 w-24 rounded-lg border border-line object-cover" />
            <button type="button" aria-label={t("form.shots.remove", { n: i + 1 })} onClick={() => onKept(kept.filter((x) => x !== s))} className="absolute -right-1.5 -top-1.5 grid h-5 w-5 place-items-center rounded-full border border-line-2 bg-surface-3 text-ink-2 hover:text-ink"><X aria-hidden="true" className="h-3 w-3" /></button>
          </div>
        ))}
        {shots.map((s, i) => (
          <div key={s.preview} className="relative">
            <img src={s.preview} alt={s.name || t("form.shots.new_alt", { n: i + 1 })} className="h-16 w-24 rounded-lg border border-line object-cover" />
            <button type="button" aria-label={s.name ? t("form.shots.remove_named", { name: s.name }) : t("form.shots.remove_new", { n: i + 1 })} onClick={() => onRemove(s)} className="absolute -right-1.5 -top-1.5 grid h-5 w-5 place-items-center rounded-full border border-line-2 bg-surface-3 text-ink-2 hover:text-ink"><X aria-hidden="true" className="h-3 w-3" /></button>
          </div>
        ))}
        {!editing && total < LIMITS.screenshots && (
          <>
            <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" multiple className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(e) => { onAdd([...e.target.files]); e.target.value = ""; }} />
            <Button type="button" variant="outline" size="sm" onClick={() => input.current?.click()} disabled={busy}>
              {busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : <ImagePlus aria-hidden="true" />} {t("form.shots.add")}
            </Button>
          </>
        )}
        {editing && total === 0 && <p className="text-[12.5px] text-ink-3">{t("form.shots.none_editing")}</p>}
      </div>
      {!editing && <p className="text-[12px] text-ink-3">{t("form.shots.hint", { max: LIMITS.screenshots })}</p>}
    </div>
  );
}

/**
 * Post a suggestion, or edit your own (`editing`: the full post). While the title and keywords are typed, similar
 * suggestions are shown so a vote can replace a duplicate. fromPath: the page the person came from.
 */
export default function SuggestionFormDialog({ open, onOpenChange, editing = null, popular = [], fromPath = "", initial = null, onSaved, onOpenExisting }) {
  const { t } = useTranslation("suggestions");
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
    if (files.length > room) toast.error(t("form.toasts.max_shots", { max: LIMITS.screenshots }));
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
      if (up) toast.success(t("form.toasts.voted"));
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
      toast.success(editing ? t("form.toasts.updated") : t("form.toasts.posted"));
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
      title={editing ? t("form.title_edit") : t("form.title_new")}
      description={editing ? t("form.description_edit") : t("form.description_new", { brand: BRAND.name })}
      submitText={editing ? t("form.save") : t("form.post")}
      submitting={saving}
      submitDisabled={preparing}
      onSubmit={submit}
      size="lg"
    >
      <div className="space-y-4">
        <Field label={t("form.fields.title")} required error={errors.title} hint={t("form.fields.title_hint")}>
          <Input value={draft.title} maxLength={LIMITS.titleMax} onChange={(e) => set({ title: e.target.value })} placeholder={t("form.fields.title_placeholder")} autoComplete="off" />
        </Field>

        <div aria-live="polite">
          {similar.items.length > 0 && (
            <section aria-label={t("form.similar.label")} className="rounded-xl border border-line bg-surface-2 px-4 py-3">
              <h3 className="text-[13px] font-semibold text-ink">{t("form.similar.heading")}</h3>
              <ul className="divide-y divide-line">
                {similar.items.map((i) => (
                  <SuggestionRow key={i.id} item={i} compact onVote={vote} onOpen={(x) => { onOpenChange(false); onOpenExisting?.(x.id); }} onTag={() => {}} />
                ))}
              </ul>
            </section>
          )}
        </div>

        <Field label={t("form.fields.keywords")} hint={t("form.fields.keywords_hint", { max: LIMITS.tags })}>
          <TagInput value={draft.tags} onChange={(tags) => set({ tags })} popular={popular} />
        </Field>
        <Field label={t("form.fields.category")}>
          <NativeSelect value={draft.category} onChange={(e) => set({ category: e.target.value })}>
            {CATEGORIES.map((c) => <option key={c} value={c}>{categoryLabel(c)}</option>)}
          </NativeSelect>
        </Field>
        <Field label={t("form.fields.description")} error={errors.body} hint={t("form.fields.description_hint", { brand: BRAND.name })}>
          <Textarea rows={6} maxLength={LIMITS.bodyMax} value={draft.body} onChange={(e) => set({ body: e.target.value })} placeholder={t("form.fields.description_placeholder")} />
        </Field>
        <Screenshots shots={shots} kept={kept} onKept={setKept} onAdd={addShots} onRemove={removeShot} busy={preparing} editing={Boolean(editing)} />

        {failure && (
          <p role="alert" className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[12.5px] text-red-300">
            {failure.message}{" "}
            {failure.ideaId && <button type="button" className="font-medium text-ink underline underline-offset-2" onClick={() => { onOpenChange(false); onOpenExisting?.(failure.ideaId); }}>{t("form.open_it")}</button>}
          </p>
        )}
      </div>
    </FormDialog>
  );
}
