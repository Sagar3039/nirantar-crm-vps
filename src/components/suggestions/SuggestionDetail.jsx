import { BRAND } from "@/lib/brand";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Bell, BellOff, ExternalLink, GitMerge, Lightbulb, Link2, Loader2, Pencil, Rocket, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState, Section } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { cn } from "@/lib/utils";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { useTranslation } from "@/i18n/react";
import { LIMITS, shareUrl, statusMeta, withVote } from "@/lib/suggestionModel";
import { addComment, deleteComment, deleteSuggestion, followSuggestion, getSuggestion, isCode, listComments, voteSuggestion } from "@/lib/suggestionsApi";
import { MetaLine, SuggestionStatus, TagChip, TeamBadge, TimeAgo, VoteButton } from "./parts";

const when = (at) => <TimeAgo at={at} />;

function Timeline({ history }) {
  const { t } = useTranslation("suggestions");
  if (!history?.length) return null;
  return (
    <Section title={t("detail.status_title")}>
      <ol className="space-y-3">
        {history.map((h, i) => (
          <li key={`${h.at}-${i}`} className="flex gap-3">
            <span aria-hidden="true" className={cn("mt-1.5 h-2 w-2 flex-shrink-0 rounded-full", i === history.length - 1 ? "bg-blue-400" : "bg-surface-4 ring-1 ring-line-2")} />
            <div className="min-w-0">
              <p className="text-[13px] text-ink-2"><span className="font-medium text-ink">{statusMeta(h.status).label}</span> <span className="text-[12px] text-ink-3">{when(h.at)}</span></p>
              {h.note && <p className="mt-0.5 whitespace-pre-line break-words text-[12.5px] text-ink-2">{h.note}</p>}
            </div>
          </li>
        ))}
      </ol>
    </Section>
  );
}

function ReleaseNote({ release }) {
  const { t } = useTranslation("suggestions");
  if (!release) return null;
  const inApp = release.url.startsWith("/");
  const label = release.version ? t("detail.release.released_in", { version: release.version }) : t("detail.release.released");
  const cls = "font-medium text-blue-300 hover:text-blue-200";
  return (
    <p className="flex flex-wrap items-center gap-2 text-[13px] text-ink-2">
      <Rocket aria-hidden="true" className="h-4 w-4 text-ink-4" /> {label}
      {release.url && (inApp
        ? <Link to={release.url} className={cls}>{t("detail.release.note")}</Link>
        : <a href={release.url} target="_blank" rel="noopener noreferrer" className={cn(cls, "inline-flex items-center gap-1")}>{t("detail.release.note")} <ExternalLink aria-hidden="true" className="h-3 w-3" /><span className="sr-only">{t("detail.release.new_tab")}</span></a>)}
    </p>
  );
}

function Comments({ idea, page, onCount }) {
  const { t } = useTranslation("suggestions");
  const [items, setItems] = useState(page.items);
  const [cursor, setCursor] = useState(page.nextCursor);
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { setItems(page.items); setCursor(page.nextCursor); }, [page]);

  const submit = async (e) => {
    e.preventDefault();
    if (text.trim().length < LIMITS.commentMin) { setError(t("detail.comments.write_first")); return; }
    setSaving(true);
    setError("");
    try {
      const res = await addComment(idea.id, text);
      // Newest are at the end: shown right away even when older pages are not loaded yet.
      setItems((list) => [...list, res.comment]);
      setText("");
      onCount(res.comment_count);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };
  const more = async () => {
    setLoadingMore(true);
    try {
      const res = await listComments(idea.id, cursor);
      const have = new Set(res.items.map((c) => c.id));
      setItems((list) => [...list.filter((c) => !have.has(c.id)), ...res.items].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))));
      setCursor(res.nextCursor);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setLoadingMore(false);
    }
  };
  const remove = async (c) => {
    const ok = await confirmAction({ title: t("detail.comments.delete_title"), description: t("detail.comments.delete_body"), confirmText: t("detail.comments.delete_confirm"), tone: "danger" });
    if (!ok) return;
    try {
      const res = await deleteComment(c.id);
      setItems((list) => list.filter((x) => x.id !== c.id));
      onCount(res.comment_count);
    } catch (err) {
      toast.error(err.message);
    }
  };

  return (
    <Section title={t("detail.comments.title")} flush>
      {items.length === 0 ? (
        <p className="px-5 pb-4 text-[13px] text-ink-3">{t("detail.comments.none")}</p>
      ) : (
        <ul className="divide-y divide-line border-t border-line">
          {items.map((c) => (
            <li key={c.id} className={cn("px-5 py-3", c.team && "bg-primary/[0.06]")}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[13px] font-medium text-ink">{c.mine ? t("shared.you") : c.author}</span>
                {c.team && <TeamBadge />}
                <span className="text-[12px] text-ink-3">{when(c.created_at)}</span>
                {c.can_delete && (
                  <Button type="button" variant="ghost" size="icon" className="ml-auto h-7 w-7 text-ink-4 hover:text-red-300" aria-label={t("detail.comments.delete_aria")} onClick={() => remove(c)}>
                    <Trash2 aria-hidden="true" />
                  </Button>
                )}
              </div>
              <p className="mt-1 whitespace-pre-line break-words text-[13px] text-ink-2">{c.body}</p>
            </li>
          ))}
        </ul>
      )}
      {cursor && (
        <div className="border-t border-line px-5 py-3">
          <Button type="button" variant="outline" size="sm" onClick={more} disabled={loadingMore}>
            {loadingMore && <Loader2 aria-hidden="true" className="animate-spin" />} {t("detail.comments.show_more")}
          </Button>
        </div>
      )}
      {!idea.merged && !idea.hidden && (
        <form onSubmit={submit} className="space-y-2 border-t border-line px-5 py-4">
          <label htmlFor="suggestion-comment" className="block text-[12.5px] font-medium text-ink-2">{t("detail.comments.add_label")}</label>
          <Textarea id="suggestion-comment" rows={3} maxLength={LIMITS.commentMax} value={text} onChange={(e) => { setText(e.target.value); setError(""); }} aria-invalid={error ? true : undefined} aria-describedby={error ? "suggestion-comment-err" : undefined} />
          {error && <p id="suggestion-comment-err" role="alert" className="text-[12px] text-red-400">{error}</p>}
          <Button type="submit" size="sm" disabled={saving}>{saving && <Loader2 aria-hidden="true" className="animate-spin" />} {t("detail.comments.post")}</Button>
        </form>
      )}
    </Section>
  );
}

/**
 * One suggestion: full text, status timeline, the team's answer, comments, share link.
 * onChanged(row) after a vote / follow / comment, onRemoved(id), onTag(tag), onOpen(id), onBack().
 */
export default function SuggestionDetail({ ideaId, refresh = 0, onBack, onOpen, onTag, onEdit, onChanged, onRemoved }) {
  const { t } = useTranslation("suggestions");
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const heading = useRef(null);
  const requestRef = useRef(0);

  const load = useCallback(async () => {
    const n = ++requestRef.current;
    setError(null);
    try {
      const res = await getSuggestion(ideaId);
      if (n === requestRef.current) setData(res);
    } catch (err) {
      if (n === requestRef.current) setError(err);
    }
  }, [ideaId]);
  useEffect(() => { setData(null); load(); }, [load, refresh]);
  // Keyboard and screen-reader users land on the post they opened.
  const loadedId = data?.idea?.id;
  useEffect(() => { if (loadedId) heading.current?.focus(); }, [loadedId]);

  const patch = (changes) => {
    setData((d) => (d ? { ...d, idea: { ...d.idea, ...changes } } : d));
    onChanged?.({ id: ideaId, ...changes });
  };
  const vote = async (item, up) => {
    const before = { votes: item.votes, voted: item.voted, following: item.following };
    const next = withVote(item, up);
    patch({ votes: next.votes, voted: next.voted, following: next.following });
    try {
      const { idea } = await voteSuggestion(ideaId, up);
      patch({ votes: idea.votes, voted: idea.voted, following: idea.following });
    } catch (err) {
      patch(before);
      toast.error(err.message);
    }
  };
  const toggleFollow = async () => {
    setBusy(true);
    try {
      const { idea } = await followSuggestion(ideaId, !data.idea.following);
      patch({ following: idea.following });
      toast.success(idea.following ? t("detail.toasts.following") : t("detail.toasts.not_following"));
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };
  const copyLink = async () => {
    const url = shareUrl(window.location.origin, ideaId);
    try {
      await navigator.clipboard.writeText(url);
      toast.success(t("detail.toasts.link_copied", { brand: BRAND.name }));
    } catch {
      toast.message(t("detail.toasts.copy_this"), { description: url });
    }
  };
  const remove = async () => {
    const ok = await confirmAction({
      title: t("detail.delete.title", { title: data.idea.title }),
      description: t("detail.delete.body"),
      confirmText: t("detail.delete.confirm"),
      tone: "danger",
    });
    if (!ok) return;
    setBusy(true);
    try {
      await deleteSuggestion(ideaId);
      toast.success(t("detail.toasts.deleted"));
      onRemoved?.(ideaId);
    } catch (err) {
      toast.error(err.message);
      setBusy(false);
    }
  };

  const back = (
    <Button type="button" variant="ghost" size="sm" className="-ml-2 self-start text-ink-3" onClick={onBack}>
      <ArrowLeft aria-hidden="true" /> {t("detail.back")}
    </Button>
  );

  if (error) {
    const gone = isCode(error, "not-found");
    return (
      <div className="flex flex-col gap-4">
        {back}
        <Section>
          <EmptyState
            icon={Lightbulb}
            title={gone ? t("detail.error.gone_title") : t("detail.error.title")}
            body={gone ? t("detail.error.gone_body") : error.message}
            action={gone ? <Button size="sm" variant="outline" onClick={onBack}>{t("detail.error.see_all")}</Button> : <Button size="sm" variant="outline" onClick={load}>{t("detail.error.try_again")}</Button>}
          />
        </Section>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="flex flex-col gap-4">
        {back}
        <Section>
          <SkeletonGroup label={t("shared.loading")} className="flex items-start gap-4">
            <Skeleton className="h-[54px] w-14 flex-shrink-0 rounded-lg" />
            <div className="min-w-0 flex-1 space-y-3">
              <div className="flex gap-2"><Skeleton className="h-5 w-20 rounded-full" /><Skeleton className="mt-1 h-2.5 w-40 opacity-60" /></div>
              <Skeleton className="h-4 w-3/5" />
              <Skeleton className="h-3 w-full opacity-60" />
              <Skeleton className="h-3 w-11/12 opacity-60" />
              <Skeleton className="h-3 w-2/5 opacity-60" />
              <div className="flex gap-2 pt-1"><Skeleton className="h-8 w-28 rounded-lg" /><Skeleton className="h-8 w-24 rounded-lg" /></div>
            </div>
          </SkeletonGroup>
        </Section>
      </div>
    );
  }

  const { idea, comments } = data;
  return (
    <div className="flex flex-col gap-4">
      {back}

      {idea.merged && (
        <div role="note" className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-surface-2 px-5 py-3 text-[13px] text-ink-2">
          <GitMerge aria-hidden="true" className="h-4 w-4 flex-shrink-0 text-ink-4" />
          <span className="min-w-0 flex-1">{t("detail.merged_note")}</span>
          {idea.merged_into && <Button type="button" size="sm" variant="outline" onClick={() => onOpen(idea.merged_into.id)}>{t("detail.open_merged", { title: idea.merged_into.title.slice(0, 60) })}</Button>}
        </div>
      )}
      {idea.hidden && <p role="note" className="rounded-xl border border-amber-500/25 bg-amber-500/10 px-5 py-3 text-[13px] text-amber-300">{t("detail.hidden_note", { brand: BRAND.name })}</p>}

      <Section>
        <div className="flex items-start gap-4">
          <VoteButton item={idea} onToggle={vote} size="lg" disabled={idea.merged || idea.hidden} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <SuggestionStatus status={idea.status} />
              <MetaLine item={idea} />
            </div>
            <h2 ref={heading} tabIndex={-1} className="mt-2 break-words text-[17px] font-semibold leading-6 tracking-[-0.01em] text-ink outline-none">{idea.title}</h2>
            {idea.body && <p className="mt-2 whitespace-pre-line break-words text-[13.5px] leading-6 text-ink-2">{idea.body}</p>}
            {idea.tags.length > 0 && <div className="mt-3 flex flex-wrap gap-1.5">{idea.tags.map((tag) => <TagChip key={tag} tag={tag} onClick={() => onTag(tag)} />)}</div>}
            {idea.screenshots.length > 0 && (
              <div className="mt-4 flex flex-wrap gap-2">
                {idea.screenshots.map((s, i) => (
                  <a key={s.url} href={s.url} target="_blank" rel="noopener noreferrer" className="block rounded-lg border border-line hover:border-line-2">
                    <img src={s.url} alt={t("detail.screenshot_alt", { n: i + 1, total: idea.screenshots.length })} loading="lazy" className="h-28 w-44 rounded-lg object-cover" />
                    <span className="sr-only">{t("detail.release.new_tab")}</span>
                  </a>
                ))}
              </div>
            )}
            {idea.release && <div className="mt-4"><ReleaseNote release={idea.release} /></div>}
            <div className="mt-4 flex flex-wrap items-center gap-2">
              {!idea.merged && !idea.hidden && (
                <Button type="button" variant="outline" size="sm" onClick={toggleFollow} disabled={busy} aria-pressed={idea.following}>
                  {idea.following ? <BellOff aria-hidden="true" /> : <Bell aria-hidden="true" />} {idea.following ? t("detail.actions.stop_updates") : t("detail.actions.get_updates")}
                </Button>
              )}
              <Button type="button" variant="outline" size="sm" onClick={copyLink}><Link2 aria-hidden="true" /> {t("detail.actions.copy_link")}</Button>
              {idea.can_edit && (
                <>
                  <Button type="button" variant="outline" size="sm" onClick={() => onEdit(idea)}><Pencil aria-hidden="true" /> {t("detail.actions.edit")}</Button>
                  <Button type="button" variant="ghost" size="sm" className="text-ink-3 hover:text-red-300" onClick={remove} disabled={busy}><Trash2 aria-hidden="true" /> {t("detail.actions.delete")}</Button>
                </>
              )}
            </div>
          </div>
        </div>
      </Section>

      {idea.official_reply && (
        <section aria-label={t("detail.reply_label", { brand: BRAND.name })} className="rounded-xl border border-primary/30 bg-primary/[0.06] px-5 py-4">
          <p className="flex flex-wrap items-center gap-2"><TeamBadge /> <span className="text-[12px] text-ink-3">{when(idea.official_reply.at)}</span></p>
          <p className="mt-2 whitespace-pre-line break-words text-[13.5px] leading-6 text-ink">{idea.official_reply.body}</p>
        </section>
      )}

      <Timeline history={idea.status_history} />

      {idea.duplicates.length > 0 && (
        <Section title={t("detail.merged_here")}>
          <ul className="space-y-1 text-[13px] text-ink-2">
            {idea.duplicates.map((d) => <li key={d.id}><button type="button" className="text-left hover:text-blue-300" onClick={() => onOpen(d.id)}>{d.title}</button></li>)}
          </ul>
        </Section>
      )}

      <Comments idea={idea} page={comments} onCount={(n) => patch({ comment_count: n })} />
    </div>
  );
}
