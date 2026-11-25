/**
 * Amazon SES (v2 API). The SDK and nodemailer load on first use, so functions that never send email do not pay for them.
 *
 * Two configuration sets: the tracking one (opens, clicks, deliveries, bounces) for normal mail, the private one (no
 * open / click tracking) for mail whose links must arrive exactly as written (password links, sign-in links, codes).
 * An account without the private set sends that mail with the tracking one, so bounces are still reported: its links carry
 * ses:no-track, so they arrive as written either way. A set that does not exist is left out instead of failing the email.
 */
const crypto = require("node:crypto");

let sdk = null;
const ses = () => {
  if (!sdk) sdk = require("@aws-sdk/client-sesv2");
  return sdk;
};

const DEFAULT_REGION = "ap-southeast-2";
/** The platform account's configuration sets. */
const TRACKING_SET = "nirantar-crm-events";
const PRIVATE_SET = "nirantar-crm-private";

const clients = new Map();

/**
 * One client per account and region: a new one per email would mean a new TLS connection per email. The SDK itself never
 * retries (it would resend after a dropped connection, and the first copy may have gone out); _sendWithRetry repeats only
 * what SES refused.
 */
function clientFor({ region, credentials, cacheKey }) {
  const key = `${region}|${cacheKey}`;
  let client = clients.get(key);
  if (!client) {
    client = new (ses().SESv2Client)({ region, maxAttempts: 1, ...(credentials ? { credentials } : {}) });
    clients.set(key, client);
    if (clients.size > 50) clients.delete(clients.keys().next().value);
  }
  return client;
}

const oneLine = (v) => String(v ?? "").replace(/[\r\n\t\0]+/g, " ").trim();

/** RFC 2047 words for a display name that is not plain ASCII (SES refuses raw UTF-8 there). */
function encodeWords(text) {
  const words = [];
  let chunk = "";
  for (const ch of text) {
    if (Buffer.byteLength(chunk + ch, "utf8") > 42) {
      words.push(chunk);
      chunk = "";
    }
    chunk += ch;
  }
  if (chunk) words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w, "utf8").toString("base64")}?=`).join(" ");
}

function formatAddress({ email, name } = {}) {
  const address = oneLine(email);
  const label = oneLine(name).slice(0, 120);
  if (!label) return address;
  return /^[\x20-\x7e]*$/.test(label) ? `"${label.replace(/["\\]/g, "\\$&")}" <${address}>` : `${encodeWords(label)} <${address}>`;
}

/** SES allows only letters, digits, "_" and "-" in tags. */
function cleanTags(tags) {
  const list = Array.isArray(tags) ? tags.map((t) => [t?.Name, t?.Value]) : Object.entries(tags || {});
  const out = new Map();
  for (const [name, value] of list) {
    const n = String(name ?? "").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 256);
    const v = String(value ?? "").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 256);
    if (n && v && out.size < 40) out.set(n, v);
  }
  return [...out].map(([Name, Value]) => ({ Name, Value }));
}

const THROTTLED = /maximum sending rate exceeded|too many requests|throttl|rate exceeded/i;
const SIGN_IN = /UnrecognizedClient|InvalidClientTokenId|SignatureDoesNotMatch|InvalidSignature|AccessDenied|ExpiredToken|RoleSignIn|CredentialsProvider|NotAuthorized|No AWS credentials/i;
const PAUSED = /sending (is |has been )?paused|account.{0,20}(suspended|paused|shut ?down)/i;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * What an SES refusal means, in words people can act on.
 *   code: "sandbox" | "from_not_verified" | "account_paused" | "quota" | "throttled" | "credentials" | "bad_request" | "other"
 *   accountDown: every email on this account fails until someone fixes the account
 */
function explainSesError(err, { from = "" } = {}) {
  const name = String(err?.name || "");
  const msg = String(err?.message || "");
  const status = Number(err?.$metadata?.httpStatusCode) || null;
  const out = (code, userMessage, accountDown = false) => ({ code, userMessage, accountDown, status });
  if (/not verified/i.test(msg) || name === "MailFromDomainNotVerifiedException") {
    const address = String(from).toLowerCase();
    const domain = address.split("@")[1] || "";
    const failed = msg.toLowerCase().split(/region [a-z0-9-]+:/)[1] || msg.toLowerCase();
    const senderFailed = name === "MailFromDomainNotVerifiedException"
      || (address && failed.includes(address))
      || (domain && new RegExp(`(^|[\\s:,])${escapeRe(domain)}($|[\\s,])`).test(failed));
    return senderFailed
      ? out("from_not_verified", `The From address ${from} is not verified in AWS SES yet. Verify its domain in Email Services.`, true)
      : out("sandbox", "AWS SES is still in its test mode (sandbox), so it delivers only to verified addresses. Ask AWS for production access.");
  }
  if (name === "AccountSuspendedException" || name === "SendingPausedException" || PAUSED.test(msg)) return out("account_paused", "AWS has paused sending on this email account.", true);
  if (/daily (message|sending) quota exceeded/i.test(msg)) return out("quota", "The AWS SES daily sending limit is reached. Sending works again as the 24 hours pass.", true);
  if (name === "TooManyRequestsException" || status === 429 || THROTTLED.test(msg)) return out("throttled", "AWS SES is busy. Try again in a moment.");
  if (name === "LimitExceededException") return out("quota", "An AWS SES limit is reached.", true);
  if (SIGN_IN.test(`${name} ${msg}`) || status === 401 || status === 403) return out("credentials", "AWS refused the sign-in of this email account. Check the AWS connection in Email settings.", true);
  if (["BadRequestException", "MessageRejected", "ValidationException"].includes(name) || status === 400) return out("bad_request", `AWS SES refused this email: ${msg.slice(0, 200)}`);
  return out("other", "The email service did not accept this email. Try again.");
}

const missingSet = (err) => /configuration set/i.test(String(err?.message || "")) && (err?.name === "NotFoundException" || /does not exist|not found/i.test(String(err?.message || "")));

class SesV2EmailProvider {
  /**
   * @param {Object} [options]
   *   accessKeyId, secretAccessKey  a workspace's own AWS keys
   *   credentials                   async () => temporary credentials (the platform's IAM role); cacheKey names them
   *   region
   *   configurationSet              tracking set; privateConfigurationSet for untracked mail
   */
  constructor({ accessKeyId, secretAccessKey, credentials = null, cacheKey = null, region, configurationSet = null, privateConfigurationSet = null } = {}) {
    this.region = region || DEFAULT_REGION;
    this.trackingSet = configurationSet || null;
    this.privateSet = privateConfigurationSet || null;
    const keys = accessKeyId && secretAccessKey ? { accessKeyId: accessKeyId.trim(), secretAccessKey: secretAccessKey.trim() } : null;
    this.credentials = credentials || (keys ? async () => keys : null);
    this.cacheKey = cacheKey || (keys ? crypto.createHash("sha256").update(`${keys.accessKeyId}:${keys.secretAccessKey}`).digest("hex") : "default");
  }

  get client() {
    return clientFor({ region: this.region, credentials: this.credentials, cacheKey: this.cacheKey });
  }

  /**
   * @param {Object} m to, cc, bcc, from { email, name }, replyTo, subject, html, text, headers, attachments, tags, disableTracking
   * @returns {{ success: true, id: string, provider: "ses", from: string, to: string[] }}
   */
  async send(m) {
    const list = (v) => (Array.isArray(v) ? v : v ? [v] : []).map(oneLine).filter(Boolean);
    const to = list(m.to);
    const cc = list(m.cc);
    const bcc = list(m.bcc);
    const replyTo = list(m.replyTo);
    const subject = oneLine(m.subject);
    const html = m.disableTracking ? String(m.html ?? "").replace(/<a\s(?![^>]*\bses:no-track\b)/gi, "<a ses:no-track ") : String(m.html ?? "");
    const headers = m.headers && Object.keys(m.headers).length ? m.headers : null;
    const attachments = Array.isArray(m.attachments) ? m.attachments : [];
    const tags = cleanTags(m.tags);

    const body = { Html: { Data: html, Charset: "UTF-8" }, ...(m.text ? { Text: { Data: String(m.text), Charset: "UTF-8" } } : {}) };
    const content = headers || attachments.length
      ? { Raw: { Data: await this._buildRawMime({ from: m.from, to, cc, replyTo, subject, html, text: m.text, headers: headers || {}, attachments }) } }
      : { Simple: { Subject: { Data: subject, Charset: "UTF-8" }, Body: body } };

    const input = {
      FromEmailAddress: formatAddress(m.from),
      Destination: { ToAddresses: to, ...(cc.length ? { CcAddresses: cc } : {}), ...(bcc.length ? { BccAddresses: bcc } : {}) },
      ...(replyTo.length ? { ReplyToAddresses: replyTo } : {}),
      Content: content,
      ...(tags.length ? { EmailTags: tags } : {}),
    };
    const res = await this._sendWithRetry(input, m.disableTracking ? [this.privateSet, this.trackingSet] : [this.trackingSet]);
    return { success: true, id: res.MessageId, provider: "ses", from: m.from.email, to };
  }

  /** Waits out SES's per-second limit; uses the first set the account has (missing ones are remembered). */
  async _sendWithRetry(input, sets) {
    const { SendEmailCommand } = ses();
    const key = (set) => `${this.region}|${this.cacheKey}|${set}`;
    for (let attempt = 0; ; attempt++) {
      const set = sets.find((s) => s && !SesV2EmailProvider.missingSets.has(key(s))) || null;
      try {
        return await this.client.send(new SendEmailCommand({ ...input, ...(set ? { ConfigurationSetName: set } : {}) }));
      } catch (err) {
        if (set && missingSet(err)) {
          SesV2EmailProvider.missingSets.add(key(set));
          continue;
        }
        if (attempt < 5 && explainSesError(err).code === "throttled") {
          await wait(Math.min(4000, 250 * 2 ** attempt) * (0.75 + Math.random() / 2));
          continue;
        }
        throw err;
      }
    }
  }

  async _buildRawMime({ from, to, cc, replyTo, subject, html, text, headers, attachments }) {
    const transport = require("nodemailer").createTransport({ streamTransport: true, buffer: true });
    const info = await transport.sendMail({
      from: typeof from === "string" ? from : { name: oneLine(from?.name), address: oneLine(from?.email) },
      to,
      cc,
      replyTo,
      subject,
      html,
      text,
      headers,
      attachments: (attachments || []).map((a) => {
        const raw = a.data ?? a.content ?? "";
        return {
          filename: a.filename || "attachment",
          content: typeof raw === "string" ? Buffer.from(raw, a.encoding || "utf-8") : raw,
          contentType: a.content_type || a.contentType || "application/octet-stream",
          contentDisposition: a.disposition || "attachment",
          ...(a.cid ? { cid: a.cid } : {}),
        };
      }),
    });
    return info.message;
  }

  /** Sign-in works? Plus the account's limits and whether it is out of the sandbox. */
  async validateCredentials() {
    try {
      const r = await this.client.send(new (ses().GetAccountCommand)({}));
      return {
        valid: true,
        sendingEnabled: Boolean(r.SendingEnabled),
        productionAccess: Boolean(r.ProductionAccessEnabled),
        reviewStatus: r.Details?.ReviewDetails?.Status || null,
        max24HourSend: r.SendQuota?.Max24HourSend || 0,
        maxSendRate: r.SendQuota?.MaxSendRate || 0,
        sentLast24Hours: r.SendQuota?.SentLast24Hours || 0,
      };
    } catch (err) {
      return { valid: false, code: explainSesError(err).code, error: err.message || "AWS SES did not answer." };
    }
  }

  /** Adds a domain / address to the account (Easy DKIM starts); one that already exists is returned as it is. */
  async createEmailIdentity(domainOrEmail) {
    const identity = oneLine(domainOrEmail).toLowerCase();
    try {
      await this.client.send(new (ses().CreateEmailIdentityCommand)({ EmailIdentity: identity }));
    } catch (err) {
      if (err?.name !== "AlreadyExistsException") throw err;
    }
    return this.getEmailIdentity(identity);
  }

  /** Verification state and DNS records of a domain / address, or null when the account does not have it. */
  async getEmailIdentity(domainOrEmail) {
    const identity = oneLine(domainOrEmail).toLowerCase();
    let r;
    try {
      r = await this.client.send(new (ses().GetEmailIdentityCommand)({ EmailIdentity: identity }));
    } catch (err) {
      if (err?.name === "NotFoundException") return null;
      throw err;
    }
    return {
      identity,
      identityType: r.IdentityType,
      verified: Boolean(r.VerifiedForSendingStatus),
      verifiedForSendingStatus: Boolean(r.VerifiedForSendingStatus),
      dkimStatus: r.DkimAttributes?.Status || null,
      dkimAttributes: r.DkimAttributes || null,
      mailFromAttributes: r.MailFromAttributes || null,
      records: (r.DkimAttributes?.Tokens || []).map((t) => ({ type: "CNAME", name: `${t}._domainkey.${identity}`, value: `${t}.dkim.amazonses.com` })),
    };
  }

  /** Which of these configuration sets the account has: { name: true | false }. */
  async hasConfigurationSets(names) {
    const out = {};
    for (const name of names) {
      try {
        await this.client.send(new (ses().GetConfigurationSetCommand)({ ConfigurationSetName: name }));
        out[name] = true;
      } catch (err) {
        if (err?.name !== "NotFoundException") throw err;
        out[name] = false;
      }
    }
    return out;
  }

  /** The SNS topic a configuration set reports to, and which events it reports. */
  async eventDestination(name) {
    const r = await this.client.send(new (ses().GetConfigurationSetEventDestinationsCommand)({ ConfigurationSetName: name }));
    const d = (r.EventDestinations || []).find((x) => x.SnsDestination?.TopicArn && x.Enabled !== false);
    return d ? { name: d.Name, topicArn: d.SnsDestination.TopicArn, events: d.MatchingEventTypes || [] } : null;
  }

  async createConfigurationSet(name) {
    await this.client.send(new (ses().CreateConfigurationSetCommand)({
      ConfigurationSetName: name, ReputationOptions: { ReputationMetricsEnabled: true }, SendingOptions: { SendingEnabled: true },
    }));
    SesV2EmailProvider.missingSets.delete(`${this.region}|${this.cacheKey}|${name}`);
  }

  /** Reports `events` of a configuration set to an SNS topic (creates or updates the destination). */
  async reportEvents(name, topicArn, events) {
    const existing = await this.eventDestination(name);
    const { CreateConfigurationSetEventDestinationCommand, UpdateConfigurationSetEventDestinationCommand } = ses();
    const Command = existing ? UpdateConfigurationSetEventDestinationCommand : CreateConfigurationSetEventDestinationCommand;
    await this.client.send(new Command({
      ConfigurationSetName: name,
      EventDestinationName: existing?.name || "sns-events",
      EventDestination: { Enabled: true, MatchingEventTypes: events, SnsDestination: { TopicArn: topicArn } },
    }));
  }
}

/** Configuration sets found missing in this instance, as "region|account|name". */
SesV2EmailProvider.missingSets = new Set();

module.exports = SesV2EmailProvider;
Object.assign(module.exports, { explainSesError, formatAddress, encodeWords, cleanTags, DEFAULT_REGION, TRACKING_SET, PRIVATE_SET });
