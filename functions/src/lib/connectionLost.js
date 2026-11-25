/**
 * A person's connected mailbox (mailbox.js) or calendar (calendarSync.js) stopped working: access was revoked or
 * expired, and only they can connect it again. They hear it in the bell and by email (lib/notify.js), at most once a
 * day per connection. Called where the connection turns "needs_reauth"; a connection already in that state is not news.
 * Never throws.
 */
const notify = require("./notify");

async function connectionLost(conn, { kind, label }) {
  try {
    if (!conn?.uid || conn.status === "needs_reauth") return false;
    const user = await notify.loadUser(conn.uid);
    if (!user) return false;
    const accountId = conn.sub_account_id || (Array.isArray(user.assigned_subaccounts) ? user.assigned_subaccounts[0] : null) || null;
    const tab = kind === "calendar" ? "calendars" : "email-sync";
    const what = `${label}${conn.email ? ` (${conn.email})` : ""}`;
    return await notify.writeNotification(conn.uid, {
      type: "connection_lost",
      title: `Reconnect your ${label} ${kind}`,
      body: kind === "calendar"
        ? `${what} no longer gives access, so new bookings and busy times are not synced until you connect it again.`
        : `${what} no longer gives access, so your emails are not sent from it or received until you connect it again.`,
      link: accountId ? `/account/${accountId}/settings-account?tab=${tab}` : "/dashboard",
      sub_account_id: accountId, record_id: conn.id || null,
    }, `connection_lost_${conn.id}_${new Date().toISOString().slice(0, 10)}`, { user, email: { platform: kind !== "calendar" } });
  } catch (err) {
    console.warn("[connectionLost] not announced:", err?.message);
    return false;
  }
}

module.exports = { connectionLost };
