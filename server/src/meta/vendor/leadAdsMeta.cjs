/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/leadAds/meta.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Lead Ads on top of the platform Meta app (functions/src/conversations/meta/*): which extra Facebook Login
 * permissions to ask for, the Page webhook subscription, and the Graph calls that read lead forms and leads.
 * Every call goes through meta/graph.graphRequest (tests stub its transport).
 *
 * Lead Ads are off until the platform admin turns them on (PlatformSecret/meta.lead_ads_enabled, saved by the leadAds
 * callable): the extra permissions have to be added to the Meta app (and approved in App Review) first, and asking for
 * a permission the app doesn't have breaks Facebook Login for Messenger / Instagram too.
 *
 * Permissions (Meta "Retrieving Leads" + "Webhooks for Leadgen" docs): leads_retrieval, pages_read_engagement,
 * pages_manage_ads and ads_management, next to the pages_show_list / pages_manage_metadata Conversations already asks
 * for. The Page token must come from someone who can advertise on the Page (Page task ADVERTISE).
 */
const graph = require("./meta/graph.cjs") /* VPS: was ../conversations/meta/graph */;

const LEAD_SCOPES = Object.freeze(["leads_retrieval", "pages_read_engagement", "pages_manage_ads", "ads_management"]);
const MESSAGE_FIELDS = Object.freeze(["messages", "messaging_postbacks"]);
const LEAD_FIELD = "leadgen";

/** Lead fields with ad / campaign names (need ads_management) and the minimum we fall back to. */
const LEAD_FIELDS_FULL = "id,created_time,field_data,form_id,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,platform,is_organic";
const LEAD_FIELDS_BASIC = "id,created_time,field_data,form_id,ad_id,platform,is_organic";
const FORM_FIELDS_FULL = "id,name,status,locale,created_time,leads_count,questions";
const FORM_FIELDS_BASIC = "id,name,status,locale,created_time,questions";
const LEAD_TIMEOUT_MS = 8000;

const leadAdsEnabled = (cfg) => Boolean(cfg && cfg.lead_ads_enabled === true);

/** Facebook Login scopes for the connect flow: Conversations' own, plus the lead permissions when Lead Ads are on. */
function connectScopes(cfg, baseScopes) {
  const base = Array.isArray(baseScopes) ? baseScopes : [];
  return leadAdsEnabled(cfg) ? [...new Set([...base, ...LEAD_SCOPES])] : [...base];
}

/** true / false when Meta told us which permissions were granted (a Set), null when it didn't say. */
function hasLeadPermissions(granted) {
  if (!granted || typeof granted.has !== "function") return null;
  return LEAD_SCOPES.every((p) => granted.has(p));
}

/** Can this Page token read leads? Page `tasks` from /me/accounts (null = Meta didn't list them). */
function canAdvertise(tasks) {
  return !Array.isArray(tasks) || tasks.includes("ADVERTISE") || tasks.includes("MANAGE");
}

/** Short, plain message for a Graph error while working with leads. */
function leadErrorMessage(err) {
  if (err?.code === 190) return "Facebook access for this Page expired. Reconnect the Page in Settings → Integrations.";
  if (err?.code === 10 || err?.code === 200 || err?.code === 294) {
    return "Facebook didn't allow reading leads for this Page. Reconnect it and allow every permission; the person connecting must be able to advertise on the Page.";
  }
  if (err?.timeout || err?.network) return "Facebook didn't respond. The lead will be tried again.";
  const msg = String(err?.message || "").slice(0, 200);
  return msg ? `Facebook said: ${msg}` : "Facebook returned an error.";
}

/** Errors worth trying again later on their own (Meta busy / unreachable). Permission and token errors are not. */
function isRetryable(err) {
  if (!err) return false;
  if (err.timeout || err.network) return true;
  if (err.code === 1 || err.code === 2 || err.code === 4 || err.code === 17 || err.code === 32 || err.code === 613) return true; // throttling / temporary
  return !err.code && (err.status === 0 || err.status >= 500);
}

/** A field Graph doesn't know or won't show (permission): retrying with fewer fields can work. */
const fieldTrouble = (err) => err && !err.timeout && !err.network && err.code !== 190 && (err.code === 100 || err.code === 10 || err.code === 200);

/**
 * Subscribes the app to a Page's webhooks: messages (Conversations) and, when wanted, leadgen. When the leadgen
 * subscription is refused, the Page is subscribed to messages only, so Messenger keeps working.
 * Returns { leadsSubscribed, leadsError } and throws only when even the messages subscription fails.
 */
async function subscribePage({ cfg, pageId, token, leads }) {
  const call = (fields) => graph.graphRequest({
    method: "POST",
    version: cfg.graph_version,
    path: `${pageId}/subscribed_apps`,
    token,
    appSecret: cfg.app_secret,
    query: { subscribed_fields: fields.join(",") },
  });
  if (!leads) {
    await call(MESSAGE_FIELDS);
    return { leadsSubscribed: false, leadsError: null };
  }
  try {
    await call([...MESSAGE_FIELDS, LEAD_FIELD]);
    return { leadsSubscribed: true, leadsError: null };
  } catch (err) {
    if (err?.code === 190) throw err; // the token is dead: nothing will subscribe
    await call(MESSAGE_FIELDS);
    return { leadsSubscribed: false, leadsError: leadErrorMessage(err) };
  }
}

/** One lead by id (webhook / retry), with ad and campaign names when the token may read them. */
async function fetchLead({ cfg, token, leadgenId }) {
  const get = (fields) => graph.graphRequest({ version: cfg.graph_version, path: String(leadgenId), token, appSecret: cfg.app_secret, query: { fields }, timeoutMs: LEAD_TIMEOUT_MS });
  try {
    return await get(LEAD_FIELDS_FULL);
  } catch (err) {
    if (!fieldTrouble(err)) throw err;
    return get(LEAD_FIELDS_BASIC);
  }
}

/** One form: name, status and questions. */
async function fetchForm({ cfg, token, formId }) {
  return graph.graphRequest({ version: cfg.graph_version, path: String(formId), token, appSecret: cfg.app_secret, query: { fields: "id,name,status,locale,questions" }, timeoutMs: LEAD_TIMEOUT_MS });
}

/** The Page's lead forms (up to `max`), newest first as Meta returns them. */
async function listForms({ cfg, token, pageId, max = 200 }) {
  const forms = [];
  let fields = FORM_FIELDS_FULL;
  let after = null;
  for (let i = 0; i < 10 && forms.length < max; i++) {
    let res;
    try {
      res = await graph.graphRequest({ version: cfg.graph_version, path: `${pageId}/leadgen_forms`, token, appSecret: cfg.app_secret, query: { fields, limit: 50, after } });
    } catch (err) {
      if (fields === FORM_FIELDS_FULL && fieldTrouble(err) && err.code === 100) {
        fields = FORM_FIELDS_BASIC; // leads_count isn't available to every app
        i -= 1;
        continue;
      }
      throw err;
    }
    for (const f of Array.isArray(res?.data) ? res.data : []) if (f?.id) forms.push(f);
    after = res?.paging?.next ? res?.paging?.cursors?.after : null;
    if (!after) break;
  }
  return forms.slice(0, max);
}

/**
 * One page of a form's leads, newest first: { leads, after }. `sinceSec` asks Meta for leads created after it (the
 * caller also stops at the first older lead, in case the filter is ignored).
 */
async function listFormLeads({ cfg, token, formId, sinceSec, after = null, limit = 100, fields = LEAD_FIELDS_FULL }) {
  const query = { fields, limit, after };
  if (sinceSec) query.filtering = JSON.stringify([{ field: "time_created", operator: "GREATER_THAN", value: Math.floor(sinceSec) }]);
  let res;
  try {
    res = await graph.graphRequest({ version: cfg.graph_version, path: `${formId}/leads`, token, appSecret: cfg.app_secret, query, timeoutMs: 15000 });
  } catch (err) {
    if (fields === LEAD_FIELDS_FULL && fieldTrouble(err)) return listFormLeads({ cfg, token, formId, sinceSec, after, limit, fields: LEAD_FIELDS_BASIC });
    throw err;
  }
  return {
    leads: Array.isArray(res?.data) ? res.data.filter((l) => l?.id) : [],
    after: res?.paging?.next ? res?.paging?.cursors?.after || null : null,
    fields,
  };
}

/** Is the app subscribed to this Page's leadgen field? null when Meta wouldn't say. */
async function pageLeadgenSubscribed({ cfg, token, pageId }) {
  try {
    const res = await graph.graphRequest({ version: cfg.graph_version, path: `${pageId}/subscribed_apps`, token, appSecret: cfg.app_secret, query: { fields: "id,subscribed_fields" } });
    const mine = (Array.isArray(res?.data) ? res.data : []).find((a) => String(a?.id) === String(cfg.app_id));
    if (!mine) return false;
    return Array.isArray(mine.subscribed_fields) ? mine.subscribed_fields.includes(LEAD_FIELD) : null;
  } catch {
    return null;
  }
}

module.exports = {
  LEAD_SCOPES,
  MESSAGE_FIELDS,
  LEAD_FIELD,
  LEAD_FIELDS_FULL,
  LEAD_FIELDS_BASIC,
  leadAdsEnabled,
  connectScopes,
  hasLeadPermissions,
  canAdvertise,
  leadErrorMessage,
  isRetryable,
  subscribePage,
  fetchLead,
  fetchForm,
  listForms,
  listFormLeads,
  pageLeadgenSubscribed,
};
