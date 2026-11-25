import { functions, db } from '@/lib/firebase';
import { httpsCallable } from "@/lib/callable";
import { userErrorMessage } from "@/lib/errorMessage";
import { collection, query, where, getDocs } from 'firebase/firestore';

/**
 * Helper to resolve registered phone number from email in Firestore Users collection.
 */
async function resolvePhoneByEmail(email) {
  if (!email || !db) return null;
  try {
    const cleanEmail = String(email).trim().toLowerCase();
    const q = query(collection(db, 'Users'), where('email', '==', cleanEmail));
    const snap = await getDocs(q);
    if (!snap.empty) {
      const uData = snap.docs[0].data() || {};
      const raw = (uData.phone_number || uData.phone || '').trim();
      if (raw) {
        return raw.startsWith('+') ? `+${raw.slice(1).replace(/\D/g, '')}` : (raw.replace(/\D/g, '') ? `+91${raw.replace(/\D/g, '')}` : null);
      }
    }
  } catch (err) {
    console.warn('Could not resolve phone by email from Firestore:', err);
  }
  return null;
}

/**
 * Sends a 6-digit OTP to the specified phone number via Twilio Verify.
 * @param {string} phoneNumber - Raw or E.164 phone number
 * @param {string} [countryCode="91"] - Optional default country code (e.g. '91', '1', '44')
 * @param {object} [options={}] - Optional options { email, mode }
 * @returns {Promise<{success: boolean, message: string, phoneNumber?: string}>}
 */
export async function sendOtp(phoneNumber, countryCode = '91', options = {}) {
  let targetPhone = phoneNumber ? String(phoneNumber).trim() : '';

  // If phone number is not supplied directly, resolve from Firestore Users collection by email
  if (!targetPhone && options?.email) {
    const resolved = await resolvePhoneByEmail(options.email);
    if (resolved) {
      targetPhone = resolved;
    }
  }

  if (targetPhone.startsWith('+')) {
    targetPhone = `+${targetPhone.slice(1).replace(/\D/g, '')}`;
  }

  if (!targetPhone && !options?.email) {
    throw new Error('Please enter your phone number or registered email.');
  }

  const payload = {
    phoneNumber: targetPhone || null,
    countryCode,
    ...options,
  };

  try {
    const sendOtpFn = httpsCallable(functions, 'sendOtp');
    const result = await sendOtpFn(payload);
    return result.data;
  } catch (error) {
    console.warn('Firebase callable sendOtp error:', error);
    const message = error?.message || 'Failed to send OTP. Please try again.';
    if (message.includes('internal') || message.includes('CORS') || message.includes('fetch')) {
      throw new Error(
        'Cloud Function "sendOtp" is not reachable. Please check your network or deploy functions.'
      );
    }
    throw new Error(cleanErrorMessage(message));
  }
}

/**
 * Verifies the 6-digit OTP and returns the custom authentication token.
 * @param {string} phoneNumber - Phone number
 * @param {string} code - 6-digit OTP
 * @param {string} [countryCode="91"] - Country code
 * @param {object} [extra={}] - Extra user attributes (email, firstName, lastName)
 * @returns {Promise<{success: boolean, customToken: string, isNewUser?: boolean, user?: object}>}
 */
export async function verifyOtp(phoneNumber, code, countryCode = '91', extra = {}) {
  let targetPhone = phoneNumber ? String(phoneNumber).trim() : '';

  if (!targetPhone && extra?.email) {
    const resolved = await resolvePhoneByEmail(extra.email);
    if (resolved) {
      targetPhone = resolved;
    }
  }

  if (targetPhone.startsWith('+')) {
    targetPhone = `+${targetPhone.slice(1).replace(/\D/g, '')}`;
  }

  if (!targetPhone && !extra?.email) {
    throw new Error('Phone number or registered email is required.');
  }
  if (!code || code.trim().length !== 6) {
    throw new Error('Please enter a 6-digit verification code.');
  }

  const payload = {
    phoneNumber: targetPhone || null,
    code: code.trim(),
    countryCode,
    ...extra,
  };

  try {
    const verifyOtpFn = httpsCallable(functions, 'verifyOtp');
    const result = await verifyOtpFn(payload);
    return result.data;
  } catch (error) {
    console.warn('Firebase callable verifyOtp error:', error);
    const message = error?.message || 'Invalid or expired verification code.';
    if (message.includes('internal') || message.includes('CORS') || message.includes('fetch')) {
      throw new Error(
        'Cloud Function "verifyOtp" is not reachable. Please deploy backend functions using "firebase deploy --only functions".'
      );
    }
    throw Object.assign(new Error(cleanErrorMessage(message)), { reason: error?.details?.reason });
  }
}

/** A callable error as a sentence to show, keeping why it was refused (`reason`). */
function codeError(error, fallback) {
  return Object.assign(new Error(userErrorMessage(error, fallback)), { code: error?.code, reason: error?.details?.reason });
}

/**
 * Emails a 6-digit sign-in code. The answer is the same whether or not the address has an account.
 * @returns {Promise<{expiresInSeconds: number, resendInSeconds: number}>}
 */
export async function sendEmailCode(email) {
  try {
    return (await httpsCallable(functions, 'sendOtp')({ channel: 'email', email, mode: 'login' })).data;
  } catch (error) {
    throw codeError(error, 'We could not reach the server. Check your connection and try again.');
  }
}

/** Checks an emailed code; resolves to { customToken }. */
export async function verifyEmailCode(email, code) {
  try {
    return (await httpsCallable(functions, 'verifyOtp')({ channel: 'email', email, code, mode: 'login' })).data;
  } catch (error) {
    throw codeError(error, 'We could not reach the server. Check your connection and try again.');
  }
}

/**
 * Verifies OTP and links verified phone number to the currently logged in user (e.g. Google user).
 * @param {string} phoneNumber - Phone number
 * @param {string} code - 6-digit OTP
 * @param {string} [countryCode="91"] - Country code
 * @returns {Promise<{success: boolean, phoneNumber: string, message: string}>}
 */
export async function linkPhoneNumber(phoneNumber, code, countryCode = '91') {
  if (!phoneNumber) {
    throw new Error('Phone number is required.');
  }
  if (!code || code.trim().length !== 6) {
    throw new Error('Please enter a 6-digit verification code.');
  }

  const payload = {
    phoneNumber,
    code: code.trim(),
    countryCode,
  };

  try {
    const linkFn = httpsCallable(functions, 'linkPhoneNumber');
    const result = await linkFn(payload);
    return result.data;
  } catch (error) {
    console.error('linkPhoneNumber error:', error);
    const message = error?.message || 'Failed to verify and link phone number.';
    throw new Error(cleanErrorMessage(message));
  }
}

export function normalizePhoneNumber(phoneNumber, defaultCountryCode = '91') {
  if (!phoneNumber) return '';
  let cleaned = String(phoneNumber).trim().replace(/[^\d+]/g, '');
  if (cleaned.startsWith('+')) {
    return cleaned;
  }
  const cc = String(defaultCountryCode).replace(/\D/g, '') || '91';
  cleaned = cleaned.replace(/^0+/, '');
  return `+${cc}${cleaned}`;
}

function cleanErrorMessage(msg) {
  // Strip "INTERNAL:", "UNAVAILABLE:", etc. Firebase Functions prefixes if present
  return msg.replace(/^[A-Z_]+:\s*/, '').trim();
}
