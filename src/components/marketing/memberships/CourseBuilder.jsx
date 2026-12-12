import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { DragDropContext, Draggable, Droppable } from "@hello-pangea/dnd";
import {
  ArrowDown, ArrowLeft, ArrowUp, Eye, FileText, Film, GripVertical, ImagePlus, Library, Paperclip, Pencil, Plus, Trash2, X,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Section, EmptyState, StatusPill, Field, NativeSelect, FormDialog, Segmented } from "@/components/app/kit";
import { SkeletonLines, SkeletonList } from "@/components/ui/skeleton";
import { confirmAction, promptText } from "@/components/app/confirm";
import LockedButton from "@/components/access/LockedButton";
import MediaPicker from "@/components/marketing/MediaPicker";
import CoursePlayer from "@/pages/portal/CoursePlayer";
import { cn } from "@/lib/utils";
import { listDocs, createDoc, patchDoc, reorder, moveLessonToModule, deleteContent } from "./membershipsApi";
import { byOrder, dq, sq, isHttpsUrl, fileNameFromUrl, validateLesson } from "./membershipsModel";
import { useTranslation } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";

// The Markdown parser only downloads when someone opens the preview.
const ReactMarkdown = lazy(() => import("react-markdown"));

const TYPE_ICON = { video: Film, text: FileText, file: Paperclip };
const LESSON_TYPES = ["video", "text", "file"];
const EMPTY_LESSON = { title: "", type: "video", video_url: "", body: "", body_format: "plain", files: [], drip_days: "", module_id: "" };
const LOCK_KEY = "settings:memberships";
const UNASSIGNED = "__unassigned";

const detailsOf = (c) => ({ title: c.title || "", description: c.description || "", cover_url: c.cover_url || "", status: c.status || "draft" });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** 36px icon button whose label names the item ("Delete lesson ‘Intro’"). */
function IconBtn({ label, onClick, disabled, children, danger }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "grid h-9 w-9 shrink-0 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-surface-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:pointer-events-none disabled:opacity-30",
        danger ? "hover:text-red-300" : "hover:text-ink",
      )}
    >
      {children}
    </button>
  );
}

/** URL input + "Media" button with a real label → input association (Field would label the wrapper). */
function UrlField({ label, hint, required, value, onChange, onPick, pickIcon: PickIcon, pickLabel, disabled, invalid }) {
  const { t } = useTranslation("marketing");
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errId = invalid ? `${id}-err` : undefined;
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-[12.5px] font-medium text-ink-2">
        {label}
        {required ? <span aria-hidden="true" className="ml-0.5 text-red-400">*</span> : null}
      </label>
      <div className="flex gap-2">
        <Input
          id={id}
          type="url"
          inputMode="url"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="https://"
          disabled={disabled}
          required={required}
          aria-invalid={invalid || undefined}
          aria-describedby={[hintId, errId].filter(Boolean).join(" ") || undefined}
        />
        <Button type="button" variant="outline" className="h-9 shrink-0" onClick={onPick} disabled={disabled} aria-label={pickLabel}>
          <PickIcon aria-hidden="true" />{t("memberships.course.media")}
        </Button>
      </div>
      {hint ? <p id={hintId} className="text-[12px] text-ink-3">{hint}</p> : null}
      {invalid ? <p id={errId} role="alert" className="text-[12px] text-red-400">{t("memberships.course.useHttps")}</p> : null}
    </div>
  );
}

const mdComponents = {
  a: ({ node: _node, href, children }) => (isHttpsUrl(href) || /^http:\/\//i.test(href || "")
    ? <a href={href} target="_blank" rel="noopener noreferrer" className="text-blue-300 underline underline-offset-2">{children}</a>
    : <span>{children}</span>),
  img: ({ node: _node, src, alt }) => (isHttpsUrl(src) ? <img src={src} alt={alt || ""} className="my-2 h-auto max-w-full rounded-lg border border-line" /> : null),
  h1: ({ node: _node, ...p }) => <p className="mt-3 mb-1.5 text-[16px] font-semibold text-ink first:mt-0" {...p} />,
  h2: ({ node: _node, ...p }) => <p className="mt-3 mb-1.5 text-[15px] font-semibold text-ink first:mt-0" {...p} />,
  h3: ({ node: _node, ...p }) => <p className="mt-3 mb-1 text-[14px] font-semibold text-ink first:mt-0" {...p} />,
  p: ({ node: _node, ...p }) => <p className="my-2 first:mt-0 last:mb-0" {...p} />,
  ul: ({ node: _node, ...p }) => <ul className="my-2 list-disc space-y-1 pl-5" {...p} />,
  ol: ({ node: _node, ...p }) => <ol className="my-2 list-decimal space-y-1 pl-5" {...p} />,
  blockquote: ({ node: _node, ...p }) => <blockquote className="my-2 border-l-2 border-line-2 pl-3 text-ink-3" {...p} />,
  code: ({ node: _node, className, ...p }) => <code className={cn("rounded bg-surface-3 px-1 py-0.5 font-mono text-[12.5px] text-ink", className)} {...p} />,
};

/** Course editor: details, modules and lessons (drag or arrow to reorder, move between modules, edit, delete). */
export default function CourseBuilder({ accountId, agencyId, course, canEdit = true, canDelete = true, onBack, onChanged }) {
  const { t } = useTranslation("marketing");
  const lessonCount = (count) => t("memberships.course.lessons", { count, n: formatNumber(count) });
  const [details, setDetails] = useState(() => detailsOf(course));
  const [savedDetails, setSavedDetails] = useState(() => detailsOf(course));
  const [modules, setModules] = useState([]);
  const [lessons, setLessons] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [savingDetails, setSavingDetails] = useState(false);
  const [moving, setMoving] = useState(false);
  const [editing, setEditing] = useState(null); // { lesson|null, moduleId }
  const [lessonForm, setLessonForm] = useState(EMPTY_LESSON);
  const [lessonInitial, setLessonInitial] = useState(EMPTY_LESSON);
  const [bodyView, setBodyView] = useState("write");
  const [savingLesson, setSavingLesson] = useState(false);
  const [picker, setPicker] = useState(null); // "video" | "file" | "cover"
  const [previewOpen, setPreviewOpen] = useState(false);
  const movingRef = useRef(false);

  const load = useCallback(async () => {
    setLoadError("");
    try {
      const [m, l] = await Promise.all([
        listDocs("CourseModule", { sub_account_id: accountId, course_id: course.id }),
        listDocs("Lesson", { sub_account_id: accountId, course_id: course.id }),
      ]);
      setModules(m.sort(byOrder));
      setLessons(l.sort(byOrder));
    } catch (e) {
      setLoadError(e.message || "Could not load modules and lessons.");
    } finally {
      setLoading(false);
    }
  }, [accountId, course.id]);

  useEffect(() => { load(); }, [load]);

  const tenant = { sub_account_id: accountId, agency_id: agencyId || null, course_id: course.id };
  const moduleIds = useMemo(() => new Set(modules.map((m) => m.id)), [modules]);
  const lessonsIn = useCallback((moduleId) => (
    moduleId === UNASSIGNED
      ? lessons.filter((l) => !moduleIds.has(l.module_id)).sort(byOrder)
      : lessons.filter((l) => l.module_id === moduleId).sort(byOrder)
  ), [lessons, moduleIds]);
  const unassigned = lessonsIn(UNASSIGNED);

  const detailsDirty = canEdit && !same(details, savedDetails);
  const lessonDirty = Boolean(editing) && canEdit && !same(lessonForm, lessonInitial);

  // Unsaved-changes guard for reloads / closing the tab.
  useEffect(() => {
    if (!detailsDirty && !lessonDirty) return undefined;
    const onBeforeUnload = (e) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [detailsDirty, lessonDirty]);

  const goBack = async () => {
    if (detailsDirty) {
      const ok = await confirmAction({
        title: t("memberships.course.leaveTitle"),
        description: t("memberships.course.leaveBody"),
        confirmText: t("memberships.course.discard"),
        cancelText: t("memberships.course.keepEditing"),
        tone: "danger",
      });
      if (!ok) return;
    }
    onBack?.();
  };

  const saveDetails = async () => {
    const title = details.title.trim();
    if (!title) { toast.error(t("memberships.course.needTitle")); return; }
    if (details.cover_url.trim() && !isHttpsUrl(details.cover_url)) { toast.error(t("memberships.course.coverHttps")); return; }
    setSavingDetails(true);
    try {
      const next = { ...details, title, cover_url: details.cover_url.trim() };
      await patchDoc("Course", course.id, next);
      setDetails(next);
      setSavedDetails(next);
      toast.success(t("memberships.course.saved"));
      onChanged?.();
    } catch (e) { toast.error(e.message || t("memberships.course.saveFailed")); } finally { setSavingDetails(false); }
  };

  const addModule = async () => {
    const title = await promptText({ title: t("memberships.course.addModule"), label: t("memberships.course.moduleName"), placeholder: t("memberships.course.modulePlaceholder"), confirmText: t("memberships.course.addModule") });
    if (!title) return;
    try {
      const id = await createDoc("CourseModule", { ...tenant, title, order: modules.length });
      setModules((list) => [...list, { id, ...tenant, title, order: list.length }]);
      toast.success(t("memberships.course.moduleAdded", { name: dq(title) }));
    } catch (e) { toast.error(e.message || t("memberships.course.moduleAddFailed")); }
  };

  const renameModule = async (m) => {
    const title = await promptText({ title: t("memberships.course.renameModule", { name: dq(m.title) }), label: t("memberships.course.moduleName"), defaultValue: m.title, confirmText: t("common:actions.save") });
    if (!title || title === m.title) return;
    try {
      await patchDoc("CourseModule", m.id, { title });
      setModules((list) => list.map((x) => (x.id === m.id ? { ...x, title } : x)));
    } catch (e) { toast.error(e.message || t("memberships.course.renameFailed")); }
  };

  const deleteModule = async (m) => {
    const inside = lessonsIn(m.id);
    const ok = await confirmAction({
      title: t("memberships.course.deleteModuleTitle", { name: dq(m.title) }),
      description: inside.length
        ? t("memberships.course.deleteModuleBody", { lessons: lessonCount(inside.length) })
        : t("memberships.course.deleteModuleEmpty"),
      confirmText: t("memberships.course.deleteModule"),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await deleteContent(accountId, "module", m.id);
      toast.success(t("memberships.course.moduleDeleted", { name: dq(m.title) }));
      await load();
      onChanged?.();
    } catch (e) { toast.error(e.message || t("memberships.course.moduleDeleteFailed")); }
  };

  const deleteLesson = async (l) => {
    const ok = await confirmAction({
      title: t("memberships.course.deleteLessonTitle", { name: dq(l.title) }),
      description: t("memberships.course.deleteLessonBody"),
      confirmText: t("memberships.course.deleteLesson"),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await deleteContent(accountId, "lesson", l.id);
      setLessons((list) => list.filter((x) => x.id !== l.id));
      toast.success(t("memberships.course.lessonDeleted", { name: dq(l.title) }));
      onChanged?.();
    } catch (e) { toast.error(e.message || t("memberships.course.lessonDeleteFailed")); }
  };

  /** Run one reorder write at a time; optimistic list first, reload on failure. */
  const runMove = async (apply, write) => {
    if (movingRef.current) return;
    movingRef.current = true;
    setMoving(true);
    apply();
    try {
      await write();
    } catch (e) {
      toast.error(e.message || t("memberships.course.orderFailed"));
      await load();
    } finally {
      movingRef.current = false;
      setMoving(false);
    }
  };

  const moveModule = (from, to) => {
    if (to < 0 || to >= modules.length || from === to) return;
    const before = modules;
    return runMove(
      () => setModules((list) => { const next = [...list]; const [it] = next.splice(from, 1); next.splice(to, 0, it); return next.map((x, i) => ({ ...x, order: i })); }),
      async () => setModules(await reorder("CourseModule", before, from, to)),
    );
  };

  const replaceLessons = (updated) => {
    const ids = new Set(updated.map((l) => l.id));
    setLessons((list) => [...list.filter((l) => !ids.has(l.id)), ...updated]);
  };

  const moveLesson = (moduleId, from, to) => {
    const list = lessonsIn(moduleId);
    if (to < 0 || to >= list.length || from === to) return;
    return runMove(
      () => { const next = [...list]; const [it] = next.splice(from, 1); next.splice(to, 0, it); replaceLessons(next.map((x, i) => ({ ...x, order: i }))); },
      async () => replaceLessons(await reorder("Lesson", list, from, to)),
    );
  };

  const moveLessonAcross = (lesson, fromModuleId, toModuleId, toIndex) => {
    const source = lessonsIn(fromModuleId);
    const target = lessonsIn(toModuleId);
    return runMove(
      () => {
        const t = target.filter((l) => l.id !== lesson.id);
        t.splice(Math.min(toIndex, t.length), 0, { ...lesson, module_id: toModuleId });
        replaceLessons([...source.filter((l) => l.id !== lesson.id).map((x, i) => ({ ...x, order: i })), ...t.map((x, i) => ({ ...x, order: i }))]);
      },
      async () => {
        const res = await moveLessonToModule(lesson, source, target, toModuleId, toIndex);
        replaceLessons([...res.source, ...res.target]);
      },
    );
  };

  const onDragEnd = ({ source, destination, type, draggableId }) => {
    if (!destination || !canEdit) return;
    if (type === "MODULE") { moveModule(source.index, destination.index); return; }
    const from = source.droppableId.replace(/^lessons:/, "");
    const to = destination.droppableId.replace(/^lessons:/, "");
    if (from === to) { moveLesson(from, source.index, destination.index); return; }
    if (to === UNASSIGNED) return;
    const lesson = lessons.find((l) => `l:${l.id}` === draggableId);
    if (lesson) moveLessonAcross(lesson, from, to, destination.index);
  };

  const openLesson = (moduleId, lesson = null) => {
    const form = lesson
      ? { ...EMPTY_LESSON, ...lesson, body_format: lesson.body_format === "markdown" ? "markdown" : "plain", files: lesson.files || [], drip_days: lesson.drip_days ?? "", module_id: moduleIds.has(lesson.module_id) ? lesson.module_id : "" }
      : { ...EMPTY_LESSON, module_id: moduleId };
    const clean = { title: form.title, type: form.type, video_url: form.video_url || "", body: form.body || "", body_format: form.body_format, files: form.files, drip_days: form.drip_days, module_id: form.module_id };
    setEditing({ lesson, moduleId });
    setLessonForm(clean);
    setLessonInitial(clean);
    setBodyView("write");
  };

  const closeLesson = async () => {
    if (lessonDirty) {
      const ok = await confirmAction({
        title: t("memberships.course.discardLessonTitle"),
        description: t("memberships.course.discardLessonBody"),
        confirmText: t("memberships.course.discard"),
        cancelText: t("memberships.course.keepEditing"),
        tone: "danger",
      });
      if (!ok) return;
    }
    setEditing(null);
  };

  const saveLesson = async () => {
    const f = lessonForm;
    const problem = validateLesson(f);
    if (problem) { toast.error(problem); return; }
    if (!f.module_id || !moduleIds.has(f.module_id)) { toast.error(t("memberships.course.needModule")); return; }
    const drip = f.drip_days === "" ? null : Math.max(0, Math.floor(Number(f.drip_days)));
    const data = {
      title: f.title.trim(), type: f.type, video_url: f.type === "video" ? f.video_url.trim() : "", body: f.body, body_format: f.body_format === "markdown" ? "markdown" : "plain",
      files: f.files.map((x) => ({ name: x.name, url: x.url.trim() })), drip_days: Number.isFinite(drip) && drip > 0 ? drip : null,
    };
    setSavingLesson(true);
    try {
      const prev = editing.lesson;
      if (prev) {
        const moved = prev.module_id !== f.module_id;
        if (moved) {
          const res = await moveLessonToModule({ ...prev, ...data }, lessonsIn(moduleIds.has(prev.module_id) ? prev.module_id : UNASSIGNED), lessonsIn(f.module_id), f.module_id, lessonsIn(f.module_id).length);
          await patchDoc("Lesson", prev.id, data);
          replaceLessons([...res.source, ...res.target.map((l) => (l.id === prev.id ? { ...l, ...data } : l))]);
        } else {
          await patchDoc("Lesson", prev.id, data);
          replaceLessons([{ ...prev, ...data }]);
        }
        toast.success(moved ? t("memberships.course.savedMoved", { name: dq(modules.find((m) => m.id === f.module_id)?.title) }) : t("memberships.course.lessonSaved"));
      } else {
        const order = lessonsIn(f.module_id).length;
        const id = await createDoc("Lesson", { ...tenant, ...data, module_id: f.module_id, order });
        setLessons((list) => [...list, { id, ...tenant, ...data, module_id: f.module_id, order }]);
        toast.success(t("memberships.course.lessonAdded", { name: dq(data.title) }));
      }
      setEditing(null);
      onChanged?.();
    } catch (e) { toast.error(e.message || t("memberships.course.lessonSaveFailed")); } finally { setSavingLesson(false); }
  };

  const onPicked = (file) => {
    if (!isHttpsUrl(file?.url)) { toast.error(t("memberships.course.fileNoHttps")); return; }
    if (picker === "video") setLessonForm((f) => ({ ...f, video_url: file.url }));
    if (picker === "file") setLessonForm((f) => ({ ...f, files: [...f.files, { name: file.name || fileNameFromUrl(file.url), url: file.url }] }));
    if (picker === "cover") setDetails((d) => ({ ...d, cover_url: file.url }));
  };

  const addFileUrl = async () => {
    const url = await promptText({ title: t("memberships.course.addFileLink"), label: t("memberships.course.fileUrl"), placeholder: "https://", inputType: "url", confirmText: t("memberships.course.addFile") });
    if (!url) return;
    if (!isHttpsUrl(url)) { toast.error(t("memberships.course.enterHttps")); return; }
    setLessonForm((f) => ({ ...f, files: [...f.files, { name: fileNameFromUrl(url), url: url.trim() }] }));
  };

  const ro = !canEdit;
  const lockedSmall = (label, icon, text) => (
    <LockedButton size="sm" icon={icon} accountId={accountId} requestKey={LOCK_KEY} label={label}>{text}</LockedButton>
  );
  const deleteLockedIcon = (label) => (
    <LockedButton variant="ghost" size="icon" iconOnly className="h-9 w-9" accountId={accountId} requestKey={LOCK_KEY} label={label} />
  );
  const previewModules = useMemo(() => modules.map((m) => ({ id: m.id, title: m.title })), [modules]);
  const previewLessons = useMemo(() => {
    const pos = new Map(modules.map((m, i) => [m.id, i]));
    return [...lessons]
      .sort((a, b) => (pos.get(a.module_id) ?? 1e9) - (pos.get(b.module_id) ?? 1e9) || byOrder(a, b))
      .map((l) => ({ ...l, unlocked: true }));
  }, [lessons, modules]);
  const previewProgress = useMemo(() => new Set(), []);

  const renderLesson = (l, li, list, moduleId) => {
    const Icon = TYPE_ICON[l.type] || FileText;
    return (
      <Draggable key={l.id} draggableId={`l:${l.id}`} index={li} isDragDisabled={ro || moving}>
        {(dp, snap) => (
          <li
            ref={dp.innerRef}
            {...dp.draggableProps}
            className={cn("flex min-h-11 flex-wrap items-center gap-x-1.5 gap-y-1 rounded-lg px-1.5 py-1 hover:bg-surface-2", snap.isDragging && "bg-surface-3 shadow-lg ring-1 ring-line-2")}
          >
            {!ro && (
              <span {...dp.dragHandleProps} aria-label={t("memberships.course.dragLesson", { name: sq(l.title) })} className="grid h-9 w-6 shrink-0 cursor-grab place-items-center rounded text-ink-4 hover:text-ink-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
                <GripVertical aria-hidden="true" className="h-4 w-4" />
              </span>
            )}
            <Icon aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-4" />
            <span className="sr-only">{t(`memberships.course.typeLesson.${LESSON_TYPES.includes(l.type) ? l.type : "text"}`)}</span>
            <button
              type="button"
              onClick={() => openLesson(moduleId, l)}
              className="mr-auto min-w-0 flex-1 basis-40 break-words rounded py-1.5 text-left text-[13px] text-ink-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
            >
              {l.title}
            </button>
            {l.drip_days ? <StatusPill tone="amber">{t("memberships.course.day", { day: l.drip_days })}</StatusPill> : null}
            {l.body_format === "markdown" ? <StatusPill>Markdown{/* i18n-ignore */}</StatusPill> : null}
            <div className="flex items-center">
              {!ro && moduleId !== UNASSIGNED && (
                <>
                  <IconBtn label={t("memberships.course.lessonUp", { name: sq(l.title) })} disabled={li === 0 || moving} onClick={() => moveLesson(moduleId, li, li - 1)}><ArrowUp className="h-4 w-4" aria-hidden="true" /></IconBtn>
                  <IconBtn label={t("memberships.course.lessonDown", { name: sq(l.title) })} disabled={li === list.length - 1 || moving} onClick={() => moveLesson(moduleId, li, li + 1)}><ArrowDown className="h-4 w-4" aria-hidden="true" /></IconBtn>
                </>
              )}
              <IconBtn label={`${ro ? "View" : "Edit"} lesson ${sq(l.title)}`} onClick={() => openLesson(moduleId, l)}>{ro ? <Eye className="h-4 w-4" aria-hidden="true" /> : <Pencil className="h-4 w-4" aria-hidden="true" />}</IconBtn>
              {canDelete
                ? <IconBtn label={t("memberships.course.deleteLessonOne", { name: sq(l.title) })} danger onClick={() => deleteLesson(l)}><Trash2 className="h-4 w-4" aria-hidden="true" /></IconBtn>
                : deleteLockedIcon(`Delete lesson ${sq(l.title)}`)}
            </div>
          </li>
        )}
      </Draggable>
    );
  };

  const renderLessonList = (moduleId, list) => (
    <Droppable droppableId={`lessons:${moduleId}`} type="LESSON" isDropDisabled={ro || moduleId === UNASSIGNED}>
      {(lp, lsnap) => (
        <ul ref={lp.innerRef} {...lp.droppableProps} className={cn("mt-2 flex min-h-2 flex-col gap-0.5 rounded-lg sm:pl-5", lsnap.isDraggingOver && "bg-primary/5 ring-1 ring-primary/30")}>
          {list.map((l, li) => renderLesson(l, li, list, moduleId))}
          {lp.placeholder}
          {list.length === 0 && !lsnap.isDraggingOver && <li className="px-2 py-1.5 text-[12.5px] text-ink-4">{t("memberships.course.noLessons")}</li>}
        </ul>
      )}
    </Droppable>
  );

  const modulesList = (
    <DragDropContext onDragEnd={onDragEnd}>
      <Droppable droppableId="modules" type="MODULE" isDropDisabled={ro}>
        {(p) => (
          <ol ref={p.innerRef} {...p.droppableProps} className="divide-y divide-line border-t border-line">
            {modules.map((m, mi) => {
              const inside = lessonsIn(m.id);
              return (
                <Draggable key={m.id} draggableId={`m:${m.id}`} index={mi} isDragDisabled={ro || moving}>
                  {(dp, snap) => (
                    <li ref={dp.innerRef} {...dp.draggableProps} className={cn("bg-surface-1 px-3 py-3 sm:px-5", snap.isDragging && "rounded-xl shadow-xl ring-1 ring-line-2")}>
                      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                        {!ro && (
                          <span {...dp.dragHandleProps} aria-label={t("memberships.course.dragModule", { name: sq(m.title) })} className="grid h-9 w-6 shrink-0 cursor-grab place-items-center rounded text-ink-4 hover:text-ink-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
                            <GripVertical aria-hidden="true" className="h-4 w-4" />
                          </span>
                        )}
                        <span className="text-[12px] tabular-nums text-ink-4">{mi + 1}</span>
                        <h3 className="mr-auto min-w-0 flex-1 basis-40 break-words text-[13.5px] font-semibold text-ink">
                          {m.title}
                          <span className="ml-2 text-[12px] font-normal text-ink-4">{lessonCount(inside.length)}</span>
                        </h3>
                        <div className="flex items-center">
                          {!ro && (
                            <>
                              <IconBtn label={t("memberships.course.moduleUp", { name: sq(m.title) })} disabled={mi === 0 || moving} onClick={() => moveModule(mi, mi - 1)}><ArrowUp className="h-4 w-4" aria-hidden="true" /></IconBtn>
                              <IconBtn label={t("memberships.course.moduleDown", { name: sq(m.title) })} disabled={mi === modules.length - 1 || moving} onClick={() => moveModule(mi, mi + 1)}><ArrowDown className="h-4 w-4" aria-hidden="true" /></IconBtn>
                              <IconBtn label={t("memberships.course.renameModuleOne", { name: sq(m.title) })} onClick={() => renameModule(m)}><Pencil className="h-4 w-4" aria-hidden="true" /></IconBtn>
                            </>
                          )}
                          {canDelete
                            ? <IconBtn label={t("memberships.course.deleteModuleOne", { name: sq(m.title) })} danger onClick={() => deleteModule(m)}><Trash2 className="h-4 w-4" aria-hidden="true" /></IconBtn>
                            : deleteLockedIcon(`Delete module ${sq(m.title)}`)}
                        </div>
                      </div>
                      {renderLessonList(m.id, inside)}
                      <div className="mt-1 sm:pl-5">
                        {ro
                          ? null
                          : <Button variant="ghost" size="sm" className="h-9" onClick={() => openLesson(m.id)} aria-label={t("memberships.course.addLessonTo", { name: sq(m.title) })}><Plus aria-hidden="true" />{t("memberships.course.addLesson")}</Button>}
                      </div>
                    </li>
                  )}
                </Draggable>
              );
            })}
            {p.placeholder}
          </ol>
        )}
      </Droppable>
      {unassigned.length > 0 && (
        <div className="border-t border-line px-3 py-3 sm:px-5">
          <h3 className="text-[13.5px] font-semibold text-ink">{t("memberships.course.unassigned")}</h3>
          <p className="text-[12px] text-ink-3">{t("memberships.course.unassignedBody")}</p>
          {renderLessonList(UNASSIGNED, unassigned)}
        </div>
      )}
    </DragDropContext>
  );

  const textLesson = lessonForm.type === "text";
  const videoInvalid = lessonForm.type === "video" && lessonForm.video_url.trim() !== "" && !isHttpsUrl(lessonForm.video_url);
  const coverInvalid = details.cover_url.trim() !== "" && !isHttpsUrl(details.cover_url);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="sm" className="h-9" onClick={goBack}><ArrowLeft aria-hidden="true" />{t("memberships.course.allCourses")}</Button>
        <div className="ml-auto flex items-center gap-2">
          {detailsDirty && <span className="text-[12px] text-amber-300" role="status">{t("memberships.course.unsaved")}</span>}
          <Button variant="outline" size="sm" className="h-9" onClick={() => setPreviewOpen(true)} disabled={loading}><Eye aria-hidden="true" />{t("memberships.course.previewAsMember")}</Button>
        </div>
      </div>

      <Section
        title={t("memberships.course.details")}
        actions={canEdit
          ? <Button size="sm" onClick={saveDetails} disabled={savingDetails || !detailsDirty}>{savingDetails ? t("memberships.course.saving") : t("memberships.course.save")}</Button>
          : lockedSmall("Edit memberships", null, t("memberships.course.save"))}
      >
        <div className="grid gap-4 md:grid-cols-2">
          <Field label={t("memberships.course.title")} required>
            <Input value={details.title} onChange={(e) => setDetails({ ...details, title: e.target.value })} autoComplete="off" disabled={ro} />
          </Field>
          <Field label={t("memberships.offers.status")} hint={t("memberships.course.statusHint")}>
            <NativeSelect value={details.status} onChange={(e) => setDetails({ ...details, status: e.target.value })} disabled={ro}>
              <option value="draft">{t("memberships.status.draft")}</option>
              <option value="published">{t("memberships.status.published")}</option>
            </NativeSelect>
          </Field>
          <Field label={t("memberships.offers.description")} className="md:col-span-2">
            <Textarea rows={3} value={details.description} onChange={(e) => setDetails({ ...details, description: e.target.value })} disabled={ro} />
          </Field>
          <div className="md:col-span-2">
            <UrlField
              label={t("memberships.course.cover")}
              value={details.cover_url}
              onChange={(v) => setDetails({ ...details, cover_url: v })}
              onPick={() => setPicker("cover")}
              pickIcon={ImagePlus}
              pickLabel={t("memberships.course.coverPick")}
              disabled={ro}
              invalid={coverInvalid}
            />
          </div>
        </div>
      </Section>

      <Section
        title={t("memberships.course.modules")}
        description={ro ? t("memberships.course.modulesBodyRo") : t("memberships.course.modulesBody")}
        actions={canEdit
          ? <Button size="sm" variant="outline" onClick={addModule}><Plus aria-hidden="true" />{t("memberships.course.addModule")}</Button>
          : lockedSmall("Edit memberships", Plus, t("memberships.course.addModule"))}
        flush
      >
        {moving && <p className="sr-only" role="status">{t("memberships.course.savingOrder")}</p>}
        {loading ? (
          <SkeletonList rows={4} avatar={false} label={t("common:status.loading")} />
        ) : loadError ? (
          <EmptyState compact icon={Library} title={t("memberships.course.loadFailed")} body={loadError} action={<Button size="sm" onClick={() => { setLoading(true); load(); }}>{t("common:actions.try_again")}</Button>} />
        ) : modules.length === 0 && unassigned.length === 0 ? (
          <EmptyState
            compact
            icon={Library}
            title={t("memberships.course.noModules")}
            body={t("memberships.course.noModulesBody")}
            action={canEdit ? <Button size="sm" onClick={addModule}><Plus aria-hidden="true" />{t("memberships.course.addModule")}</Button> : null}
          />
        ) : modulesList}
      </Section>

      <FormDialog
        open={Boolean(editing)}
        onOpenChange={(o) => { if (!o) closeLesson(); }}
        title={ro ? t("memberships.detail.lesson") : editing?.lesson ? t("memberships.course.editLesson", { name: dq(editing.lesson.title) }) : t("memberships.course.addLesson")}
        onSubmit={ro ? undefined : saveLesson}
        submitting={savingLesson}
        submitDisabled={!lessonDirty && Boolean(editing?.lesson)}
        submitText={editing?.lesson ? t("memberships.course.saveLesson") : t("memberships.course.addLesson")}
        cancelText={ro ? t("common:actions.close") : t("common:actions.cancel")}
        size="lg"
      >
        <fieldset disabled={ro} className="flex min-w-0 flex-col gap-4">
          <Field label={t("memberships.course.title")} required>
            <Input value={lessonForm.title} onChange={(e) => setLessonForm({ ...lessonForm, title: e.target.value })} autoComplete="off" />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t("memberships.course.module")} required hint={editing?.lesson && lessonForm.module_id !== (editing.lesson.module_id || "") ? t("memberships.course.movesHint") : undefined}>
              <NativeSelect value={lessonForm.module_id} onChange={(e) => setLessonForm({ ...lessonForm, module_id: e.target.value })}>
                {!lessonForm.module_id && <option value="">{t("memberships.course.chooseModule")}</option>}
                {modules.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}
              </NativeSelect>
            </Field>
            <Field label={t("memberships.course.lessonType")}>
              <NativeSelect value={lessonForm.type} onChange={(e) => setLessonForm({ ...lessonForm, type: e.target.value })}>
                <option value="video">{t("memberships.course.types.video")}</option>
                <option value="text">{t("memberships.course.types.text")}</option>
                <option value="file">{t("memberships.course.types.file")}</option>
              </NativeSelect>
            </Field>
            <Field label={t("memberships.course.unlockAfter")} hint={t("memberships.course.unlockHint")}>
              <Input type="number" min="0" inputMode="numeric" value={lessonForm.drip_days} onChange={(e) => setLessonForm({ ...lessonForm, drip_days: e.target.value })} />
            </Field>
          </div>
          {lessonForm.type === "video" && (
            <UrlField
              label={t("memberships.course.videoUrl")}
              hint={t("memberships.course.videoHint")}
              required
              value={lessonForm.video_url}
              onChange={(v) => setLessonForm({ ...lessonForm, video_url: v })}
              onPick={() => setPicker("video")}
              pickIcon={Film}
              pickLabel={t("memberships.course.videoPick")}
              disabled={ro}
              invalid={videoInvalid}
            />
          )}
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span id="lesson-body-label" className="mr-auto text-[12.5px] font-medium text-ink-2">{textLesson ? t("memberships.course.lessonText") : t("memberships.course.notes")}</span>
              <label className="flex h-8 items-center gap-2 text-[12.5px] text-ink-2">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-blue-600"
                  checked={lessonForm.body_format === "markdown"}
                  onChange={(e) => { setLessonForm({ ...lessonForm, body_format: e.target.checked ? "markdown" : "plain" }); if (!e.target.checked) setBodyView("write"); }}
                />
                {t("memberships.course.markdown")}
              </label>
              {lessonForm.body_format === "markdown" && (
                <Segmented aria-label={t("memberships.course.textView")} items={[{ key: "write", label: t("memberships.course.write") }, { key: "preview", label: t("memberships.offers.preview") }]} value={bodyView} onChange={setBodyView} />
              )}
            </div>
            {bodyView === "preview" && lessonForm.body_format === "markdown" ? (
              <div aria-labelledby="lesson-body-label" role="region" className="min-h-24 break-words rounded-lg border border-line bg-surface-2 px-3 py-2 text-[13.5px] leading-6 text-ink-2">
                {lessonForm.body.trim()
                  ? <Suspense fallback={<SkeletonLines lines={3} label={t("memberships.course.loadingPreview")} className="py-1.5" />}><ReactMarkdown skipHtml components={mdComponents}>{lessonForm.body}</ReactMarkdown></Suspense>
                  : <p className="text-ink-4">{t("memberships.course.nothingToPreview")}</p>}
              </div>
            ) : (
              <Textarea
                aria-labelledby="lesson-body-label"
                aria-describedby={lessonForm.body_format === "markdown" ? "lesson-body-hint" : undefined}
                rows={textLesson ? 10 : 4}
                value={lessonForm.body}
                onChange={(e) => setLessonForm({ ...lessonForm, body: e.target.value })}
              />
            )}
            {lessonForm.body_format === "markdown" && (
              <p id="lesson-body-hint" className="text-[12px] text-ink-3">{t("memberships.course.markdownHint")}</p>
            )}
          </div>
          <div>
            <p className="mb-1.5 text-[12.5px] font-medium text-ink-2">{t("memberships.course.types.file")}</p>
            {lessonForm.files.length > 0 && (
              <ul className="mb-2 divide-y divide-line rounded-lg border border-line">
                {lessonForm.files.map((f, i) => (
                  <li key={`${f.url}-${i}`} className="flex min-h-11 flex-wrap items-center gap-2 px-3 py-1 text-[13px]">
                    <Paperclip aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-4" />
                    <span className="mr-auto min-w-0 flex-1 break-all text-ink-2">{f.name}</span>
                    {!isHttpsUrl(f.url) && <StatusPill tone="red">{t("memberships.course.needsHttps")}</StatusPill>}
                    {!ro && <IconBtn label={t("memberships.course.removeFile", { name: sq(f.name) })} danger onClick={() => setLessonForm((s) => ({ ...s, files: s.files.filter((_, j) => j !== i) }))}><X className="h-4 w-4" aria-hidden="true" /></IconBtn>}
                  </li>
                ))}
              </ul>
            )}
            {!ro && (
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" size="sm" className="h-9" onClick={() => setPicker("file")}><Paperclip aria-hidden="true" />{t("memberships.course.fromMedia")}</Button>
                <Button type="button" variant="ghost" size="sm" className="h-9" onClick={addFileUrl}><Plus aria-hidden="true" />{t("memberships.course.addLink")}</Button>
              </div>
            )}
          </div>
        </fieldset>
      </FormDialog>

      <FormDialog
        open={previewOpen}
        onOpenChange={setPreviewOpen}
        title={t("memberships.course.previewTitle", { name: details.title || course.title || t("memberships.course.course") })}
        description={savedDetails.status === "published" ? t("memberships.course.previewPublished") : t("memberships.course.previewDraft")}
        cancelText={t("memberships.course.closePreview")}
        size="xl"
      >
        {previewOpen && (
          previewLessons.length ? (
            <CoursePlayer
              course={{ id: course.id, title: savedDetails.title || course.title, description: savedDetails.description, cover_url: savedDetails.cover_url }}
              modules={previewModules}
              lessons={previewLessons}
              progress={previewProgress}
              preview
              headingLevel={3}
            />
          ) : (
            <EmptyState compact icon={Library} title={t("memberships.course.nothingTitle")} body={t("memberships.course.nothingBody")} />
          )
        )}
      </FormDialog>

      <MediaPicker
        open={Boolean(picker)}
        onOpenChange={(o) => !o && setPicker(null)}
        accountId={accountId}
        accept={picker === "video" ? "video" : picker === "cover" ? "image" : "any"}
        onSelect={onPicked}
      />
    </div>
  );
}
