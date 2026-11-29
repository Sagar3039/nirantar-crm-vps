/**
 * VPS stand-in for functions/src/lib/guard.js. The checks are the API's own (src/auth/permissions.js, through the
 * route guard of src/app.js): a vendored callable runs with a `request` built by src/meta/callables.js
 *   { auth: { uid, token }, data, rawRequest: { headers, ip }, vps: { guard(accountId, need) -> ctx, profile() } }
 * and these functions answer the way the Firebase guard does (same return shapes, HttpsError codes).
 */
"use strict";
const { HttpsError } = require("./https.cjs");

const vps = (request) => {
  if (!request?.vps) throw new HttpsError("unauthenticated", "You must be signed in.");
  return request.vps;
};

/** The route guard's HttpError -> HttpsError (same code and message). */
const asHttps = (err) => {
  if (err instanceof HttpsError) return err;
  if (err && typeof err.code === "string" && err.statusCode) return new HttpsError(err.code, err.message);
  return err;
};
const run = async (fn) => {
  try {
    return await fn();
  } catch (err) {
    throw asHttps(err);
  }
};

function requireAuth(request) {
  if (!request?.auth?.uid) throw new HttpsError("unauthenticated", "You must be signed in.");
  return request.auth;
}

function requireString(value, fieldName) {
  if (typeof value !== "string" || !value.trim()) throw new HttpsError("invalid-argument", `${fieldName} is required.`);
  return value.trim();
}

const perms = () => {
  const p = require("./runtime.cjs").rt.impl.permissions;
  if (!p) throw new HttpsError("internal", "Permissions are not set up on the VPS.");
  return p;
};

async function requireActiveUser(request) {
  const auth = requireAuth(request);
  const profile = await vps(request).profile();
  const r = perms().checkActiveUser({ ...(auth.token || {}), uid: auth.uid }, profile);
  if (!r.ok) throw new HttpsError(r.code, r.message);
  return { uid: auth.uid, token: auth.token || {}, profile };
}

const isPlatformAdmin = (p) => p?.role === "platform_admin" || p?.role === "platformAdmin";

async function requirePlatformAdmin(request) {
  const caller = await requireActiveUser(request);
  if (!isPlatformAdmin(caller.profile)) throw new HttpsError("permission-denied", "This action requires a platform admin.");
  return caller;
}

/** -> accountId (Firebase returns the checked id). Reads only: locks are checked like a read. */
async function requireAccountAccess(request, accountId) {
  if (typeof accountId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(accountId)) throw new HttpsError("invalid-argument", "accountId is required.");
  await run(() => vps(request).guard(accountId, { module: "contacts", action: "view" }));
  return accountId;
}

/** -> { uid, token, profile, accountId, subAccount } */
async function requireSubAccountAdmin(request, accountId) {
  if (typeof accountId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(accountId)) throw new HttpsError("invalid-argument", "accountId is required.");
  const ctx = await run(() => vps(request).guard(accountId, { module: "contacts", action: "view", admin: true }));
  return { uid: ctx.uid, token: ctx.token || {}, profile: ctx.profile, accountId, subAccount: ctx.subAccount };
}

/** guard.requirePermission(request, accountId, module, action) -> caller { uid, token, profile, accountId } */
async function requirePermission(request, accountId, moduleName, action) {
  if (typeof accountId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(accountId)) throw new HttpsError("invalid-argument", "accountId is required.");
  const ctx = await run(() => vps(request).guard(accountId, { module: moduleName, action: action === "view" ? "view" : action }));
  if (action === "view") {
    // requirePermission(view) also refuses staff whose module is switched off (the route guard skips it for reads).
    const r = perms().checkPermission(ctx, moduleName, "view");
    if (!r.ok) throw new HttpsError(r.code, r.message);
  }
  return { uid: ctx.uid, token: ctx.token || {}, profile: ctx.profile, accountId, subAccount: ctx.subAccount };
}

/** guard.assertStaffCan(profile, accountId, module, box, what, subAccount): profile.uid = the verified caller uid. */
function assertStaffCan(profile, accountId, moduleId, box, what, subAccount = null) {
  const r = perms().checkStaffBox({ uid: profile?.uid || null, profile, accountId, subAccount }, moduleId, box, what);
  if (!r.ok) throw new HttpsError("permission-denied", r.message);
}

async function loadSubAccount(accountId) {
  const { rt } = require("./runtime.cjs");
  if (!accountId || !rt.impl.subAccountDoc) return null;
  const doc = await rt.impl.subAccountDoc(String(accountId));
  return doc ? { id: String(accountId), ...doc } : null;
}

/* ---- phone helpers (copied from lib/guard.js: pure) ------------------------------------------------------------- */

function normalizePhoneNumber(rawPhone, defaultCountryCode = "91") {
  if (!rawPhone || typeof rawPhone !== "string") {
    return null;
  }
  const clean = rawPhone.trim();
  const hasPlus = clean.startsWith("+");
  const digits = clean.replace(/\D/g, "");

  if (digits.length < 7 || digits.length > 15) {
    return null;
  }

  if (hasPlus) {
    return `+${digits}`;
  }

  const countryDigits = String(defaultCountryCode || "91").replace(/\D/g, "");
  if (countryDigits && digits.length > 10 && digits.startsWith(countryDigits)) {
    return `+${digits}`;
  }

  return `+${countryDigits}${digits}`;
}

function getPhoneSearchCandidates(rawPhone, defaultCountry = "91") {
  if (!rawPhone || typeof rawPhone !== "string") return [];
  const trimmed = rawPhone.trim();
  const digits = trimmed.replace(/\D/g, "");
  if (!digits || digits.length < 7) return [];
  const candidates = new Set();
  candidates.add(trimmed);
  const norm = normalizePhoneNumber(trimmed, defaultCountry);
  if (norm) {
    candidates.add(norm);
    const normDigits = norm.slice(1);
    for (const len of [1, 2, 3]) {
      if (normDigits.length > len) {
        candidates.add(`+${normDigits.slice(0, len)} ${normDigits.slice(len)}`);
        candidates.add(`+${normDigits.slice(0, len)}-${normDigits.slice(len)}`);
      }
    }
  }
  candidates.add(digits);
  if (digits.length >= 10) {
    const last10 = digits.slice(-10);
    candidates.add(last10);
    candidates.add(`+91${last10}`);
    candidates.add(`+91 ${last10}`);
    candidates.add(`+1${last10}`);
    candidates.add(`+1 ${last10}`);
    candidates.add(`0${last10}`);
  }
  return Array.from(candidates).filter(Boolean);
}

module.exports = {
  requireAuth, requireString, requireActiveUser, requirePlatformAdmin, requireAccountAccess, requireSubAccountAdmin, requirePermission,
  assertStaffCan, loadSubAccount, isPlatformAdmin, normalizePhoneNumber, getPhoneSearchCandidates,
};
