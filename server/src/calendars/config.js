/**
 * Calendar settings from the environment (server/.env.example, "Calendars"). Nothing secret has a default.
 *
 *   APPOINTMENT_LINK_SECRET      HMAC key of the /appointment/:token links (>= 16 chars). Use the Firebase value so
 *                                links in reminders of migrated appointments stay identical; unset = the key loaded
 *                                from the export (calendar_secrets), else a new random one kept in PostgreSQL.
 *   APP_ORIGIN / APP_BASE_URL    the web app's origin(s) for links in emails (fallback: the first CORS origin).
 *   CALENDAR_REMINDERS_ACCOUNTS  sub-accounts whose reminders the VPS sends ("*" = all, empty = none). Off by default:
 *                                while Firebase still sends reminders for a sub-account, the VPS must not send them too.
 *   CALENDAR_SYNC_ENABLED        Google / Outlook two-way sync and Cal.com / Calendly imports (default false).
 *   GOOGLE_CALENDAR_CLIENT_ID / _SECRET, MICROSOFT_CALENDAR_CLIENT_ID / _SECRET   OAuth apps (unset = not offered)
 *   CALENDAR_OAUTH_REDIRECT_URI  default PUBLIC_API_URL + /v1/calendar-oauth/callback (register it in both apps)
 *   CREDENTIALS_KEY              seals provider tokens at rest (shared with conversations, src/lib/secretBox.js)
 */
const list = (v) => String(v || "").split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean);
const bool = (v) => ["1", "true", "yes", "on"].includes(String(v || "").toLowerCase());

export function calendarsConfig(env = process.env) {
  const origins = [...new Set([...list(env.APP_ORIGIN), ...list(env.APP_BASE_URL)])];
  const cors = list(env.CORS_ORIGINS);
  const publicApi = String(env.PUBLIC_API_URL || "").replace(/\/+$/, "");
  const reminders = list(env.CALENDAR_REMINDERS_ACCOUNTS);
  return {
    linkSecret: String(env.APPOINTMENT_LINK_SECRET || "").trim(),
    appOrigin: origins[0] || cors.find((o) => o.startsWith("https://")) || cors[0] || "",
    ownOrigins: [...new Set([...origins, ...cors])],
    remindersAccounts: reminders.includes("*") ? "*" : new Set(reminders),
    syncEnabled: bool(env.CALENDAR_SYNC_ENABLED),
    oauth: {
      google: { clientId: env.GOOGLE_CALENDAR_CLIENT_ID || "", clientSecret: env.GOOGLE_CALENDAR_CLIENT_SECRET || "" },
      outlook: { clientId: env.MICROSOFT_CALENDAR_CLIENT_ID || "", clientSecret: env.MICROSOFT_CALENDAR_CLIENT_SECRET || "" },
    },
    redirectUri: env.CALENDAR_OAUTH_REDIRECT_URI || (publicApi ? `${publicApi}/v1/calendar-oauth/callback` : ""),
    credentialsKey: env.CREDENTIALS_KEY || "",
    credentialsKeyOld: env.CREDENTIALS_KEY_OLD || "",
  };
}

export const remindersOn = (cfg, accountId) => cfg.remindersAccounts === "*" || cfg.remindersAccounts.has(accountId);
