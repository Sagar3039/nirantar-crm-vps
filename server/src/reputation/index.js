/**
 * Reputation on the VPS (docs/vps/APPS.md): port of functions/src/growth/reputation.js on the apps document store
 * (Review, ReviewRequest, ReputationSettings tables of 953_apps_reputation.sql). Same texts, defaults and checks:
 *   POST /v1/callables/sendReviewRequest       { accountId, contactIds[] (<= 200), channel: sms | email }   marketing edit
 *   POST /v1/callables/saveReputationSettings  { accountId, settings, rotateToken? }                       marketing edit
 *   GET  /v1/accounts/:a/reviews  POST  PATCH/DELETE /:id   (firestore.rules Review: module "general")
 *   GET  /v1/accounts/:a/review-requests, GET /v1/accounts/:a/reputation-settings
 *   GET  /v1/public/reviews/:accountId/:token.json | .js   (the review widget; approved reviews only)
 * Each request: SMS through conversations deliverSms or email through the SES service (a campaign_recipients row
 * with an unsubscribe link, so bounces / unsubscribes find the contact), an outbound `activities` row, a ReviewRequest.
 * A review saved through the API with a contact (or the reviewer's email) is the workflow trigger review_received
 * (crm_workflow_event, once per review). Workflow step send_review_request.
 */
import { randomBytes, timingSafeEqual as tse } from "node:crypto";
import { appStore, registerCollections } from "../apps/store.js";
import { withTx } from "../db/tx.js";
import { hit } from "../lib/rateLimit.js";
import { isId, newId } from "../lib/ids.js";
import { createMarketingContext } from "../email/register.js";
import { instrumentEmail, unsubscribeHeaders, newToken } from "../email/tracking.js";
import { createConversationsContext } from "../conversations/context.js";
import { deliverSms } from "../conversations/send.js";
import { insertActivity } from "../conversations/repo.js";
import { engine, render as R } from "../workflows/engine.js";
import { registerWorkflowAction } from "../workflows/actions.js";
import { failStep, displayName } from "../workflows/model.js";
import { userCanAccessSubAccount, loadUser } from "../workflows/context.js";
import { automatedSendsOff } from "../workflows/services.js";
import { mergeContextOf } from "../documents/index.js";
import { getSubAccountDoc } from "../repo/tenancy.js";
import { contactDoc } from "../lib/contactModel.js";

registerCollections({ Review: "app_reviews", ReviewRequest: "app_review_requests", ReputationSettings: "app_reputation_settings" });

export const MAX_CONTACTS = 200;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const DEFAULT_SMS = "Hi {{first_name}}, thanks for choosing {{location.name}}! Would you leave us a quick review? {{review_link}}";
export const DEFAULT_SUBJECT = "How did we do, {{first_name}}?";
export const DEFAULT_EMAIL = "Hi {{first_name}},\n\nThank you for choosing {{location.name}}. Your feedback helps us and others - would you take a minute to leave a review?\n\n{{review_link}}\n\nThank you!";
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function isHttpUrl(value) {
  try {
    const u = new URL(String(value));
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}
const contactName = (c) => `${c?.first_name || ""} ${c?.last_name || ""}`.trim() || c?.email || c?.phone || "Contact";
const isDnd = (contact, channel) => Boolean(contact?.dnd_settings?.all || contact?.dnd_settings?.[channel]);

/** The link customers are sent to: a custom review link wins over the Google review URL. */
export function reviewLinkOf(settings) {
  const custom = String(settings?.review_link || "").trim();
  if (isHttpUrl(custom)) return custom;
  const google = String(settings?.google_review_url || "").trim();
  return isHttpUrl(google) ? google : "";
}
function textToHtml(text) {
  const linked = esc(text).replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])/g, '<a href="$1">$1</a>');
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;white-space:pre-wrap">${linked}</div>`;
}

const services = new WeakMap();

export function reputationService(pool, config = {}, env = process.env) {
  const byConfig = services.get(pool) || new WeakMap();
  services.set(pool, byConfig);
  if (byConfig.has(config)) return byConfig.get(config);
  const store = appStore(pool);
  const mk = createMarketingContext({ pool, config, env });
  let conversations = null;
  const deps = {
    sendSms: (accountId, { to, message }) => {
      conversations ||= createConversationsContext({ pool, config });
      return deliverSms(conversations, accountId, { to, message });
    },
    email: mk.email,
    apiUrl: mk.apiUrl,
    ...(config.reputationDeps || {}),
  };

  async function loadSettings(accountId) {
    const snap = await store.collection("ReputationSettings").doc(accountId).get();
    return snap.exists ? snap.data() : {};
  }

  function renderText(template, contact, subAccount, link, sentBy, accountId) {
    const withLink = String(template || "").replace(/\{\{\s*review_link\s*\}\}/gi, link);
    const user = sentBy ? { name: sentBy.name, email: sentBy.email } : {};
    return R.renderTemplate(withLink, mergeContextOf({ subAccountId: accountId, subAccount, contact, user }));
  }

  async function sendEmail({ accountId, contact, to, subject, text }) {
    if (!deps.email) throw Object.assign(new Error("Email isn't set up for this account yet."), { providerUnavailable: true });
    const id = `rr${newId()}`;
    const unsubToken = newToken();
    const mail = instrumentEmail({ html: textToHtml(text), text, recipientId: id, unsubToken, apiUrl: deps.apiUrl, track: false });
    await pool.query(
      `INSERT INTO campaign_recipients (id, campaign_id, parent_collection, sub_account_id, contact_id, channel, email, contact_name, status, unsub_token, subject, email_account)
       VALUES ($1, 'review_request', 'ReviewRequest', $2, $3, 'email', $4, $5, 'pending', $6, $7, 'platform')`,
      [id, accountId, contact.id, to, contactName(contact), unsubToken, subject],
    );
    try {
      const sent = await deps.email.send({
        accountId, to, subject, html: mail.html, text: mail.text, headers: unsubscribeHeaders(deps.apiUrl, unsubToken), category: "review_request", tags: { recipient_id: id, category: "review_request" }, recipientId: id,
      });
      await pool.query("UPDATE campaign_recipients SET status = 'sent', provider = $2, provider_message_id = $3, sent_at = now(), updated_at = now() WHERE id = $1", [id, sent.provider || "ses", sent.id || null]);
      return { provider: sent.provider || "ses", from: sent.from || null, id: sent.id || null, account: "platform", recipientId: id };
    } catch (err) {
      await pool.query("UPDATE campaign_recipients SET status = 'failed', error = $2, updated_at = now() WHERE id = $1", [id, String(err?.message || "Send failed.").slice(0, 300)]).catch(() => null);
      throw err;
    }
  }

  /** One review request; never throws for per-contact problems (logged as a ReviewRequest skipped / failed). */
  async function sendToContact({ accountId, subAccount, contact, channel, sentBy = null, source = "manual", automationId = null, settings: pre = null }) {
    const now = new Date().toISOString();
    const ch = channel === "email" ? "email" : "sms";
    const log = async (status, reason, extra = {}) => {
      const ref = await store.collection("ReviewRequest").add({
        sub_account_id: accountId, agency_id: subAccount?.agency_id || null, contact_id: contact?.id || null, contact_name: contactName(contact), channel: ch, status,
        reason: reason || null, source, automation_id: automationId || null, sent_by: sentBy?.uid || null, sent_by_name: sentBy?.name || null, created_at: now, ...extra,
      });
      return ref.id;
    };
    if (!contact || contact.sub_account_id !== accountId) return { ok: false, reason: "Contact not found in this sub-account." };
    const settings = pre || (await loadSettings(accountId));
    const link = reviewLinkOf(settings);
    if (!link) {
      const reason = "No review link set. Add your Google review URL in Reputation → Settings.";
      return { ok: false, reason, requestId: await log("failed", reason) };
    }
    if (isDnd(contact, ch)) {
      const reason = `Contact has Do Not Disturb on for ${ch === "sms" ? "SMS" : "email"}.`;
      return { ok: false, reason, requestId: await log("skipped", reason) };
    }
    try {
      let activity;
      if (ch === "sms") {
        const phone = String(contact.phone || "").trim();
        if (phone.replace(/\D/g, "").length < 7) {
          const reason = "Contact has no valid phone number.";
          return { ok: false, reason, requestId: await log("skipped", reason) };
        }
        const message = renderText(settings.sms_template || DEFAULT_SMS, contact, subAccount, link, sentBy, accountId).trim();
        const { sid, formattedTo, formattedFrom, isWhatsApp } = await deps.sendSms(accountId, { to: phone, message });
        activity = { type: isWhatsApp ? "whatsapp" : "sms", title: `Review request sent to ${String(formattedTo || phone).replace("whatsapp:", "")}`, body: message, status: "sent", provider_sid: sid || null, to_number: formattedTo || phone, from_number: formattedFrom || null };
      } else {
        const to = String(contact.email || "").trim();
        if (!EMAIL_REGEX.test(to)) {
          const reason = "Contact has no valid email address.";
          return { ok: false, reason, requestId: await log("skipped", reason) };
        }
        const subject = renderText(settings.email_subject || DEFAULT_SUBJECT, contact, subAccount, link, sentBy, accountId).replace(/\s+/g, " ").trim() || "Leave us a review";
        const text = renderText(settings.email_template || DEFAULT_EMAIL, contact, subAccount, link, sentBy, accountId);
        const r = await sendEmail({ accountId, contact, to, subject, text });
        activity = { type: "email", title: subject, body: text, status: "sent", data: { email_provider: r.provider, from_email: r.from, email_account: r.account, campaign_recipient_id: r.recipientId, ...(r.id ? { provider_message_id: String(r.id) } : {}) } };
      }
      await insertActivity(pool, {
        sub_account_id: accountId, agency_id: subAccount?.agency_id || null, contact_id: contact.id, type: activity.type, direction: "outbound", status: activity.status,
        title: activity.title, body: activity.body, provider_sid: activity.provider_sid || null, to_number: activity.to_number || null, from_number: activity.from_number || null, sender_id: sentBy?.uid || null,
        data: {
          ...(activity.data || {}), description: activity.body, contact_name: contactName(contact), owner_email: sentBy?.email || "", owner_name: sentBy?.name || "Review request",
          sender_name: sentBy?.name || "Review request", sender_email: sentBy?.email || "", automated: source !== "manual", review_request: true, ...(automationId ? { automation_id: automationId } : {}),
        },
      });
      const requestId = await log("sent", null, { review_link: link });
      await pool.query("UPDATE contacts SET extra = extra || jsonb_build_object('last_review_request_at', $3::text) WHERE sub_account_id = $1 AND id = $2", [accountId, contact.id, now]).catch(() => null);
      return { ok: true, requestId };
    } catch (err) {
      const reason = err?.message || "Send failed.";
      const stop = ch === "email" && (err?.providerUnavailable || err?.quota);
      return { ok: false, reason, ...(stop ? { stop: true } : {}), requestId: await log("failed", reason) };
    }
  }

  /** The widget's JSON (approved reviews over the minimum rating), or null for an unknown / switched-off widget. */
  async function widgetReviews(accountId, token) {
    if (!accountId || !token || accountId.length > 128 || token.length > 128) return null;
    const settings = await loadSettings(accountId);
    const a = Buffer.from(String(settings.widget_token || ""));
    const b = Buffer.from(String(token));
    if (!settings.widget_enabled || !settings.widget_token || a.length !== b.length || !tse(a, b)) return null;
    const min = Number(settings.widget_min_rating) || 4;
    const { rows } = await pool.query("SELECT doc FROM app_reviews WHERE parent_id = '' AND sub_account_id = $1", [accountId]);
    const reviews = rows.map((r) => r.doc)
      .filter((r) => ["approved", "published", "responded"].includes(r.status) && r.hide_from_widget !== true && Number(r.rating) >= min)
      .sort((x, y) => String(y.review_date || y.created_at || "").localeCompare(String(x.review_date || x.created_at || "")))
      .slice(0, 50)
      .map((r) => ({
        reviewer_name: String(r.reviewer_name || "").slice(0, 80), rating: Math.min(Math.max(Math.round(Number(r.rating) || 0), 1), 5), text: String(r.review_text || "").slice(0, 1000),
        platform: String(r.platform || "").slice(0, 20), date: String(r.review_date || r.created_at || "").slice(0, 10), reply: r.reply ? String(r.reply).slice(0, 1000) : null,
      }));
    const average = reviews.length ? Math.round((reviews.reduce((s, r) => s + r.rating, 0) / reviews.length) * 10) / 10 : null;
    return { reviews, count: reviews.length, average };
  }

  const svc = { loadSettings, sendToContact, widgetReviews, store };
  byConfig.set(config, svc);
  return svc;
}

/** review_received for one review (engine.reviewReceivedEvent), once per review id. */
export async function emitReviewReceived(pool, reviewId, review, actor = { type: "system", source: "reputation" }) {
  const e = engine.reviewReceivedEvent(reviewId, review);
  if (!e || (!e.contactId && !e.contactEmail)) return false;
  await withTx(pool, actor, (tx) => tx.query("SELECT crm_workflow_event($1, $2, $3, $4, $5, $6, $7)", [
    e.subAccountId, e.type, e.contactId, e.payload, { collection: "Review", id: reviewId }, `review_received:${reviewId}`, e.contactId ? null : e.contactEmail,
  ]));
  return true;
}

function widgetScript(jsonUrl) {
  return `(function(){var U=${JSON.stringify(jsonUrl).replace(/</g, "\\u003c")};
function e(s){return String(s==null?"":s).replace(/[&<>"']/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]})}
function stars(n){var s="";for(var i=0;i<5;i++)s+=i<n?"\\u2605":"\\u2606";return s}
fetch(U).then(function(r){return r.json()}).then(function(d){var els=document.querySelectorAll("[data-nirantar-reviews]");
var h='<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#0f172a">';
if(d.average)h+='<div style="font-weight:600;margin-bottom:8px">'+e(d.average)+' / 5 \\u00b7 '+e(d.count)+' reviews</div>';
(d.reviews||[]).forEach(function(r){h+='<div style="border:1px solid #e2e8f0;border-radius:10px;padding:12px;margin:8px 0"><div style="color:#f59e0b">'+stars(r.rating)+'</div><div style="font-weight:600;margin:4px 0">'+e(r.reviewer_name)+'</div><div style="line-height:1.5">'+e(r.text)+'</div>'+(r.reply?'<div style="margin-top:8px;padding-left:10px;border-left:2px solid #e2e8f0;color:#475569">'+e(r.reply)+'</div>':'')+'</div>'});
h+='</div>';for(var i=0;i<els.length;i++)els[i].innerHTML=h}).catch(function(){});})();`;
}

export function reputationPublicRoutes(app, { pool, config = {} }) {
  app.get("/v1/public/reviews/:accountId/:file", async (req, reply) => {
    reply.header("access-control-allow-origin", "*");
    const m = /^([A-Za-z0-9]+)(?:\.(json|js))?$/.exec(String(req.params.file || ""));
    if (!m) return reply.code(404).send({ error: "Widget not found." });
    const [, token, ext = "json"] = m;
    const data = await reputationService(pool, config).widgetReviews(String(req.params.accountId), token);
    if (!data) return reply.code(404).send({ error: "Widget not found." });
    reply.header("cache-control", "public, max-age=300");
    if (ext === "js") {
      const base = String(config.publicApiUrl || "").replace(/\/+$/, "");
      const url = `${base}/v1/public/reviews/${encodeURIComponent(req.params.accountId)}/${token}.json`;
      return reply.type("application/javascript; charset=utf-8").send(widgetScript(url));
    }
    return data;
  });
}

const REVIEW_SERVER_KEYS = ["id", "sub_account_id", "agency_id"];

export function reputationRoutes(api, { pool, guard, HttpError, config = {} }) {
  const svc = () => reputationService(pool, config);
  const MARKETING_EDIT = { module: "marketing", action: "edit" };
  const sentByOf = (ctx) => ({ uid: ctx.uid, email: ctx.profile?.email || "", name: ctx.profile?.display_name || ctx.profile?.name || ctx.profile?.full_name || "" });

  api.post("/callables/sendReviewRequest", async (req) => {
    const d = req.body || {};
    const ctx = await guard(req, d.accountId, MARKETING_EDIT);
    const channel = d.channel === "email" ? "email" : d.channel === "sms" ? "sms" : null;
    if (!channel) throw new HttpError(400, "invalid-argument", "Choose SMS or email.");
    const ids = Array.from(new Set((Array.isArray(d.contactIds) ? d.contactIds : []).map(String).filter(Boolean)));
    if (!ids.length) throw new HttpError(400, "invalid-argument", "Select at least one contact.");
    if (ids.length > MAX_CONTACTS) throw new HttpError(400, "invalid-argument", `Send to at most ${MAX_CONTACTS} contacts at once.`);
    const r = await hit(pool, channel, ctx.accountId, 60);
    if (!r.ok) throw new HttpError(429, "resource-exhausted", "Too many messages a minute from this sub-account. Try again in a moment.");
    const subAccount = (await getSubAccountDoc(pool, ctx.accountId)) || { id: ctx.accountId };
    const settings = await svc().loadSettings(ctx.accountId);
    if (!reviewLinkOf(settings)) throw new HttpError(409, "failed-precondition", "Add your review link in Reputation → Settings first.");
    const sentBy = sentByOf(ctx);
    const { rows } = await pool.query("SELECT * FROM contacts WHERE sub_account_id = $1 AND id = ANY($2::text[]) AND deleted_at IS NULL", [ctx.accountId, ids]);
    const byId = new Map(rows.map((c) => [c.id, contactDoc(c)]));
    const out = { sent: 0, failed: 0, skipped: 0, results: [] };
    for (const id of ids) {
      const contact = byId.get(id);
      if (!contact) { out.skipped++; out.results.push({ contactId: id, ok: false, reason: "Contact not found." }); continue; }
      const res = await svc().sendToContact({ accountId: ctx.accountId, subAccount, contact, channel, sentBy, source: "manual", settings });
      if (res.ok) out.sent++;
      else if (/do not disturb|no valid/i.test(res.reason || "")) out.skipped++;
      else out.failed++;
      out.results.push({ contactId: id, ...res });
      if (res.stop) {
        if (!out.sent) throw new HttpError(409, "failed-precondition", res.reason);
        return { ...out, stopped: true, message: res.reason };
      }
    }
    return out;
  });

  api.post("/callables/saveReputationSettings", async (req) => {
    const d = req.body || {};
    const ctx = await guard(req, d.accountId, MARKETING_EDIT);
    const s = d.settings || {};
    const str = (v, max) => String(v ?? "").slice(0, max);
    for (const key of ["google_review_url", "review_link"]) if (s[key] && !isHttpUrl(s[key])) throw new HttpError(400, "invalid-argument", "Review links must start with http:// or https://.");
    const current = await svc().loadSettings(ctx.accountId);
    const next = {
      sub_account_id: ctx.accountId, agency_id: ctx.subAccount?.agency_id || null,
      google_review_url: str(s.google_review_url, 500).trim(), review_link: str(s.review_link, 500).trim(),
      sms_template: str(s.sms_template, 1000), email_subject: str(s.email_subject, 200), email_template: str(s.email_template, 5000),
      widget_enabled: Boolean(s.widget_enabled), widget_min_rating: Math.min(Math.max(Number(s.widget_min_rating) || 4, 1), 5),
      widget_token: d.rotateToken || !current.widget_token ? randomBytes(16).toString("hex") : current.widget_token,
      updated_at: new Date().toISOString(),
    };
    await svc().store.collection("ReputationSettings").doc(ctx.accountId).set(next);
    return { success: true, settings: next };
  });

  api.get("/accounts/:accountId/reputation-settings", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "marketing", action: "view" });
    return { settings: await svc().loadSettings(ctx.accountId) };
  });
  api.get("/accounts/:accountId/review-requests", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "marketing", action: "view" });
    const { rows } = await pool.query("SELECT id, doc FROM app_review_requests WHERE parent_id = '' AND sub_account_id = $1 ORDER BY created_at DESC LIMIT 500", [ctx.accountId]);
    return { requests: rows.map((r) => ({ id: r.id, ...r.doc })) };
  });

  const getReview = async (accountId, id) => {
    if (!isId(id)) throw new HttpError(400, "invalid-argument", "A valid id is required.");
    const { rows } = await pool.query("SELECT doc FROM app_reviews WHERE parent_id = '' AND id = $1 AND sub_account_id = $2", [id, accountId]);
    if (!rows[0]) throw new HttpError(404, "not-found", "Review not found.");
    return rows[0].doc;
  };
  const body = (b) => {
    if (!b || typeof b !== "object" || Array.isArray(b)) throw new HttpError(400, "invalid-argument", "A JSON object is required.");
    const out = { ...b };
    for (const k of REVIEW_SERVER_KEYS) delete out[k];
    return out;
  };
  api.get("/accounts/:accountId/reviews", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "general", action: "view" });
    const { rows } = await pool.query("SELECT id, doc FROM app_reviews WHERE parent_id = '' AND sub_account_id = $1 ORDER BY created_at DESC LIMIT 2000", [ctx.accountId]);
    return { reviews: rows.map((r) => ({ id: r.id, ...r.doc })) };
  });
  api.post("/accounts/:accountId/reviews", async (req, reply) => {
    const ctx = await guard(req, req.params.accountId, { module: "general", action: "create" });
    const id = newId();
    const now = new Date().toISOString();
    const doc = { created_at: now, ...body(req.body), sub_account_id: ctx.accountId, agency_id: ctx.subAccount?.agency_id || null, created_by: ctx.uid, updated_at: now };
    await svc().store.collection("Review").doc(id).set(doc);
    await emitReviewReceived(pool, id, doc, ctx.actor);
    reply.code(201);
    return { id };
  });
  api.patch("/accounts/:accountId/reviews/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "general", action: "edit" });
    await getReview(ctx.accountId, req.params.id);
    await svc().store.collection("Review").doc(req.params.id).update({ ...body(req.body), updated_at: new Date().toISOString() });
    return { ok: true };
  });
  api.delete("/accounts/:accountId/reviews/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "general", action: "delete" });
    await getReview(ctx.accountId, req.params.id);
    await svc().store.collection("Review").doc(req.params.id).delete();
    return { ok: true };
  });
}

/** Workflow step send_review_request { channel: sms | email } (runner.js actionSendReviewRequest). */
export function sendReviewRequestAction(pool, config = {}, env = process.env) {
  return {
    external: true,
    idempotent: false,
    prepare(x) {
      if (automatedSendsOff(env)) failStep("Automated review requests are turned off in this environment (AUTOMATED_SENDS=off, staging) - nothing was sent.");
      return { channel: x.cfg.channel === "email" ? "email" : "sms" };
    },
    async send(x, { channel }) {
      const { automation, contact, subAccount } = x.run;
      const owner = automation.owner_uid ? await loadUser(x.db, automation.owner_uid) : null;
      const sentBy = owner && userCanAccessSubAccount(owner, subAccount) ? { uid: automation.owner_uid, name: displayName(owner), email: owner.email || "" } : null;
      const result = await reputationService(pool, config, env).sendToContact({ accountId: automation.sub_account_id, subAccount, contact, channel, sentBy, source: "workflow", automationId: automation.id });
      if (!result?.ok) failStep(`Review request not sent: ${result?.reason || "unknown reason"}.`);
      return result;
    },
    record(tx, x, { channel }) {
      return `Review request sent by ${channel === "email" ? "email" : "SMS"}.`;
    },
    async preview(x) {
      const channel = x.cfg.channel === "email" ? "email" : "sms";
      const settings = await reputationService(pool, config, env).loadSettings(x.run.automation.sub_account_id);
      if (!reviewLinkOf(settings)) return { outcome: "would_fail", detail: "Review request not sent: No review link set. Add your Google review URL in Reputation → Settings." };
      if (isDnd(x.run.contact, channel)) return { outcome: "would_fail", detail: `Contact has Do Not Disturb on for ${channel === "sms" ? "SMS" : "email"}.` };
      return { outcome: "would_run", detail: `Would send a review request by ${channel === "email" ? "email" : "SMS"}.` };
    },
  };
}

export function registerReputationWorkflow(pool, config, env) {
  registerWorkflowAction(engine.ACTION_TYPES.SEND_REVIEW_REQUEST, sendReviewRequestAction(pool, config, env));
}

/** Record loader for review_received (collection "Review"). */
export async function loadReviewRecord(db, accountId, id) {
  const { rows } = await db.query("SELECT doc FROM app_reviews WHERE parent_id = '' AND id = $1 AND sub_account_id = $2", [id, accountId]);
  return rows[0] ? { id, ...rows[0].doc } : null;
}

