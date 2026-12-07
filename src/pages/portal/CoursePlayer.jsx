import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowRight, Check, CheckCircle2, ChevronDown, Circle, FileText, Loader2, Lock, Paperclip, PlayCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, StatusPill } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { isEnglish } from "@/i18n/format";
import { videoEmbed } from "./portalVideo";
import { defaultLessonId, formatUnlockDate, groupLessons, isLessonOpen, nextUnlockedLessonId, progressOf, safeFiles, safeHref } from "./portalModel";

// Markdown lessons only: the parser downloads the first time one is opened.
const Markdown = lazy(() => import("react-markdown"));

const focusRing = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60";
const headingTag = (level) => `h${Math.min(6, Math.max(1, level))}`;

/** Course progress bar; its accessible name carries the percentage ("Course progress 40%"). */
export function ProgressBar({ value, label, className }) {
  const { t } = useTranslation("portal");
  const name = label ?? t("player.progress_label");
  const pct = Math.min(100, Math.max(0, Math.round(Number(value) || 0)));
  return (
    <div
      role="progressbar"
      aria-label={`${name} ${pct}%`}
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
      className={cn("h-1.5 w-full overflow-hidden rounded-full bg-surface-3", className)}
    >
      <div className="h-full rounded-full bg-primary transition-[width] motion-reduce:transition-none" style={{ width: `${pct}%` }} />
    </div>
  );
}

/**
 * Markdown elements styled for the dark portal. Raw HTML is never rendered; links and images must be http(s).
 * `level`: the heading level a markdown "# heading" becomes (one below the lesson title), "##" the next, and so on.
 */
function markdownComponents(level, newTab) {
  const H = (offset, className) => {
    const Tag = headingTag(level + offset);
    return function MarkdownHeading({ node: _node, ...props }) { return <Tag className={className} {...props} />; };
  };
  return {
    h1: H(0, "mt-5 mb-2 text-[16px] font-semibold text-ink first:mt-0"),
    h2: H(1, "mt-5 mb-2 text-[15px] font-semibold text-ink first:mt-0"),
    h3: H(2, "mt-4 mb-1.5 text-[14px] font-semibold text-ink first:mt-0"),
    h4: H(2, "mt-4 mb-1.5 text-[14px] font-semibold text-ink first:mt-0"),
    h5: H(2, "mt-4 mb-1.5 text-[13.5px] font-semibold text-ink first:mt-0"),
    h6: H(2, "mt-4 mb-1.5 text-[13.5px] font-semibold text-ink first:mt-0"),
    p: ({ node: _node, ...props }) => <p className="my-3 first:mt-0 last:mb-0" {...props} />,
    ul: ({ node: _node, ...props }) => <ul className="my-3 list-disc space-y-1 pl-5" {...props} />,
    ol: ({ node: _node, ...props }) => <ol className="my-3 list-decimal space-y-1 pl-5" {...props} />,
    blockquote: ({ node: _node, ...props }) => <blockquote className="my-3 border-l-2 border-line-2 pl-3 text-ink-3" {...props} />,
    hr: () => <hr className="my-5 border-line" />,
    strong: ({ node: _node, ...props }) => <strong className="font-semibold text-ink" {...props} />,
    code: ({ node: _node, className, ...props }) => <code className={cn("rounded bg-surface-3 px-1 py-0.5 font-mono text-[12.5px] text-ink", className)} {...props} />,
    pre: ({ node: _node, ...props }) => <pre className="my-3 overflow-x-auto rounded-lg border border-line bg-surface-2 p-3 [&_code]:bg-transparent [&_code]:p-0" {...props} />,
    a: ({ node: _node, href, children }) => {
      const safe = safeHref(href);
      if (!safe) return <span>{children}</span>;
      return (
        <a href={safe} target="_blank" rel="noopener noreferrer" className={cn("rounded-sm text-blue-300 underline underline-offset-2 hover:text-blue-200", focusRing)}>
          {children}<span className="sr-only">{newTab}</span>
        </a>
      );
    },
    img: ({ node: _node, src, alt }) => {
      const safe = safeHref(src);
      return safe ? <img src={safe} alt={alt || ""} loading="lazy" className="my-3 h-auto max-w-full rounded-lg border border-line" /> : null;
    },
  };
}

function LessonBody({ lesson, level }) {
  const { t } = useTranslation("portal");
  const newTab = t("player.new_tab");
  const components = useMemo(() => markdownComponents(level, newTab), [level, newTab]);
  if (!lesson.body) return null;
  const plain = <div className="whitespace-pre-wrap break-words text-[14px] leading-6 text-ink-2">{lesson.body}</div>;
  if (lesson.body_format !== "markdown") return plain;
  return (
    <div className="break-words text-[14px] leading-6 text-ink-2">
      <Suspense fallback={plain}>
        <Markdown skipHtml components={components}>{lesson.body}</Markdown>
      </Suspense>
    </div>
  );
}

function LessonMedia({ lesson }) {
  const { t } = useTranslation("portal");
  const embed = lesson.type === "video" || lesson.video_url ? videoEmbed(lesson.video_url) : null;
  if (embed?.kind === "iframe") {
    return (
      <div className="aspect-video w-full overflow-hidden rounded-xl border border-line bg-black">
        <iframe
          title={t("player.video_title", { title: lesson.title })}
          src={embed.src}
          className="h-full w-full"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; picture-in-picture; fullscreen"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
        />
      </div>
    );
  }
  if (embed?.kind === "video") {
    return <video src={embed.src} controls preload="metadata" className="aspect-video w-full rounded-xl border border-line bg-black" />;
  }
  const href = embed?.kind === "link" ? safeHref(embed.src) : null;
  if (!href) return null;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={cn("inline-flex w-fit items-center gap-2 rounded-sm text-[13.5px] text-blue-300 hover:underline", focusRing)}>
      <PlayCircle aria-hidden="true" className="h-4 w-4" />{t("player.watch_video")}<span className="sr-only">{t("player.new_tab")}</span>
    </a>
  );
}

function LessonFiles({ files, level }) {
  const { t } = useTranslation("portal");
  const list = safeFiles(files);
  if (!list.length) return null;
  const Tag = headingTag(level);
  return (
    <div>
      <Tag className="eyebrow mb-2">{t("player.files")}</Tag>
      <ul className="divide-y divide-line rounded-xl border border-line">
        {list.map((f, i) => (
          <li key={`${f.href}-${i}`}>
            <a href={f.href} target="_blank" rel="noopener noreferrer" className={cn("flex min-h-11 items-center gap-2 px-4 py-2 text-[13.5px] text-ink-2 hover:bg-surface-2 hover:text-ink", focusRing)}>
              <Paperclip aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-4" />
              <span className="min-w-0 break-words">{f.name}</span>
              <span className="sr-only">{t("player.new_tab")}</span>
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

function lessonIcon(lesson, open, done) {
  if (!open) return Lock;
  if (done) return CheckCircle2;
  if (lesson.type === "video") return PlayCircle;
  if (lesson.type === "file") return Paperclip;
  if (lesson.type === "text") return FileText;
  return Circle;
}

/**
 * The course player: lesson list + the open lesson. Used by the member portal and reusable by staff for
 * "Preview as member" (preview: every lesson opens, nothing is tracked).
 *
 * Props:
 *   course            { id, title }
 *   modules           [{ id, title }] in order
 *   lessons           [{ id, title, type, module_id, video_url, body, body_format, files, unlocked?, unlocks_at?, drip_days? }]
 *   progress          Set of completed lesson ids
 *   onToggleComplete  async (lessonId, completed) => result; throw to show the error inline. Omit for read-only.
 *   onSelectLesson    (lessonId) => void. Omit to let the player keep the selection itself.
 *   selectedLessonId  the open lesson (falls back to the first open lesson not done yet)
 *   preview           staff preview
 *   headingLevel      level of the course title heading (lessons and modules sit one level below)
 */
export default function CoursePlayer({
  course,
  modules,
  lessons,
  progress,
  onToggleComplete,
  onSelectLesson,
  selectedLessonId = null,
  preview = false,
  headingLevel = 2,
}) {
  const { t, i18n } = useTranslation("portal");
  const done = useMemo(() => (progress instanceof Set ? progress : new Set(progress || [])), [progress]);
  const moduleLabel = t("player.module");
  const moreLabel = t("player.more_lessons");
  const groups = useMemo(() => groupLessons(modules, lessons, { module: moduleLabel, more: moreLabel }), [modules, lessons, moduleLabel, moreLabel]);
  // English keeps the browser's own date style (as before); another language formats dates in that language.
  const dateLocale = isEnglish(i18n.language) ? undefined : i18n.language;
  const unlockDate = (iso, opts) => formatUnlockDate(iso, { ...opts, locale: dateLocale });
  const ordered = useMemo(() => groups.flatMap((g) => g.lessons), [groups]);

  const controlled = typeof onSelectLesson === "function";
  const [ownSelection, setOwnSelection] = useState(null);
  const wanted = controlled ? selectedLessonId : ownSelection ?? selectedLessonId;
  const lesson = ordered.find((l) => l.id === wanted) || ordered.find((l) => l.id === defaultLessonId(ordered, done, preview)) || null;
  const select = (id) => { if (controlled) onSelectLesson(id); else setOwnSelection(id); };

  const [listOpen, setListOpen] = useState(false);
  const [pending, setPending] = useState(null); // { lessonId, kind: "continue" | "toggle" }
  const [failure, setFailure] = useState(null); // { lessonId, message, retry }
  const [announcement, setAnnouncement] = useState("");
  const headingRef = useRef(null);
  const listId = useId();
  const lessonHeadingId = useId();

  // A different lesson opened (list, Complete & Continue, browser Back): move focus to its title and bring it into
  // view when it is off screen (on phones the lesson list sits below the lesson).
  const shownId = lesson?.id;
  const firstShown = useRef(true);
  useEffect(() => {
    if (firstShown.current) { firstShown.current = false; return; }
    const el = headingRef.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    const top = el.getBoundingClientRect().top;
    if (top < 0 || top > window.innerHeight * 0.6) {
      const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      el.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
    }
  }, [shownId]);

  const { done: doneCount, total, pct } = progressOf(ordered, done);
  const open = lesson ? isLessonOpen(lesson, preview) : false;
  const isDone = lesson ? done.has(lesson.id) : false;
  const nextId = lesson ? nextUnlockedLessonId(ordered, lesson.id, preview) : null;
  const canTrack = typeof onToggleComplete === "function" && !preview;
  const busy = Boolean(pending && lesson && pending.lessonId === lesson.id);

  const setCompleted = async (target, completed, continueTo = null) => {
    setPending({ lessonId: target.id, kind: continueTo ? "continue" : "toggle" });
    setFailure(null);
    setAnnouncement(t("player.saving"));
    try {
      await onToggleComplete(target.id, completed);
      setAnnouncement(completed ? t("player.marked_complete", { title: target.title }) : t("player.marked_not_done", { title: target.title }));
      if (continueTo) select(continueTo);
    } catch (err) {
      setAnnouncement("");
      setFailure({ lessonId: target.id, message: err?.message || t("player.save_failed"), retry: () => setCompleted(target, completed, continueTo) });
    } finally {
      setPending(null);
    }
  };

  const CourseHeading = headingTag(headingLevel);
  const LessonHeading = headingTag(headingLevel + 1);
  const ModuleHeading = headingTag(headingLevel + 1);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <CourseHeading className="text-[18px] font-semibold leading-7 tracking-[-0.01em] text-ink">{course?.title || t("player.course")}</CourseHeading>
          {preview && <StatusPill tone="blue">{t("player.preview")}</StatusPill>}
        </div>
        {total > 0 && (
          <div className="flex max-w-md items-center gap-3">
            <ProgressBar value={pct} />
            <p className="shrink-0 text-[12px] tabular-nums text-ink-3">{t("player.done_count", { done: doneCount, total })}</p>
          </div>
        )}
      </div>

      {!ordered.length ? (
        <section className="panel"><EmptyState icon={FileText} title={t("player.empty_title")} body={t("player.empty_body")} /></section>
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-[300px_minmax(0,1fr)] lg:gap-6">
          {/* The lesson comes first in the page (and on phones); on large screens the list sits to its left. */}
          <section aria-labelledby={lessonHeadingId} className="panel flex min-w-0 flex-col gap-5 p-5 lg:col-start-2 lg:row-start-1">
            {lesson && (
              <>
                <div className="flex flex-col gap-1.5">
                  <LessonHeading
                    id={lessonHeadingId}
                    ref={headingRef}
                    tabIndex={-1}
                    className="rounded-sm text-[16px] font-semibold leading-6 text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                  >
                    {lesson.title}
                  </LessonHeading>
                  {preview && Number(lesson.drip_days) > 0 && (
                    <p className="text-[12.5px] text-ink-3">{t("player.drip_note", { count: Number(lesson.drip_days) })}</p>
                  )}
                </div>

                {!open ? (
                  <EmptyState
                    icon={Lock}
                    title={t("player.locked_title")}
                    body={unlockDate(lesson.unlocks_at) ? t("player.opens_on", { date: unlockDate(lesson.unlocks_at) }) : t("player.opens_later")}
                  />
                ) : (
                  <>
                    <LessonMedia lesson={lesson} />
                    <LessonBody lesson={lesson} level={headingLevel + 2} />
                    <LessonFiles files={lesson.files} level={headingLevel + 2} />
                  </>
                )}

                {failure?.lessonId === lesson.id && (
                  <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2.5 text-[13px] text-red-200">
                    <span className="min-w-0 flex-1">{failure.message}</span>
                    <Button size="sm" variant="outline" onClick={failure.retry}>{t("player.try_again")}</Button>
                  </div>
                )}

                {open && (canTrack || nextId) && (
                  <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
                    {canTrack && !isDone && (
                      <Button onClick={() => setCompleted(lesson, true, nextId)} disabled={busy}>
                        {busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Check aria-hidden="true" />}
                        {nextId ? t("player.complete_continue") : t("player.mark_complete")}
                      </Button>
                    )}
                    {(!canTrack || isDone) && nextId && (
                      <Button variant={canTrack ? "default" : "outline"} onClick={() => select(nextId)} disabled={busy}>
                        {t("player.next_lesson")}<ArrowRight aria-hidden="true" />
                      </Button>
                    )}
                    {canTrack && isDone && (
                      <Button variant="outline" onClick={() => setCompleted(lesson, false)} disabled={busy}>
                        {busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
                        {t("player.mark_not_done")}
                      </Button>
                    )}
                    {canTrack && isDone && !nextId && <span className="text-[12.5px] text-ink-3">{t("player.lesson_finished")}</span>}
                  </div>
                )}
              </>
            )}
            <p aria-live="polite" className="sr-only">{announcement}</p>
          </section>

          <div className="flex min-w-0 flex-col gap-2 lg:sticky lg:top-6 lg:col-start-1 lg:row-start-1">
            <button
              type="button"
              aria-expanded={listOpen}
              aria-controls={listId}
              onClick={() => setListOpen((v) => !v)}
              className={cn("panel flex h-11 w-full items-center justify-between px-4 text-[13.5px] font-medium text-ink lg:hidden", focusRing)}
            >
              <span>{t("player.lessons_count", { n: ordered.length })}</span>
              <ChevronDown aria-hidden="true" className={cn("h-4 w-4 text-ink-3 transition-transform motion-reduce:transition-none", listOpen && "rotate-180")} />
            </button>
            <nav id={listId} aria-label={t("player.lessons")} className={cn("panel p-3 lg:block lg:max-h-[calc(100vh-3rem)] lg:overflow-y-auto", listOpen ? "block" : "hidden")}>
              {groups.map((g) => (
                <div key={g.id} className="mb-2 last:mb-0">
                  <ModuleHeading className="eyebrow px-2 py-1">{g.title}</ModuleHeading>
                  <ul>
                    {g.lessons.map((l) => {
                      const active = lesson?.id === l.id;
                      const lOpen = isLessonOpen(l, preview);
                      const lDone = done.has(l.id);
                      const Icon = lessonIcon(l, lOpen, lDone);
                      const opens = !lOpen ? unlockDate(l.unlocks_at, { short: true }) : "";
                      return (
                        <li key={l.id}>
                          <button
                            type="button"
                            onClick={() => { select(l.id); setListOpen(false); }}
                            aria-current={active ? "page" : undefined}
                            className={cn(
                              "flex min-h-9 w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] transition-colors",
                              focusRing,
                              active ? "bg-surface-4 text-ink" : "text-ink-2 hover:bg-surface-2",
                            )}
                          >
                            <Icon aria-hidden="true" className={cn("h-3.5 w-3.5 shrink-0", lDone && lOpen ? "text-emerald-400" : "text-ink-4")} />
                            <span className="min-w-0 flex-1 truncate">{l.title}</span>
                            {lDone && <span className="sr-only">{t("player.completed")}</span>}
                            {!lOpen && <span className="shrink-0 text-[11.5px] text-ink-4">{opens ? t("player.opens", { date: opens }) : t("player.locked")}</span>}
                            {preview && Number(l.drip_days) > 0 && <span className="shrink-0 text-[11.5px] tabular-nums text-ink-4">{t("player.day", { day: Number(l.drip_days) })}</span>}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </nav>
          </div>
        </div>
      )}
    </div>
  );
}
