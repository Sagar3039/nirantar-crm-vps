#!/usr/bin/env node
/**
 * Brings AuditLog entries written before the GHL-style audit log (functions/src/audit) up to the new shape, so the
 * Module / Action / Select users / Document ID filters find them and the retention TTL deletes them in time:
 *   module, action_label, document_id (from target_id), actor { ... } + actor_key / actor_type (from actor_uid /
 *   actor_email), expires_at (created_at + the retention, audit/model.retentionDays).
 * NOT a deployed function. Run once after the release is deployed; safe to re-run (entries that already have
 * `module` are skipped). Dry run unless --apply.
 *
 *   cd functions
 *   gcloud auth application-default login
 *   GOOGLE_CLOUD_PROJECT=nirantarcrm node scripts/backfillAuditLog.js            # dry run
 *   GOOGLE_CLOUD_PROJECT=nirantarcrm node scripts/backfillAuditLog.js --apply    # write
 *   options: --page=<n> (documents per read, default 400)
 */
const model = require("../src/audit/model");

/** The fields an older entry is missing, or null when it is already in the new shape. */
function upgradeFields(d) {
  if (!d || d.module) return null;
  const action = String(d.action || "");
  const actor = d.actor_uid
    ? model.normalizeActor({ type: "user", id: d.actor_uid, name: d.actor_email ? String(d.actor_email).split("@")[0] : "Team member", email: d.actor_email || null, source: "web" })
    : model.systemActor();
  const created = Date.parse(d.created_at || "");
  return {
    module: model.moduleForAction(action),
    action_label: model.actionLabel(action),
    document_id: d.document_id || d.target_id || null,
    actor,
    actor_key: model.actorKey(actor),
    actor_type: actor.type,
    ...(Number.isFinite(created) ? { expires_at: model.expiresAt(created) } : {}),
  };
}

async function run(db, { apply = false, pageSize = 400, log = console.log } = {}) {
  const { FieldPath } = require("firebase-admin/firestore");
  let last = null;
  let scanned = 0;
  let changed = 0;
  for (;;) {
    let q = db.collection("AuditLog").orderBy(FieldPath.documentId()).limit(pageSize);
    if (last) q = q.startAfter(last);
    const snap = await q.get();
    const batch = db.batch();
    let inBatch = 0;
    for (const d of snap.docs) {
      scanned += 1;
      const patch = upgradeFields(d.data());
      if (!patch) continue;
      changed += 1;
      if (apply) { batch.update(d.ref, patch); inBatch += 1; }
    }
    if (inBatch) await batch.commit();
    if (snap.docs.length < pageSize) break;
    last = snap.docs[snap.docs.length - 1];
  }
  log(apply ? `Done: ${changed} of ${scanned} entries updated.` : `Dry run: ${changed} of ${scanned} entries would be updated.`);
  return { scanned, changed };
}

if (require.main === module) {
  const args = Object.fromEntries(process.argv.slice(2).map((a) => { const [k, ...v] = a.replace(/^--/, "").split("="); return [k, v.length ? v.join("=") : true]; }));
  const { db } = require("../src/lib/admin");
  run(db, { apply: args.apply === true, pageSize: Math.max(50, Math.min(500, Number(args.page) || 400)) })
    .then(() => process.exit(0), (err) => { console.error(err); process.exit(1); });
}

module.exports = { upgradeFields, run };
