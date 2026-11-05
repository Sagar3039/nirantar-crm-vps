import React, { useState, useEffect, useCallback } from "react";
import { useParams, useNavigate, Link } from "react-router-dom";
import { httpsCallable } from "firebase/functions";
import { doc, getDoc } from "firebase/firestore";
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
  ExternalLink,
  Sparkles
} from "lucide-react";
import { functions, db, auth } from "@/lib/firebase";
import { useAuth } from "@/lib/AuthContext";
import { toast } from "sonner";

export default function AcceptInvitation() {
  const { token } = useParams();
  const navigate = useNavigate();
  const { user, isAuthenticated, loginWithGoogle, loginWithEmail, signupWithEmail, refreshUserProfile } = useAuth();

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
        const getInviteFn = httpsCallable(functions, "getSubAccountInvite");
        const res = await getInviteFn({ token });
        if (res.data?.valid) {
          setInvite(res.data);
          if (res.data.restrict_email) {
            setAuthEmail(res.data.restrict_email);
          }
          setLoading(false);
          return;
        } else if (res.data?.reason) {
          setErrorReason(res.data.reason);
          setLoading(false);
          return;
        }
      } catch (fnErr) {
        console.warn("Callable getSubAccountInvite error, trying direct read fallback:", fnErr);
      }

      // Direct Firestore fallback
      const { collection, query, where, getDocs } = await import("firebase/firestore");
      const snap = await getDocs(query(collection(db, "SubAccountInvitations"), where("token", "==", token)));
      if (snap.empty) {
        setErrorReason("not-found");
      } else {
        const data = snap.docs[0].data();
        if (data.status === "revoked") {
          setErrorReason("revoked");
        } else if (data.status === "exhausted" || (data.max_uses > 0 && data.used_count >= data.max_uses)) {
          setErrorReason("exhausted");
        } else if (data.expires_at && new Date() > new Date(data.expires_at)) {
          setErrorReason("expired");
        } else {
          setInvite({
            valid: true,
            inviteId: snap.docs[0].id,
            sub_account_id: data.sub_account_id,
            sub_account_name: data.sub_account_name,
            role: data.role,
            role_label: data.role === "sub_account_admin" ? "Sub-Account Admin" : data.role === "viewer" ? "Viewer" : "Staff",
            created_by_name: data.created_by_name,
            expires_at: data.expires_at,
            restrict_email: data.restrict_email,
            max_uses: data.max_uses,
            used_count: data.used_count,
            label: data.label
          });
          if (data.restrict_email) {
            setAuthEmail(data.restrict_email);
          }
        }
      }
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

  // 2. Accept the invitation
  const handleAcceptInvite = async () => {
    if (!token || !invite) return;
    if (!auth.currentUser) {
      toast.error("Please log in or create an account first");
      return;
    }

    setAccepting(true);
    try {
      const acceptFn = httpsCallable(functions, "acceptSubAccountInvite");
      const res = await acceptFn({ token });

      if (res.data?.success) {
        toast.success(`Welcome to ${invite.sub_account_name || "the sub-account"}!`);
        await refreshUserProfile?.();
        // Redirect to launchpad or dashboard
        const accId = res.data.subAccountId || invite.sub_account_id;
        navigate(`/account/${accId}/launchpad`, { replace: true });
      } else {
        throw new Error(res.data?.message || "Failed to accept invitation");
      }
    } catch (err) {
      console.error("Accept invite error:", err);
      toast.error(err?.message || "Could not accept invitation link");
    } finally {
      setAccepting(false);
    }
  };

  // 3. Handle auth submission (if visitor is not logged in)
  const handleAuthSubmit = async (e) => {
    e.preventDefault();
    if (!authEmail || !authPassword) {
      toast.error("Please enter email and password");
      return;
    }

    if (invite?.restrict_email && authEmail.trim().toLowerCase() !== invite.restrict_email.toLowerCase()) {
      toast.error(`This invitation is strictly restricted to ${invite.restrict_email}`);
      return;
    }

    setAuthSubmitting(true);
    try {
      if (authMode === "signup") {
        await signupWithEmail(authEmail, authPassword, authName || authEmail.split("@")[0]);
      } else {
        await loginWithEmail(authEmail, authPassword);
      }
      // After sign-in/up, auto-accept
      await handleAcceptInvite();
    } catch (err) {
      console.error("Auth error:", err);
      toast.error(err?.message || "Authentication failed");
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setAuthSubmitting(true);
    try {
      await loginWithGoogle();
      await handleAcceptInvite();
    } catch (err) {
      console.error("Google login error:", err);
      toast.error(err?.message || "Google sign-in failed");
    } finally {
      setAuthSubmitting(false);
    }
  };

  // Render Loading
  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center p-4">
        <div className="bg-white p-8 rounded-2xl shadow-sm border border-slate-200 text-center max-w-sm w-full space-y-4">
          <Loader2 className="w-8 h-8 animate-spin text-blue-600 mx-auto" />
          <p className="text-sm font-medium text-slate-700">Verifying invitation link...</p>
        </div>
      </div>
    );
  }

  // Render Error / Invalid Invite
  if (errorReason) {
    const errorDetails = {
      "not-found": {
        title: "Invitation Not Found",
        desc: "This invitation link is invalid or does not exist. Please double-check the URL or request a new invite."
      },
      "revoked": {
        title: "Invitation Revoked",
        desc: "An administrator has revoked this invitation link. Please request a new invite link."
      },
      "expired": {
        title: "Invitation Expired",
        desc: "This invitation link has expired. Please contact the sub-account administrator for a new invite."
      },
      "exhausted": {
        title: "Maximum Uses Reached",
        desc: "This invitation link has reached its maximum allowed number of uses and cannot be reused."
      },
      "error": {
        title: "Unable to Load Invitation",
        desc: "An unexpected error occurred while verifying the invitation. Please try again later."
      }
    }[errorReason] || {
      title: "Invalid Invitation",
      desc: "This link is no longer valid."
    };

    return (
      <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center p-4">
        <div className="bg-white p-8 rounded-2xl shadow-sm border border-slate-200 text-center max-w-md w-full space-y-5">
          <div className="w-12 h-12 rounded-full bg-rose-50 text-rose-600 flex items-center justify-center mx-auto">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <h1 className="text-lg font-bold text-slate-900">{errorDetails.title}</h1>
            <p className="text-xs text-slate-500 leading-relaxed">{errorDetails.desc}</p>
          </div>
          <div className="pt-2">
            <Link
              to="/login"
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg transition-colors"
            >
              Go to Login <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // Render Valid Invitation Card
  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-50 to-slate-100 flex flex-col items-center justify-center p-4">
      <div className="max-w-md w-full bg-white rounded-2xl shadow-md border border-slate-200 overflow-hidden">
        {/* Top Header Banner */}
        <div className="bg-gradient-to-r from-blue-600 to-indigo-600 px-6 py-8 text-white text-center space-y-2">
          <div className="w-14 h-14 bg-white/10 backdrop-blur-xs rounded-2xl border border-white/20 flex items-center justify-center mx-auto shadow-inner">
            <Building2 className="w-7 h-7 text-white" />
          </div>
          <h1 className="text-xl font-bold tracking-tight">You&apos;re Invited!</h1>
          <p className="text-xs text-blue-100">
            Join <strong className="text-white font-semibold">{invite.sub_account_name || "Sub-Account"}</strong> on Nirantar CRM
          </p>
        </div>

        {/* Invitation Metadata */}
        <div className="p-6 space-y-6">
          <div className="bg-slate-50 border border-slate-200/80 rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-500 font-medium">Target Sub-Account:</span>
              <span className="text-slate-900 font-semibold">{invite.sub_account_name || "Location"}</span>
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-500 font-medium">Assigned Role:</span>
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-blue-100 text-blue-700">
                <ShieldCheck className="w-3 h-3" />
                {invite.role_label || invite.role}
              </span>
            </div>
            {invite.created_by_name && (
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-500 font-medium">Invited By:</span>
                <span className="text-slate-700">{invite.created_by_name}</span>
              </div>
            )}
            {invite.expires_at && (
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-500 font-medium">Expires On:</span>
                <span className="text-slate-600 flex items-center gap-1">
                  <Clock className="w-3 h-3 text-slate-400" />
                  {new Date(invite.expires_at).toLocaleDateString()}
                </span>
              </div>
            )}
            {invite.restrict_email && (
              <div className="flex items-center justify-between text-xs pt-1 border-t border-slate-200">
                <span className="text-amber-600 font-medium flex items-center gap-1">
                  <Lock className="w-3 h-3" /> Restricted to:
                </span>
                <span className="text-amber-900 font-mono text-[11px] font-semibold">{invite.restrict_email}</span>
              </div>
            )}
          </div>

          {/* Action area: If Logged In */}
          {isAuthenticated && user ? (
            <div className="space-y-4">
              <div className="text-center space-y-1">
                <p className="text-xs text-slate-500">Currently logged in as:</p>
                <p className="text-xs font-semibold text-slate-900 bg-slate-100 py-1.5 px-3 rounded-lg inline-block">
                  {user.email || user.displayName}
                </p>
              </div>

              <button
                type="button"
                onClick={handleAcceptInvite}
                disabled={accepting}
                className="w-full h-11 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-semibold text-sm rounded-xl transition-colors shadow-xs flex items-center justify-center gap-2 cursor-pointer"
              >
                {accepting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Joining Sub-Account...</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="w-4 h-4" />
                    <span>Accept Invitation &amp; Join</span>
                  </>
                )}
              </button>

              <div className="text-center">
                <Link to="/login" className="text-[11px] text-slate-500 hover:text-slate-800">
                  Switch Account
                </Link>
              </div>
            </div>
          ) : (
            /* Action area: If NOT Logged In */
            <div className="space-y-4">
              <div className="text-center space-y-1">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  {authMode === "signup" ? "Create an account to join" : "Sign in to accept invite"}
                </h3>
              </div>

              {/* 1-Click Google Sign In */}
              <button
                type="button"
                onClick={handleGoogleSignIn}
                disabled={authSubmitting}
                className="w-full h-10 border border-slate-200 hover:bg-slate-50 text-slate-700 font-medium text-xs rounded-xl transition-colors flex items-center justify-center gap-2 shadow-2xs cursor-pointer"
              >
                <svg className="w-4 h-4" viewBox="0 0 24 24">
                  <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                  <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                  <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
                  <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
                </svg>
                <span>Continue with Google</span>
              </button>

              <div className="relative flex items-center justify-center">
                <div className="border-t border-slate-200 w-full" />
                <span className="bg-white px-2 text-[10px] uppercase font-semibold text-slate-400 absolute">or</span>
              </div>

              {/* Form */}
              <form onSubmit={handleAuthSubmit} className="space-y-3">
                {authMode === "signup" && (
                  <div>
                    <label className="text-[11px] font-medium text-slate-700 block mb-1">Your Full Name</label>
                    <div className="relative">
                      <User className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-3" />
                      <input
                        type="text"
                        value={authName}
                        onChange={(e) => setAuthName(e.target.value)}
                        placeholder="John Doe"
                        required={authMode === "signup"}
                        className="w-full h-9 pl-9 pr-3 text-xs bg-white border border-slate-200 rounded-lg outline-none focus:ring-1 focus:ring-blue-600 focus:border-blue-600 text-slate-900"
                      />
                    </div>
                  </div>
                )}

                <div>
                  <label className="text-[11px] font-medium text-slate-700 block mb-1">Email Address</label>
                  <div className="relative">
                    <Mail className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-3" />
                    <input
                      type="email"
                      value={authEmail}
                      onChange={(e) => setAuthEmail(e.target.value)}
                      placeholder="you@company.com"
                      disabled={Boolean(invite.restrict_email)}
                      required
                      className="w-full h-9 pl-9 pr-3 text-xs bg-white border border-slate-200 rounded-lg outline-none focus:ring-1 focus:ring-blue-600 focus:border-blue-600 text-slate-900 disabled:bg-slate-50"
                    />
                  </div>
                </div>

                <div>
                  <label className="text-[11px] font-medium text-slate-700 block mb-1">Password</label>
                  <div className="relative">
                    <Lock className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-3" />
                    <input
                      type="password"
                      value={authPassword}
                      onChange={(e) => setAuthPassword(e.target.value)}
                      placeholder="••••••••"
                      required
                      minLength={6}
                      className="w-full h-9 pl-9 pr-3 text-xs bg-white border border-slate-200 rounded-lg outline-none focus:ring-1 focus:ring-blue-600 focus:border-blue-600 text-slate-900"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={authSubmitting}
                  className="w-full h-10 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-semibold text-xs rounded-lg transition-colors shadow-xs flex items-center justify-center gap-1.5 cursor-pointer mt-2"
                >
                  {authSubmitting ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Processing...</span>
                    </>
                  ) : (
                    <span>{authMode === "signup" ? "Create Account & Join" : "Sign In & Join"}</span>
                  )}
                </button>
              </form>

              <div className="text-center pt-1">
                <button
                  type="button"
                  onClick={() => setAuthMode(authMode === "signup" ? "login" : "signup")}
                  className="text-[11px] text-blue-600 hover:underline font-medium cursor-pointer"
                >
                  {authMode === "signup" ? "Already have an account? Sign In" : "Need an account? Sign Up"}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
