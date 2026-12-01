/**
 * Contact scoring on the VPS (Settings > Manage Scoring): the port of functions/src/wave/agency.js agencyContactScore
 * (Contact trigger) and recomputeContactScores. The rules themselves (functions/src/agency/scoring.js) are vendored
 * unchanged as ./vendor/scoring.cjs, so a score is computed exactly as on Firebase.
 *
 *   scoreHandler()             outbox handler (worker): contact.created / contact.updated / contact.restored -> the
 *                              contact's score from SubAccount.scoring_rules (cached 60 s per sub-account, like the
 *                              Firebase rulesCache). Writes only when the score changed; the write is tagged with the
 *                              actor source "scoring" and its own follow-up event is skipped, so it can never loop.
 *   RESCORE_JOB_HANDLERS       job type contacts_rescore (src/jobs/runner.js): 1,000 contacts per chunk, each chunk one
 *                              transaction (keyset over the job's items: never the whole sub-account in memory, safe
 *                              for FranNest's ~79k contacts). Rules are the snapshot taken when the job started. No
 *                              outbox events for these writes (like an import: a recompute is not a contact change
 *                              that should start workflows), the job's own progress events still go out.
 *   scoringRoutes(api)         POST /v1/accounts/:a/contacts/scores/recompute   sub-account admins, 3 per minute
 *                              -> { queued, job, total } (the Bulk Actions tray shows its progress)
 *
 * Where the score lives: contacts.extra.score and contacts.extra.lead_score (+ score_updated_at), exactly the fields
 * the Firestore Contact document had. The write does not bump `version` / `updated_at`: a score is derived data and
 * must not turn somebody's next save into a 409 conflict.
 */
import { createRequire } from "node:module";
import { withTx } from "../db/tx.js";
import { contactDoc } from "../lib/contactModel.js";
import { getSubAccountDoc } from "../repo/tenancy.js";
import { createJob, jobDoc, RUNNING } from "../repo/jobs.js";
import { hit } from "../lib/rateLimit.js";
import { writeAudit } from "../admin/audit.js";

const require = createRequire(import.meta.url);
export const scoring = require("./vendor/scoring.cjs");

export const RESCORE_JOB = "contacts_rescore";
export const SCORING_ACTOR = Object.freeze({ type: "system", id: "scoring", name: "Contact scoring", source: "scoring" });
const RULES_CACHE_MS = 60 * 1000;

/** SubAccount.scoring_rules (at most MAX_RULES, the vendored computeContactScore reads no more). */
export async function scoringRules(db, accountId) {
  const sub = await getSubAccountDoc(db, accountId);
  return Array.isArray(sub?.scoring_rules) ? sub.scoring_rules.slice(0, scoring.MAX_RULES) : [];
}

/** [{ id, score }] -> contacts.extra { score, lead_score, score_updated_at }. -> rows written */
export async function writeScores(db, accountId, patches, nowIso = new Date().toISOString()) {
  if (!patches.length) return 0;
  const r = await db.query(
    `UPDATE contacts c SET extra = c.extra || jsonb_build_object('score', x.score, 'lead_score', x.score, 'score_updated_at', $3::text)
       FROM jsonb_to_recordset($2::jsonb) AS x(id text, score numeric)
      WHERE c.sub_account_id = $1 AND c.id = x.id`,
    [accountId, JSON.stringify(patches), nowIso],
  );
  return r.rowCount;
}

/** Outbox handler: the Firestore Contact/{id} trigger agencyContactScore. */
export function scoreHandler({ ttlMs = RULES_CACHE_MS, now = () => Date.now() } = {}) {
  const cache = new Map();
  async function rulesFor(db, accountId) {
    const c = cache.get(accountId);
    if (c && now() - c.at < ttlMs) return c.rules;
    const rules = await scoringRules(db, accountId);
    cache.set(accountId, { at: now(), rules });
    if (cache.size > 5000) cache.delete(cache.keys().next().value);
    return rules;
  }
  return {
    name: "contact_score",
    topics: ["contact.created", "contact.updated", "contact.restored"],
    clear: () => cache.clear(),
    async handle(ev, tx) {
      if (ev.actor?.source === SCORING_ACTOR.source) return; // the event of our own score write
      const rules = await rulesFor(tx, ev.sub_account_id);
      if (!rules.length) return; // no rules: the trigger leaves scores alone (scoreUpdate would return null too)
      const { rows } = await tx.query("SELECT * FROM contacts WHERE sub_account_id = $1 AND id = $2 AND deleted_at IS NULL", [ev.sub_account_id, ev.entity_id]);
      if (!rows[0]) return;
      const patch = scoring.scoreUpdate(contactDoc(rows[0]), rules);
      if (!patch) return;
      const { rows: prev } = await tx.query("SELECT current_setting('crm.actor', true) AS a");
      await tx.query("SELECT set_config('crm.actor', $1, true)", [JSON.stringify(SCORING_ACTOR)]);
      try {
        await writeScores(tx, ev.sub_account_id, [{ id: rows[0].id, score: patch.score }]);
      } finally {
        await tx.query("SELECT set_config('crm.actor', $1, true)", [prev[0]?.a || ""]);
      }
    },
  };
}

/** One chunk of a recompute: the contacts of `ids` that still exist, scored with the job's rules snapshot. */
async function rescoreChunk(tx, job, ids) {
  const rules = Array.isArray(job.params?.rules) ? job.params.rules : [];
  const { rows } = await tx.query("SELECT * FROM contacts WHERE sub_account_id = $1 AND id = ANY ($2::text[]) AND deleted_at IS NULL", [job.sub_account_id, ids]);
  const patches = [];
  for (const row of rows) {
    const patch = scoring.scoreUpdate(contactDoc(row), rules, { clearWhenNoRules: true });
    if (patch) patches.push({ id: row.id, score: patch.score });
  }
  // Like an import: no outbox events for 79k derived-field writes (workflows, audit, SSE). Reset before the runner
  // updates the job row, whose progress events must still go out.
  await tx.query("SELECT set_config('crm.suppress_outbox', 'on', true)");
  try {
    await writeScores(tx, job.sub_account_id, patches);
  } finally {
    await tx.query("SELECT set_config('crm.suppress_outbox', '', true)");
  }
  return { counts: { processed: ids.length, succeeded: rows.length, skipped: ids.length - rows.length, updated: patches.length }, problems: [] };
}

export const RESCORE_JOB_HANDLERS = {
  [RESCORE_JOB]: {
    chunk: 1000,
    run: rescoreChunk,
    async finish(tx, job) {
      const s = job.stats || {};
      const by = job.created_by || {};
      await writeAudit(tx, {
        agencyId: job.agency_id, subAccountId: job.sub_account_id, actor: { uid: job.created_by_uid || null, profile: { full_name: by.name || null, email: by.email || null } },
        action: "settings.scores_recomputed", targetType: "subaccount", targetId: job.sub_account_id,
        summary: `Recomputed contact scores (${Number(s.updated) || 0} of ${Number(s.succeeded) || 0} changed)`,
      });
    },
  },
};

/** POST /v1/accounts/:a/contacts/scores/recompute (recomputeContactScores). */
export function scoringRoutes(api, { pool, guard, HttpError }) {
  api.post("/accounts/:accountId/contacts/scores/recompute", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "view", admin: true });
    const { rows: running } = await pool.query(
      "SELECT * FROM jobs WHERE sub_account_id = $1 AND type = $2 AND status = ANY ($3::text[]) ORDER BY created_at DESC LIMIT 1",
      [ctx.accountId, RESCORE_JOB, RUNNING],
    );
    if (running[0]) return { queued: true, already_running: true, job: jobDoc(running[0]), total: running[0].total };
    if (!(await hit(pool, "score_recompute", ctx.accountId, 3)).ok) throw new HttpError(429, "resource-exhausted", "Too many recomputes. Try again in a minute.");
    const rules = await scoringRules(pool, ctx.accountId);
    const p = ctx.profile || {};
    const row = await withTx(pool, ctx.actor, (db) => createJob(db, {
      accountId: ctx.accountId, agencyId: ctx.subAccount?.agency_id || null, type: RESCORE_JOB, title: "Recompute contact scores",
      params: { rules, rule_count: rules.length },
      createdBy: { uid: ctx.uid, name: p.full_name || p.display_name || ctx.token?.email || "", email: p.email || ctx.token?.email || "" },
      items: { sql: "SELECT c.id FROM contacts c WHERE c.sub_account_id = $1 AND c.deleted_at IS NULL", values: [ctx.accountId] },
    }));
    return { queued: true, job: jobDoc(row), total: row.total };
  });
}
