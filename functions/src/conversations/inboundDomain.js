/**
 * The domain contacts' replies come back to, and the rest of the platform's SES inbound setup (Platform Settings >
 * Email: the platform's own EmailSettings record, ses.inbound_domain / inbound_topic_arn / inbound_bucket, written by
 * platformEmail "setup_inbound").
 *
 *   getInboundDomain()    the domain for reply+<token>@<domain> Reply-To addresses, "" when replies can't come back.
 *                         The SES inbound domain once its topic exists and its MX record points at SES, else
 *                         INBOUND_EMAIL_DOMAIN (SendGrid Inbound Parse). Remembered for 5 minutes.
 *   loadInboundConfig()   the record itself, always fresh: { docId, domain, sesDomain, topicArn, region, bucket, credentials }
 *
 * EmailReplyRoute/<token> = { sub_account_id, contact_id } says whose conversation a reply belongs to (helpers.js).
 */
const dns = require("node:dns");
const { normalizeDomain } = require("./helpers");

const CACHE_MS = 5 * 60 * 1000;
const DOMAIN = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const TOPIC = /^arn:aws(?:-[a-z]+)*:sns:([a-z0-9-]+):(\d{12}):[A-Za-z0-9_-]{1,256}$/;

const deps = {
  settings: () => require("../lib/credentialsStore").getPlatformEmailRecord(),
  resolveMx: (domain) => dns.promises.resolveMx(domain),
  // DNS is only looked up by the deployed functions, never by tests or the emulator.
  checkMx: () => Boolean(process.env.K_SERVICE),
  now: () => Date.now(),
};

const cleanDomain = (value) => {
  const d = normalizeDomain(value);
  return DOMAIN.test(d) ? d : "";
};

/** Domain of SendGrid Inbound Parse (emailInbound), when one is configured. */
const envInboundDomain = () => cleanDomain(process.env.INBOUND_EMAIL_DOMAIN);

/** The platform's AWS sign-in: its IAM role, else its keys, else null. */
function platformCredentials(record) {
  const { hasSesRole, hasSesKeys, providerFor } = require("../lib/emailProvider");
  return hasSesRole(record) || hasSesKeys(record) ? providerFor("ses", record, { platform: true }).credentials : null;
}

async function loadInboundConfig() {
  const doc = await deps.settings();
  const own = doc && !doc.agency_id ? doc : null; // a legacy default owned by an agency is not the platform's
  const ses = own?.ses || {};
  const sesDomain = cleanDomain(ses.inbound_domain);
  const topicArn = String(ses.inbound_topic_arn || "").trim();
  return {
    docId: own?.id || null,
    domain: sesDomain || envInboundDomain(),
    sesDomain,
    topicArn: TOPIC.test(topicArn) ? topicArn : "",
    region: TOPIC.exec(topicArn)?.[1] || ses.region || process.env.AWS_SES_REGION || process.env.AWS_REGION || "ap-southeast-2",
    bucket: String(ses.inbound_bucket || "").trim(),
    credentials: platformCredentials(own),
  };
}

/** Does mail for this domain reach SES? A Reply-To without its MX record would bounce every reply. */
async function mxPointsAtSes(domain) {
  try {
    const records = await deps.resolveMx(domain);
    return records.some((r) => /^inbound-smtp\.[a-z0-9-]+\.amazonaws\.com\.?$/i.test(String(r.exchange || "")));
  } catch (err) {
    // No such record: not ready. A DNS hiccup says nothing about the record, so it changes nothing.
    return !["ENODATA", "ENOTFOUND"].includes(err?.code);
  }
}

async function readyDomain() {
  const cfg = await loadInboundConfig();
  if (cfg.sesDomain && cfg.topicArn && (!deps.checkMx() || (await mxPointsAtSes(cfg.sesDomain)))) return cfg.sesDomain;
  return envInboundDomain();
}

let cache = null; // { at, domain }

async function getInboundDomain() {
  if (cache && deps.now() - cache.at < CACHE_MS) return cache.domain;
  try {
    cache = { at: deps.now(), domain: await readyDomain() };
  } catch (err) {
    console.warn("[inboundDomain] could not read the platform's inbound email settings:", err.message);
    return cache ? cache.domain : envInboundDomain();
  }
  return cache.domain;
}

function clearInboundDomainCache() {
  cache = null;
}

module.exports = { getInboundDomain, loadInboundConfig, envInboundDomain, clearInboundDomainCache, deps };
