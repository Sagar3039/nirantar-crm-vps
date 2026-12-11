/**
 * The one email send path on the VPS, shared by workflows (registerWorkflowService("email", ...)), campaigns, bulk
 * email, staff notifications and test sends:
 *
 *   createEmailService({ pool, transport, files, env }) -> { idempotent: true, provider, send(msg), limits() }
 *   send({ accountId, to, from, fromName, replyTo, subject, text, html, headers, tags, category, recipientId,
 *          idempotencyKey, attachments, skipSuppression, cc, bcc }) -> { id, from, provider, messageRef, duplicate? }
 *   cc / bcc: up to 10 addresses each (copyRecipients); every one is checked against the suppression list and counts as
 *   one more email for the wallet and the sending rate.
 *
 *   1. the address is not on the sub-account's suppression list (hard bounce, spam complaint, unsubscribe, manual)
 *   2. the 24-hour quota (SES Max24HourSend, or EMAIL_MAX_24H) is not used up; sends are paced to EMAIL_MAX_RATE / s
 *   3. an email_messages row is written BEFORE the provider is called; with an idempotency key the same key never
 *      sends twice (a repeat returns the first result; one that was cut off mid-send fails "interrupted")
 *   4. links to this server's files (/api/v1/files/...) become absolute; private ones are signed for 7 days
 *   5. From: only addresses on a verified domain (EMAIL_FROM_DOMAINS, default the domain of EMAIL_FROM); any other
 *      address the sender asked for becomes the Reply-To and the email comes from EMAIL_FROM
 * Errors: .retryable (throttling, quota, sending paused by SES, 5xx), .isStepFailure (the workflow step fails with the message), .suppressed.
 */
import { createSenderResolver } from "./identities.js";
import { newId } from "../lib/ids.js";
import * as F from "../files/store.js";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
import { randomUUID } from "node:crypto";
import { billingHooksFor } from "../billing/hooks.js";

export const isValidEmail = (v) => typeof v === "string" && EMAIL_RE.test(v.trim());
export const emailKey = (v) => String(v || "").trim().toLowerCase();

/** The most CC addresses, and the most BCC addresses, of one email. */
export const MAX_COPIES = 10;

/**
 * CC / BCC of one email, each "a@x.com, b@y.com" or a list -> { cc, bcc }: valid addresses and nobody twice (the main
 * recipient included). Throws an Error that names the address that is wrong.
 */
export function copyRecipients({ to, cc, bcc } = {}) {
  const seen = new Set([emailKey(to)]);
  const list = (value, label) => {
    const out = [];
    for (const address of (Array.isArray(value) ? value.slice(0, 100) : [value]).flatMap((v) => String(v ?? "").slice(0, 10000).split(/[,;\s]+/)).filter(Boolean)) {
      if (!isValidEmail(address) || address.length > 320 || /[<>()[\]\\":]/.test(address)) throw new Error(`${label}: "${address.slice(0, 100)}" is not a valid email address.`);
      if (seen.has(emailKey(address))) continue;
      seen.add(emailKey(address));
      out.push(address);
    }
    if (out.length > MAX_COPIES) throw new Error(`${label}: add at most ${MAX_COPIES} addresses.`);
    return out;
  };
  return { cc: list(cc, "CC"), bcc: list(bcc, "BCC") };
}

/** The first of these addresses on the sub-account's suppression list -> { email, reason }, or null. */
export async function firstSuppressed(pool, accountId, addresses) {
  if (!accountId || !addresses.length) return null;
  const { rows } = await pool.query("SELECT email_key, reason FROM email_suppressions WHERE sub_account_id = $1 AND email_key = ANY ($2)", [accountId, addresses.map(emailKey)]);
  if (!rows[0]) return null;
  const email = addresses.find((a) => rows.some((r) => r.email_key === emailKey(a)));
  const { reason } = rows.find((r) => r.email_key === emailKey(email));
  return { email, reason };
}
export function suppressedError({ email: to, reason: why }) {
  return Object.assign(new Error(`Not sent: ${to} is on this sub-account's suppression list (${REASON_TEXT[why] || why}).`), { isStepFailure: true, suppressed: why });
}

const RESERVED_HEADER = /^(from|to|cc|bcc|subject|reply-to|sender|date|message-id|mime-version|content-.*|return-path|received|dkim-signature)$/i;
export function cleanMailHeaders(headers) {
  const out = {};
  if (!headers || typeof headers !== "object") return out;
  for (const [k, v] of Object.entries(headers).slice(0, 20)) {
    const key = String(k || "").trim();
    if (!/^[A-Za-z0-9-]{1,76}$/.test(key) || RESERVED_HEADER.test(key)) continue;
    const value = String(v ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, 2000);
    if (value) out[key] = value;
  }
  return out;
}

const ACCOUNT_TTL_MS = 60 * 60 * 1000;
const PAUSED_TEXT = "Email not sent: Amazon SES has paused sending for the platform's account. It is sent when sending is back on.";

const REASON_TEXT = { hard_bounce: "an earlier email to it bounced", complaint: "it reported an email as spam", unsubscribe: "it unsubscribed", manual: "it was added to the suppression list" };

/** Token bucket: `take()` resolves when the next email may go (rate per second, burst = rate). */
export function createPacer(ratePerSecond = 1, { now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let rate = Math.max(0.1, Number(ratePerSecond) || 1);
  let tokens = rate;
  let last = now();
  let chain = Promise.resolve();
  const take = () => {
    chain = chain.then(async () => {
      for (;;) {
        const t = now();
        tokens = Math.min(rate, tokens + ((t - last) / 1000) * rate);
        last = t;
        if (tokens >= 1) { tokens -= 1; return; }
        await sleep(Math.ceil(((1 - tokens) / rate) * 1000));
      }
    });
    return chain;
  };
  return { take, setRate: (r) => { rate = Math.max(0.1, Number(r) || rate); }, get rate() { return rate; } };
}

/** /api/v1/files/<path> links in an email body -> absolute (and signed for 7 days when the file is private). */
export function absolutizeFileLinks(html, files) {
  if (!html || !files?.publicApiUrl) return html;
  const prefix = new URL(files.publicApiUrl).pathname.replace(/\/+$/, "");
  const re = new RegExp(`(["'(])((?:https?://[^"'()\\s]+)?${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/v1/files/([^"'()\\s?#]+))`, "g");
  return String(html).replace(re, (m, q, _url, enc) => {
    let p;
    try { p = enc.split("/").map(decodeURIComponent).join("/"); } catch { return m; }
    const c = F.classify(p);
    if (!c) return m;
    if ((c.kind === "private" || c.kind === "platform") && files.secret) return `${q}${F.signPath(files, c.path, { ttlS: 7 * 86400 }).url}`;
    return `${q}${F.stableUrl(files, c.path, { absolute: true })}`;
  });
}

/**
 * The platform's own account messages are never metered or wallet-checked (an empty wallet must not stop a sign-in
 * code or a security notice): staff notification copies (the bell), one-time codes, security notices, team invites.
 */
export const UNMETERED_EMAIL = new Set(["notification", "security_code", "security_notice", "team_invite"]);
const UNMETERED = UNMETERED_EMAIL;

/**
 * billing: src/billing/hooks.js (default from billingHooksFor; null with BILLING_METERING=off). VPS email goes out on the
 * platform's SES account, so it is billed like Firebase's platform-key emails (whoPays "platform_email_key"), unless
 * EMAIL_BILLING_ACCOUNT=customer (metered at 0 for reporting only).
 */
export function createEmailService({ pool, transport, files = null, env = process.env, now = () => Date.now(), billing = undefined, senders = undefined, ownProviders = null } = {}) {
  if (!transport) return null;
  const meter = billing !== undefined ? billing : billingHooksFor(pool, { BILLING_METERING: process.env.BILLING_METERING, ...env });
  const billingAccount = String(env.EMAIL_BILLING_ACCOUNT || "platform").toLowerCase() === "customer" ? "customer" : "platform";
  const defaultFrom = transport.defaultFrom;
  const fromDomains = new Set(String(env.EMAIL_FROM_DOMAINS || String(defaultFrom).split("@")[1] || "").split(",").map((d) => d.trim().toLowerCase()).filter(Boolean));
  const pacer = createPacer(Number(env.EMAIL_MAX_RATE) || 1);
  let max24h = Number(env.EMAIL_MAX_24H) || null;
  let quotaCache = { at: 0, sent: 0 };
  let accountCheckedAt = 0;
  let sendingEnabled = true;

  // The SES account's limits (GetAccount), read again every hour: production access, a raised quota or a sending pause
  // by AWS are picked up without a restart. EMAIL_MAX_RATE / EMAIL_MAX_24H, when set, win over what SES says.
  async function checkAccount() {
    if (accountCheckedAt && now() - accountCheckedAt < ACCOUNT_TTL_MS) return;
    accountCheckedAt = now();
    try {
      const a = await transport.account?.();
      if (!a) return;
      if (a.maxRate && !Number(env.EMAIL_MAX_RATE)) pacer.setRate(Math.max(1, Math.floor(a.maxRate * 0.8)));
      if (a.max24h && !Number(env.EMAIL_MAX_24H)) max24h = a.max24h;
      sendingEnabled = a.sendingEnabled !== false;
    } catch {
      /* keep the configured limits (the sending user may not be allowed ses:GetAccount) */
    }
  }

  async function sentLast24h() {
    if (now() - quotaCache.at < 30000) return quotaCache.sent;
    // the platform account's quota: emails a workspace sent through its own SES / SendGrid account do not count
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM email_messages WHERE created_at > now() - interval '24 hours' AND status <> 'failed' AND carrier IS DISTINCT FROM 'own'");
    quotaCache = { at: now(), sent: rows[0].n };
    return quotaCache.sent;
  }

  // Per-sub-account sender identities (src/email/identities.js): the workspace's From on a domain it verified.
  const senderInfo = senders !== undefined ? senders : createSenderResolver(pool);

  /**
   * The From we may use, and the Reply-To that carries an address we may not send from (emailSender.resolveSender,
   * platform carrier): the asked-for From, else the workspace's saved From; used as is on a platform domain
   * (EMAIL_FROM_DOMAINS) or a domain this workspace (or its agency) verified, else the platform sender with the wanted
   * address as Reply-To. The workspace's saved sender name / Reply-To fill in what the message leaves empty.
   */
  async function senderFor(accountId, from, replyTo) {
    const info = accountId && senderInfo ? await senderInfo.load(accountId).catch(() => null) : null;
    const want = emailKey(from) || info?.fromEmail || "";
    const rt = replyTo || info?.replyTo || null;
    const name = info?.ownName || undefined;
    if (!want || !isValidEmail(want)) return { from: defaultFrom, replyTo: rt, name };
    const domain = want.split("@")[1];
    if (fromDomains.has(domain) || info?.verified?.has(domain)) return { from: want, replyTo: rt, name };
    return { from: defaultFrom, replyTo: rt || want, name };
  }

  /** From / Reply-To / name on the workspace's own account: the asked-for From, else the saved one (its provider checks it). */
  function ownSender(own, from, replyTo) {
    const want = emailKey(from);
    return { from: want && isValidEmail(want) ? want : emailKey(own.from) || "", replyTo: replyTo || own.replyTo || null, name: own.name || undefined };
  }
  const ownPacers = new Map();
  const ownPacer = (accountId) => {
    if (!ownPacers.has(accountId)) ownPacers.set(accountId, createPacer(Number(env.EMAIL_OWN_MAX_RATE) || 5));
    if (ownPacers.size > 1000) ownPacers.delete(ownPacers.keys().next().value);
    return ownPacers.get(accountId);
  };

  async function claim(row, key) {
    if (!key) {
      await pool.query(
        `INSERT INTO email_messages (id, sub_account_id, category, recipient_id, to_email, from_email, subject, tags, carrier) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [row.id, row.accountId, row.category, row.recipientId, row.to, row.from, row.subject, row.tags, row.carrier],
      );
      return { fresh: true, id: row.id };
    }
    const ins = await pool.query(
      `INSERT INTO email_messages (id, sub_account_id, category, idempotency_key, recipient_id, to_email, from_email, subject, tags, carrier)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
      [row.id, row.accountId, row.category, key, row.recipientId, row.to, row.from, row.subject, row.tags, row.carrier],
    );
    if (ins.rows[0]) return { fresh: true, id: row.id };
    // the key was used before: a retryable failure may go again; a sent one is the answer; a cut-off one is not resent
    const again = await pool.query("UPDATE email_messages SET status = 'sending', error = NULL, updated_at = now() WHERE idempotency_key = $1 AND status = 'retry' RETURNING id", [key]);
    if (again.rows[0]) return { fresh: true, id: again.rows[0].id };
    const { rows } = await pool.query("SELECT * FROM email_messages WHERE idempotency_key = $1", [key]);
    return { fresh: false, existing: rows[0] };
  }

  async function send(msg = {}) {
    const to = String(msg.to || "").trim();
    if (!isValidEmail(to)) throw Object.assign(new Error(`Invalid recipient email address: ${to || "(none)"}`), { isStepFailure: true });
    const subject = String(msg.subject || "").replace(/[\r\n]+/g, " ").trim().slice(0, 998) || "(no subject)";
    if (!msg.text && !msg.html) throw Object.assign(new Error("Provide text or html content."), { isStepFailure: true });
    const accountId = msg.accountId || null;
    const category = String(msg.category || msg.tags?.category || "other").slice(0, 40);
    let copies;
    try {
      copies = copyRecipients({ to, cc: msg.cc, bcc: msg.bcc });
    } catch (err) {
      throw Object.assign(err, { isStepFailure: true });
    }
    const { cc, bcc } = copies;
    const units = 1 + cc.length + bcc.length; // every recipient is one email for SES, the wallet and the sending rate
    if (!msg.skipSuppression) {
      const no = await firstSuppressed(pool, accountId, [to, ...cc, ...bcc]);
      if (no) throw suppressedError(no);
    }
    // The workspace's (or its agency's) own SES / SendGrid account carries it when one is chosen (src/email/ownProviders.js).
    const own = accountId && ownProviders ? await ownProviders.load(accountId) : null;
    if (own?.problem) throw Object.assign(new Error(`Email not sent: ${own.problem}`), { isStepFailure: true, ownAccount: true });
    if (!own) {
      await checkAccount();
      if (!sendingEnabled) throw Object.assign(new Error(PAUSED_TEXT), { retryable: true, paused: true });
      if (max24h && (await sentLast24h()) + units > max24h) {
        throw Object.assign(new Error(`Email not sent: the ${max24h.toLocaleString("en-US")} emails per 24 hours allowed by Amazon SES are used up. It is sent later.`), { retryable: true, quota: true });
      }
    }
    const replyWanted = msg.replyTo && isValidEmail(msg.replyTo) ? msg.replyTo : null;
    const sender = own ? ownSender(own, msg.from, replyWanted) : await senderFor(accountId, msg.from, replyWanted);
    if (!sender.from) throw Object.assign(new Error("Email not sent: your own email account has no From address. Set it in Settings > Email Services."), { isStepFailure: true, ownAccount: true });
    const carrier = own ? own.transport : transport;
    const id = `em_${newId()}`;
    const tags = { ...(msg.tags || {}), category, ...(accountId ? { sub_account_id: accountId } : {}), ...(msg.recipientId ? { recipient_id: msg.recipientId } : {}), message_ref: id };
    const c = await claim({ id, accountId, category, recipientId: msg.recipientId || null, to, from: sender.from, subject, tags, carrier: own ? "own" : "platform" }, msg.idempotencyKey ? String(msg.idempotencyKey).slice(0, 300) : null);
    if (!c.fresh) {
      const e = c.existing;
      if (e?.status === "sent" || e?.status === "delivered") return { id: e.provider_message_id, from: e.from_email, provider: e.provider || "ses", messageRef: e.id, duplicate: true };
      throw Object.assign(new Error("Email not sent: an earlier attempt was interrupted, so it was not sent again (it may have gone out). Use Retry to send it again."), { isStepFailure: true, interrupted: true });
    }
    const html = msg.html ? absolutizeFileLinks(msg.html, files) : null;
    // Locked / paused accounts send nothing; a platform-paid email is prepaid here (refused when the wallet cannot
    // cover it) and given back when SES refuses it (a retry is a new prepay; the refused one was given back).
    const metered = Boolean(meter && accountId && !UNMETERED.has(category));
    // the workspace's own account bills it directly: metered at 0 for reporting (whoPays "customer"), never the wallet
    const account = own ? "customer" : billingAccount;
    let ticket = null;
    if (metered) {
      try {
        ticket = await meter.checkCanSend(accountId, { service: "email", account, units, originKey: `email:${randomUUID()}` });
      } catch (err) {
        await pool.query("UPDATE email_messages SET status = 'failed', error = $2, updated_at = now() WHERE id = $1", [c.id, String(err.message || err).slice(0, 500)]).catch(() => {});
        throw Object.assign(new Error(`Email not sent: ${err.message}`), { isStepFailure: true, billing: err.code || true });
      }
    }
    if (!own) quotaCache.sent += units;
    for (let i = 0; i < units; i++) await (own ? ownPacer(accountId) : pacer).take();
    let result;
    try {
      result = await carrier.send({
        from: sender.from, fromName: msg.fromName || sender.name || msg.fromName, to, replyTo: sender.replyTo, subject, html, text: msg.text || null,
        headers: cleanMailHeaders(msg.headers), tags, attachments: Array.isArray(msg.attachments) ? msg.attachments : [],
        ...(cc.length ? { cc } : {}), ...(bcc.length ? { bcc } : {}),
      });
    } catch (err) {
      const retry = err.retryable && !err.uncertain;
      if (ticket && !err.uncertain) await meter.releaseUsage(ticket, "provider_rejected");
      await pool.query("UPDATE email_messages SET status = $2, error = $3, updated_at = now() WHERE id = $1", [c.id, retry ? "retry" : "failed", String(err.message || err).slice(0, 500)]).catch(() => {});
      throw err;
    }
    await pool.query("UPDATE email_messages SET status = 'sent', provider = $2, provider_message_id = $3, from_email = $4, updated_at = now() WHERE id = $1", [c.id, result.provider || "ses", result.id || null, result.from || sender.from]);
    if (metered) await meter.recordEmail(accountId, units, result.id || c.id, { account, ticket });
    return { id: result.id || null, from: result.from || sender.from, provider: result.provider || "ses", messageRef: c.id, account: own ? "own" : "platform" };
  }

  /**
   * The From addresses a person may pick for one message in this sub-account (Conversations composer):
   * the platform default, the workspace's saved From on a verified domain, and any address on a domain this
   * workspace (or its agency) verified; on the workspace's own SES / SendGrid account, its own From.
   */
  async function fromChoices(accountId) {
    const own = accountId && ownProviders ? await ownProviders.load(accountId).catch(() => null) : null;
    if (own && !own.problem) {
      const f = emailKey(own.from);
      return { own: true, defaultFrom: f || null, saved: f || null, domains: f ? [f.split("@")[1]] : [], name: own.name || null };
    }
    const info = accountId && senderInfo ? await senderInfo.load(accountId).catch(() => null) : null;
    const domains = [...(info?.verified || [])].sort();
    const saved = info?.fromEmail && domains.includes(info.fromEmail.split("@")[1]) ? info.fromEmail : null;
    return { own: false, defaultFrom: emailKey(defaultFrom) || null, saved, domains, name: info?.senderName || null };
  }

  /** null when `from` may be used for this sub-account (fromChoices), else why not: "invalid" | "unverified". */
  async function fromRefusal(accountId, from) {
    const want = emailKey(from);
    if (!want) return null;
    if (!isValidEmail(want)) return "invalid";
    const c = await fromChoices(accountId);
    if (want === c.defaultFrom || want === c.saved) return null;
    if (c.domains.includes(want.split("@")[1])) return null;
    return "unverified";
  }

  return {
    idempotent: true,
    fromChoices,
    fromRefusal,
    senders: senderInfo,
    ownProviders,
    provider: transport.provider || "ses",
    defaultFrom,
    send,
    pacer,
    async limits() {
      await checkAccount();
      return { max24h, ratePerSecond: pacer.rate, sentLast24h: await sentLast24h(), sendingEnabled };
    },
    /** Used by the dispatcher: is the 24-hour quota used up (it waits instead of failing every row). */
    async quotaLeft() {
      await checkAccount();
      if (!sendingEnabled) return 0;
      if (!max24h) return Infinity;
      return Math.max(0, max24h - (await sentLast24h()));
    },
  };
}
