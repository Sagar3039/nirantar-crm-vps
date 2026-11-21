/**
 * Called by sign-out (src/lib/AuthContext.jsx logout) while the person is still signed in: when this browser gets
 * push notifications for them, the registration is removed so their alerts stop arriving on a device they left.
 * Instant when push is off here (one localStorage read); otherwise waits at most `timeoutMs`. Never throws.
 * If it can't finish, the next sign-in on this browser drops it anyway (syncPushDevice).
 */
import { readPushState } from "./pushModel";

export async function forgetPushOnSignOut(timeoutMs = 2500) {
  if (!readPushState()) return;
  const work = import("./pushClient").then((m) => m.disablePush()).catch((err) => console.debug("[push] sign-out cleanup failed:", err?.message));
  await Promise.race([work, new Promise((resolve) => setTimeout(resolve, timeoutMs))]);
}
