/**
 * The `billing` step of the loader (load.mjs): billing and payments collections of the Firestore export -> PostgreSQL
 * (server/src/billing/importDocs.js does the per-document mapping). Idempotent like the other steps; runs in the
 * loader's session (crm.suppress_outbox = on), so imported invoices / payments start no workflows.
 * With --sub-account <id>, platform documents (BillingConfig, TaxDocCounter, BillingWebhookEvent) are skipped and only
 * documents of that sub-account (and its billing account sub_<id>) are loaded.
 */
import { BILLING_COLLECTIONS, importBillingDoc, subAccountOf, usageRowsFrom, writeUsageRows } from "../../../server/src/billing/importDocs.js";

const PLATFORM_DOCS = new Set(["BillingConfig", "TaxDocCounter", "BillingWebhookEvent", "UsageEvent", "BillingUsage", "BillingEvent", "BillingNotice", "WalletTransaction", "BillingInvoice"]);

export async function loadBilling({ dir, client, readCollection, usable, report, log = () => {}, onlySub = null, cleanValue, ctx, allowPartial = false }) {
  const out = {};
  for (const key of BILLING_COLLECTIONS) {
    const u = usable(key);
    if (u !== "ok") { report.collections[key] = { note: u === "missing" ? "not in the export" : "export not finished (not loaded)" }; continue; }
    if (onlySub && PLATFORM_DOCS.has(key) && !["UsageEvent", "WalletTransaction", "BillingInvoice"].includes(key)) { report.collections[key] = { note: "platform documents (not loaded with --sub-account)" }; continue; }
    const st = (report.collections[key] = { read: 0, accepted: 0, rejected: {}, skipped: {} });
    const usageDocs = [];
    for await (const r of readCollection(dir, key, { allowPartial })) {
      st.read++;
      if (r._bad || !r.id || !r.data) { st.rejected[r._bad || "no id / data"] = (st.rejected[r._bad || "no id / data"] || 0) + 1; continue; }
      const d = cleanValue(r.data, ctx);
      const sub = subAccountOf(key, r.id, d);
      if (onlySub && sub !== onlySub && !(key === "BillingInvoice" && d.account_key === `sub_${onlySub}`) && !(key === "WalletTransaction" && d.account_key === `sub_${onlySub}`)) { st.skipped["other sub-account"] = (st.skipped["other sub-account"] || 0) + 1; continue; }
      if (key === "BillingUsage") { usageDocs.push({ id: r.id, data: d }); st.accepted++; continue; }
      if (!client) { st.accepted++; continue; }
      const res = await importBillingDoc(client, key, r.id, d);
      if (res === "ok") st.accepted++;
      else st.rejected[res] = (st.rejected[res] || 0) + 1;
    }
    if (key === "BillingUsage" && client) st.rows = await writeUsageRows(client, usageRowsFrom(usageDocs));
    out[key] = st.accepted;
    log(`${key}: read ${st.read}, loaded ${st.accepted}${Object.keys(st.rejected).length ? `, rejected ${JSON.stringify(st.rejected)}` : ""}`);
  }
  if (client) await client.query("ANALYZE billing_accounts; ANALYZE pay_invoices; ANALYZE pay_transactions");
  return out;
}
