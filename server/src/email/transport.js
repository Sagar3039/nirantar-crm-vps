/**
 * What carries an email out: Amazon SES v2 (signed with node:crypto by src/workflows/ses.js signRequest, the same
 * credentials: AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY or AWS_ROLE_ARN + AWS_WEB_IDENTITY_TOKEN_FILE), or a fake in
 * tests. Simple content for ordinary email, Raw MIME when there are attachments.
 *
 *   transport.send({ from, fromName, to, cc, bcc, replyTo, subject, html, text, headers, tags, attachments: [{ filename, contentType, content: Buffer }] })
 *     -> { id, provider: "ses", from }; errors carry .retryable (throttling / 5xx / network) and .throttled / .quota
 *   transport.account() -> { max24h, maxRate, sentLast24h, sendingEnabled, productionAccess } (SES GetAccount), or null
 *
 * Settings: SES_REGION (ap-southeast-2), WORKFLOW_EMAIL_FROM / EMAIL_FROM (verified sender), WORKFLOW_EMAIL_FROM_NAME,
 * SES_CONFIGURATION_SET (event publishing to SNS -> POST /hooks/ses-events).
 */
import { randomBytes } from "node:crypto";
import { envCredentials, signRequest } from "../workflows/ses.js";

const RETRYABLE = /throttl|too many|rate exceeded|service ?unavailable|internal ?failure|timeout/i;
const QUOTA = /daily (message|sending) quota|max(imum)? (24|send)|sending quota/i;
// AWS paused the account's sending (SendingPausedException / AccountSendingPausedException): wait, never fail every row
const PAUSED = /sending (is )?paused|sendingpaused/i;

const encodeWord = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, "utf8").toString("base64")}?=`);
export const formatAddress = (email, name) => (name ? `${encodeWord(String(name).replace(/["\r\n<>]/g, ""))} <${email}>` : email);
const tagValue = (v) => String(v).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 256);

/** RFC 5322 / 2045 message with attachments (multipart/mixed > multipart/alternative). */
export function buildMime({ from, to, cc = [], replyTo, subject, html, text, headers = {}, attachments = [] }) {
  const b = () => `=_${randomBytes(12).toString("hex")}`;
  const mixed = b();
  const alt = b();
  const wrap = (s) => s.replace(/.{1,76}/g, "$&\r\n");
  const lines = [
    `From: ${from}`,
    `To: ${to}`,
    ...(cc.length ? [`Cc: ${cc.join(", ")}`] : []), // BCC is only in the envelope (Destination), never in a header
    ...(replyTo ? [`Reply-To: ${replyTo}`] : []),
    `Subject: ${encodeWord(String(subject || "").replace(/[\r\n]+/g, " "))}`,
    "MIME-Version: 1.0",
    ...Object.entries(headers).map(([k, v]) => `${k}: ${String(v).replace(/[\r\n]+/g, " ")}`),
    `Content-Type: multipart/mixed; boundary="${mixed}"`,
    "",
    `--${mixed}`,
    `Content-Type: multipart/alternative; boundary="${alt}"`,
    "",
  ];
  if (text) lines.push(`--${alt}`, "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", wrap(Buffer.from(text, "utf8").toString("base64")));
  if (html) lines.push(`--${alt}`, "Content-Type: text/html; charset=UTF-8", "Content-Transfer-Encoding: base64", "", wrap(Buffer.from(html, "utf8").toString("base64")));
  lines.push(`--${alt}--`, "");
  for (const a of attachments) {
    const name = encodeWord(String(a.filename || "file").replace(/["\r\n\\]/g, "_"));
    lines.push(`--${mixed}`, `Content-Type: ${a.contentType || "application/octet-stream"}; name="${name}"`, "Content-Transfer-Encoding: base64",
      `Content-Disposition: attachment; filename="${name}"`, "", wrap(Buffer.from(a.content).toString("base64")));
  }
  lines.push(`--${mixed}--`, "");
  return lines.join("\r\n");
}

export function createSesTransport(env = process.env, { fetchImpl = fetch, credentials = envCredentials(env, { fetchImpl }) } = {}) {
  const defaultFrom = String(env.EMAIL_FROM || env.WORKFLOW_EMAIL_FROM || "").trim();
  if (!credentials || !defaultFrom) return null;
  const region = env.SES_REGION || "ap-southeast-2";
  const host = `https://email.${region}.amazonaws.com`;
  const defaultName = env.EMAIL_FROM_NAME || env.WORKFLOW_EMAIL_FROM_NAME || "";

  async function call(method, path, body = "") {
    const url = `${host}${path}`;
    const creds = await credentials();
    const signed = signRequest({ method, url, body, region, service: "ses", credentials: creds });
    let res;
    try {
      res = await fetchImpl(url, { method, headers: signed, ...(method === "GET" ? {} : { body }), signal: AbortSignal.timeout(15000) });
    } catch (err) {
      throw Object.assign(new Error(`Email not sent: could not reach Amazon SES (${err?.message || "network error"}).`), { retryable: true, uncertain: true });
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = String(json?.message || json?.Message || `HTTP ${res.status}`);
      const quota = QUOTA.test(msg);
      const paused = PAUSED.test(msg) || /SendingPaused/i.test(String(json?.__type || json?.code || res.headers?.get?.("x-amzn-errortype") || ""));
      throw Object.assign(new Error(`Email not sent: ${msg.replace(/\.$/, "")}.`), {
        status: res.status, retryable: res.status === 429 || res.status >= 500 || RETRYABLE.test(msg) || quota || paused, paused, throttled: res.status === 429 || /throttl|rate exceeded|too many/i.test(msg), quota,
        permanent: res.status === 400 && /not verified|rejected|invalid/i.test(msg),
      });
    }
    return json;
  }

  return {
    provider: "ses",
    defaultFrom,
    defaultName,
    async send({ from, fromName, to, cc = [], bcc = [], replyTo, subject, html, text, headers = {}, tags = {}, attachments = [] }) {
      const sender = formatAddress(from || defaultFrom, fromName ?? defaultName);
      const emailTags = Object.entries(tags).filter(([, v]) => v !== null && v !== undefined && v !== "").map(([Name, Value]) => ({ Name: tagValue(Name), Value: tagValue(Value) }));
      const content = attachments.length
        ? { Raw: { Data: Buffer.from(buildMime({ from: sender, to, cc, replyTo, subject, html, text, headers, attachments })).toString("base64") } }
        : {
          Simple: {
            Subject: { Data: subject, Charset: "UTF-8" },
            Body: { ...(text ? { Text: { Data: text, Charset: "UTF-8" } } : {}), ...(html ? { Html: { Data: html, Charset: "UTF-8" } } : {}) },
            ...(Object.keys(headers).length ? { Headers: Object.entries(headers).map(([Name, Value]) => ({ Name, Value: String(Value) })) } : {}),
          },
        };
      const body = JSON.stringify({
        FromEmailAddress: sender,
        Destination: { ToAddresses: [to], ...(cc.length ? { CcAddresses: cc } : {}), ...(bcc.length ? { BccAddresses: bcc } : {}) },
        ...(replyTo ? { ReplyToAddresses: [replyTo] } : {}),
        Content: content,
        ...(env.SES_CONFIGURATION_SET ? { ConfigurationSetName: env.SES_CONFIGURATION_SET } : {}),
        ...(emailTags.length ? { EmailTags: emailTags } : {}),
      });
      const json = await call("POST", "/v2/email/outbound-emails", body);
      return { id: json.MessageId || null, from: from || defaultFrom, provider: "ses" };
    },
    async account() {
      const a = await call("GET", "/v2/email/account");
      const q = a.SendQuota || {};
      return { max24h: Number(q.Max24HourSend) || null, maxRate: Number(q.MaxSendRate) || null, sentLast24h: Number(q.SentLast24Hours) || 0, sendingEnabled: a.SendingEnabled !== false, productionAccess: a.ProductionAccessEnabled === true };
    },
  };
}

/**
 * Test double: records every send; `script(msg)` may throw (e.g. a throttling error) or return an id.
 *   fake.sent: [{ to, subject, html, text, headers, tags, attachments, from, fromName, replyTo }]
 */
export function createFakeTransport({ script = null, account = null } = {}) {
  const sent = [];
  let n = 0;
  return {
    provider: "ses",
    defaultFrom: "no-reply@example.test",
    defaultName: "",
    sent,
    async send(msg) {
      if (script) {
        const r = await script(msg, sent.length);
        if (r && typeof r === "object" && r.id) { sent.push(msg); return { id: r.id, from: msg.from || "no-reply@example.test", provider: "ses" }; }
      }
      sent.push(msg);
      n += 1;
      return { id: `fake-${String(n).padStart(6, "0")}-${randomBytes(3).toString("hex")}`, from: msg.from || "no-reply@example.test", provider: "ses" };
    },
    async account() { return account; },
  };
}
