import React, { useState, useEffect, useRef } from 'react';
import { useAuth } from '@/lib/AuthContext';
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
import { sendPasswordResetEmail } from 'firebase/auth';
import { auth } from '@/lib/firebase';
import { cn } from '@/lib/utils';

import { COUNTRIES } from '@/utils/countries';
import { getCountryFlag } from '@/components/ui/phone-input';

const COUNTRY_CODES = COUNTRIES.map((c) => ({
  code: c.dialCode,
  country: c.code,
  label: `${getCountryFlag(c.code)} +${c.dialCode} (${c.name})`,
}));

export default function Login({ defaultMode = 'login' }) {
  const {
    loginWithGoogle,
    sendOtp,
    loginWithOtp,
    loginWithEmail,
    linkUserPhoneNumber,
    isAuthenticated,
    user,
    logout,
  } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  // Mode: 'login' | 'signup'
  const [authMode, setAuthMode] = useState(
    location.pathname === '/signup' || defaultMode === 'signup' ? 'signup' : 'login'
  );

  // Method for login: 'password' | 'otp'
  const [loginMethod, setLoginMethod] = useState('password');
  const [password, setPassword] = useState('');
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

  // Flow State
  const [step, setStep] = useState('form'); // 'form' | 'otp'
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [countdown, setCountdown] = useState(0);
  const [formattedPhone, setFormattedPhone] = useState('');

  const timerRef = useRef(null);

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

  // If user is authenticated and phone number is already verified, navigate to dashboard
  if (isAuthenticated && !user?.needsPhoneVerification) {
    return <Navigate to="/dashboard" replace />;
  }

  const isSignUp = authMode === 'signup';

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
            displayName: `${firstName.trim()} ${lastName.trim()}`.trim() || targetEmail,
          }
        );
      }
    } catch (err) {
      setError(err.message || 'Invalid or expired verification code. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleResendOtp = async () => {
    if (countdown > 0 || loading) return;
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
      setError(err.message || 'Google authentication failed.');
    } finally {
      setLoading(false);
    }
  };

  const handlePasswordLogin = async (e) => {
    if (e) e.preventDefault();
    setError(null);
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
      console.error('Password login error:', err);
      let msg = err.message || 'Failed to sign in. Please check your email and password.';
      if (
        err.code === 'auth/invalid-credential' ||
        err.code === 'auth/wrong-password' ||
        err.code === 'auth/user-not-found'
      ) {
        msg = 'Invalid email or password. Please check your credentials or log in with OTP.';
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
      await sendPasswordResetEmail(auth, cleanEmail);
      toast.success('Password reset link sent! Please check your email.');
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
    <div className="flex min-h-screen w-screen items-center justify-center bg-[#F4F5F7] p-4 md:p-8 font-sans antialiased text-slate-900 selection:bg-blue-600 selection:text-white">
      {/* Main Container Card matching clean SaaS design */}
      <div className="relative mx-auto flex w-full max-w-[980px] flex-col overflow-hidden rounded-3xl border border-slate-200/90 bg-white shadow-2xl shadow-slate-200/60 md:flex-row md:min-h-[580px]">
        
        {/* Left Column: Solid Slate-50 Hero Banner */}
        <div className="relative flex flex-col justify-between overflow-hidden bg-slate-50 p-8 md:w-[48%] md:p-10 border-b md:border-b-0 md:border-r border-slate-100">
          
          {/* Radial Ambient Glows */}
          <div className="pointer-events-none absolute -left-20 -top-20 h-72 w-72 rounded-full bg-blue-400/15 blur-[100px]" />
          <div className="pointer-events-none absolute bottom-0 right-0 h-80 w-80 rounded-full bg-indigo-400/10 blur-[120px]" />

          {/* Heading and Subtitle */}
          <div className="relative z-10 pt-4">
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-blue-100/80 border border-blue-200 text-blue-700 text-[11px] font-bold mb-4 tracking-wide uppercase">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Nirantar CRM Cloud</span>
            </div>
            <h2 className="text-3xl font-black tracking-tight text-slate-950 md:text-4xl leading-tight">
              {isGoogleLinking ? (
                <>Link Your<br />Phone Number</>
              ) : isSignUp ? (
                <>Get Started<br />with Us</>
              ) : (
                <>Welcome<br />Back to CRM</>
              )}
            </h2>
            <p className="mt-3 text-xs font-medium text-slate-600 leading-relaxed max-w-[300px]">
              {isGoogleLinking
                ? 'Please verify and link your phone number to secure your account and access your CRM.'
                : isSignUp
                ? 'Complete these easy steps to register and launch your multi-agency workspace.'
                : 'Sign in passwordlessly to access your agency and sub-accounts.'}
            </p>
          </div>

          {/* 3 Step Cards at Bottom */}
          <div className="relative z-10 grid grid-cols-3 gap-2.5 pt-12 md:pt-16">
            {/* Step 1 */}
            <div className={`flex flex-col justify-between rounded-2xl p-3.5 transition-all ${
              step === 'form'
                ? 'bg-white text-slate-950 border border-slate-200/80 shadow-md ring-2 ring-blue-500/20'
                : 'bg-white/60 text-slate-600 border border-slate-200/60'
            }`}>
              <div className="flex items-center justify-between">
                <div className={`flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-bold ${
                  step === 'form' ? 'bg-slate-950 text-white' : 'bg-blue-100 text-blue-700'
                }`}>
                  {step === 'otp' ? <CheckCircle2 className="h-4 w-4 text-emerald-600" /> : '1'}
                </div>
              </div>
              <p className={`mt-5 text-[11px] font-bold leading-snug ${
                step === 'form' ? 'text-slate-950' : 'text-slate-700'
              }`}>
                {isGoogleLinking ? 'Google Account' : isSignUp ? 'Sign up account' : 'Enter details'}
              </p>
            </div>

            {/* Step 2 */}
            <div className={`flex flex-col justify-between rounded-2xl p-3.5 transition-all ${
              step === 'otp'
                ? 'bg-white text-slate-950 border border-slate-200/80 shadow-md ring-2 ring-blue-500/20'
                : 'bg-white/60 text-slate-400 border border-slate-200/60'
            }`}>
              <div className="flex items-center justify-between">
                <div className={`flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-bold ${
                  step === 'otp' ? 'bg-slate-950 text-white' : 'bg-slate-200 text-slate-600'
                }`}>
                  2
                </div>
              </div>
              <p className={`mt-5 text-[11px] font-semibold leading-snug ${
                step === 'otp' ? 'text-slate-950 font-bold' : 'text-slate-500'
              }`}>
                {isGoogleLinking ? 'Verify Phone' : step === 'otp' ? 'Verify OTP' : isSignUp ? 'Set up account' : 'Verify code'}
              </p>
            </div>

            {/* Step 3 */}
            <div className="flex flex-col justify-between rounded-2xl bg-white/60 p-3.5 text-slate-400 border border-slate-200/60">
              <div className="flex items-center justify-between">
                <div className="flex h-6 w-6 items-center justify-center rounded-full bg-slate-200 text-[11px] font-bold text-slate-600">
                  3
                </div>
              </div>
              <p className="mt-5 text-[11px] font-semibold text-slate-500 leading-snug">
                Access CRM
              </p>
            </div>
          </div>
        </div>

        {/* Right Column: Clean Light Form */}
        <div className="relative flex flex-col justify-center bg-white p-8 md:w-[52%] md:p-10">
          
          {/* Header Title & Subtitle */}
          <div className="mb-6">
            <h1 className="text-xl font-bold tracking-tight text-slate-950 md:text-2xl">
              {step === 'otp'
                ? 'Enter Verification Code'
                : isGoogleLinking
                ? 'Verify Phone Number'
                : isSignUp
                ? 'Sign Up Account'
                : 'Log In to Account'}
            </h1>
            <p className="mt-1 text-xs text-slate-500 font-medium">
              {step === 'otp'
                ? `Enter the 6-digit SMS code sent to ${formattedPhone}`
                : isGoogleLinking
                ? `Connected as ${user?.email}. Enter your phone number to complete verification.`
                : isSignUp
                ? 'Enter your details to create your account.'
                : 'Enter your email & phone number to sign in passwordlessly.'}
            </p>
          </div>

          {error && (
            <div className="mb-4 rounded-2xl bg-red-50 border border-red-200 p-3 text-xs text-red-700 animate-in fade-in">
              <div className="flex items-start gap-2.5">
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-red-500" />
                <div className="flex-1 space-y-1.5">
                  <p>{error}</p>
                  {!isSignUp && !isGoogleLinking && loginMethod === 'otp' && (
                    <button
                      type="button"
                      onClick={() => { setLoginMethod('password'); setError(null); }}
                      className="font-bold text-blue-700 hover:text-blue-900 underline cursor-pointer text-[11px] block mt-1"
                    >
                      Sign in with Password instead →
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {isGoogleLinking && step === 'form' && (
            <div className="mb-4 flex items-center gap-3 rounded-2xl border border-blue-200 bg-blue-50/80 p-3 text-xs text-blue-800">
              <ShieldCheck className="h-5 w-5 text-blue-600 shrink-0" />
              <div>
                <p className="font-bold text-blue-900">Phone Verification Required</p>
                <p className="text-[11px] text-blue-700">Every account must link a verified phone number before accessing the CRM.</p>
              </div>
            </div>
          )}

          {step === 'form' ? (
            <>
              {/* Social Login Buttons Row (hidden when already logged in with Google and linking phone) */}
              {!isGoogleLinking && (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={handleGoogleLogin}
                      disabled={loading}
                      className="flex h-11 items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-slate-50/80 hover:bg-slate-100 px-4 text-xs font-bold text-slate-800 hover:text-slate-950 transition-all disabled:opacity-50 shadow-2xs cursor-pointer"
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

                    <button
                      type="button"
                      onClick={handleGoogleLogin}
                      disabled={loading}
                      className="flex h-11 items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-slate-50/80 hover:bg-slate-100 px-4 text-xs font-bold text-slate-800 hover:text-slate-950 transition-all disabled:opacity-50 shadow-2xs cursor-pointer"
                    >
                      <svg className="h-4 w-4 fill-current" viewBox="0 0 24 24">
                        <path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0024 12c0-6.63-5.37-12-12-12z" />
                      </svg>
                      <span>GitHub</span>
                    </button>
                  </div>

                  {/* Or Divider */}
                  <div className="relative my-4">
                    <div className="absolute inset-0 flex items-center">
                      <span className="w-full border-t border-slate-200" />
                    </div>
                    <div className="relative flex justify-center text-[10px] uppercase font-bold">
                      <span className="bg-white px-3 text-slate-400">Or continue with credentials</span>
                    </div>
                  </div>

                  {/* Login Method Switcher */}
                  <div className="flex p-1 bg-slate-100/90 rounded-2xl mb-4 border border-slate-200">
                    <button
                      type="button"
                      onClick={() => { setLoginMethod('password'); setError(null); }}
                      className={cn(
                        "flex-1 py-2 text-xs font-bold rounded-xl transition-all flex items-center justify-center gap-1.5 cursor-pointer",
                        loginMethod === 'password'
                          ? "bg-white text-slate-900 shadow-2xs"
                          : "text-slate-500 hover:text-slate-800"
                      )}
                    >
                      <Lock className="w-3.5 h-3.5 text-blue-600" />
                      Sign in with Password
                    </button>
                    <button
                      type="button"
                      onClick={() => { setLoginMethod('otp'); setError(null); }}
                      className={cn(
                        "flex-1 py-2 text-xs font-bold rounded-xl transition-all flex items-center justify-center gap-1.5 cursor-pointer",
                        loginMethod === 'otp'
                          ? "bg-white text-slate-900 shadow-2xs"
                          : "text-slate-500 hover:text-slate-800"
                      )}
                    >
                      <Phone className="w-3.5 h-3.5 text-emerald-600" />
                      Sign in with OTP
                    </button>
                  </div>
                </>
              )}

              {/* Password Login Form */}
              {!isSignUp && !isGoogleLinking && loginMethod === 'password' ? (
                <form onSubmit={handlePasswordLogin} className="space-y-3.5">
                  <div className="space-y-1.5">
                    <Label htmlFor="email" className="text-[11px] font-bold text-slate-700">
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
                        className="h-10 rounded-2xl border-slate-200 bg-slate-50/80 pl-9 px-3.5 text-xs text-slate-900 placeholder:text-slate-400 focus-visible:border-blue-500 focus-visible:ring-blue-500/20 focus-visible:bg-white"
                      />
                      <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-3 pointer-events-none" />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <Label htmlFor="password" className="text-[11px] font-bold text-slate-700">
                        Password
                      </Label>
                      <button
                        type="button"
                        onClick={() => {
                          setForgotPasswordEmail(email);
                          setForgotPasswordOpen(true);
                        }}
                        className="text-[11px] text-blue-600 hover:underline font-medium cursor-pointer"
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
                        className="h-10 rounded-2xl border-slate-200 bg-slate-50/80 pl-9 pr-10 text-xs text-slate-900 placeholder:text-slate-400 focus-visible:border-blue-500 focus-visible:ring-blue-500/20 focus-visible:bg-white"
                      />
                      <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-3 pointer-events-none" />
                      <button
                        type="button"
                        onClick={() => setShowPassword(!showPassword)}
                        className="absolute right-3 top-2.5 text-slate-400 hover:text-slate-600 cursor-pointer"
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={loading || !email.trim() || !password}
                    className="mt-3 flex h-11 w-full items-center justify-center rounded-2xl bg-slate-950 hover:bg-slate-800 font-bold text-xs text-white shadow-lg shadow-slate-950/10 transition-all active:scale-[0.99] disabled:opacity-50 cursor-pointer"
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
              ) : (
                /* Main OTP Form */
                <form onSubmit={handleSendOtp} className="space-y-3.5">
                {/* First Name & Last Name (in Sign Up mode) */}
                {isSignUp && !isGoogleLinking && (
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <Label htmlFor="firstName" className="text-[11px] font-bold text-slate-700">
                        First Name
                      </Label>
                      <Input
                        id="firstName"
                        type="text"
                        placeholder="eg. John"
                        value={firstName}
                        onChange={(e) => setFirstName(e.target.value)}
                        disabled={loading}
                        className="h-10 rounded-2xl border-slate-200 bg-slate-50/80 px-3.5 text-xs text-slate-900 placeholder:text-slate-400 focus-visible:border-blue-500 focus-visible:ring-blue-500/20 focus-visible:bg-white"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="lastName" className="text-[11px] font-bold text-slate-700">
                        Last Name
                      </Label>
                      <Input
                        id="lastName"
                        type="text"
                        placeholder="eg. Francisco"
                        value={lastName}
                        onChange={(e) => setLastName(e.target.value)}
                        disabled={loading}
                        className="h-10 rounded-2xl border-slate-200 bg-slate-50/80 px-3.5 text-xs text-slate-900 placeholder:text-slate-400 focus-visible:border-blue-500 focus-visible:ring-blue-500/20 focus-visible:bg-white"
                      />
                    </div>
                  </div>
                )}

                {/* Email Field */}
                {!isGoogleLinking && (
                  <div className="space-y-1.5">
                    <Label htmlFor="email" className="text-[11px] font-bold text-slate-700">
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
                      className="h-10 rounded-2xl border-slate-200 bg-slate-50/80 px-3.5 text-xs text-slate-900 placeholder:text-slate-400 focus-visible:border-blue-500 focus-visible:ring-blue-500/20 focus-visible:bg-white"
                    />
                  </div>
                )}

                {/* Phone Number Field (with Country Selector) */}
                <div className="space-y-1.5">
                  <Label htmlFor="phone" className="text-[11px] font-bold text-slate-700">
                    {isSignUp || isGoogleLinking ? 'Phone Number *' : 'Phone Number'}
                  </Label>
                  <div className="flex items-center gap-2">
                    <select
                      value={countryCode}
                      onChange={(e) => setCountryCode(e.target.value)}
                      disabled={loading}
                      aria-label="Country Code"
                      className="h-10 w-32 rounded-2xl border border-slate-200 bg-slate-50/80 px-2 text-xs font-bold text-slate-800 focus:border-blue-500 focus:outline-hidden focus:ring-1 focus:ring-blue-500 disabled:opacity-50 cursor-pointer"
                    >
                      {COUNTRY_CODES.map((item) => (
                        <option key={item.country} value={item.code} className="bg-white text-slate-900">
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
                      className="h-10 flex-1 rounded-2xl border-slate-200 bg-slate-50/80 px-3.5 text-xs text-slate-900 placeholder:text-slate-400 focus-visible:border-blue-500 focus-visible:ring-blue-500/20 focus-visible:bg-white"
                    />
                  </div>
                </div>

                <p className="text-[10px] text-slate-500 pt-0.5">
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
                  className="mt-3 flex h-11 w-full items-center justify-center rounded-2xl bg-slate-950 hover:bg-slate-800 font-bold text-xs text-white shadow-lg shadow-slate-950/10 transition-all active:scale-[0.99] disabled:opacity-50 cursor-pointer"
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
                    className="mt-2 flex items-center justify-center gap-1.5 w-full text-xs text-slate-500 hover:text-slate-800 py-1"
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
              <div className="rounded-2xl border border-slate-200 bg-slate-50/80 p-3.5 text-xs text-slate-700 flex items-center justify-between">
                <div>
                  <p className="font-bold text-slate-950">{formattedPhone}</p>
                  <p className="text-[11px] text-slate-500">{isGoogleLinking ? user?.email : email}</p>
                </div>
                <button
                  type="button"
                  onClick={() => { setStep('form'); setError(null); }}
                  disabled={loading}
                  className="text-xs font-bold text-blue-600 hover:text-blue-700 underline disabled:opacity-50 cursor-pointer"
                >
                  Edit
                </button>
              </div>

              <div className="space-y-2 text-center py-2">
                <Label htmlFor="otp-input" className="text-xs font-bold text-slate-700 block">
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
                      <InputOTPSlot index={0} className="h-12 w-12 rounded-xl border-slate-200 bg-slate-50 text-base font-black text-slate-900 focus:border-blue-500 focus:bg-white shadow-2xs" />
                      <InputOTPSlot index={1} className="h-12 w-12 rounded-xl border-slate-200 bg-slate-50 text-base font-black text-slate-900 focus:border-blue-500 focus:bg-white shadow-2xs" />
                      <InputOTPSlot index={2} className="h-12 w-12 rounded-xl border-slate-200 bg-slate-50 text-base font-black text-slate-900 focus:border-blue-500 focus:bg-white shadow-2xs" />
                    </InputOTPGroup>
                    <InputOTPSeparator className="text-slate-300" />
                    <InputOTPGroup>
                      <InputOTPSlot index={3} className="h-12 w-12 rounded-xl border-slate-200 bg-slate-50 text-base font-black text-slate-900 focus:border-blue-500 focus:bg-white shadow-2xs" />
                      <InputOTPSlot index={4} className="h-12 w-12 rounded-xl border-slate-200 bg-slate-50 text-base font-black text-slate-900 focus:border-blue-500 focus:bg-white shadow-2xs" />
                      <InputOTPSlot index={5} className="h-12 w-12 rounded-xl border-slate-200 bg-slate-50 text-base font-black text-slate-900 focus:border-blue-500 focus:bg-white shadow-2xs" />
                    </InputOTPGroup>
                  </InputOTP>
                </div>
              </div>

              <button
                type="submit"
                disabled={loading || otp.length !== 6}
                className="flex h-11 w-full items-center justify-center rounded-2xl bg-slate-950 hover:bg-slate-800 font-bold text-xs text-white shadow-lg shadow-slate-950/10 transition-all active:scale-[0.99] disabled:opacity-50 cursor-pointer"
              >
                {loading ? (
                  <span className="flex items-center gap-2">
                    <Loader2 className="h-4 w-4 animate-spin text-white" />
                    Verifying OTP...
                  </span>
                ) : (
                  'Verify & Continue'
                )}
              </button>

              <div className="flex flex-col items-center gap-2 pt-2 border-t border-slate-100">
                {countdown > 0 ? (
                  <p className="text-xs text-slate-500 font-medium">
                    Resend code in <span className="font-bold text-blue-600">{countdown}s</span>
                  </p>
                ) : (
                  <div className="flex items-center gap-1.5 text-xs text-slate-600">
                    <span>Didn't receive the code?</span>
                    <button
                      type="button"
                      onClick={handleResendOtp}
                      disabled={loading}
                      className="font-bold text-blue-600 hover:text-blue-700 underline flex items-center gap-1 disabled:opacity-50 cursor-pointer"
                    >
                      <RotateCw className="h-3 w-3" />
                      Resend OTP
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => { setStep('form'); setError(null); }}
                  disabled={loading}
                  className="text-xs text-slate-500 hover:text-slate-800 flex items-center gap-1 mt-1 disabled:opacity-50 cursor-pointer"
                >
                  <ArrowLeft className="h-3 w-3" />
                  Change phone number
                </button>
              </div>
            </form>
          )}

          {/* Mode Switcher Footer */}
          {!isGoogleLinking && (
            <div className="mt-6 text-center">
              {isSignUp ? (
                <p className="text-[11px] text-slate-500 font-medium">
                  Already have an account?{' '}
                  <button
                    type="button"
                    onClick={() => toggleAuthMode('login')}
                    className="font-bold text-slate-950 hover:text-blue-600 hover:underline cursor-pointer transition-colors"
                  >
                    Log in
                  </button>
                </p>
              ) : (
                <p className="text-[11px] text-slate-500 font-medium">
                  Don't have an account?{' '}
                  <button
                    type="button"
                    onClick={() => toggleAuthMode('signup')}
                    className="font-bold text-slate-950 hover:text-blue-600 hover:underline cursor-pointer transition-colors"
                  >
                    Sign up
                  </button>
                </p>
              )}
            </div>
          )}
        </div>

      </div>

      {/* Forgot Password Dialog */}
      <Dialog open={forgotPasswordOpen} onOpenChange={setForgotPasswordOpen}>
        <DialogContent className="max-w-md rounded-3xl p-6 shadow-2xl">
          <DialogHeader>
            <div className="w-10 h-10 rounded-2xl bg-blue-100 text-blue-600 flex items-center justify-center mb-2">
              <Key className="w-5 h-5" />
            </div>
            <DialogTitle className="text-lg font-bold text-slate-900">
              Reset Your Password
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500">
              Enter your registered email address and we'll send you instructions to set a new password.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleForgotPassword} className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label htmlFor="resetEmail" className="text-xs font-bold text-slate-700">
                Email Address
              </Label>
              <Input
                id="resetEmail"
                type="email"
                placeholder="you@company.com"
                value={forgotPasswordEmail}
                onChange={(e) => setForgotPasswordEmail(e.target.value)}
                required
                className="h-10 rounded-2xl border-slate-200 text-xs"
              />
            </div>

            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setForgotPasswordOpen(false)}
                className="rounded-xl text-xs"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={sendingReset || !forgotPasswordEmail.trim()}
                className="rounded-xl text-xs bg-blue-600 hover:bg-blue-700 text-white font-bold"
              >
                {sendingReset ? "Sending..." : "Send Reset Link"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
