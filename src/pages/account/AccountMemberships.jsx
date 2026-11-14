import { useCallback, useEffect, useMemo, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { BookOpen, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Page, PageHeader, PageTabs, Section, EmptyState, StatusPill, StatCard, StatGrid, Field, FormDialog } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import CourseBuilder from "@/components/marketing/memberships/CourseBuilder";
import OffersPanel from "@/components/marketing/memberships/OffersPanel";
import MembersPanel from "@/components/marketing/memberships/MembersPanel";
import { listDocs, getOne, createDoc, deleteCourseDeep } from "@/components/marketing/memberships/membershipsApi";

/**
 * Memberships: build courses (modules -> lessons), bundle them into offers (free, or paid through a
 * Payment Link) and manage members, who learn in the member portal at /portal/:accountId.
 */
export default function AccountMemberships() {
  const { accountId } = useParams();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") || "courses";
  const courseParam = params.get("course");

  const [agencyId, setAgencyId] = useState(null);
  const [data, setData] = useState({ courses: [], offers: [], members: [], access: [], lessons: [], progress: [], legacy: [] });
  const [loading, setLoading] = useState(true);
  const [createOpen, setCreateOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    const f = { sub_account_id: accountId };
    const settle = (p) => p.catch(() => []);
    const [courses, offers, members, access, lessons, progress, legacy] = await Promise.all([
      settle(listDocs("Course", f)), settle(listDocs("Offer", f)), settle(listDocs("Member", f)), settle(listDocs("MemberAccess", f)),
      settle(listDocs("Lesson", f)), settle(listDocs("LessonProgress", f)), settle(listDocs("Membership", f)),
    ]);
    courses.sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
    setData({ courses, offers, members, access, lessons, progress, legacy });
    setLoading(false);
  }, [accountId]);

  useEffect(() => {
    load();
    getOne("SubAccount", accountId).then((s) => setAgencyId(s?.agency_id || null)).catch(() => setAgencyId(null));
  }, [accountId, load]);

  const setTab = (key) => setParams(key === "courses" ? {} : { tab: key });
  const openCourse = (id) => setParams(id ? { course: id } : {});
  const editingCourse = useMemo(() => data.courses.find((c) => c.id === courseParam) || null, [data.courses, courseParam]);

  const createCourse = async () => {
    if (!newTitle.trim()) { toast.error("Give the course a title."); return; }
    setCreating(true);
    try {
      const id = await createDoc("Course", { sub_account_id: accountId, agency_id: agencyId, title: newTitle.trim(), description: "", cover_url: "", status: "draft" });
      setCreateOpen(false);
      setNewTitle("");
      await load();
      openCourse(id);
    } catch (e) { toast.error(e.message); } finally { setCreating(false); }
  };

  const deleteCourse = async (course) => {
    const ok = await confirmAction({
      title: `Delete course "${course.title}"?`,
      description: "Its modules and lessons are deleted and members lose access to it. This cannot be undone.",
      confirmText: "Delete Course",
      tone: "danger",
    });
    if (!ok) return;
    try { await deleteCourseDeep(accountId, course.id); load(); } catch (e) { toast.error(e.message); }
  };

  const lessonCount = (courseId) => data.lessons.filter((l) => l.course_id === courseId).length;
  const activeMembers = data.members.filter((m) => m.status === "active").length;

  if (editingCourse) {
    return (
      <Page>
        <PageHeader title={editingCourse.title || "Course"} description="Edit the course, its modules and lessons." />
        <CourseBuilder accountId={accountId} agencyId={agencyId} course={editingCourse} onBack={() => { openCourse(null); load(); }} onChanged={load} />
      </Page>
    );
  }

  return (
    <Page>
      <PageHeader
        title="Memberships"
        description="Courses, offers and members. Members learn in your member portal."
        actions={tab === "courses" ? <Button size="sm" onClick={() => setCreateOpen(true)}><Plus aria-hidden="true" />Create Course</Button> : null}
      >
        <PageTabs
          value={tab}
          onChange={setTab}
          items={[
            { key: "courses", label: "Courses", count: data.courses.length },
            { key: "offers", label: "Offers", count: data.offers.length },
            { key: "members", label: "Members", count: activeMembers },
          ]}
        />
      </PageHeader>

      {tab === "courses" && (
        <>
          <StatGrid>
            <StatCard label="Courses" value={data.courses.length} hint={`${data.courses.filter((c) => c.status === "published").length} published`} />
            <StatCard label="Lessons" value={data.lessons.length} />
            <StatCard label="Active Members" value={activeMembers} />
            <StatCard label="Lessons Completed" value={data.progress.length} />
          </StatGrid>
          <Section title="Courses" flush>
            {loading ? (
              <p className="border-t border-line px-5 py-6 text-[13px] text-ink-3">Loading…</p>
            ) : data.courses.length === 0 ? (
              <EmptyState icon={BookOpen} title="No courses yet" body="Create a course, add modules and lessons, then sell or give it away through an offer." action={<Button size="sm" onClick={() => setCreateOpen(true)}><Plus aria-hidden="true" />Create Course</Button>} />
            ) : (
              <ul className="divide-y divide-line border-t border-line">
                {data.courses.map((c) => (
                  <li key={c.id} className="flex min-h-11 items-center gap-3 px-5 py-2">
                    <button type="button" onClick={() => openCourse(c.id)} className="mr-auto min-w-0 rounded-lg text-left focus-visible:ring-2 focus-visible:ring-primary/40">
                      <span className="block truncate text-[13.5px] font-medium text-ink hover:text-blue-300">{c.title}</span>
                      <span className="block truncate text-[12px] text-ink-3">{lessonCount(c.id)} lessons{c.description ? ` · ${c.description}` : ""}</span>
                    </button>
                    <StatusPill tone={c.status === "published" ? "green" : "neutral"}>{c.status === "published" ? "Published" : "Draft"}</StatusPill>
                    <Button variant="outline" size="sm" onClick={() => openCourse(c.id)}>Edit Course</Button>
                    <Button variant="ghost" size="icon" aria-label={`Delete ${c.title}`} className="hover:text-red-300" onClick={() => deleteCourse(c)}><Trash2 aria-hidden="true" /></Button>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </>
      )}

      {tab === "offers" && (
        <OffersPanel accountId={accountId} agencyId={agencyId} offers={data.offers} courses={data.courses} legacyPlans={data.legacy} onChanged={load} />
      )}

      {tab === "members" && (
        <MembersPanel
          accountId={accountId}
          members={data.members}
          access={data.access}
          offers={data.offers.filter((o) => o.status === "active")}
          courses={data.courses}
          lessons={data.lessons}
          progress={data.progress}
          onChanged={load}
        />
      )}

      <FormDialog open={createOpen} onOpenChange={setCreateOpen} title="Create Course" onSubmit={createCourse} submitting={creating} submitText="Create Course" size="sm">
        <Field label="Course Title" required>
          <Input autoFocus autoComplete="off" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="Onboarding academy" />
        </Field>
      </FormDialog>
    </Page>
  );
}
