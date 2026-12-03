/**
 * Session revocation on the VPS (no Firebase admin credential): auth_sessions.valid_after per user. An ID token whose
 * auth_time (the moment the person signed in) is before it is refused with 401, so "sign out everywhere", a suspension
 * and a deleted login end every open session within the cache window (DECISIONS.md #5: up to 30 s).
 *
 *   revokeSessions(db, uid, at = now)   sets valid_after (never moves it back)
 *   createSessionGuard(pool, { ttlMs })  -> { check(token) -> null | { status, code, message }, clear(uid?) }
 */
export async function revokeSessions(db, uid, at = Date.now()) {
  if (!uid) return;
  await db.query(
    `INSERT INTO auth_sessions (uid, valid_after) VALUES ($1, $2)
     ON CONFLICT (uid) DO UPDATE SET valid_after = GREATEST(auth_sessions.valid_after, EXCLUDED.valid_after), updated_at = now()`,
    [String(uid), new Date(at)],
  );
}

export function createSessionGuard(pool, { ttlMs = 30000, now = () => Date.now() } = {}) {
  const cache = new Map(); // uid -> { at, validAfter (ms | 0) }
  async function validAfter(uid) {
    const hit = cache.get(uid);
    if (hit && now() - hit.at < ttlMs) return hit.validAfter;
    let v = 0;
    try {
      const { rows } = await pool.query("SELECT valid_after FROM auth_sessions WHERE uid = $1", [uid]);
      v = rows[0] ? new Date(rows[0].valid_after).getTime() : 0;
    } catch { v = 0; } // table missing (an old database): nothing is revoked
    cache.set(uid, { at: now(), validAfter: v });
    if (cache.size > 50000) cache.clear();
    return v;
  }
  return {
    async check(token) {
      const uid = token?.uid;
      if (!uid) return null;
      const after = await validAfter(String(uid));
      if (!after) return null;
      const signedIn = Number(token.auth_time);
      // as firebase-admin's checkRevoked: auth_time (whole seconds) must not be before the revocation's second
      if (!Number.isFinite(signedIn) || signedIn < Math.floor(after / 1000)) {
        return { status: 401, code: "unauthenticated", message: "You were signed out. Sign in again." };
      }
      return null;
    },
    clear(uid = null) { if (uid) cache.delete(String(uid)); else cache.clear(); },
  };
}

const guards = new WeakMap();
/** One guard per pool (the API's authenticate and the admin modules share its cache). */
export function sessionGuardFor(pool, opts = {}) {
  if (!guards.has(pool)) guards.set(pool, createSessionGuard(pool, opts));
  return guards.get(pool);
}
/** revokeSessions + the cache of this pool dropped for that person (the change applies at once here). */
export async function revokeNow(pool, uid, at = Date.now()) {
  await revokeSessions(pool, uid, at);
  sessionGuardFor(pool).clear(uid);
}
