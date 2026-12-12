import { BRAND } from "@/lib/brand";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Eye, EyeOff, ExternalLink, GitMerge, Lightbulb, Loader2, Pin, PinOff, RotateCcw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { EmptyState, Field, NativeSelect, StatusPill } from "@/components/app/kit";
import { confirmAction, promptText } from "@/components/app/confirm";
import { cn } from "@/lib/utils";
import { SkeletonDetail } from "@/components/ui/skeleton";
import { useTranslation } from "@/i18n/react";
import { BOARDS, CATEGORIES, LIMITS, PRIORITIES, STATUSES, categoryLabel, priorityLabel, statusMeta } from "@/lib/suggestionModel";
import { addComment, deleteComment, team } from "@/lib/suggestionsApi";
import TagInput from "../TagInput";
import { SuggestionStatus, TeamBadge, TimeAgo } from "../parts";
import MergeDialog from "./MergeDialog";

const when = (at) => <TimeAgo at={at} />;

function Block({ title, children, hint }) {
  return (
    <section className="space-y-3 border-t border-line px-5 py-4">
      <div>
        <h3 className="text-[13.5px] font-semibold text-ink">{title}</h3>
        {hint && <p className="mt-0.5 text-[12px] text-ink-3">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

const formOf = (i) => ({
  priority: i.priority || "", assignee: i.assignee || "", category: i.category, tags: i.tags || [],
  version: i.release?.version || "", url: i.release?.url || "",
});

/** Everything the team can do with one suggestion. onSaved(row) after a change, onClose(). */
export default function TeamSuggestionDrawer({ ideaId, people = [], popular = [], onClose, onSaved, onOpen }) {
  const { t } = useTranslation("suggestions");
  const peopleId = useId();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState("");
  const [status, setStatus] = useState("new");
  const [note, setNote] = useState("");
  const [form, setForm] = useState(formOf({}));
  const [reply, setReply] = useState("");
  const [internal, setInternal] = useState("");
  const [comment, setComment] = useState("");
  const [merging, setMerging] = useState(false);
  const request = useRef(0);

  const load = useCallback(async () => {
    if (!ideaId) return;
    const n = ++request.current;
    setError(null);
    try {
      const res = await team.get(ideaId);
      if (n !== request.current) return;
      setData(res);
      setStatus(res.idea.status);
      setForm(formOf(res.idea));
      setReply(res.idea.official_reply?.body || "");
      setNote("");
    } catch (err) {
      if (n === request.current) setError(err);
    }
  }, [ideaId]);
  useEffect(() => { setData(null); setInternal(""); setComment(""); load(); }, [load]);

  /** One action at a time; the panel is read again afterwards so it shows what was stored. */
  const act = async (name, fn, message) => {
    setBusy(name);
    try {
      const res = await fn();
      if (message) toast.success(typeof message === "function" ? message(res) : message);
      if (res?.idea) onSaved?.(res.idea);
      await load();
      return res;
    } catch (err) {
      toast.error(err.message);
      return null;
    } finally {
      setBusy("");
    }
  };

  const idea = data?.idea;
  const update = (name, changes, message, statusNote) => act(name, () => team.update(ideaId, changes, statusNote), message);

  const saveStatus = () => update("status", { status, ...(status === "released" && (form.version || form.url) ? { release: { version: form.version, url: form.url } } : {}) }, (r) => (r?.notified ? t("team.toasts.saved_told", { count: r.notified }) : t("team.toasts.saved")), note.trim());
  const saveDetails = () => update("details", {
    priority: form.priority || null, assignee: form.assignee, category: form.category, tags: form.tags, release: { version: form.version, url: form.url },
  }, t("team.toasts.saved"));
  const saveReply = async (text) => act("reply", () => team.reply(ideaId, text), (r) => (!text ? t("team.toasts.reply_removed") : r?.notified ? t("team.toasts.reply_posted_told", { count: r.notified }) : t("team.toasts.reply_posted")));
  const addNote = async () => { if (await act("note", () => team.addNote(ideaId, internal))) setInternal(""); };
  const postComment = async () => { if (await act("comment", () => addComment(ideaId, comment), t("team.toasts.comment_posted"))) setComment(""); };

  const hide = async () => {
    const reason = await promptText({ title: t("team.hide.title"), description: t("team.hide.body"), label: t("team.hide.label"), defaultValue: t("team.hide.default_reason"), confirmText: t("team.hide.confirm"), required: false });
    if (reason === null) return;
    update("hide", { hidden: true, hiddenReason: reason || "" }, t("team.toasts.hidden"));
  };
  const remove = async () => {
    const ok = await confirmAction({ title: t("team.delete.title", { title: idea.title }), description: t("team.delete.body"), confirmText: t("team.delete.confirm"), tone: "danger" });
    if (ok && await act("delete", () => team.remove(ideaId), t("team.toasts.deleted"))) onSaved?.({ id: ideaId, board: "deleted" });
  };
  const removeComment = async (c) => {
    const ok = await confirmAction({ title: t("team.delete_comment.title"), description: t("team.delete_comment.body"), confirmText: t("team.delete_comment.confirm"), tone: "danger" });
    if (ok) act(`c-${c.id}`, () => deleteComment(c.id), t("team.toasts.comment_deleted"));
  };
  const removeShots = async () => {
    const ok = await confirmAction({ title: t("team.remove_shots.title"), description: t("team.remove_shots.body"), confirmText: t("team.remove_shots.confirm"), tone: "danger" });
    if (ok) update("shots", { removeScreenshots: true }, t("team.toasts.shots_removed"));
  };

  const spin = (name) => (busy === name ? <Loader2 aria-hidden="true" className="animate-spin" /> : null);
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));

  return (
    <Sheet open={Boolean(ideaId)} onOpenChange={(v) => { if (!v) onClose(); }}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 overflow-y-auto border-line bg-surface-1 p-0 text-ink sm:max-w-2xl">
        {error ? (
          <>
            <SheetTitle className="sr-only">{t("team.sr.suggestion")}</SheetTitle>
            <SheetDescription className="sr-only">{t("team.sr.could_not")}</SheetDescription>
            <EmptyState icon={Lightbulb} title={t("team.error_title")} body={error.message} action={<Button size="sm" variant="outline" onClick={load}>{t("team.try_again")}</Button>} />
          </>
        ) : !data ? (
          <>
            <SheetTitle className="sr-only">{t("team.sr.loading_title")}</SheetTitle>
            <SheetDescription className="sr-only">{t("team.sr.loading")}</SheetDescription>
            <SkeletonDetail avatar={false} rows={7} className="px-5 pb-4 pr-12 pt-6" label={t("team.sr.loading")} />
          </>
        ) : (
          <>
            <div className="px-5 pb-4 pr-12 pt-5">
              <div className="flex flex-wrap items-center gap-2">
                <SuggestionStatus status={idea.status} />
                {idea.board !== "live" && <StatusPill tone="amber">{BOARDS[idea.board]}</StatusPill>}
                {idea.pinned && <StatusPill tone="blue" dot={false}>{t("team.pinned")}</StatusPill>}
              </div>
              <SheetTitle className="mt-2 break-words text-[16px] font-semibold leading-6 text-ink">{idea.title}</SheetTitle>
              <SheetDescription className="mt-1 text-[12.5px] text-ink-3">
                {idea.author} · {when(idea.created_at)} · {t("team.meta.votes", { count: Number(idea.votes) || 0 })} · {t("team.meta.comments", { count: Number(idea.comment_count) || 0 })}
                {idea.page_path ? <> · {t("team.meta.posted_from")} <span className="font-mono text-[11.5px]">{idea.page_path}</span></> : null}
                {idea.app_version ? <> · {t("team.meta.app")} <span className="font-mono text-[11.5px]">{idea.app_version}</span></> : null}
              </SheetDescription>
              {idea.body && <p className="mt-3 whitespace-pre-line break-words text-[13.5px] leading-6 text-ink-2">{idea.body}</p>}
              {idea.screenshots.length > 0 && (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {idea.screenshots.map((s, i) => (
                    <a key={s.url} href={s.url} target="_blank" rel="noopener noreferrer"><img src={s.url} alt={t("team.screenshot_alt", { n: i + 1 })} loading="lazy" className="h-20 w-32 rounded-lg border border-line object-cover" /></a>
                  ))}
                  <Button size="sm" variant="ghost" className="text-ink-3 hover:text-red-300" onClick={removeShots} disabled={Boolean(busy)}>{t("team.remove_shots.confirm")}</Button>
                </div>
              )}
              <div className="mt-3 flex flex-wrap gap-2">
                <Button size="sm" variant="outline" asChild><a href={`/suggestions/${idea.id}`} target="_blank" rel="noopener noreferrer"><ExternalLink aria-hidden="true" /> {t("team.actions.open_board")}</a></Button>
                {idea.board === "live" && (
                  <>
                    <Button size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => update("pin", { pinned: !idea.pinned }, idea.pinned ? t("team.toasts.unpinned") : t("team.toasts.pinned"))}>
                      {idea.pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />} {idea.pinned ? t("team.actions.unpin") : t("team.actions.pin")}
                    </Button>
                    <Button size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => setMerging(true)}><GitMerge aria-hidden="true" /> {t("team.actions.merge")}</Button>
                    <Button size="sm" variant="outline" disabled={Boolean(busy)} onClick={hide}><EyeOff aria-hidden="true" /> {t("team.actions.hide")}</Button>
                  </>
                )}
                {idea.board === "hidden" && <Button size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => update("show", { hidden: false }, t("team.toasts.shown"))}><Eye aria-hidden="true" /> {t("team.actions.show_again")}</Button>}
                {idea.board === "deleted"
                  ? <Button size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => act("restore", () => team.restore(ideaId), t("team.toasts.restored"))}><RotateCcw aria-hidden="true" /> {t("team.actions.put_back")}</Button>
                  : idea.board !== "merged" && <Button size="sm" variant="ghost" className="text-ink-3 hover:text-red-300" disabled={Boolean(busy)} onClick={remove}><Trash2 aria-hidden="true" /> {t("team.actions.delete")}</Button>}
              </div>
              {idea.hidden_reason && <p className="mt-2 text-[12.5px] text-amber-300">{t("team.hidden_reason", { reason: idea.hidden_reason })}</p>}
              {idea.merged_target && <p className="mt-2 text-[12.5px] text-ink-3">{t("team.merged_into")} <button type="button" className="text-ink underline underline-offset-2" onClick={() => onOpen(idea.merged_target.id)}>{idea.merged_target.title}</button></p>}
              {idea.duplicates.length > 0 && (
                <p className="mt-2 text-[12.5px] text-ink-3">{t("team.includes")} {idea.duplicates.map((d, i) => <span key={d.id}>{i ? ", " : ""}<button type="button" className="text-ink underline underline-offset-2" onClick={() => onOpen(d.id)}>{d.title}</button></span>)}</p>
              )}
            </div>

            <Block title={t("team.status.title")} hint={t("team.status.hint")}>
              <div className="grid gap-3 sm:grid-cols-[180px_minmax(0,1fr)]">
                <Field label={t("team.status.field")}><NativeSelect value={status} onChange={(e) => setStatus(e.target.value)}>{STATUSES.map((s) => <option key={s} value={s}>{statusMeta(s).label}</option>)}</NativeSelect></Field>
                <Field label={t("team.status.note")}><Textarea rows={2} maxLength={LIMITS.statusNoteMax} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
              </div>
              <Button size="sm" onClick={saveStatus} disabled={Boolean(busy) || (status === idea.status && !note.trim())}>{spin("status")} {t("team.status.update")}</Button>
              <ol className="space-y-1.5 text-[12.5px] text-ink-3">
                {idea.status_history.map((h, i) => <li key={`${h.at}-${i}`}><span className="text-ink-2">{statusMeta(h.status).label}</span> · {when(h.at)}{h.note ? <span className="block whitespace-pre-line text-ink-2">{h.note}</span> : null}</li>)}
              </ol>
            </Block>

            <Block title={t("team.planning.title")} hint={t("team.planning.hint")}>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={t("team.planning.priority")}><NativeSelect value={form.priority} onChange={(e) => set({ priority: e.target.value })}><option value="">{t("team.planning.none")}</option>{PRIORITIES.map((p) => <option key={p} value={p}>{priorityLabel(p)}</option>)}</NativeSelect></Field>
                <Field label={t("team.planning.assignee")}><Input list={peopleId} maxLength={LIMITS.assigneeMax} value={form.assignee} onChange={(e) => set({ assignee: e.target.value })} placeholder={t("team.planning.assignee_placeholder")} autoComplete="off" /></Field>
                <Field label={t("team.planning.category")}><NativeSelect value={form.category} onChange={(e) => set({ category: e.target.value })}>{CATEGORIES.map((c) => <option key={c} value={c}>{categoryLabel(c)}</option>)}</NativeSelect></Field>
                <Field label={t("team.planning.keywords")}><TagInput value={form.tags} onChange={(tags) => set({ tags })} popular={popular} /></Field>
                <Field label={t("team.planning.version")}><Input maxLength={LIMITS.versionMax} value={form.version} onChange={(e) => set({ version: e.target.value })} placeholder={t("team.planning.version_placeholder")} autoComplete="off" /></Field>
                <Field label={t("team.planning.url")}><Input maxLength={LIMITS.urlMax} value={form.url} onChange={(e) => set({ url: e.target.value })} placeholder="https://…" /* i18n-ignore */ inputMode="url" autoComplete="off" /></Field>
              </div>
              <datalist id={peopleId}>{people.map((p) => <option key={p} value={p} />)}</datalist>
              <Button size="sm" onClick={saveDetails} disabled={Boolean(busy)}>{spin("details")} {t("team.planning.save")}</Button>
            </Block>

            <Block title={t("team.reply.title")} hint={t("team.reply.hint", { brand: BRAND.name })}>
              <Field label={t("team.reply.field")}><Textarea rows={4} maxLength={LIMITS.replyMax} value={reply} onChange={(e) => setReply(e.target.value)} /></Field>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={() => saveReply(reply)} disabled={Boolean(busy) || !reply.trim() || reply.trim() === (idea.official_reply?.body || "")}>{spin("reply")} {idea.official_reply ? t("team.reply.update") : t("team.reply.post")}</Button>
                {idea.official_reply && <Button size="sm" variant="ghost" className="text-ink-3" onClick={() => saveReply("")} disabled={Boolean(busy)}>{t("team.reply.remove")}</Button>}
              </div>
            </Block>

            <Block title={t("team.notes.title")} hint={t("team.notes.hint")}>
              {data.notes.length > 0 && (
                <ul className="space-y-2">
                  {data.notes.map((n) => (
                    <li key={n.id} className="rounded-lg border border-line bg-surface-2 px-3 py-2">
                      <div className="flex items-center gap-2 text-[12px] text-ink-3"><span className="text-ink-2">{n.author}</span> {when(n.created_at)}
                        <Button size="icon" variant="ghost" className="ml-auto h-6 w-6 text-ink-4 hover:text-red-300" aria-label={t("team.notes.delete")} disabled={Boolean(busy)} onClick={() => act(`n-${n.id}`, () => team.deleteNote(n.id))}><Trash2 aria-hidden="true" /></Button>
                      </div>
                      <p className="whitespace-pre-line break-words text-[13px] text-ink-2">{n.body}</p>
                    </li>
                  ))}
                </ul>
              )}
              <Field label={t("team.notes.new")}><Textarea rows={2} maxLength={LIMITS.noteMax} value={internal} onChange={(e) => setInternal(e.target.value)} /></Field>
              <Button size="sm" variant="outline" onClick={addNote} disabled={Boolean(busy) || !internal.trim()}>{spin("note")} {t("team.notes.add")}</Button>
            </Block>

            <Block title={t("team.comments.title")}>
              {data.comments.items.length === 0 ? <p className="text-[13px] text-ink-3">{t("team.comments.none")}</p> : (
                <ul className="space-y-2">
                  {data.comments.items.map((c) => (
                    <li key={c.id} className={cn("rounded-lg border border-line px-3 py-2", c.team && "bg-primary/[0.06]")}>
                      <div className="flex flex-wrap items-center gap-2 text-[12px] text-ink-3"><span className="text-ink-2">{c.author}</span>{c.team && <TeamBadge />} {when(c.created_at)}
                        <Button size="icon" variant="ghost" className="ml-auto h-6 w-6 text-ink-4 hover:text-red-300" aria-label={t("team.comments.delete")} disabled={Boolean(busy)} onClick={() => removeComment(c)}><Trash2 aria-hidden="true" /></Button>
                      </div>
                      <p className="whitespace-pre-line break-words text-[13px] text-ink-2">{c.body}</p>
                    </li>
                  ))}
                </ul>
              )}
              {data.comments.nextCursor && <p className="text-[12.5px] text-ink-3">{t("team.comments.first_shown", { count: data.comments.items.length })}</p>}
              {idea.board === "live" && (
                <>
                  <Field label={t("team.comments.as_team", { brand: BRAND.name })}><Textarea rows={2} maxLength={LIMITS.commentMax} value={comment} onChange={(e) => setComment(e.target.value)} /></Field>
                  <Button size="sm" variant="outline" onClick={postComment} disabled={Boolean(busy) || comment.trim().length < LIMITS.commentMin}>{spin("comment")} {t("team.comments.post")}</Button>
                </>
              )}
            </Block>

            <MergeDialog idea={idea} open={merging} onOpenChange={setMerging} onMerged={(row) => { onSaved?.({ id: ideaId, board: "merged" }); onSaved?.(row); load(); }} />
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
