/**
 * Firebase Authentication through its PUBLIC REST API with the web API key only (no service account, no admin
 * credential: the VPS does not get one). What it can do is what a browser could do:
 *
 *   sendPasswordReset(email, continueUrl?)        accounts:sendOobCode PASSWORD_RESET  - Firebase e-mails the link
 *   sendVerifyEmail(idToken, continueUrl?)        accounts:sendOobCode VERIFY_EMAIL    - for the person's own login
 *   sendChangeEmail(idToken, newEmail, url?)      accounts:sendOobCode VERIFY_AND_CHANGE_EMAIL
 *   lookup(idToken)                               accounts:lookup -> { uid, email, emailVerified, ... } | null
 *
 * Everything an admin credential would do is done on the VPS instead (docs/vps/AUTH_ADMIN.md): new people are
 * INVITED (they create their own login on our sign-up page and are linked by verified e-mail on their first token),
 * "disabled" = users.status suspended (every API call answers 403), "revoke sessions" = auth_sessions.valid_after
 * (ID tokens signed in before it are refused), purge = the VPS rows go (the Firebase login stays, it reaches nothing).
 *
 * Env: FIREBASE_WEB_API_KEY (default: the web app's public key, src/lib/firebase.js). Tests pass a fake fetch.
 */
const BASE = "https://identitytoolkit.googleapis.com/v1";
/** The web app's public API key (it is in every page the app serves; it is not a secret). */
export const DEFAULT_WEB_API_KEY = "AIzaSyBmFgASt1Oiv1MIRoja3FTrH6tSZBqW2Uo";

export class AuthRestError extends Error {
  constructor(code, message, firebaseCode = null) {
    super(message);
    this.code = code; // "invalid-argument" | "not-found" | "resource-exhausted" | "unauthenticated" | "unavailable"
    this.firebaseCode = firebaseCode;
  }
}

const CODE_OF = {
  EMAIL_NOT_FOUND: ["not-found", "There is no login with this e-mail address."],
  INVALID_EMAIL: ["invalid-argument", "Enter a valid email address."],
  EMAIL_EXISTS: ["already-exists", "That email address is already used by another login."],
  TOO_MANY_ATTEMPTS_TRY_LATER: ["resource-exhausted", "Too many requests. Try again later."],
  INVALID_ID_TOKEN: ["unauthenticated", "Your sign-in has expired. Sign in again."],
  TOKEN_EXPIRED: ["unauthenticated", "Your sign-in has expired. Sign in again."],
  USER_NOT_FOUND: ["not-found", "There is no login for this sign-in."],
  CREDENTIAL_TOO_OLD_LOGIN_AGAIN: ["unauthenticated", "Sign in again, then try once more."],
  UNAUTHORIZED_DOMAIN: ["invalid-argument", "The return address is not allowed by Firebase."],
};

export function createAuthRest({ apiKey = process.env.FIREBASE_WEB_API_KEY || DEFAULT_WEB_API_KEY, fetch: doFetch = globalThis.fetch, timeoutMs = 8000 } = {}) {
  async function post(method, body) {
    if (!apiKey || !doFetch) throw new AuthRestError("unavailable", "Firebase Authentication cannot be reached from this server.");
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    let res;
    try {
      res = await doFetch(`${BASE}/${method}?key=${encodeURIComponent(apiKey)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: ctrl.signal });
    } catch {
      throw new AuthRestError("unavailable", "Firebase Authentication could not be reached. Try again in a minute.");
    } finally {
      clearTimeout(t);
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const raw = String(data?.error?.message || "").split(":")[0].trim();
      const [code, message] = CODE_OF[raw] || [res.status >= 500 ? "unavailable" : "invalid-argument", "Firebase Authentication refused the request."];
      throw new AuthRestError(code, message, raw || null);
    }
    return data;
  }
  const withUrl = (body, url) => (url ? { ...body, continueUrl: url } : body);
  return {
    enabled: Boolean(apiKey && doFetch),
    async sendPasswordReset(email, continueUrl = null) {
      try {
        await post("accounts:sendOobCode", withUrl({ requestType: "PASSWORD_RESET", email: String(email).trim().toLowerCase() }, continueUrl));
        return true;
      } catch (err) {
        if (err.firebaseCode === "EMAIL_NOT_FOUND") return false; // no login: the caller answers the same either way
        throw err;
      }
    },
    async sendVerifyEmail(idToken, continueUrl = null) {
      await post("accounts:sendOobCode", withUrl({ requestType: "VERIFY_EMAIL", idToken }, continueUrl));
      return true;
    },
    async sendChangeEmail(idToken, newEmail, continueUrl = null) {
      await post("accounts:sendOobCode", withUrl({ requestType: "VERIFY_AND_CHANGE_EMAIL", idToken, newEmail: String(newEmail).trim().toLowerCase() }, continueUrl));
      return true;
    },
    async lookup(idToken) {
      const r = await post("accounts:lookup", { idToken });
      const u = Array.isArray(r.users) ? r.users[0] : null;
      return u ? { uid: u.localId, email: u.email || null, emailVerified: Boolean(u.emailVerified), disabled: Boolean(u.disabled), phoneNumber: u.phoneNumber || null } : null;
    },
  };
}

/** A fake of the REST endpoints for tests: records every call; `fail` = { [requestType]: firebaseCode }. */
export function createFakeAuthRestFetch({ users = {}, fail = {} } = {}) {
  const calls = [];
  const fetchFn = async (url, init) => {
    const u = new URL(url);
    const method = u.pathname.split("/").pop();
    const body = JSON.parse(init.body || "{}");
    calls.push({ method, key: u.searchParams.get("key"), body });
    const answer = (status, data) => ({ ok: status < 300, status, json: async () => data });
    const err = (code) => answer(400, { error: { code: 400, message: code } });
    if (method === "accounts:sendOobCode") {
      if (fail[body.requestType]) return err(fail[body.requestType]);
      if (body.requestType === "PASSWORD_RESET" && !Object.values(users).some((x) => x.email === body.email)) return err("EMAIL_NOT_FOUND");
      if (body.idToken !== undefined && !users[body.idToken]) return err("INVALID_ID_TOKEN");
      return answer(200, { email: body.email || users[body.idToken]?.email });
    }
    if (method === "accounts:lookup") {
      const x = users[body.idToken];
      return x ? answer(200, { users: [{ localId: x.uid, email: x.email, emailVerified: Boolean(x.emailVerified) }] }) : err("INVALID_ID_TOKEN");
    }
    return err("UNKNOWN");
  };
  return { fetch: fetchFn, calls };
}
