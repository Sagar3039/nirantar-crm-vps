/**
 * "Merge contacts" on PostgreSQL (functions/src/wave/crmModel.js runMergeContacts): the kept contact gets the merged
 * fields (src/lib/mergeModel.js), the duplicates' notes / activities move to it, a "Merged N duplicate contacts" note
 * is added, and the duplicates are removed. They are soft-deleted with deleted_via = 'merge' and extra.merged_into
 * (left out of the Recycle Bin, purged with it after 30 days) rather than hard-deleted: records that still live in
 * Firestore (deals, appointments, conversations) point at their ids until those modules move to PostgreSQL, and
 * `merged_into` is what re-points them then.
 */
import { InputError, parseContactInput, contactDoc, CONTACT_SERVER_KEYS } from "../lib/contactModel.js";
import { buildMergedContact, MAX_MERGE_DUPLICATES } from "../lib/mergeModel.js";
import { newId } from "../lib/ids.js";
import { updateContact } from "./contacts.js";

export class MergeError extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

/**
 * Everything else that points at a duplicate moves to the kept contact (HighLevel's merge carries conversations,
 * notes, tasks, opportunities, appointments, payments and documents over). -> counts per kind.
 */
async function moveRelated(tx, accountId, primaryId, dupIds, saved) {
  const n = async (sql, values = [accountId, primaryId, dupIds]) => (await tx.query(sql, values)).rowCount;
  const name = `${saved?.first_name || ""} ${saved?.last_name || ""}`.trim() || saved?.email || saved?.phone || null;
  const out = {};
  // Opportunities: the primary contact of a deal, and the deal's other contacts (once per deal).
  out.deals = await n(
    `UPDATE deals SET contact_id = $2, contact_name = coalesce($4, contact_name), contact_email = coalesce($5, contact_email), contact_phone = coalesce($6, contact_phone),
            contact_deleted = false, updated_at = now()
      WHERE sub_account_id = $1 AND contact_id = ANY ($3::text[])`,
    [accountId, primaryId, dupIds, name, saved?.email || null, saved?.phone || null],
  );
  out.deal_contacts = await n(
    `UPDATE deal_contacts dc SET contact_id = $2 WHERE dc.sub_account_id = $1 AND dc.contact_id = ANY ($3::text[])
        AND NOT EXISTS (SELECT 1 FROM deal_contacts x WHERE x.deal_id = dc.deal_id AND x.contact_id = $2)`,
  );
  await n("DELETE FROM deal_contacts WHERE sub_account_id = $1 AND contact_id = ANY ($3::text[]) AND $2::text IS NOT NULL");
  out.appointments = await n("UPDATE appointments SET contact_id = $2, updated_at = now() WHERE sub_account_id = $1 AND contact_id = ANY ($3::text[])");
  // Tasks and the contact's uploaded files (account records with a contact_id).
  out.records = await n(
    `UPDATE account_records SET doc = jsonb_set(doc, '{contact_id}', to_jsonb($2::text)), updated_at = now()
      WHERE sub_account_id = $1 AND collection IN ('Task', 'ContactFile') AND doc ->> 'contact_id' = ANY ($3::text[])`,
  );
  // Contracts / e-signature documents that name the contact.
  out.documents = await n(
    `UPDATE app_documents SET doc = jsonb_set(doc, '{contact_id}', to_jsonb($2::text)), updated_at = now()
      WHERE sub_account_id = $1 AND doc ->> 'contact_id' = ANY ($3::text[])`,
  );
  out.scheduled_messages = await n("UPDATE scheduled_messages SET contact_id = $2 WHERE sub_account_id = $1 AND contact_id = ANY ($3::text[]) AND status = 'scheduled'");
  out.invoices = await n("UPDATE pay_invoices SET contact_id = $2 WHERE sub_account_id = $1 AND contact_id = ANY ($3::text[])");
  out.payments = await n("UPDATE pay_transactions SET contact_id = $2 WHERE sub_account_id = $1 AND contact_id = ANY ($3::text[])");
  out.form_submissions = await n("UPDATE form_submissions SET contact_id = $2 WHERE sub_account_id = $1 AND contact_id = ANY ($3::text[])");
  // Read / star state of the duplicates' conversations: their threads are now the kept contact's.
  await n("DELETE FROM conversation_states WHERE sub_account_id = $1 AND contact_id = ANY ($3::text[]) AND $2::text IS NOT NULL");
  return out;
}

/** -> { primaryId, mergedCount, moved, skipped, contact, merged } (the shape the mergeContacts callable answers) */
export async function mergeContacts(tx, { accountId, primaryId, duplicateIds, fieldChoices = {}, actorUid, onlyAssignedUid = null }) {
  const dupIds = [...new Set((Array.isArray(duplicateIds) ? duplicateIds : []).map(String).filter(Boolean))].filter((id) => id !== primaryId);
  if (!primaryId) throw new InputError("primaryId is required.");
  if (!dupIds.length) throw new InputError("Pick at least one duplicate to merge.");
  if (dupIds.length > MAX_MERGE_DUPLICATES) throw new InputError(`You can merge at most ${MAX_MERGE_DUPLICATES} duplicates at once.`);
  const ids = [primaryId, ...dupIds];
  const { rows } = await tx.query(
    "SELECT * FROM contacts WHERE sub_account_id = $1 AND id = ANY ($2::text[]) AND deleted_at IS NULL ORDER BY id FOR UPDATE",
    [accountId, ids],
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  if (ids.some((id) => !byId.has(id)) || (onlyAssignedUid && rows.some((r) => r.assigned_to !== onlyAssignedUid))) {
    throw new MergeError(404, "not-found", "One of the contacts no longer exists. Refresh and try again.");
  }
  const primary = contactDoc(byId.get(primaryId));
  const duplicates = dupIds.map((id) => contactDoc(byId.get(id)));
  const merged = buildMergedContact(primary, duplicates, fieldChoices || {});
  const now = new Date().toISOString();
  const body = {};
  for (const [k, v] of Object.entries({ ...merged, last_merged_at: now })) if (!CONTACT_SERVER_KEYS.has(k) && v !== undefined) body[k] = v;
  const saved = await updateContact(tx, { accountId, id: primaryId, actorUid, input: parseContactInput(body) });

  // Messages, calls, notes and timeline entries: the conversation rows follow by themselves (activities trigger).
  const moved = await tx.query(
    "UPDATE activities SET contact_id = $2, updated_at = now() WHERE sub_account_id = $1 AND contact_id = ANY ($3::text[])",
    [accountId, primaryId, dupIds],
  );
  const also = await moveRelated(tx, accountId, primaryId, dupIds, saved);
  await tx.query(
    `UPDATE contacts SET deleted_at = now(), deleted_by = $3, deleted_via = 'merge', updated_at = now(), version = version + 1,
            extra = extra || jsonb_build_object('merged_into', $4::text)
      WHERE sub_account_id = $1 AND id = ANY ($2::text[])`,
    [accountId, dupIds, actorUid, primaryId],
  );
  const label = (d) => `${d.first_name || ""} ${d.last_name || ""}`.trim() || d.email || d.phone || d.id;
  await tx.query(
    `INSERT INTO activities (id, sub_account_id, contact_id, type, direction, status, title, body, data, sender_id)
     VALUES ($1, $2, $3, 'note', 'internal', 'completed', $4, $5, $6, $7)`,
    [newId(), accountId, primaryId, `Merged ${dupIds.length} duplicate contact${dupIds.length === 1 ? "" : "s"}`, duplicates.map(label).join(", "), { merged_ids: dupIds, system: true }, actorUid],
  );
  return {
    primaryId,
    mergedCount: dupIds.length,
    moved: { contact_activities: moved.rowCount, ...also },
    skipped: 0,
    contact: contactDoc(saved),
    merged: duplicates.map((d) => ({ id: d.id, first_name: d.first_name || "", last_name: d.last_name || "", email: d.email || "", phone: d.phone || "" })),
  };
}
