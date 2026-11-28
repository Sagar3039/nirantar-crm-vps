/**
 * One-time code, membership access and invoices (text-to-pay).
 *
 * Send one-time code   { save_to: "custom_fields.<id>", length: 4-8, channel: "sms" | "email" | "none", message, subject }
 *   A random numeric code (crypto) is saved to the contact custom field (later steps / forms compare it) and sent by
 *   SMS or email - {{otp.code}} in the message is the code. The code itself is never written to the run log.
 * Membership access    { action: "grant" | "revoke", offer_id ("all" to revoke everything), send_welcome }
 *   growth/memberships.js grantAccess / revokeAccess for the contact's email. A grant fails the step when the
 *   account's plan has no Memberships (grantAccess skips it) or the email belongs to an unverified registration.
 * Send invoice         { title, items: [{ name, qty, price }], due_days, channels: { email, sms } }
 *   billing/payments.js: the invoice is created for the contact and sent with its payment link (SMS = text-to-pay).
 *   One invoice per step execution (a retried step finds the invoice it already made).
 */
const crypto = require("node:crypto");
const { renderTemplate } = require("../../lib/templateRender");
const contactActions = require("./contact");

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const deps = {
  memberships: () => require("../../growth/memberships"),
  deliverSms: (...a) => require("../../twilioMessaging").deliverSms(...a),
  /** The payments service, wired like wave/payments.js (email through the sub-account's email service, SMS through Twilio). */
  payments: () => {
    if (!deps._payments) {
      const { db } = require("../../lib/admin");
      const { createPaymentsService } = require("../../billing/payments");
      const { getProvider } = require("../../billing/provider");
      const { billingService } = require("../../billing/hooks");
      const { getStripeGateway } = require("../../billing/stripe");
      const notify = {
        email: ({ accountId, to, subject, html, text, replyTo, senderName, category }) => require("../../email").sendEmailInternal({ to, subject, html, text, subAccountId: accountId, replyTo, senderName, category: category || "invoice", disableTracking: true }),
        async sms({ accountId, to, message, contactId }) {
          const res = await require("../../twilioMessaging").deliverSms(accountId, { to, message, contactId: contactId || null });
          await db.collection("Activity").add({
            type: "sms", title: `SMS Sent to ${res.formattedTo || to}`, description: message, contact_id: contactId || null, sub_account_id: accountId,
            sender_name: "Payments", owner_name: "Payments", status: "sent", provider_sid: res.sid || null, direction: "outbound", automated: true,
            to_number: res.formattedTo || to, ...(res.formattedFrom ? { from_number: res.formattedFrom } : {}), source: "payments", created_date: new Date().toISOString(),
          }).catch((err) => console.warn("[automation] invoice SMS activity not logged:", err?.message));
          return res;
        },
      };
      const appUrl = () => require("../../lib/appUrls").appOrigin();
      deps._payments = createPaymentsService({ db, provider: getProvider(), billing: billingService(), stripe: getStripeGateway(), notify, appUrl });
    }
    return deps._payments;
  },
  _payments: null,
  randomCode: (length) => String(crypto.randomInt(0, 10 ** length)).padStart(length, "0"),
};

// ---- One-time code -----------------------------------------------------------------------

function otpSettings(cfg) {
  const target = String(cfg.save_to || "");
  if (!/^custom_fields\.[A-Za-z0-9_-]{1,128}$/.test(target)) return { error: "One-time code: choose the custom field to save the code in." };
  const length = Math.min(Math.max(Math.floor(Number(cfg.length) || 6), 4), 8);
  const channel = ["sms", "email", "none"].includes(cfg.channel) ? cfg.channel : "sms";
  return { target, length, channel };
}

async function renderOtp(run, H, text, code) {
  const s = String(text || "");
  const ctx = await H.mergeContextFor(run, [s]);
  return renderTemplate(s, { ...ctx, extra: { ...(ctx.extra || {}), "otp.code": code, otp_code: code } });
}

async function runOtp(cfg, run, H) {
  const { automation, contact, runId } = run;
  const s = otpSettings(cfg);
  if (s.error) H.failStep(s.error);
  const phone = String(contact.phone || "").trim();
  const email = String(contact.email || "").trim().toLowerCase();
  if (s.channel === "sms") {
    if (H.isDnd(contact, "sms")) H.failStep("Contact has Do Not Disturb enabled for SMS - code not sent.");
    if (phone.replace(/\D/g, "").length < 7) H.failStep("Contact has no valid phone number.");
  }
  if (s.channel === "email") {
    if (H.isDnd(contact, "email")) H.failStep("Contact has Do Not Disturb enabled for email - code not sent.");
    if (!EMAIL_RE.test(email)) H.failStep("Contact has no valid email address.");
  }
  const code = deps.randomCode(s.length);
  await contactActions.writeContactField(run, H, s.target, code);
  const where = contactActions.fieldLabel(s.target);
  if (s.channel === "none") return `One-time code saved to ${where}.`;
  const template = String(cfg.message || "").trim() || "Your verification code is {{otp.code}}";
  const message = (await renderOtp(run, H, template.includes("{{otp.code}}") || template.includes("{{otp_code}}") ? template : `${template} {{otp.code}}`, code)).trim();
  const label = `Automation: ${automation.name || "Workflow"}`;
  const activity = {
    contact_id: contact.id, contact_name: H.contactName(contact), sub_account_id: automation.sub_account_id, owner_email: "", owner_name: label,
    sender_id: automation.owner_uid || null, sender_name: label, sender_email: "", direction: "outbound", automated: true, status: "sent",
    automation_id: automation.id, automation_name: automation.name || "", automation_run_id: runId, created_date: new Date().toISOString(),
  };
  if (s.channel === "sms") {
    let res;
    try {
      res = await deps.deliverSms(automation.sub_account_id, { to: phone, from: cfg.from || undefined, message, fallbackFrom: true });
    } catch (err) {
      throw H.providerError(err);
    }
    await H.db.collection("Activity").add({ ...activity, type: res.isWhatsApp ? "whatsapp" : "sms", title: `SMS Sent to ${res.formattedTo}`, description: message.replace(code, "••••••"), provider_sid: res.sid, ...(res.formattedTo ? { to_number: res.formattedTo } : {}), ...(res.formattedFrom ? { from_number: res.formattedFrom } : {}) });
    return `One-time code saved to ${where} and sent by SMS to ${res.formattedTo}.`;
  }
  const subject = (await renderOtp(run, H, cfg.subject || "Your verification code", code)).replace(/[\r\n]+/g, " ").trim();
  const result = await H.sendSimpleEmail(run, { to: email, subject, text: message, category: "one_time_code" });
  await H.db.collection("Activity").add({
    ...activity, type: "email", title: subject, description: message.replace(code, "••••••"), from_email: result.from || null, email_provider: result.provider || null,
    ...(result.account && result.id ? { email_account: result.account, provider_message_id: String(result.id) } : {}),
  });
  return `One-time code saved to ${where} and emailed to ${email}.`;
}

function previewOtp(cfg, run, H) {
  const s = otpSettings(cfg);
  if (s.error) return { outcome: "would_fail", detail: s.error };
  const c = run.contact;
  if (s.channel === "sms" && (H.isDnd(c, "sms") || String(c.phone || "").replace(/\D/g, "").length < 7)) return { outcome: "would_fail", detail: "The contact can't receive an SMS (no phone number, or SMS Do Not Disturb)." };
  if (s.channel === "email" && (H.isDnd(c, "email") || !EMAIL_RE.test(String(c.email || "").trim()))) return { outcome: "would_fail", detail: "The contact can't receive an email (no address, or email Do Not Disturb)." };
  contactActions.setLocal(c, s.target, "0".repeat(s.length));
  return { outcome: "would_run", detail: `Would save a ${s.length}-digit code to ${contactActions.fieldLabel(s.target)}${s.channel === "none" ? "" : ` and send it by ${s.channel === "sms" ? "SMS" : "email"}`}.` };
}

// ---- Membership access ------------------------------------------------------------------

async function membershipTarget(cfg, run, H) {
  const action = cfg.action === "revoke" ? "revoke" : "grant";
  const email = String(run.contact.email || "").trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return { error: "Membership: the contact has no valid email address (members sign in with their email)." };
  const all = action === "revoke" && (!cfg.offer_id || cfg.offer_id === "all");
  let offer = null;
  if (!all) {
    offer = await H.loadDoc("Offer", cfg.offer_id);
    if (!offer || offer.sub_account_id !== run.automation.sub_account_id) return { error: "Membership: the offer was not found in this sub-account (it may have been deleted)." };
  }
  return { action, email, offer, all };
}

async function runMembership(cfg, run, H) {
  const t = await membershipTarget(cfg, run, H);
  if (t.error) H.failStep(t.error);
  const memberships = deps.memberships();
  const subAccount = { ...(run.subAccount || {}), id: run.automation.sub_account_id };
  try {
    if (t.action === "grant") {
      // grantAccess checks the memberships plan itself and skips (with the reason) when the account lacks it.
      const res = await memberships.grantAccess({ subAccount, offer: t.offer, email: t.email, name: H.contactName(run.contact), source: "workflow", grantedBy: null, sendWelcome: cfg.send_welcome !== false });
      if (res?.skipped) H.failStep(`Membership: access to "${t.offer.name || "the offer"}" not granted - ${res.reason || "Memberships are not available on this account's plan"}.`);
      if (res && res.newGrant === false) return `${t.email} already has access to "${t.offer.name || "the offer"}".`;
      const welcome = res?.welcome_email ? (res.welcome_email.status === "failed" ? " The welcome email could not be sent." : res.welcome_email.status === "sent" ? " Welcome email sent." : "") : "";
      return `Access to "${t.offer.name || "the offer"}" granted to ${t.email}.${welcome}`;
    }
    const q = await H.db.collection("Member").where("sub_account_id", "==", run.automation.sub_account_id).where("email", "==", t.email).limit(1).get();
    if (q.empty) return `${t.email} is not a member - nothing to revoke.`;
    const out = await memberships.revokeAccess({ accountId: run.automation.sub_account_id, memberId: q.docs[0].id, offerId: t.all ? null : t.offer.id, reason: "workflow" });
    return t.all ? `All membership access revoked for ${t.email}.` : out?.revoked ? `Access to "${t.offer.name || "the offer"}" revoked for ${t.email}.` : `${t.email} did not have access to "${t.offer.name || "the offer"}".`;
  } catch (err) {
    if (err?.isStepFailure) throw err;
    const e = new Error(`Membership: ${err?.message || "could not change access"}.`);
    e.isStepFailure = true;
    e.retryable = ["unavailable", "deadline-exceeded", "resource-exhausted", "aborted"].includes(err?.code) || /timed? ?out|unavailable/i.test(String(err?.message || ""));
    throw e;
  }
}

async function previewMembership(cfg, run, H) {
  const t = await membershipTarget(cfg, run, H);
  if (t.error) return { outcome: "would_fail", detail: t.error };
  if (t.action === "grant") return { outcome: "would_run", detail: `Would give ${t.email} access to "${t.offer.name || "the offer"}"${cfg.send_welcome !== false ? " and send the welcome email" : ""}.` };
  return { outcome: "would_run", detail: t.all ? `Would revoke all membership access for ${t.email}.` : `Would revoke access to "${t.offer.name || "the offer"}" for ${t.email}.` };
}

// ---- Invoice / text-to-pay ----------------------------------------------------------------

function invoiceItems(cfg) {
  const items = [];
  for (const i of (Array.isArray(cfg.items) ? cfg.items : []).slice(0, 50)) {
    const name = String(i?.name || "").trim();
    if (!name && (i?.price === "" || i?.price === undefined)) continue;
    const price = Number(String(i?.price ?? "").replace(/[, ]/g, ""));
    const qty = Math.round(Number(i?.qty || 1));
    if (!name) return { error: "Invoice: every item needs a name." };
    if (!Number.isFinite(price) || price < 0) return { error: `Invoice: "${name}" needs a price.` };
    if (!(qty >= 1 && qty <= 10000)) return { error: `Invoice: the quantity of "${name}" is invalid.` };
    items.push({ name: name.slice(0, 120), qty, unit_cents: Math.round(price * 100), product_id: null });
  }
  if (!items.length) return { error: "Invoice: add at least one item." };
  const total = items.reduce((n, i) => n + i.qty * i.unit_cents, 0);
  if (total < 50) return { error: "Invoice: the total must be at least 0.50." };
  return { items, total };
}

function invoiceChannels(cfg) {
  const c = cfg.channels && typeof cfg.channels === "object" ? cfg.channels : { email: true };
  return { email: c.email === true, sms: c.sms === true };
}

const money = (cents) => (cents / 100).toFixed(2);

async function invoiceTitle(cfg, run, H) {
  return (await H.renderFor(run, cfg.title || "")).trim().slice(0, 120) || "Invoice";
}

async function runInvoice(cfg, run, H, ctx, action) {
  const { automation, contact } = run;
  const it = invoiceItems(cfg);
  if (it.error) H.failStep(it.error);
  const channels = invoiceChannels(cfg);
  const email = String(contact.email || "").trim().toLowerCase();
  if (channels.email && !EMAIL_RE.test(email) && !channels.sms) H.failStep("Invoice: the contact has no valid email address.");
  if (channels.sms && String(contact.phone || "").replace(/\D/g, "").length < 7 && !channels.email) H.failStep("Invoice: the contact has no phone number for text-to-pay.");
  const svc = deps.payments();
  const sub = automation.sub_account_id;
  const key = `wf_${run.runId}_${action?.id || "invoice"}_${Number(run.jumps) || 0}`;
  const existing = await H.db.collection("PayInvoice").where("automation_key", "==", key).limit(1).get();
  let inv;
  if (!existing.empty) {
    inv = { id: existing.docs[0].id, ...existing.docs[0].data() };
    if (inv.account_id && inv.account_id !== sub) H.failStep("Invoice: a different account owns this invoice.");
  } else {
    const dueDays = Math.min(Math.max(Math.round(Number(cfg.due_days) || 0), 0), 365);
    const today = new Date().toISOString().slice(0, 10);
    try {
      inv = await svc.save("invoice", sub, {
        customer_name: H.contactName(contact), customer_email: EMAIL_RE.test(email) ? email : "", customer_phone: /^\+?[\d\s().-]{6,30}$/.test(String(contact.phone || "").trim()) ? String(contact.phone).trim() : "",
        contact_id: contact.id, title: await invoiceTitle(cfg, run, H), items: it.items,
        issue_date: today, due_date: new Date(Date.now() + dueDays * 86400000).toISOString().slice(0, 10),
      });
    } catch (err) {
      H.failStep(`Invoice not created: ${err?.message || "the payments service refused it"}.`);
    }
    await H.db.collection("PayInvoice").doc(inv.id).update({ automation_key: key, automation_id: automation.id, automation_run_id: run.runId, source: "workflow" });
  }
  if (!channels.email && !channels.sms) return `Invoice ${inv.number || inv.id} for ${money(inv.total_cents ?? it.total)} created (not sent).`;
  let out;
  try {
    out = await svc.invoiceAction(sub, inv.id, "send", { channels });
  } catch (err) {
    H.failStep(`Invoice ${inv.number || inv.id} created but not sent: ${err?.message || "send failed"}.`);
  }
  if (out?.already_sent) return `Invoice ${inv.number || inv.id} was already sent.`;
  const d = out?.delivery || {};
  const okVia = [d.email?.ok ? `email to ${d.email.to}` : "", d.sms?.ok ? `SMS to ${d.sms.to}` : ""].filter(Boolean);
  const errors = [d.email && !d.email.ok ? `email: ${d.email.error}` : "", d.sms && !d.sms.ok ? `SMS: ${d.sms.error}` : ""].filter(Boolean);
  if (!okVia.length) H.failStep(`Invoice ${inv.number || inv.id} was created but could not be delivered (${errors.join("; ")}). Send it again from Payments → Invoices.`);
  return `Invoice ${inv.number || inv.id} for ${money(inv.total_cents ?? it.total)} sent by ${okVia.join(" and ")}.${errors.length ? ` Not sent: ${errors.join("; ")}.` : ""}`;
}

async function previewInvoice(cfg, run, H) {
  const it = invoiceItems(cfg);
  if (it.error) return { outcome: "would_fail", detail: it.error };
  const channels = invoiceChannels(cfg);
  const how = [channels.email ? "email" : "", channels.sms ? "SMS (text-to-pay)" : ""].filter(Boolean).join(" and ") || "nobody (created only)";
  return { outcome: "would_run", detail: `Would create "${await invoiceTitle(cfg, run, H)}" for ${money(it.total)} and send it by ${how}.` };
}

module.exports = { deps, otpSettings, runOtp, previewOtp, runMembership, previewMembership, invoiceItems, runInvoice, previewInvoice };
