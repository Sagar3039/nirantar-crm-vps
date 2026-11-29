/**
 * VPS stand-in for functions/src/lib/connectionLost.js pageLost(pageId): the sub-account's admins and whoever connected
 * the Page hear (bell) that a Facebook Page needs to be reconnected, at most once a day per Page. Never throws.
 */
"use strict";
const notify = require("./notify.cjs");

async function pageLost(pageId) {
  try {
    const { db } = require("./admin.cjs");
    const snap = await db.collection("MetaConnection").doc(String(pageId)).get();
    const conn = snap.exists ? snap.data() : null;
    if (!conn?.sub_account_id || conn.status === "needs_reconnect" || conn.leads_error) return 0;
    const subSnap = await db.collection("SubAccount").doc(conn.sub_account_id).get();
    const sub = subSnap.exists ? subSnap.data() : null;
    if (!sub) return 0;
    const people = await notify.subAccountAdmins(conn.sub_account_id);
    if (conn.connected_by) people.push(conn.connected_by);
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

const connectionLost = async () => false; // mailbox / calendar connections: their own VPS modules

module.exports = { connectionLost, pageLost };
