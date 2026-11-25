/**
 * Whose email account carries an email, and from which address. The one place that decides it:
 *
 *   1. the sub-account's own account (own AWS keys or own SendGrid key)
 *   2. its agency's own account
 *   3. the PLATFORM's AWS SES: the workspace's own From address only when its domain is verified for that workspace
 *      (lib/emailDomains.js), else the platform's address with the workspace's name, and replies to the workspace
 *   4. the platform's older SendGrid key
 *
 *   const sender = await resolveSender(subAccountId | null, { platform, from, senderName, subAccount });
 *   sender = { ready, problem, provider, account: "platform" | "customer" | null, managed, fromEmail, fromName, replyTo,
 *              settings, credentials(), send(message) }
 */
const crypto = require("node:crypto");
const { db } = require("./admin");
const { agencyDefaultKey, isAgencyDefaultKey } = require("./guard");
const { ownProvider, platformProvider, providerFor } = require("./emailProvider");
const { explainSesError } = require("./sesProvider");

const DEFAULT_SENDER_NAME = "Nirantar CRM";
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const isValidEmail = (v) => typeof v === "string" && EMAIL_REGEX.test(v.trim());
const clean = (v) => (isValidEmail(v) ? v.trim().toLowerCase() : "");
const domainOf = (email) => String(email || "").split("@")[1] || "";
const firstText = (...values) => values.map((v) => String(v ?? "").trim()).find(Boolean) || "";

const NOT_READY = "Email isn't set up yet. The platform admin has to connect AWS in Platform Settings > Email.";
const UNAVAILABLE = "This email couldn't be sent because the email service isn't available right now. The platform team has been alerted.";
const TEST_MODE = "This email couldn't be sent: the platform's email service is still in test mode and only delivers to approved addresses.";

const CACHE_MS = 30_000;
const cache = new Map();
/** Settings were saved: the next email reads them again (other instances within 30 s). */
const clearSenderCache = () => cache.clear();

async function cached(key, load) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const value = await load();
  if (cache.size > 500) cache.clear();
  cache.set(key, { at: Date.now(), value });
  return value;
}

/** { own, agency, platform, sub, agencyKey } - the records an email of this workspace can use. */
async function loadContext(accountId, subAccount) {
  const { loadEmailRecords } = require("./credentialsStore");
  const platform = await cached("platform", async () => (await loadEmailRecords(null)).platform);
  if (!accountId || accountId === "agency_default") return { own: null, agency: null, platform, sub: null, agencyKey: null };
  if (isAgencyDefaultKey(accountId)) {
    const { own } = await cached(`key:${accountId}`, () => loadEmailRecords(accountId));
    return { own: null, agency: own, platform, sub: null, agencyKey: accountId };
  }
  const sub = subAccount || await cached(`sub:${accountId}`, async () => {
    const snap = await db.collection("SubAccount").doc(accountId).get();
    return snap.exists ? snap.data() : null;
  });
  const agencyKey = sub?.agency_id ? agencyDefaultKey(sub.agency_id) : null;
  const { own, agency } = await cached(`acc:${accountId}|${agencyKey}`, () => loadEmailRecords(accountId, { agencyId: sub?.agency_id || null }));
  return { own, agency, platform, sub, agencyKey };
}

/** The record that carries the mail: { level, kind, record, account } or null. */
function pickCarrier(ctx, platformOnly) {
  const take = (level, kind, record, account) => (kind ? { level, kind, record, account } : null);
  return (platformOnly ? null : take("own", ownProvider(ctx.own), ctx.own, "customer") || take("agency", ownProvider(ctx.agency), ctx.agency, "customer"))
    || take("platform", platformProvider(ctx.platform), ctx.platform, "platform");
}

async function domainIsVerifiedFor(address, accountId, agencyKey) {
  const domain = domainOf(address);
  if (!domain) return false;
  const claim = await cached(`domain:${domain}`, () => require("./emailDomains").getClaim(domain));
  return Boolean(claim?.verified && (claim.owner_key === accountId || (agencyKey && claim.owner_key === agencyKey)));
}

async function resolveSender(subAccountId, { platform = false, from = null, senderName = "", subAccount = null } = {}) {
  const accountId = platform ? null : subAccountId || null;
  const ctx = await loadContext(accountId, subAccount);
  const carrier = pickCarrier(ctx, platform || !accountId);
  const tenant = Boolean(accountId && accountId !== "agency_default");
  const requested = clean(from);
  const ownFrom = clean(ctx.own?.from_email);
  const agencyFrom = clean(ctx.agency?.from_email);
  const platformFrom = clean(ctx.platform?.from_email);
  const fromName = firstText(
    senderName,
    ...(tenant
      ? [ctx.own?.sender_name, ctx.agency?.sender_name, ctx.sub?.name, ctx.sub?.friendly_business_name, ctx.sub?.business_name]
      : [ctx.platform?.sender_name]),
    DEFAULT_SENDER_NAME,
  );

  let fromEmail = "";
  let replyTo = "";
  let problem = null;
  if (!carrier) {
    problem = NOT_READY;
  } else if (carrier.account === "customer") {
    fromEmail = ownFrom || agencyFrom;
    replyTo = clean(ctx.own?.reply_to) || clean(ctx.agency?.reply_to);
    if (!fromEmail) problem = "No From address yet. Add one in Settings > Email Services.";
    else if (requested && domainOf(requested) !== domainOf(fromEmail)) problem = `Sending from "${requested}" is not permitted. Senders must use verified domain @${domainOf(fromEmail)}.`;
    else if (requested) fromEmail = requested;
  } else {
    const wanted = tenant ? requested || ownFrom || agencyFrom : "";
    if (wanted && carrier.kind === "ses" && await domainIsVerifiedFor(wanted, accountId, ctx.agencyKey)) fromEmail = wanted;
    else fromEmail = platformFrom;
    replyTo = tenant
      ? clean(ctx.own?.reply_to) || clean(ctx.agency?.reply_to) || (fromEmail === wanted ? "" : wanted) || (fromEmail === platformFrom ? clean(ctx.sub?.email) : "")
      : clean(ctx.platform?.reply_to);
    if (!fromEmail) problem = NOT_READY;
  }

  const sender = {
    ready: !problem,
    problem,
    provider: carrier?.kind || null,
    account: carrier?.account || null,
    level: carrier?.level || null,
    managed: Boolean(tenant && carrier?.account === "platform"),
    fromEmail,
    fromName,
    replyTo,
    settings: { from_email: ctx.own?.from_email || "", sender_name: ctx.own?.sender_name || "", reply_to: ctx.own?.reply_to || "", mode: ctx.own?.mode || null, ses: { max_send_rate: carrier?.record?.account?.max_send_rate || null } },
    client: () => providerFor(carrier.kind, carrier.record, { platform: carrier.account === "platform" }),
    credentials: () => sender.client().credentials?.(),
  };

  sender.send = async (m) => {
    if (problem) throw Object.assign(new Error(problem), { code: "not_ready", userMessage: problem, providerUnavailable: carrier === null, keyOwner: "workspace" });
    const category = String(m.category || "").trim();
    try {
      const res = await sender.client().send({
        ...m,
        from: { email: fromEmail, name: m.fromName || fromName },
        replyTo: m.replyTo || replyTo || undefined,
        html: m.html,
        tags: { sub_account_id: accountId || "platform", ...(category ? { category } : {}), ...(m.tags || {}) },
      });
      return { id: res.id || null, provider: res.provider, from: fromEmail, to: res.to };
    } catch (err) {
      throw explain(err, { kind: carrier.kind, account: carrier.account, from: fromEmail, accountId });
    }
  };
  return sender;
}

const RECHECK_MS = 60 * 60 * 1000;

/**
 * Is the platform's AWS account still in the sandbox (it delivers only to verified addresses)? Remembered on the platform's
 * record; while it is, AWS is asked again at most once an hour. False when the platform does not send with AWS or AWS
 * can't be asked.
 */
async function platformInTestMode() {
  const { platform } = await loadContext(null, null);
  if (platformProvider(platform) !== "ses") return false;
  const known = platform.account || {};
  if (known.production_access === true) return false;
  if (known.checked_at && Date.now() - Date.parse(known.checked_at) < RECHECK_MS) return known.production_access === false;
  const state = await providerFor("ses", platform, { platform: true }).validateCredentials();
  if (!state.valid) return known.production_access === false;
  await rememberPlatformAccount(state);
  return !state.productionAccess;
}

async function rememberPlatformAccount(state) {
  const account = { production_access: state.productionAccess, sending_enabled: state.sendingEnabled, max_send_rate: state.maxSendRate || null, checked_at: new Date().toISOString() };
  await require("./credentialsStore").savePlatformEmailRecord({ account }, { touch: false }).catch((err) => console.warn("[email] could not store the AWS account state:", err.message));
  cache.delete("platform");
}

/** SendGrid answers that mean the account can't send at all (not a problem with this one message). */
function providerAccountUnavailable(message, status) {
  if (status === 401 || status === 403) return true;
  return /maximum credits exceeded|credits? (have been )?exceeded|account (is |has been )?(disabled|suspended|deactivated)|unauthori[sz]ed|forbidden|does not have permission/i.test(String(message || ""));
}

let sandboxLoggedAt = 0;

/**
 * A provider's refusal as an Error with: code, status, provider, providerUnavailable (every email on that account fails
 * until someone fixes it), keyOwner ("platform" | "workspace"), userMessage (safe to show).
 */
function explain(err, { kind, account, from, accountId }) {
  const keyOwner = account === "platform" ? "platform" : "workspace";
  let message;
  let info;
  if (kind === "ses") {
    message = `AWS SES: ${err?.message || "refused"}`;
    info = explainSesError(err, { from });
  } else {
    const text = err?.response?.body?.errors?.map((e) => e.message).join("; ") || err?.message || "Failed to send email";
    const status = Number(err?.code) || Number(err?.response?.statusCode) || null;
    const down = providerAccountUnavailable(text, status);
    message = `SendGrid: ${text}`;
    info = { code: down ? "credentials" : "other", status, accountDown: down, userMessage: down ? `Your SendGrid account refused this email (${text}). Check the account in Settings > Email Services.` : null };
  }
  const logger = require("firebase-functions/logger");
  // The account itself can't send: every email on it fails until someone fixes it, so it is an error (the log alert pages
  // the platform owner). Test mode is known and lasts for days: a warning at most every 10 minutes per instance.
  if (info.accountDown) logger.error(`[email] Email service unavailable (${kind}, ${keyOwner} account): ${message}`, { code: info.code, status: info.status, keyOwner, provider: kind, accountId: accountId || null });
  else if (info.code === "sandbox" && Date.now() - sandboxLoggedAt > 600_000) {
    sandboxLoggedAt = Date.now();
    logger.warn("[email] AWS SES is in the sandbox: an email to an address that is not verified there was refused.", { keyOwner });
  }
  const out = new Error(message);
  out.code = info.code;
  out.status = info.status;
  out.provider = kind;
  out.providerUnavailable = Boolean(info.accountDown);
  out.keyOwner = keyOwner;
  out.userMessage = keyOwner === "platform" && kind === "ses"
    ? (info.code === "sandbox" ? TEST_MODE : info.accountDown ? UNAVAILABLE : info.userMessage)
    : keyOwner === "platform" && info.accountDown ? UNAVAILABLE : info.userMessage;
  return out;
}

const messageRef = () => crypto.randomUUID().replace(/-/g, "");

module.exports = { resolveSender, clearSenderCache, platformInTestMode, rememberPlatformAccount, loadContext, pickCarrier, providerAccountUnavailable, isValidEmail, messageRef, DEFAULT_SENDER_NAME, NOT_READY };
