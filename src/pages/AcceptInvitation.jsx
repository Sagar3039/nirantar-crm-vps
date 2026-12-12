import { BRAND } from "@/lib/brand";
import { vpsCallable } from "@/lib/vpsCallable";
import React, { useState, useEffect, useCallback } from "react";
import { useParams, useNavigate, Link } from "react-router-dom";
import {
  Building2,
  ShieldCheck,
  CheckCircle2,
  AlertTriangle,
  Clock,
  ArrowRight,
  Loader2,
  Mail,
  Lock,
  User,
  RefreshCw
} from "lucide-react";
import { auth } from "@/lib/firebase";
import { sendVerificationEmail } from "@/lib/accountEmails";
import { userErrorMessage } from "@/lib/errorMessage";
import { isSubAccountAdminRole } from "@/lib/permissions";
import ResetPasswordDialog from "@/components/auth/ResetPasswordDialog";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { useAuth, PENDING_INVITE_KEY } from "@/lib/AuthContext";
import { toast } from "sonner";
import { useNoIndex } from "@/hooks/usePageHead";
import { Trans, useTranslation } from "@/i18n/react";
import { formatDate } from "@/i18n/format";

export default function AcceptInvitation() {
  const { t } = useTranslation("pages");
  useNoIndex(); // signed-in or private screen: keep it out of search results
  const { token } = useParams();
  const navigate = useNavigate();
  const { user, isAuthenticated, loginWithGoogle, loginWithEmail, signupWithEmail, refreshUserProfile, logout, authConfig, requestAuthConfig } = useAuth();
  // "Forgot password?": a code by email / text (when they can be sent), or the reset link.
  const [resetOpen, setResetOpen] = useState(false);
  useEffect(() => { if (!isAuthenticated) requestAuthConfig?.(); }, [isAuthenticated, requestAuthConfig]);
  // Tell the server, on the very first sign-in, that this person is joining via an invite - so the
  // sign-up joins the inviting agency instead of creating a brand-new agency for them.
  const rememberInvite = () => { try { if (token) sessionStorage.setItem(PENDING_INVITE_KEY, token); } catch { /* ignore */ } };
  const forgetInvite = () => { try { sessionStorage.removeItem(PENDING_INVITE_KEY); } catch { /* ignore */ } };

  const [loading, setLoading] = useState(true);
  const [invite, setInvite] = useState(null);
  const [errorReason, setErrorReason] = useState(null);
  const [accepting, setAccepting] = useState(false);

  // Auth form state for unauthenticated visitors
  const [authMode, setAuthMode] = useState("signup"); // "signup" | "login"
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authName, setAuthName] = useState("");
  const [authSubmitting, setAuthSubmitting] = useState(false);
  // Restricted invites need a verified email: after a password sign-up we email a verification link and wait here.
  const [needsVerify, setNeedsVerify] = useState(false);
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [verifyMail, setVerifyMail] = useState("idle"); // "idle" | "sent" | "failed" | "verified" (nothing to send)

  // 1. Fetch and validate invitation details
  const fetchInvite = useCallback(async () => {
    if (!token) {
      setErrorReason("not-found");
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      // Try Cloud Function first
      try {
        const getInviteFn = vpsCallable("getSubAccountInvite");
        const res = await getInviteFn({ token });
        if (res.data?.valid) {
          setInvite(res.data);
          // The link of an invitation e-mail knows who it is for: the name and address are filled in.
          if (res.data.email) setAuthEmail(res.data.email);
          if (res.data.name) setAuthName(res.data.name);
          setLoading(false);
          return;
        } else if (res.data?.reason) {
          setErrorReason(res.data.reason);
          setLoading(false);
          return;
        }
      } catch (fnErr) {
        // Invitations are server-only (Firestore rules deny client reads), so there is no direct-read fallback.
        console.warn("Callable getSubAccountInvite error:", fnErr);
      }
      setErrorReason("error");
    } catch (err) {
      console.error("Failed to load invitation:", err);
      setErrorReason("error");
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    fetchInvite();
  }, [fetchInvite]);

  /** Emails the confirmation link (it returns to this page). The page only says "we emailed" once that worked. */
  const sendVerificationMail = async ({ again = false } = {}) => {
    if (!auth.currentUser || (verifyMail === "sent" && !again)) return;
    setVerifyBusy(true);
    try {
      const { sent, alreadyVerified } = await sendVerificationEmail(window.location.href);
      if (!sent && !alreadyVerified) throw new Error(t("invite.verify_failed"));
      setVerifyMail(sent ? "sent" : "verified");
      if (again && sent) toast.success(t("invite.verify_sent_again"));
    } catch (err) {
      console.warn("Could not send verification email:", err?.code || err?.message);
      setVerifyMail((was) => (was === "sent" ? was : "failed"));
      toast.error(err?.code === "auth/too-many-requests"
        ? t("invite.too_many_tries")
        : userErrorMessage(err, t("invite.verify_failed")));
    } finally {
      setVerifyBusy(false);
    }
  };

  const continueAfterVerify = async () => {
    setVerifyBusy(true);
    try {
      await auth.currentUser?.reload();
      if (!auth.currentUser?.emailVerified) {
        toast.error(t("invite.not_verified"));
        return;
      }
      await auth.currentUser.getIdToken(true);
      setNeedsVerify(false);
      await handleAcceptInvite();
    } finally {
      setVerifyBusy(false);
    }
  };

  // 2. Accept the invitation
  const handleAcceptInvite = async () => {
    if (!token || !invite) return;
    if (!auth.currentUser) {
      toast.error(t("invite.login_first"));
      return;
    }

    setAccepting(true);
    try {
      // Restricted links only accept a verified address. Check first so the person gets a clear next step.
      if (invite.email_restricted && !auth.currentUser.emailVerified) {
        await auth.currentUser.reload();
        if (!auth.currentUser.emailVerified) {
          setNeedsVerify(true);
          await sendVerificationMail();
          return;
        }
        await auth.currentUser.getIdToken(true); // refresh the token so the server sees email_verified
      }
      const acceptFn = vpsCallable("acceptSubAccountInvite");
      const res = await acceptFn({ token });

      if (res.data?.success) {
        forgetInvite();
        toast.success(t("invite.welcome", { name: invite.sub_account_name || t("invite.the_sub_account") }));
        await refreshUserProfile?.();
        // The setup checklist (Launchpad) is for the people who run the account; staff go to the dashboard.
        const accId = res.data.subAccountId || invite.sub_account_id;
        if (!accId) navigate("/dashboard", { replace: true });
        else navigate(`/account/${accId}/${isSubAccountAdminRole(invite.role) ? "launchpad" : "dashboard"}`, { replace: true });
      } else {
        throw new Error(res.data?.message || t("invite.accept_failed"));
      }
    } catch (err) {
      console.error("Accept invite error:", err);
      if (err?.details?.reason === "email-not-verified") {
        setNeedsVerify(true);
        await sendVerificationMail();
        return;
      }
      toast.error(err?.message || t("invite.accept_link_failed"));
    } finally {
      setAccepting(false);
    }
  };

  // 3. Handle auth submission (if visitor is not logged in)
  const handleAuthSubmit = async (e) => {
    e.preventDefault();
    if (!authEmail || !authPassword) {
      toast.error(t("invite.need_credentials"));
      return;
    }

    setAuthSubmitting(true);
    rememberInvite();
    try {
      if (authMode === "signup") {
        await signupWithEmail(authEmail, authPassword, authName || authEmail.split("@")[0]);
      } else {
        await loginWithEmail(authEmail, authPassword);
      }
      // After sign-in/up, auto-accept
      await handleAcceptInvite();
    } catch (err) {
      if (sendToTwoStepSignIn(err)) return;
      console.error("Auth error:", err);
      if (err?.code === "auth/email-already-in-use") {
        // Not a dead end: sign in instead, or reset the password with a code.
        setAuthMode("login");
        toast.error(t("invite.email_in_use"));
        return;
      }
      toast.error(err?.message || t("invite.auth_failed"));
    } finally {
      setAuthSubmitting(false);
    }
  };

  // Accounts with two-step verification finish signing in on /login (it has the authenticator-code step), then
  // come straight back here; the invite token is remembered in this tab.
  const sendToTwoStepSignIn = (err) => {
    if (err?.code !== "auth/multi-factor-auth-required") return false;
    toast.info(t("invite.two_step"));
    navigate(`/login?next=${encodeURIComponent(window.location.pathname)}`);
    return true;
  };

  const handleGoogleSignIn = async () => {
    setAuthSubmitting(true);
    rememberInvite();
    try {
      await loginWithGoogle();
      await handleAcceptInvite();
    } catch (err) {
      if (sendToTwoStepSignIn(err)) return;
      console.error("Google login error:", err);
      toast.error(err?.message || t("invite.google_failed"));
    } finally {
      setAuthSubmitting(false);
    }
  };

  // Render Loading
  if (loading) {
    return (
      <div className="min-h-screen bg-[#0b0c0d] flex flex-col items-center justify-center p-4">
        <SkeletonGroup label={t("invite.checking")} className="max-w-md w-full bg-[#0f1011] rounded-[8px] shadow-md border border-[#23252a]">
          <div className="flex flex-col items-center gap-3 border-b border-[#23252a] px-6 py-8">
            <Skeleton className="h-14 w-14 rounded-[8px]" />
            <Skeleton className="h-5 w-44" />
            <Skeleton className="h-3 w-64 max-w-full opacity-60" />
          </div>
          <div className="space-y-6 p-6">
            <div className="space-y-4 rounded-[12px] border border-[#23252a] bg-[#0b0c0d] p-4">
              {["w-28", "w-20", "w-24", "w-16"].map((w) => (
                <div key={w} className="flex items-center justify-between"><Skeleton className="h-2.5 w-20 opacity-60" /><Skeleton className={`h-3 ${w}`} /></div>
              ))}
            </div>
            <Skeleton className="h-10 w-full rounded-[8px]" />
          </div>
        </SkeletonGroup>
      </div>
    );
  }

  // Render Error / Invalid Invite
  if (errorReason) {
    // The server's reasons ("not-found", "revoked"...); anything else reads as an invalid link.
    const reasonKey = { "not-found": "not_found", revoked: "revoked", expired: "expired", exhausted: "exhausted", error: "error" }[errorReason] || "invalid";
    const errorDetails = { title: t(`invite.reason.${reasonKey}.title`), desc: t(`invite.reason.${reasonKey}.desc`) };

    return (
      <div className="min-h-screen bg-[#0b0c0d] flex flex-col items-center justify-center p-4">
        <div className="bg-[#0f1011] p-8 rounded-[8px] shadow-sm border border-[#23252a] text-center max-w-md w-full space-y-5">
          <div className="w-12 h-12 rounded-full bg-rose-500/10 text-rose-400 flex items-center justify-center mx-auto">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <h1 className="text-lg font-bold text-[#f7f8f8]">{errorDetails.title}</h1>
            <p className="text-xs text-[#8a8f98] leading-relaxed">{errorDetails.desc}</p>
          </div>
          <div className="pt-2">
            <Link
              to="/login"
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 bg-surface-2 hover:bg-[#3b76f6] text-white text-xs font-semibold rounded-[8px] transition-colors"
            >
              {t("invite.go_login")} <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // Render Valid Invitation Card
  return (
    <div className="min-h-screen bg-gradient-to-b from-surface-2 to-[#0b0c0d] flex flex-col items-center justify-center p-4">
      <div className="max-w-md w-full bg-[#0f1011] rounded-[8px] shadow-md border border-[#23252a] overflow-hidden">
        {/* Top Header Banner */}
        <div className="bg-gradient-to-r from-blue-600 to-blue-600 px-6 py-8 text-white text-center space-y-2">
          <div className="w-14 h-14 bg-[#0f1011]/10 backdrop-blur-xs rounded-[8px] border border-line/20 flex items-center justify-center mx-auto shadow-inner">
            <Building2 className="w-7 h-7 text-white" />
          </div>
          <h1 className="text-xl font-bold tracking-tight">{t("invite.invited")}</h1>
          <p className="text-xs text-blue-100">
            <Trans t={t} i18nKey="invite.join" values={{ name: invite.sub_account_name || t("invite.sub_account"), brand: BRAND.name }} components={{ b: <strong className="text-white font-semibold" /> }} />
          </p>
        </div>

        {/* Invitation Metadata */}
        <div className="p-6 space-y-6">
          <div className="bg-[#0b0c0d] border border-[#23252a] rounded-[12px] p-4 space-y-3">
            <div className="flex items-center justify-between text-xs">
              <span className="text-[#8a8f98] font-medium">{t("invite.target")}</span>
              <span className="text-[#f7f8f8] font-semibold">{invite.sub_account_name || t("invite.location")}</span>
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="text-[#8a8f98] font-medium">{t("invite.role")}</span>
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[#2563eb]/15 text-[#7aa2ff]">
                <ShieldCheck className="w-3 h-3" />
                {invite.role_label || invite.role}
              </span>
            </div>
            {invite.created_by_name && (
              <div className="flex items-center justify-between text-xs">
                <span className="text-[#8a8f98] font-medium">{t("invite.invited_by")}</span>
                <span className="text-[#d0d6e0]">{invite.created_by_name}</span>
              </div>
            )}
            {invite.expires_at && (
              <div className="flex items-center justify-between text-xs">
                <span className="text-[#8a8f98] font-medium">{t("invite.expires")}</span>
                <span className="text-[#d0d6e0] flex items-center gap-1">
                  <Clock className="w-3 h-3 text-[#8a8f98]" />
                  {formatDate(invite.expires_at, { year: "numeric", month: "numeric", day: "numeric" })}
                </span>
              </div>
            )}
            {invite.email_restricted && (
              <div className="flex items-center justify-between text-xs pt-1 border-t border-[#23252a]">
                <span className="text-amber-400 font-medium flex items-center gap-1">
                  <Lock className="w-3 h-3" /> {t("invite.restricted")}
                </span>
                <span className="text-amber-200 font-mono text-[11px] font-semibold">{invite.restrict_email_hint || t("invite.one_email")}</span>
              </div>
            )}
          </div>

          {/* Action area: If Logged In */}
          {isAuthenticated && user ? (
            <div className="space-y-4">
              <div className="text-center space-y-1">
                <p className="text-xs text-[#8a8f98]">{t("invite.logged_in_as")}</p>
                <p className="text-xs font-semibold text-[#f7f8f8] bg-[#141516] py-1.5 px-3 rounded-[8px] inline-block">
                  {user.email || user.displayName}
                </p>
              </div>

              {needsVerify && (
                <div className="rounded-[12px] border border-amber-500/30 bg-amber-500/10 p-4 space-y-3 text-center" role="status">
                  <div className="mx-auto flex h-9 w-9 items-center justify-center rounded-full bg-amber-500/15 text-amber-200"><Mail className="h-4 w-4" /></div>
                  <p className="text-xs font-semibold text-amber-200">{t("invite.verify_title")}</p>
                  <p className="text-[11px] leading-relaxed text-amber-200">
                    {t("invite.verify_body")}{" "}
                    {verifyMail === "sent" ? (
                      <Trans t={t} i18nKey="invite.verify_sent" values={{ email: user.email }} components={{ b: <strong /> }} />
                    ) : verifyMail === "verified" ? (
                      <Trans t={t} i18nKey="invite.verify_done" values={{ email: user.email }} components={{ b: <strong /> }} />
                    ) : verifyMail === "failed" ? (
                      <Trans t={t} i18nKey="invite.verify_send_failed" values={{ email: user.email }} components={{ b: <strong /> }} />
                    ) : (
                      <Trans t={t} i18nKey="invite.verify_sending" values={{ email: user.email }} components={{ b: <strong /> }} />
                    )}
                  </p>
                  <div className="flex items-center justify-center gap-2">
                    <button type="button" onClick={continueAfterVerify} disabled={verifyBusy} className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[8px] bg-blue-600 px-3 text-[11px] font-semibold text-white hover:bg-[#3b76f6] disabled:opacity-50">
                      {verifyBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : <CheckCircle2 className="h-3 w-3" />} {t("invite.verified_continue")}
                    </button>
                    <button type="button" onClick={() => sendVerificationMail({ again: true })} disabled={verifyBusy} className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[8px] border border-amber-500/30 bg-[#0f1011] px-3 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/20 disabled:opacity-50">
                      <RefreshCw className="h-3 w-3" /> {t("invite.resend")}
                    </button>
                  </div>
                </div>
              )}

              <button
                type="button"
                onClick={handleAcceptInvite}
                disabled={accepting || needsVerify}
                className="w-full h-11 bg-blue-600 hover:bg-[#3b76f6] disabled:opacity-50 text-white font-semibold text-sm rounded-[12px] transition-colors shadow-xs flex items-center justify-center gap-2 cursor-pointer"
              >
                {accepting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>{t("invite.joining")}</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="w-4 h-4" />
                    <span>{t("invite.accept")}</span>
                  </>
                )}
              </button>

              <div className="text-center">
                <button
                  type="button"
                  onClick={async () => { await logout?.(false); navigate(`/join/${token}`, { replace: true }); }}
                  className="text-[11px] text-[#8a8f98] hover:text-white"
                >
                  {t("invite.not_you")}
                </button>
              </div>
            </div>
          ) : (
            /* Action area: If NOT Logged In */
            <div className="space-y-4">
              <div className="text-center space-y-1">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[#8a8f98]">
                  {authMode === "signup" ? t("invite.signup_heading") : t("invite.login_heading")}
                </h3>
              </div>

              {/* 1-Click Google Sign In */}
              <button
                type="button"
                onClick={handleGoogleSignIn}
                disabled={authSubmitting}
                className="w-full h-10 border border-[#23252a] hover:bg-[#141516] text-[#d0d6e0] font-medium text-xs rounded-[12px] transition-colors flex items-center justify-center gap-2 shadow-2xs cursor-pointer"
              >
                <svg className="w-4 h-4" viewBox="0 0 24 24">
                  <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                  <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                  <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
                  <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
                </svg>
                <span>{t("invite.google")}</span>
              </button>

              <div className="relative flex items-center justify-center">
                <div className="border-t border-[#23252a] w-full" />
                <span className="bg-[#0f1011] px-2 text-[10px] uppercase font-semibold text-[#8a8f98] absolute">{t("invite.or")}</span>
              </div>

              {/* Form */}
              <form onSubmit={handleAuthSubmit} className="space-y-3">
                {authMode === "signup" && (
                  <div>
                    <label htmlFor="invite-name" className="text-[11px] font-medium text-[#d0d6e0] block mb-1">{t("invite.full_name")}</label>
                    <div className="relative">
                      <User className="w-3.5 h-3.5 text-[#8a8f98] absolute left-3 top-3" />
                      <input
                        id="invite-name"
                        type="text"
                        autoComplete="name"
                        value={authName}
                        onChange={(e) => setAuthName(e.target.value)}
                        placeholder={t("invite.name_ph")}
                        required={authMode === "signup"}
                        className="w-full h-9 pl-9 pr-3 text-xs bg-[#0f1011] border border-[#23252a] rounded-[8px] outline-none focus:ring-1 focus:ring-blue-600 focus:border-blue-600 text-[#f7f8f8]"
                      />
                    </div>
                  </div>
                )}

                <div>
                  <label htmlFor="invite-email" className="text-[11px] font-medium text-[#d0d6e0] block mb-1">{t("invite.email")}</label>
                  <div className="relative">
                    <Mail className="w-3.5 h-3.5 text-[#8a8f98] absolute left-3 top-3" />
                    <input
                      id="invite-email"
                      type="email"
                      autoComplete="email"
                      value={authEmail}
                      readOnly={Boolean(invite.email)}
                      onChange={(e) => setAuthEmail(e.target.value)}
                      placeholder={invite.email_restricted ? t("invite.email_restricted_ph", { hint: invite.restrict_email_hint || "" }) : t("invite.email_ph")}
                                            required
                      className="w-full h-9 pl-9 pr-3 text-xs bg-[#0f1011] border border-[#23252a] rounded-[8px] outline-none focus:ring-1 focus:ring-blue-600 focus:border-blue-600 text-[#f7f8f8] disabled:bg-[#0b0c0d]"
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label htmlFor="invite-password" className="text-[11px] font-medium text-[#d0d6e0] block">{t("invite.password")}</label>
                    {authMode === "login" && (
                      <button type="button" onClick={() => { rememberInvite(); setResetOpen(true); }} className="text-[11px] text-[#5b8dff] hover:underline font-medium cursor-pointer">
                        {t("invite.forgot")}
                      </button>
                    )}
                  </div>
                  <div className="relative">
                    <Lock className="w-3.5 h-3.5 text-[#8a8f98] absolute left-3 top-3" />
                    <input
                      id="invite-password"
                      type="password"
                      autoComplete={authMode === "signup" ? "new-password" : "current-password"}
                      value={authPassword}
                      onChange={(e) => setAuthPassword(e.target.value)}
                      placeholder="••••••••"
                      required
                      minLength={authMode === "signup" ? 8 : undefined}
                      className="w-full h-9 pl-9 pr-3 text-xs bg-[#0f1011] border border-[#23252a] rounded-[8px] outline-none focus:ring-1 focus:ring-blue-600 focus:border-blue-600 text-[#f7f8f8]"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={authSubmitting}
                  className="w-full h-10 bg-blue-600 hover:bg-[#3b76f6] disabled:opacity-50 text-white font-semibold text-xs rounded-[8px] transition-colors shadow-xs flex items-center justify-center gap-1.5 cursor-pointer mt-2"
                >
                  {authSubmitting ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>{t("invite.processing")}</span>
                    </>
                  ) : (
                    <span>{authMode === "signup" ? t("invite.signup_join") : t("invite.login_join")}</span>
                  )}
                </button>
              </form>
              <ResetPasswordDialog
                open={resetOpen}
                onOpenChange={setResetOpen}
                initialIdentifier={authEmail.trim()}
                emailCode={authConfig?.emailCodeEnabled === true}
                sms={authConfig?.smsEnabled === true}
                onDone={({ signedIn, identifier }) => {
                  if (signedIn) return; // signed in: the invitation can be accepted now
                  if (identifier && identifier.includes("@")) setAuthEmail(identifier.toLowerCase());
                  setAuthPassword("");
                  setAuthMode("login");
                }}
              />

              <div className="text-center pt-1">
                <button
                  type="button"
                  onClick={() => setAuthMode(authMode === "signup" ? "login" : "signup")}
                  className="text-[11px] text-[#5b8dff] hover:underline font-medium cursor-pointer"
                >
                  {authMode === "signup" ? t("invite.to_login") : t("invite.to_signup")}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
