import React, { useState, useEffect, useRef } from 'react';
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
import { Loader2, RotateCw, ArrowLeft, CheckCircle2, AlertCircle, ShieldCheck, LogOut, Lock, Eye, EyeOff, Mail, Phone, Key } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { toast } from 'sonner';
import { getMultiFactorResolver, TotpMultiFactorGenerator } from 'firebase/auth';
import { httpsCallable } from "@/lib/callable";
import { auth, functions } from '@/lib/firebase';
import { requestPasswordReset, sendVerificationEmail } from '@/lib/accountEmails';
import { cn } from '@/lib/utils';

import { COUNTRIES } from '@/utils/countries';
import { getCountryFlag } from '@/components/ui/phone-input';
import { applyHead } from '@/lib/seo';
import { authHead } from '@/pages/landing/meta';
import { safeNextPath } from '@/lib/safeNextPath';

const COUNTRY_CODES = COUNTRIES.map((c) => ({
  code: c.dialCode,
  country: c.code,
  label: `${getCountryFlag(c.code)} +${c.dialCode} (${c.name})`,
}));

const readReferral = () => { try { return localStorage.getItem(REFERRAL_KEY) || undefined; } catch { return undefined; } };

export default function Login({ defaultMode = 'login' }) {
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
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [forgotPasswordOpen, setForgotPasswordOpen] = useState(false);
  const [forgotPasswordEmail, setForgotPasswordEmail] = useState('');
  const [sendingReset, setSendingReset] = useState(false);

  // Form Fields
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [countryCode, setCountryCode] = useState('91');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [otp, setOtp] = useState('');
  const [codeChannel, setCodeChannel] = useState('sms'); // where the code being entered was sent: 'sms' | 'email'

  // Flow State
  const [step, setStep] = useState('form'); // 'form' | 'otp'
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [offerReset, setOfferReset] = useState(false); // the error is solved by a password reset link
  const [countdown, setCountdown] = useState(0);
  const [formattedPhone, setFormattedPhone] = useState('');
  // What we show: the server only returns a masked number when the user typed just an e-mail.
  const [phoneHint, setPhoneHint] = useState('');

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
    httpsCallable(functions, 'getPlatformStatus')({})
      .then((r) => { if (!cancelled) setPlatform(r.data || null); })
      .catch(() => { /* not deployed / offline: behave as before */ });
    return () => { cancelled = true; };
  }, []);
  const signupsClosed = platform?.allowSelfRegistration === false;

  // Affiliate links: /signup?ref=CODE. Kept until the first profile is created (AuthContext sends and clears it).
  useEffect(() => {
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
        setError('This account uses a second factor that this sign-in page does not support. Contact your administrator.');
        return true;
      }
      setMfaCode('');
      setMfaError('');
      setMfa({ resolver, hint });
    } catch (e) {
      setError(e?.message || 'Two-factor sign-in failed. Please try again.');
    }
    return true;
  };

  const handleMfaSubmit = async (e) => {
    if (e) e.preventDefault();
    const code = mfaCode.replace(/\D/g, '');
    if (code.length !== 6) { setMfaError('Enter the 6-digit code from your authenticator app.'); return; }
    setMfaBusy(true);
    setMfaError('');
    try {
      const assertion = TotpMultiFactorGenerator.assertionForSignIn(mfa.hint.uid, code);
      await mfa.resolver.resolveSignIn(assertion);
      setMfa(null); // onAuthStateChanged takes over from here
    } catch (err) {
      setMfaError(err?.code === 'auth/invalid-verification-code' || err?.code === 'auth/totp-challenge-timeout'
        ? 'That code is not valid. Check the time on your phone and try the newest code.'
        : err?.message || 'Could not verify the code.');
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
  const methods = isSignUp
    ? [['password', 'Sign up with Password', Lock], smsEnabled && ['otp', 'Sign up with OTP', Phone]].filter(Boolean)
    : [['password', 'Password', Lock], emailCodeEnabled && ['email', 'Email me a code', Mail], smsEnabled && ['otp', 'Text me a code', Phone]].filter(Boolean);
  const method = methods.some(([id]) => id === loginMethod) ? loginMethod : 'password';
  const chooseMethod = (id) => { setLoginMethod(id); setError(null); setOfferReset(false); };

  /** GHL-style sign-up: name, email, password -> new agency (card + trial come next in the app). */
  const handlePasswordSignup = async (e) => {
    if (e) e.preventDefault();
    setError(null);
    if (signupsClosed) { setError('New sign-ups are closed. Ask an agency to invite you instead.'); return; }
    const cleanEmail = email.trim().toLowerCase();
    if (!firstName.trim()) { setError('Please enter your first name.'); return; }
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) { setError('Please enter a valid email address.'); return; }
    if (password.length < 8) { setError('Use at least 8 characters for your password.'); return; }
    if (password !== confirmPassword) { setError('The two passwords do not match.'); return; }
    setLoading(true);
    try {
      const created = await signupWithEmail(cleanEmail, password, `${firstName.trim()} ${lastName.trim()}`.trim());
      // Confirm the address (needed later for invites restricted to it); never blocks sign-up.
      if (created) sendVerificationEmail().catch(() => {});
    } catch (err) {
      const code = err?.code || '';
      setError(
        code === 'auth/email-already-in-use' ? 'An account with this email already exists. Sign in instead, or reset your password.'
          : code === 'auth/weak-password' ? 'That password is too weak. Use at least 8 characters with letters and numbers.'
          : code === 'auth/operation-not-allowed' ? 'Email sign-up is turned off for this app. Ask the administrator to enable Email/Password in Firebase Authentication.'
          : err?.message || 'Could not create your account.'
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
        setError('Please enter your first name.');
        return;
      }
      if (!targetEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail)) {
        setError('Please enter a valid email address.');
        return;
      }
      if (!cleanNumber || cleanNumber.length < 7) {
        setError('Please enter a valid phone number.');
        return;
      }
    }

    // Login validations (either email OR phone is sufficient)
    if (!isGoogleLinking && !isSignUp) {
      if (!targetEmail && (!cleanNumber || cleanNumber.length < 7)) {
        setError('Please enter your email address or phone number.');
        return;
      }
      if (targetEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail)) {
        setError('Please enter a valid email address.');
        return;
      }
      if (cleanNumber && cleanNumber.length < 7) {
        setError('Please enter a valid phone number.');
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
      setPhoneHint(res?.phoneHint || res?.phoneNumber || fullPhone || '');
      setCodeChannel('sms');
      setStep('otp');
      setOtp('');
      setCountdown(60);
    } catch (err) {
      let msg = err.message || 'Failed to send OTP. Please check your phone number or email.';
      if (msg.includes('SMS authentication service is not configured') || msg.includes('SMS authentication')) {
        msg = 'SMS authentication is not configured yet. Please sign in using your Password, or contact your administrator to configure SMS.';
      }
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
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) { setError('Please enter a valid email address.'); return; }
    setLoading(true);
    try {
      const res = await sendEmailCode(cleanEmail);
      setCodeChannel('email');
      setStep('otp');
      setOtp('');
      setCountdown(res?.resendInSeconds || 30);
    } catch (err) {
      setError(err.message || 'We could not send a code. Please try again.');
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
      setError('Please enter the complete 6-digit verification code.');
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
      setError(err.message || 'Invalid or expired verification code. Please try again.');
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
      setError(err.message || 'Failed to resend OTP.');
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
      setError(err.message || 'Google authentication failed.');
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
      setError('Please enter a valid email address.');
      return;
    }
    if (!password) {
      setError('Please enter your password.');
      return;
    }

    setLoading(true);
    try {
      await loginWithEmail(cleanEmail, password);
    } catch (err) {
      if (startSecondFactor(err)) return;
      console.error('Password login error:', err);
      let msg = err.message || 'Failed to sign in. Please check your email and password.';
      if (
        err.code === 'auth/invalid-credential' ||
        err.code === 'auth/wrong-password' ||
        err.code === 'auth/user-not-found'
      ) {
        msg = methods.length > 1 ? 'Invalid email or password. Check them, or sign in with a code.' : 'Invalid email or password. Please check your credentials.';
      } else if (err.code === 'auth/too-many-requests') {
        msg = 'Access temporarily disabled due to many failed login attempts. Please reset your password or try again later.';
      }
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  const handleForgotPassword = async (e) => {
    if (e) e.preventDefault();
    const cleanEmail = forgotPasswordEmail.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      toast.error('Please enter a valid email address.');
      return;
    }
    setSendingReset(true);
    try {
      const { sent } = await requestPasswordReset(cleanEmail);
      if (!sent) {
        toast.error("We couldn't send the reset email right now. Try again in a few minutes.");
        return;
      }
      toast.success(`If there is an account for ${cleanEmail}, we sent it a reset link. Check your inbox and spam folder.`);
      setForgotPasswordOpen(false);
      setForgotPasswordEmail('');
    } catch (err) {
      console.error('Forgot password error:', err);
      toast.error(err.message || 'Failed to send password reset email.');
    } finally {
      setSendingReset(false);
    }
  };

  return (
    <div className="flex min-h-screen w-screen items-center justify-center bg-[#08090a] p-4 md:p-8 font-sans antialiased text-[#f7f8f8] selection:bg-blue-600 selection:text-white">
      {/* Main Container Card matching clean SaaS design */}
      <div className="relative mx-auto flex w-full max-w-[980px] flex-col overflow-hidden rounded-2xl border border-[#23252a]/90 bg-[#0f1011] shadow-2xl shadow-black/40 md:flex-row md:min-h-[580px]">
        
        {/* Left Column: Solid Slate-50 Hero Banner */}
        <div className="relative flex flex-col justify-between overflow-hidden bg-[#0b0c0d] p-8 md:w-[48%] md:p-10 border-b md:border-b-0 md:border-r border-[#23252a]">
          
          {/* Radial Ambient Glows */}
          <div className="pointer-events-none absolute -left-20 -top-20 h-72 w-72 rounded-full bg-blue-400/15 blur-[100px]" />
          <div className="pointer-events-none absolute bottom-0 right-0 h-80 w-80 rounded-full bg-blue-400/10 blur-[120px]" />

          {/* Heading and Subtitle */}
          <div className="relative z-10 pt-4">
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#2563eb]/15 border border-[#2563eb]/30 text-[#7aa2ff] text-[11px] font-bold mb-4 tracking-wide uppercase">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Nirantar CRM Cloud</span>
            </div>
            <p className="text-3xl font-semibold tracking-tight text-[#f7f8f8] md:text-4xl leading-tight">
              {isGoogleLinking ? (
                <>Link Your<br />Phone Number</>
              ) : isSignUp ? (
                <>Get Started<br />with Us</>
              ) : (
                <>Welcome<br />Back to CRM</>
              )}
            </p>
            <p className="mt-3 text-xs font-medium text-[#d0d6e0] leading-relaxed max-w-[300px]">
              {isGoogleLinking
                ? 'Please verify and link your phone number to secure your account and access your CRM.'
                : isSignUp
                ? 'Complete these easy steps to register and launch your multi-agency workspace.'
                : 'Sign in to access your agency and sub-accounts.'}
            </p>
          </div>

          {/* 3 Step Cards at Bottom */}
          <div className="relative z-10 grid grid-cols-3 gap-2.5 pt-12 md:pt-16">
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
                {isGoogleLinking ? 'Google Account' : isSignUp ? 'Sign up account' : 'Enter details'}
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
                {isGoogleLinking ? 'Verify Phone' : step === 'otp' ? 'Verify OTP' : isSignUp ? 'Set up account' : 'Verify code'}
              </p>
            </div>

            {/* Step 3 */}
            <div className="flex flex-col justify-between rounded-[8px] bg-[#0f1011]/60 p-3.5 text-[#8a8f98] border border-[#23252a]">
              <div className="flex items-center justify-between">
                <div className="flex h-6 w-6 items-center justify-center rounded-full bg-[#23252a] text-[11px] font-bold text-[#d0d6e0]">
                  3
                </div>
              </div>
              <p className="mt-5 text-[11px] font-semibold text-[#8a8f98] leading-snug">
                Access CRM
              </p>
            </div>
          </div>
        </div>

        {/* Right Column: Clean Light Form */}
        <div className="relative flex flex-col justify-center bg-[#0f1011] p-8 md:w-[52%] md:p-10">
          
          {/* Header Title & Subtitle */}
          <div className="mb-6">
            <h1 className="text-xl font-bold tracking-tight text-[#f7f8f8] md:text-2xl">
              {step === 'otp'
                ? 'Enter Verification Code'
                : isGoogleLinking
                ? 'Verify Phone Number'
                : isSignUp
                ? 'Sign Up Account'
                : 'Log In to Account'}
            </h1>
            <p className="mt-1 text-xs text-[#8a8f98] font-medium">
              {step === 'otp'
                ? codeChannel === 'email'
                  ? `If there is an account for ${email.trim()}, we sent it a 6-digit code. It expires in 10 minutes.`
                  : `Enter the 6-digit SMS code sent to ${phoneHint || formattedPhone}`
                : isGoogleLinking
                ? `Connected as ${user?.email}. Enter your phone number to complete verification.`
                : isSignUp
                ? 'Enter your details to create your account.'
                : method === 'otp' ? 'Enter your email or phone and we will text you a code.'
                : method === 'email' ? 'Enter your email and we will send you a code.'
                : 'Sign in with your email and password.'}
            </p>
          </div>

          {platform?.maintenanceMode && (
            <div role="status" className="mb-4 rounded-[8px] border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
              <p className="font-semibold">Maintenance in progress</p>
              <p className="mt-1">{platform.maintenanceMessage || 'The platform is under maintenance. Please try again later.'}</p>
            </div>
          )}
          {isSignUp && signupsClosed && !isGoogleLinking && (
            <div role="status" className="mb-4 rounded-[8px] border border-[#23252a] bg-white/5 p-3 text-xs text-[#d0d6e0]">
              New sign-ups are closed. Ask an agency to invite you, or log in if you already have an account.
            </div>
          )}
          {error && (
            <div className="mb-4 rounded-[8px] bg-red-500/10 border border-red-500/30 p-3 text-xs text-red-300 animate-in fade-in">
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
                      Sign in with Password instead →
                    </button>
                  )}
                  {offerReset && (
                    <button
                      type="button"
                      onClick={() => { setForgotPasswordEmail(email); setForgotPasswordOpen(true); }}
                      className="font-bold text-[#7aa2ff] hover:text-[#9cbaff] underline cursor-pointer text-[11px] block mt-1"
                    >
                      Email me a reset link →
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
                <p className="font-bold text-[#7aa2ff]">Phone Verification Required</p>
                <p className="text-[11px] text-[#7aa2ff]">Verify your phone once to protect your agency. We will text you a 6-digit code.</p>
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
                      className="flex h-11 items-center justify-center gap-2 rounded-[8px] border border-[#23252a] bg-[#141516] hover:bg-[#18191a] px-4 text-xs font-bold text-[#f7f8f8] hover:text-white transition-[color,background-color,border-color,opacity,transform,width] disabled:opacity-50 shadow-2xs cursor-pointer"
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
                      <span>Google</span>
                    </button>
                  </div>

                  {/* Or Divider */}
                  <div className="relative my-4">
                    <div className="absolute inset-0 flex items-center">
                      <span className="w-full border-t border-[#23252a]" />
                    </div>
                    <div className="relative flex justify-center text-[10px] uppercase font-bold">
                      <span className="bg-[#0f1011] px-3 text-[#8a8f98]">Or continue with credentials</span>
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
                    <Label htmlFor="email" className="text-[11px] font-bold text-[#d0d6e0]">
                      Email Address
                    </Label>
                    <div className="relative">
                      <Input
                        id="email"
                        type="email"
                        placeholder="colleague@yourcompany.com"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        required
                        disabled={loading}
                        className="h-10 rounded-[8px] border-[#23252a] bg-[#141516] pl-9 pr-3.5 text-xs text-[#f7f8f8] placeholder:text-ink-2 focus-visible:border-blue-500 focus-visible:ring-blue-500/20 focus-visible:bg-[#141516]"
                      />
                      <Mail className="w-4 h-4 text-[#8a8f98] absolute left-3 top-3 pointer-events-none" />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <Label htmlFor="password" className="text-[11px] font-bold text-[#d0d6e0]">
                        Password
                      </Label>
                      <button
                        type="button"
                        onClick={() => {
                          setForgotPasswordEmail(email);
                          setForgotPasswordOpen(true);
                        }}
                        className="text-[11px] text-[#5b8dff] hover:underline font-medium cursor-pointer"
                      >
                        Forgot password?
                      </button>
                    </div>
                    <div className="relative">
                      <Input
                        id="password"
                        type={showPassword ? "text" : "password"}
                        placeholder="Enter your password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        required
                        disabled={loading}
                        className="h-10 rounded-[8px] border-[#23252a] bg-[#141516] pl-9 pr-10 text-xs text-[#f7f8f8] placeholder:text-ink-2 focus-visible:border-blue-500 focus-visible:ring-blue-500/20 focus-visible:bg-[#141516]"
                      />
                      <Lock className="w-4 h-4 text-[#8a8f98] absolute left-3 top-3 pointer-events-none" />
                      <button
                        type="button"
                        onClick={() => setShowPassword(!showPassword)}
                        className="absolute right-3 top-2.5 text-[#8a8f98] hover:text-[#d0d6e0] cursor-pointer"
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={loading || !email.trim() || !password}
                    className="mt-3 flex h-11 w-full items-center justify-center rounded-[8px] bg-[#2563eb] hover:bg-[#3b76f6] font-bold text-xs text-white shadow-lg shadow-black/40 transition-[color,background-color,border-color,opacity,transform,width] active:scale-[0.99] disabled:opacity-50 cursor-pointer"
                  >
                    {loading ? (
                      <span className="flex items-center gap-2">
                        <Loader2 className="h-4 w-4 animate-spin text-white" />
                        Signing in...
                      </span>
                    ) : (
                      'Sign In with Password'
                    )}
                  </button>
                </form>
              ) : !isSignUp && !isGoogleLinking && method === 'email' ? (
                /* Emailed code */
                <form onSubmit={handleSendEmailCode} className="space-y-3.5">
                  <div className="space-y-1.5">
                    <Label htmlFor="code-email" className="text-[11px] font-bold text-[#d0d6e0]">
                      Email Address
                    </Label>
                    <div className="relative">
                      <Input
                        id="code-email"
                        type="email"
                        autoComplete="email"
                        placeholder="colleague@yourcompany.com"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        required
                        disabled={loading}
                        className="h-10 rounded-[8px] border-[#23252a] bg-[#141516] pl-9 pr-3.5 text-xs text-[#f7f8f8] placeholder:text-ink-2 focus-visible:border-blue-500 focus-visible:ring-blue-500/20 focus-visible:bg-[#141516]"
                      />
                      <Mail aria-hidden="true" className="w-4 h-4 text-[#8a8f98] absolute left-3 top-3 pointer-events-none" />
                    </div>
                  </div>
                  <p className="text-[10px] text-[#8a8f98] pt-0.5">
                    We email a 6-digit code to the address you sign in with. No password needed.
                  </p>
                  <button
                    type="submit"
                    disabled={loading || !email.trim()}
                    className="mt-3 flex h-11 w-full items-center justify-center rounded-[8px] bg-[#2563eb] hover:bg-[#3b76f6] font-bold text-xs text-white shadow-lg shadow-black/40 transition-[color,background-color,border-color,opacity,transform,width] active:scale-[0.99] disabled:opacity-50 cursor-pointer"
                  >
                    {loading ? (
                      <span className="flex items-center gap-2">
                        <Loader2 className="h-4 w-4 animate-spin text-white" />
                        Sending code...
                      </span>
                    ) : (
                      'Email me a code'
                    )}
                  </button>
                </form>
              ) : isSignUp && !isGoogleLinking && method === 'password' ? (
                /* Email + password sign-up */
                <form onSubmit={handlePasswordSignup} className="space-y-3.5">
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <Label htmlFor="su-first" className="text-[11px] font-bold text-[#d0d6e0]">First Name *</Label>
                      <Input id="su-first" type="text" autoComplete="given-name" placeholder="eg. John" value={firstName} onChange={(e) => setFirstName(e.target.value)} disabled={loading} className="h-10 rounded-[8px] border-[#23252a] bg-[#141516] px-3.5 text-xs text-[#f7f8f8] placeholder:text-ink-2 focus-visible:border-blue-500 focus-visible:ring-blue-500/20 focus-visible:bg-[#141516]" />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="su-last" className="text-[11px] font-bold text-[#d0d6e0]">Last Name</Label>
                      <Input id="su-last" type="text" autoComplete="family-name" placeholder="eg. Francisco" value={lastName} onChange={(e) => setLastName(e.target.value)} disabled={loading} className="h-10 rounded-[8px] border-[#23252a] bg-[#141516] px-3.5 text-xs text-[#f7f8f8] placeholder:text-ink-2 focus-visible:border-blue-500 focus-visible:ring-blue-500/20 focus-visible:bg-[#141516]" />
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="su-email" className="text-[11px] font-bold text-[#d0d6e0]">Work Email *</Label>
                    <Input id="su-email" type="email" autoComplete="email" placeholder="eg. john@youragency.com" value={email} onChange={(e) => setEmail(e.target.value)} required disabled={loading} className="h-10 rounded-[8px] border-[#23252a] bg-[#141516] px-3.5 text-xs text-[#f7f8f8] placeholder:text-ink-2 focus-visible:border-blue-500 focus-visible:ring-blue-500/20 focus-visible:bg-[#141516]" />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <Label htmlFor="su-pass" className="text-[11px] font-bold text-[#d0d6e0]">Password *</Label>
                      <Input id="su-pass" type={showPassword ? 'text' : 'password'} autoComplete="new-password" placeholder="At least 8 characters" value={password} onChange={(e) => setPassword(e.target.value)} required disabled={loading} className="h-10 rounded-[8px] border-[#23252a] bg-[#141516] px-3.5 text-xs text-[#f7f8f8] placeholder:text-ink-2 focus-visible:border-blue-500 focus-visible:ring-blue-500/20 focus-visible:bg-[#141516]" />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="su-pass2" className="text-[11px] font-bold text-[#d0d6e0]">Confirm Password *</Label>
                      <Input id="su-pass2" type={showPassword ? 'text' : 'password'} autoComplete="new-password" placeholder="Repeat it" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} required disabled={loading} className="h-10 rounded-[8px] border-[#23252a] bg-[#141516] px-3.5 text-xs text-[#f7f8f8] placeholder:text-ink-2 focus-visible:border-blue-500 focus-visible:ring-blue-500/20 focus-visible:bg-[#141516]" />
                    </div>
                  </div>
                  <label className="flex items-center gap-2 text-[11px] text-[#8a8f98] cursor-pointer">
                    <input type="checkbox" checked={showPassword} onChange={(e) => setShowPassword(e.target.checked)} /> Show password
                  </label>
                  <p className="text-[10px] text-[#8a8f98]">You'll pick a plan and start your 14-day free trial next. Nothing is charged today.</p>
                  <button
                    type="submit"
                    disabled={loading || !firstName.trim() || !email.trim() || !password || !confirmPassword}
                    className="mt-3 flex h-11 w-full items-center justify-center rounded-[8px] bg-[#2563eb] hover:bg-[#3b76f6] font-bold text-xs text-white shadow-lg shadow-black/40 transition-[color,background-color,border-color,opacity,transform,width] active:scale-[0.99] disabled:opacity-50 cursor-pointer"
                  >
                    {loading ? (
                      <span className="flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin text-white" />Creating your account…</span>
                    ) : 'Create Account'}
                  </button>
                </form>
              ) : (
                /* Main OTP Form */
                <form onSubmit={handleSendOtp} className="space-y-3.5">
                {/* First Name & Last Name (in Sign Up mode) */}
                {isSignUp && !isGoogleLinking && (
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <Label htmlFor="firstName" className="text-[11px] font-bold text-[#d0d6e0]">
                        First Name
                      </Label>
                      <Input
                        id="firstName"
                        type="text"
                        placeholder="eg. John"
                        value={firstName}
                        onChange={(e) => setFirstName(e.target.value)}
                        disabled={loading}
                        className="h-10 rounded-[8px] border-[#23252a] bg-[#141516] px-3.5 text-xs text-[#f7f8f8] placeholder:text-ink-2 focus-visible:border-blue-500 focus-visible:ring-blue-500/20 focus-visible:bg-[#141516]"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="lastName" className="text-[11px] font-bold text-[#d0d6e0]">
                        Last Name
                      </Label>
                      <Input
                        id="lastName"
                        type="text"
                        placeholder="eg. Francisco"
                        value={lastName}
                        onChange={(e) => setLastName(e.target.value)}
                        disabled={loading}
                        className="h-10 rounded-[8px] border-[#23252a] bg-[#141516] px-3.5 text-xs text-[#f7f8f8] placeholder:text-ink-2 focus-visible:border-blue-500 focus-visible:ring-blue-500/20 focus-visible:bg-[#141516]"
                      />
                    </div>
                  </div>
                )}

                {/* Email Field */}
                {!isGoogleLinking && (
                  <div className="space-y-1.5">
                    <Label htmlFor="email" className="text-[11px] font-bold text-[#d0d6e0]">
                      {isSignUp ? 'Email Address *' : 'Email Address'}
                    </Label>
                    <Input
                      id="email"
                      type="email"
                      placeholder={isSignUp ? 'eg. johnfrans@gmail.com' : 'eg. alex@company.com (or enter phone below)'}
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      required={isSignUp}
                      disabled={loading}
                      className="h-10 rounded-[8px] border-[#23252a] bg-[#141516] px-3.5 text-xs text-[#f7f8f8] placeholder:text-ink-2 focus-visible:border-blue-500 focus-visible:ring-blue-500/20 focus-visible:bg-[#141516]"
                    />
                  </div>
                )}

                {/* Phone Number Field (with Country Selector) */}
                <div className="space-y-1.5">
                  <Label htmlFor="phone" className="text-[11px] font-bold text-[#d0d6e0]">
                    {isSignUp || isGoogleLinking ? 'Phone Number *' : 'Phone Number'}
                  </Label>
                  <div className="flex items-center gap-2">
                    <select
                      value={countryCode}
                      onChange={(e) => setCountryCode(e.target.value)}
                      disabled={loading}
                      aria-label="Country Code"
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
                      placeholder={isSignUp || isGoogleLinking ? 'eg. 9876543210' : 'eg. 9876543210 (or enter email above)'}
                      value={phoneNumber}
                      onChange={(e) => setPhoneNumber(e.target.value)}
                      required={isSignUp || isGoogleLinking}
                      disabled={loading}
                      className="h-10 flex-1 rounded-[8px] border-[#23252a] bg-[#141516] px-3.5 text-xs text-[#f7f8f8] placeholder:text-ink-2 focus-visible:border-blue-500 focus-visible:ring-blue-500/20 focus-visible:bg-[#141516]"
                    />
                  </div>
                </div>

                <p className="text-[10px] text-[#8a8f98] pt-0.5">
                  A 6-digit SMS verification OTP code will be sent to your registered phone.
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
                  className="mt-3 flex h-11 w-full items-center justify-center rounded-[8px] bg-[#2563eb] hover:bg-[#3b76f6] font-bold text-xs text-white shadow-lg shadow-black/40 transition-[color,background-color,border-color,opacity,transform,width] active:scale-[0.99] disabled:opacity-50 cursor-pointer"
                >
                  {loading ? (
                    <span className="flex items-center gap-2">
                      <Loader2 className="h-4 w-4 animate-spin text-white" />
                      Sending OTP...
                    </span>
                  ) : isGoogleLinking ? (
                    'Send Verification OTP'
                  ) : isSignUp ? (
                    'Sign Up with OTP'
                  ) : (
                    'Log In with OTP'
                  )}
                </button>

                {isGoogleLinking && (
                  <button
                    type="button"
                    onClick={() => logout(false)}
                    className="mt-2 flex items-center justify-center gap-1.5 w-full text-xs text-[#8a8f98] hover:text-white py-1"
                  >
                    <LogOut className="h-3 w-3" />
                    Sign out / use another account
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
                  {codeChannel === 'sms' && <p className="font-bold text-[#f7f8f8]">{phoneHint || formattedPhone}</p>}
                  <p className={codeChannel === 'sms' ? "text-[11px] text-[#8a8f98]" : "font-bold text-[#f7f8f8] break-all"}>{isGoogleLinking ? user?.email : email}</p>
                </div>
                <button
                  type="button"
                  onClick={() => { setStep('form'); setError(null); }}
                  disabled={loading}
                  className="text-xs font-bold text-[#5b8dff] hover:text-[#9cbaff] underline disabled:opacity-50 cursor-pointer"
                >
                  Edit
                </button>
              </div>

              <div className="space-y-2 text-center py-2">
                <Label htmlFor="otp-input" className="text-xs font-bold text-[#d0d6e0] block">
                  Enter 6-digit verification code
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
                className="flex h-11 w-full items-center justify-center rounded-[8px] bg-[#2563eb] hover:bg-[#3b76f6] font-bold text-xs text-white shadow-lg shadow-black/40 transition-[color,background-color,border-color,opacity,transform,width] active:scale-[0.99] disabled:opacity-50 cursor-pointer"
              >
                {loading ? (
                  <span className="flex items-center gap-2">
                    <Loader2 className="h-4 w-4 animate-spin text-white" />
                    Checking code...
                  </span>
                ) : (
                  'Verify & Continue'
                )}
              </button>

              <div className="flex flex-col items-center gap-2 pt-2 border-t border-[#23252a]">
                {countdown > 0 ? (
                  <p className="text-xs text-[#8a8f98] font-medium">
                    Resend code in <span className="font-bold text-[#5b8dff]">{countdown}s</span>
                  </p>
                ) : (
                  <div className="flex items-center gap-1.5 text-xs text-[#d0d6e0]">
                    <span>Didn't receive the code?</span>
                    <button
                      type="button"
                      onClick={handleResendOtp}
                      disabled={loading}
                      className="font-bold text-[#5b8dff] hover:text-[#9cbaff] underline flex items-center gap-1 disabled:opacity-50 cursor-pointer"
                    >
                      <RotateCw className="h-3 w-3" />
                      Resend code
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
                  {codeChannel === 'email' ? 'Use a different email' : 'Change phone number'}
                </button>
              </div>
            </form>
          )}

          {/* Mode Switcher Footer */}
          {!isGoogleLinking && (
            <div className="mt-6 text-center">
              {isSignUp ? (
                <p className="text-[11px] text-[#8a8f98] font-medium">
                  Already have an account?{' '}
                  <button
                    type="button"
                    onClick={() => toggleAuthMode('login')}
                    className="font-bold text-[#f7f8f8] hover:text-[#9cbaff] hover:underline cursor-pointer transition-colors"
                  >
                    Log in
                  </button>
                </p>
              ) : signupsClosed ? null : (
                <p className="text-[11px] text-[#8a8f98] font-medium">
                  Don't have an account?{' '}
                  <button
                    type="button"
                    onClick={() => toggleAuthMode('signup')}
                    className="font-bold text-[#f7f8f8] hover:text-[#9cbaff] hover:underline cursor-pointer transition-colors"
                  >
                    Sign up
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
            <DialogTitle className="text-lg font-bold text-[#f7f8f8]">Two-step verification</DialogTitle>
            <DialogDescription className="text-xs text-[#8a8f98]">
              Enter the 6-digit code from your authenticator app{mfa?.hint?.displayName ? ` (${mfa.hint.displayName})` : ''}.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleMfaSubmit} className="space-y-4 pt-2">
            <div className="space-y-1.5">
              <Label htmlFor="mfa-code" className="text-xs font-semibold text-[#d0d6e0]">Authentication code</Label>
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
              <Button type="button" variant="outline" onClick={() => setMfa(null)} disabled={mfaBusy}>Cancel</Button>
              <Button type="submit" disabled={mfaBusy || mfaCode.length !== 6}>
                {mfaBusy && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                Verify
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Forgot Password Dialog */}
      <Dialog open={forgotPasswordOpen} onOpenChange={setForgotPasswordOpen}>
        <DialogContent className="max-w-md rounded-[8px] p-6 shadow-2xl">
          <DialogHeader>
            <div className="w-10 h-10 rounded-[8px] bg-[#2563eb]/15 text-[#5b8dff] flex items-center justify-center mb-2">
              <Key className="w-5 h-5" />
            </div>
            <DialogTitle className="text-lg font-bold text-[#f7f8f8]">
              Reset Your Password
            </DialogTitle>
            <DialogDescription className="text-xs text-[#8a8f98]">
              Enter your registered email address and we'll send you instructions to set a new password.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleForgotPassword} className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label htmlFor="resetEmail" className="text-xs font-bold text-[#d0d6e0]">
                Email Address
              </Label>
              <Input
                id="resetEmail"
                type="email"
                placeholder="you@company.com"
                value={forgotPasswordEmail}
                onChange={(e) => setForgotPasswordEmail(e.target.value)}
                required
                className="h-10 rounded-[8px] border-[#23252a] text-xs"
              />
            </div>

            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setForgotPasswordOpen(false)}
                className="rounded-[12px] text-xs"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={sendingReset || !forgotPasswordEmail.trim()}
                className="rounded-[12px] text-xs bg-blue-600 hover:bg-[#3b76f6] text-white font-bold"
              >
                {sendingReset ? "Sending…" : "Send Reset Link"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
