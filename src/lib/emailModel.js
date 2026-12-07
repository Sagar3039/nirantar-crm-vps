/**
 * Email (AWS SES) in the browser: regions, form checks, what the server answers in plain words, DNS rows, the IAM
 * policy to paste in AWS. Pure (no React, no Firebase): importable from Node tests. The server decides everything
 * (functions/src/platformEmail.js, functions/src/email.js); this only describes it.
 */
import { lt } from "./libText.js";

// ------------------------------------------------------------------ regions ----

export const DEFAULT_REGION = "ap-southeast-2";
// AWS's own region names, as its console lists them (i18n-ignore on each: names of AWS data centres, like the codes).
export const SES_REGIONS = [
  { value: "ap-southeast-2", label: "Asia Pacific (Sydney), ap-southeast-2" }, // i18n-ignore
  { value: "ap-south-1", label: "Asia Pacific (Mumbai), ap-south-1" }, // i18n-ignore
  { value: "ap-southeast-1", label: "Asia Pacific (Singapore), ap-southeast-1" }, // i18n-ignore
  { value: "ap-northeast-1", label: "Asia Pacific (Tokyo), ap-northeast-1" }, // i18n-ignore
  { value: "us-east-1", label: "US East (N. Virginia), us-east-1" }, // i18n-ignore
  { value: "us-east-2", label: "US East (Ohio), us-east-2" }, // i18n-ignore
  { value: "us-west-2", label: "US West (Oregon), us-west-2" }, // i18n-ignore
  { value: "ca-central-1", label: "Canada (Central), ca-central-1" }, // i18n-ignore
  { value: "eu-west-1", label: "Europe (Ireland), eu-west-1" }, // i18n-ignore
  { value: "eu-west-2", label: "Europe (London), eu-west-2" }, // i18n-ignore
  { value: "eu-central-1", label: "Europe (Frankfurt), eu-central-1" }, // i18n-ignore
];

/** The dropdown: the list above, plus a saved region that is not in it. */
export function regionOptions(saved) {
  return !saved || SES_REGIONS.some((r) => r.value === saved) ? SES_REGIONS : [...SES_REGIONS, { value: saved, label: saved }];
}

/** SES account page of a region: where production access is requested and a paused account is explained. */
export function sesConsoleUrl(region) {
  const r = /^[a-z]{2}(?:-[a-z]+)+-\d$/.test(region || "") ? region : DEFAULT_REGION;
  return `https://${r}.console.aws.amazon.com/ses/home?region=${r}#/account`;
}

export const IAM_CONSOLE_URL = "https://console.aws.amazon.com/iam/home#/users";

// ------------------------------------------------------------------ addresses and domains ----

const oneLine = (v) => String(v ?? "").replace(/\s+/g, " ").trim();
const EMAIL = /^[^\s@<>"'(),;:\\]{1,64}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
const DOMAIN = /^(?=.{4,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

export const isEmail = (v) => {
  const s = oneLine(v);
  return s.length <= 254 && EMAIL.test(s);
};
export const domainOf = (email) => (isEmail(email) ? oneLine(email).split("@")[1].toLowerCase() : "");

/** What someone pastes as a domain ("https://www.Example.com/contact", "@example.com") as a bare domain, "" if it is none. */
export function cleanDomain(v) {
  const s = oneLine(v).toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/[/?#].*$/, "").replace(/^.*@/, "").replace(/^www\./, "").replace(/\.$/, "");
  return DOMAIN.test(s) ? s : "";
}

/** An address people can really be reached at; the example.com stand-in of an account without a sender is "". */
const realAddress = (v) => (isEmail(v) && !/@example\.(com|net|org)$/i.test(oneLine(v)) ? oneLine(v) : "");

/** An address as the server may send it: bare, or with the name in front (`Name <address>`). */
function splitSender(v) {
  const m = /^"?([^"<]*?)"?\s*<([^<>]+)>$/.exec(oneLine(v));
  return m ? { name: m[1].trim(), address: m[2].trim() } : { name: "", address: oneLine(v) };
}

/** `Name <address>`, or whichever of the two there is. */
export function senderLine(name, address) {
  const n = oneLine(name);
  return n && address ? `${n} <${address}>` : address || "";
}

// ------------------------------------------------------------------ DNS records ----

/** [{ type, name, value, optional? }] as rows to show; anything incomplete is dropped. */
export function dnsRows(records) {
  return (Array.isArray(records) ? records : [])
    .map((r) => ({ type: oneLine(r?.type).toUpperCase(), name: oneLine(r?.name), value: oneLine(r?.value), ...(r?.optional ? { optional: true } : {}) }))
    .filter((r) => r.type && r.name && r.value);
}

/**
 * A domain's state from any of the server's answers: { name, verified, dkim_status, records } of getEmailStatus /
 * platformEmail, or the raw SES identity of createEmailIdentity / getEmailIdentityStatus (DKIM tokens). null = no domain.
 */
export function domainState(answer, fallbackName = "") {
  const name = oneLine(answer?.name || answer?.domain || answer?.identity || (answer ? fallbackName : "")).toLowerCase();
  if (!name) return null;
  const tokens = answer.dkimAttributes?.Tokens || [];
  const rows = dnsRows(answer.records);
  return {
    name,
    verified: Boolean(answer.verified ?? answer.verifiedForSendingStatus),
    dkim_status: oneLine(answer.dkim_status || answer.dkimAttributes?.Status).toUpperCase(),
    records: rows.length ? rows : dnsRows(tokens.map((t) => ({ type: "CNAME", name: `${t}._domainkey.${name}`, value: `${t}.dkim.amazonses.com` }))),
    // VPS: a verified domain the platform's sender may not send from yet ("Ask the platform admin to allow ...")
    ...(answer.sending?.note ? { sending_note: oneLine(answer.sending.note) } : {}),
  };
}

export function domainBadge(domain) {
  if (!domain) return { tone: "neutral", label: lt("email.domain_badge.not_added", {}, "Not added") };
  if (domain.verified) return { tone: "green", label: lt("email.domain_badge.verified", {}, "Verified") };
  return domain.dkim_status === "FAILED"
    ? { tone: "red", label: lt("email.domain_badge.dns_not_found", {}, "DNS records not found") }
    : { tone: "amber", label: lt("email.domain_badge.waiting", {}, "Waiting for DNS") };
}

/** Why a domain is not verified yet. On the platform's account a workspace also shows the domain is its own (TXT record). */
export function domainPending(domain) {
  const own = domain?.dkim_status === "SUCCESS" && domain.records.find((r) => r.type === "TXT" && r.name.startsWith("_nirantar."));
  return own
    ? `Almost there: the TXT record ${own.name} is still missing.`
    : "Not verified yet. New DNS records can take from a few minutes to 72 hours to be seen.";
}

// ------------------------------------------------------------------ signing in to AWS ----

const ROLE_ARN = /^arn:aws:iam::\d{12}:role\/[\w+=,.@/-]{1,128}$/;
export const isRoleArn = (v) => ROLE_ARN.test(oneLine(v));

/** Who may use the AWS role: the trust policy to paste when the role is created; "" until the server knows the values. */
export function trustPolicy(trust) {
  if (!trust?.audience || !trust?.subject) return "";
  return JSON.stringify({
    Version: "2012-10-17",
    Statement: [{
      Effect: "Allow",
      Principal: { Federated: "accounts.google.com" },
      Action: "sts:AssumeRoleWithWebIdentity",
      Condition: { StringEquals: { "accounts.google.com:aud": trust.subject, "accounts.google.com:sub": trust.subject, "accounts.google.com:oaud": trust.audience } },
    }],
  }, null, 2);
}

/** The last 4 characters of a saved key ID, whatever the server sends as its hint. */
export const keyHint = (hint) => oneLine(hint).replace(/[^A-Za-z0-9]/g, "").slice(-4);

/**
 * { access_key_id, secret_access_key: message } for typed keys that can't work; {} when they can be sent. Blank fields
 * keep the saved keys (`saved`). Messages never repeat what was typed.
 */
export function awsKeyErrors({ access_key_id, secret_access_key } = {}, saved = false) {
  const id = oneLine(access_key_id);
  const secret = oneLine(secret_access_key);
  const out = {};
  if (/^ASIA/.test(id)) out.access_key_id = "This is a temporary key. Create a permanent access key for the IAM user.";
  else if (id && !/^[A-Z0-9]{16,128}$/.test(id)) out.access_key_id = "An access key ID has only capital letters and numbers, usually 20 characters.";
  else if (!id && secret && !saved) out.access_key_id = "Paste the access key ID that goes with this secret.";
  else if (!id && !saved) out.access_key_id = "Paste the access key ID.";
  if (id && !secret) out.secret_access_key = "Paste the secret access key that goes with this key ID.";
  else if (!secret && !saved) out.secret_access_key = "Paste the secret access key.";
  else if (secret && (secret.length < 16 || /\s/.test(secret))) out.secret_access_key = "This does not look like a secret access key. Copy it from AWS again.";
  return out;
}

/** Only the keys that were typed: a blank field keeps the saved one. */
export function typedKeys({ access_key_id, secret_access_key } = {}) {
  const id = oneLine(access_key_id);
  const secret = oneLine(secret_access_key);
  return { ...(id ? { access_key_id: id } : {}), ...(secret ? { secret_access_key: secret } : {}) };
}

const SENDING_ACTIONS = ["SendEmail", "SendRawEmail", "GetAccount", "GetEmailIdentity", "CreateEmailIdentity", "ListEmailIdentities", "DeleteEmailIdentity", "GetConfigurationSet"];
const TRACKING_ACTIONS = ["CreateConfigurationSet", "GetConfigurationSetEventDestinations", "CreateConfigurationSetEventDestination", "UpdateConfigurationSetEventDestination", "PutConfigurationSetDeliveryOptions"];
const RECEIVING_ACTIONS = ["DescribeActiveReceiptRuleSet", "SetActiveReceiptRuleSet", "CreateReceiptRuleSet", "CreateReceiptRule", "UpdateReceiptRule"];
const REPLY_BUCKETS = "arn:aws:s3:::nirantar-*inbound-*"; // conversations/inboundSetup.js names the bucket
const allow = (Sid, Action, Resource) => ({ Sid, Effect: "Allow", Action, Resource });
const ses = (names) => names.map((n) => `ses:${n}`);

/** What the AWS user or role may do. The platform also sets up delivery events and replies; a workspace's own account only sends. */
export function iamPolicy(kind = "workspace") {
  const statements = kind === "platform"
    ? [
      allow("SendEmail", ses([...SENDING_ACTIONS, ...TRACKING_ACTIONS]), "*"),
      allow("DeliveryEvents", ["sns:CreateTopic", "sns:Subscribe", "sns:SetTopicAttributes", "sns:ListSubscriptionsByTopic"], "arn:aws:sns:*:*:nirantar-*"),
      allow("ReceiveReplies", ses(RECEIVING_ACTIONS), "*"),
      allow("StoreReplies", ["s3:CreateBucket", "s3:PutBucketPolicy", "s3:PutLifecycleConfiguration", "s3:GetObject", "s3:DeleteObject"], [REPLY_BUCKETS, `${REPLY_BUCKETS}/*`]),
    ]
    : [allow("SendEmail", ses(SENDING_ACTIONS), "*")];
  return JSON.stringify({ Version: "2012-10-17", Statement: statements }, null, 2);
}

// ------------------------------------------------------------------ the platform's account ----

/** Only the fields the page shows, so nothing else the server might send ends up in the page. */
export function platformConfig(answer) {
  const a = answer || {};
  return {
    configured: Boolean(a.configured),
    provider: oneLine(a.provider),
    from_email: realAddress(a.from_email),
    sender_name: oneLine(a.sender_name),
    reply_to: oneLine(a.reply_to),
    region: oneLine(a.region) || DEFAULT_REGION,
    auth_mode: ["role", "keys"].includes(a.auth_mode) ? a.auth_mode : a.has_keys ? "keys" : null,
    role_arn: isRoleArn(a.role_arn) ? oneLine(a.role_arn) : "",
    trust: a.trust?.audience && a.trust?.subject ? { audience: oneLine(a.trust.audience), subject: oneLine(a.trust.subject) } : null,
    has_keys: Boolean(a.has_keys),
    key_hint: keyHint(a.key_hint),
    events: { on: Boolean(a.events?.configuration_set && a.events?.topic_arn), last_at: a.events?.last_event_at || null },
    inbound: { domain: oneLine(a.inbound?.domain), on: Boolean(a.inbound?.domain && a.inbound?.topic_arn), last_at: a.inbound?.last_email_at || null },
  };
}

/** The answer of `check`, only what is shown. */
export function platformCheck(answer) {
  const a = answer || {};
  const domain = domainState(a.identity);
  return {
    valid: Boolean(a.valid),
    error: oneLine(a.error),
    sending_enabled: a.sending_enabled !== false,
    production_access: a.production_access !== false,
    review_status: oneLine(a.review_status).toUpperCase(),
    max_24h: Number(a.max_24h) || 0,
    sent_24h: Number(a.sent_24h) || 0,
    identity: domain ? { ...domain, type: oneLine(a.identity.type).toUpperCase() } : null,
    // VPS: why the domain's SES status could not be read (a missing ses:GetEmailIdentity, ...): not "Not added"
    identity_error: domain ? "" : oneLine(a.identity_error),
  };
}

/** The domain of the from address is not in the AWS account yet (a verified single address counts as there). */
export const needsAdding = (identity) => !identity || (!identity.verified && !identity.records.length);

/** Is there an AWS account to check (a saved role, or saved keys)? */
export function usesAws(config) {
  if (!config) return false;
  if (config.auth_mode === "role") return Boolean(config.role_arn);
  return Boolean(config.has_keys || (config.configured && config.provider === "ses"));
}

/** The status at the top: { key, label, tone, problems: [sentences] }. `check` is null until AWS has answered. */
export function platformState(config, check) {
  if (!usesAws(config)) return { key: "not_set_up", get label() { return lt("email.platform_state.not_set_up", {}, "Not set up"); }, tone: "neutral", problems: [] };
  const problems = [];
  if (!config.from_email) problems.push("Add a from address. Nothing can be sent without one.");
  if (check && !check.valid) problems.push(check.error || (config.auth_mode === "role" ? "AWS did not let us use the saved role." : "AWS did not accept the saved keys."));
  if (check?.valid) {
    if (!check.sending_enabled) problems.push("AWS has paused sending for this account, so no email goes out. Open the AWS console to see why and to ask AWS to turn it back on.");
    if (check.error) problems.push(check.error);
    else if (config.from_email && needsAdding(check.identity)) problems.push(`${domainOf(config.from_email)} is not added in AWS yet. Get its DNS records under "Sending domain".`);
    else if (check.identity && !check.identity.verified) problems.push(`${check.identity.name} is not verified yet, so AWS refuses emails from it. Add the DNS records under "Sending domain".`);
  }
  if (problems.length) return { key: "problem", get label() { return lt("email.platform_state.problem", {}, "Problem"); }, tone: "red", problems };
  return check ? { key: "connected", get label() { return lt("email.platform_state.connected", {}, "Connected"); }, tone: "green", problems } : { key: "checking", get label() { return lt("email.platform_state.checking", {}, "Checking…"); }, tone: "neutral", problems };
}

const count = (n) => (Number(n) || 0).toLocaleString();

/** "1,204 of 50,000" (-1 = AWS sets no daily limit). */
export function quotaLine(check) {
  if (!check?.valid) return "";
  if (check.max_24h > 0) return `${count(check.sent_24h)} of ${count(check.max_24h)}`;
  return check.max_24h < 0 ? `${count(check.sent_24h)} (no daily limit)` : count(check.sent_24h);
}

export const SANDBOX_TEXT = "This AWS account is still in the sandbox: until AWS grants production access, it only delivers to addresses you have verified in AWS.";

/** Where the request for production access stands ({ text, link }), from AWS's review status. */
export function reviewNote(status) {
  const ask = "Request production access";
  switch (oneLine(status).toUpperCase()) {
    case "PENDING": return { text: "AWS is looking at your request. It usually answers within a day.", link: "Open the request in AWS" };
    case "DENIED": return { text: "AWS turned down the last request. You can ask again: say who you email, how they signed up and how they can unsubscribe.", link: `${ask} again` };
    case "FAILED": return { text: "AWS could not process the last request.", link: `${ask} again` };
    case "GRANTED": return { text: "AWS has granted it. It can take a few minutes until it applies.", link: "Open the AWS console" };
    default: return { text: "", link: `${ask} in AWS` };
  }
}

/** What `save` is sent: the sign-in that was chosen and the sender. Typed keys only; blank ones keep the saved keys. */
export function platformPayload(form, keys) {
  const arn = oneLine(form.role_arn);
  return {
    auth_mode: form.auth_mode,
    ...(form.auth_mode === "role" ? (arn ? { role_arn: arn } : {}) : typedKeys(keys)),
    region: form.region, from_email: oneLine(form.from_email).toLowerCase(), sender_name: oneLine(form.sender_name), reply_to: oneLine(form.reply_to),
  };
}

/**
 * { field: message } for the platform form; {} when it can be saved. The role may still be empty on the first save:
 * the trust policy it is created with is only known after it.
 */
export function platformFormErrors(form, keys, config) {
  const role = form.auth_mode === "role";
  const out = role ? {} : awsKeyErrors(keys, Boolean(config?.has_keys));
  if (role && oneLine(form.role_arn) && !isRoleArn(form.role_arn)) out.role_arn = "Paste the whole role ARN, like arn:aws:iam::123456789012:role/nirantar-email.";
  else if (role && !oneLine(form.role_arn) && config?.trust) out.role_arn = "Paste the role ARN.";
  if (!isEmail(form.from_email)) out.from_email = oneLine(form.from_email) ? "Enter a full email address, like hello@yourdomain.com." : "Enter the address emails are sent from.";
  else if (!realAddress(form.from_email)) out.from_email = "Use an address on a domain you own.";
  if (oneLine(form.reply_to) && !isEmail(form.reply_to)) out.reply_to = "Enter a full email address, or leave it empty.";
  return out;
}

/** The steps of setup_events / setup_inbound: [{ key, label, ok, error }]. */
export function setupSteps(result) {
  return (Array.isArray(result?.steps) ? result.steps : []).map((s, i) => ({
    key: String(s?.key || i), label: oneLine(s?.label) || oneLine(s?.key), ok: Boolean(s?.ok), error: s?.ok ? "" : oneLine(s?.error),
  }));
}

// ------------------------------------------------------------------ a workspace's email ----

const MODES = ["platform", "own_ses", "own_sendgrid", "none"];

function emailMode(s) {
  if (MODES.includes(s.mode)) return s.mode;
  // An answer from before modes existed (the app and the server are released minutes apart).
  if (!s.connected) return "none";
  return s.provider === "sendgrid" ? "own_sendgrid" : s.ses?.has_custom_keys ? "own_ses" : "platform";
}

/** getEmailStatus as the screens use it: only what is shown, nothing else is kept. */
export function emailStatus(answer) {
  const a = answer || {};
  const from = splitSender(a.effective_from ?? a.from_email);
  const mode = emailMode(a);
  const identity = mode === "own_ses" ? oneLine(a.ses?.identity_domain).toLowerCase() : "";
  return {
    mode,
    by_agency: mode === "platform" && a.level === "agency", // the agency's own account carries a sub-account's mail
    platform_available: a.platform_available !== false,
    from_email: realAddress(a.from_email),
    sender_name: oneLine(a.sender_name),
    reply_to: oneLine(a.reply_to ?? a.effective_reply_to),
    effective_from: realAddress(from.address),
    effective_name: from.name || oneLine(a.effective_name || a.sender_name),
    effective_reply_to: oneLine(a.effective_reply_to),
    problem: oneLine(a.problem),
    domain: domainState(a.domain) || (identity ? { name: identity, verified: false, dkim_status: "", records: [] } : null),
    region: oneLine(a.ses?.region) || DEFAULT_REGION,
    has_own_keys: Boolean(a.ses?.has_custom_keys),
    has_sendgrid_key: Boolean(a.has_sendgrid_key) || mode === "own_sendgrid",
  };
}

/** Sends from the workspace's own verified domain? */
export const onOwnDomain = (s) => Boolean(s.domain?.verified && s.effective_from && domainOf(s.effective_from) === s.domain.name);

/** Which of the choices is in use: platform | domain | aws | sendgrid. An agency's own account counts as the default. */
export function activeOption(s) {
  if (s.mode === "own_ses") return "aws";
  if (s.mode === "own_sendgrid") return "sendgrid";
  return onOwnDomain(s) ? "domain" : "platform";
}

/** Who carries the emails, in a few words. */
export function carrierLabel(s) {
  if (s.mode === "none") return "Nothing yet";
  if (s.by_agency) return "Your agency's email account";
  if (s.mode === "platform") return onOwnDomain(s) ? "Platform email, your own domain" : "Platform email";
  return s.mode === "own_ses" ? "Your own AWS account" : "Your own SendGrid account";
}

/**
 * One line for the screens that only report it: { known, ready, tone, label, from, sender, carrier, detail }.
 * `answer` is what getEmailStatus sent, null when it could not be read.
 */
export function emailSummary(answer) {
  if (!answer) return { known: false, ready: false, tone: "neutral", label: lt("email.summary.unavailable", {}, "Status unavailable"), from: "", sender: "", carrier: "", detail: "" };
  const s = emailStatus(answer);
  const ready = s.mode !== "none" && Boolean(s.effective_from);
  const out = { known: true, ready, from: ready ? s.effective_from : "", sender: ready ? senderLine(s.effective_name, s.effective_from) : "", carrier: carrierLabel(s) };
  if (!ready) return { ...out, tone: "amber", label: lt("email.summary.not_set_up", {}, "Not set up"), detail: s.problem || lt("email.summary.not_set_up_detail", {}, "Emails can't be sent yet.") };
  if (s.problem) return { ...out, tone: "amber", label: lt("email.summary.needs_attention", {}, "Needs attention"), detail: s.problem };
  return { ...out, tone: "green", label: lt("email.summary.connected", {}, "Connected"), detail: lt("email.summary.sends_from", { from: s.effective_from }, "Sends from {{from}}") };
}

/** The choices on the Email Services page. SendGrid only for a workspace that has a key saved. */
export function emailOptions(s) {
  return [
    {
      key: "platform", get badge() { return lt("email.email_options.platform_badge", {}, "Recommended"); },
      title: s.by_agency ? lt("email.options.agency", {}, "Your agency's email service") : lt("email.options.platform", {}, "Platform email"),
      text: s.by_agency
        ? lt("email.options.agency_text", {}, "Nothing to set up. Your agency's account carries these emails.")
        : lt("email.options.platform_text", {}, "Nothing to set up. Emails go out from the platform's address with your name on them."),
    },
    { key: "domain", get title() { return lt("email.email_options.domain_title", {}, "Your own domain"); }, get text() { return lt("email.email_options.domain_text", {}, "Recipients see an address on your domain. You add a few DNS records once."); } },
    { key: "aws", get title() { return lt("email.email_options.aws_title", {}, "Your own AWS account"); }, get text() { return lt("email.email_options.aws_text", {}, "Emails go through your own Amazon SES account and AWS bills you for them."); } },
    ...(s.has_sendgrid_key ? [{ key: "sendgrid", get title() { return lt("email.email_options.sendgrid_title", {}, "Your own SendGrid key"); }, get text() { return lt("email.email_options.sendgrid_text", {}, "The key you saved earlier. You can keep it or move to one of the choices above."); } }] : []),
  ];
}

/** What the form starts with for a status. */
export const emailForm = (s) => ({ sender_name: s.sender_name, reply_to: s.reply_to, from_email: s.from_email, region: s.region });

/** { field: message } for a choice; {} when it can be saved. `keys`: typed AWS keys. */
export function emailFormErrors(option, form, s, keys = {}) {
  const out = option === "aws" ? awsKeyErrors(keys, s.has_own_keys) : {};
  if (option !== "platform") {
    if (!isEmail(form.from_email)) out.from_email = "Enter a full email address, like hello@yourdomain.com.";
    else if (option === "domain" && !s.domain?.verified) out.from_email = "Verify the domain first.";
    else if (option === "domain" && domainOf(form.from_email) !== s.domain.name) out.from_email = `Use an address that ends with @${s.domain.name}.`;
  }
  if (oneLine(form.reply_to) && !isEmail(form.reply_to)) out.reply_to = "Enter a full email address, or leave it empty.";
  return out;
}

/**
 * What saveEmailSettings is sent. The sender name and reply-to only when they were changed: what the form shows may be a
 * default (the business's own name), which must not become a saved value. A from address is always named with a choice
 * that has one; the platform choice gives up an address on the own domain (`from_email: ""`).
 */
export function emailPayload(option, form, s, keys = {}) {
  const was = emailForm(s);
  const out = {};
  for (const k of ["sender_name", "reply_to"]) if (oneLine(form[k]) !== was[k]) out[k] = oneLine(form[k]);
  const from = oneLine(form.from_email).toLowerCase();
  if (option === "aws") return { ...out, mode: "own_ses", provider: "ses", from_email: from, ses: { auth_mode: "byo_keys", region: form.region, ...typedKeys(keys) } };
  if (option === "sendgrid") return { ...out, mode: "own_sendgrid", provider: "sendgrid", from_email: from, ...(oneLine(keys.api_key) ? { api_key: oneLine(keys.api_key) } : {}) };
  if (option === "domain") return { ...out, mode: "platform", from_email: from };
  return { ...out, mode: "platform", ...(onOwnDomain(s) ? { from_email: "" } : {}) };
}
