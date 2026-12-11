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
import { guessCountryCode } from '@/lib/localeDefaults';
import { getCountryFlag } from '@/components/ui/phone-input';
import { Trans, useTranslation } from '@/i18n/react';

const COUNTRY_CODES = COUNTRIES.map((c) => ({
  code: c.dialCode,
  country: c.code,
  label: `${getCountryFlag(c.code)} +${c.dialCode} (${c.name})`,
}));

export default function PhoneOtpForm() {
  const { t } = useTranslation('auth');
  const { sendOtp, loginWithOtp } = useAuth();

  const [countryCode, setCountryCode] = useState(() => COUNTRIES.find((c) => c.code === guessCountryCode())?.dialCode || '91'); // the visitor's country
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
      setError(t('otp.invalid_phone'));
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
      setError(err.message || t('otp.send_failed'));
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyOtp = async (e) => {
    if (e) e.preventDefault();
    setError(null);

    const cleanOtp = otp.trim();
    if (cleanOtp.length !== 6) {
      setError(t('otp.enter_all'));
      return;
    }

    setLoading(true);
    try {
      await loginWithOtp(formattedPhone || `+${countryCode}${phoneNumber.trim()}`, cleanOtp, countryCode);
    } catch (err) {
      setError(err.message || t('otp.invalid_code'));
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
      setError(err.message || t('otp.resend_failed'));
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
        <div className="flex items-start gap-2 rounded-lg bg-red-500/10 p-3 text-xs text-red-400 border border-red-500/30 animate-in fade-in">
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {step === 'phone' ? (
        <form onSubmit={handleSendOtp} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="phoneNumber" className="text-xs font-medium text-ink-2">
              {t('common:phone.number')}
            </Label>
            <div className="flex items-center gap-2">
              <select
                value={countryCode}
                onChange={(e) => setCountryCode(e.target.value)}
                disabled={loading}
                aria-label={t('common:phone.country_code')}
                className="h-9 w-32 rounded-md border border-input bg-surface-1 px-2 py-1 text-xs font-medium text-ink shadow-xs focus:border-blue-500 focus:outline-hidden focus:ring-1 focus:ring-blue-500 disabled:opacity-50 cursor-pointer"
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
                  placeholder={t('common:phone.number')}
                  value={phoneNumber}
                  onChange={(e) => setPhoneNumber(e.target.value)}
                  required
                  disabled={loading}
                  className="h-9 text-xs pl-8"
                  autoFocus
                />
                <Phone className="absolute left-2.5 top-2.5 h-4 w-4 text-ink-3 pointer-events-none" />
              </div>
            </div>
            <p className="text-[11px] text-ink-3">
              {t('otp.hint')}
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
                {t('otp.sending')}
              </span>
            ) : (
              t('otp.send')
            )}
          </Button>
        </form>
      ) : (
        <form onSubmit={handleVerifyOtp} className="space-y-4">
          <div className="rounded-lg bg-surface-2 border border-line p-3 text-xs text-ink-2 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-blue-400" />
              <span>
                <Trans t={t} i18nKey="otp.sent_to" values={{ phone: formattedPhone }} components={{ b: <strong className="text-ink" /> }} />
              </span>
            </div>
            <button
              type="button"
              onClick={handleChangeNumber}
              disabled={loading}
              className="text-[11px] font-semibold text-blue-400 hover:text-blue-300 underline disabled:opacity-50"
            >
              {t('otp.change')}
            </button>
          </div>

          <div className="space-y-2 text-center">
            <Label htmlFor="otp-input" className="text-xs font-medium text-ink-2 block">
              {t('otp.enter_code')}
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
                {t('otp.verifying')}
              </span>
            ) : (
              t('otp.verify')
            )}
          </Button>

          {/* Resend and back navigation */}
          <div className="flex flex-col items-center gap-2 pt-2 border-t border-line">
            {countdown > 0 ? (
              <p className="text-xs text-ink-3">
                <Trans t={t} i18nKey="otp.resend_in" values={{ seconds: countdown }} components={{ b: <span className="font-semibold text-ink-2" /> }} />
              </p>
            ) : (
              <div className="flex items-center gap-1.5 text-xs text-ink-2">
                <span>{t('otp.not_received')}</span>
                <button
                  type="button"
                  onClick={handleResendOtp}
                  disabled={loading}
                  className="font-semibold text-blue-400 hover:text-blue-300 underline flex items-center gap-1 disabled:opacity-50"
                >
                  <RotateCw className="h-3 w-3" />
                  {t('otp.resend')}
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={handleChangeNumber}
              disabled={loading}
              className="text-xs text-ink-3 hover:text-ink-2 flex items-center gap-1 mt-1 disabled:opacity-50"
            >
              <ArrowLeft className="h-3 w-3" />
              {t('otp.different_number')}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
