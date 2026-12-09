/**
 * Lead attribution (GoHighLevel "Attribution" filters): where a contact came from, kept on the contact as
 *   extra.attribution       first touch (written once, never replaced)
 *   extra.last_attribution  latest touch (every new form / survey / chat / API submission with attribution)
 * Each is { source, medium, utm_source, utm_medium, utm_campaign, campaign_id, utm_content, utm_keyword, utm_term,
 * utm_matchtype, adgroup_id, ad_id, fbclid, gclid, referrer?, page_url?, channel?, form_id?, captured_at }.
 *
 * CommonJS so the live chat vendor code (CJS) and the ESM server share it. Pure: no database.
 */

/** The attribution keys contacts can be filtered by, in the filter drawer's order. */
const ATTRIBUTION_KEYS = Object.freeze([
  "source", "medium", "utm_source", "utm_medium", "utm_campaign", "campaign_id", "utm_content", "utm_keyword", "utm_term",
  "utm_matchtype", "adgroup_id", "ad_id", "fbclid", "gclid",
]);

/** URL parameters a landing page may carry, and the attribution key each one fills (first non-empty wins). */
const PARAM_KEYS = Object.freeze({
  utm_source: ["utm_source"],
  utm_medium: ["utm_medium"],
  utm_campaign: ["utm_campaign"],
  campaign_id: ["utm_id", "campaign_id", "campaignid", "utm_campaign_id"],
  utm_content: ["utm_content"],
  utm_keyword: ["utm_keyword", "keyword"],
  utm_term: ["utm_term"],
  utm_matchtype: ["utm_matchtype", "matchtype", "match_type"],
  adgroup_id: ["adgroup_id", "adgroupid", "utm_adgroup", "ad_group_id"],
  ad_id: ["ad_id", "adid", "utm_ad_id", "creative"],
  fbclid: ["fbclid"],
  gclid: ["gclid", "gbraid", "wbraid"],
});
/** Every URL parameter name captured (forms remember these for the session). */
const CAPTURE_PARAMS = Object.freeze([...new Set(Object.values(PARAM_KEYS).flat())]);

const clean = (v, max = 200) => {
  if (v === undefined || v === null || typeof v === "object") return "";
  return String(v).replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
};

function hostOf(url) {
  try {
    return new URL(String(url)).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}

const SEARCH = /(^|\.)(google|bing|yahoo|duckduckgo|baidu|yandex|ecosia)\./;
const SOCIAL = /(^|\.)(facebook|fb|instagram|linkedin|twitter|x|t|tiktok|youtube|pinterest|reddit|whatsapp)\.(com|co|me)$/;

/** "Paid search", "Paid social", "Organic search", "Social media", "Referral", "Direct traffic", or the utm_source. */
function sourceOf(a, referrer, ownHost) {
  const medium = (a.utm_medium || "").toLowerCase();
  if (a.gclid || /^(cpc|ppc|paid[_ -]?search|sem)$/.test(medium)) return "Paid search";
  if (a.fbclid || /^(paid[_ -]?social|social[_ -]?paid|cpm)$/.test(medium)) return "Paid social";
  if (a.utm_source) return a.utm_source;
  const host = hostOf(referrer);
  if (!host || (ownHost && host === ownHost)) return "Direct traffic";
  if (SEARCH.test(host)) return "Organic search";
  if (SOCIAL.test(host)) return "Social media";
  return "Referral";
}

function mediumOf(a, source) {
  if (a.utm_medium) return a.utm_medium;
  if (source === "Paid search") return "cpc";
  if (source === "Paid social") return "paid_social";
  if (source === "Organic search") return "organic";
  if (source === "Social media") return "social";
  if (source === "Referral") return "referral";
  return "direct";
}

/** URL parameters (URLSearchParams, a plain object or a query string) -> { <attribution key>: value }. */
function paramsAttribution(params) {
  const get = (() => {
    if (!params) return () => "";
    if (typeof params === "string") {
      const sp = new URLSearchParams(params.includes("?") ? params.slice(params.indexOf("?") + 1) : params);
      return (k) => sp.get(k);
    }
    if (typeof params.get === "function") return (k) => params.get(k);
    return (k) => params[k];
  })();
  const out = {};
  for (const [key, names] of Object.entries(PARAM_KEYS)) {
    for (const n of names) {
      const v = clean(get(n));
      if (v) { out[key] = v; break; }
    }
  }
  return out;
}

/**
 * One touch. utm: the captured URL parameters (object); page: { url, referrer } (the landing page, whose own query
 * string is read too); extra: { channel, form_id, ... } kept as-is. null when nothing at all is known.
 */
function buildAttribution({ utm = null, page = null, channel = "", now = new Date(), extra = {} } = {}) {
  const pageUrl = clean(page?.url, 1000);
  const referrer = clean(page?.referrer, 1000);
  let fromUrl = {};
  try { fromUrl = pageUrl ? paramsAttribution(new URL(pageUrl).searchParams) : {}; } catch { fromUrl = {}; }
  const a = { ...fromUrl, ...paramsAttribution(utm || {}) };
  if (!Object.keys(a).length && !pageUrl && !referrer) return null;
  a.source = sourceOf(a, referrer, hostOf(pageUrl));
  a.medium = mediumOf(a, a.source);
  if (referrer) a.referrer = referrer;
  if (pageUrl) a.page_url = pageUrl;
  if (channel) a.channel = clean(channel, 40);
  for (const [k, v] of Object.entries(extra || {})) if (v !== undefined && v !== null && v !== "") a[k] = typeof v === "string" ? clean(v) : v;
  a.captured_at = (now instanceof Date ? now : new Date(now)).toISOString();
  return a;
}

/**
 * The contact fields to write for a new touch: a contact without attribution gets it as first touch; every touch
 * becomes the last one. `current` is the contact's extra (or {}).
 */
function attributionPatch(current, touch) {
  if (!touch) return {};
  const cur = current && typeof current === "object" ? current : {};
  const out = { last_attribution: touch };
  if (!cur.attribution || typeof cur.attribution !== "object" || !Object.keys(cur.attribution).length) out.attribution = touch;
  return out;
}

module.exports = { ATTRIBUTION_KEYS, CAPTURE_PARAMS, PARAM_KEYS, buildAttribution, attributionPatch, paramsAttribution, sourceOf };
