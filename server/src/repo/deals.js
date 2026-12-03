/**
 * Pipelines and deals in PostgreSQL (migrations/301_opportunities.sql). Every query is scoped by sub_account_id first.
 * Deal writes go through insertDeal / updateDeal so dealWriteFields (stage id + name together, last_stage_change,
 * won_at / lost_at, lost fields cleared) applies on every path: the API, jobs, imports, lead ads, the public API.
 * The outbox trigger turns each write into deal.created / updated / stage_changed / status_changed / assigned / deleted.
 *
 * "Only assigned data" (DECISIONS.md #1): `restrictUid` limits reads and writes to deals the person owns or follows
 * (firestore.rules canSeeDeal).
 */
import { decodeCursor, encodeCursor } from "../lib/cursor.js";
import { newId } from "../lib/ids.js";
import { InputError } from "../lib/contactModel.js";
import { tagKey } from "../lib/tags.js";
import { dealWriteFields, defaultPipelineDocs, normalizeStages } from "../lib/dealModel.js";

export const MAX_PAGE = 200;

function params() {
  const values = [];
  return { values, add: (v) => { values.push(v); return `$${values.length}`; } };
}
const likeEscape = (s) => s.replace(/[\\%_]/g, (m) => `\\${m}`);
const iso = (v) => (v instanceof Date ? v.toISOString() : v);

/* ---- pipelines ------------------------------------------------------------------------------------------------ */

export async function listPipelines(db, accountId) {
  const { rows } = await db.query("SELECT * FROM pipelines WHERE sub_account_id = $1 ORDER BY is_default DESC, created_at, name, id LIMIT 500", [accountId]);
  return rows;
}

export async function getPipeline(db, accountId, id, { forUpdate = false } = {}) {
  if (!id) return null;
  const { rows } = await db.query(`SELECT * FROM pipelines WHERE sub_account_id = $1 AND id = $2${forUpdate ? " FOR UPDATE" : ""}`, [accountId, id]);
  return rows[0] || null;
}

export async function defaultPipeline(db, accountId) {
  const { rows } = await db.query("SELECT * FROM pipelines WHERE sub_account_id = $1 ORDER BY is_default DESC, created_at, name, id LIMIT 1", [accountId]);
  return rows[0] || null;
}

/** The three default pipelines when the sub-account has none (race-safe: advisory lock + fixed ids). -> created rows */
export async function ensureDefaultPipelines(db, accountId, agencyId = null) {
  await db.query("SELECT pg_advisory_xact_lock(hashtext('pipelines:' || $1))", [accountId]);
  const { rows: any } = await db.query("SELECT 1 FROM pipelines WHERE sub_account_id = $1 LIMIT 1", [accountId]);
  if (any.length) return [];
  const out = [];
  for (const p of defaultPipelineDocs(accountId)) {
    const { rows } = await db.query(
      `INSERT INTO pipelines (id, sub_account_id, agency_id, name, is_default, stages, created_via) VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (id) DO NOTHING RETURNING *`,
      [p.id, accountId, agencyId, p.name, p.is_default, JSON.stringify(p.stages), p.created_via],
    );
    if (rows[0]) out.push(rows[0]);
  }
  return out;
}

export async function insertPipeline(db, { accountId, agencyId, actorUid, name, stages, lostReasons = [], isDefault = false, id = null }) {
  const { rows: has } = await db.query("SELECT 1 FROM pipelines WHERE sub_account_id = $1 AND is_default LIMIT 1", [accountId]);
  const makeDefault = isDefault || !has.length; // the first pipeline becomes the default (PipelineBoard.jsx)
  if (makeDefault && has.length) await db.query("UPDATE pipelines SET is_default = false, updated_at = now(), version = version + 1 WHERE sub_account_id = $1 AND is_default", [accountId]);
  const { rows } = await db.query(
    `INSERT INTO pipelines (id, sub_account_id, agency_id, name, is_default, stages, lost_reasons, created_by, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8) RETURNING *`,
    [id || newId(), accountId, agencyId || null, name, makeDefault, JSON.stringify(stages), JSON.stringify(lostReasons), actorUid],
  );
  return rows[0];
}

export async function updatePipeline(db, { accountId, id, actorUid, name, stages, lostReasons, expectedVersion = null }) {
  const p = params();
  const sets = [];
  if (name !== undefined) sets.push(`name = ${p.add(name)}`);
  if (stages !== undefined) sets.push(`stages = ${p.add(JSON.stringify(stages))}::jsonb`);
  if (lostReasons !== undefined) sets.push(`lost_reasons = ${p.add(JSON.stringify(lostReasons))}::jsonb`);
  if (!sets.length) return getPipeline(db, accountId, id);
  sets.push("updated_at = now()", "version = version + 1", `updated_by = ${p.add(actorUid)}`);
  let where = `sub_account_id = ${p.add(accountId)} AND id = ${p.add(id)}`;
  if (expectedVersion !== null) where += ` AND version = ${p.add(Number(expectedVersion))}`;
  const { rows } = await db.query(`UPDATE pipelines SET ${sets.join(", ")} WHERE ${where} RETURNING *`, p.values);
  return rows[0] || null;
}

export async function setDefaultPipeline(db, accountId, id) {
  await db.query("UPDATE pipelines SET is_default = false, updated_at = now(), version = version + 1 WHERE sub_account_id = $1 AND is_default AND id <> $2", [accountId, id]);
  const { rows } = await db.query("UPDATE pipelines SET is_default = true, updated_at = now(), version = version + 1 WHERE sub_account_id = $1 AND id = $2 AND NOT is_default RETURNING *", [accountId, id]);
  return rows[0] || getPipeline(db, accountId, id);
}

export async function countPipelineDeals(db, accountId, pipelineId) {
  const { rows } = await db.query("SELECT count(*)::int AS n FROM deals WHERE sub_account_id = $1 AND pipeline_id = $2", [accountId, pipelineId]);
  return rows[0].n;
}

/** Deletes an empty pipeline; the next one becomes the default when it was. -> { deleted, reason? } */
export async function deletePipeline(db, accountId, id, { toDefaultId = null } = {}) {
  const p = await getPipeline(db, accountId, id, { forUpdate: true });
  if (!p) return { deleted: false, reason: "not-found" };
  const { rows: n } = await db.query("SELECT count(*)::int AS n FROM pipelines WHERE sub_account_id = $1", [accountId]);
  if (n[0].n <= 1) return { deleted: false, reason: "This is the only pipeline. Create another one first." };
  if (await countPipelineDeals(db, accountId, id)) return { deleted: false, reason: "This pipeline still has opportunities. Move them to another pipeline first." };
  await db.query("DELETE FROM pipelines WHERE sub_account_id = $1 AND id = $2", [accountId, id]);
  if (p.is_default) {
    const next = toDefaultId ? await getPipeline(db, accountId, toDefaultId) : await defaultPipeline(db, accountId);
    if (next) await setDefaultPipeline(db, accountId, next.id);
  }
  return { deleted: true };
}

/* ---- deals: writes -------------------------------------------------------------------------------------------- */

/** Deal document fields that are columns (everything else lives in `extra`). */
const DEAL_COLUMNS = new Set([
  "title", "value", "currency", "pipeline_id", "stage_id", "stage", "status", "probability", "close_date", "owner_id", "owner_name",
  "follower_ids", "follower_names", "lost_reason", "lost_note", "source", "tags", "contact_id", "contact_name", "contact_email",
  "contact_phone", "contact_company", "company_id", "custom_fields", "updated_at", "created_at", "last_stage_change",
  "last_status_change", "won_at", "lost_at",
]);
const JSON_COLS = new Set(["custom_fields"]);

function columnsOf(fields) {
  const out = {};
  for (const [k, v] of Object.entries(fields)) {
    if (!DEAL_COLUMNS.has(k)) continue;
    out[k] = JSON_COLS.has(k) ? JSON.stringify(v || {}) : v;
  }
  return out;
}

/** The deal row as the plain document dealWriteFields compares with (ISO dates). */
export const dealPrev = (row) => (row ? { ...row, created_at: iso(row.created_at), last_stage_change: iso(row.last_stage_change) } : null);

export async function getDeal(db, accountId, id, { forUpdate = false, restrictUid = null } = {}) {
  const values = [accountId, id];
  let sql = "SELECT * FROM deals WHERE sub_account_id = $1 AND id = $2";
  if (restrictUid) sql += ` AND (owner_id = $${values.push(restrictUid)} OR $${values.length} = ANY (follower_ids))`;
  const { rows } = await db.query(sql + (forUpdate ? " FOR UPDATE" : ""), values);
  return rows[0] || null;
}

/**
 * New deal. input = parseDealInput() result. pipeline: the deal's pipeline row (stage resolution); the default pipeline
 * when the input names none. meta: { createdBy, createdVia, importBatchId, skipAutomation, bulkActionId, id }.
 */
export async function insertDeal(db, { accountId, agencyId = null, actorUid = null, pipeline, input, currency = null, meta = {}, now = new Date().toISOString() }) {
  const patch = { ...input.patch };
  if (Object.keys(input.merges || {}).length) patch.custom_fields = { ...(patch.custom_fields || {}), ...input.merges };
  if (!patch.title) patch.title = "";
  const fields = dealWriteFields(null, patch, pipeline ? { ...pipeline, stages: pipeline.stages } : null, { now, currency });
  if (!fields.pipeline_id && pipeline?.id) fields.pipeline_id = pipeline.id;
  const cols = columnsOf(fields);
  const names = ["id", "sub_account_id", "agency_id", "extra", "created_by", "updated_by", "created_via", "import_batch_id", "skip_automation", "created_bulk_action_id"];
  const values = [meta.id || newId(), accountId, agencyId, JSON.stringify(input.extra || {}), meta.createdBy ?? actorUid, actorUid, meta.createdVia || null, meta.importBatchId || null, meta.skipAutomation === true, meta.bulkActionId || null];
  for (const [k, v] of Object.entries(cols)) {
    names.push(k);
    values.push(v);
  }
  const { rows } = await db.query(
    `INSERT INTO deals (${names.join(", ")}) VALUES (${values.map((_, i) => `$${i + 1}`).join(", ")}) ON CONFLICT (id) DO NOTHING RETURNING *`,
    values,
  );
  return rows[0] || null; // null: a deterministic id that already exists (jobs re-running a chunk)
}

/**
 * Patch a deal. prev: the current row (read FOR UPDATE). pipeline: the pipeline the deal is (or moves) in.
 * -> the new row, or null when expectedVersion does not match.
 */
export async function updateDeal(db, { accountId, prev, input, pipeline, actorUid = null, currency = null, expectedVersion = null, exact = null, now = new Date().toISOString() }) {
  const patch = { ...input.patch };
  // exact: server-kept times put back as they were (the board's Undo, restoreTimesOf), over what dealWriteFields stamped.
  const fields = { ...dealWriteFields(dealPrev(prev), patch, pipeline, { now, currency }), ...(exact || {}) };
  const cols = columnsOf(fields);
  const p = params();
  const merging = Object.keys(input.merges || {}).length > 0;
  const sets = Object.entries(cols).filter(([k]) => !(merging && k === "custom_fields")).map(([k, v]) => `${k} = ${p.add(v)}${JSON_COLS.has(k) ? "::jsonb" : ""}`);
  if (merging) sets.push(`custom_fields = ${"custom_fields" in cols ? `${p.add(cols.custom_fields)}::jsonb` : "custom_fields"} || ${p.add(JSON.stringify(input.merges))}::jsonb`);
  if (Object.keys(input.extra || {}).length) sets.push(`extra = extra || ${p.add(JSON.stringify(input.extra))}::jsonb`);
  sets.push("version = version + 1", `updated_by = ${p.add(actorUid)}`);
  const uniq = sets;
  let where = `sub_account_id = ${p.add(accountId)} AND id = ${p.add(prev.id)}`;
  if (expectedVersion !== null) where += ` AND version = ${p.add(Number(expectedVersion))}`;
  const { rows } = await db.query(`UPDATE deals SET ${uniq.join(", ")} WHERE ${where} RETURNING *`, p.values);
  return rows[0] || null;
}

export async function deleteDeals(db, accountId, ids, { restrictUid = null } = {}) {
  const values = [accountId, ids];
  let sql = "DELETE FROM deals WHERE sub_account_id = $1 AND id = ANY ($2::text[])";
  if (restrictUid) sql += ` AND (owner_id = $${values.push(restrictUid)} OR $${values.length} = ANY (follower_ids))`;
  const { rows } = await db.query(`${sql} RETURNING id`, values);
  return rows.map((r) => r.id);
}

/* ---- deals: reads --------------------------------------------------------------------------------------------- */

/**
 * The stage a deal shows in on its pipeline's board (boardModel.groupByStage): its stage id when the pipeline has it,
 * else the stage of the same name, else the first stage. -> SQL expression, given the pipeline's stages.
 */
function stageColumn(stages, p) {
  const ids = stages.map((s) => s.id);
  const names = stages.map((s) => String(s.name || "").trim().toLowerCase());
  const pi = p.add(ids);
  const pn = p.add(names);
  const first = p.add(ids[0] || null);
  return {
    col: `(CASE WHEN d.stage_id = ANY (${pi}::text[]) THEN d.stage_id ELSE coalesce((${pi}::text[])[array_position(${pn}::text[], lower(btrim(d.stage)))], ${first}::text) END)`,
    ids: pi,
  };
}

/** Stage probability / rot_days arrays for weighted sums and "stale only". */
const stageProbs = (stages, p) => p.add(stages.map((s) => (typeof s.probability === "number" ? s.probability : null)));
const stageRots = (stages, p) => p.add(stages.map((s) => (Number(s.rot_days) > 0 ? Number(s.rot_days) : null)));

/**
 * WHERE for deals. filters (all optional, the board's DEFAULT_FILTERS names):
 *   pipelineId (+ includeOrphans: deals with no pipeline, shown on the default pipeline), stageId (needs stages),
 *   status ("open" default | won | lost | abandoned | "all"), owners [uid | "__me" | "__unassigned"], followers,
 *   tags (any), sources (any, case-insensitive), valueMin, valueMax, createdFrom/To, stageChangedFrom/To,
 *   closeFrom/To (YYYY-MM-DD, inclusive), lostReasons, contactId, ids, q, custom { fieldId: value } (exact),
 *   staleOnly (needs stages)
 */
export function whereForDeals(accountId, filters = {}, p = params(), { restrictUid = null, uid = null, stages = null } = {}) {
  const conds = [`d.sub_account_id = ${p.add(accountId)}`];
  if (filters.pipelineId) {
    const pid = p.add(String(filters.pipelineId));
    conds.push(filters.includeOrphans ? `(d.pipeline_id = ${pid} OR d.pipeline_id IS NULL OR d.pipeline_id = '')` : `d.pipeline_id = ${pid}`);
  }
  if (filters.orphansOnly) conds.push("(d.pipeline_id IS NULL OR d.pipeline_id = '')");
  const status = filters.status === undefined || filters.status === null || filters.status === "" ? "open" : String(filters.status);
  if (status !== "all") conds.push(`d.status = ${p.add(status)}`);
  const owners = [].concat(filters.owners || []).map(String).filter(Boolean);
  if (owners.length) {
    const ors = [];
    const ids = owners.filter((o) => o !== "__unassigned").map((o) => (o === "__me" ? uid : o)).filter(Boolean);
    if (ids.length) ors.push(`d.owner_id = ANY (${p.add(ids)}::text[])`);
    if (owners.includes("__unassigned")) ors.push("(d.owner_id IS NULL OR d.owner_id = '')");
    conds.push(ors.length ? `(${ors.join(" OR ")})` : "false");
  }
  const followers = [].concat(filters.followers || []).map((f) => (f === "__me" ? uid : String(f))).filter(Boolean);
  if (followers.length) conds.push(`d.follower_ids && ${p.add(followers)}::text[]`);
  const tags = [].concat(filters.tags || []).map(tagKey).filter(Boolean);
  if (tags.length) conds.push(`d.tag_keys && ${p.add(tags)}::text[]`);
  const sources = [].concat(filters.sources || []).map((s) => String(s).trim().toLowerCase()).filter(Boolean);
  if (sources.length) conds.push(`lower(btrim(d.source)) = ANY (${p.add(sources)}::text[])`);
  const lost = [].concat(filters.lostReasons || []).map((s) => String(s).trim().toLowerCase()).filter(Boolean);
  if (lost.length) conds.push(`lower(btrim(d.lost_reason)) = ANY (${p.add(lost)}::text[])`);
  if (filters.valueMin !== undefined && filters.valueMin !== null && filters.valueMin !== "" && Number.isFinite(Number(filters.valueMin))) conds.push(`d.value >= ${p.add(Number(filters.valueMin))}`);
  if (filters.valueMax !== undefined && filters.valueMax !== null && filters.valueMax !== "" && Number.isFinite(Number(filters.valueMax))) conds.push(`d.value <= ${p.add(Number(filters.valueMax))}`);
  const day = (v) => (v && !Number.isNaN(Date.parse(v)) ? String(v).slice(0, 10) : null);
  // Local days, end inclusive (boardModel uses the browser's day; the API takes the caller's day boundaries as dates).
  if (day(filters.createdFrom)) conds.push(`d.created_at >= ${p.add(day(filters.createdFrom))}::date`);
  if (day(filters.createdTo)) conds.push(`d.created_at < (${p.add(day(filters.createdTo))}::date + 1)`);
  const changed = "coalesce(d.last_stage_change, d.created_at)";
  if (day(filters.stageChangedFrom)) conds.push(`${changed} >= ${p.add(day(filters.stageChangedFrom))}::date`);
  if (day(filters.stageChangedTo)) conds.push(`${changed} < (${p.add(day(filters.stageChangedTo))}::date + 1)`);
  const close = "coalesce(d.close_date, d.extra ->> 'expected_close_date', d.extra ->> 'expectedCloseDate')";
  if (day(filters.closeFrom)) conds.push(`left(${close}, 10) >= ${p.add(day(filters.closeFrom))}`);
  if (day(filters.closeTo)) conds.push(`left(${close}, 10) <= ${p.add(day(filters.closeTo))}`);
  if (filters.contactId) conds.push(`d.contact_id = ${p.add(String(filters.contactId))}`);
  if (Array.isArray(filters.ids)) conds.push(`d.id = ANY (${p.add(filters.ids.map(String))}::text[])`);
  if (filters.custom && typeof filters.custom === "object") {
    for (const [k, v] of Object.entries(filters.custom).slice(0, 20)) {
      if (v === "" || v === null || v === undefined || typeof v === "object") continue;
      conds.push(`lower(d.custom_fields ->> ${p.add(String(k))}) = ${p.add(String(v).toLowerCase())}`);
    }
  }
  if (stages?.length && (filters.stageId || filters.staleOnly)) {
    const { col, ids } = stageColumn(stages, p);
    // one stage, or several (stage_id=a,b: the board's Stage filter)
    if (filters.stageId) conds.push(`${col} = ANY(${p.add(String(filters.stageId).split(",").map((s) => s.trim()).filter(Boolean))}::text[])`);
    if (filters.staleOnly) {
      const rots = stageRots(stages, p);
      conds.push(`d.status = 'open' AND (${rots}::int[])[array_position(${ids}::text[], ${col})] IS NOT NULL
                  AND ${changed} < now() - make_interval(days => (${rots}::int[])[array_position(${ids}::text[], ${col})])`);
    }
  }
  if (restrictUid) {
    const r = p.add(restrictUid);
    conds.push(`(d.owner_id = ${r} OR ${r} = ANY (d.follower_ids))`);
  }
  const q = String(filters.q || "").trim().toLowerCase().slice(0, 200);
  if (q) {
    const digits = q.replace(/\D/g, "");
    if (/^[+\d\s().-]+$/.test(q) && digits.length >= 3) conds.push(`crm_digits(d.contact_phone) LIKE ${p.add(`%${digits}%`)}`);
    else for (const w of q.split(/\s+/).slice(0, 6)) conds.push(`d.search_text LIKE ${p.add(`%${likeEscape(w)}%`)}`);
  }
  return { sql: conds.join(" AND "), p };
}

/** Sort key -> SQL expression + cursor cast (boardModel.sortDeals keys; nulls last via sentinels). */
const SORTS = {
  created: { expr: () => "d.created_at", cast: "timestamptz" },
  updated: { expr: () => "d.updated_at", cast: "timestamptz" },
  value: { expr: () => "d.value", cast: "numeric" },
  name: { expr: () => "lower(coalesce(d.title, ''))", cast: "text" },
  contact: { expr: () => "lower(coalesce(d.contact_name, ''))", cast: "text" },
  owner: { expr: () => "lower(coalesce(d.owner_name, ''))", cast: "text" },
  source: { expr: () => "lower(coalesce(d.source, ''))", cast: "text" },
  status: { expr: () => "(CASE d.status WHEN 'open' THEN 0 WHEN 'won' THEN 1 WHEN 'lost' THEN 2 ELSE 3 END)", cast: "int" },
  // longest in stage first = earliest stage change first
  days_in_stage: { expr: () => "coalesce(d.last_stage_change, d.created_at)", cast: "timestamptz", invert: true },
  close_date: { expr: (dir) => `coalesce(left(d.close_date, 10), '${dir === "asc" ? "9999-99-99" : ""}')`, cast: "text" },
};
export const DEAL_SORTS = Object.keys(SORTS);

function sortOf(sort, direction) {
  const s = SORTS[sort];
  if (!s) throw new InputError(`Opportunities cannot be sorted by ${sort}.`);
  const dir = direction === "asc" ? "asc" : "desc";
  const sqlDir = s.invert ? (dir === "asc" ? "desc" : "asc") : dir;
  return { expr: s.expr(dir), cast: s.cast, dir, sqlDir };
}

/** One page of deals (list view, one board column's "show more", the contact page). -> { rows, nextCursor, total? } */
export async function listDeals(db, accountId, { filters = {}, sort = "created", direction = "desc", limit = 50, cursor = null, withTotal = false, restrictUid = null, uid = null, stages = null } = {}) {
  const s = sortOf(sort, direction);
  const size = Math.min(Math.max(Number(limit) || 50, 1), MAX_PAGE);
  const { sql: where, p } = whereForDeals(accountId, filters, params(), { restrictUid, uid, stages });
  const after = decodeCursor(cursor, sort, s.dir);
  if (after?.error) throw new InputError(after.error);
  let keyset = "";
  if (after) keyset = ` AND (${s.expr}, d.id) ${s.sqlDir === "desc" ? "<" : ">"} (${p.add(after.value)}::${s.cast}, ${p.add(after.id)})`;
  const { rows } = await db.query(
    `SELECT d.*, ${s.expr} AS sort_value FROM deals d WHERE ${where}${keyset} ORDER BY ${s.expr} ${s.sqlDir.toUpperCase()}, d.id ${s.sqlDir.toUpperCase()} LIMIT ${size + 1}`,
    p.values,
  );
  const page = rows.slice(0, size);
  const last = page[page.length - 1];
  const out = { rows: page, nextCursor: rows.length > size && last ? encodeCursor(sort, s.dir, iso(last.sort_value), last.id) : null };
  if (withTotal) {
    const w = whereForDeals(accountId, filters, params(), { restrictUid, uid, stages });
    out.total = (await db.query(`SELECT count(*)::int AS n FROM deals d WHERE ${w.sql}`, w.p.values)).rows[0].n;
  }
  return out;
}

/**
 * The board of one pipeline in two queries: per stage count / value total / weighted total, and each column's first
 * `perStage` cards in the chosen sort (window function), with a cursor per column for "Show more"
 * (GET .../deals?pipeline_id&stage_id&cursor). Deals whose stage the pipeline does not have count in the first column.
 * -> { stages: [{ stage_id, count, total, weighted, deals, nextCursor }], count, total, weighted }
 */
export async function board(db, accountId, pipeline, { filters = {}, sort = "created", direction = "desc", perStage = 50, restrictUid = null, uid = null, includeOrphans = false } = {}) {
  const stages = Array.isArray(pipeline.stages) ? pipeline.stages : [];
  const s = sortOf(sort, direction);
  const size = Math.min(Math.max(Number(perStage) || 50, 1), MAX_PAGE);
  const f = { ...filters, pipelineId: pipeline.id, includeOrphans, stageId: null };
  const empty = { stages: stages.map((st) => ({ stage_id: st.id, count: 0, total: 0, weighted: 0, deals: [], nextCursor: null })), count: 0, total: 0, weighted: 0 };
  if (!stages.length) return empty;

  const a = whereForDeals(accountId, f, params(), { restrictUid, uid, stages });
  const { col, ids } = stageColumn(stages, a.p);
  const probs = stageProbs(stages, a.p);
  const probExpr = `(CASE d.status WHEN 'won' THEN 100 WHEN 'lost' THEN 0 WHEN 'abandoned' THEN 0
                     ELSE coalesce(d.probability, (${probs}::numeric[])[array_position(${ids}::text[], ${col})], 50) END)`;
  const { rows: sums } = await db.query(
    `SELECT ${col} AS stage_id, count(*)::int AS count, coalesce(sum(d.value), 0)::float8 AS total,
            coalesce(sum(d.value * ${probExpr} / 100), 0)::float8 AS weighted
       FROM deals d WHERE ${a.sql} GROUP BY 1`,
    a.p.values,
  );

  // Cards: per stage, the first size+1 deals whose stage_id is that stage (an index range read per column,
  // migrations/991_board_index.sql), plus the few legacy deals whose stage_id is unknown (mapped by stage name / to the
  // first stage, ranked among themselves); the outer ranking merges both, so the answer is the same as ranking all.
  const b = whereForDeals(accountId, f, params(), { restrictUid, uid, stages });
  const sc = stageColumn(stages, b.p);
  const dir = s.sqlDir.toUpperCase();
  const { rows } = await db.query(
    `SELECT * FROM (
       SELECT u.*, row_number() OVER (PARTITION BY u.board_stage_id ORDER BY u.sort_value ${dir}, u.id ${dir}) AS rn FROM (
         SELECT x.* FROM unnest(${sc.ids}::text[]) AS st(id)
         CROSS JOIN LATERAL (
           SELECT d.*, st.id AS board_stage_id, ${s.expr} AS sort_value FROM deals d
            WHERE ${b.sql} AND d.stage_id = st.id
            ORDER BY ${s.expr} ${dir}, d.id ${dir} LIMIT ${size + 1}) x
         UNION ALL
         SELECT (y.d_row).*, y.board_stage_id, y.sort_value FROM (
           SELECT d AS d_row, ${sc.col} AS board_stage_id, ${s.expr} AS sort_value,
                  row_number() OVER (PARTITION BY ${sc.col} ORDER BY ${s.expr} ${dir}, d.id ${dir}) AS lrn
             FROM deals d WHERE ${b.sql} AND (d.stage_id IS NULL OR NOT (d.stage_id = ANY (${sc.ids}::text[])))) y
          WHERE y.lrn <= ${size + 1}
       ) u) z
      WHERE rn <= ${size + 1} ORDER BY board_stage_id, rn`,
    b.p.values,
  );
  const byStage = new Map(sums.map((r) => [r.stage_id, r]));
  const cards = new Map();
  for (const r of rows) {
    if (!cards.has(r.board_stage_id)) cards.set(r.board_stage_id, []);
    cards.get(r.board_stage_id).push(r);
  }
  const out = { stages: [], count: 0, total: 0, weighted: 0 };
  for (const st of stages) {
    const sum = byStage.get(st.id) || { count: 0, total: 0, weighted: 0 };
    const list = cards.get(st.id) || [];
    const page = list.slice(0, size);
    const last = page[page.length - 1];
    out.stages.push({
      stage_id: st.id,
      count: sum.count,
      total: Math.round(sum.total * 100) / 100,
      weighted: Math.round(sum.weighted * 100) / 100,
      deals: page,
      nextCursor: list.length > size && last ? encodeCursor(sort, s.dir, iso(last.sort_value), last.id) : null,
    });
    out.count += sum.count;
    out.total += sum.total;
    out.weighted += sum.weighted;
  }
  out.total = Math.round(out.total * 100) / 100;
  out.weighted = Math.round(out.weighted * 100) / 100;
  return out;
}

/** Per pipeline: deal count and open value (the Pipelines tab). */
export async function pipelineSummaries(db, accountId, { restrictUid = null } = {}) {
  const values = [accountId];
  let extra = "";
  if (restrictUid) extra = ` AND (d.owner_id = $${values.push(restrictUid)} OR $${values.length} = ANY (d.follower_ids))`;
  const { rows } = await db.query(
    `SELECT d.pipeline_id, count(*)::int AS count, count(*) FILTER (WHERE d.status = 'open')::int AS open_count,
            coalesce(sum(d.value) FILTER (WHERE d.status = 'open'), 0)::float8 AS open_value,
            coalesce(sum(d.value) FILTER (WHERE d.status = 'won'), 0)::float8 AS won_value
       FROM deals d WHERE d.sub_account_id = $1${extra} GROUP BY d.pipeline_id`,
    values,
  );
  return rows;
}

export { normalizeStages };
