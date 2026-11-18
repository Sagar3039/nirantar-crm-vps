import { useCallback, useEffect, useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import { onAuthStateChanged, sendSignInLinkToEmail, isSignInWithEmailLink, signInWithEmailLink, signOut } from "firebase/auth";
import { httpsCallable } from "@/lib/callable";
import { ArrowLeft, Check, CheckCircle2, Circle, FileText, Lock, LogOut, Mail, Paperclip, PlayCircle, Loader2, BookOpen } from "lucide-react";
import { auth, functions } from "@/lib/firebase";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Page, Section, EmptyState, Field, StatusPill } from "@/components/app/kit";
import { videoEmbed } from "./portalVideo";
import { useNoIndex } from "@/hooks/usePageHead";

/**
 * Public member portal: /portal/:accountId.
 * Members sign in with a one-time email link (Firebase Auth). Everything they see comes from the
 * memberPortalSession callable, which checks the member_of claim and the Member record server-side.
 */
const EMAIL_KEY = "nirantar_portal_email";
const call = async (name, data) => {
  try {
    return (await httpsCallable(functions, name)(data)).data;
  } catch (err) {
    const e = new Error(String(err?.message || "Something went wrong.").replace(/^.*?:\s*(?=[A-Za-z])/, ""));
    e.code = err?.code;
    throw e;
  }
};

function ProgressBar({ value }) {
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-3" role="progressbar" aria-valuenow={value} aria-valuemin={0} aria-valuemax={100}>
      <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${value}%` }} />
    </div>
  );
}

function LessonView({ lesson, onToggle, saving }) {
  const embed = lesson.type === "video" ? videoEmbed(lesson.video_url) : null;
  if (!lesson.unlocked) {
    return (
      <EmptyState icon={Lock} title="This lesson is not open yet" body={`It unlocks on ${new Date(lesson.unlocks_at).toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" })}.`} />
    );
  }
  return (
    <div className="flex flex-col gap-5">
      {embed?.kind === "iframe" && (
        <div className="aspect-video w-full overflow-hidden rounded-xl border border-line bg-black">
          <iframe title={lesson.title} src={embed.src} className="h-full w-full" allow="accelerometer; autoplay; clipboard-write; encrypted-media; picture-in-picture; fullscreen" allowFullScreen referrerPolicy="strict-origin-when-cross-origin" />
        </div>
      )}
      {embed?.kind === "video" && (
        <video src={embed.src} controls className="aspect-video w-full rounded-xl border border-line bg-black" />
      )}
      {embed?.kind === "link" && (
        <a href={embed.src} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 text-[13.5px] text-blue-300 hover:underline">
          <PlayCircle aria-hidden="true" className="h-4 w-4" />Watch the video
        </a>
      )}
      {lesson.body && <div className="whitespace-pre-wrap text-[14px] leading-6 text-ink-2">{lesson.body}</div>}
      {lesson.files?.length > 0 && (
        <ul className="divide-y divide-line rounded-xl border border-line">
          {lesson.files.map((f, i) => (
            <li key={`${f.url}-${i}`}>
              <a href={f.url} target="_blank" rel="noreferrer" className="flex h-11 items-center gap-2 px-4 text-[13.5px] text-ink-2 hover:bg-surface-2 hover:text-ink">
                <Paperclip aria-hidden="true" className="h-4 w-4 text-ink-4" />{f.name}
              </a>
            </li>
          ))}
        </ul>
      )}
      <div>
        <Button variant={lesson.completed ? "outline" : "default"} onClick={onToggle} disabled={saving}>
          {saving ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Check aria-hidden="true" />}
          {lesson.completed ? "Mark as Not Done" : "Mark Complete"}
        </Button>
      </div>
    </div>
  );
}

export default function MemberPortal() {
  useNoIndex(); // signed-in or private screen: keep it out of search results
  const { accountId } = useParams();
  const [info, setInfo] = useState(null);
  const [user, setUser] = useState(undefined); // undefined = auth still starting
  const [session, setSession] = useState(null);
  const [state, setState] = useState("idle"); // idle | loading | no_member | error
  const [error, setError] = useState("");
  const [email, setEmail] = useState(() => { try { return localStorage.getItem(EMAIL_KEY) || ""; } catch { return ""; } });
  const [name, setName] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [needEmailForLink, setNeedEmailForLink] = useState(false);
  const [courseId, setCourseId] = useState(null);
  const [lessonId, setLessonId] = useState(null);
  const [savingLesson, setSavingLesson] = useState(false);

  useEffect(() => {
    call("memberPortalInfo", { accountId }).then(setInfo).catch((e) => setInfo({ error: e.message }));
  }, [accountId]);

  useEffect(() => onAuthStateChanged(auth, (u) => setUser(u)), []);

  // Finish an email-link sign-in when the member lands here from their inbox.
  const completeLink = useCallback(async (address) => {
    setBusy(true);
    try {
      await signInWithEmailLink(auth, address.trim(), window.location.href);
      try { localStorage.removeItem(EMAIL_KEY); } catch { /* storage unavailable */ }
      window.history.replaceState(null, "", `/portal/${accountId}`);
      setNeedEmailForLink(false);
    } catch (e) {
      setError(e?.code === "auth/invalid-action-code" ? "This sign-in link has expired or was already used. Request a new one." : e.message || "Could not sign you in.");
    } finally { setBusy(false); }
  }, [accountId]);

  useEffect(() => {
    if (!isSignInWithEmailLink(auth, window.location.href)) return;
    if (email) completeLink(email);
    else setNeedEmailForLink(true);
    // run once on arrival
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadSession = useCallback(async () => {
    if (!auth.currentUser) return;
    setState("loading");
    try {
      await auth.currentUser.getIdToken(true); // pick up a member_of claim granted after sign-in
      setSession(await call("memberPortalSession", { accountId }));
      setState("idle");
    } catch (e) {
      if (/refresh_token/.test(e.message)) {
        try {
          await auth.currentUser.getIdToken(true);
          setSession(await call("memberPortalSession", { accountId }));
          setState("idle");
          return;
        } catch { /* fall through */ }
      }
      setState(e.code === "functions/permission-denied" || /No membership/i.test(e.message) ? "no_member" : "error");
      setError(e.message);
    }
  }, [accountId]);

  useEffect(() => { if (user) loadSession(); else setSession(null); }, [user, loadSession]);

  const sendLink = async (e) => {
    e?.preventDefault();
    const address = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) { setError("Enter a valid email address."); return; }
    setBusy(true);
    setError("");
    try {
      await sendSignInLinkToEmail(auth, address, { url: `${window.location.origin}/portal/${accountId}`, handleCodeInApp: true });
      try { localStorage.setItem(EMAIL_KEY, address); } catch { /* storage unavailable */ }
      setSent(true);
    } catch (err) {
      setError(err?.code === "auth/operation-not-allowed" ? "Email sign-in is not enabled for this portal yet. Contact the business." : err.message || "Could not send the link.");
    } finally { setBusy(false); }
  };

  const joinFree = async (offerId) => {
    const address = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) { setError("Enter your email above first."); return; }
    setBusy(true);
    setError("");
    try {
      await call("memberClaimFreeOffer", { accountId, offerId, email: address, name });
      await sendLink();
    } catch (err) { setError(err.message); setBusy(false); }
  };

  const course = useMemo(() => session?.courses.find((c) => c.id === courseId) || null, [session, courseId]);
  const allLessons = useMemo(() => (course ? course.modules.flatMap((m) => m.lessons) : []), [course]);
  const lesson = allLessons.find((l) => l.id === lessonId) || allLessons.find((l) => l.unlocked && !l.completed) || allLessons[0] || null;

  const toggleLesson = async () => {
    if (!lesson) return;
    setSavingLesson(true);
    try {
      await call("memberMarkLessonComplete", { accountId, lessonId: lesson.id, completed: !lesson.completed });
      await loadSession();
    } catch (e) { setError(e.message); } finally { setSavingLesson(false); }
  };

  const title = info?.name || "Member Portal";

  const header = (
    <header className="flex items-center justify-between gap-4 border-b border-line pb-4">
      <div className="min-w-0">
        <p className="eyebrow">Member portal</p>
        <h1 className="truncate text-[22px] font-semibold leading-7 tracking-[-0.02em] text-ink">{title}</h1>
      </div>
      {user && (
        <Button variant="ghost" size="sm" onClick={() => { signOut(auth); setCourseId(null); setSent(false); }}>
          <LogOut aria-hidden="true" />Sign Out
        </Button>
      )}
    </header>
  );

  if (info?.error) {
    return <div className="min-h-screen bg-canvas"><Page width="narrow"><EmptyState icon={BookOpen} title="Portal not found" body={info.error} /></Page></div>;
  }

  // ---- signed out ----
  if (!user) {
    return (
      <div className="min-h-screen bg-canvas">
        <Page width="narrow">
          {header}
          <Section title={needEmailForLink ? "Confirm Your Email" : "Sign In"} description={needEmailForLink ? "Enter the email the sign-in link was sent to." : "We email you a one-time sign-in link. No password needed."}>
            {user === undefined ? (
              <p className="text-[13px] text-ink-3">Loading…</p>
            ) : sent ? (
              <div className="flex items-start gap-3">
                <Mail aria-hidden="true" className="mt-0.5 h-4 w-4 text-ink-3" />
                <p className="text-[13.5px] text-ink-2">Check <strong className="text-ink">{email}</strong> for your sign-in link. Open it on this device.</p>
              </div>
            ) : (
              <form onSubmit={needEmailForLink ? (e) => { e.preventDefault(); completeLink(email); } : sendLink} className="flex flex-col gap-4">
                <Field label="Email" required error={error || undefined}>
                  <Input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
                </Field>
                {!needEmailForLink && info?.free_offers?.length > 0 && (
                  <Field label="Name (for new members)">
                    <Input autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
                  </Field>
                )}
                <div>
                  <Button type="submit" disabled={busy}>{busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{needEmailForLink ? "Sign In" : "Email Me a Sign-In Link"}</Button>
                </div>
              </form>
            )}
          </Section>
          {!sent && !needEmailForLink && info?.free_offers?.length > 0 && (
            <Section title="Free Access" description="New here? Join a free offer with the email above." flush>
              <ul className="divide-y divide-line border-t border-line">
                {info.free_offers.map((o) => (
                  <li key={o.id} className="flex min-h-11 items-center gap-3 px-5 py-2.5">
                    <div className="mr-auto min-w-0">
                      <p className="truncate text-[13.5px] font-medium text-ink">{o.name}</p>
                      {o.description && <p className="truncate text-[12px] text-ink-3">{o.description}</p>}
                    </div>
                    <Button variant="outline" size="sm" disabled={busy} onClick={() => joinFree(o.id)}>Join Free</Button>
                  </li>
                ))}
              </ul>
            </Section>
          )}
        </Page>
      </div>
    );
  }

  // ---- signed in ----
  return (
    <div className="min-h-screen bg-canvas">
      <Page width={course ? "wide" : "narrow"}>
        {header}
        {(state === "loading" || state === "idle") && !session ? (
          <p className="text-[13px] text-ink-3">Loading your courses…</p>
        ) : state === "no_member" ? (
          <Section>
            <EmptyState icon={Lock} title="No membership found for this email" body={`${user.email || "This account"} has no access here. Sign out and use the email you joined with, or contact the business.`} />
          </Section>
        ) : state === "error" ? (
          <Section><EmptyState icon={Lock} title="Could not load your courses" body={error} action={<Button size="sm" onClick={loadSession}>Try Again</Button>} /></Section>
        ) : course ? (
          <div className="flex flex-col gap-4">
            <div><Button variant="ghost" size="sm" onClick={() => { setCourseId(null); setLessonId(null); }}><ArrowLeft aria-hidden="true" />My Courses</Button></div>
            <div className="grid gap-6 lg:grid-cols-[300px_1fr]">
              <nav aria-label="Lessons" className="panel h-fit p-3">
                <p className="px-2 pb-2 text-[14px] font-semibold text-ink">{course.title}</p>
                <div className="px-2 pb-3"><ProgressBar value={course.progress} /><p className="mt-1 text-[12px] tabular-nums text-ink-3">{course.progress}% complete</p></div>
                {course.modules.map((m) => (
                  <div key={m.id} className="mb-2">
                    <p className="eyebrow px-2 py-1">{m.title}</p>
                    <ul>
                      {m.lessons.map((l) => {
                        const active = lesson?.id === l.id;
                        const Icon = !l.unlocked ? Lock : l.completed ? CheckCircle2 : l.type === "video" ? PlayCircle : l.type === "file" ? Paperclip : l.type === "text" ? FileText : Circle;
                        return (
                          <li key={l.id}>
                            <button
                              type="button"
                              onClick={() => setLessonId(l.id)}
                              aria-current={active ? "true" : undefined}
                              className={`flex h-9 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] transition-colors ${active ? "bg-surface-4 text-ink" : "text-ink-2 hover:bg-surface-2"}`}
                            >
                              <Icon aria-hidden="true" className={`h-3.5 w-3.5 shrink-0 ${l.completed ? "text-emerald-400" : "text-ink-4"}`} />
                              <span className="truncate">{l.title}</span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))}
              </nav>
              <Section title={lesson?.title || "No lessons yet"}>
                {lesson ? <LessonView lesson={lesson} onToggle={toggleLesson} saving={savingLesson} /> : <p className="text-[13px] text-ink-3">This course has no lessons yet.</p>}
              </Section>
            </div>
          </div>
        ) : !session?.courses.length ? (
          <Section><EmptyState icon={BookOpen} title="No courses yet" body="Your membership is active, but no published courses are in it yet. Check back soon." /></Section>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {session.courses.map((c) => (
              <button key={c.id} type="button" onClick={() => setCourseId(c.id)} className="panel panel-hover flex flex-col overflow-hidden text-left">
                {c.cover_url ? <img src={c.cover_url} alt="" className="aspect-video w-full border-b border-line object-cover" /> : null}
                <div className="flex flex-1 flex-col gap-2 p-5">
                  <p className="text-[14px] font-semibold text-ink">{c.title}</p>
                  {c.description && <p className="line-clamp-2 text-[13px] text-ink-3">{c.description}</p>}
                  <div className="mt-auto pt-2"><ProgressBar value={c.progress} /></div>
                  <div className="flex items-center justify-between text-[12px] text-ink-3">
                    <span className="tabular-nums">{c.progress}% complete</span>
                    {c.progress === 100 && <StatusPill tone="green">Done</StatusPill>}
                  </div>
                </div>
              </button>
            ))}
          </div>
        )}
      </Page>
    </div>
  );
}
