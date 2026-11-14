import { useCallback, useEffect, useState } from "react";
import { ArrowDown, ArrowLeft, ArrowUp, FileText, Film, Paperclip, Pencil, Plus, Trash2, X, Library, ImagePlus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Section, EmptyState, StatusPill, Field, NativeSelect, FormDialog } from "@/components/app/kit";
import { confirmAction, promptText } from "@/components/app/confirm";
import MediaPicker from "@/components/marketing/MediaPicker";
import { listDocs, createDoc, patchDoc, removeDoc, swapOrder, normalizeOrder, byOrder } from "./membershipsApi";

const TYPE_ICON = { video: Film, text: FileText, file: Paperclip };
const EMPTY_LESSON = { title: "", type: "video", video_url: "", body: "", files: [], drip_days: "" };

function IconBtn({ label, onClick, disabled, children, danger }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className={`grid h-7 w-7 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-surface-3 disabled:opacity-30 ${danger ? "hover:text-red-300" : "hover:text-ink"}`}
    >
      {children}
    </button>
  );
}

/** Course editor: details, modules and lessons (reorder, edit, delete). */
export default function CourseBuilder({ accountId, agencyId, course, onBack, onChanged }) {
  const [details, setDetails] = useState({ title: course.title || "", description: course.description || "", cover_url: course.cover_url || "", status: course.status || "draft" });
  const [modules, setModules] = useState([]);
  const [lessons, setLessons] = useState([]);
  const [loading, setLoading] = useState(true);
  const [savingDetails, setSavingDetails] = useState(false);
  const [editing, setEditing] = useState(null); // { moduleId, lesson }
  const [lessonForm, setLessonForm] = useState(EMPTY_LESSON);
  const [savingLesson, setSavingLesson] = useState(false);
  const [picker, setPicker] = useState(null); // "video" | "file" | "cover"

  const load = useCallback(async () => {
    const [m, l] = await Promise.all([
      listDocs("CourseModule", { sub_account_id: accountId, course_id: course.id }),
      listDocs("Lesson", { sub_account_id: accountId, course_id: course.id }),
    ]);
    setModules(m.sort(byOrder));
    setLessons(l.sort(byOrder));
    setLoading(false);
  }, [accountId, course.id]);

  useEffect(() => { load().catch((e) => { toast.error(e.message); setLoading(false); }); }, [load]);

  const tenant = { sub_account_id: accountId, agency_id: agencyId || null, course_id: course.id };

  const saveDetails = async () => {
    if (!details.title.trim()) { toast.error("Give the course a title."); return; }
    setSavingDetails(true);
    try {
      await patchDoc("Course", course.id, { ...details, title: details.title.trim() });
      toast.success("Course saved");
      onChanged?.();
    } catch (e) { toast.error(e.message); } finally { setSavingDetails(false); }
  };

  const addModule = async () => {
    const title = await promptText({ title: "Add Module", label: "Module name", placeholder: "Getting started", confirmText: "Add Module" });
    if (!title) return;
    await createDoc("CourseModule", { ...tenant, title, order: modules.length });
    load();
  };

  const renameModule = async (m) => {
    const title = await promptText({ title: "Rename Module", label: "Module name", defaultValue: m.title, confirmText: "Save" });
    if (!title) return;
    await patchDoc("CourseModule", m.id, { title });
    load();
  };

  const deleteModule = async (m) => {
    const inside = lessons.filter((l) => l.module_id === m.id);
    const ok = await confirmAction({
      title: `Delete module "${m.title}"?`,
      description: inside.length ? `Its ${inside.length} lesson${inside.length > 1 ? "s" : ""} and members' progress on them are deleted too. This cannot be undone.` : "This cannot be undone.",
      confirmText: "Delete Module",
      tone: "danger",
    });
    if (!ok) return;
    await Promise.all(inside.map((l) => removeDoc("Lesson", l.id)));
    await removeDoc("CourseModule", m.id);
    load();
  };

  const move = async (coll, list, index, dir) => {
    const sorted = await normalizeOrder(coll, list);
    const other = sorted[index + dir];
    if (!other) return;
    await swapOrder(coll, sorted[index], other);
    load();
  };

  const openLesson = (moduleId, lesson = null) => {
    setEditing({ moduleId, lesson });
    setLessonForm(lesson ? { ...EMPTY_LESSON, ...lesson, files: lesson.files || [], drip_days: lesson.drip_days ?? "" } : EMPTY_LESSON);
  };

  const saveLesson = async () => {
    const f = lessonForm;
    if (!f.title.trim()) { toast.error("Give the lesson a title."); return; }
    if (f.type === "video" && !/^https?:\/\//i.test(f.video_url.trim())) { toast.error("Add a video URL (https://…) or pick a video from Media Storage."); return; }
    if (f.type === "file" && !f.files.length) { toast.error("Attach at least one file."); return; }
    const drip = f.drip_days === "" ? null : Math.max(0, Math.floor(Number(f.drip_days)));
    const data = {
      title: f.title.trim(), type: f.type, video_url: f.video_url.trim(), body: f.body, files: f.files,
      drip_days: Number.isFinite(drip) && drip > 0 ? drip : null, module_id: editing.moduleId,
    };
    setSavingLesson(true);
    try {
      if (editing.lesson) await patchDoc("Lesson", editing.lesson.id, data);
      else await createDoc("Lesson", { ...tenant, ...data, order: lessons.filter((l) => l.module_id === editing.moduleId).length });
      setEditing(null);
      load();
    } catch (e) { toast.error(e.message); } finally { setSavingLesson(false); }
  };

  const deleteLesson = async (l) => {
    const ok = await confirmAction({ title: `Delete lesson "${l.title}"?`, description: "Members lose access to it immediately. This cannot be undone.", confirmText: "Delete Lesson", tone: "danger" });
    if (!ok) return;
    await removeDoc("Lesson", l.id);
    load();
  };

  const onPicked = (file) => {
    if (picker === "video") setLessonForm((f) => ({ ...f, video_url: file.url }));
    if (picker === "file") setLessonForm((f) => ({ ...f, files: [...f.files, { name: file.name, url: file.url }] }));
    if (picker === "cover") setDetails((d) => ({ ...d, cover_url: file.url }));
  };

  const addFileUrl = async () => {
    const url = await promptText({ title: "Add File Link", label: "File URL", placeholder: "https://", inputType: "url", confirmText: "Add File" });
    if (!url) return;
    if (!/^https?:\/\//i.test(url)) { toast.error("Enter a link that starts with https://"); return; }
    const name = decodeURIComponent(url.split("/").pop().split("?")[0] || "File");
    setLessonForm((f) => ({ ...f, files: [...f.files, { name, url }] }));
  };

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft aria-hidden="true" />All Courses</Button>
      </div>

      <Section
        title="Course Details"
        actions={<Button size="sm" onClick={saveDetails} disabled={savingDetails}>{savingDetails ? "Saving…" : "Save Course"}</Button>}
      >
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Title" required>
            <Input value={details.title} onChange={(e) => setDetails({ ...details, title: e.target.value })} autoComplete="off" />
          </Field>
          <Field label="Status" hint="Members only see published courses.">
            <NativeSelect value={details.status} onChange={(e) => setDetails({ ...details, status: e.target.value })}>
              <option value="draft">Draft</option>
              <option value="published">Published</option>
            </NativeSelect>
          </Field>
          <Field label="Description" className="md:col-span-2">
            <Textarea rows={3} value={details.description} onChange={(e) => setDetails({ ...details, description: e.target.value })} />
          </Field>
          <Field label="Cover Image URL" className="md:col-span-2">
            <div className="flex gap-2">
              <Input type="url" value={details.cover_url} onChange={(e) => setDetails({ ...details, cover_url: e.target.value })} placeholder="https://" />
              <Button type="button" variant="outline" size="sm" className="h-9" onClick={() => setPicker("cover")}><ImagePlus aria-hidden="true" />Media</Button>
            </div>
          </Field>
        </div>
      </Section>

      <Section
        title="Modules and Lessons"
        description="Members work through modules top to bottom."
        actions={<Button size="sm" variant="outline" onClick={addModule}><Plus aria-hidden="true" />Add Module</Button>}
        flush
      >
        {loading ? (
          <p className="px-5 py-6 text-[13px] text-ink-3">Loading…</p>
        ) : modules.length === 0 ? (
          <EmptyState compact icon={Library} title="No modules yet" body="Add a module, then add video, text or file lessons to it." action={<Button size="sm" onClick={addModule}><Plus aria-hidden="true" />Add Module</Button>} />
        ) : (
          <ol className="divide-y divide-line border-t border-line">
            {modules.map((m, mi) => {
              const inside = lessons.filter((l) => l.module_id === m.id).sort(byOrder);
              return (
                <li key={m.id} className="px-5 py-3">
                  <div className="flex items-center gap-2">
                    <span className="text-[12px] tabular-nums text-ink-4">{mi + 1}</span>
                    <h3 className="mr-auto text-[13.5px] font-semibold text-ink">{m.title}</h3>
                    <IconBtn label="Move module up" disabled={mi === 0} onClick={() => move("CourseModule", modules, mi, -1)}><ArrowUp className="h-3.5 w-3.5" aria-hidden="true" /></IconBtn>
                    <IconBtn label="Move module down" disabled={mi === modules.length - 1} onClick={() => move("CourseModule", modules, mi, 1)}><ArrowDown className="h-3.5 w-3.5" aria-hidden="true" /></IconBtn>
                    <IconBtn label="Rename module" onClick={() => renameModule(m)}><Pencil className="h-3.5 w-3.5" aria-hidden="true" /></IconBtn>
                    <IconBtn label="Delete module" danger onClick={() => deleteModule(m)}><Trash2 className="h-3.5 w-3.5" aria-hidden="true" /></IconBtn>
                  </div>
                  <ul className="mt-2 flex flex-col gap-1 pl-5">
                    {inside.map((l, li) => {
                      const Icon = TYPE_ICON[l.type] || FileText;
                      return (
                        <li key={l.id} className="flex h-10 items-center gap-2 rounded-lg px-2 hover:bg-surface-2">
                          <Icon aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" />
                          <span className="mr-auto truncate text-[13px] text-ink-2">{l.title}</span>
                          {l.drip_days ? <StatusPill tone="amber">Day {l.drip_days}</StatusPill> : null}
                          <IconBtn label="Move lesson up" disabled={li === 0} onClick={() => move("Lesson", inside, li, -1)}><ArrowUp className="h-3.5 w-3.5" aria-hidden="true" /></IconBtn>
                          <IconBtn label="Move lesson down" disabled={li === inside.length - 1} onClick={() => move("Lesson", inside, li, 1)}><ArrowDown className="h-3.5 w-3.5" aria-hidden="true" /></IconBtn>
                          <IconBtn label="Edit lesson" onClick={() => openLesson(m.id, l)}><Pencil className="h-3.5 w-3.5" aria-hidden="true" /></IconBtn>
                          <IconBtn label="Delete lesson" danger onClick={() => deleteLesson(l)}><Trash2 className="h-3.5 w-3.5" aria-hidden="true" /></IconBtn>
                        </li>
                      );
                    })}
                    <li>
                      <Button variant="ghost" size="sm" onClick={() => openLesson(m.id)}><Plus aria-hidden="true" />Add Lesson</Button>
                    </li>
                  </ul>
                </li>
              );
            })}
          </ol>
        )}
      </Section>

      <FormDialog
        open={Boolean(editing)}
        onOpenChange={(o) => !o && setEditing(null)}
        title={editing?.lesson ? "Edit Lesson" : "Add Lesson"}
        onSubmit={saveLesson}
        submitting={savingLesson}
        submitText={editing?.lesson ? "Save Lesson" : "Add Lesson"}
        size="lg"
      >
        <div className="flex flex-col gap-4">
          <Field label="Title" required>
            <Input value={lessonForm.title} onChange={(e) => setLessonForm({ ...lessonForm, title: e.target.value })} autoComplete="off" />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Lesson Type">
              <NativeSelect value={lessonForm.type} onChange={(e) => setLessonForm({ ...lessonForm, type: e.target.value })}>
                <option value="video">Video</option>
                <option value="text">Text</option>
                <option value="file">Files</option>
              </NativeSelect>
            </Field>
            <Field label="Unlock After (Days)" hint="Drip: days after the member joins. Leave empty to open right away.">
              <Input type="number" min="0" inputMode="numeric" value={lessonForm.drip_days} onChange={(e) => setLessonForm({ ...lessonForm, drip_days: e.target.value })} />
            </Field>
          </div>
          {lessonForm.type === "video" && (
            <Field label="Video URL" hint="YouTube, Vimeo or a direct .mp4 link (e.g. from Media Storage)." required>
              <div className="flex gap-2">
                <Input type="url" value={lessonForm.video_url} onChange={(e) => setLessonForm({ ...lessonForm, video_url: e.target.value })} placeholder="https://" />
                <Button type="button" variant="outline" size="sm" className="h-9" onClick={() => setPicker("video")}><Film aria-hidden="true" />Media</Button>
              </div>
            </Field>
          )}
          <Field label={lessonForm.type === "text" ? "Lesson Text" : "Notes (Optional)"}>
            <Textarea rows={lessonForm.type === "text" ? 10 : 4} value={lessonForm.body} onChange={(e) => setLessonForm({ ...lessonForm, body: e.target.value })} />
          </Field>
          <div>
            <p className="mb-1.5 text-[12.5px] font-medium text-ink-2">Files</p>
            {lessonForm.files.length > 0 && (
              <ul className="mb-2 divide-y divide-line rounded-lg border border-line">
                {lessonForm.files.map((f, i) => (
                  <li key={`${f.url}-${i}`} className="flex h-10 items-center gap-2 px-3 text-[13px]">
                    <Paperclip aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" />
                    <span className="mr-auto truncate text-ink-2">{f.name}</span>
                    <IconBtn label={`Remove ${f.name}`} danger onClick={() => setLessonForm((s) => ({ ...s, files: s.files.filter((_, j) => j !== i) }))}><X className="h-3.5 w-3.5" aria-hidden="true" /></IconBtn>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setPicker("file")}><Paperclip aria-hidden="true" />From Media Storage</Button>
              <Button type="button" variant="ghost" size="sm" onClick={addFileUrl}><Plus aria-hidden="true" />Add Link</Button>
            </div>
          </div>
        </div>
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
