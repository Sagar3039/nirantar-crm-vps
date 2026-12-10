/**
 * The `hubspot_import` job (src/jobs/runner.js): companies, then contacts, then deals, 100 at a time.
 *   feed()   before a chunk: when the job has no rows left, reads HubSpot's next page into job_items and moves the
 *            saved place (hubspot_imports.phase / after) in one transaction. A worker that dies reads the page again;
 *            nothing is lost or done twice. 429 / 5xx: the job waits (Retry-After, else a growing pause) and goes on.
 *   run()    one page through the CSV importers (the duplicate rule, tags, updates, audit and events are theirs).
 *   finish() the total, now that it is known.
 * hubspot_refs keeps which record each HubSpot object became: running the import again updates those records.
 */
import { importCompanies, importContacts } from "../jobs/handlers.js";
import { importRows } from "../jobs/opportunityHandlers.js";
import { addSuppression } from "../email/events.js";
import { loadSubAccountLocation } from "../repo/contacts.js";
import { upsertRecordDoc } from "../records/routes.js";
import { createHubspot, HubspotError } from "./client.js";
import { OBJECTS, companyRow, contactRow, dealRow, pageAssociations, pageProperties, toItem } from "./model.js";
import { boxOf, getConnection, openToken } from "./store.js";

const MAX_RETRIES = 30;
const MAX_WAIT_MS = 15 * 60 * 1000;
const DAILY_WAIT_MS = 60 * 60 * 1000;
const EMPTY_PAGES = 20;

/** How long to wait after the n-th failed request in a row (n from 0). */
export function retryDelay(err, n) {
  if (err.retryAfterMs) return Math.min(err.retryAfterMs, DAILY_WAIT_MS);
  if (err.daily) return DAILY_WAIT_MS;
  return Math.min(2 ** n * 1000, MAX_WAIT_MS);
}

const FAIL = {
  token: "HubSpot no longer accepts the access token. Connect HubSpot again and start a new import.",
  scope: "The HubSpot private app may not read this. Add the missing permissions in HubSpot and start a new import.",
  request: "HubSpot refused the request. Start the import again: what is already imported is updated, not duplicated.",
  gone: "HubSpot was disconnected while the import was running.",
  retries: "HubSpot did not answer for too long. Start the import again: what is already imported is updated, not duplicated.",
};

/** The selected object after `phase` in import order, else "done". */
const nextPhase = (config, phase) => OBJECTS.slice(OBJECTS.indexOf(phase) + 1).find((o) => config.objects.includes(o)) || "done";

function addCounts(into, counts) {
  for (const [k, v] of Object.entries(counts)) into[k] = (into[k] || 0) + (Number(v) || 0);
}

export function hubspotImportHandler(config = {}) {
  const box = boxOf(config);

  async function feed({ pool, job, save }) {
    const { rows: [todo] } = await pool.query("SELECT 1 FROM job_items WHERE job_id = $1 AND seq > $2 LIMIT 1", [job.id, job.cursor]);
    if (todo) return null;
    const { rows: [state] } = await pool.query("SELECT * FROM hubspot_imports WHERE job_id = $1", [job.id]);
    if (!state) return { fail: FAIL.gone };
    if (state.phase === "done") return null;
    const conn = await getConnection(pool, job.sub_account_id);
    if (!conn || conn.portal_id !== state.portal_id) return { fail: FAIL.gone };
    const token = openToken(box, conn);
    if (!token) return { fail: FAIL.token };
    const hs = createHubspot({ token, fetchImpl: config.hubspotFetch || fetch });
    let { phase, after } = state;
    try {
      // Pages with nothing in them (the end of one kind of object) are passed; the first one with rows is saved.
      for (let i = 0; i < EMPTY_PAGES && phase !== "done"; i++) {
        const object = phase;
        const page = await hs.list(object, { after, properties: pageProperties(object, state.config), associations: pageAssociations(object, state.config) });
        const items = page.results.filter((r) => r && r.id !== undefined && r.id !== null).map((r) => toItem(object, r));
        after = page.after;
        if (!after) phase = nextPhase(state.config, phase);
        if (!items.length && phase !== "done") continue;
        const place = [phase, after];
        await save(async (tx) => {
          await tx.query("DELETE FROM job_items WHERE job_id = $1 AND seq <= $2", [job.id, job.cursor]);
          await tx.query(
            "INSERT INTO job_items (job_id, seq, data) SELECT $1, $2::int + (o - 1)::int, i FROM jsonb_array_elements($3::jsonb) WITH ORDINALITY AS u(i, o)",
            [job.id, state.next_seq, JSON.stringify(items)],
          );
          await tx.query("UPDATE hubspot_imports SET phase = $2, after = $3, next_seq = next_seq + $4, retries = 0 WHERE job_id = $1", [job.id, ...place, items.length]);
          // HubSpot's count was an estimate: never behind what is already read.
          await tx.query("UPDATE jobs SET total = greatest(total, $2::int) WHERE id = $1", [job.id, state.next_seq + items.length]);
        });
        return null;
      }
      return { deferMs: 0 };
    } catch (err) {
      if (!(err instanceof HubspotError)) throw err;
      if (err.kind !== "rate" && err.kind !== "unavailable") return { fail: FAIL[err.kind] };
      if (state.retries >= MAX_RETRIES) return { fail: FAIL.retries };
      await save((tx) => tx.query("UPDATE hubspot_imports SET retries = retries + 1 WHERE job_id = $1", [job.id]));
      return { deferMs: retryDelay(err, state.retries), reason: err.kind === "rate" ? "HubSpot asked us to slow down; the import goes on by itself." : "HubSpot is not answering; the import goes on by itself." };
    }
  }

  async function run(tx, job, items, { seqs }) {
    const { rows: [state] } = await tx.query("SELECT * FROM hubspot_imports WHERE job_id = $1", [job.id]);
    const cfg = state.config;
    if (cfg.skip_workflows) {
      await tx.query("SELECT set_config('crm.actor', (coalesce(nullif(current_setting('crm.actor', true), ''), '{}')::jsonb || '{\"skip_automation\": true}')::text, true)");
    }
    const counts = {};
    const problems = [];
    const lines = items.map((item, i) => ({ ...item, line: seqs[i] + 1 }));
    for (const object of OBJECTS) {
      const list = lines.filter((l) => l.object === object);
      if (!list.length) continue;
      const r = await IMPORT[object](tx, { job, cfg, portal: state.portal_id, items: list });
      addCounts(counts, r.counts);
      problems.push(...r.problems);
    }
    return { counts, problems };
  }

  async function finish(tx, job) {
    await tx.query("UPDATE jobs SET total = $2 WHERE id = $1", [job.id, Number(job.stats?.processed) || 0]);
  }

  return { feed, run, finish, chunk: 100 };
}

/* ---- refs -------------------------------------------------------------------------------------------------------- */

const LIVE = {
  contacts: "SELECT 1 FROM contacts t WHERE t.sub_account_id = r.sub_account_id AND t.id = r.record_id AND t.deleted_at IS NULL",
  companies: "SELECT 1 FROM companies t WHERE t.sub_account_id = r.sub_account_id AND t.id = r.record_id AND t.deleted_at IS NULL",
  deals: "SELECT 1 FROM deals t WHERE t.sub_account_id = r.sub_account_id AND t.id = r.record_id",
};

/** HubSpot ids -> Map(id -> { record_id, owned }) of records that still exist. */
async function refsOf(tx, accountId, portal, object, ids) {
  if (!ids.length) return new Map();
  const { rows } = await tx.query(
    `SELECT r.hubspot_id, r.record_id, r.owned FROM hubspot_refs r
      WHERE r.sub_account_id = $1 AND r.portal_id = $2 AND r.object_type = $3 AND r.hubspot_id = ANY ($4::text[]) AND EXISTS (${LIVE[object]})`,
    [accountId, portal, object, [...new Set(ids)]],
  );
  return new Map(rows.map((r) => [r.hubspot_id, r]));
}

async function saveRefs(tx, accountId, portal, object, refs) {
  const list = [...new Map(refs.map((r) => [r.hubspot_id, r])).values()];
  if (!list.length) return;
  await tx.query(
    `INSERT INTO hubspot_refs AS r (sub_account_id, portal_id, object_type, hubspot_id, record_id, owned)
     SELECT $1, $2, $3, h, rec, o FROM unnest($4::text[], $5::text[], $6::boolean[]) AS u(h, rec, o)
     ON CONFLICT (sub_account_id, portal_id, object_type, hubspot_id)
     DO UPDATE SET record_id = EXCLUDED.record_id, owned = EXCLUDED.owned OR (r.owned AND r.record_id = EXCLUDED.record_id), updated_at = now()`,
    [accountId, portal, object, list.map((r) => r.hubspot_id), list.map((r) => r.record_id), list.map((r) => r.owned)],
  );
}

/** One page's result, with the rows that never reach an importer counted the way it counts its own. */
function tally() {
  const counts = {};
  const problems = [];
  return {
    counts, problems,
    add(r) {
      addCounts(counts, r.counts);
      problems.push(...r.problems);
    },
    refuse(problem) {
      addCounts(counts, { processed: 1, [problem.outcome]: 1 });
      problems.push(problem);
    },
  };
}

/* ---- one page of each object -------------------------------------------------------------------------------------- */

async function runCompanies(tx, { job, cfg, portal, items }) {
  const account = job.sub_account_id;
  const refs = await refsOf(tx, account, portal, "companies", items.map((i) => i.id));
  const out = tally();
  const rows = [];
  for (const item of items) {
    const r = companyRow(item, cfg, { line: item.line });
    const ref = refs.get(item.id);
    if (r.problem) out.refuse(r.problem);
    else rows.push({ row: r.row, id: item.id, known: cfg.can_edit && ref?.owned ? ref.record_id : null });
  }
  const pass = async (list, strategy) => {
    if (!list.length) return;
    const idOf = new Map(list.map((x) => [x.row._row, x.id]));
    const saved = [];
    const r = await importCompanies(tx, { ...job, params: { duplicate_strategy: strategy } }, list.map((x) => (x.known ? { ...x.row, _company_id: x.known } : x.row)), {
      onSaved: (row, id) => saved.push({ line: row._row, hubspot_id: idOf.get(row._row), record_id: id }),
    });
    out.add(r);
    const left = new Set(r.problems.filter((p) => p.outcome === "skipped").map((p) => p.row)); // it existed and was left alone
    await saveRefs(tx, account, portal, "companies", saved.map((s) => ({ ...s, owned: !left.has(s.line) })));
  };
  await pass(rows.filter((x) => x.known), "update");
  await pass(rows.filter((x) => !x.known), cfg.mode === "create_update" ? "update" : "skip");
  return out;
}

async function runContacts(tx, { job, cfg, portal, items }) {
  const account = job.sub_account_id;
  if (cfg.list_key) await ensureSmartList(tx, job, cfg);
  const refs = await refsOf(tx, account, portal, "contacts", items.map((i) => i.id));
  const companies = cfg.links ? await linkedCompanies(tx, account, portal, items) : new Map();
  const location = await loadSubAccountLocation(tx, account);
  const out = tally();
  const rows = [];
  for (const item of items) {
    const r = contactRow(item, cfg, { line: item.line, location });
    if (r.problem) {
      out.refuse(r.problem);
      continue;
    }
    const company = item.companies.map((id) => companies.get(id)).find(Boolean);
    if (company) Object.assign(r.row, { company_id: company.id, company: company.name });
    const ref = refs.get(item.id);
    rows.push({ ...r, id: item.id, known: cfg.can_edit && ref?.owned ? ref.record_id : null });
  }
  const saved = [];
  const pass = async (list, mode) => {
    if (!list.length) return;
    const idOf = new Map(list.map((x) => [x.row._row, x.id]));
    out.add(await importContacts(tx, { ...job, params: { mode, allow_duplicates: cfg.allow_duplicates } }, list.map((x) => (x.known ? { ...x.row, _contact_id: x.known } : x.row)), {
      onSaved: (row, id, outcome) => saved.push({ hubspot_id: idOf.get(row._row), record_id: id, owned: outcome === "created" || outcome === "updated" }),
    }));
  };
  // A contact an import from HubSpot made is updated, in every mode; the others follow the mode and the duplicate rule.
  await pass(rows.filter((x) => x.known), "create_update");
  await pass(rows.filter((x) => !x.known), cfg.mode);
  await saveRefs(tx, account, portal, "contacts", saved);
  await applyOptOuts(tx, job, rows);
  return out;
}

async function ensureSmartList(tx, job, cfg) {
  const id = `imp_${job.id}`;
  const { rows } = await tx.query("SELECT 1 FROM account_records WHERE collection = 'SmartList' AND id = $1", [id]);
  if (rows.length) return;
  const at = new Date().toISOString();
  await upsertRecordDoc(tx, "SmartList", id, {
    sub_account_id: job.sub_account_id, agency_id: job.agency_id, name: cfg.smart_list, status: "all", import_list: cfg.list_key, import_file: job.file_name, created_at: at, updated_at: at, bulk_action_id: job.id,
  });
}

/** Opted out in HubSpot: no more email here either, also for an existing contact the import left alone. Only ever set. */
async function applyOptOuts(tx, job, rows) {
  const out = rows.filter((x) => x.optOut && x.row.email);
  if (!out.length) return;
  await tx.query(
    `UPDATE contacts SET dnd_settings = coalesce(dnd_settings, '{}'::jsonb) || '{"email": true}'::jsonb, updated_at = now(), version = version + 1
      WHERE sub_account_id = $1 AND deleted_at IS NULL AND email_key = ANY ($2::text[]) AND NOT (coalesce(dnd_settings, '{}'::jsonb) @> '{"email": true}'::jsonb)`,
    [job.sub_account_id, out.map((x) => x.row.email)],
  );
  for (const x of out) await addSuppression(tx, { accountId: job.sub_account_id, email: x.row.email, reason: x.optOut, source: "import", detail: "Opted out in HubSpot", createdBy: job.created_by_uid });
}

/** The companies the contacts of a page belong to: HubSpot company id -> { id, name } here. */
async function linkedCompanies(tx, account, portal, items) {
  const refs = await refsOf(tx, account, portal, "companies", items.flatMap((i) => i.companies));
  if (!refs.size) return new Map();
  const { rows } = await tx.query("SELECT id, name FROM companies WHERE sub_account_id = $1 AND id = ANY ($2::text[])", [account, [...refs.values()].map((r) => r.record_id)]);
  const byId = new Map(rows.map((c) => [c.id, c]));
  return new Map([...refs].map(([hid, r]) => [hid, byId.get(r.record_id)]));
}

async function runDeals(tx, { job, cfg, portal, items }) {
  const account = job.sub_account_id;
  const refs = await refsOf(tx, account, portal, "deals", items.map((i) => i.id));
  const people = await refsOf(tx, account, portal, "contacts", items.flatMap((i) => i.contacts));
  const pipelineOf = new Map();
  if (refs.size) {
    const { rows } = await tx.query("SELECT id, pipeline_id FROM deals WHERE sub_account_id = $1 AND id = ANY ($2::text[])", [account, [...refs.values()].map((r) => r.record_id)]);
    for (const d of rows) pipelineOf.set(d.id, d.pipeline_id);
  }
  const out = tally();
  const rows = [];
  for (const item of items) {
    const r = dealRow(item, cfg, { line: item.line });
    if (r.problem) {
      out.refuse(r.problem);
      continue;
    }
    const contact = item.contacts.map((id) => people.get(id)).find(Boolean);
    let dealId = refs.get(item.id)?.record_id || null;
    let skip = Boolean(dealId) && !cfg.can_edit_deals;
    // "No duplicate opportunities" (the sub-account's setting): the same name for the same person in this pipeline.
    if (!dealId && contact && !cfg.allow_duplicate_deals) {
      const { rows: [d] } = await tx.query(
        `SELECT id, pipeline_id FROM deals d WHERE sub_account_id = $1 AND contact_id = $2 AND pipeline_id = $3 AND lower(title) = lower($4)
            AND NOT EXISTS (SELECT 1 FROM hubspot_refs h WHERE h.sub_account_id = $1 AND h.portal_id = $5 AND h.object_type = 'deals' AND h.record_id = d.id)
          ORDER BY created_at, id LIMIT 1`,
        [account, contact.record_id, cfg.pipeline_id, r.row.title, portal],
      );
      if (d) {
        dealId = d.id;
        pipelineOf.set(d.id, d.pipeline_id);
        skip = cfg.mode !== "create_update";
      }
    }
    if (skip) {
      out.refuse({ row: item.line, label: r.row.title, reason: "This opportunity already exists", outcome: "skipped" });
      continue;
    }
    const row = { ...r.row, hubspot_id: item.id, ...(contact ? { contact: { id: contact.record_id } } : {}) };
    if (dealId) {
      Object.assign(row, { kind: "update", deal_id: dealId });
      delete row.patch.source;
      if (pipelineOf.get(dealId) !== cfg.pipeline_id) delete row.patch.stage_id; // moved to another pipeline here: its stage there stays
    }
    rows.push(row);
  }
  if (rows.length) {
    const saved = [];
    out.add(await importRows(tx, { ...job, params: { ...cfg.deal_params, import_batch_id: job.id, skip_automation: cfg.skip_workflows } }, rows, {
      onSaved: (row, id) => saved.push({ hubspot_id: row.hubspot_id, record_id: id, owned: true }),
    }));
    await saveRefs(tx, account, portal, "deals", saved);
  }
  return out;
}

const IMPORT = { companies: runCompanies, contacts: runContacts, deals: runDeals };
