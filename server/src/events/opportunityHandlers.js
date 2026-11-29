/**
 * Outbox handlers for opportunities (what Firestore triggers did for Deal, functions/src/automation/opportunityJobs.js
 * and wave/audit.js):
 *   deal_audit         deal.created / updated / deleted, pipeline.* -> audit_log
 *   deal_contact_sync  a contact's name / email / phone / company change -> the copies on its deals; contact deleted /
 *                      restored -> contact_deleted (syncContactToDeals)
 *   deal_rollup        a deal's value / status / stage / pipeline / contact change -> the contact's
 *                      opportunity_value (open deals), opportunity_stage and pipeline (newest open deal), kept in
 *                      contacts.extra (syncDealToContact). Written with the outbox suppressed, like the Firebase sync that
 *                      never touched watched fields: it must not look like a contact edit to workflows.
 *   deal_activity      a person's stage move / status change / new deal / board undo -> the opportunity's timeline
 *                      entry (Activity type "opportunity", deal_id), which the Firebase browser wrote itself
 *                      (lib/dealActivityModel.js); ids opp_<event>_<n>, so a retried event writes it once.
 * The workflow engine (branch `workflows`) consumes deal.stage_changed / status_changed / assigned itself.
 */
import { dealActivityEntries } from "../lib/dealActivityModel.js";

const ACTIONS = { created: "create", updated: "update", deleted: "delete" };

export const dealAuditHandler = {
  name: "deal_audit",
  topics: ["deal.created", "deal.updated", "deal.deleted", "pipeline.*"],
  async handle(ev, tx) {
    await tx.query(
      `INSERT INTO audit_log (event_id, sub_account_id, entity_type, entity_id, action, changed, actor, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (event_id) DO NOTHING`,
      [ev.id, ev.sub_account_id, ev.entity_type, ev.entity_id, ACTIONS[ev.topic.split(".")[1]] || ev.topic, ev.changed, ev.actor, ev.created_at],
    );
  },
};

const CONTACT_COPY_FIELDS = ["first_name", "last_name", "email", "phone", "company_name"];

export const dealContactSyncHandler = {
  name: "deal_contact_sync",
  topics: ["contact.updated", "contact.deleted", "contact.restored"],
  async handle(ev, tx) {
    const a = ev.after || {};
    if (ev.topic === "contact.updated" && !(ev.changed || []).some((k) => CONTACT_COPY_FIELDS.includes(k))) return;
    const { rows } = await tx.query("SELECT first_name, last_name, email, phone, company_name, deleted_at FROM contacts WHERE sub_account_id = $1 AND id = $2", [ev.sub_account_id, ev.entity_id]);
    const c = rows[0] || a;
    const name = [c.first_name, c.last_name].filter(Boolean).join(" ").trim() || c.email || c.phone || null;
    await tx.query(
      `UPDATE deals SET contact_name = $3, contact_email = $4, contact_phone = $5, contact_company = $6, contact_deleted = $7
        WHERE sub_account_id = $1 AND contact_id = $2
          AND (contact_name, contact_email, contact_phone, contact_company, contact_deleted) IS DISTINCT FROM ($3, $4, $5, $6, $7)`,
      [ev.sub_account_id, ev.entity_id, name, c.email || null, c.phone || null, c.company_name || null, Boolean(c.deleted_at)],
    );
  },
};

const ROLLUP_FIELDS = ["value", "status", "stage", "stage_id", "pipeline_id", "contact_id"];

export async function recomputeContactRollup(tx, accountId, contactId) {
  const { rows } = await tx.query(
    `SELECT coalesce(round(sum(d.value) FILTER (WHERE d.status = 'open'), 2), 0)::float8 AS open_value,
            (SELECT jsonb_build_object('stage', n.stage, 'pipeline', p.name) FROM deals n LEFT JOIN pipelines p ON p.id = n.pipeline_id
              WHERE n.sub_account_id = $1 AND n.contact_id = $2 AND n.status = 'open' ORDER BY n.created_at DESC, n.id DESC LIMIT 1) AS newest
       FROM deals d WHERE d.sub_account_id = $1 AND d.contact_id = $2`,
    [accountId, contactId],
  );
  const r = rows[0] || {};
  const patch = { opportunity_value: Number(r.open_value) || 0, opportunity_stage: r.newest?.stage ?? null, pipeline: r.newest?.pipeline ?? null };
  await tx.query("SELECT set_config('crm.suppress_outbox', 'on', true)");
  try {
    await tx.query(
      "UPDATE contacts SET extra = extra || $3::jsonb WHERE sub_account_id = $1 AND id = $2 AND (extra -> 'opportunity_value', extra -> 'opportunity_stage', extra -> 'pipeline') IS DISTINCT FROM ($3::jsonb -> 'opportunity_value', $3::jsonb -> 'opportunity_stage', $3::jsonb -> 'pipeline')",
      [accountId, contactId, JSON.stringify(patch)],
    );
  } finally {
    await tx.query("SELECT set_config('crm.suppress_outbox', 'off', true)");
  }
}

export const dealRollupHandler = {
  name: "deal_rollup",
  topics: ["deal.created", "deal.updated", "deal.deleted"],
  async handle(ev, tx) {
    if (ev.topic === "deal.updated" && !(ev.changed || []).some((k) => ROLLUP_FIELDS.includes(k))) return;
    const ids = new Set([ev.before?.contact_id, ev.after?.contact_id].filter(Boolean));
    for (const id of ids) await recomputeContactRollup(tx, ev.sub_account_id, id);
  },
};

const ACTIVITY_FIELDS = ["stage_id", "pipeline_id", "status"];

export const dealActivityHandler = {
  name: "deal_activity",
  topics: ["deal.created", "deal.updated"],
  async handle(ev, tx) {
    const a = ev.actor || {};
    if (a.type !== "user" || !a.id || a.source === "bulk") return;
    if (ev.topic === "deal.updated" && !(ev.changed || []).some((k) => ACTIVITY_FIELDS.includes(k))) return;
    const after = ev.after;
    const before = ev.topic === "deal.created" ? null : ev.before;
    if (!after) return;
    let names = null;
    const pipelineName = (id) => names?.get(id) || null;
    if (before && (before.pipeline_id || null) !== (after.pipeline_id || null) && after.pipeline_id) {
      const { rows } = await tx.query("SELECT id, name FROM pipelines WHERE sub_account_id = $1 AND id = $2", [ev.sub_account_id, after.pipeline_id]);
      names = new Map(rows.map((r) => [r.id, r.name]));
    }
    const entries = dealActivityEntries(before, after, { undo: a.undo === true, pipelineName });
    if (!entries.length) return;
    const { rows: who } = await tx.query("SELECT email::text AS email FROM users WHERE id = $1", [a.id]);
    for (const [i, e] of entries.entries()) {
      const data = {
        ...(e.extra || {}), deal_id: ev.entity_id, pipeline_id: (e.extra && "pipeline_id" in e.extra) ? e.extra.pipeline_id : after.pipeline_id || null,
        contact_name: after.contact_name || "", owner_email: who[0]?.email || null, owner_uid: a.id,
      };
      await tx.query(
        `INSERT INTO activities (id, sub_account_id, agency_id, contact_id, type, status, title, body, sender_id, data, created_at, updated_at)
         VALUES ($1, $2, $3, $4, 'opportunity', 'completed', $5, $6, $7, $8, $9, $9) ON CONFLICT (id) DO NOTHING`,
        [`opp_${ev.id}_${i}`, ev.sub_account_id, after.agency_id || null, after.contact_id || null, e.title.slice(0, 500), e.description, a.id, JSON.stringify(data), ev.created_at],
      );
    }
  },
};

export const opportunityEventHandlers = [dealAuditHandler, dealContactSyncHandler, dealRollupHandler, dealActivityHandler];
