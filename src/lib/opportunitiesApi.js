/**
 * The VPS API for opportunities and pipelines (server/src/routes/opportunities.js), used only for sub-accounts the
 * flag moves (opportunitiesApiModel.opportunitiesBackendFor). Same Firebase sign-in and the same live stream as
 * contacts (contactsApi.subscribeAccount): the stream says which deal / pipeline changed and the list is read again.
 * "Only assigned data" is applied by the server, so no owner / follower query split is needed here.
 */
import { pgRequest as request, subscribeAccount } from "@/lib/contactsApi";
import { condsToQuery, dealWriteBody, undoPatchBody } from "@/lib/opportunitiesApiModel";

// Every sub-account is on the VPS (Firebase is sign-in only): opportunities and pipelines always use this API.
export const usesPgOpportunities = (accountId) => Boolean(accountId);

const enc = encodeURIComponent;
const acc = (accountId) => `/v1/accounts/${enc(accountId)}`;
const MAX_DEALS = 20000;

/** Every deal matching `query` (pages of 200), at most `max`. */
export async function pgListDeals(accountId, query = {}, { max = MAX_DEALS } = {}) {
  const out = [];
  let cursor = null;
  do {
    const r = await request("GET", `${acc(accountId)}/deals`, { query: { status: "all", ...query, limit: 200, cursor } });
    out.push(...(r.deals || []));
    cursor = r.nextCursor;
  } while (cursor && out.length < max);
  return out;
}

/** pipelineOps.fetchDeals on PostgreSQL. */
export async function pgFetchDeals(accountId, conds = [], { max = null } = {}) {
  const { query, unsupported } = condsToQuery(conds);
  if (unsupported.length) console.warn(`Opportunity filter not available on the server: ${unsupported.join(", ")}`);
  return pgListDeals(accountId, query, { max: max || MAX_DEALS });
}

export async function pgCountDeals(accountId, pipelineId, stageId = null) {
  const r = await request("GET", `${acc(accountId)}/deals`, { query: { status: "all", pipeline_id: pipelineId, stage_id: stageId || "", limit: 1, total: "1" } });
  return r.total || 0;
}

/** Re-reads `load()` now, and on every change of the given entity types (debounced). -> unsubscribe */
function live(accountId, types, load, onData, onError) {
  let alive = true;
  let timer = null;
  const run = () => load().then((v) => alive && onData(v)).catch((err) => alive && onError?.(err));
  run();
  const off = subscribeAccount(accountId, (ev) => {
    if (ev.type !== "resync" && !types.includes(ev.entity_type)) return;
    clearTimeout(timer);
    timer = setTimeout(run, 250);
  });
  return () => { alive = false; clearTimeout(timer); off(); };
}

/** pipelineOps.subscribeDeals on PostgreSQL (deals of one pipeline, or all). */
export function pgSubscribeDeals({ accountId, pipelineId = null, orphans = false, onChange, onError }) {
  const query = orphans ? { orphans: "1" } : pipelineId ? { pipeline_id: pipelineId } : {};
  return live(accountId, ["deal"], () => pgListDeals(accountId, query), onChange, onError);
}

/** Pipelines of the sub-account, live (the server creates the three defaults on the first read). */
export function pgSubscribePipelines(accountId, onChange, onError) {
  return live(accountId, ["pipeline"], async () => (await request("GET", `${acc(accountId)}/pipelines`)).pipelines || [], onChange, onError);
}

export const pgListPipelines = async (accountId) => (await request("GET", `${acc(accountId)}/pipelines`)).pipelines || [];
export const pgBoard = (accountId, pipelineId, query = {}) => request("GET", `${acc(accountId)}/pipelines/${enc(pipelineId)}/board`, { query });

/* ---- writes ---------------------------------------------------------------------------------------------------- */

export const pgCreateDeal = async (accountId, fields) => (await request("POST", `${acc(accountId)}/deals`, { body: dealWriteBody(fields) })).deal;
export const pgUpdateDeal = async (accountId, id, fields) => (await request("PATCH", `${acc(accountId)}/deals/${enc(id)}`, { body: dealWriteBody(fields) })).deal;
/** The board's Undo: the reverted fields and the times they had (restore_times), so the dates go back too. */
export const pgUndoDeal = async (accountId, id, patch, exact) => (await request("PATCH", `${acc(accountId)}/deals/${enc(id)}`, { body: undoPatchBody(dealWriteBody(patch), exact) })).deal;
/** The opportunity window's Activity tab (entries the server writes for moves / status changes / new deals). */
export const pgDealActivity = async (accountId, id) => (await request("GET", `${acc(accountId)}/deals/${enc(id)}/activity`)).activities || [];
/** Board card signals for up to 300 contacts: { activities, tasks, appointments, states } (null = not readable). */
export const pgCardSignals = (accountId, contactIds) => request("POST", `${acc(accountId)}/deals/card-signals`, { body: { contact_ids: contactIds } });
export const pgMoveDeal = async (accountId, id, { stage_id, pipeline_id }) => (await request("POST", `${acc(accountId)}/deals/${enc(id)}/move`, { body: { stage_id, pipeline_id } })).deal;
export const pgDeleteDeal = (accountId, id) => request("DELETE", `${acc(accountId)}/deals/${enc(id)}`);

export const pgCreatePipeline = async (accountId, body) => (await request("POST", `${acc(accountId)}/pipelines`, { body })).pipeline;
/** Stage deletes (`moves`) and renames that touch deals start a server job; -> { pipeline, actionId? } */
export const pgUpdatePipeline = (accountId, id, body) => request("PATCH", `${acc(accountId)}/pipelines/${enc(id)}`, { body });
export const pgSetDefaultPipeline = async (accountId, id) => (await request("POST", `${acc(accountId)}/pipelines/${enc(id)}/default`, { body: {} })).pipeline;
export const pgDeletePipeline = (accountId, id) => request("DELETE", `${acc(accountId)}/pipelines/${enc(id)}`);

/* jobs: BulkAction-shaped records, followed like the contact jobs (pgGetJob / the Bulk Actions tray) */
export const pgStartDealsJob = (accountId, body) => request("POST", `${acc(accountId)}/jobs/opportunities`, { body });
/** Contacts' bulk "Manage opportunities": mode "update" (existing in the pipeline) or "upsert" (and create the missing). */
export const pgManageContactDeals = (accountId, body) => request("POST", `${acc(accountId)}/jobs/opportunities/manage`, { body });
export const pgStartPipelineMove = (accountId, body) => request("POST", `${acc(accountId)}/jobs/pipelines`, { body: { op: "move_pipeline", ...body } });
export const pgStartOpportunityImport = (accountId, body) => request("POST", `${acc(accountId)}/jobs/opportunity-imports`, { body });

/** serverImport.sendImportToServer transport of an opportunity import on PostgreSQL (generic job rows / commit / cancel). */
export function oppImportTransport(accountId) {
  return {
    start: (start) => pgStartOpportunityImport(accountId, start),
    rows: (id, part, rows) => request("POST", `${acc(accountId)}/jobs/${enc(id)}/rows`, { body: { part, rows } }),
    commit: (id, parts) => request("POST", `${acc(accountId)}/jobs/${enc(id)}/commit`, { body: { parts } }),
    cancel: (id) => request("POST", `${acc(accountId)}/jobs/${enc(id)}/cancel`, { body: {} }),
  };
}
export const pgGetAccountJob = async (accountId, id) => (await request("GET", `${acc(accountId)}/jobs/${enc(id)}`)).job;
