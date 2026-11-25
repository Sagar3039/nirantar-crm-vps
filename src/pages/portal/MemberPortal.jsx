import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { onAuthStateChanged, sendSignInLinkToEmail, isSignInWithEmailLink, signInWithEmailLink, signOut } from "firebase/auth";
import { toast } from "sonner";
import { ArrowLeft, BookOpen, Loader2, Lock, LogOut, Mail } from "lucide-react";
import { portalAuth, portalCall } from "@/lib/portalFirebase";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Page, Section, EmptyState, Field, StatusPill } from "@/components/app/kit";
import { useNoIndex } from "@/hooks/usePageHead";
import CoursePlayer, { ProgressBar } from "./CoursePlayer";
import {
  applyLessonResult,
  cooldownSecondsLeft,
  flattenCourse,
  isNoMemberError,
  isTransientError,
  isValidEmail,
  normalizeEmail,
  paidOffersOf,
  parsePortalUrlState,
  portalSearch,
  safeHref,
} from "./portalModel";

/**
 * Public member portal: /portal/:accountId[?course=<id>&lesson=<id>].
 * Members sign in with a one-time email link on the portal's own Firebase app (src/lib/portalFirebase.js), so a
 * member session never touches a staff session in the same browser. Everything they see comes from the
 * memberPortalSession callable, which checks the verified email, the member_of claim and the Member record.
 * The open course and lesson live in the URL: refresh keeps the member's place and Back steps through lessons.
 */
const EMAIL_KEY = "nirantar_portal_email";
const rememberEmail = (address) => { try { localStorage.setItem(EMAIL_KEY, address); } catch { /* storage unavailable */ } };
const forgetEmail = () => { try { localStorage.removeItem(EMAIL_KEY); } catch { /* storage unavailable */ } };
const recalledEmail = () => { try { return localStorage.getItem(EMAIL_KEY) || ""; } catch { return ""; } };

const AUTH_MESSAGES = {
  "auth/operation-not-allowed": "Email sign-in isn’t turned on for this portal yet. Contact the business.",
  "auth/too-many-requests": "Too many sign-in emails. Wait a few minutes and try again.",
  "auth/quota-exceeded": "Too many sign-in emails. Wait a few minutes and try again.",
  "auth/invalid-email": "Enter a valid email address.",
  "auth/missing-email": "Enter a valid email address.",
  "auth/network-request-failed": "Could not reach the server. Check your connection and try again.",
  "auth/invalid-action-code": "This sign-in link has expired or was already used. Request a new one.",
  "auth/expired-action-code": "This sign-in link has expired or was already used. Request a new one.",
  "auth/unauthorized-continue-uri": "This portal’s address isn’t approved for sign-in yet. Contact the business.",
  "auth/unauthorized-domain": "This portal’s address isn’t approved for sign-in yet. Contact the business.",
};
/** Firebase Auth messages read "Firebase: Error (auth/...)": show our own words instead. */
function signInError(err, fallback) {
  const code = String(err?.code || "");
  if (code.startsWith("auth/")) return AUTH_MESSAGES[code] || fallback;
  return err?.message || fallback;
}

function OfferList({ freeOffers = [], paidOffers = [], busy, onJoinFree }) {
  return (
    <ul className="divide-y divide-line border-t border-line">
      {freeOffers.map((o) => (
        <li key={o.id} className="flex min-h-11 flex-wrap items-center gap-3 px-5 py-2.5">
          <div className="mr-auto min-w-0">
            <p className="text-[13.5px] font-medium text-ink">{o.name}</p>
            {o.description && <p className="text-[12px] text-ink-3">{o.description}</p>}
          </div>
          <Button variant="outline" size="sm" disabled={Boolean(busy)} onClick={() => onJoinFree(o)}>
            {busy === o.id ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
            Join Free<span className="sr-only">: {o.name}</span>
          </Button>
        </li>
      ))}
      {paidOffers.map((o) => (
        <li key={o.id} className="flex min-h-11 flex-wrap items-center gap-3 px-5 py-2.5">
          <div className="mr-auto min-w-0">
            <p className="text-[13.5px] font-medium text-ink">{o.name}</p>
            {o.description && <p className="text-[12px] text-ink-3">{o.description}</p>}
          </div>
          {o.price && <span className="text-[13px] tabular-nums text-ink-2">{o.price}</span>}
          <Button asChild size="sm">
            <a href={o.href}>Buy<span className="sr-only">: {o.name}</span></a>
          </Button>
        </li>
      ))}
    </ul>
  );
}

function CourseCard({ course, to }) {
  const cover = safeHref(course.cover_url);
  const pct = Math.round(Number(course.progress) || 0);
  return (
    <li className="panel panel-hover relative flex flex-col overflow-hidden has-[a:focus-visible]:ring-2 has-[a:focus-visible]:ring-primary/60">
      {cover ? <img src={cover} alt="" loading="lazy" className="aspect-video w-full border-b border-line object-cover" /> : null}
      <div className="flex flex-1 flex-col gap-2 p-5">
        <h3 className="text-[14px] font-semibold text-ink">
          {/* The link covers the whole card (after:inset-0); only the title is its name. */}
          <Link to={to} className="after:absolute after:inset-0 focus-visible:outline-none">{course.title}</Link>
        </h3>
        {course.description && <p className="line-clamp-2 text-[13px] text-ink-3">{course.description}</p>}
        <div className="mt-auto pt-2"><ProgressBar value={pct} label={`${course.title} progress`} /></div>
        <div className="flex items-center justify-between text-[12px] text-ink-3">
          <span className="tabular-nums">{pct}% complete</span>
          {pct === 100 && <StatusPill tone="green">Done</StatusPill>}
        </div>
      </div>
    </li>
  );
}

export default function MemberPortal() {
  useNoIndex(); // signed-in or private screen: keep it out of search results
  const { accountId } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { courseId, lessonId } = parsePortalUrlState(searchParams);
  const portalPath = `/portal/${accountId}`;
  const go = useCallback(
    (state, { replace = false } = {}) => navigate({ pathname: `/portal/${accountId}`, search: portalSearch(state) }, { replace }),
    [accountId, navigate],
  );

  // ---- portal info (name, offers) ----
  const [info, setInfo] = useState(null);
  const [infoTry, setInfoTry] = useState(0);
  useEffect(() => {
    let live = true;
    setInfo(null);
    portalCall("memberPortalInfo", { accountId }, { retryTransient: true })
      .then((data) => { if (live) setInfo(data || {}); })
      .catch((e) => { if (live) setInfo({ error: e.message, code: e.code }); });
    return () => { live = false; };
  }, [accountId, infoTry]);
  const freeOffers = Array.isArray(info?.free_offers) ? info.free_offers : [];
  const paidOffers = useMemo(() => paidOffersOf(info), [info]);

  // ---- auth ----
  const [user, setUser] = useState(undefined); // undefined = auth still starting
  useEffect(() => onAuthStateChanged(portalAuth, (u) => setUser(u)), []);

  const [email, setEmail] = useState(recalledEmail);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false); // false | "send" | "resend" | "link" | <offer id>
  const [formError, setFormError] = useState("");
  const [needEmailForLink, setNeedEmailForLink] = useState(false);
  const [sentAt, setSentAt] = useState(null);
  const [sentTo, setSentTo] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const emailRef = useRef(null);
  const cooldown = cooldownSecondsLeft(sentAt, now);

  useEffect(() => {
    if (!sentAt) return undefined;
    const timer = setInterval(() => {
      const t = Date.now();
      setNow(t);
      if (cooldownSecondsLeft(sentAt, t) === 0) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [sentAt]);

  // Drop the one-time sign-in parameters from the address bar, keeping the course / lesson the link pointed at.
  const leaveSignInUrl = useCallback(() => go(parsePortalUrlState(window.location.search), { replace: true }), [go]);

  // Finish an email-link sign-in when the member lands here from their inbox.
  const completeLink = useCallback(async (address) => {
    setBusy("link");
    setFormError("");
    try {
      await signInWithEmailLink(portalAuth, normalizeEmail(address), window.location.href);
      forgetEmail();
      setNeedEmailForLink(false);
      leaveSignInUrl();
    } catch (e) {
      const code = String(e?.code || "");
      if (code === "auth/invalid-email") {
        setNeedEmailForLink(true);
        setFormError("That email doesn’t match the sign-in link. Enter the address the link was sent to.");
      } else if (code === "auth/invalid-action-code" || code === "auth/expired-action-code") {
        setNeedEmailForLink(false);
        setFormError(AUTH_MESSAGES[code]);
        leaveSignInUrl();
      } else {
        setNeedEmailForLink(true);
        setFormError(signInError(e, "Could not sign you in. Try again."));
      }
    } finally {
      setBusy(false);
    }
  }, [leaveSignInUrl]);

  const linkChecked = useRef(false);
  useEffect(() => {
    if (linkChecked.current) return;
    linkChecked.current = true;
    if (!isSignInWithEmailLink(portalAuth, window.location.href)) return;
    const saved = recalledEmail();
    if (saved) completeLink(saved);
    else setNeedEmailForLink(true);
  }, [completeLink]);

  const markSent = (address) => {
    const t = Date.now();
    rememberEmail(address);
    setSentTo(address);
    setSentAt(t);
    setNow(t);
  };

  const sendLink = async (address) => {
    // The link brings the member back to the course / lesson they were trying to open.
    const url = `${window.location.origin}/portal/${accountId}${portalSearch({ courseId, lessonId })}`;
    let sent;
    try {
      sent = (await portalCall("authEmail", { action: "member_link", accountId, email: address, url }))?.sent === true;
    } catch (err) {
      if (!isTransientError(err.code)) throw err;
      // Our server cannot be reached: Firebase emails its own link.
      await sendSignInLinkToEmail(portalAuth, address, { url, handleCodeInApp: true });
      sent = true;
    }
    if (!sent) throw new Error("We couldn’t send the sign-in link right now. Try again in a few minutes.");
    markSent(address);
  };

  const requestLink = async (e) => {
    e.preventDefault();
    const address = normalizeEmail(email);
    if (!isValidEmail(address)) { setFormError("Enter a valid email address."); emailRef.current?.focus(); return; }
    setBusy("send");
    setFormError("");
    try { await sendLink(address); } catch (err) { setFormError(signInError(err, "Could not send the link. Try again.")); } finally { setBusy(false); }
  };

  const resendLink = async () => {
    if (cooldown > 0 || busy) return;
    setBusy("resend");
    setFormError("");
    try {
      await sendLink(sentTo);
      toast.success("Asked for a new sign-in link. Check your inbox.");
    } catch (err) {
      setFormError(signInError(err, "Could not send the link. Try again."));
    } finally {
      setBusy(false);
    }
  };

  const switchEmail = () => {
    forgetEmail();
    setSentAt(null);
    setSentTo("");
    setEmail("");
    setFormError("");
    requestAnimationFrame(() => emailRef.current?.focus());
  };

  const joinFree = async (offer) => {
    const address = normalizeEmail(email);
    if (!isValidEmail(address)) { setFormError("Enter your email above first."); emailRef.current?.focus(); return; }
    setBusy(offer.id);
    setFormError("");
    try {
      const res = await portalCall("memberClaimFreeOffer", { accountId, offerId: offer.id, email: address, name: name.trim() });
      // The server emails a sign-in link with its welcome email; sending our own too would mean two emails.
      if (res?.welcome_sent) markSent(address);
      else await sendLink(address);
    } catch (err) {
      setFormError(signInError(err, "Could not join. Try again."));
    } finally {
      setBusy(false);
    }
  };

  // ---- member session ----
  const [session, setSession] = useState(null);
  const [status, setStatus] = useState("idle"); // idle | loading | ready | no_member | error
  const [sessionError, setSessionError] = useState("");
  const loadSeq = useRef(0);
  const loadSession = useCallback(async () => {
    if (!portalAuth.currentUser) return;
    const seq = ++loadSeq.current;
    setStatus("loading");
    setSessionError("");
    try {
      const data = await portalCall("memberPortalSession", { accountId }, { retryTransient: true });
      if (seq !== loadSeq.current) return;
      setSession(data);
      setStatus("ready");
    } catch (e) {
      if (seq !== loadSeq.current) return;
      setStatus(isNoMemberError(e) ? "no_member" : "error");
      setSessionError(e.message);
    }
  }, [accountId]);

  useEffect(() => {
    if (user) { loadSession(); return; }
    loadSeq.current += 1; // ignore an answer still in flight for the previous member
    setSession(null);
    setStatus("idle");
  }, [user, loadSession]);

  const course = useMemo(() => session?.courses?.find((c) => c.id === courseId) || null, [session, courseId]);
  const flat = useMemo(() => (course ? flattenCourse(course) : null), [course]);
  const progress = useMemo(() => new Set((flat?.lessons || []).filter((l) => l.completed).map((l) => l.id)), [flat]);

  const toggleComplete = useCallback(async (id, completed) => {
    const res = await portalCall("memberMarkLessonComplete", { accountId, lessonId: id, completed }, { retryTransient: true });
    const result = { completed: typeof res?.completed === "boolean" ? res.completed : completed, course_progress: res?.course_progress };
    setSession((s) => applyLessonResult(s, id, result));
    // Pin the lesson in the URL so it stays open now that "the first lesson not done yet" may have moved on.
    if (courseId && lessonId !== id) go({ courseId, lessonId: id }, { replace: true });
    if (result.completed && result.course_progress?.pct === 100) toast.success(`You finished “${course?.title || "this course"}”.`);
    return result;
  }, [accountId, courseId, lessonId, course, go]);

  const selectLesson = useCallback((id) => go({ courseId, lessonId: id }), [courseId, go]);

  const doSignOut = async () => {
    try { await signOut(portalAuth); } catch { /* already signed out */ }
    setSentAt(null);
    setFormError("");
    go({}, { replace: true });
  };

  const coursesHeadingId = useId();
  const title = info?.name || "Member Portal";

  const header = (
    <header className="flex items-center justify-between gap-4 border-b border-line pb-4">
      <div className="min-w-0">
        <p className="eyebrow">Member Portal</p>
        <h1 className="truncate text-[22px] font-semibold leading-7 tracking-[-0.02em] text-ink">{title}</h1>
      </div>
      {user && (
        <Button variant="ghost" size="sm" onClick={doSignOut}>
          <LogOut aria-hidden="true" />Sign Out
        </Button>
      )}
    </header>
  );

  if (info?.error) {
    const notFound = info.code === "not-found";
    return (
      <div className="min-h-screen bg-canvas">
        <Page width="narrow">
          <EmptyState
            icon={BookOpen}
            title={notFound ? "Portal not found" : "Couldn’t open this portal"}
            body={info.error}
            action={notFound ? null : <Button size="sm" onClick={() => setInfoTry((n) => n + 1)}>Try Again</Button>}
          />
        </Page>
      </div>
    );
  }

  // ---- signed out ----
  if (!user) {
    const showOffers = !sentAt && !needEmailForLink && user !== undefined && busy !== "link" && (freeOffers.length > 0 || paidOffers.length > 0);
    return (
      <div className="min-h-screen bg-canvas">
        <Page width="narrow">
          {header}
          <Section
            title={needEmailForLink ? "Confirm Your Email" : "Sign In"}
            description={needEmailForLink ? "Enter the email the sign-in link was sent to." : sentAt ? null : "We email you a one-time sign-in link. No password needed."}
          >
            {user === undefined || busy === "link" ? (
              <p role="status" className="flex items-center gap-2 text-[13px] text-ink-3">
                <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
                {busy === "link" ? "Signing you in…" : "Loading…"}
              </p>
            ) : sentAt ? (
              <div className="flex flex-col gap-4">
                <div role="status" className="flex items-start gap-3">
                  <Mail aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-ink-3" />
                  <p className="text-[13.5px] text-ink-2">
                    If <strong className="break-all text-ink">{sentTo}</strong> has access here, we sent it a sign-in link. Open it on this device. It can take a minute to arrive.
                  </p>
                </div>
                {formError && <p role="alert" className="text-[12.5px] text-red-400">{formError}</p>}
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="outline" onClick={resendLink} disabled={cooldown > 0 || Boolean(busy)}>
                    {busy === "resend" ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
                    {cooldown > 0 ? `Resend Link in ${cooldown}s` : "Resend Link"}
                  </Button>
                  <Button variant="ghost" onClick={switchEmail}>Use a Different Email</Button>
                </div>
              </div>
            ) : (
              <form onSubmit={needEmailForLink ? (e) => { e.preventDefault(); completeLink(email); } : requestLink} className="flex flex-col gap-4" noValidate>
                <Field label="Email" required error={formError || undefined}>
                  <Input ref={emailRef} type="email" name="email" autoComplete="email" inputMode="email" spellCheck={false} required value={email} onChange={(e) => setEmail(e.target.value)} />
                </Field>
                {!needEmailForLink && freeOffers.length > 0 && (
                  <Field label="Name (for new members)">
                    <Input name="name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
                  </Field>
                )}
                <div>
                  <Button type="submit" disabled={Boolean(busy)}>
                    {busy === "send" ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
                    {needEmailForLink ? "Sign In" : "Email Me a Sign-In Link"}
                  </Button>
                </div>
              </form>
            )}
          </Section>
          {showOffers && (
            <Section title="Get Access" description={freeOffers.length ? "New here? Free offers use the email above." : "New here? Buy access to get started."} flush>
              <OfferList freeOffers={freeOffers} paidOffers={paidOffers} busy={busy} onJoinFree={joinFree} />
            </Section>
          )}
        </Page>
      </div>
    );
  }

  // ---- signed in ----
  let body;
  if (status === "no_member") {
    body = (
      <>
        <Section>
          <EmptyState
            icon={Lock}
            title="No membership found for this email"
            body={`${user.email || "This account"} has no access here. Sign out and use the email you joined with, or contact the business.`}
          />
        </Section>
        {paidOffers.length > 0 && (
          <Section title="Get Access" description="Buy access to start learning." flush>
            <OfferList paidOffers={paidOffers} />
          </Section>
        )}
      </>
    );
  } else if (status === "error") {
    body = (
      <Section>
        <EmptyState icon={Lock} title="Couldn’t load your courses" body={sessionError} action={<Button size="sm" onClick={loadSession}>Try Again</Button>} />
      </Section>
    );
  } else if (status !== "ready" || !session) {
    body = (
      <p role="status" className="flex items-center gap-2 text-[13px] text-ink-3">
        <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />Loading your courses…
      </p>
    );
  } else if (course && flat) {
    body = (
      <div className="flex flex-col gap-4">
        <div>
          <Button asChild variant="ghost" size="sm">
            <Link to={{ pathname: portalPath, search: "" }}><ArrowLeft aria-hidden="true" />My Courses</Link>
          </Button>
        </div>
        <CoursePlayer
          course={course}
          modules={flat.modules}
          lessons={flat.lessons}
          progress={progress}
          selectedLessonId={lessonId}
          onSelectLesson={selectLesson}
          onToggleComplete={toggleComplete}
        />
      </div>
    );
  } else if (!session.courses?.length) {
    body = (
      <Section>
        <EmptyState icon={BookOpen} title="No courses yet" body="Your membership is active, but no published courses are in it yet. Check back soon." />
      </Section>
    );
  } else {
    body = (
      <section aria-labelledby={coursesHeadingId} className="flex flex-col gap-3">
        <h2 id={coursesHeadingId} className="text-[15px] font-semibold text-ink">My Courses</h2>
        <ul className="grid gap-3 sm:grid-cols-2">
          {session.courses.map((c) => (
            <CourseCard key={c.id} course={c} to={{ pathname: portalPath, search: portalSearch({ courseId: c.id }) }} />
          ))}
        </ul>
      </section>
    );
  }

  return (
    <div className="min-h-screen bg-canvas">
      <Page width={course ? "wide" : "narrow"}>
        {header}
        {body}
      </Page>
    </div>
  );
}
