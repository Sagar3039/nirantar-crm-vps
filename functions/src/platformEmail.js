/**
 * Platform Settings > Email (AWS SES): the account every platform email and every workspace without its own account
 * sends with. Platform admins only. One callable, `{ action, ... }`:
 *
 *   get · save · check · verify_domain · setup_events · setup_inbound · send_test · disconnect
 *
 * Signing in to AWS: an IAM role taken with the functions' Google identity (no key exists anywhere), or access keys kept in
 * the server-only EmailSettings record. Keys are write-only: nothing here returns them.
 */
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { requirePlatformAdmin } = require("./lib/guard");
const { getPlatformEmailRecord, savePlatformEmailRecord } = require("./lib/credentialsStore");
const { providerFor, platformProvider, hasSesKeys, hasSesRole } = require("./lib/emailProvider");
const { explainSesError, DEFAULT_REGION, TRACKING_SET, PRIVATE_SET } = require("./lib/sesProvider");
const { awsQuery, xmlText, roleTrust, ROLE_ARN } = require("./lib/awsRequest");
const { resolveSender, clearSenderCache, rememberPlatformAccount, isValidEmail } = require("./lib/emailSender");
const { enforceRateLimit } = require("./lib/rateLimit");
const { appUrl } = require("./lib/appUrls");
const { writeAudit } = require("./lib/audit");
const domains = require("./lib/emailDomains");

const TOPIC_NAME = "nirantar-ses-events";
const DELIVERY_EVENTS = ["SEND", "DELIVERY", "BOUNCE", "COMPLAINT", "REJECT", "RENDERING_FAILURE", "DELIVERY_DELAY"];
const TRACKING_EVENTS = [...DELIVERY_EVENTS, "OPEN", "CLICK", "SUBSCRIPTION"];

const text = (v, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** What the settings screen may see. */
async function view(record) {
  const s = record?.ses || {};
  const mode = hasSesRole(record) ? "role" : hasSesKeys(record) ? "keys" : null;
  return {
    configured: Boolean(mode && isValidEmail(record?.from_email)),
    provider: platformProvider(record),
    auth_mode: s.auth_mode === "role" || s.auth_mode === "keys" ? s.auth_mode : mode,
    role_arn: s.role_arn || "",
    trust: await roleTrust(),
    has_keys: hasSesKeys(record),
    key_hint: s.access_key_id ? String(s.access_key_id).slice(-4) : "",
    region: s.region || DEFAULT_REGION,
    from_email: mode ? record?.from_email || "" : "",
    sender_name: record?.sender_name || "",
    reply_to: record?.reply_to || "",
    events: {
      configuration_set: s.configuration_set || TRACKING_SET,
      private_configuration_set: s.private_configuration_set || PRIVATE_SET,
      topic_arn: s.events_topic_arn || "",
      last_event_at: record?.last_event_at || s.last_event_at || null,
    },
    inbound: { domain: s.inbound_domain || "", topic_arn: s.inbound_topic_arn || "", last_email_at: record?.last_inbound_at || s.last_inbound_at || null },
    updated_at: record?.updated_at || null,
  };
}

/** The platform's SES client, or a plain error when AWS is not connected. */
function clientOf(record) {
  if (!hasSesRole(record) && !hasSesKeys(record)) throw new HttpsError("failed-precondition", "Connect AWS first: enter the role or the access key and save.");
  return providerFor("ses", record, { platform: true });
}

async function save(data, caller) {
  const { cleanSesFields } = require("./email");
  const record = await getPlatformEmailRecord();
  const now = record?.ses || {};
  const patch = {};
  if (data.from_email !== undefined) {
    const from = text(data.from_email).toLowerCase();
    if (from && !isValidEmail(from)) throw new HttpsError("invalid-argument", "The From address isn't a valid email address.");
    patch.from_email = from;
  }
  if (data.reply_to !== undefined) {
    const reply = text(data.reply_to).toLowerCase();
    if (reply && !isValidEmail(reply)) throw new HttpsError("invalid-argument", "The Reply-to address isn't a valid email address.");
    patch.reply_to = reply;
  }
  if (data.sender_name !== undefined) patch.sender_name = text(data.sender_name, 100);

  const fields = cleanSesFields({ access_key_id: data.access_key_id, secret_access_key: data.secret_access_key, region: data.region });
  const ses = { ...now, ...fields };
  if (data.role_arn !== undefined) {
    const arn = text(data.role_arn, 250);
    if (arn && !ROLE_ARN.test(arn)) throw new HttpsError("invalid-argument", "That does not look like a role ARN (arn:aws:iam::<account>:role/<name>).");
    ses.role_arn = arn;
  }
  if (data.auth_mode === "role" || data.auth_mode === "keys") ses.auth_mode = data.auth_mode;
  else if (fields.access_key_id) ses.auth_mode = "keys";
  if (ses.auth_mode === "role" && !ses.role_arn) throw new HttpsError("invalid-argument", "Enter the role ARN.");
  if (data.inbound_domain !== undefined) {
    const name = text(data.inbound_domain, 253);
    ses.inbound_domain = name ? domains.requireDomain(name) : "";
  }
  // Another AWS account or region: what was set up in the old one does not exist there.
  if ((fields.access_key_id && fields.access_key_id !== now.access_key_id) || (fields.region && now.region && fields.region !== now.region) || (ses.role_arn || "") !== (now.role_arn || "")) {
    delete ses.events_topic_arn;
    delete ses.inbound_topic_arn;
  }
  const saved = await savePlatformEmailRecord({ ...patch, provider: "ses", ses, account: {} });
  clearSenderCache();
  await audit(caller, "Email (AWS SES) settings saved", { auth_mode: ses.auth_mode || null, region: ses.region || DEFAULT_REGION, keys_changed: Boolean(fields.access_key_id) });
  return view(saved);
}

async function disconnect(caller) {
  const record = await getPlatformEmailRecord();
  if (record) {
    const { access_key_id: _a, secret_access_key: _s, role_arn: _r, auth_mode: _m, ...rest } = record.ses || {};
    await savePlatformEmailRecord({ ses: rest });
    clearSenderCache();
    await audit(caller, "Email (AWS SES) disconnected");
  }
  return view(await getPlatformEmailRecord());
}

/** The identity that covers an address: its domain, a parent domain, or the address itself. */
async function identityFor(client, address) {
  const domain = String(address || "").split("@")[1] || "";
  const parts = domain.split(".");
  for (let i = 0; i + 1 < parts.length; i++) {
    const found = await client.getEmailIdentity(parts.slice(i).join("."));
    if (found) return found;
  }
  return address ? client.getEmailIdentity(address) : null;
}

const identityView = (id, fallback) => (id
  ? { name: id.identity, type: id.identityType, verified: id.verified, dkim_status: id.dkimStatus, records: id.identityType === "DOMAIN" ? [...id.records, domains.dmarcRecord(id.identity)] : [] }
  : fallback);

async function check() {
  const record = await getPlatformEmailRecord();
  const client = clientOf(record);
  const account = await client.validateCredentials();
  if (!account.valid) return { valid: false, error: account.error, code: account.code };
  await rememberPlatformAccount(account);
  const out = {
    valid: true,
    error: null,
    sending_enabled: account.sendingEnabled,
    production_access: account.productionAccess,
    review_status: account.reviewStatus,
    max_24h: account.max24HourSend,
    max_rate: account.maxSendRate,
    sent_24h: account.sentLast24Hours,
    identity: null,
    configuration_sets: null,
  };
  const s = record.ses || {};
  try {
    if (record.from_email) out.identity = identityView(await identityFor(client, record.from_email), { name: record.from_email.split("@")[1], type: "DOMAIN", verified: false, dkim_status: null, records: [] });
    const tracking = s.configuration_set || TRACKING_SET;
    const priv = s.private_configuration_set || PRIVATE_SET;
    const sets = await client.hasConfigurationSets([tracking, priv]);
    out.configuration_sets = { tracking: sets[tracking], private: sets[priv] };
  } catch (err) {
    out.error = plain(err);
  }
  return out;
}

/** An AWS refusal in words the platform admin can act on. */
function plain(err) {
  const info = explainSesError(err);
  if (info.code === "credentials") {
    const action = /perform:? ([a-z]+:[A-Za-z]+)/.exec(String(err?.message || ""))?.[1];
    return action ? `The AWS role or user is not allowed to do this. Add ${action} to its policy, or do this step in the AWS console.` : `AWS refused the sign-in: ${String(err?.message || "").slice(0, 200)}`;
  }
  return String(err?.message || "AWS did not answer.").slice(0, 300);
}

async function verifyDomain(data) {
  const domain = domains.requireDomain(data.domain);
  const client = clientOf(await getPlatformEmailRecord());
  try {
    const existing = await client.getEmailIdentity(domain);
    return { domain, ...identityView(existing || await client.createEmailIdentity(domain), null) };
  } catch (err) {
    throw new HttpsError("failed-precondition", plain(err));
  }
}

/** Runs the steps in order; a step that fails stops the ones that need it, and its reason is shown as it is. */
async function runSteps(steps) {
  const out = [];
  let stopped = false;
  for (const { key, label, run } of steps) {
    if (stopped) {
      out.push({ key, label, ok: false, error: "Skipped: the step before it failed." });
      continue;
    }
    try {
      await run();
      out.push({ key, label, ok: true, error: null });
    } catch (err) {
      out.push({ key, label, ok: false, error: plain(err) });
      stopped = true;
    }
  }
  return { ok: !stopped, steps: out };
}

const snsEndpoint = (region) => `https://sns.${region}.amazonaws.com/`;

async function sns(region, credentials, params) {
  const r = await awsQuery({ service: "sns", region, endpoint: snsEndpoint(region), credentials, params: { Version: "2010-03-31", ...params } });
  if (!r.ok) throw Object.assign(new Error(xmlText(r.text, "Message") || `SNS answered HTTP ${r.status}`), { name: xmlText(r.text, "Code") || "SnsError", $metadata: { httpStatusCode: r.status } });
  return r.text;
}

/** Creates (or finds) a topic SES may publish to and subscribes our endpoint to it. Returns its ARN. */
async function topicFor(client, region, name, path) {
  const arn = xmlText(await sns(region, client.credentials, { Action: "CreateTopic", Name: name }), "TopicArn");
  const account = arn.split(":")[4];
  const policy = {
    Version: "2012-10-17",
    Statement: [{ Sid: "SesMayPublish", Effect: "Allow", Principal: { Service: "ses.amazonaws.com" }, Action: "sns:Publish", Resource: arn, Condition: { StringEquals: { "AWS:SourceAccount": account } } }],
  };
  await sns(region, client.credentials, { Action: "SetTopicAttributes", TopicArn: arn, AttributeName: "Policy", AttributeValue: JSON.stringify(policy) });
  await sns(region, client.credentials, { Action: "Subscribe", TopicArn: arn, Protocol: "https", Endpoint: appUrl(path), ReturnSubscriptionArn: "true" });
  return arn;
}

async function setupEvents(caller) {
  const record = await getPlatformEmailRecord();
  const client = clientOf(record);
  const s = record.ses || {};
  const region = client.region;
  const tracking = s.configuration_set || TRACKING_SET;
  const priv = s.private_configuration_set || PRIVATE_SET;
  let topicArn = s.events_topic_arn || "";
  const ensureSet = async (name) => {
    if (!(await client.hasConfigurationSets([name]))[name]) await client.createConfigurationSet(name);
  };
  const covers = (dest, events) => dest?.topicArn === topicArn && events.filter((e) => e !== "SUBSCRIPTION").every((e) => dest.events.includes(e));
  const report = async (name, events) => {
    const dest = await client.eventDestination(name);
    if (!covers(dest, events)) await client.reportEvents(name, topicArn, events);
  };
  const result = await runSteps([
    { key: "tracking_set", label: "Tracking group for opens, clicks and deliveries", run: () => ensureSet(tracking) },
    {
      key: "topic",
      label: "AWS topic that reports to this app",
      run: async () => {
        const existing = await client.eventDestination(tracking);
        topicArn = existing?.topicArn || await topicFor(client, region, TOPIC_NAME, "/webhooks/ses-events");
        await savePlatformEmailRecord({ ses: { ...s, configuration_set: tracking, events_topic_arn: topicArn } });
      },
    },
    { key: "tracking_events", label: "Deliveries, bounces, complaints, opens and clicks reported", run: () => report(tracking, TRACKING_EVENTS) },
    { key: "private_set", label: "Group without tracking for passwords and codes", run: () => ensureSet(priv) },
    {
      key: "private_events",
      label: "Bounces of passwords and codes reported",
      run: async () => {
        await report(priv, DELIVERY_EVENTS);
        await savePlatformEmailRecord({ ses: { ...s, configuration_set: tracking, events_topic_arn: topicArn, private_configuration_set: priv } });
      },
    },
  ]);
  clearSenderCache();
  await audit(caller, "Email delivery tracking set up", { ok: result.ok });
  return result;
}

async function sendTest(data, caller) {
  const to = text(data.to) || String(caller.profile?.email || caller.token?.email || "");
  if (!isValidEmail(to)) throw new HttpsError("invalid-argument", "Enter the email address the test should go to.");
  await enforceRateLimit("platform_email_test", caller.uid, 5);
  const sender = await resolveSender(null, { platform: true });
  if (!sender.ready) throw new HttpsError("failed-precondition", sender.problem);
  try {
    const r = await sender.send({
      to, category: "test", subject: "Test email from your platform", disableTracking: true,
      html: "<p>This is a test email. If you can read it, platform email works.</p>",
      text: "This is a test email. If you can read it, platform email works.",
    });
    return { sent: true, id: r.id, to, provider: r.provider, from: r.from };
  } catch (err) {
    throw new HttpsError("failed-precondition", sender.provider === "ses" ? explainSesError({ name: err.name, message: String(err.message).replace(/^AWS SES: /, "") }, { from: sender.fromEmail }).userMessage || err.message : err.message);
  }
}

function audit(caller, summary, metadata = {}) {
  return writeAudit({ agencyId: "platform", actor: caller, action: "platform.settings_updated", targetType: "system_settings", targetId: "email", summary, metadata });
}

async function handle(request) {
  const admin = await requirePlatformAdmin(request);
  const caller = { ...admin, uid: request.auth.uid, token: request.auth.token };
  const data = request.data || {};
  switch (data.action) {
    case "get": return view(await getPlatformEmailRecord());
    case "save": return save(data, caller);
    case "check": return check();
    case "verify_domain": return verifyDomain(data);
    case "setup_events": return setupEvents(caller);
    case "setup_inbound": return require("./conversations/inboundSetup").setupInbound(data, caller);
    case "send_test": return sendTest(data, caller);
    case "disconnect": return disconnect(caller);
    default: throw new HttpsError("invalid-argument", "Unknown action.");
  }
}

const platformEmail = onCall({ timeoutSeconds: 120 }, handle);

module.exports = { platformEmail, handle, view, plain, runSteps, topicFor, sns, clientOf, audit };
