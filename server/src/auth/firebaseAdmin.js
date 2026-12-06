/**
 * Firebase Authentication ADMIN on the VPS (firebase-admin). Login itself stays on Firebase Authentication
 * (DECISIONS.md #9); everything else about logins that used to run in Cloud Functions runs here:
 *
 *   ensureUser({ email, displayName?, phoneNumber? })  -> { uid, created }   the login of a new owner / team member
 *   getUserByEmail(email) / getUserByPhone(phone) / getUser(uid)  -> plain login | null
 *   setDisabled(uid, disabled)     suspend / reactivate (a disable also revokes refresh tokens)
 *   revokeTokens(uid)              sign out everywhere
 *   deleteUser(uid)                purge (missing login = fine)
 *   setEmailVerified(uid, v)       the e-mail-verified flag
 *   updateUser(uid, patch)         password / phoneNumber / displayName
 *   passwordSetLink(email, url?)   a password-reset (= "set your password") link, sent by OUR mail (SES), never Firebase's
 *   signInLink(email, url)         an e-mail sign-in link
 *   customToken(uid, claims?)      sign-in with a one-time code (sendOtp / verifyOtp, passwordReset)
 *
 * Credentials (env of the API and the worker; docs/vps/AUTH_ADMIN.md):
 *   FIREBASE_SERVICE_ACCOUNT_JSON   the service-account key as JSON (or base64 of it)      - preferred on the VPS
 *   GOOGLE_APPLICATION_CREDENTIALS  path to the key file (application default credentials)
 *   FIREBASE_PROJECT_ID             project id (default: the key's project_id, else "nirantarcrm")
 * Without either credential `enabled` is false: callers fall back to the sign-up-yourself placeholder flow and the
 * login-only calls answer "unavailable". firebase-admin is imported lazily, so tests and the worker without a key never
 * load it. Tests pass a fake (createFakeAuthAdmin).
 */
import { readFileSync } from "node:fs";

export class AuthAdminError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code; // "unavailable" | "not-found" | "already-exists" | "invalid-argument"
  }
}

const authCode = (err) => String(err?.errorInfo?.code || err?.code || "");
const plain = (u) => (u ? {
  uid: u.uid, email: u.email || null, emailVerified: Boolean(u.emailVerified), phoneNumber: u.phoneNumber || null, displayName: u.displayName || null,
  disabled: Boolean(u.disabled), lastSignInTime: u.metadata?.lastSignInTime || null, creationTime: u.metadata?.creationTime || null,
  multiFactor: Array.isArray(u.multiFactor?.enrolledFactors) && u.multiFactor.enrolledFactors.length > 0,
  providers: (u.providerData || []).map((p) => p.providerId),
} : null);

/** The service-account key from env: { credentialJson } | { keyFile } | null. */
export function authAdminCredentials(env = process.env) {
  const raw = String(env.FIREBASE_SERVICE_ACCOUNT_JSON || "").trim();
  if (raw) {
    let text = raw;
    if (!text.startsWith("{")) {
      try { text = Buffer.from(text, "base64").toString("utf8"); } catch { /* not base64 */ }
    }
    try {
      const json = JSON.parse(text);
      if (json && json.client_email && json.private_key) return { credentialJson: json };
    } catch { /* a broken key: reported as not configured */ }
    return null;
  }
  const file = String(env.GOOGLE_APPLICATION_CREDENTIALS || "").trim();
  if (file) return { keyFile: file };
  return null;
}

/** firebase-admin's modular entry points (the namespaced admin.credential / admin.auth / admin.apps are gone in 14). */
export const loadFirebaseAdmin = async () => {
  const [app, auth] = await Promise.all([import("firebase-admin/app"), import("firebase-admin/auth")]);
  return { app, auth };
};

export function createAuthAdmin({ env = process.env, load = loadFirebaseAdmin, log = (m) => console.warn(m) } = {}) {
  const creds = authAdminCredentials(env);
  let authPromise = null;
  async function auth() {
    if (!creds) throw new AuthAdminError("unavailable", "Firebase Authentication admin is not set up on this server (FIREBASE_SERVICE_ACCOUNT_JSON).");
    if (!authPromise) {
      authPromise = (async () => {
        const { app: appMod, auth: authMod } = await load();
        let json = creds.credentialJson || null;
        if (!json && creds.keyFile) json = JSON.parse(readFileSync(creds.keyFile, "utf8"));
        const projectId = String(env.FIREBASE_PROJECT_ID || json?.project_id || "nirantarcrm");
        const name = "nirantar-vps-auth";
        const app = appMod.getApps().find((a) => a?.name === name) || appMod.initializeApp({ credential: appMod.cert(json), projectId }, name);
        return authMod.getAuth(app);
      })().catch((err) => { authPromise = null; throw err; });
    }
    return authPromise;
  }
  const orNull = async (fn) => {
    try { return plain(await fn(await auth())); } catch (err) {
      if (authCode(err) === "auth/user-not-found") return null;
      throw err;
    }
  };

  return {
    enabled: Boolean(creds),
    kind: "firebase-admin",
    getUser: (uid) => orNull((a) => a.getUser(uid)),
    getUserByEmail: (email) => orNull((a) => a.getUserByEmail(String(email || "").trim().toLowerCase())),
    getUserByPhone: (phone) => orNull((a) => a.getUserByPhoneNumber(String(phone || ""))),
    async ensureUser({ email, displayName = null, phoneNumber = null, emailVerified = false } = {}) {
      const a = await auth();
      const addr = String(email || "").trim().toLowerCase();
      if (!addr) throw new AuthAdminError("invalid-argument", "An e-mail address is required.");
      const found = await orNull((x) => x.getUserByEmail(addr));
      if (found) return { uid: found.uid, created: false, login: found };
      const base = { email: addr, emailVerified: Boolean(emailVerified), ...(displayName ? { displayName: String(displayName).slice(0, 120) } : {}) };
      try {
        const u = await a.createUser({ ...base, ...(phoneNumber ? { phoneNumber } : {}) });
        return { uid: u.uid, created: true, login: plain(u) };
      } catch (err) {
        const code = authCode(err);
        if (code === "auth/email-already-exists") {
          const again = await orNull((x) => x.getUserByEmail(addr));
          if (again) return { uid: again.uid, created: false, login: again };
        }
        // A phone number another login already has (or a malformed one) never blocks the invitation.
        if (phoneNumber && /phone/i.test(code)) {
          const u = await a.createUser(base);
          return { uid: u.uid, created: true, login: plain(u) };
        }
        throw err;
      }
    },
    async createUser(props) { return plain(await (await auth()).createUser(props)); },
    async updateUser(uid, patch) { return plain(await (await auth()).updateUser(uid, patch)); },
    async setDisabled(uid, disabled) {
      const a = await auth();
      try {
        await a.updateUser(uid, { disabled: Boolean(disabled) });
        if (disabled) await a.revokeRefreshTokens(uid);
        return true;
      } catch (err) {
        if (authCode(err) === "auth/user-not-found") return false;
        throw err;
      }
    },
    async revokeTokens(uid) {
      try { await (await auth()).revokeRefreshTokens(uid); return true; } catch (err) {
        if (authCode(err) === "auth/user-not-found") return false;
        throw err;
      }
    },
    async deleteUser(uid) {
      try { await (await auth()).deleteUser(uid); return true; } catch (err) {
        if (authCode(err) === "auth/user-not-found") return false;
        throw err;
      }
    },
    async setEmailVerified(uid, v = true) {
      try { await (await auth()).updateUser(uid, { emailVerified: Boolean(v) }); return true; } catch (err) {
        if (authCode(err) === "auth/user-not-found") return false;
        throw err;
      }
    },
    async passwordSetLink(email, continueUrl = null) {
      const a = await auth();
      return a.generatePasswordResetLink(String(email).trim().toLowerCase(), continueUrl ? { url: continueUrl } : undefined);
    },
    async signInLink(email, continueUrl) {
      return (await auth()).generateSignInWithEmailLink(String(email).trim().toLowerCase(), { url: continueUrl, handleCodeInApp: true });
    },
    async customToken(uid, claims = undefined) { return (await auth()).createCustomToken(uid, claims); },
    async emailVerificationLink(email, continueUrl = null) {
      return (await auth()).generateEmailVerificationLink(String(email).trim().toLowerCase(), continueUrl ? { url: continueUrl } : undefined);
    },
    async changeEmailLink(email, newEmail, continueUrl = null) {
      return (await auth()).generateVerifyAndChangeEmailLink(String(email).trim().toLowerCase(), String(newEmail).trim().toLowerCase(), continueUrl ? { url: continueUrl } : undefined);
    },
    _log: log,
  };
}

/**
 * In-memory stand-in for tests (and local runs without a key): the same methods, logins in a Map, links and tokens
 * recognisable strings. `calls` records every call.
 */
export function createFakeAuthAdmin({ enabled = true } = {}) {
  const users = new Map();
  const calls = [];
  let n = 0;
  const rec = (name, ...args) => calls.push({ name, args });
  const byEmail = (e) => [...users.values()].find((u) => u.email === String(e || "").trim().toLowerCase()) || null;
  const copy = (u) => (u ? { ...u } : null);
  return {
    enabled, kind: "fake", users, calls,
    async getUser(uid) { rec("getUser", uid); return copy(users.get(uid)); },
    async getUserByEmail(email) { rec("getUserByEmail", email); return copy(byEmail(email)); },
    async getUserByPhone(phone) { rec("getUserByPhone", phone); return copy([...users.values()].find((u) => u.phoneNumber === phone) || null); },
    async ensureUser({ email, displayName = null, phoneNumber = null, emailVerified = false } = {}) {
      rec("ensureUser", email);
      const found = byEmail(email);
      if (found) return { uid: found.uid, created: false, login: copy(found) };
      const uid = `fbuid${++n}${"x".repeat(14)}`.slice(0, 20);
      const u = { uid, email: String(email).trim().toLowerCase(), emailVerified, displayName, phoneNumber, disabled: false, lastSignInTime: null, multiFactor: false, providers: ["password"] };
      users.set(uid, u);
      return { uid, created: true, login: copy(u) };
    },
    async createUser(props) {
      rec("createUser", props);
      const uid = props.uid || `fbuid${++n}${"x".repeat(14)}`.slice(0, 20);
      const u = { uid, email: props.email || null, emailVerified: Boolean(props.emailVerified), phoneNumber: props.phoneNumber || null, displayName: props.displayName || null, disabled: false, lastSignInTime: null, multiFactor: false, providers: [] };
      users.set(uid, u);
      return copy(u);
    },
    async updateUser(uid, patch) {
      rec("updateUser", uid, patch);
      const u = users.get(uid);
      if (!u) throw new AuthAdminError("not-found", "No such login.");
      const { password: _p, ...rest } = patch || {};
      Object.assign(u, rest);
      return copy(u);
    },
    async setDisabled(uid, disabled) { rec("setDisabled", uid, disabled); const u = users.get(uid); if (!u) return false; u.disabled = Boolean(disabled); if (disabled) rec("revokeTokens", uid); return true; },
    async revokeTokens(uid) { rec("revokeTokens", uid); return users.has(uid); },
    async deleteUser(uid) { rec("deleteUser", uid); return users.delete(uid); },
    async setEmailVerified(uid, v = true) { rec("setEmailVerified", uid, v); const u = users.get(uid); if (!u) return false; u.emailVerified = Boolean(v); return true; },
    async passwordSetLink(email, url = null) { rec("passwordSetLink", email, url); return `https://auth.test/reset?email=${encodeURIComponent(email)}`; },
    async signInLink(email, url) { rec("signInLink", email, url); return `https://auth.test/signin?email=${encodeURIComponent(email)}`; },
    async customToken(uid, claims) { rec("customToken", uid, claims); return `custom-token-${uid}`; },
    async emailVerificationLink(email) { rec("emailVerificationLink", email); return `https://auth.test/verify?email=${encodeURIComponent(email)}`; },
    async changeEmailLink(email, newEmail) { rec("changeEmailLink", email, newEmail); return `https://auth.test/change?email=${encodeURIComponent(newEmail)}`; },
  };
}

let shared = null;
/** One instance per process (API and worker), from process.env. Tests replace it with setSharedAuthAdmin(fake). */
export function sharedAuthAdmin() {
  if (!shared) shared = createAuthAdmin({ env: process.env });
  return shared;
}
export function setSharedAuthAdmin(a) {
  shared = a;
}
