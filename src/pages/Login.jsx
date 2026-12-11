import { SIGNUP_PLAN_KEY, runningOffer } from '@/lib/planCycles';
import React, { useState, useEffect, useRef } from 'react';
import { vpsCallable } from "@/lib/vpsCallable";
import { useAuth, REFERRAL_KEY } from '@/lib/AuthContext';
import { Navigate, useNavigate, useLocation } from 'react-router-dom';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  InputOTP,
  InputOTPGroup,
  InputOTPSlot,
  InputOTPSeparator,
} from '@/components/ui/input-otp';
import { Loader2, RotateCw, ArrowLeft, CheckCircle2, AlertCircle, ShieldCheck, LogOut, Lock, Eye, EyeOff, Mail, Phone } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { getMultiFactorResolver, TotpMultiFactorGenerator } from 'firebase/auth';
import { auth } from '@/lib/firebase';
import { sendVerificationEmail } from '@/lib/accountEmails';
import ResetPasswordDialog from '@/components/auth/ResetPasswordDialog';
import { cn } from '@/lib/utils';
import { BRAND } from '@/lib/brand';
import { BrandMark } from '@/components/brand/BrandMark';

import { COUNTRIES } from '@/utils/countries';
import { guessCountryCode } from '@/lib/localeDefaults';
import { getCountryFlag } from '@/components/ui/phone-input';
import { applyHead } from '@/lib/seo';
import { authHead } from '@/pages/landing/meta';
import { safeNextPath } from '@/lib/safeNextPath';
import { Trans, useTranslation } from '@/i18n/react';

const COUNTRY_CODES = COUNTRIES.map((c) => ({
  code: c.dialCode,
  country: c.code,
  label: `${getCountryFlag(c.code)} +${c.dialCode} (${c.name})`,
}));

// Sign-up refused because the email or phone already has an account: offer a password reset instead of a dead end.
const ALREADY_REGISTERED = /already (registered|associated|belongs)/i;

const readPickedPlan = () => { try { return localStorage.getItem(SIGNUP_PLAN_KEY); } catch { return null; } };
const readReferral = () => { try { return localStorage.getItem(REFERRAL_KEY) || undefined; } catch { return undefined; } };

export default function Login({ defaultMode = 'login' }) {
  const { t } = useTranslation('pages');
  const {
    loginWithGoogle,
    sendOtp,
    loginWithOtp,
    sendEmailCode,
    loginWithEmailCode,
    loginWithEmail,
    signupWithEmail,
    linkUserPhoneNumber,
    isAuthenticated,
    user,
    logout,
    authConfig,
    requestAuthConfig,
    authError,
  } = useAuth();
  // The sign-in screen is one of the few places that needs the public auth config (loaded on demand, cached).
  useEffect(() => { requestAuthConfig?.(); }, [requestAuthConfig]);
  // Codes by SMS and by email are offered only when they can actually be sent.
  const smsEnabled = authConfig?.smsEnabled === true;
  const emailCodeEnabled = authConfig?.emailCodeEnabled === true;
  const navigate = useNavigate();
  const location = useLocation();
  // Title, description, canonical and share tags for /login and /signup (the build prerenders the same ones).
  const headRoute = location.pathname === '/signup' ? '/signup' : '/login';
  useEffect(() => applyHead(authHead(headRoute)), [headRoute]);

  // Mode: 'login' | 'signup'
  const [authMode, setAuthMode] = useState(
    location.pathname === '/signup' || defaultMode === 'signup' ? 'signup' : 'login'
  );

  // Method: 'password' | 'email' (emailed code, sign-in only) | 'otp' (texted code)
  const [loginMethod, setLoginMethod] = useState('password');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [forgotPasswordOpen, setForgotPasswordOpen] = useState(false);
  const [forgotPasswordEmail, setForgotPasswordEmail] = useState('');

  // Form Fields
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [countryCode, setCountryCode] = useState(() => COUNTRIES.find((c) => c.code === guessCountryCode())?.dialCode || '91'); // the visitor's country
  const [phoneNumber, setPhoneNumber] = useState('');
  const [otp, setOtp] = useState('');
  const [codeChannel, setCodeChannel] = useState('sms'); // where the code being entered was sent: 'sms' | 'email'

  // Flow State
  const [step, setStep] = useState('form'); // 'form' | 'otp'
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [offerReset, setOfferReset] = useState(false); // the error is solved by resetting the password
  const [countdown, setCountdown] = useState(0);
  // The number the code was texted to, when the person typed one (typed only an email: never shown, not even masked).
  const [formattedPhone, setFormattedPhone] = useState('');

  const timerRef = useRef(null);

  // Two-factor sign-in (TOTP enrolled in Settings -> My Profile): the resolver from auth/multi-factor-auth-required.
  const [mfa, setMfa] = useState(null); // { resolver, hint } | null
  const [mfaCode, setMfaCode] = useState('');
  const [mfaBusy, setMfaBusy] = useState(false);
  const [mfaError, setMfaError] = useState('');

  // Platform Settings: maintenance message and whether new agencies may sign up (public callable, no auth).
  const [platform, setPlatform] = useState(null);
  useEffect(() => {
    let cancelled = false;
    vpsCallable("getPlatformStatus")({})
      .then((r) => { if (!cancelled) setPlatform(r.data || null); })
      .catch(() => { /* not deployed / offline: behave as before */ });
    return () => { cancelled = true; };
  }, []);
  const signupsClosed = platform?.allowSelfRegistration === false;

  // Affiliate links: /signup?ref=CODE. Kept until the first profile is created (AuthContext sends and clears it).
  useEffect(() => {
    const plan = new URLSearchParams(location.search).get('plan');
    if (plan && /^[a-z_]{2,20}$/.test(plan)) {
      try { localStorage.setItem(SIGNUP_PLAN_KEY, plan); } catch { /* storage unavailable */ }
    }
    const ref = new URLSearchParams(location.search).get('ref');
    if (ref && /^[A-Za-z0-9]{4,32}$/.test(ref)) {
      try { localStorage.setItem(REFERRAL_KEY, ref.toUpperCase()); } catch { /* storage unavailable */ }
    }
  }, [location.search]);

  // Signed out by the server (maintenance mode / sign-ups closed): say why.
  useEffect(() => {
    if (authError?.type === 'platform_blocked' && authError.message) setError(authError.message);
  }, [authError]);

  /** Firebase asks for the second factor: switch to the code step if it is a TOTP (authenticator app) factor. */
  const startSecondFactor = (err) => {
    if (err?.code !== 'auth/multi-factor-auth-required') return false;
    try {
      const resolver = getMultiFactorResolver(auth, err);
      const hint = resolver.hints.find((h) => h.factorId === TotpMultiFactorGenerator.FACTOR_ID);
      if (!hint) {
        setError(t("login.err.mfa_unsupported"));
        return true;
      }
      setMfaCode('');
      setMfaError('');
      setMfa({ resolver, hint });
    } catch (e) {
      setError(e?.message || t('login.err.mfa_failed'));
    }
    return true;
  };

  const handleMfaSubmit = async (e) => {
    if (e) e.preventDefault();
    const code = mfaCode.replace(/\D/g, '');
    if (code.length !== 6) { setMfaError(t("login.err.mfa_code_length")); return; }
    setMfaBusy(true);
    setMfaError('');
    try {
      const assertion = TotpMultiFactorGenerator.assertionForSignIn(mfa.hint.uid, code);
      await mfa.resolver.resolveSignIn(assertion);
      setMfa(null); // onAuthStateChanged takes over from here
    } catch (err) {
      setMfaError(err?.code === 'auth/invalid-verification-code' || err?.code === 'auth/totp-challenge-timeout'
        ? t("login.err.mfa_invalid")
        : err?.message || t('login.err.mfa_verify'));
    } finally {
      setMfaBusy(false);
    }
  };

  // Check if authenticated user requires phone number linking (e.g. Google Sign-In)
  const isGoogleLinking = Boolean(isAuthenticated && user?.needsPhoneVerification);

  // Auto populate email/name if Google user needs phone linking
  useEffect(() => {
    if (isGoogleLinking && user) {
      if (user.email) setEmail(user.email);
      if (user.displayName) {
        const parts = user.displayName.split(' ');
        setFirstName(parts[0] || '');
        setLastName(parts.slice(1).join(' ') || '');
      }
    }
  }, [isGoogleLinking, user]);

  // Keep state in sync if path changes
  useEffect(() => {
    if (location.pathname === '/signup') {
      setAuthMode('signup');
    } else if (location.pathname === '/login') {
      setAuthMode('login');
    }
  }, [location.pathname]);

  // Countdown timer for OTP resend
  useEffect(() => {
    if (countdown > 0) {
      timerRef.current = setTimeout(() => {
        setCountdown((prev) => prev - 1);
      }, 1000);
    }
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [countdown]);

  // Signed in: go back to where they were heading (e.g. an invite link), otherwise to their home -
  // the platform console for platform admins, Agency View for everyone else (AgencyGuard then sends
  // sub-account users straight into their sub-account).
  if (isAuthenticated && !user?.needsPhoneVerification) {
    const next = new URLSearchParams(location.search).get('next') || location.state?.from || '';
    const safeNext = safeNextPath(next);
    return <Navigate to={safeNext || (user?.isPlatformAdmin ? '/platform' : '/dashboard')} replace />;
  }

  const isSignUp = authMode === 'signup';
  // What they clicked on the website: the running offer, or a package (/signup?plan=).
  const pickedPlan = new URLSearchParams(location.search).get('plan') || readPickedPlan();
  const offer = runningOffer();
  const showOffer = isSignUp && !isGoogleLinking && offer && (!pickedPlan || pickedPlan === offer.plan_id);
  const methods = isSignUp
    ? [['password', t("login.method.signup_password"), Lock], smsEnabled && ['otp', t("login.method.signup_otp"), Phone]].filter(Boolean)
    : [['password', t('login.method.password'), Lock], emailCodeEnabled && ['email', t("login.method.email"), Mail], smsEnabled && ['otp', t("login.method.otp"), Phone]].filter(Boolean);
  const method = methods.some(([id]) => id === loginMethod) ? loginMethod : 'password';
  const chooseMethod = (id) => { setLoginMethod(id); setError(null); setOfferReset(false); };

  /** GHL-style sign-up: name, email, password -> new agency (card + trial come next in the app). */
  const handlePasswordSignup = async (e) => {
    if (e) e.preventDefault();
    setError(null);
    if (signupsClosed) { setError(t("login.err.signups_closed")); return; }
    const cleanEmail = email.trim().toLowerCase();
    if (!firstName.trim()) { setError(t("login.err.first_name")); return; }
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) { setError(t("login.err.email")); return; }
    if (password.length < 8) { setError(t("login.err.password_length")); return; }
    setLoading(true);
    try {
      setOfferReset(false);
      const created = await signupWithEmail(cleanEmail, password, `${firstName.trim()} ${lastName.trim()}`.trim());
      // Confirm the address (needed later for invites restricted to it); never blocks sign-up.
      if (created) sendVerificationEmail().catch(() => {});
    } catch (err) {
      const code = err?.code || '';
      setOfferReset(code === 'auth/email-already-in-use');
      setError(
        code === 'auth/email-already-in-use' ? t("login.err.email_in_use")
          : code === 'auth/weak-password' ? t("login.err.weak_password")
          : code === 'auth/operation-not-allowed' ? t("login.err.signup_off")
          : code === 'auth/network-request-failed' ? t('login.err.offline')
          : code === 'auth/invalid-email' ? t('login.err.email')
          : t('login.err.create_failed')
      );
    } finally {
      setLoading(false);
    }
  };

  const toggleAuthMode = (mode) => {
    setAuthMode(mode);
    setStep('form');
    setError(null);
    if (mode === 'signup') {
      navigate('/signup', { replace: true });
    } else {
      navigate('/login', { replace: true });
    }
  };

  const handleSendOtp = async (e) => {
    if (e) e.preventDefault();
    setError(null);

    const targetEmail = (isGoogleLinking ? user?.email : email)?.trim().toLowerCase() || null;
    const cleanNumber = phoneNumber.trim().replace(/\D/g, '');

    // Sign Up validations
    if (!isGoogleLinking && isSignUp) {
      if (!firstName.trim()) {
        setError(t("login.err.first_name"));
        return;
      }
      if (!targetEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail)) {
        setError(t("login.err.email"));
        return;
      }
      if (!cleanNumber || cleanNumber.length < 7) {
        setError(t("login.err.phone"));
        return;
      }
    }

    // Login validations (either email OR phone is sufficient)
    if (!isGoogleLinking && !isSignUp) {
      if (!targetEmail && (!cleanNumber || cleanNumber.length < 7)) {
        setError(t("login.err.email_or_phone"));
        return;
      }
      if (targetEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail)) {
        setError(t("login.err.email"));
        return;
      }
      if (cleanNumber && cleanNumber.length < 7) {
        setError(t("login.err.phone"));
        return;
      }
    }

    setLoading(true);
    try {
      const fullPhone = cleanNumber ? `+${countryCode}${cleanNumber}` : null;
      const res = await sendOtp(fullPhone, countryCode, {
        email: targetEmail || undefined,
        mode: isGoogleLinking ? 'login' : authMode,
      });
      setFormattedPhone(res?.phoneNumber || fullPhone || '');
      setCodeChannel('sms');
      setStep('otp');
      setOtp('');
      setCountdown(60);
    } catch (err) {
      let msg = err.message || t('login.err.send_otp');
      if (msg.includes('SMS authentication service is not configured') || msg.includes('SMS authentication')) {
        msg = t("login.err.sms_off");
      }
      setOfferReset(isSignUp && ALREADY_REGISTERED.test(msg));
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  const handleSendEmailCode = async (e) => {
    if (e) e.preventDefault();
    setError(null);
    setOfferReset(false);
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) { setError(t("login.err.email")); return; }
    setLoading(true);
    try {
      const res = await sendEmailCode(cleanEmail);
      setCodeChannel('email');
      setStep('otp');
      setOtp('');
      setCountdown(res?.resendInSeconds || 30);
    } catch (err) {
      setError(err.message || t('login.err.send_code'));
    } finally {
      setLoading(false);
    }
  };

  /** The code was right but cannot sign this person in: back to the form with what to do instead. */
  const handleCodeRefused = (err) => {
    if (err?.reason !== 'two_factor_required' && err?.reason !== 'email_not_confirmed') return false;
    setStep('form');
    setOtp('');
    setLoginMethod('password');
    setOfferReset(err.reason === 'email_not_confirmed');
    setError(err.message);
    return true;
  };

  const handleVerifyOtp = async (e) => {
    if (e) e.preventDefault();
    setError(null);

    const cleanOtp = otp.trim().replace(/\D/g, '');
    if (cleanOtp.length !== 6) {
      setError(t("login.err.code_length"));
      return;
    }

    setLoading(true);
    try {
      const cleanNumber = phoneNumber.trim().replace(/\D/g, '');
      const fullPhone = formattedPhone || (cleanNumber ? `+${countryCode}${cleanNumber}` : null);
      const targetEmail = (isGoogleLinking ? user?.email : email)?.trim().toLowerCase() || null;

      if (isGoogleLinking) {
        // Link phone number to currently authenticated Google user
        await linkUserPhoneNumber(fullPhone, cleanOtp, countryCode);
      } else if (codeChannel === 'email') {
        await loginWithEmailCode(targetEmail, cleanOtp);
      } else {
        // Standard phone OTP login / signup
        await loginWithOtp(
          fullPhone,
          cleanOtp,
          countryCode,
          {
            email: targetEmail,
            firstName: firstName.trim(),
            lastName: lastName.trim(),
            displayName: `${firstName.trim()} ${lastName.trim()}`.trim() || (isSignUp ? targetEmail : undefined),
            // "Sign in" never creates an account; only "Sign up" does.
            mode: authMode,
            ...(authMode === 'signup' ? { ref: readReferral() } : {}),
          }
        );
      }
    } catch (err) {
      if (handleCodeRefused(err)) return;
      setOfferReset(isSignUp && ALREADY_REGISTERED.test(err.message || ''));
      setError(err.message || t('login.err.code_invalid'));
    } finally {
      setLoading(false);
    }
  };

  const handleResendOtp = async () => {
    if (countdown > 0 || loading) return;
    if (codeChannel === 'email') { await handleSendEmailCode(); return; }
    setError(null);
    setLoading(true);
    try {
      const targetEmail = (isGoogleLinking ? user?.email : email)?.trim().toLowerCase();
      await sendOtp(formattedPhone || `+${countryCode}${phoneNumber.trim().replace(/\D/g, '')}`, countryCode, {
        email: targetEmail,
        mode: isGoogleLinking ? 'login' : authMode,
      });
      setCountdown(60);
      setOtp('');
    } catch (err) {
      setError(err.message || t('login.err.resend'));
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleLogin = async () => {
    setError(null);
    setLoading(true);
    try {
      await loginWithGoogle();
    } catch (err) {
      if (startSecondFactor(err)) return;
      if (['auth/popup-closed-by-user', 'auth/cancelled-popup-request', 'auth/user-cancelled'].includes(err?.code)) return; // they closed Google's window
      setError(err?.code === 'auth/popup-blocked' ? t('login.err.popup_blocked') : err?.code === 'auth/network-request-failed' ? t('login.err.offline') : t('login.err.google'));
    } finally {
      setLoading(false);
    }
  };

  const handlePasswordLogin = async (e) => {
    if (e) e.preventDefault();
    setError(null);
    setOfferReset(false);
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError(t("login.err.email"));
      return;
    }
    if (!password) {
      setError(t("login.err.password"));
      return;
    }

    setLoading(true);
    try {
      await loginWithEmail(cleanEmail, password);
    } catch (err) {
      if (startSecondFactor(err)) return;
      console.error('Password login error:', err);
      let msg = err.message || t('login.err.sign_in');
      if (
        err.code === 'auth/invalid-credential' ||
        err.code === 'auth/wrong-password' ||
        err.code === 'auth/user-not-found'
      ) {
        msg = methods.length > 1 ? t("login.err.bad_credentials_code") : t("login.err.bad_credentials");
      } else if (err.code === 'auth/too-many-requests') {
        msg = t("login.err.too_many_tries");
      }
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  /** 'Forgot password?', or a reset offered by an error: the code / link dialog, starting from what was typed. */
  const openReset = (identifier) => { setForgotPasswordEmail(identifier || ''); setForgotPasswordOpen(true); };

  /** Password changed without signing in (two-step verification is on): back to the password form. */
  const handleResetDone = ({ signedIn, identifier }) => {
    if (signedIn) return; // onAuthStateChanged takes over from here
    if (identifier && identifier.includes('@')) setEmail(identifier.toLowerCase());
    setPassword('');
    setAuthMode('login');
    if (location.pathname === '/signup') navigate('/login', { replace: true });
    chooseMethod('password');
    setStep('form');
  };

  return (
    <div className="flex min-h-screen w-screen items-center justify-center bg-[#08090a] p-4 md:p-8 font-sans antialiased text-[#f7f8f8] selection:bg-blue-600 selection:text-white">
      {/* Main Container Card matching clean SaaS design */}
      <div className="relative mx-auto flex w-full max-w-[980px] flex-col overflow-hidden rounded-2xl border border-[#23252a]/90 bg-[#0f1011] shadow-2xl shadow-black/40 md:flex-row md:min-h-[580px]">
        
        {/* Left Column: Solid Slate-50 Hero Banner */}
        <div className="relative flex flex-col justify-between overflow-hidden bg-[#0b0c0d] px-6 py-5 md:w-[48%] md:p-10 border-b md:border-b-0 md:border-r border-[#23252a]">
          
          {/* Radial Ambient Glows */}
          <div className="pointer-events-none absolute -left-20 -top-20 h-72 w-72 rounded-full bg-amber-500/15 blur-[100px]" />
          <div className="pointer-events-none absolute bottom-0 right-0 h-80 w-80 rounded-full bg-blue-400/10 blur-[120px]" />

          {/* Heading and Subtitle */}
          <div className="relative z-10 md:pt-4">
            <a href="/" className="mb-4 inline-flex items-center gap-2.5 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 md:mb-6" data-brand-lockup="">
              <BrandMark size={30} />
              <span className="text-[20px] font-semibold tracking-[-0.02em] text-[#f7f8f8]">{BRAND.name}</span>
            </a>
            <p className="mb-4 hidden md:inline-flex items-center gap-1.5 rounded-full border border-[#b45309]/40 bg-[#b45309]/15 px-3 py-1 text-[11px] font-bold tracking-wide text-[#f59e0b]">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>{t("login.tagline", { defaultValue: BRAND.tagline })}</span>
            </p>
            <p className="hidden text-3xl font-semibold tracking-tight text-[#f7f8f8] md:block md:text-4xl leading-tight">
              {isGoogleLinking ? (
                <>{t('login.hero.link_1')}<br />{t('login.hero.link_2')}</>
              ) : isSignUp ? (
                showOffer ? t('login.hero.offer', { days: offer.trial_days }) : <>{t('login.hero.signup_1')}<br />{t('login.hero.signup_2')}</>
              ) : (
                <>{t('login.hero.login_1')}<br />{t('login.hero.login_2')}</>
              )}
            </p>
            <p className="mt-3 hidden text-[14px] text-[#d0d6e0] leading-relaxed max-w-[320px] md:block">
              {isGoogleLinking
                ? t("login.hero.link_desc")
                : isSignUp
                ? t(showOffer ? "login.hero.offer_desc" : "login.hero.signup_desc", { days: offer?.trial_days })
                : t("login.hero.login_desc")}
            </p>
          </div>

          {/* 3 Step Cards at Bottom */}
          <div className={cn("relative z-10 hidden grid-cols-3 gap-2.5 pt-12 md:pt-16", (isSignUp || isGoogleLinking || step === 'otp') && "md:grid")}>
            {/* Step 1 */}
            <div className={`flex flex-col justify-between rounded-[8px] p-3.5 transition-[color,background-color,border-color,opacity,transform,width] ${
              step === 'form'
                ? 'bg-[#0f1011] text-[#f7f8f8] border border-[#23252a] shadow-md ring-2 ring-blue-500/20'
                : 'bg-[#0f1011]/60 text-[#d0d6e0] border border-[#23252a]'
            }`}>
              <div className="flex items-center justify-between">
                <div className={`flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-bold ${
                  step === 'form' ? 'bg-[#2563eb] text-white' : 'bg-[#2563eb]/15 text-[#7aa2ff]'
                }`}>
                  {step === 'otp' ? <CheckCircle2 className="h-4 w-4 text-emerald-400" /> : '1'}
                </div>
              </div>
              <p className={`mt-5 text-[11px] font-bold leading-snug ${
                step === 'form' ? 'text-[#f7f8f8]' : 'text-[#d0d6e0]'
              }`}>
                {isGoogleLinking ? t("login.steps.google") : isSignUp ? t("login.steps.signup") : t("login.steps.details")}
              </p>
            </div>

            {/* Step 2 */}
            <div className={`flex flex-col justify-between rounded-[8px] p-3.5 transition-[color,background-color,border-color,opacity,transform,width] ${
              step === 'otp'
                ? 'bg-[#0f1011] text-[#f7f8f8] border border-[#23252a] shadow-md ring-2 ring-blue-500/20'
                : 'bg-[#0f1011]/60 text-[#8a8f98] border border-[#23252a]'
            }`}>
              <div className="flex items-center justify-between">
                <div className={`flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-bold ${
                  step === 'otp' ? 'bg-[#2563eb] text-white' : 'bg-[#23252a] text-[#d0d6e0]'
                }`}>
                  2
                </div>
              </div>
              <p className={`mt-5 text-[11px] font-semibold leading-snug ${
                step === 'otp' ? 'text-[#f7f8f8] font-bold' : 'text-[#8a8f98]'
              }`}>
                {isGoogleLinking ? t("login.steps.verify_phone") : step === 'otp' ? t("login.steps.verify_otp") : isSignUp ? t("login.steps.setup") : t("login.steps.verify_code")}
              </p>
            </div>

            {/* Step 3 */}
            <div className="flex flex-col justify-between rounded-[8px] bg-[#0f1011]/60 p-3.5 text-[#8a8f98] border border-[#23252a]">
              <div className="flex items-center justify-between">
                <div className="flex h-6 w-6 items-center justify-center rounded-full bg-[#23252a] text-[13px] font-medium text-[#d0d6e0]">
                  3
                </div>
              </div>
              <p className="mt-5 text-[11px] font-semibold text-[#8a8f98] leading-snug">
                {t('login.steps.access')}
              </p>
            </div>
          </div>
        </div>

        {/* Right Column: Clean Light Form */}
        <div className="relative flex flex-col justify-center bg-[#0f1011] px-6 py-7 md:w-[52%] md:p-10">
          
          {/* Header Title & Subtitle */}
          <div className="mb-6">
            <h1 className="text-xl font-bold tracking-tight text-[#f7f8f8] md:text-2xl">
              {step === 'otp'
                ? t("login.head.code")
                : isGoogleLinking
                ? t("login.head.phone")
                : isSignUp
                ? t("login.head.signup")
                : t("login.head.login")}
            </h1>
            <p className="mt-1 text-[13.5px] text-[#8a8f98]">
              {step === 'otp'
                ? codeChannel === 'email'
                  ? t('login.head.code_email', { email: email.trim() })
                  : formattedPhone
                  ? t('login.head.code_sms', { phone: formattedPhone })
                  : t("login.head.code_unknown")
                : isGoogleLinking
                ? t('login.head.linking', { email: user?.email })
                : isSignUp
                ? t("login.head.signup_desc")
                : method === 'otp' ? t("login.head.otp_desc")
                : method === 'email' ? t("login.head.email_desc")
                : t("login.head.password_desc")}
            </p>
          </div>

          {showOffer && step === 'form' && !signupsClosed && (
            <p className="mb-5 rounded-[8px] border border-[#e9c46a]/40 bg-[#0d2b20] px-3.5 py-2.5 text-[13px] leading-5 text-[#f7f1e1]">
              <Trans t={t} i18nKey="login.offer_note" values={{ days: offer.trial_days }} components={{ b: <strong className="font-semibold text-[#e9c46a]" /> }} />
            </p>
          )}

          {platform?.maintenanceMode && (
            <div role="status" className="mb-4 rounded-[8px] border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
              <p className="font-semibold">{t('login.maintenance')}</p>
              <p className="mt-1">{platform.maintenanceMessage || t("login.maintenance_body")}</p>
            </div>
          )}
          {isSignUp && signupsClosed && !isGoogleLinking && (
            <div role="status" className="mb-4 rounded-[8px] border border-[#23252a] bg-white/5 p-3 text-xs text-[#d0d6e0]">
              {t('login.signups_closed')}
            </div>
          )}
          {error && (
            <div role="alert" className="mb-4 rounded-[8px] bg-red-500/10 border border-red-500/30 p-3 text-[13px] text-red-300 animate-in fade-in">
              <div className="flex items-start gap-2.5">
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-red-500" />
                <div className="flex-1 space-y-1.5">
                  <p>{error}</p>
                  {!isSignUp && !isGoogleLinking && method !== 'password' && (
                    <button
                      type="button"
                      onClick={() => { chooseMethod('password'); setStep('form'); }}
                      className="font-bold text-[#7aa2ff] hover:text-[#9cbaff] underline cursor-pointer text-[11px] block mt-1"
                    >
                      {t('login.use_password')}
                    </button>
                  )}
                  {offerReset && (
                    <button
                      type="button"
                      onClick={() => openReset(email.trim() || (isSignUp && phoneNumber.trim() ? `+${countryCode}${phoneNumber.trim().replace(/\D/g, '')}` : ''))}
                      className="font-bold text-[#7aa2ff] hover:text-[#9cbaff] underline cursor-pointer text-[11px] block mt-1"
                    >
                      {t('login.reset_with_code')}
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {isGoogleLinking && step === 'form' && (
            <div className="mb-4 flex items-center gap-3 rounded-[8px] border border-[#2563eb]/30 bg-[#2563eb]/10 p-3 text-xs text-[#7aa2ff]">
              <ShieldCheck className="h-5 w-5 text-[#5b8dff] shrink-0" />
              <div>
                <p className="font-bold text-[#7aa2ff]">{t('login.phone_required')}</p>
                <p className="text-[11px] text-[#7aa2ff]">{t('login.phone_required_body')}</p>
              </div>
            </div>
          )}

          {step === 'form' ? (
            <>
              {/* Social Login Buttons Row (hidden when already logged in with Google and linking phone) */}
              {!isGoogleLinking && (
                <>
                  <div className="grid grid-cols-1 gap-3">
                    <button
                      type="button"
                      onClick={handleGoogleLogin}
                      disabled={loading}
                      className="flex h-11 items-center justify-center gap-2 rounded-[8px] border border-[#23252a] bg-[#141516] hover:bg-[#18191a] px-4 text-[14px] font-semibold text-[#f7f8f8] hover:text-white transition-[color,background-color,border-color,opacity,transform,width] disabled:opacity-50 shadow-2xs cursor-pointer"
                    >
                      <svg className="h-4 w-4" viewBox="0 0 24 24">
                        <path
                          fill="#4285F4"
                          d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                        />
                        <path
                          fill="#34A853"
                          d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                        />
                        <path
                          fill="#FBBC05"
                          d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
                        />
                        <path
                          fill="#EA4335"
                          d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
                        />
                      </svg>
                      <span>{t('login.google')}</span>
                    </button>
                  </div>

                  {/* Or Divider */}
                  <div className="relative my-4">
                    <div className="absolute inset-0 flex items-center">
                      <span className="w-full border-t border-[#23252a]" />
                    </div>
                    <div className="relative flex justify-center text-[12px]">
                      <span className="bg-[#0f1011] px-3 text-[#8a8f98]">{t('login.or_credentials')}</span>
                    </div>
                  </div>

                  {/* Method Switcher (only the codes that can actually be sent) */}
                  {methods.length > 1 && (
                  <div className="flex p-1 bg-[#141516]/90 rounded-[8px] mb-4 border border-[#23252a]">
                    {methods.map(([id, label, Icon]) => (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={method === id}
                        onClick={() => chooseMethod(id)}
                        className={cn(
                          "flex-1 px-1 py-2 text-xs font-bold rounded-[12px] transition-[color,background-color,border-color,opacity,transform,width] flex items-center justify-center gap-1.5 cursor-pointer",
                          method === id
                            ? "bg-[#0f1011] text-[#f7f8f8] shadow-2xs"
                            : "text-[#8a8f98] hover:text-white"
                        )}
                      >
                        <Icon aria-hidden="true" className={cn("w-3.5 h-3.5 shrink-0", id === 'otp' ? "text-emerald-400" : "text-[#5b8dff]")} />
                        {label}
                      </button>
                    ))}
                  </div>
                  )}
                </>
              )}

              {/* Password Login Form */}
              {!isSignUp && !isGoogleLinking && method === 'password' ? (
                <form onSubmit={handlePasswordLogin} className="space-y-3.5">
                  <div className="space-y-1.5">
                    <Label htmlFor="email" className="text-[13px] font-medium text-[#d0d6e0]">
                      {t('login.email_label')}
                    </Label>
                    <div className="relative">
                      <Input
                        id="email"
                        type="email"
                        autoComplete="username"
                        placeholder={t("login.email_ph")}
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        required
                        disabled={loading}
                        className="h-11 rounded-[8px] border-[#23252a] bg-[#141516] pl-9 pr-3.5 text-[16px] md:text-[14px] text-[#f7f8f8] placeholder:text-[#7d828b] focus-visible:border-blue-500 focus-visible:ring-blue-500/20 focus-visible:bg-[#141516]"
                      />
                      <Mail className="w-4 h-4 text-[#8a8f98] absolute left-3 top-3.5 pointer-events-none" />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <Label htmlFor="password" className="text-[13px] font-medium text-[#d0d6e0]">
                        {t('login.password_label')}
                      </Label>
                      <button
                        type="button"
                        onClick={() => openReset(email.trim())}
                        className="text-[13px] text-[#7aa2ff] hover:underline font-medium cursor-pointer"
                      >
                        {t('login.forgot')}
                      </button>
                    </div>
                    <div className="relative">
                      <Input
                        id="password"
                        type={showPassword ? "text" : "password"}
                        autoComplete="current-password"
                        placeholder={t("login.password_ph")}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        required
                        disabled={loading}
                        className="h-11 rounded-[8px] border-[#23252a] bg-[#141516] pl-9 pr-10 text-[16px] md:text-[14px] text-[#f7f8f8] placeholder:text-[#7d828b] focus-visible:border-blue-500 focus-visible:ring-blue-500/20 focus-visible:bg-[#141516]"
                      />
                      <Lock className="w-4 h-4 text-[#8a8f98] absolute left-3 top-3.5 pointer-events-none" />
                      <button
                        type="button"
                        onClick={() => setShowPassword(!showPassword)}
                        aria-label={showPassword ? t('login.hide_password_label') : t('login.show_password_label')}
                        className="absolute right-1 top-0 grid h-11 w-10 place-items-center text-[#8a8f98] hover:text-[#d0d6e0] cursor-pointer"
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={loading}
                    className="mt-3 flex h-11 w-full items-center justify-center rounded-[8px] bg-[#2563eb] hover:bg-[#3b76f6] font-semibold text-[14px] text-white shadow-lg shadow-black/40 transition-[color,background-color,border-color,opacity,transform,width] active:scale-[0.99] disabled:opacity-50 cursor-pointer"
                  >
                    {loading ? (
                      <span className="flex items-center gap-2">
                        <Loader2 className="h-4 w-4 animate-spin text-white" />
                        {t('login.signing_in')}
                      </span>
                    ) : (
                      t("login.sign_in_password")
                    )}
                  </button>
                </form>
              ) : !isSignUp && !isGoogleLinking && method === 'email' ? (
                /* Emailed code */
                <form onSubmit={handleSendEmailCode} className="space-y-3.5">
                  <div className="space-y-1.5">
                    <Label htmlFor="code-email" className="text-[13px] font-medium text-[#d0d6e0]">
                      {t('login.email_label')}
                    </Label>
                    <div className="relative">
                      <Input
                        id="code-email"
                        type="email"
                        autoComplete="email"
                        placeholder={t("login.email_ph")}
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        required
                        disabled={loading}
                        className="h-11 rounded-[8px] border-[#23252a] bg-[#141516] pl-9 pr-3.5 text-[16px] md:text-[14px] text-[#f7f8f8] placeholder:text-[#7d828b] focus-visible:border-blue-500 focus-visible:ring-blue-500/20 focus-visible:bg-[#141516]"
                      />
                      <Mail aria-hidden="true" className="w-4 h-4 text-[#8a8f98] absolute left-3 top-3.5 pointer-events-none" />
                    </div>
                  </div>
                  <p className="text-[12.5px] text-[#8a8f98] pt-0.5">
                    {t('login.email_code_hint')}
                  </p>
                  <button
                    type="submit"
                    disabled={loading}
                    className="mt-3 flex h-11 w-full items-center justify-center rounded-[8px] bg-[#2563eb] hover:bg-[#3b76f6] font-semibold text-[14px] text-white shadow-lg shadow-black/40 transition-[color,background-color,border-color,opacity,transform,width] active:scale-[0.99] disabled:opacity-50 cursor-pointer"
                  >
                    {loading ? (
                      <span className="flex items-center gap-2">
                        <Loader2 className="h-4 w-4 animate-spin text-white" />
                        {t('login.sending_code')}
                      </span>
                    ) : (
                      t("login.method.email")
                    )}
                  </button>
                </form>
              ) : isSignUp && !isGoogleLinking && method === 'password' ? (
                /* Email + password sign-up */
                <form onSubmit={handlePasswordSignup} className="space-y-3.5">
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <Label htmlFor="su-first" className="text-[13px] font-medium text-[#d0d6e0]">{t('login.first_req')}</Label>
                      <Input id="su-first" type="text" autoComplete="given-name" required placeholder={t("login.first_ph")} value={firstName} onChange={(e) => setFirstName(e.target.value)} disabled={loading} className="h-11 rounded-[8px] border-[#23252a] bg-[#141516] px-3.5 text-[16px] md:text-[14px] text-[#f7f8f8] placeholder:text-[#7d828b] focus-visible:border-blue-500 focus-visible:ring-blue-500/20 focus-visible:bg-[#141516]" />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="su-last" className="text-[13px] font-medium text-[#d0d6e0]">{t('login.last')}</Label>
                      <Input id="su-last" type="text" autoComplete="family-name" placeholder={t("login.last_ph")} value={lastName} onChange={(e) => setLastName(e.target.value)} disabled={loading} className="h-11 rounded-[8px] border-[#23252a] bg-[#141516] px-3.5 text-[16px] md:text-[14px] text-[#f7f8f8] placeholder:text-[#7d828b] focus-visible:border-blue-500 focus-visible:ring-blue-500/20 focus-visible:bg-[#141516]" />
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="su-email" className="text-[13px] font-medium text-[#d0d6e0]">{t('login.work_email_req')}</Label>
                    <Input id="su-email" type="email" autoComplete="email" placeholder={t("login.work_email_ph")} value={email} onChange={(e) => setEmail(e.target.value)} required disabled={loading} className="h-11 rounded-[8px] border-[#23252a] bg-[#141516] px-3.5 text-[16px] md:text-[14px] text-[#f7f8f8] placeholder:text-[#7d828b] focus-visible:border-blue-500 focus-visible:ring-blue-500/20 focus-visible:bg-[#141516]" />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="su-pass" className="text-[13px] font-medium text-[#d0d6e0]">{t('login.password_req')}</Label>
                    <div className="relative">
                      <Input id="su-pass" type={showPassword ? 'text' : 'password'} autoComplete="new-password" minLength={8} placeholder={t("login.password_new_ph")} value={password} onChange={(e) => setPassword(e.target.value)} required disabled={loading} className="h-11 rounded-[8px] border-[#23252a] bg-[#141516] pl-3.5 pr-11 text-[16px] md:text-[14px] text-[#f7f8f8] placeholder:text-[#7d828b] focus-visible:border-blue-500 focus-visible:ring-blue-500/20 focus-visible:bg-[#141516]" />
                      <button type="button" onClick={() => setShowPassword(!showPassword)} aria-label={showPassword ? t('login.hide_password_label') : t('login.show_password_label')} className="absolute inset-y-0 right-0 grid w-11 place-items-center text-[#8a8f98] hover:text-[#d0d6e0] cursor-pointer">
                        {showPassword ? <EyeOff aria-hidden="true" className="w-4 h-4" /> : <Eye aria-hidden="true" className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                  <p className="text-[13px] leading-5 text-[#8a8f98]">{t(showOffer ? 'login.trial_note_offer' : 'login.trial_note')}</p>
                  <button
                    type="submit"
                    disabled={loading}
                    className="mt-3 flex h-11 w-full items-center justify-center rounded-[8px] bg-[#2563eb] hover:bg-[#3b76f6] font-semibold text-[14px] text-white shadow-lg shadow-black/40 transition-[color,background-color,border-color,opacity,transform,width] active:scale-[0.99] disabled:opacity-50 cursor-pointer"
                  >
                    {loading ? (
                      <span className="flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin text-white" />{t('login.creating')}</span>
                    ) : t("login.create")}
                  </button>
                </form>
              ) : (
                /* Main OTP Form */
                <form onSubmit={handleSendOtp} className="space-y-3.5">
                {/* First Name & Last Name (in Sign Up mode) */}
                {isSignUp && !isGoogleLinking && (
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <Label htmlFor="firstName" className="text-[13px] font-medium text-[#d0d6e0]">
                        {t('login.first')}
                      </Label>
                      <Input
                        id="firstName"
                        type="text"
                        placeholder={t("login.first_ph")}
                        value={firstName}
                        onChange={(e) => setFirstName(e.target.value)}
                        disabled={loading}
                        className="h-11 rounded-[8px] border-[#23252a] bg-[#141516] px-3.5 text-[16px] md:text-[14px] text-[#f7f8f8] placeholder:text-[#7d828b] focus-visible:border-blue-500 focus-visible:ring-blue-500/20 focus-visible:bg-[#141516]"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="lastName" className="text-[13px] font-medium text-[#d0d6e0]">
                        {t('login.last')}
                      </Label>
                      <Input
                        id="lastName"
                        type="text"
                        placeholder={t("login.last_ph")}
                        value={lastName}
                        onChange={(e) => setLastName(e.target.value)}
                        disabled={loading}
                        className="h-11 rounded-[8px] border-[#23252a] bg-[#141516] px-3.5 text-[16px] md:text-[14px] text-[#f7f8f8] placeholder:text-[#7d828b] focus-visible:border-blue-500 focus-visible:ring-blue-500/20 focus-visible:bg-[#141516]"
                      />
                    </div>
                  </div>
                )}

                {/* Email Field */}
                {!isGoogleLinking && (
                  <div className="space-y-1.5">
                    <Label htmlFor="email" className="text-[13px] font-medium text-[#d0d6e0]">
                      {isSignUp ? t("login.email_label_req") : t('login.email_label')}
                    </Label>
                    <Input
                      id="email"
                      type="email"
                      placeholder={isSignUp ? t("login.signup_email_ph") : t("login.login_email_ph")}
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      required={isSignUp}
                      disabled={loading}
                      className="h-11 rounded-[8px] border-[#23252a] bg-[#141516] px-3.5 text-[16px] md:text-[14px] text-[#f7f8f8] placeholder:text-[#7d828b] focus-visible:border-blue-500 focus-visible:ring-blue-500/20 focus-visible:bg-[#141516]"
                    />
                  </div>
                )}

                {/* Phone Number Field (with Country Selector) */}
                <div className="space-y-1.5">
                  <Label htmlFor="phone" className="text-[13px] font-medium text-[#d0d6e0]">
                    {isSignUp || isGoogleLinking ? t("login.phone_label_req") : t('login.phone_label')}
                  </Label>
                  <div className="flex items-center gap-2">
                    <select
                      value={countryCode}
                      onChange={(e) => setCountryCode(e.target.value)}
                      disabled={loading}
                      aria-label={t('login.country_code')}
                      className="h-10 w-32 rounded-[8px] border border-[#23252a] bg-[#141516] px-2 text-xs font-bold text-[#f7f8f8] focus:border-blue-500 focus:outline-hidden focus:ring-1 focus:ring-blue-500 disabled:opacity-50 cursor-pointer"
                    >
                      {COUNTRY_CODES.map((item) => (
                        <option key={item.country} value={item.code} className="bg-[#0f1011] text-[#f7f8f8]">
                          {item.label}
                        </option>
                      ))}
                    </select>

                    <Input
                      id="phone"
                      type="tel"
                      inputMode="numeric"
                      placeholder={isSignUp || isGoogleLinking ? t("login.phone_ph") : t("login.login_phone_ph")}
                      value={phoneNumber}
                      onChange={(e) => setPhoneNumber(e.target.value)}
                      required={isSignUp || isGoogleLinking}
                      disabled={loading}
                      className="h-10 flex-1 rounded-[8px] border-[#23252a] bg-[#141516] px-3.5 text-xs text-[#f7f8f8] placeholder:text-[#7d828b] focus-visible:border-blue-500 focus-visible:ring-blue-500/20 focus-visible:bg-[#141516]"
                    />
                  </div>
                </div>

                <p className="text-[12.5px] text-[#8a8f98] pt-0.5">
                  {t('login.sms_hint')}
                </p>

                {/* Submit Button */}
                <button
                  type="submit"
                  disabled={
                    loading ||
                    (isGoogleLinking
                      ? !phoneNumber.trim()
                      : isSignUp
                      ? !email.trim() || !phoneNumber.trim() || !firstName.trim()
                      : !email.trim() && !phoneNumber.trim())
                  }
                  className="mt-3 flex h-11 w-full items-center justify-center rounded-[8px] bg-[#2563eb] hover:bg-[#3b76f6] font-semibold text-[14px] text-white shadow-lg shadow-black/40 transition-[color,background-color,border-color,opacity,transform,width] active:scale-[0.99] disabled:opacity-50 cursor-pointer"
                >
                  {loading ? (
                    <span className="flex items-center gap-2">
                      <Loader2 className="h-4 w-4 animate-spin text-white" />
                      {t('login.sending_otp')}
                    </span>
                  ) : isGoogleLinking ? (
                    t("login.send_verification")
                  ) : isSignUp ? (
                    t("login.signup_otp")
                  ) : (
                    t("login.login_otp")
                  )}
                </button>

                {isGoogleLinking && (
                  <button
                    type="button"
                    onClick={() => logout(false)}
                    className="mt-2 flex items-center justify-center gap-1.5 w-full text-xs text-[#8a8f98] hover:text-white py-1"
                  >
                    <LogOut className="h-3 w-3" />
                    {t('login.switch_account')}
                  </button>
                )}
              </form>
            )}
          </>
        ) : (
            /* OTP Verification Step */
            <form onSubmit={handleVerifyOtp} className="space-y-4">
              <div className="rounded-[8px] border border-[#23252a] bg-[#141516] p-3.5 text-xs text-[#d0d6e0] flex items-center justify-between">
                <div>
                  {codeChannel === 'sms' && formattedPhone && <p className="font-bold text-[#f7f8f8]">{formattedPhone}</p>}
                  <p className={codeChannel === 'sms' ? "text-[11px] text-[#8a8f98]" : "font-bold text-[#f7f8f8] break-all"}>{isGoogleLinking ? user?.email : email}</p>
                </div>
                <button
                  type="button"
                  onClick={() => { setStep('form'); setError(null); }}
                  disabled={loading}
                  className="text-xs font-bold text-[#5b8dff] hover:text-[#9cbaff] underline disabled:opacity-50 cursor-pointer"
                >
                  {t('login.edit')}
                </button>
              </div>

              <div className="space-y-2 text-center py-2">
                <Label htmlFor="otp-input" className="text-xs font-bold text-[#d0d6e0] block">
                  {t('login.code_label')}
                </Label>
                <div className="flex justify-center pt-2">
                  <InputOTP
                    id="otp-input"
                    maxLength={6}
                    value={otp}
                    onChange={(val) => setOtp(val)}
                    disabled={loading}
                    autoFocus
                  >
                    <InputOTPGroup>
                      <InputOTPSlot index={0} className="h-12 w-12 rounded-[12px] border-[#23252a] bg-[#0b0c0d] text-base font-semibold tracking-tight text-[#f7f8f8] focus:border-blue-500 focus:bg-[#141516] shadow-2xs" />
                      <InputOTPSlot index={1} className="h-12 w-12 rounded-[12px] border-[#23252a] bg-[#0b0c0d] text-base font-semibold tracking-tight text-[#f7f8f8] focus:border-blue-500 focus:bg-[#141516] shadow-2xs" />
                      <InputOTPSlot index={2} className="h-12 w-12 rounded-[12px] border-[#23252a] bg-[#0b0c0d] text-base font-semibold tracking-tight text-[#f7f8f8] focus:border-blue-500 focus:bg-[#141516] shadow-2xs" />
                    </InputOTPGroup>
                    <InputOTPSeparator className="text-[#d0d6e0]" />
                    <InputOTPGroup>
                      <InputOTPSlot index={3} className="h-12 w-12 rounded-[12px] border-[#23252a] bg-[#0b0c0d] text-base font-semibold tracking-tight text-[#f7f8f8] focus:border-blue-500 focus:bg-[#141516] shadow-2xs" />
                      <InputOTPSlot index={4} className="h-12 w-12 rounded-[12px] border-[#23252a] bg-[#0b0c0d] text-base font-semibold tracking-tight text-[#f7f8f8] focus:border-blue-500 focus:bg-[#141516] shadow-2xs" />
                      <InputOTPSlot index={5} className="h-12 w-12 rounded-[12px] border-[#23252a] bg-[#0b0c0d] text-base font-semibold tracking-tight text-[#f7f8f8] focus:border-blue-500 focus:bg-[#141516] shadow-2xs" />
                    </InputOTPGroup>
                  </InputOTP>
                </div>
              </div>

              <button
                type="submit"
                disabled={loading || otp.length !== 6}
                className="flex h-11 w-full items-center justify-center rounded-[8px] bg-[#2563eb] hover:bg-[#3b76f6] font-semibold text-[14px] text-white shadow-lg shadow-black/40 transition-[color,background-color,border-color,opacity,transform,width] active:scale-[0.99] disabled:opacity-50 cursor-pointer"
              >
                {loading ? (
                  <span className="flex items-center gap-2">
                    <Loader2 className="h-4 w-4 animate-spin text-white" />
                    {t('login.checking')}
                  </span>
                ) : (
                  t("login.verify_continue")
                )}
              </button>

              <div className="flex flex-col items-center gap-2 pt-2 border-t border-[#23252a]">
                {countdown > 0 ? (
                  <p className="text-xs text-[#8a8f98] font-medium">
                    <Trans t={t} i18nKey="login.resend_in" values={{ n: countdown }} components={{ b: <span className="font-bold text-[#5b8dff]" /> }} />
                  </p>
                ) : (
                  <div className="flex items-center gap-1.5 text-xs text-[#d0d6e0]">
                    <span>{t('login.not_received')}</span>
                    <button
                      type="button"
                      onClick={handleResendOtp}
                      disabled={loading}
                      className="font-bold text-[#5b8dff] hover:text-[#9cbaff] underline flex items-center gap-1 disabled:opacity-50 cursor-pointer"
                    >
                      <RotateCw className="h-3 w-3" />
                      {t('login.resend')}
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => { setStep('form'); setError(null); }}
                  disabled={loading}
                  className="text-xs text-[#8a8f98] hover:text-white flex items-center gap-1 mt-1 disabled:opacity-50 cursor-pointer"
                >
                  <ArrowLeft className="h-3 w-3" />
                  {codeChannel === 'email' ? t("login.other_email") : t("login.change_phone")}
                </button>
              </div>
            </form>
          )}

          {/* Mode Switcher Footer */}
          {!isGoogleLinking && (
            <div className="mt-6 text-center">
              {isSignUp ? (
                <p className="text-[13px] text-[#8a8f98]">
                  {t('login.have_account')}{' '}
                  <button
                    type="button"
                    onClick={() => toggleAuthMode('login')}
                    className="font-bold text-[#f7f8f8] hover:text-[#9cbaff] hover:underline cursor-pointer transition-colors"
                  >
                    {t('login.log_in')}
                  </button>
                </p>
              ) : signupsClosed ? null : (
                <p className="text-[13px] text-[#8a8f98]">
                  {t('login.no_account')}{' '}
                  <button
                    type="button"
                    onClick={() => toggleAuthMode('signup')}
                    className="font-bold text-[#f7f8f8] hover:text-[#9cbaff] hover:underline cursor-pointer transition-colors"
                  >
                    {t('login.sign_up')}
                  </button>
                </p>
              )}
            </div>
          )}
        </div>

      </div>

      {/* Two-factor (authenticator app) step of a password / Google sign-in */}
      <Dialog open={Boolean(mfa)} onOpenChange={(open) => { if (!open && !mfaBusy) setMfa(null); }}>
        <DialogContent className="max-w-md rounded-[8px] p-6 shadow-2xl">
          <DialogHeader>
            <div className="mx-auto mb-2 flex h-12 w-12 items-center justify-center rounded-full bg-blue-500/10">
              <ShieldCheck className="h-6 w-6 text-blue-500" aria-hidden="true" />
            </div>
            <DialogTitle className="text-lg font-bold text-[#f7f8f8]">{t('login.mfa_title')}</DialogTitle>
            <DialogDescription className="text-xs text-[#8a8f98]">
              {mfa?.hint?.displayName ? t('login.mfa_desc_named', { name: mfa.hint.displayName }) : t('login.mfa_desc')}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleMfaSubmit} className="space-y-4 pt-2">
            <div className="space-y-1.5">
              <Label htmlFor="mfa-code" className="text-xs font-semibold text-[#d0d6e0]">{t('login.mfa_label')}</Label>
              <Input
                id="mfa-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                autoFocus
                maxLength={6}
                value={mfaCode}
                onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="123456"
                className="h-11 text-center font-mono text-lg tracking-[0.4em]"
                aria-invalid={Boolean(mfaError)}
                aria-describedby={mfaError ? 'mfa-error' : undefined}
              />
              {mfaError && <p id="mfa-error" className="text-xs text-red-400">{mfaError}</p>}
            </div>
            <DialogFooter className="pt-2">
              <Button type="button" variant="outline" onClick={() => setMfa(null)} disabled={mfaBusy}>{t('common:actions.cancel')}</Button>
              <Button type="submit" disabled={mfaBusy || mfaCode.length !== 6}>
                {mfaBusy && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                {t('login.verify')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Forgot password: a code by email / text, or the reset link */}
      <ResetPasswordDialog
        open={forgotPasswordOpen}
        onOpenChange={setForgotPasswordOpen}
        initialIdentifier={forgotPasswordEmail}
        emailCode={emailCodeEnabled}
        sms={smsEnabled}
        onDone={handleResetDone}
      />
    </div>
  );
}
