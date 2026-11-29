/**
 * Memberships > Import Members as a server job (port of functions/src/growth/memberImport.js on the VPS job runner,
 * src/jobs/runner.js). The browser starts it (POST /accounts/:a/jobs/members-imports), sends the rows through the
 * generic job routes (POST .../jobs/:id/rows, .../commit) and follows it in Bulk Actions.
 * Each chunk runs in ONE transaction (grants, contacts, welcome-email queue marks, workflow events, the job's cursor
 * and counters), so a crash or a retried chunk never grants or e-mails twice. Rows: { _row, email, name }.
 */
import { grantAccess } from "./repo.js";
import * as M from "./model.js";

export const MEMBER_IMPORT_REASONS = {
  invalid_email: "Not a valid email address",
  duplicate: "Duplicate row in the file",
  already_has_access: "Already has this offer",
  plan: "Memberships are not included in the plan",
};

async function importMembers(tx, job, rows, { seqs = [] } = {}) {
  const counts = { processed: rows.length, succeeded: 0, granted: 0, skipped: 0, failed: 0 };
  const problems = [];
  const { rows: [offer] } = await tx.query("SELECT * FROM offers WHERE id = $1 AND sub_account_id = $2", [job.params.offer_id, job.sub_account_id]);
  const { rows: [sub] } = await tx.query("SELECT id, agency_id, name FROM sub_accounts WHERE id = $1", [job.sub_account_id]);
  if (!offer || !sub) {
    counts.failed = rows.length;
    for (const r of rows.slice(0, 20)) problems.push({ row: r?._row, label: String(r?.email || "").slice(0, 120), reason: "The offer no longer exists.", outcome: "failed" });
    return { counts, problems };
  }
  // Duplicates across the whole file: an earlier row of this job already granted this address.
  const seen = new Set();
  for (const [i, r] of rows.entries()) {
    const raw = String(r?.email ?? "").slice(0, 300);
    const email = M.normalizeEmail(raw);
    const label = raw.slice(0, 120);
    if (!M.validEmail(email)) { counts.skipped++; problems.push({ row: r?._row, label, reason: MEMBER_IMPORT_REASONS.invalid_email, outcome: "skipped" }); continue; }
    if (seen.has(email)) { counts.skipped++; problems.push({ row: r?._row, label, reason: MEMBER_IMPORT_REASONS.duplicate, outcome: "skipped" }); continue; }
    seen.add(email);
    await tx.query("SAVEPOINT member_row");
    try {
      const res = await grantAccess(tx, {
        subAccount: sub, offer, email, name: String(r?.name ?? ""), source: "import", grantedBy: job.created_by_uid || null, sendWelcome: job.params.send_welcome === true,
        planChecked: i > 0, bulkAction: { id: job.id, chunk: seqs[0] ?? "" }, actorUid: job.created_by_uid || null,
      });
      await tx.query("RELEASE SAVEPOINT member_row");
      if (res.skipped) { counts.skipped++; problems.push({ row: r?._row, label, reason: MEMBER_IMPORT_REASONS.plan, outcome: "skipped" }); }
      else if (!res.newGrant) { counts.skipped++; problems.push({ row: r?._row, label, reason: MEMBER_IMPORT_REASONS.already_has_access, outcome: "skipped" }); }
      else { counts.granted++; counts.succeeded++; }
    } catch (err) {
      await tx.query("ROLLBACK TO SAVEPOINT member_row");
      counts.failed++;
      problems.push({ row: r?._row, label, reason: String(err?.message || "failed").slice(0, 200), outcome: "failed" });
    }
  }
  return { counts, problems };
}

export const MEMBERSHIP_JOB_HANDLERS = {
  members_import: { run: importMembers, chunk: 100 },
};
