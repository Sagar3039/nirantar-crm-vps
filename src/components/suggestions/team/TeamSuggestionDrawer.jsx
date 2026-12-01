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
import { BOARDS, CATEGORIES, LIMITS, PRIORITIES, STATUSES, labelOf, relativeTime, statusMeta } from "@/lib/suggestionModel";
import { addComment, deleteComment, team } from "@/lib/suggestionsApi";
import TagInput from "../TagInput";
import { SkeletonRows, SuggestionStatus, TeamBadge } from "../parts";
import MergeDialog from "./MergeDialog";

const when = (at) => (at ? <time dateTime={at} title={new Date(at).toLocaleString()}>{relativeTime(at)}</time> : null);
const told = (n) => (n ? ` ${n} ${n === 1 ? "person was" : "people were"} told.` : "");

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

  const saveStatus = () => update("status", { status, ...(status === "released" && (form.version || form.url) ? { release: { version: form.version, url: form.url } } : {}) }, (r) => `Saved.${told(r.notified)}`, note.trim());
  const saveDetails = () => update("details", {
    priority: form.priority || null, assignee: form.assignee, category: form.category, tags: form.tags, release: { version: form.version, url: form.url },
  }, "Saved.");
  const saveReply = async (text) => act("reply", () => team.reply(ideaId, text), (r) => (text ? `Reply posted.${told(r.notified)}` : "Reply removed."));
  const addNote = async () => { if (await act("note", () => team.addNote(ideaId, internal))) setInternal(""); };
  const postComment = async () => { if (await act("comment", () => addComment(ideaId, comment), "Comment posted.")) setComment(""); };

  const hide = async () => {
    const reason = await promptText({ title: "Hide this suggestion?", description: "It leaves the board; only its author still sees it. The reason is for the team only.", label: "Reason", defaultValue: "Spam", confirmText: "Hide Suggestion", required: false });
    if (reason === null) return;
    update("hide", { hidden: true, hiddenReason: reason || "" }, "Hidden from the board.");
  };
  const remove = async () => {
    const ok = await confirmAction({ title: `Delete "${idea.title}"?`, description: "It leaves the board and its screenshots are deleted for good. The text stays under Deleted and can be put back.", confirmText: "Delete Suggestion", tone: "danger" });
    if (ok && await act("delete", () => team.remove(ideaId), "Deleted.")) onSaved?.({ id: ideaId, board: "deleted" });
  };
  const removeComment = async (c) => {
    const ok = await confirmAction({ title: "Delete this comment?", description: "It is removed for everyone and recorded in the audit log.", confirmText: "Delete Comment", tone: "danger" });
    if (ok) act(`c-${c.id}`, () => deleteComment(c.id), "Comment deleted.");
  };
  const removeShots = async () => {
    const ok = await confirmAction({ title: "Remove the screenshots?", description: "Use this when they show customer details. They are deleted for good.", confirmText: "Remove Screenshots", tone: "danger" });
    if (ok) update("shots", { removeScreenshots: true }, "Screenshots removed.");
  };

  const spin = (name) => (busy === name ? <Loader2 aria-hidden="true" className="animate-spin" /> : null);
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));

  return (
    <Sheet open={Boolean(ideaId)} onOpenChange={(v) => { if (!v) onClose(); }}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 overflow-y-auto border-line bg-surface-1 p-0 text-ink sm:max-w-2xl">
        {error ? (
          <>
            <SheetTitle className="sr-only">Suggestion</SheetTitle>
            <SheetDescription className="sr-only">Could not be opened</SheetDescription>
            <EmptyState icon={Lightbulb} title="Could not open this suggestion" body={error.message} action={<Button size="sm" variant="outline" onClick={load}>Try Again</Button>} />
          </>
        ) : !data ? (
          <>
            <SheetTitle className="sr-only">Loading suggestion</SheetTitle>
            <SheetDescription className="sr-only">Loading…</SheetDescription>
            <div className="pt-10"><SkeletonRows count={3} /></div>
          </>
        ) : (
          <>
            <div className="px-5 pb-4 pr-12 pt-5">
              <div className="flex flex-wrap items-center gap-2">
                <SuggestionStatus status={idea.status} />
                {idea.board !== "live" && <StatusPill tone="amber">{BOARDS[idea.board]}</StatusPill>}
                {idea.pinned && <StatusPill tone="blue" dot={false}>Pinned</StatusPill>}
              </div>
              <SheetTitle className="mt-2 break-words text-[16px] font-semibold leading-6 text-ink">{idea.title}</SheetTitle>
              <SheetDescription className="mt-1 text-[12.5px] text-ink-3">
                {idea.author} · {when(idea.created_at)} · {idea.votes} votes · {idea.comment_count} comments
                {idea.page_path ? <> · posted from <span className="font-mono text-[11.5px]">{idea.page_path}</span></> : null}
                {idea.app_version ? <> · app <span className="font-mono text-[11.5px]">{idea.app_version}</span></> : null}
              </SheetDescription>
              {idea.body && <p className="mt-3 whitespace-pre-line break-words text-[13.5px] leading-6 text-ink-2">{idea.body}</p>}
              {idea.screenshots.length > 0 && (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {idea.screenshots.map((s, i) => (
                    <a key={s.url} href={s.url} target="_blank" rel="noopener noreferrer"><img src={s.url} alt={`Screenshot ${i + 1}`} loading="lazy" className="h-20 w-32 rounded-lg border border-line object-cover" /></a>
                  ))}
                  <Button size="sm" variant="ghost" className="text-ink-3 hover:text-red-300" onClick={removeShots} disabled={Boolean(busy)}>Remove Screenshots</Button>
                </div>
              )}
              <div className="mt-3 flex flex-wrap gap-2">
                <Button size="sm" variant="outline" asChild><a href={`/suggestions/${idea.id}`} target="_blank" rel="noopener noreferrer"><ExternalLink aria-hidden="true" /> Open on the Board</a></Button>
                {idea.board === "live" && (
                  <>
                    <Button size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => update("pin", { pinned: !idea.pinned }, idea.pinned ? "Unpinned." : "Pinned to the top of the board.")}>
                      {idea.pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />} {idea.pinned ? "Unpin" : "Pin"}
                    </Button>
                    <Button size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => setMerging(true)}><GitMerge aria-hidden="true" /> Merge…</Button>
                    <Button size="sm" variant="outline" disabled={Boolean(busy)} onClick={hide}><EyeOff aria-hidden="true" /> Hide</Button>
                  </>
                )}
                {idea.board === "hidden" && <Button size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => update("show", { hidden: false }, "Back on the board.")}><Eye aria-hidden="true" /> Show Again</Button>}
                {idea.board === "deleted"
                  ? <Button size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => act("restore", () => team.restore(ideaId), "Put back on the board.")}><RotateCcw aria-hidden="true" /> Put Back</Button>
                  : idea.board !== "merged" && <Button size="sm" variant="ghost" className="text-ink-3 hover:text-red-300" disabled={Boolean(busy)} onClick={remove}><Trash2 aria-hidden="true" /> Delete</Button>}
              </div>
              {idea.hidden_reason && <p className="mt-2 text-[12.5px] text-amber-300">Hidden: {idea.hidden_reason}</p>}
              {idea.merged_target && <p className="mt-2 text-[12.5px] text-ink-3">Merged into <button type="button" className="text-ink underline underline-offset-2" onClick={() => onOpen(idea.merged_target.id)}>{idea.merged_target.title}</button></p>}
              {idea.duplicates.length > 0 && (
                <p className="mt-2 text-[12.5px] text-ink-3">Includes {idea.duplicates.map((d, i) => <span key={d.id}>{i ? ", " : ""}<button type="button" className="text-ink underline underline-offset-2" onClick={() => onOpen(d.id)}>{d.title}</button></span>)}</p>
              )}
            </div>

            <Block title="Status" hint="The author, voters and followers are told. The note is shown on the suggestion.">
              <div className="grid gap-3 sm:grid-cols-[180px_minmax(0,1fr)]">
                <Field label="Status"><NativeSelect value={status} onChange={(e) => setStatus(e.target.value)}>{STATUSES.map((s) => <option key={s} value={s}>{statusMeta(s).label}</option>)}</NativeSelect></Field>
                <Field label="Note for users (optional)"><Textarea rows={2} maxLength={LIMITS.statusNoteMax} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
              </div>
              <Button size="sm" onClick={saveStatus} disabled={Boolean(busy) || (status === idea.status && !note.trim())}>{spin("status")} Update Status</Button>
              <ol className="space-y-1.5 text-[12.5px] text-ink-3">
                {idea.status_history.map((h, i) => <li key={`${h.at}-${i}`}><span className="text-ink-2">{statusMeta(h.status).label}</span> · {when(h.at)}{h.note ? <span className="block whitespace-pre-line text-ink-2">{h.note}</span> : null}</li>)}
              </ol>
            </Block>

            <Block title="Planning" hint="Priority and assignee are for the team only.">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Priority"><NativeSelect value={form.priority} onChange={(e) => set({ priority: e.target.value })}><option value="">None</option>{PRIORITIES.map((p) => <option key={p} value={p}>{labelOf(p)}</option>)}</NativeSelect></Field>
                <Field label="Assignee"><Input list={peopleId} maxLength={LIMITS.assigneeMax} value={form.assignee} onChange={(e) => set({ assignee: e.target.value })} placeholder="A name or a team" autoComplete="off" /></Field>
                <Field label="Category"><NativeSelect value={form.category} onChange={(e) => set({ category: e.target.value })}>{CATEGORIES.map((c) => <option key={c} value={c}>{labelOf(c)}</option>)}</NativeSelect></Field>
                <Field label="Keywords"><TagInput value={form.tags} onChange={(tags) => set({ tags })} popular={popular} /></Field>
                <Field label="Released in (version)"><Input maxLength={LIMITS.versionMax} value={form.version} onChange={(e) => set({ version: e.target.value })} placeholder="e.g. 2026.12" autoComplete="off" /></Field>
                <Field label="Release note link"><Input maxLength={LIMITS.urlMax} value={form.url} onChange={(e) => set({ url: e.target.value })} placeholder="https://…" inputMode="url" autoComplete="off" /></Field>
              </div>
              <datalist id={peopleId}>{people.map((p) => <option key={p} value={p} />)}</datalist>
              <Button size="sm" onClick={saveDetails} disabled={Boolean(busy)}>{spin("details")} Save Planning</Button>
            </Block>

            <Block title="Official reply" hint={`Shown at the top of the suggestion with the ${BRAND.name} team badge. Followers are told.`}>
              <Field label="Reply"><Textarea rows={4} maxLength={LIMITS.replyMax} value={reply} onChange={(e) => setReply(e.target.value)} /></Field>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={() => saveReply(reply)} disabled={Boolean(busy) || !reply.trim() || reply.trim() === (idea.official_reply?.body || "")}>{spin("reply")} {idea.official_reply ? "Update Reply" : "Post Reply"}</Button>
                {idea.official_reply && <Button size="sm" variant="ghost" className="text-ink-3" onClick={() => saveReply("")} disabled={Boolean(busy)}>Remove Reply</Button>}
              </div>
            </Block>

            <Block title="Internal notes" hint="Never shown to users.">
              {data.notes.length > 0 && (
                <ul className="space-y-2">
                  {data.notes.map((n) => (
                    <li key={n.id} className="rounded-lg border border-line bg-surface-2 px-3 py-2">
                      <div className="flex items-center gap-2 text-[12px] text-ink-3"><span className="text-ink-2">{n.author}</span> {when(n.created_at)}
                        <Button size="icon" variant="ghost" className="ml-auto h-6 w-6 text-ink-4 hover:text-red-300" aria-label="Delete note" disabled={Boolean(busy)} onClick={() => act(`n-${n.id}`, () => team.deleteNote(n.id))}><Trash2 aria-hidden="true" /></Button>
                      </div>
                      <p className="whitespace-pre-line break-words text-[13px] text-ink-2">{n.body}</p>
                    </li>
                  ))}
                </ul>
              )}
              <Field label="New note"><Textarea rows={2} maxLength={LIMITS.noteMax} value={internal} onChange={(e) => setInternal(e.target.value)} /></Field>
              <Button size="sm" variant="outline" onClick={addNote} disabled={Boolean(busy) || !internal.trim()}>{spin("note")} Add Note</Button>
            </Block>

            <Block title="Comments">
              {data.comments.items.length === 0 ? <p className="text-[13px] text-ink-3">No comments yet.</p> : (
                <ul className="space-y-2">
                  {data.comments.items.map((c) => (
                    <li key={c.id} className={cn("rounded-lg border border-line px-3 py-2", c.team && "bg-primary/[0.06]")}>
                      <div className="flex flex-wrap items-center gap-2 text-[12px] text-ink-3"><span className="text-ink-2">{c.author}</span>{c.team && <TeamBadge />} {when(c.created_at)}
                        <Button size="icon" variant="ghost" className="ml-auto h-6 w-6 text-ink-4 hover:text-red-300" aria-label="Delete comment" disabled={Boolean(busy)} onClick={() => removeComment(c)}><Trash2 aria-hidden="true" /></Button>
                      </div>
                      <p className="whitespace-pre-line break-words text-[13px] text-ink-2">{c.body}</p>
                    </li>
                  ))}
                </ul>
              )}
              {data.comments.nextCursor && <p className="text-[12.5px] text-ink-3">The first {data.comments.items.length} are shown. Open it on the board to read them all.</p>}
              {idea.board === "live" && (
                <>
                  <Field label={`Comment as the ${BRAND.name} team`}><Textarea rows={2} maxLength={LIMITS.commentMax} value={comment} onChange={(e) => setComment(e.target.value)} /></Field>
                  <Button size="sm" variant="outline" onClick={postComment} disabled={Boolean(busy) || comment.trim().length < LIMITS.commentMin}>{spin("comment")} Post Comment</Button>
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
