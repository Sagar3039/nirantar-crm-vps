import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { AlertTriangle, BookOpen, Pencil, Plus, RotateCw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { SkeletonInline, SkeletonList } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Page, PageHeader, PageTabs, Section, EmptyState, StatusPill, StatCard, StatGrid, Field, FormDialog } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import LockedButton from "@/components/access/LockedButton";
import { useAuth } from "@/lib/AuthContext";
import { getScopedUser } from "@/lib/permissions";
import CourseBuilder from "@/components/marketing/memberships/CourseBuilder";
import OffersPanel from "@/components/marketing/memberships/OffersPanel";
import MembersPanel from "@/components/marketing/memberships/MembersPanel";
import {
  listDocs, getOne, createDoc, deleteContent, countLessons, listMembersPage, membersByIds, staffCall,
} from "@/components/marketing/memberships/membershipsApi";
import { dq, sq, membershipRights } from "@/components/marketing/memberships/membershipsModel";
import { usesPgMemberships } from "@/lib/sitesApi";
import { useLiveReload } from "@/lib/liveUpdates";
import { useTranslation } from "@/i18n/react";
import { t as tr } from "@/i18n";
import { formatList } from "@/i18n/format";

const LOCK = { requestKey: "settings:memberships", get label() { return tr("memberships:page.lock"); } };
const EMPTY_MEMBERS = { items: [], cursor: null, hasMore: false, ordered: true, loaded: false, loading: false, loadingMore: false, error: "" };
const nf = new Intl.NumberFormat();

/**
 * Memberships: build courses (modules -> lessons), bundle them into offers (free, or paid through a
 * Payment Link) and manage members, who learn in the member portal at /portal/:accountId.
 *
 * Reads stay small: courses, offers and legacy plans in full (a few docs), lesson counts as count queries,
 * totals from the membershipsStaff `stats` action, and members one page (50) at a time on the Members tab.
 */
export default function AccountMemberships() {
  const { t } = useTranslation("memberships");
  const { accountId } = useParams();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") || "courses";
  const courseParam = params.get("course");
  const { user } = useAuth();
  const rights = useMemo(() => membershipRights(getScopedUser(user, accountId)), [user, accountId]);

  const [account, setAccount] = useState({ agencyId: null, name: "" });
  const [catalog, setCatalog] = useState({ courses: [], offers: [], legacy: [] });
  const [lessonCounts, setLessonCounts] = useState({});
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadErrors, setLoadErrors] = useState([]);
  const [members, setMembers] = useState(EMPTY_MEMBERS);
  const [createOpen, setCreateOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [creating, setCreating] = useState(false);
  const loadSeq = useRef(0);
  const membersSeq = useRef(0);
  const membersRef = useRef(members);
  membersRef.current = members;
  const mergedIds = useRef(new Set()); // members added outside the pages (email lookup, offer filter, ?member)

  // membershipsStaff needs edit rights; read-only staff get the loaded-data fallbacks.
  const loadStats = useCallback(async () => {
    if (!rights.canEdit) { setStats(null); return; }
    try { setStats(await staffCall(accountId, "stats")); } catch (e) { console.warn("[memberships] stats unavailable:", e?.message); setStats(null); }
  }, [accountId, rights.canEdit]);

  const loadCatalog = useCallback(async ({ quiet = false } = {}) => {
    const seq = ++loadSeq.current;
    if (!quiet) setLoading(true);
    const f = { sub_account_id: accountId };
    const [courses, offers, legacy] = await Promise.allSettled([listDocs("Course", f), listDocs("Offer", f), listDocs("Membership", f)]);
    if (seq !== loadSeq.current) return;
    const failed = [];
    const pick = (r, label, prev) => { if (r.status === "fulfilled") return r.value; failed.push(label); console.warn(`[memberships] ${label} failed:`, r.reason); return prev; };
    setCatalog((prev) => {
      const next = {
        courses: pick(courses, "courses", prev.courses),
        offers: pick(offers, "offers", prev.offers),
        legacy: pick(legacy, "earlier plans", prev.legacy),
      };
      next.courses = [...next.courses].sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
      return next;
    });
    setLoadErrors((prev) => [...prev.filter((x) => x === "members"), ...failed]);
    setLoading(false);
    if (courses.status === "fulfilled") {
      const counts = await Promise.allSettled(courses.value.map((c) => countLessons(accountId, c.id)));
      if (seq !== loadSeq.current) return;
      const map = {};
      courses.value.forEach((c, i) => { if (counts[i].status === "fulfilled") map[c.id] = counts[i].value; });
      setLessonCounts(map);
    }
  }, [accountId]);

  const loadMembers = useCallback(async ({ more = false } = {}) => {
    const cur = membersRef.current;
    if (more && (!cur.hasMore || cur.loadingMore)) return;
    const cursor = more ? cur.cursor : null;
    const ordered = more ? cur.ordered : true;
    const seq = ++membersSeq.current;
    setMembers((m) => ({ ...m, loading: !more, loadingMore: more, error: "" }));
    try {
      const page = await listMembersPage(accountId, { cursor, ordered });
      // A refresh of page 1 keeps (fresh copies of) members that were looked up outside the pages.
      const extraIds = more ? [] : [...mergedIds.current].filter((id) => !page.items.some((x) => x.id === id));
      const extras = extraIds.length ? await membersByIds(accountId, extraIds).catch(() => []) : [];
      if (seq !== membersSeq.current) return;
      setMembers((m) => {
        const items = more
          ? [...m.items, ...page.items.filter((x) => !m.items.some((y) => y.id === x.id))]
          : [...page.items, ...extras].sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
        return { items, cursor: page.cursor, hasMore: page.hasMore, ordered: page.ordered, loaded: true, loading: false, loadingMore: false, error: "" };
      });
      setLoadErrors((prev) => prev.filter((x) => x !== "members"));
    } catch (e) {
      if (seq !== membersSeq.current) return;
      console.warn("[memberships] members failed:", e);
      setMembers((m) => ({ ...m, loading: false, loadingMore: false, error: e.message || tr("memberships:page.membersFailed") }));
      if (!more) setLoadErrors((prev) => (prev.includes("members") ? prev : [...prev, "members"]));
      else toast.error(tr("memberships:page.moreFailed"));
    }
  }, [accountId]);

  /** Add / refresh members found outside the loaded pages (email lookup, offer filter, after a grant). */
  const mergeMembers = useCallback((found) => {
    if (!found?.length) return;
    found.forEach((f) => mergedIds.current.add(f.id));
    setMembers((m) => {
      const byId = new Map(m.items.map((x) => [x.id, x]));
      for (const f of found) byId.set(f.id, { ...(byId.get(f.id) || {}), ...f });
      const items = [...byId.values()].sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
      return { ...m, items };
    });
  }, []);

  useEffect(() => {
    setMembers(EMPTY_MEMBERS);
    mergedIds.current = new Set();
    setLoadErrors([]);
    loadCatalog();
    getOne("SubAccount", accountId)
      .then((s) => setAccount({ agencyId: s?.agency_id || null, name: s?.business_name || s?.name || "" }))
      .catch(() => setAccount({ agencyId: null, name: "" }));
  }, [accountId, loadCatalog]);

  useEffect(() => { loadStats(); }, [loadStats]);

  // Members load the first time the Members tab opens (not on every visit to Courses).
  useEffect(() => {
    if (tab === "members" && !members.loaded && !members.loading && !members.error) loadMembers();
  }, [tab, members.loaded, members.loading, members.error, loadMembers]);

  const retry = () => {
    const needMembers = loadErrors.includes("members") || tab === "members";
    setLoadErrors([]);
    loadCatalog();
    loadStats();
    if (needMembers) loadMembers();
  };

  const refreshAfterMemberChange = useCallback(() => Promise.all([loadStats(), loadMembers()]), [loadStats, loadMembers]);

  // VPS: members joining (checkout, form, import) or losing access elsewhere update the totals and the first page of
  // members through the live-update stream. Pages loaded further down are kept (re-reading them would reset the scroll).
  useLiveReload(accountId, "memberships", () => {
    loadStats();
    const m = membersRef.current;
    if (m.loaded && !m.loading && !m.loadingMore && m.items.length <= 50) loadMembers();
  }, { enabled: usesPgMemberships(accountId), debounceMs: 800 });

  const setTab = (key) => setParams(key === "courses" ? {} : { tab: key });
  const openCourse = (id) => setParams(id ? { course: id } : {});
  const editingCourse = useMemo(() => catalog.courses.find((c) => c.id === courseParam) || null, [catalog.courses, courseParam]);

  const createCourse = async () => {
    if (!newTitle.trim()) { toast.error(t("page.needTitle")); return; }
    setCreating(true);
    try {
      const id = await createDoc("Course", { sub_account_id: accountId, agency_id: account.agencyId, title: newTitle.trim(), description: "", cover_url: "", status: "draft" });
      setCreateOpen(false);
      setNewTitle("");
      await loadCatalog({ quiet: true });
      openCourse(id);
    } catch (e) { toast.error(e.message || t("page.createFailed")); } finally { setCreating(false); }
  };

  const deleteCourse = async (course) => {
    const lessons = lessonCounts[course.id];
    const inOffers = catalog.offers.filter((o) => (o.course_ids || []).includes(course.id));
    const ok = await confirmAction({
      title: t("page.deleteTitle", { title: dq(course.title) }),
      description: [
        lessons !== undefined ? t("page.deleteBodyLessons", { count: lessons }) : t("page.deleteBody"),
        inOffers.length ? t("page.deleteOffers", { count: inOffers.length, names: inOffers.map((o) => o.name).join(", ") }) : "",
        t("page.cannotUndo"),
      ].filter(Boolean).join(" "),
      confirmText: t("page.deleteConfirm"),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await deleteContent(accountId, "course", course.id);
      toast.success(t("page.deleted", { title: dq(course.title) }));
      loadCatalog({ quiet: true });
      loadStats();
    } catch (e) { toast.error(e.message || t("page.deleteFailed")); }
  };

  const publishedCount = catalog.courses.filter((c) => c.status === "published").length;
  const totalLessons = Object.values(lessonCounts).reduce((s, n) => s + n, 0);
  const lessonsKnown = Object.keys(lessonCounts).length === catalog.courses.length;
  const loadedActive = members.items.filter((m) => m.status === "active").length;
  const activeMembers = stats?.active_members ?? (members.loaded && !members.hasMore ? loadedActive : null);
  const statValue = (v) => (v === null || v === undefined ? "—" : nf.format(v));

  if (editingCourse) {
    return (
      <Page>
        <PageHeader title={editingCourse.title || t("page.course")} description={t("page.editIntro")} />
        <CourseBuilder
          key={editingCourse.id}
          accountId={accountId}
          agencyId={account.agencyId}
          course={editingCourse}
          canEdit={rights.canEdit}
          canDelete={rights.canEdit /* deleteContent runs server-side with edit rights */}
          onBack={() => { openCourse(null); loadCatalog({ quiet: true }); }}
          onChanged={() => loadCatalog({ quiet: true })}
        />
      </Page>
    );
  }

  const createAction = rights.canEdit
    ? <Button size="sm" onClick={() => setCreateOpen(true)}><Plus aria-hidden="true" />{t("page.create")}</Button>
    : <LockedButton size="sm" icon={Plus} accountId={accountId} {...LOCK}>{t("page.create")}</LockedButton>;

  return (
    <Page>
      <PageHeader
        title={t("page.title")}
        description={t("page.description")}
        actions={tab === "courses" ? createAction : null}
      >
        <PageTabs
          value={tab}
          onChange={setTab}
          items={[
            { key: "courses", label: t("page.courses"), count: loading ? undefined : catalog.courses.length },
            { key: "offers", label: t("page.offers"), count: loading ? undefined : catalog.offers.length },
            { key: "members", label: t("page.members"), count: activeMembers ?? undefined },
          ]}
        />
      </PageHeader>

      {loadErrors.length > 0 && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-[13px] text-red-200">
          <AlertTriangle aria-hidden="true" className="h-4 w-4 shrink-0" />
          <p className="mr-auto min-w-0">{t("page.partialLoad", { parts: formatList(loadErrors.map((x) => t(`page.part.${x === "earlier plans" ? "plans" : x}`, { defaultValue: x }))) })}</p>
          <Button size="sm" variant="outline" onClick={retry}><RotateCw aria-hidden="true" />{t("common:actions.retry")}</Button>
        </div>
      )}

      {tab === "courses" && (
        <>
          <StatGrid>
            <StatCard label={t("page.courses")} value={loading ? <SkeletonInline className="w-12" /> : nf.format(catalog.courses.length)} hint={loading ? <SkeletonInline className="w-24 opacity-60" /> : t("page.publishedN", { count: publishedCount, n: nf.format(publishedCount) })} />
            <StatCard label={t("page.lessons")} value={loading ? <SkeletonInline className="w-12" /> : !lessonsKnown ? "—" : nf.format(totalLessons)} />
            <StatCard label={t("page.activeMembers")} value={loading ? <SkeletonInline className="w-12" /> : statValue(activeMembers)} hint={stats ? t("page.membersTotal", { count: stats.members ?? 0, n: nf.format(stats.members ?? 0) }) : undefined} />
            <StatCard label={t("page.lessonsCompleted")} value={loading ? <SkeletonInline className="w-12" /> : statValue(stats?.completions)} />
          </StatGrid>
          <Section title={t("page.courses")} flush>
            {loading ? (
              <SkeletonList rows={4} avatar={false} label={t("page.loadingCourses")} className="border-t border-line" />
            ) : catalog.courses.length === 0 ? (
              loadErrors.includes("courses") ? (
                <EmptyState icon={AlertTriangle} title={t("page.coursesFailed")} body={t("page.checkConnection")} action={<Button size="sm" onClick={retry}><RotateCw aria-hidden="true" />{t("common:actions.retry")}</Button>} />
              ) : (
                <EmptyState icon={BookOpen} title={t("page.noCourses")} body={t("page.noCoursesBody")} action={createAction} />
              )
            ) : (
              <ul className="divide-y divide-line border-t border-line">
                {catalog.courses.map((c) => {
                  const count = lessonCounts[c.id];
                  return (
                    <li key={c.id} className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-2 px-5 py-2">
                      <button type="button" onClick={() => openCourse(c.id)} className="mr-auto min-w-0 flex-1 rounded-lg text-left focus-visible:ring-2 focus-visible:ring-primary/40">
                        <span className="block truncate text-[13.5px] font-medium text-ink hover:text-blue-300">{c.title}</span>
                        <span className="block truncate text-[12px] text-ink-3">
                          {count === undefined ? t("page.lessonsLoading") : t("page.lessonsN", { count, n: nf.format(count) })}{c.description ? ` · ${c.description}` : ""}
                        </span>
                      </button>
                      <StatusPill tone={c.status === "published" ? "green" : "neutral"}>{c.status === "published" ? t("page.published") : t("page.draft")}</StatusPill>
                      <Button variant="outline" size="sm" onClick={() => openCourse(c.id)} aria-label={t(rights.canEdit ? "page.editCourseNamed" : "page.viewCourseNamed", { title: sq(c.title) })}>
                        <Pencil aria-hidden="true" />{rights.canEdit ? t("page.editCourse") : t("page.viewCourse")}
                      </Button>
                      {rights.canEdit ? (
                        <Button variant="ghost" size="icon" aria-label={t("page.deleteCourseNamed", { title: sq(c.title) })} title={t("page.deleteCourse")} className="hover:text-red-300" onClick={() => deleteCourse(c)}>
                          <Trash2 aria-hidden="true" />
                        </Button>
                      ) : (
                        <LockedButton variant="ghost" size="icon" iconOnly accountId={accountId} requestKey={LOCK.requestKey} label={t("page.deleteCourseNamed", { title: sq(c.title) })} />
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </Section>
        </>
      )}

      {tab === "offers" && (
        <OffersPanel
          accountId={accountId}
          accountName={account.name}
          offers={catalog.offers}
          courses={catalog.courses}
          legacyPlans={catalog.legacy}
          loading={loading}
          canEdit={rights.canEdit}
          canDelete={rights.canDelete}
          onChanged={() => { loadCatalog({ quiet: true }); loadStats(); }}
        />
      )}

      {tab === "members" && (
        <MembersPanel
          accountId={accountId}
          members={members.items}
          loading={members.loading || (!members.loaded && !members.error)}
          loadingMore={members.loadingMore}
          hasMore={members.hasMore}
          ordered={members.ordered}
          error={members.error}
          onLoadMore={() => loadMembers({ more: true })}
          onRetry={() => loadMembers()}
          onMerge={mergeMembers}
          stats={stats}
          offers={catalog.offers}
          courses={catalog.courses}
          canEdit={rights.canEdit}
          onChanged={refreshAfterMemberChange}
        />
      )}

      <FormDialog open={createOpen} onOpenChange={setCreateOpen} title={t("page.create")} onSubmit={createCourse} submitting={creating} submitText={t("page.create")} size="sm">
        <Field label={t("page.courseTitle")} required>
          <Input autoFocus autoComplete="off" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder={t("page.titlePlaceholder")} />
        </Field>
      </FormDialog>
    </Page>
  );
}
