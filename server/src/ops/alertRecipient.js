/**
 * Where operations alerts go: ALERT_EMAIL (one address), default the owner's address. Shared by src/ops/alert.js
 * (deploy/vps/health.sh) and the daily watchdog (src/ops/watchdog.js) so both reach the same person.
 */
export const DEFAULT_ALERT_EMAIL = "sagar.nirjaninternational@gmail.com";

export function alertRecipient(env = process.env) {
  return String(env.ALERT_EMAIL || DEFAULT_ALERT_EMAIL).trim();
}
