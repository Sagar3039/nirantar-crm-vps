/**
 * Staging-only test sign-in for load tests and scripted checks (Firebase ID tokens cannot be minted without a Google
 * credential, DECISIONS.md #8). OFF unless STAGING_TEST_AUTH_SECRET is set, and REFUSED (stays off, logged) when
 *   - NODE_ENV is "production" (the staging containers run NODE_ENV=staging), or
 *   - the connected database is the production one (`nirantar`; checked with current_database() at start), or
 *   - the secret is shorter than 32 characters, or STAGING_TEST_AUTH_UIDS is empty.
 * Only the uids in STAGING_TEST_AUTH_UIDS can be signed in this way; everything after sign-in (profile, roles,
 * sub-account access) is the normal PostgreSQL check.
 *
 * Token: "stg1.<base64url {uid, exp}>.<base64url HMAC-SHA256(secret, payload)>", at most 24 h valid.
 * Mint one with: STAGING_TEST_AUTH_SECRET=... node server/scripts/staging-token.mjs <uid> [hours]
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const PREFIX = "stg1.";
const MAX_TTL_S = 24 * 3600;
const PRODUCTION_DB = "nirantar";

const list = (v) => String(v || "").split(",").map((s) => s.trim()).filter(Boolean);

/** -> { enabled, reason } for this environment + connected database name. */
export function stagingTestAuthState(env = process.env, dbName = "") {
  const secret = String(env.STAGING_TEST_AUTH_SECRET || "");
  if (!secret) return { enabled: false, reason: "not configured" };
  if (String(env.NODE_ENV || "").toLowerCase() === "production") return { enabled: false, reason: "refused: NODE_ENV=production" };
  const urlDb = (() => { try { return decodeURIComponent(new URL(env.DATABASE_URL || "").pathname.slice(1)); } catch { return ""; } })();
  if (dbName === PRODUCTION_DB || urlDb === PRODUCTION_DB) return { enabled: false, reason: "refused: production database" };
  if (!dbName) return { enabled: false, reason: "refused: database name unknown" };
  if (secret.length < 32) return { enabled: false, reason: "refused: secret shorter than 32 characters" };
  if (!list(env.STAGING_TEST_AUTH_UIDS).length) return { enabled: false, reason: "refused: STAGING_TEST_AUTH_UIDS is empty" };
  return { enabled: true, reason: "enabled" };
}

const mac = (secret, payload) => createHmac("sha256", secret).update(`stg1|${payload}`).digest();

export function signStagingToken(secret, uid, { ttlS = 3600, now = Date.now() } = {}) {
  const payload = Buffer.from(JSON.stringify({ uid: String(uid), exp: Math.floor(now / 1000) + Math.min(ttlS, MAX_TTL_S) })).toString("base64url");
  return `${PREFIX}${payload}.${mac(secret, payload).toString("base64url")}`;
}

/** -> { uid, exp } or null. */
export function readStagingToken(secret, token, { uids = [], now = Date.now() } = {}) {
  const t = String(token || "");
  if (!secret || !t.startsWith(PREFIX)) return null;
  const [payload, sig] = t.slice(PREFIX.length).split(".");
  if (!payload || !sig) return null;
  const want = mac(secret, payload);
  let got;
  try { got = Buffer.from(sig, "base64url"); } catch { return null; }
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  let body;
  try { body = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")); } catch { return null; }
  const nowS = Math.floor(now / 1000);
  if (!body?.uid || !Number.isFinite(body.exp) || body.exp <= nowS || body.exp > nowS + MAX_TTL_S) return null;
  if (!uids.includes(body.uid)) return null;
  return body;
}

/**
 * identity with verifyToken() that also accepts staging test tokens, or `identity` unchanged when the state is not
 * enabled. `log` gets one line saying which.
 */
export function withStagingTestAuth(identity, { env = process.env, dbName = "", log = () => {} } = {}) {
  const state = stagingTestAuthState(env, dbName);
  if (env.STAGING_TEST_AUTH_SECRET || state.enabled) log(`staging test auth: ${state.reason}`);
  if (!state.enabled) return identity;
  const secret = String(env.STAGING_TEST_AUTH_SECRET);
  const uids = list(env.STAGING_TEST_AUTH_UIDS);
  return {
    ...identity,
    async verifyToken(token) {
      if (String(token || "").startsWith(PREFIX)) {
        const t = readStagingToken(secret, token, { uids });
        if (!t) throw new Error("invalid staging test token");
        return { uid: t.uid, staging_test: true };
      }
      return identity.verifyToken(token);
    },
  };
}
