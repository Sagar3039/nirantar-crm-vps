/**
 * A connection stopped working because access was revoked or expired, and only a person can connect it again. They hear
 * it in the bell and by email (lib/notify.js), at most once a day per connection. Called where the connection is marked
 * so; one that was marked already is not news. Never throws.
 *
 *   connectionLost(conn, { kind, label })   someone's own mailbox (mailbox.js) or calendar (calendarSync.js): that person
 *   pageLost(pageId)                        a Facebook Page (leads, Messenger, Instagram): the workspace's admins (agency
 *                                           owners when it has none) and whoever connected it
 */
const notify = require("./notify");
const { canSeeWorkspace } = require("./notifyEmail");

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

async function pageLost(pageId) {
  try {
    const { db } = require("./admin");
    const snap = await db.collection("MetaConnection").doc(String(pageId)).get();
    const conn = snap.exists ? snap.data() : null;
    if (!conn?.sub_account_id || conn.status === "needs_reconnect" || conn.leads_error) return 0;
    const subSnap = await db.collection("SubAccount").doc(conn.sub_account_id).get();
    const sub = subSnap.exists ? subSnap.data() : null;
    if (!sub) return 0;
    const people = await notify.subAccountManagers(conn.sub_account_id, sub);
    const by = conn.connected_by ? await notify.loadUser(conn.connected_by) : null;
    if (by && canSeeWorkspace(by, conn.sub_account_id, sub)) people.push(by);
    const written = await notify.notifyMany(people, {
      type: "connection_lost",
      title: `Reconnect your Facebook Page: ${conn.page_name || pageId}`,
      body: "Facebook no longer gives access, so new leads and messages from this Page don't arrive until it is connected again.",
      link: `/account/${conn.sub_account_id}/settings-account?tab=integrations`,
      sub_account_id: conn.sub_account_id, sub_account_name: sub.name || "", agency_id: sub.agency_id || null, record_id: String(pageId),
    }, `connection_lost_page_${pageId}_${new Date().toISOString().slice(0, 10)}`);
    return written.length;
  } catch (err) {
    console.warn("[connectionLost] Page not announced:", err?.message);
    return 0;
  }
}

module.exports = { connectionLost, pageLost };
