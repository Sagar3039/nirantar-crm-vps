const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const twilio = require("twilio");
const { admin, db } = require("./lib/admin");
const { ROLES, findUserDocByPhone, isAgencyOwner } = require("./lib/guard");
const { getPlatformConfig, platformAccessDecision, resolveReferralCode } = require("./agency/platform");
const { getTwilioCredDoc, listTwilioCredDocs, patchTwilioCredDoc } = require("./lib/credentialsStore");
const { enforceSendLimits, enforceDailyLimit, hashKey } = require("./lib/rateLimit");
const { issueLoginCode, redeemLoginCode, issueCode, redeemCode, CODE_TTL_MS } = require("./lib/loginCodes");
const { platformSender, accountMailDown, holdAnswer } = require("./lib/credentialMail");
const { devOutboxEnabled, recordOutbox, sendAccountEmailOrOutbox } = require("./lib/devOutbox");
const { lowerTrim, emailProven, loginWasUsed, hasSecondFactor } = require("./lib/loginIdentity");
const { renderSpec: renderEmail } = require("./lib/emailLayout");
const { clientIp } = require("./observability");

// Rate limit configurations
const OTP_SEND_COOLDOWN_MS = 30 * 1000; // 30 seconds minimum between sends per phone
const OTP_SEND_MAX_PER_WINDOW = 4; // Max 4 sends per phone in 10 minutes
const OTP_SEND_WINDOW_MS = 10 * 60 * 1000; // 10 minutes window
const OTP_IP_MAX_PER_WINDOW = 15; // Max 15 sends per IP in 10 minutes
const OTP_VERIFY_MAX_ATTEMPTS = 5; // Max 5 failed verify attempts per phone in 15 minutes
const OTP_VERIFY_LOCKOUT_MS = 15 * 60 * 1000; // 15 minutes lockout
const EMAIL_CODE_MAX_PER_DAY = 20; // Max 20 codes per address per day
const EMAIL_CODE_IP_MAX_PER_WINDOW = 30; // Max 30 emailed codes per IP in 10 minutes
const EMAIL_CODE_TRIES_PER_IP = 60; // Max 60 tried codes per IP in 10 minutes

/**
 * Normalizes a phone number to standard E.164 format.
 * E.g., ('9876543210', '91') -> '+919876543210'
 *       ('+919876543210') -> '+919876543210'
 *       ('+1 (555) 234-5678') -> '+15552345678'
 */
function normalizePhoneNumber(rawPhone, defaultCountryCode = "91") {
  if (!rawPhone || typeof rawPhone !== "string") {
    return null;
  }
  let clean = rawPhone.trim();
  const hasPlus = clean.startsWith("+");
  const digits = clean.replace(/\D/g, "");

  if (digits.length < 7 || digits.length > 15) {
    return null;
  }

  if (hasPlus) {
    return `+${digits}`;
  }

  const countryDigits = String(defaultCountryCode || "91").replace(/\D/g, "");
  // If the number already starts with the country code digits and is long enough
  if (countryDigits && digits.length > 10 && digits.startsWith(countryDigits)) {
    return `+${digits}`;
  }

  return `+${countryDigits}${digits}`;
}

/**
 * Validates E.164 phone number pattern.
 */
function isValidE164(phone) {
  return typeof phone === "string" && /^\+[1-9]\d{6,14}$/.test(phone);
}

/**
 * Retrieves Twilio Verify credentials from environment variables or Firestore.
 */
async function getTwilioVerifyCredentials() {
  const envSid = process.env.TWILIO_ACCOUNT_SID;
  const envToken = process.env.TWILIO_AUTH_TOKEN;
  const envServiceSid = process.env.TWILIO_VERIFY_SERVICE_SID;

  if (envSid && envToken && envServiceSid) {
    return {
      accountSid: envSid.trim(),
      authToken: envToken.trim(),
      verifyServiceSid: envServiceSid.trim(),
    };
  }

  // Fallback: Check Firestore TwilioCredentials collection
  // Look for "agency_default" first, or any active Twilio configuration across sub-accounts/agencies
  let cred = await getTwilioCredDoc("agency_default");
  if (!cred?.account_sid || !cred?.auth_token) {
    try {
      const allCreds = await listTwilioCredDocs();
      cred = allCreds.find((d) => d.account_sid && d.auth_token && d.verify_service_sid)
        || allCreds.find((d) => d.account_sid && d.auth_token)
        || null;
    } catch (listErr) {
      console.warn("[getTwilioVerifyCredentials] Error querying all creds:", listErr.message);
    }
  }

  const accountSid = (envSid || cred?.account_sid || "").trim() || null;
  const authToken = (envToken || cred?.auth_token || "").trim() || null;
  let verifyServiceSid = (envServiceSid || cred?.verify_service_sid || "").trim() || null;

  // If Account SID & Auth Token exist but Verify Service SID is missing, auto-find or auto-provision one
  if (accountSid && authToken && !verifyServiceSid) {
    try {
      const client = twilio(accountSid, authToken, { timeout: 15000 });
      const services = await client.verify.v2.services.list({ limit: 20 });
      let service = services.find(
        (s) => s.friendlyName === "Nirantar CRM" || s.friendlyName === "Nirantar"
      ) || services[0];

      if (!service) {
        service = await client.verify.v2.services.create({
          friendlyName: "Nirantar CRM",
          codeLength: 6,
        });
        console.log(`[getTwilioVerifyCredentials] Auto-created Twilio Verify service: ${service.sid}`);
      } else {
        console.log(`[getTwilioVerifyCredentials] Using existing Twilio Verify service: ${service.sid}`);
      }

      verifyServiceSid = service.sid;
      if (cred?.id) {
        await patchTwilioCredDoc(cred.id, { verify_service_sid: service.sid });
      }
    } catch (autoErr) {
      console.warn("[getTwilioVerifyCredentials] Auto-provisioning Verify service failed:", autoErr.message);
    }
  }

  return {
    accountSid,
    authToken,
    verifyServiceSid,
  };
}

/** Limits for texting a code to a phone number. */
const enforceOtpSendRateLimit = (phoneNumber, ip) => enforceSendLimits({
  bucket: "send", key: phoneNumber.replace(/\D/g, ""), cooldownMs: OTP_SEND_COOLDOWN_MS, max: OTP_SEND_MAX_PER_WINDOW, windowMs: OTP_SEND_WINDOW_MS,
  ip, ipMax: OTP_IP_MAX_PER_WINDOW, target: "phone number",
});

/**
 * Enforces and tracks failed OTP verification attempts to prevent brute-forcing.
 */
async function recordVerificationAttempt(phoneNumber, success) {
  const now = Date.now();
  const verifyDocId = `verify_${phoneNumber.replace(/\D/g, "")}`;
  const ref = db.collection("RateLimits").doc(verifyDocId);

  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.exists ? snap.data() : {};
    const attempts = (data.failed_attempts || []).filter((ts) => now - ts < OTP_VERIFY_LOCKOUT_MS);

    if (success) {
      // Clear failed attempts upon successful verification
      tx.delete(ref);
      return;
    }

    // Record failed attempt
    const newAttempts = [...attempts, now];
    tx.set(
      ref,
      {
        phone: phoneNumber,
        failed_attempts: newAttempts,
        locked_until: newAttempts.length >= OTP_VERIFY_MAX_ATTEMPTS ? now + OTP_VERIFY_LOCKOUT_MS : 0,
        updated_at: new Date(now).toISOString(),
      },
      { merge: true }
    );
  });
}

/**
 * Checks if a phone number is locked out from verification.
 */
async function checkVerificationLockout(phoneNumber) {
  const now = Date.now();
  const verifyDocId = `verify_${phoneNumber.replace(/\D/g, "")}`;
  const snap = await db.collection("RateLimits").doc(verifyDocId).get();
  if (snap.exists) {
    const data = snap.data();
    const lockedUntil = data.locked_until || 0;
    if (lockedUntil > now) {
      const waitMinutes = Math.ceil((lockedUntil - now) / 60000);
      throw new HttpsError(
        "resource-exhausted",
        `Too many failed attempts. Account temporarily locked for security. Please try again in ${waitMinutes} minute(s).`
      );
    }
  }
}

const SMS_SERVICE_MISSING = "SMS authentication service is not configured. Please contact the administrator.";

/** The Twilio Verify credentials texted codes need (null inside the emulators' outbox), else the same error for everyone. */
async function requireSmsService() {
  if (devOutboxEnabled()) return null;
  const creds = await getTwilioVerifyCredentials();
  if (!creds.accountSid || !creds.authToken || !creds.verifyServiceSid) {
    console.error("Twilio Verify credentials missing:", {
      hasAccountSid: Boolean(creds.accountSid),
      hasAuthToken: Boolean(creds.authToken),
      hasVerifyServiceSid: Boolean(creds.verifyServiceSid),
    });
    throw new HttpsError("failed-precondition", SMS_SERVICE_MISSING);
  }
  return creds;
}

const smsCodeText = (code) => `Your Nirantar CRM verification code is: ${code}`;

/**
 * Texts a 6-digit code to `phone` (E.164): the platform's Twilio Verify service, which makes, keeps and checks the
 * code itself (single use, 10 minutes). Inside the emulators the code is ours (lib/loginCodes) and goes to the outbox.
 * No rate limit here: callers apply theirs first. Throws HttpsError.
 */
async function deliverSmsCode(phone, creds = undefined) {
  if (devOutboxEnabled()) {
    const issued = await issueCode(`sms_code|${phone}`);
    if (issued.lockedMinutes) throw lockedError(issued.lockedMinutes);
    await recordOutbox({ channel: "sms", to: phone, text: smsCodeText(issued.code), category: "verification_code" });
    return { status: "pending" };
  }
  const verify = creds || (await requireSmsService());
  try {
    const client = twilio(verify.accountSid, verify.authToken, { timeout: 15000 });

    // Ensure the Twilio Verify Service Friendly Name is branded as "Nirantar CRM"
    try {
      const service = await client.verify.v2.services(verify.verifyServiceSid).fetch();
      if (service.friendlyName !== "Nirantar CRM" && service.friendlyName !== "Nirantar") {
        await client.verify.v2.services(verify.verifyServiceSid).update({
          friendlyName: "Nirantar CRM",
        });
        console.log(`Updated Twilio Verify service friendlyName from "${service.friendlyName}" to "Nirantar CRM"`);
      }
    } catch (nameErr) {
      console.warn("Could not sync Verify service friendly name:", nameErr.message);
    }

    const verification = await client.verify.v2
      .services(verify.verifyServiceSid)
      .verifications.create({
        to: phone,
        channel: "sms",
      });
    return { status: verification.status || "pending" };
  } catch (err) {
    console.error("Twilio Verify send error:", err.code || err.status, err.message);
    const code = err.code || err.status;
    if (code === 21211) {
      throw new HttpsError("invalid-argument", "Invalid phone number format for SMS delivery.");
    }
    if (code === 21608) {
      throw new HttpsError(
        "failed-precondition",
        "Twilio account is in trial mode. The recipient number must be verified in Twilio Console."
      );
    }
    if (code === 60200 || code === 60203) {
      throw new HttpsError(
        "resource-exhausted",
        "Max verification send attempts reached for this phone number. Please wait before retrying."
      );
    }
    throw new HttpsError("unavailable", "Unable to send verification SMS at this moment. Please try again.");
  }
}

/**
 * Checks a texted code for `phone` (E.164, 6 digits). Wrong tries are counted per number: 5 within 15 minutes lock
 * it for 15 minutes. Resolves when the code is right; throws HttpsError otherwise.
 */
async function checkSmsCode(phone, code) {
  await checkVerificationLockout(phone);
  if (devOutboxEnabled()) {
    const res = await redeemCode(`sms_code|${phone}`, code);
    if (res.lockedMinutes) throw lockedError(res.lockedMinutes);
    if (!res.ok) throw new HttpsError("invalid-argument", "Invalid verification code. Please check and try again.");
    return;
  }
  const creds = await getTwilioVerifyCredentials();
  if (!creds.accountSid || !creds.authToken || !creds.verifyServiceSid) {
    throw new HttpsError("failed-precondition", SMS_SERVICE_MISSING);
  }

  let verificationCheck;
  try {
    const client = twilio(creds.accountSid, creds.authToken, { timeout: 15000 });
    verificationCheck = await client.verify.v2
      .services(creds.verifyServiceSid)
      .verificationChecks.create({
        to: phone,
        code,
      });
  } catch (err) {
    console.error("Twilio Verify check error:", err.code || err.status, err.message);
    const codeNum = err.code || err.status;
    if (codeNum === 20404 || codeNum === 60200) {
      await recordVerificationAttempt(phone, false);
      throw new HttpsError("not-found", "Verification code has expired or was not requested. Please request a new OTP.");
    }
    if (codeNum === 60202) {
      await recordVerificationAttempt(phone, false);
      throw new HttpsError("resource-exhausted", "Max verification check attempts reached for this code. Please request a new OTP.");
    }
    throw new HttpsError("unavailable", "Verification check service temporarily unavailable. Please try again.");
  }

  if (verificationCheck.status !== "approved") {
    await recordVerificationAttempt(phone, false);
    throw new HttpsError("invalid-argument", "Invalid verification code. Please check and try again.");
  }
  await recordVerificationAttempt(phone, true);
}

/**
 * The phone number on file for an email address (signing in by text with only the email typed), or null.
 * Same lookup as before: the profile carrying the address, else the login's own number.
 */
async function phoneForEmail(cleanEmail) {
  const emailSnap = await db.collection("Users").where("email", "==", cleanEmail).limit(1).get();
  if (!emailSnap.empty) {
    const uData = emailSnap.docs[0].data() || {};
    if (uData.phone_number || uData.phone) return uData.phone_number || uData.phone;
  }
  try {
    const authUser = await admin.auth().getUserByEmail(cleanEmail);
    if (authUser?.phoneNumber) return authUser.phoneNumber;
  } catch { /* no login */ }
  return null;
}

const SMS_BY_EMAIL_LIMITS = { cooldownMs: OTP_SEND_COOLDOWN_MS, max: OTP_SEND_MAX_PER_WINDOW, windowMs: OTP_SEND_WINDOW_MS, ipMax: OTP_IP_MAX_PER_WINDOW };

/**
 * "Text me a code" with only an email typed. The answer, the limits and the time it takes are the same whether or not
 * the address has an account with a phone number, and the number is never shown (not even its last digits).
 */
async function sendSmsCodeForEmail({ cleanEmail, countryCode, ip }) {
  const startedAt = Date.now();
  if (cleanEmail.length > 254 || !EMAIL_REGEX.test(cleanEmail)) throw new HttpsError("invalid-argument", "Please enter a valid email address.");
  const creds = await requireSmsService(); // not set up: everyone hears it alike
  await enforceSendLimits({ bucket: "send_sms_for_email", key: hashKey(cleanEmail), ip, ipBucket: "send_sms_for_email_ip", target: "email address", ...SMS_BY_EMAIL_LIMITS });
  const raw = await phoneForEmail(cleanEmail);
  const phone = raw ? normalizePhoneNumber(raw, countryCode || "91") : null;
  if (phone && isValidE164(phone)) {
    try {
      await enforceOtpSendRateLimit(phone, null);
      await deliverSmsCode(phone, creds);
    } catch (err) {
      // Told apart from "no account" only in the log.
      console.warn("[sendOtp] code for an email address not texted:", err?.code || err?.message);
    }
  }
  await holdAnswer(startedAt);
  return {
    success: true,
    status: "pending",
    message: "If this email address has an account with a phone number, we texted that number a 6-digit code.",
    phoneNumber: null,
    phoneHint: null,
  };
}

/**
 * Core send OTP logic.
 */
async function handleSendOtp({ phoneNumber, countryCode, clientIp, email, mode, channel }) {
  if (channel === "email") return sendEmailCode({ email, mode, ip: clientIp });
  const cleanEmail = email ? email.trim().toLowerCase() : null;
  const rawPhone = phoneNumber ? String(phoneNumber).trim() : null;

  // Only an email typed: text the number on file for it, never saying whether there is one.
  if (!rawPhone && cleanEmail) return sendSmsCodeForEmail({ cleanEmail, countryCode, ip: clientIp });

  if (!rawPhone) {
    throw new HttpsError("invalid-argument", "Please provide your phone number or registered email address.");
  }

  const normalizedPhone = normalizePhoneNumber(rawPhone, countryCode || "91");
  if (!normalizedPhone || !isValidE164(normalizedPhone)) {
    throw new HttpsError("invalid-argument", "Invalid phone number format. Please provide a valid number.");
  }

  // Uniqueness validation if BOTH email and phone were explicitly provided.
  // Only block when phone is already claimed by a DIFFERENT user.
  // Allow the flow when the phone has no account yet (e.g. Google sign-in linking).
  if (cleanEmail && phoneNumber) {
    try {
      const emailSnap = await db.collection("Users").where("email", "==", cleanEmail).get();
      if (!emailSnap.empty) {
        for (const doc of emailSnap.docs) {
          const uData = doc.data() || {};
          const uRawPhone = uData.phone_number || "";
          const uPhoneNorm = uRawPhone ? normalizePhoneNumber(uRawPhone) : null;
          if (uPhoneNorm && uPhoneNorm !== normalizedPhone) {
            throw new HttpsError(
              "permission-denied",
              "This email is already registered to a different phone number."
            );
          }
        }
      }
    } catch (checkErr) {
      if (checkErr instanceof HttpsError) throw checkErr;
      console.warn("Uniqueness pre-check error:", checkErr.message);
    }
  }

  // Rate limiting check
  await enforceOtpSendRateLimit(normalizedPhone, clientIp);

  const creds = await requireSmsService();
  const verification = await deliverSmsCode(normalizedPhone, creds);
  return {
    success: true,
    status: verification.status,
    message: "If the phone number is valid, an OTP has been sent via SMS.",
    // The caller typed this number: nothing new is told by echoing it.
    phoneNumber: normalizedPhone,
    phoneHint: null,
  };
}

/** Platform Settings: maintenance mode (everyone but platform admins) and closed self sign-up. Throws when refused. */
async function platformGate() {
  const platformConfig = await getPlatformConfig(db);
  return (opts) => {
    const decision = platformAccessDecision(platformConfig, opts);
    if (!decision.allowed) throw new HttpsError(decision.code, decision.message);
  };
}

/**
 * The last step of every sign-in with a one-time code, texted or emailed: what the platform allows, two-step
 * verification, then the Firebase session token. `claims` never carries a role or an agency: access is always read from
 * the Users profile, and a claim frozen into the token would outlive a role change or suspension.
 */
async function openCodeSession({ login, profile, gate, claims, isNewUser = false, phone = null }) {
  // Maintenance mode keeps everyone but platform admins out (the profile is known now).
  gate({ profile });
  // A custom token skips the authenticator app, so a code must not be a way around it.
  if (hasSecondFactor(login)) {
    throw new HttpsError(
      "failed-precondition",
      "Two-step verification is on for this account. Sign in with your password and the code from your authenticator app.",
      { reason: "two_factor_required" }
    );
  }
  let customToken;
  try {
    customToken = await admin.auth().createCustomToken(login.uid, claims);
  } catch (tokenErr) {
    console.error("Firebase custom token creation error:", tokenErr);
    if (tokenErr?.errorInfo?.code === "auth/insufficient-permission" || /signBlob/i.test(tokenErr.message || "")) {
      throw new HttpsError(
        "permission-denied",
        "GCP Service Account missing 'Service Account Token Creator' IAM role. Please grant this role to your App Engine/Compute service account in Google Cloud IAM Console (IAM -> Edit Service Account -> Add 'Service Account Token Creator')."
      );
    }
    throw new HttpsError("internal", "Failed to generate authentication session token: " + tokenErr.message);
  }
  return {
    customToken,
    uid: login.uid,
    isNewUser,
    user: {
      uid: login.uid,
      phone_number: phone || profile.phone_number || null,
      email: profile.email || null,
      display_name: profile.display_name || phone || profile.email || null,
      role: profile.role || ROLES.AGENCY_OWNER,
      agency_id: profile.agency_id || null,
      status: profile.status || "active",
    },
  };
}

/**
 * Resolves or provisions a Firebase Auth User and Firestore User document
 * following Nirantar CRM's hierarchy and onboarding logic.
 */
async function resolveOrCreateOtpUser(normalizedPhone, extra = {}) {
  let firebaseUser = null;
  const enforcePlatform = await platformGate();
  const userEmail = extra.email ? extra.email.trim().toLowerCase() : null;
  const displayName = extra.displayName || (extra.firstName || extra.lastName ? `${extra.firstName || ""} ${extra.lastName || ""}`.trim() : null);

  // Uniqueness validation: check if email is bound to another phone or phone to another email
  if (userEmail) {
    const emailSnap = await db.collection("Users").where("email", "==", userEmail).get();
    for (const doc of emailSnap.docs) {
      const u = doc.data() || {};
      const uRaw = u.phone_number || u.phone;
      const uNorm = uRaw ? normalizePhoneNumber(uRaw) : null;
      if (uNorm && uNorm !== normalizedPhone) {
        throw new HttpsError(
          "already-exists",
          "This email is already associated with a different phone number. An email cannot have multiple phone numbers."
        );
      }
    }
  }

  const existingByPhone = await findUserDocByPhone(normalizedPhone);
  if (existingByPhone) {
    const u = existingByPhone.data || {};
    if (u.email && userEmail && u.email.toLowerCase() !== userEmail) {
      throw new HttpsError(
        "already-exists",
        "This phone number is already registered with a different email. A phone number cannot have multiple emails."
      );
    }
  }

  let matchedInvitedDoc = null;
  let matchedInvitedDocId = null;

  // 1. Try to find existing Firebase Auth user by phone number
  try {
    firebaseUser = await admin.auth().getUserByPhoneNumber(normalizedPhone);
  } catch (err) {
    if (err.code !== "auth/user-not-found") {
      console.warn("Error looking up user by phone number:", err.message);
    }
  }

  // 2. (Removed) Looking the account up by the e-mail typed into the OTP form let anyone log in
  //    as any account without a phone: type its e-mail + your own phone, verify your own phone.
  //    A typed e-mail may only be ATTACHED to a brand-new account, and only if nobody owns it.
  if (!firebaseUser && userEmail) {
    let emailTaken = false;
    try { await admin.auth().getUserByEmail(userEmail); emailTaken = true; } catch (err) {
      if (err.code !== "auth/user-not-found") console.warn("Error looking up user by email:", err.message);
    }
    if (!emailTaken) {
      const owned = await db.collection("Users").where("email", "==", userEmail).limit(1).get();
      emailTaken = !owned.empty;
    }
    if (emailTaken) {
      throw new HttpsError(
        "already-exists",
        "That email already belongs to an account. Sign in with your email and password, then add this phone number in your profile."
      );
    }
  }

  // 3. Pre-invited profile documents - matched by the verified phone only.
  try {
    const phoneMatch = await findUserDocByPhone(normalizedPhone);
    if (phoneMatch) {
      matchedInvitedDoc = phoneMatch.data;
      matchedInvitedDocId = phoneMatch.id;
      if (!firebaseUser) {
        try {
          firebaseUser = await admin.auth().getUser(matchedInvitedDocId);
        } catch (uErr) {
          // Document exists in Firestore under placeholder UID
        }
      }
    }
  } catch (dbErr) {
    console.warn("Error checking Firestore for phone:", dbErr.message);
  }

  // Signing IN with a phone nobody has registered must not silently create an agency (GHL: "no
  // account found"). Only the sign-up form creates accounts.
  if (!firebaseUser && !matchedInvitedDoc && extra.mode === "login") {
    throw new HttpsError("not-found", "No account is registered with this phone number. Sign up first, or sign in with your email and password.");
  }

  // A brand-new, uninvited person would get their own agency: refuse BEFORE creating any Auth user when the
  // platform is in maintenance or sign-ups are closed.
  if (!firebaseUser && !matchedInvitedDoc) enforcePlatform({ profile: null, creatingAgency: true });

  // 4. If no user exists, create a new Firebase Auth user
  if (!firebaseUser) {
    const userPayload = {
      displayName: displayName || matchedInvitedDoc?.display_name || `User ${normalizedPhone.slice(-4)}`,
    };
    if (userEmail || matchedInvitedDoc?.email) {
      userPayload.email = userEmail || matchedInvitedDoc.email;
    }

    try {
      userPayload.phoneNumber = normalizedPhone;
      firebaseUser = await admin.auth().createUser(userPayload);
    } catch (createErr) {
      const deterministicUid = `phone_${normalizedPhone.replace(/\D/g, "")}`;
      try {
        firebaseUser = await admin.auth().getUser(deterministicUid);
      } catch {
        try {
          firebaseUser = await admin.auth().createUser({
            uid: deterministicUid,
            ...userPayload,
          });
        } catch (subErr) {
          firebaseUser = await admin.auth().createUser({
            uid: deterministicUid,
            displayName: displayName || matchedInvitedDoc?.display_name || `User ${normalizedPhone.slice(-4)}`,
          });
        }
      }
    }
  } else {
    const updates = {};
    if (displayName && !firebaseUser.displayName) updates.displayName = displayName;
    if (Object.keys(updates).length > 0) {
      try {
        firebaseUser = await admin.auth().updateUser(firebaseUser.uid, updates);
      } catch (upErr) {
        console.warn("Could not update auth user details:", upErr.message);
      }
    }
  }

  // 5. Resolve / provision the Firestore Users profile doc
  const userRef = db.collection("Users").doc(firebaseUser.uid);
  const userSnap = await userRef.get();
  const now = new Date().toISOString();

  let userProfile;

  if (!userSnap.exists) {
    if (matchedInvitedDoc) {
      // Pre-invited or assigned staff member: PRESERVE their role, agency, assigned subaccounts & permissions!
      // CRITICAL: NEVER create a separate Agency for them, and mark onboarding completed!
      userProfile = {
        phone_number: normalizedPhone,
        phone: normalizedPhone,
        phone_verified: normalizedPhone, // passwordReset texts codes only to a number proven like this
        email: matchedInvitedDoc.email || firebaseUser.email || null,
        display_name: displayName || matchedInvitedDoc.display_name || firebaseUser.displayName || `User ${normalizedPhone.slice(-4)}`,
        first_name: extra.firstName || matchedInvitedDoc.first_name || null,
        last_name: extra.lastName || matchedInvitedDoc.last_name || null,
        photo_url: firebaseUser.photoURL || matchedInvitedDoc.photo_url || null,
        status: ["suspended", "removed", "disabled", "rejected", "deleted"].includes(matchedInvitedDoc.status) ? matchedInvitedDoc.status : "active",
        role: matchedInvitedDoc.role || ROLES.STAFF,
        agency_id: matchedInvitedDoc.agency_id || null,
        assigned_subaccounts: Array.isArray(matchedInvitedDoc.assigned_subaccounts) ? matchedInvitedDoc.assigned_subaccounts : [],
        permissions: matchedInvitedDoc.permissions || {},
        onboarding_completed: true,
        created_at: matchedInvitedDoc.created_at || now,
        updated_at: now,
      };

      await userRef.set(userProfile);

      // Clean up old placeholder document if different ID
      if (matchedInvitedDocId && matchedInvitedDocId !== firebaseUser.uid) {
        await db.collection("Users").doc(matchedInvitedDocId).delete().catch(() => {});
      }
    } else {
      // Check fallback User collection (e.g. from Launchpad invite)
      // Invites addressed to an e-mail are claimed through a verified e-mail sign-in, never through
      // an address typed into the SMS form.
      const fallbackUserInvite = null;

      const isStaffOrInvited = fallbackUserInvite || [ROLES.STAFF, ROLES.VIEWER, ROLES.SUB_ACCOUNT_ADMIN].includes(extra.role);

      if (isStaffOrInvited) {
        // Staff member created by admin: DO NOT create an agency!
        userProfile = {
          phone_number: normalizedPhone,
          phone_verified: normalizedPhone, // passwordReset texts codes only to a number proven like this
          email: userEmail || firebaseUser.email || null,
          display_name: displayName || firebaseUser.displayName || `User ${normalizedPhone.slice(-4)}`,
          first_name: extra.firstName || null,
          last_name: extra.lastName || null,
          photo_url: firebaseUser.photoURL || null,
          status: "active",
          role: fallbackUserInvite?.role || extra.role || ROLES.STAFF,
          agency_id: fallbackUserInvite?.agency_id || null,
          assigned_subaccounts: fallbackUserInvite?.account_id ? [fallbackUserInvite.account_id] : [],
          permissions: {},
          onboarding_completed: true,
          created_at: now,
          updated_at: now,
        };

        await userRef.set(userProfile);
      } else {
        // Truly brand-new independent user (not invited): Create an Agency and assign as Agency Owner
        // Only the very first user of a fresh install becomes platform admin. Before, a stranger
        // signing up while every admin happened to be suspended became platform admin.
        enforcePlatform({ profile: null, creatingAgency: true });
        const [adminSnap, bootSnap] = await Promise.all([
          db.collection("Users").where("role", "==", ROLES.PLATFORM_ADMIN).limit(1).get(),
          db.collection("System").doc("bootstrap").get(),
        ]);
        const isFirstUser = adminSnap.empty && !bootSnap.exists;
        if (isFirstUser) await db.collection("System").doc("bootstrap").set({ via: "otp", created_at: now });

        const resolvedName = displayName || firebaseUser.displayName || userEmail || normalizedPhone;
        let agencyId = null;
        if (!isFirstUser) {
          // Affiliate attribution: /signup?ref=<code> -> the referring agency (never blocks a sign-up).
          const referral = await resolveReferralCode(db, extra.ref);
          const agencyRef = await db.collection("Agency").add({
            name: `${resolvedName}'s Agency`,
            owner_phone: normalizedPhone,
            owner_email: userEmail || firebaseUser.email || null,
            status: "active",
            ...(referral ? { referred_by_agency_id: referral.agencyId, referred_by_code: referral.code } : {}),
            created_at: now,
            updated_at: now,
          });
          agencyId = agencyRef.id;
        }

        userProfile = {
          phone_number: normalizedPhone,
          phone_verified: normalizedPhone, // passwordReset texts codes only to a number proven like this
          email: userEmail || firebaseUser.email || null,
          display_name: resolvedName,
          first_name: extra.firstName || null,
          last_name: extra.lastName || null,
          photo_url: firebaseUser.photoURL || null,
          status: "active",
          role: isFirstUser ? ROLES.PLATFORM_ADMIN : ROLES.AGENCY_OWNER,
          agency_id: agencyId,
          assigned_subaccounts: [],
          permissions: {},
          onboarding_completed: false,
          created_at: now,
          updated_at: now,
        };

        await userRef.set(userProfile);
      }
    }
  } else {
    userProfile = userSnap.data() || {};
    const patch = { updated_at: now };
    if (!userProfile.phone_number) patch.phone_number = normalizedPhone;
    // This login holder just proved the number (passwordReset texts codes only to a number proven like this).
    if (userProfile.phone_verified !== normalizedPhone) patch.phone_verified = normalizedPhone;
    if (userEmail && !userProfile.email) patch.email = userEmail;
    if (displayName && (!userProfile.display_name || userProfile.display_name.startsWith("+"))) patch.display_name = displayName;
    if (extra.firstName) patch.first_name = extra.firstName;
    if (extra.lastName) patch.last_name = extra.lastName;
    // If user is staff or viewer or sub-account admin, ensure onboarding is marked completed
    if ([ROLES.STAFF, ROLES.VIEWER, ROLES.SUB_ACCOUNT_ADMIN].includes(userProfile.role)) {
      patch.onboarding_completed = true;
    }

    if (Object.keys(patch).length > 1) {
      await userRef.set(patch, { merge: true });
      userProfile = { ...userProfile, ...patch };
    }
  }

  return openCodeSession({
    login: firebaseUser, profile: userProfile, gate: enforcePlatform, claims: { phone: normalizedPhone }, isNewUser: !userSnap.exists, phone: normalizedPhone,
  });
}

// --------------------------------------------------------------------------
// Email codes (sign-in only: a code never creates an account)
// --------------------------------------------------------------------------

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function cleanAddress(email) {
  const address = lowerTrim(email);
  if (address.length > 254 || !EMAIL_REGEX.test(address)) throw new HttpsError("invalid-argument", "Please enter a valid email address.");
  return address;
}

/**
 * The login an emailed code opens: an existing, enabled team login, or one with an invite waiting for its address
 * (ensureUserProfile hands the invite over after sign-in). null for everyone else, member-portal customers included.
 */
async function emailCodeLogin(address) {
  let login;
  try {
    login = await admin.auth().getUserByEmail(address);
  } catch (err) {
    if (err?.code === "auth/user-not-found") return null;
    throw err;
  }
  if (login.disabled) return null;
  const own = await db.collection("Users").doc(login.uid).get();
  if (own.exists) return { login, profile: own.data() || {} };
  if (login.customClaims?.portal_login === true) return null;
  const invited = await db.collection("Users").where("email", "==", address).limit(1).get();
  return invited.empty ? null : { login, profile: invited.docs[0].data() || {} };
}

const lockedError = (minutes) => new HttpsError("resource-exhausted", `Too many wrong codes. Please try again in ${minutes} minute(s).`);

/**
 * Emails a sign-in code. The answer, the limits and the time it takes are the same for an address without a login.
 */
async function sendEmailCode({ email, mode, ip }) {
  const startedAt = Date.now();
  if (mode === "signup") throw new HttpsError("invalid-argument", "Email codes are for signing in to an existing account.");
  const address = cleanAddress(email);
  if (!devOutboxEnabled() && !(await platformSender())) {
    throw new HttpsError("failed-precondition", "Email codes are not set up yet. Please sign in with your password.");
  }
  const key = hashKey(address);
  await enforceSendLimits({
    bucket: "send_email", key, cooldownMs: OTP_SEND_COOLDOWN_MS, max: OTP_SEND_MAX_PER_WINDOW, windowMs: OTP_SEND_WINDOW_MS,
    ip, ipBucket: "send_email_ip", ipMax: EMAIL_CODE_IP_MAX_PER_WINDOW,
  });
  await enforceDailyLimit("login_code", key, EMAIL_CODE_MAX_PER_DAY, { message: "Too many codes for this email address today. Sign in with your password, or try again tomorrow." });

  const issued = await issueLoginCode(address);
  if (issued.lockedMinutes) throw lockedError(issued.lockedMinutes);
  const found = await emailCodeLogin(address);
  let sent = !accountMailDown("platform");
  if (found) {
    const { agencyName: brand } = await require("./auth").brandOfLogin(found.login.uid);
    const res = await sendAccountEmailOrOutbox({
      to: address, category: "login_code", senderName: brand,
      mail: renderEmail({
        subject: `Your ${brand} sign-in code`,
        heading: "Your sign-in code",
        intro: `Enter this code to sign in. It works once and expires in ${CODE_TTL_MS / 60000} minutes.`,
        code: issued.code,
        footer: "If you did not ask for this code, ignore this email and share the code with nobody.",
      }, { brand }),
    });
    sent = res.sent;
  }
  await holdAnswer(startedAt);
  if (!sent) throw new HttpsError("unavailable", "We couldn't send a code right now. Try again in a few minutes, or sign in with your password.");
  return {
    success: true,
    channel: "email",
    status: "pending",
    message: "If there is an account for this email address, we sent it a 6-digit code.",
    expiresInSeconds: CODE_TTL_MS / 1000,
    resendInSeconds: OTP_SEND_COOLDOWN_MS / 1000,
  };
}

const wrongCodeError = () => new HttpsError("invalid-argument", "That code is not right or has expired. Check the newest email, or ask for a new code.");

/** Checks an emailed code and signs its login in (see openCodeSession). */
async function verifyEmailCode({ email, code, ip }) {
  const address = cleanAddress(email);
  const digits = String(code ?? "").replace(/\D/g, "");
  if (digits.length !== 6) throw new HttpsError("invalid-argument", "A 6-digit verification code is required.");
  if (ip) await enforceSendLimits({ bucket: "login_code_try", key: hashKey(ip), max: EMAIL_CODE_TRIES_PER_IP, windowMs: OTP_SEND_WINDOW_MS, target: "network" });

  const result = await redeemLoginCode(address, digits);
  if (result.lockedMinutes) throw lockedError(result.lockedMinutes);
  const found = result.ok ? await emailCodeLogin(address) : null;
  if (!found) throw wrongCodeError();
  const { login, profile } = found;
  // Signed up with this address but never confirmed it: the login may be somebody else's (a typo, or a stranger who
  // registered it first). The reset link confirms the address and replaces whatever password is on it.
  const proven = emailProven(login, address);
  if (!proven && loginWasUsed(login)) {
    throw new HttpsError(
      "failed-precondition",
      "This email address was never confirmed on its account, so a code cannot open it. Choose \"Forgot password\": the link we email you confirms the address and lets you set a new password.",
      { reason: "email_not_confirmed" }
    );
  }
  const session = await openCodeSession({ login, profile, gate: await platformGate(), claims: {} });
  // A login an admin made and nobody has used yet: this code is what confirms its address.
  if (!proven) {
    await admin.auth().updateUser(login.uid, { emailVerified: true }).catch((err) => console.warn("[emailCode] address not marked as confirmed:", err?.code || err?.message));
  }
  return { success: true, customToken: session.customToken, isNewUser: session.isNewUser, user: session.user };
}

/**
 * Core verify OTP logic.
 */
async function handleVerifyOtp({ phoneNumber, code, countryCode, email, firstName, lastName, fullName, displayName, mode, ref, channel, clientIp }) {
  if (channel === "email") return verifyEmailCode({ email, code, ip: clientIp });
  const cleanEmail = email ? email.trim().toLowerCase() : null;
  let rawPhone = phoneNumber ? String(phoneNumber).trim() : null;
  if (!rawPhone && !cleanEmail) {
    throw new HttpsError("invalid-argument", "Phone number or registered email is required.");
  }
  if (!code || typeof code !== "string" || code.trim().length !== 6) {
    throw new HttpsError("invalid-argument", "A 6-digit verification code is required.");
  }

  // Only an email typed: an address without a number on file hears what a wrong code hears.
  if (!rawPhone) rawPhone = await phoneForEmail(cleanEmail);
  if (!rawPhone) {
    throw new HttpsError("invalid-argument", "Invalid verification code. Please check and try again.");
  }

  const normalizedPhone = normalizePhoneNumber(rawPhone, countryCode || "91");
  if (!normalizedPhone || !isValidE164(normalizedPhone)) {
    throw new HttpsError("invalid-argument", "Invalid phone number format.");
  }

  const cleanCode = code.trim().replace(/\D/g, "");
  if (cleanCode.length !== 6) {
    throw new HttpsError("invalid-argument", "Verification code must contain 6 digits.");
  }

  // Lockout, then the code itself (Twilio Verify, or ours inside the emulators)
  await checkSmsCode(normalizedPhone, cleanCode);

  // Resolve or create user & issue Firebase Custom Token
  try {
    const authResult = await resolveOrCreateOtpUser(normalizedPhone, {
      email,
      mode: mode === "login" ? "login" : "signup",
      ref: typeof ref === "string" ? ref : null,
      firstName,
      lastName,
      displayName: displayName || fullName || (firstName || lastName ? `${firstName || ""} ${lastName || ""}`.trim() : null),
    });
    return {
      success: true,
      customToken: authResult.customToken,
      isNewUser: authResult.isNewUser,
      user: authResult.user,
    };
  } catch (userErr) {
    console.error("Error creating/resolving user session:", userErr);
    if (userErr instanceof HttpsError) {
      throw userErr;
    }
    throw new HttpsError("internal", userErr.message || "Failed to create user session.");
  }
}

// --------------------------------------------------------------------------
// Firebase Functions Callable Handlers
// --------------------------------------------------------------------------

/**
 * Public, read-only facts the sign-in pages need before anyone is signed in:
 *   sms_enabled     - can we text a login / verification code at all? (otherwise sign-up falls back to email +
 *                     password, sign-in offers an email code, and phone verification is skipped)
 *   email_code_enabled - can we email a sign-in code (the platform has an email service)?
 *   needs_bootstrap - has this install never had a platform admin? (only then is the
 *                     "I'm setting this up - make me admin" button shown)
 * Cached briefly per instance; never returns any credential.
 */
let _authConfigCache = null;
async function computeAuthConfig(now = Date.now()) {
  if (_authConfigCache && now - _authConfigCache.at < 60 * 1000) return _authConfigCache.value;
  let smsEnabled = Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_VERIFY_SERVICE_SID);
  if (!smsEnabled) {
    try {
      const own = await getTwilioCredDoc("agency_default");
      if (own?.account_sid && own?.auth_token) smsEnabled = true;
      else smsEnabled = (await listTwilioCredDocs()).some((d) => d.account_sid && d.auth_token); // same fallback the sender uses
    } catch (e) {
      console.warn("[authConfig] credential check failed:", e.message);
    }
  }
  let needsBootstrap = false;
  try {
    const [lock, admins] = await Promise.all([
      db.collection("System").doc("bootstrap").get(),
      db.collection("Users").where("status", "==", "active").where("role", "==", ROLES.PLATFORM_ADMIN).limit(1).get(),
    ]);
    needsBootstrap = !lock.exists && admins.empty;
  } catch (e) {
    console.warn("[authConfig] admin check failed:", e.message);
  }
  // Not offered while AWS only delivers to verified addresses: almost nobody would get the code.
  const mail = await platformSender();
  // Inside the emulators codes go to the outbox (lib/devOutbox), so both kinds can be tried there.
  const outbox = devOutboxEnabled();
  const value = { sms_enabled: smsEnabled || outbox, email_code_enabled: Boolean(mail && !mail.test_mode) || outbox, needs_bootstrap: needsBootstrap };
  _authConfigCache = { at: now, value };
  return value;
}

// Small and cached: a low instance cap keeps it out of the project's regional CPU quota.
const authConfig = onCall({ cors: true, maxInstances: 3 }, async () => computeAuthConfig());

/**
 * Callable: Send OTP (channel "email": a sign-in code by email, else by SMS)
 */
const sendOtp = onCall({ cors: true }, async (request) => {
  const { phoneNumber, countryCode, email, mode, channel } = request.data || {};
  return handleSendOtp({ phoneNumber, countryCode, clientIp: clientIp(request.rawRequest), email, mode, channel });
});

/**
 * Callable: Verify OTP
 */
const verifyOtp = onCall({ cors: true }, async (request) => {
  const { phoneNumber, code, countryCode, email, firstName, lastName, fullName, displayName, mode, ref, channel } = request.data || {};
  return handleVerifyOtp({ phoneNumber, code, countryCode, email, firstName, lastName, fullName, displayName, mode, ref, channel, clientIp: clientIp(request.rawRequest) });
});

/**
 * Callable: Link verified Phone Number to currently authenticated user (e.g. Google Sign-In)
 */
const linkPhoneNumber = onCall({ cors: true }, async (request) => {
  if (!request.auth?.uid) {
    throw new HttpsError("unauthenticated", "Authentication required to link phone number.");
  }
  const uid = request.auth.uid;
  const { phoneNumber, code, countryCode } = request.data || {};

  // Only an existing team profile gets a phone number. Before, this merge-created a bare Users doc (no role, no
  // status) for any signed-in uid - chat visitors and portal members included - which code reading a missing status
  // as "active" then treated as an approved user.
  const userRef = db.collection("Users").doc(uid);
  const userSnap = await userRef.get();
  if (!userSnap.exists) {
    throw new HttpsError("failed-precondition", "Finish setting up your account before adding a phone number.");
  }

  if (!phoneNumber) {
    throw new HttpsError("invalid-argument", "Phone number is required.");
  }
  if (!code || typeof code !== "string" || code.trim().length !== 6) {
    throw new HttpsError("invalid-argument", "A 6-digit verification code is required.");
  }

  const normalizedPhone = normalizePhoneNumber(phoneNumber, countryCode || "91");
  if (!normalizedPhone || !isValidE164(normalizedPhone)) {
    throw new HttpsError("invalid-argument", "Invalid phone number format.");
  }

  // Lockout, then the code itself (Twilio Verify, or ours inside the emulators)
  await checkSmsCode(normalizedPhone, code.trim().replace(/\D/g, ""));

  // Uniqueness check: ensure phone is not owned by another user
  const phoneOwner = await findUserDocByPhone(normalizedPhone);
  if (phoneOwner && phoneOwner.id !== uid) {
    throw new HttpsError(
      "already-exists",
      "This phone number is already linked to another account. Please use a different phone number."
    );
  }

  // The login's own phone follows the number just proven, so texted sign-in (getUserByPhoneNumber) and reset codes
  // (passwordReset prefers the login's phone) reach this number, and no longer an old one.
  const login = await admin.auth().getUser(uid);
  if (login.phoneNumber !== normalizedPhone) {
    try {
      await admin.auth().updateUser(uid, { phoneNumber: normalizedPhone });
    } catch (err) {
      if (err?.code === "auth/phone-number-already-exists") {
        throw new HttpsError("already-exists", "This phone number is already linked to another account. Please use a different phone number.");
      }
      console.error("[linkPhoneNumber] login phone not updated:", err?.code || err?.message);
      throw new HttpsError("unavailable", "We couldn't save your phone number right now. Please try again in a minute.");
    }
  }

  const now = new Date().toISOString();
  const userData = userSnap.data() || {};

  // update(), not set(merge): fails instead of re-creating a profile deleted in the meantime.
  await userRef.update({
    phone_number: normalizedPhone,
    phone: normalizedPhone,
    phone_verified: normalizedPhone, // passwordReset texts codes only to a number proven like this
    updated_at: now,
  });

  // The agency's contact phone is the OWNER's: a staff member linking their own phone must not overwrite it.
  if (userData.agency_id && isAgencyOwner(userData)) {
    await db.collection("Agency").doc(userData.agency_id).set(
      {
        owner_phone: normalizedPhone,
        updated_at: now,
      },
      { merge: true }
    ).catch(() => {});
  }

  return {
    success: true,
    phoneNumber: normalizedPhone,
    message: "Phone number verified and linked successfully.",
  };
});

// --------------------------------------------------------------------------
// HTTP onRequest Handlers (CORS-enabled REST endpoints for /auth/otp/send & /auth/otp/verify)
// --------------------------------------------------------------------------

function setCorsHeaders(res) {
  res.set("Access-Control-Allow-Origin", "*");
  res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
}

/**
 * HTTP REST endpoint: POST /auth/otp/send
 */
const authOtpSend = onRequest(async (req, res) => {
  setCorsHeaders(res);
  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed. Use POST." });
    return;
  }

  try {
    const { phoneNumber, countryCode, email, channel } = req.body || {};
    const result = await handleSendOtp({ phoneNumber, countryCode, clientIp: clientIp(req), ...(channel === "email" ? { email, channel } : {}) });
    res.status(200).json(result);
  } catch (err) {
    const status = err.httpErrorCode?.status || 400;
    res.status(status).json({ error: err.message || "Failed to send OTP" });
  }
});

/**
 * HTTP REST endpoint: POST /auth/otp/verify
 */
const authOtpVerify = onRequest(async (req, res) => {
  setCorsHeaders(res);
  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed. Use POST." });
    return;
  }

  try {
    const { phoneNumber, code, countryCode, mode, email, channel } = req.body || {};
    const result = await handleVerifyOtp({ phoneNumber, code, countryCode, mode, clientIp: clientIp(req), ...(channel === "email" ? { email, channel } : {}) });
    res.status(200).json(result);
  } catch (err) {
    const status = err.httpErrorCode?.status || 400;
    res.status(status).json({ error: err.message || "Failed to verify OTP" });
  }
});

module.exports = {
  authConfig,
  computeAuthConfig,
  sendOtp,
  verifyOtp,
  linkPhoneNumber,
  authOtpSend,
  authOtpVerify,
  normalizePhoneNumber,
  isValidE164,
  handleSendOtp,
  handleVerifyOtp,
  resolveOrCreateOtpUser,
  // for passwordReset.js
  openCodeSession,
  platformGate,
  requireSmsService,
  deliverSmsCode,
  checkSmsCode,
  getTwilioVerifyCredentials,
  enforceOtpSendRateLimit,
};
