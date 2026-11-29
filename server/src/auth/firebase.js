/**
 * Identity during the migration. Firebase Auth stays the identity provider; everything else comes from PostgreSQL.
 *
 *   verifyToken(idToken)       checks a Firebase ID token against Google's PUBLIC signing certificates only: no service
 *                              account, no credentials, no call that could write to (or read data from) Firebase
 *                              (DECISIONS.md #8). Same checks as firebase-admin verifyIdToken without revocation.
 *   loadAccess(uid, accountId) -> { profile, subAccount, locks, maintenance } from the tenancy tables
 *                              (migrations/003_tenancy.sql), shaped like the Firestore documents permissions.js was
 *                              written against. Cached for config.profileTtlMs (default 30 s): a role change applies
 *                              within that time (DECISIONS.md #5).
 *
 * createFirebaseIdentity(config, { pool, fetchCerts?, now? })
 */
import { createPublicKey, verify as verifySignature } from "node:crypto";
import * as tenancy from "../repo/tenancy.js";

export const CERTS_URL = "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";
const CLOCK_SKEW_S = 5;

export function ttlCache(ttlMs, max = 5000) {
  const map = new Map();
  const get = async (key, load) => {
    const hit = map.get(key);
    if (hit && Date.now() - hit.at < ttlMs) return hit.value;
    const value = load();
    map.set(key, { at: Date.now(), value });
    value.catch(() => map.delete(key));
    if (map.size > max) map.delete(map.keys().next().value);
    return value;
  };
  get.clear = () => map.clear();
  return get;
}

export class TokenError extends Error {}

/** Google's certificates, re-fetched when Cache-Control max-age runs out. -> { keys: { kid: pem }, maxAgeMs } */
async function fetchGoogleCerts() {
  const res = await fetch(CERTS_URL);
  if (!res.ok) throw new TokenError(`Could not fetch the token signing certificates (${res.status}).`);
  const m = /max-age=(\d+)/.exec(res.headers.get("cache-control") || "");
  return { keys: await res.json(), maxAgeMs: m ? Number(m[1]) * 1000 : 3600_000 };
}

function decodePart(part) {
  try {
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  } catch {
    throw new TokenError("Malformed token.");
  }
}

/**
 * createTokenVerifier({ projectId, fetchCerts?, now? }) -> async verify(idToken) -> decoded claims (+ uid).
 * Checks: RS256, a known `kid`, the signature, aud = projectId, iss = https://securetoken.google.com/<projectId>,
 * non-empty sub (<= 128 chars), exp in the future, iat and auth_time not in the future (5 s clock skew).
 */
export function createTokenVerifier({ projectId, fetchCerts = fetchGoogleCerts, now = () => Date.now() }) {
  if (!projectId) throw new Error("firebaseProjectId is required to verify ID tokens.");
  let certs = null; // { keys: Map(kid -> KeyObject), until }
  let loading = null;

  async function keyFor(kid, force = false) {
    if (force || !certs || now() >= certs.until) {
      loading ||= fetchCerts().then(({ keys, maxAgeMs }) => {
        const map = new Map();
        for (const [k, pem] of Object.entries(keys || {})) map.set(k, createPublicKey(pem));
        certs = { keys: map, until: now() + (maxAgeMs || 3600_000) };
      }).finally(() => { loading = null; });
      await loading;
    }
    return certs.keys.get(kid) || null;
  }

  return async function verify(idToken) {
    const parts = String(idToken || "").split(".");
    if (parts.length !== 3) throw new TokenError("Malformed token.");
    const header = decodePart(parts[0]);
    const claims = decodePart(parts[1]);
    if (header.alg !== "RS256" || typeof header.kid !== "string") throw new TokenError("Unexpected token algorithm.");
    // An unknown kid can mean Google rotated its keys since the last fetch: refetch once.
    const key = (await keyFor(header.kid)) || (await keyFor(header.kid, true));
    if (!key) throw new TokenError("Token signed with an unknown key.");
    const ok = verifySignature("RSA-SHA256", Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], "base64url"));
    if (!ok) throw new TokenError("Bad token signature.");
    const t = Math.floor(now() / 1000);
    if (claims.aud !== projectId) throw new TokenError("Token is for another project.");
    if (claims.iss !== `https://securetoken.google.com/${projectId}`) throw new TokenError("Token has the wrong issuer.");
    if (typeof claims.sub !== "string" || !claims.sub || claims.sub.length > 128) throw new TokenError("Token has no subject.");
    if (typeof claims.exp !== "number" || claims.exp + CLOCK_SKEW_S <= t) throw new TokenError("Token has expired.");
    if (typeof claims.iat !== "number" || claims.iat - CLOCK_SKEW_S > t) throw new TokenError("Token issued in the future.");
    if (claims.auth_time !== undefined && (typeof claims.auth_time !== "number" || claims.auth_time - CLOCK_SKEW_S > t)) throw new TokenError("Bad auth_time.");
    return { ...claims, uid: claims.sub };
  };
}

/** Tenancy reads from PostgreSQL, cached for ttlMs. */
export function createTenancyReader(pool, ttlMs = 30000) {
  const cached = ttlCache(ttlMs);
  return {
    profile: (uid) => cached(`u:${uid}`, () => tenancy.getUserDoc(pool, uid)),
    subAccount: (id) => cached(`s:${id}`, () => tenancy.getSubAccountDoc(pool, id)),
    locks: (id) => cached(`l:${id}`, () => tenancy.getLocks(pool, id)),
    platform: () => cached("p:platform_config", () => tenancy.getPlatformSetting(pool, "platform_config")),
    clear: () => cached.clear(),
  };
}

/** The four reads permissions.js needs, as Firestore documents. */
export async function loadAccessWith(read, uid, accountId) {
  const [profile, subAccount, locks, platform] = await Promise.all([
    read.profile(uid),
    accountId ? read.subAccount(accountId) : null,
    accountId ? read.locks(accountId) : { users: false, all: false },
    read.platform(),
  ]);
  return { profile, subAccount, locks, maintenance: platform?.maintenanceMode === true };
}

export function createFirebaseIdentity(config, { pool, fetchCerts, now } = {}) {
  if (!pool) throw new Error("createFirebaseIdentity needs the PostgreSQL pool (tenancy lives there).");
  const read = createTenancyReader(pool, config.profileTtlMs ?? 30000);
  return {
    verifyToken: createTokenVerifier({ projectId: config.firebaseProjectId, fetchCerts, now }),
    loadAccess: (uid, accountId) => loadAccessWith(read, uid, accountId),
    clearCache: read.clear,
  };
}
