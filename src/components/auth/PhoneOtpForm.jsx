import React, { useState, useEffect, useRef } from 'react';
import { useAuth } from '@/lib/AuthContext';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  InputOTP,
  InputOTPGroup,
  InputOTPSlot,
  InputOTPSeparator,
} from '@/components/ui/input-otp';
import { Loader2, Phone, RotateCw, ArrowLeft, ShieldCheck, AlertCircle } from 'lucide-react';

import { COUNTRIES } from '@/utils/countries';
import { getCountryFlag } from '@/components/ui/phone-input';

const COUNTRY_CODES = COUNTRIES.map((c) => ({
  code: c.dialCode,
  country: c.code,
  label: `${getCountryFlag(c.code)} +${c.dialCode} (${c.name})`,
}));

export default function PhoneOtpForm() {
  const { sendOtp, loginWithOtp } = useAuth();

  const [countryCode, setCountryCode] = useState('91');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [otp, setOtp] = useState('');
  const [step, setStep] = useState('phone'); // 'phone' | 'otp'
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [countdown, setCountdown] = useState(0);
  const [formattedPhone, setFormattedPhone] = useState('');

  const timerRef = useRef(null);

  // Countdown timer handler for OTP resend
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

  const handleSendOtp = async (e) => {
    if (e) e.preventDefault();
    setError(null);

    const cleanNumber = phoneNumber.trim().replace(/\D/g, '');
    if (!cleanNumber || cleanNumber.length < 7) {
      setError('Please enter a valid phone number.');
      return;
    }

    setLoading(true);
    try {
      const fullPhone = `+${countryCode}${cleanNumber}`;
      const res = await sendOtp(fullPhone, countryCode);
      setFormattedPhone(res?.phoneNumber || fullPhone);
      setStep('otp');
      setOtp('');
      setCountdown(60); // 60s countdown
    } catch (err) {
      setError(err.message || 'Failed to send OTP. Please check your number.');
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyOtp = async (e) => {
    if (e) e.preventDefault();
    setError(null);

    const cleanOtp = otp.trim();
    if (cleanOtp.length !== 6) {
      setError('Please enter all 6 digits of the verification code.');
      return;
    }

    setLoading(true);
    try {
      await loginWithOtp(formattedPhone || `+${countryCode}${phoneNumber.trim()}`, cleanOtp, countryCode);
    } catch (err) {
      setError(err.message || 'Invalid verification code. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleResendOtp = async () => {
    if (countdown > 0 || loading) return;
    setError(null);
    setLoading(true);
    try {
      await sendOtp(formattedPhone || `+${countryCode}${phoneNumber.trim()}`, countryCode);
      setCountdown(60);
      setOtp('');
    } catch (err) {
      setError(err.message || 'Failed to resend verification code.');
    } finally {
      setLoading(false);
    }
  };

  const handleChangeNumber = () => {
    setStep('phone');
    setError(null);
    setOtp('');
  };

  return (
    <div className="space-y-4">
      {error && (
        <div className="flex items-start gap-2 rounded-lg bg-red-50 p-3 text-xs text-red-600 border border-red-200 animate-in fade-in">
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {step === 'phone' ? (
        <form onSubmit={handleSendOtp} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="phoneNumber" className="text-xs font-medium text-slate-700">
              Phone Number
            </Label>
            <div className="flex items-center gap-2">
              <select
                value={countryCode}
                onChange={(e) => setCountryCode(e.target.value)}
                disabled={loading}
                aria-label="Country Code"
                className="h-9 w-32 rounded-md border border-input bg-white px-2 py-1 text-xs font-medium text-slate-800 shadow-xs focus:border-blue-500 focus:outline-hidden focus:ring-1 focus:ring-blue-500 disabled:opacity-50 cursor-pointer"
              >
                {COUNTRY_CODES.map((item) => (
                  <option key={item.country} value={item.code}>
                    {item.label}
                  </option>
                ))}
              </select>

              <div className="relative flex-1">
                <Input
                  id="phoneNumber"
                  type="tel"
                  inputMode="numeric"
                  placeholder="9876543210"
                  value={phoneNumber}
                  onChange={(e) => setPhoneNumber(e.target.value)}
                  required
                  disabled={loading}
                  className="h-9 text-xs pl-8"
                  autoFocus
                />
                <Phone className="absolute left-2.5 top-2.5 h-4 w-4 text-slate-400 pointer-events-none" />
              </div>
            </div>
            <p className="text-[11px] text-slate-500">
              We'll send a 6-digit SMS verification code to this number.
            </p>
          </div>

          <Button
            type="submit"
            className="w-full h-9 text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white shadow-xs transition-colors"
            disabled={loading || !phoneNumber.trim()}
          >
            {loading ? (
              <span className="flex items-center justify-center gap-2">
                <Loader2 className="h-4 w-4 animate-spin" />
                Sending OTP...
              </span>
            ) : (
              'Send OTP'
            )}
          </Button>
        </form>
      ) : (
        <form onSubmit={handleVerifyOtp} className="space-y-4">
          <div className="rounded-lg bg-slate-50 border border-slate-200 p-3 text-xs text-slate-600 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-blue-600" />
              <span>
                Code sent to <strong className="text-slate-900">{formattedPhone}</strong>
              </span>
            </div>
            <button
              type="button"
              onClick={handleChangeNumber}
              disabled={loading}
              className="text-[11px] font-semibold text-blue-600 hover:text-blue-700 underline disabled:opacity-50"
            >
              Change
            </button>
          </div>

          <div className="space-y-2 text-center">
            <Label htmlFor="otp-input" className="text-xs font-medium text-slate-700 block">
              Enter 6-digit verification code
            </Label>
            <div className="flex justify-center pt-1 pb-2">
              <InputOTP
                id="otp-input"
                maxLength={6}
                value={otp}
                onChange={(val) => setOtp(val)}
                disabled={loading}
                autoFocus
              >
                <InputOTPGroup>
                  <InputOTPSlot index={0} className="h-10 w-10 text-sm font-semibold" />
                  <InputOTPSlot index={1} className="h-10 w-10 text-sm font-semibold" />
                  <InputOTPSlot index={2} className="h-10 w-10 text-sm font-semibold" />
                </InputOTPGroup>
                <InputOTPSeparator />
                <InputOTPGroup>
                  <InputOTPSlot index={3} className="h-10 w-10 text-sm font-semibold" />
                  <InputOTPSlot index={4} className="h-10 w-10 text-sm font-semibold" />
                  <InputOTPSlot index={5} className="h-10 w-10 text-sm font-semibold" />
                </InputOTPGroup>
              </InputOTP>
            </div>
          </div>

          <Button
            type="submit"
            className="w-full h-9 text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white shadow-xs transition-colors"
            disabled={loading || otp.length !== 6}
          >
            {loading ? (
              <span className="flex items-center justify-center gap-2">
                <Loader2 className="h-4 w-4 animate-spin" />
                Verifying OTP...
              </span>
            ) : (
              'Verify OTP'
            )}
          </Button>

          {/* Resend and back navigation */}
          <div className="flex flex-col items-center gap-2 pt-2 border-t border-slate-100">
            {countdown > 0 ? (
              <p className="text-xs text-slate-500">
                Resend OTP in <span className="font-semibold text-slate-700">{countdown}s</span>
              </p>
            ) : (
              <div className="flex items-center gap-1.5 text-xs text-slate-600">
                <span>Didn't receive it?</span>
                <button
                  type="button"
                  onClick={handleResendOtp}
                  disabled={loading}
                  className="font-semibold text-blue-600 hover:text-blue-700 underline flex items-center gap-1 disabled:opacity-50"
                >
                  <RotateCw className="h-3 w-3" />
                  Resend OTP
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={handleChangeNumber}
              disabled={loading}
              className="text-xs text-slate-500 hover:text-slate-700 flex items-center gap-1 mt-1 disabled:opacity-50"
            >
              <ArrowLeft className="h-3 w-3" />
              Use a different phone number
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
