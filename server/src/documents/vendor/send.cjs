/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/documents/send.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Documents & Contracts - the team's side: send a draft, void, remind, copy a signing link, and the workflow action's
 * "create from a template and send" (see ./context.js for the dependencies).
 *
 *   send({ accountId, documentId, origin, sender })                -> { status: "sent", sent, failed? }
 *   voidDocument({ accountId, documentId, reason, actor, notify }) -> { status: "voided", notified? }
 *   remind({ accountId, documentId, recipientId?, actor, auto })   -> { reminded }
 *   signingLink({ accountId, documentId, recipientId, origin, actor }) -> { url }
 *   sendFromTemplate({ accountId, templateId, contact, company, channel, expiresDays, automation, sender })
 *   previewFromTemplate(same)                                       -> { name, issues, recipients }   (writes nothing)
 *
 * Send: the draft is cleaned (known block types, sanitized rich text, capped values), its merge tags are resolved for
 * the document's contact / sub-account / sender, every recipient whose turn it is gets a fresh link (sequential: only
 * the first signers; the next ones when the previous signer signs) and is emailed / texted. Only sha256(token) is kept.
 */
const M = require("./model.cjs") /* VPS: was ./model */;

function createSending(ctx) {
  const { pre, bad } = ctx;
  const render = (text, mctx, html) => require("../../workflows/vendor/templateRender.cjs") /* VPS: was ../lib/templateRender */.renderTemplate(text, mctx, html ? { escape: M.escapeHtml } : {});

  /** The document's opportunity for {{opportunity.*}} (Deal, else a legacy Opportunity) with its pipeline name. */
  async function opportunityFor(accountId, opportunityId) {
    if (!opportunityId) return null;
    const opp = (await ctx.loadDoc("Deal", opportunityId)) || (await ctx.loadDoc("Opportunity", opportunityId));
    if (!opp || opp.sub_account_id !== accountId) return null;
    const pipeline = opp.pipeline_id ? await ctx.loadDoc("Pipeline", opp.pipeline_id) : null;
    return { ...opp, pipeline_name: pipeline && pipeline.sub_account_id === accountId ? pipeline.name || "" : "" };
  }

  /** Cleans and checks a draft for sending; resolves merge tags. -> { issues } | { issues: [], patch, contactCache } */
  async function prepare(accountId, doc, sender, sub) {
    const issues = [];
    const roles = M.cleanRoles(doc.roles);
    let blocks = M.cleanBlocks(doc.blocks);
    const recipients = M.cleanRecipients(doc.recipients);
    const roleIds = new Set(roles.map((r) => r.id));
    if (!recipients.length) issues.push("Add at least one recipient.");
    if ((doc.recipients || []).length > M.LIMITS.recipients) issues.push(`A document can have up to ${M.LIMITS.recipients} recipients.`);
    if (recipients.some((r) => !roleIds.has(r.role_id))) issues.push("Every recipient needs a role from this document.");
    const perRole = new Map();
    for (const r of recipients) perRole.set(r.role_id, (perRole.get(r.role_id) || 0) + 1);
    if ([...perRole.values()].some((n) => n > 1)) issues.push("Each role can have only one recipient.");
    if (M.fieldsOf(blocks).some((f) => !roleIds.has(f.role_id))) issues.push("A field is assigned to a role that is no longer in this document.");

    let expiresAt = null;
    if (doc.expires_at) {
      const at = Date.parse(doc.expires_at);
      if (!Number.isFinite(at)) issues.push("Pick a valid expiry date.");
      else if (at <= ctx.nowMs()) issues.push("Pick an expiry date in the future.");
      else expiresAt = new Date(at).toISOString();
    }

    const contactCache = new Map();
    let contact = null;
    if (doc.contact_id) {
      contact = await ctx.loadContact(accountId, String(doc.contact_id));
      if (!contact) issues.push("The contact on this document no longer exists.");
      else contactCache.set(contact.id, contact);
    }
    // A recipient's contact must belong to this sub-account (it decides DND and the workflow contact).
    for (const r of recipients) {
      if (!r.contact_id) continue;
      if (!contactCache.has(r.contact_id)) contactCache.set(r.contact_id, await ctx.loadContact(accountId, r.contact_id).catch(() => null));
      if (!contactCache.get(r.contact_id)) r.contact_id = null;
    }

    const payment = M.cleanPayment(doc.payment);
    const base = {
      ...doc,
      name: M.str(doc.name, M.LIMITS.name),
      kind: M.DOCUMENT_KINDS.includes(doc.kind) ? doc.kind : "other",
      blocks, roles, recipients,
      signing_order: doc.signing_order === "sequential" ? "sequential" : "parallel",
      payment,
      field_values: {},
    };
    issues.push(...M.sendIssues(base));
    if (payment.enabled && !M.invoiceDraftFor(base)) issues.push("Payment after signing needs a pricing total above zero.");
    if (issues.length) return { issues: Array.from(new Set(issues)) };

    let name = base.name;
    let message = M.str(doc.message, M.LIMITS.message);
    const texts = M.mergeTexts({ ...base, message });
    if (texts.length) {
      const user = sender?.profile ? { ...sender.profile, name: sender.name || sender.profile.name, email: sender.email || sender.profile.email } : undefined;
      const opportunity = texts.some((t) => /\{\{\s*opportunity\./i.test(t)) ? await opportunityFor(accountId, doc.opportunity_id) : null;
      const mctx = await ctx.dep("mergeContext")({ subAccountId: accountId, subAccount: sub || null, contact: contact ? { ...contact } : null, user, texts, opportunity, db: ctx.db() });
      blocks = M.resolveBlocks(blocks, (t, { html }) => render(t, mctx, html));
      name = M.str(render(name, mctx, false), M.LIMITS.name) || base.name;
      message = M.str(render(message, mctx, false), M.LIMITS.message);
    }
    return {
      issues: [],
      contactCache,
      patch: {
        name, kind: base.kind, blocks: M.toStoredBlocks(blocks), roles, recipients, signing_order: base.signing_order, expires_at: expiresAt,
        reminders: M.cleanReminders(doc.reminders), payment, message,
        contact_id: contact ? contact.id : null,
      },
    };
  }

  async function send({ accountId, documentId, origin, sender = {} }) {
    const base = M.cleanOrigin(origin);
    if (!base) throw bad("The app address is not valid. Reload the page and try again.");
    const { ref, id, doc } = await ctx.loadOwned(accountId, documentId);
    if (doc.status !== "draft") throw pre("This document was already sent.", "already_sent");
    const fingerprint = M.draftFingerprint(doc);
    const sub = await ctx.loadSub(accountId);
    const prep = await prepare(accountId, doc, sender, sub);
    if (prep.issues.length) throw pre(prep.issues.join(" "), "send_issues");

    const at = ctx.iso();
    const pending = { ...doc, ...prep.patch };
    const outbox = [];
    const recipients = prep.patch.recipients.map((r) => {
      if (!M.notifiedAtSend(pending, r)) return r;
      const t = M.withNewToken({ ...r, status: "sent", sent_at: at }, { keep: false });
      outbox.push({ id: r.id, token: t.token });
      return t.recipient;
    });
    const patch = {
      ...prep.patch,
      recipients,
      token_hashes: M.allTokenHashes(recipients),
      status: "sent",
      sent_at: at,
      sent_by: sender.uid || null,
      sent_by_name: String(sender.name || "").slice(0, 120),
      signing_origin: base,
      field_values: {},
      final_hash: null,
      completed_at: null,
      voided_at: null,
      void_reason: null,
      declined_at: null,
      decline_reason: null,
      expired_at: null,
      viewed_at: null,
      reminder_count: 0,
      last_reminder_at: null,
      payment_pending: false,
      payment_error: null,
      updated_at: at,
    };
    await ctx.db().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const cur = snap.exists ? snap.data() : null;
      if (!cur || cur.status !== "draft") throw pre("This document was already sent.", "already_sent");
      if (M.draftFingerprint(cur) !== fingerprint) throw pre("The document changed while it was being sent. Please try again.");
      tx.update(ref, patch);
      ctx.addEvent(ctx.eventRow("sent", {
        accountId, docId: id, actorUid: sender.uid || null, at,
        detail: { recipients: outbox.length, ...(sender.automationId ? { automation_id: sender.automationId } : {}) },
      }), tx);
    });

    const sent = { ...doc, ...patch };
    const results = [];
    for (const o of outbox) {
      const recipient = recipients.find((r) => r.id === o.id);
      results.push(await ctx.deliver({
        accountId, doc: sent, recipient, url: M.signingUrl(base, o.token), kind: "request", sub,
        senderName: sender.name || "", replyTo: sender.email || null, contactCache: prep.contactCache,
      }));
    }
    const failed = ctx.failures(results);
    // Each recipient row shows what really happened (sent, or not delivered and why), not just "Sent".
    await ctx.recordDelivery(ref, results, "request", at);
    if (failed.length) await ref.update({ last_delivery: { at, failed } }).catch(() => null);
    await ctx.emitDocEvent("document_sent", id, sent);
    return { status: "sent", sent: results.filter((r) => r.ok).length, ...(failed.length ? { failed } : {}) };
  }

  async function voidDocument({ accountId, documentId, reason = "", actor = {}, notify = false }) {
    if (String(reason ?? "").trim().length > M.LIMITS.reason) throw bad(`Keep the reason under ${M.LIMITS.reason} characters.`);
    const why = M.str(reason, M.LIMITS.reason);
    const { ref, id, doc } = await ctx.loadOwned(accountId, documentId);
    if (doc.status === "voided") return { status: "voided" };
    if (doc.status === "draft") throw pre("This document hasn't been sent. Delete the draft instead.");
    if (doc.status === "completed") throw pre("A completed document can't be voided.");
    let before = null;
    await ctx.db().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const cur = snap.exists ? snap.data() : null;
      before = null;
      if (!cur || cur.status === "voided") return;
      if (cur.status === "completed") throw pre("A completed document can't be voided.");
      before = cur;
      const at = ctx.iso();
      const recipients = (cur.recipients || []).map((r) => ({ ...r, token_hash: null, prior_token_hashes: [] }));
      tx.update(ref, { status: "voided", voided_at: at, void_reason: why, recipients, token_hashes: [], payment_pending: false, updated_at: at });
      ctx.addEvent(ctx.eventRow("voided", { accountId, docId: id, actorUid: actor.uid || null, at, ...(why ? { detail: { reason: why } } : {}) }), tx);
    });
    if (!before) return { status: "voided" };
    let notified = 0;
    if (notify) {
      const sub = await ctx.loadSub(accountId);
      const doc2 = { ...before, void_reason: why };
      for (const r of (before.recipients || []).filter((x) => ["sent", "viewed", "signed"].includes(x.status))) {
        const res = await ctx.deliver({ accountId, doc: doc2, recipient: r, kind: "voided", sub });
        if (res.ok) notified += 1;
      }
    }
    return { status: "voided", ...(notify ? { notified } : {}) };
  }

  /** Signers whose turn it is and who haven't signed (optionally one of them). */
  const waitingSigners = (doc, recipientId = null) => M.signersOf(doc)
    .filter((r) => ["sent", "viewed"].includes(r.status) && M.turnOf(doc, r.id) && (!recipientId || r.id === recipientId));

  async function remind({ accountId, documentId, recipientId = null, actor = {}, auto = false }) {
    const { ref, id, doc } = await ctx.loadOwned(accountId, documentId);
    if (!M.OPEN_STATUSES.includes(doc.status)) throw pre("Only documents that are waiting for signatures can be reminded.");
    if (M.isExpired(doc, ctx.nowMs())) throw pre("This document has expired.", "expired");
    if (!doc.signing_origin) throw pre("This document has no signing link yet.");
    const nobody = () => pre(recipientId ? "That recipient has nothing to sign right now." : "Nobody is waiting to sign right now.", "nobody_waiting");
    if (!waitingSigners(doc, recipientId).length) throw nobody();

    let outbox = [];
    let after = null;
    await ctx.db().runTransaction(async (tx) => {
      outbox = [];
      const snap = await tx.get(ref);
      const cur = snap.exists ? snap.data() : null;
      if (!cur || !M.OPEN_STATUSES.includes(cur.status)) throw pre("Only documents that are waiting for signatures can be reminded.");
      const targets = new Set(waitingSigners(cur, recipientId).map((r) => r.id));
      if (!targets.size) throw nobody();
      const at = ctx.iso();
      const recipients = (cur.recipients || []).map((r) => {
        if (!targets.has(r.id)) return r;
        const t = M.withNewToken(r, { keep: true });
        outbox.push({ id: r.id, token: t.token });
        return t.recipient;
      });
      const count = (Number(cur.reminder_count) || 0) + 1;
      tx.update(ref, { recipients, token_hashes: M.allTokenHashes(recipients), reminder_count: count, last_reminder_at: at, updated_at: at });
      for (const r of recipients.filter((x) => targets.has(x.id))) {
        ctx.addEvent(ctx.eventRow("reminder", { accountId, docId: id, recipient: r, actorUid: actor.uid || null, at, ...(auto ? { detail: { auto: true } } : {}) }), tx);
      }
      after = { ...cur, recipients, reminder_count: count, last_reminder_at: at };
    });

    const sub = await ctx.loadSub(accountId);
    const results = [];
    for (const o of outbox) {
      const recipient = after.recipients.find((r) => r.id === o.id);
      results.push(await ctx.deliver({ accountId, doc: after, recipient, url: M.signingUrl(after.signing_origin, o.token), kind: "reminder", sub, senderName: after.sent_by_name || "" }));
    }
    await ctx.recordDelivery(ref, results, "reminder");
    const failed = ctx.failures(results);
    return { reminded: results.filter((r) => r.ok).length, ...(failed.length ? { failed } : {}) };
  }

  async function signingLink({ accountId, documentId, recipientId, origin, actor = {} }) {
    // Checked inside the transaction from the one read it makes (no separate read first: one round trip less).
    if (typeof documentId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(documentId)) throw bad("documentId is required.");
    const ref = ctx.docRef(documentId);
    const id = documentId;
    const rid = String(recipientId || "");
    let token = null;
    let base = null;
    await ctx.db().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const cur = snap.exists ? snap.data() : null;
      if (!cur || cur.sub_account_id !== accountId || !Array.isArray(cur.blocks)) throw ctx.notFound();
      if (cur.status === "draft") throw pre("Send the document first.");
      if (cur.status === "voided") throw pre("This document was voided, so it has no signing links.");
      base = M.cleanOrigin(origin) || cur.signing_origin;
      if (!base) throw bad("The app address is not valid. Reload the page and try again.");
      if (!(cur.recipients || []).some((r) => r.id === rid)) throw new M.DocError("not-found", "That recipient isn't on this document.", { status: 404 });
      const at = ctx.iso();
      let me = null;
      const recipients = (cur.recipients || []).map((r) => {
        if (r.id !== rid) return r;
        const t = M.withNewToken(r, { keep: false }); // a new link replaces the old ones
        token = t.token;
        me = t.recipient;
        return t.recipient;
      });
      if (!me) throw new M.DocError("not-found", "That recipient isn't on this document.", { status: 404 });
      tx.update(ref, { recipients, token_hashes: M.allTokenHashes(recipients), updated_at: at });
      ctx.addEvent(ctx.eventRow("resent", { accountId, docId: id, recipient: me, actorUid: actor.uid || null, at, detail: { via: "link" } }), tx);
    });
    return { url: M.signingUrl(base, token) };
  }

  // ---- workflow: create from a template ------------------------------------------------------------------------------
  const contactName = (c) => `${c?.first_name || ""} ${c?.last_name || ""}`.trim() || c?.name || c?.email || c?.phone || "Contact";

  /**
   * A draft built from a template for one contact (role "client", or the template's first role) and, optionally, a team
   * member for the "company" role. Throws when the template is gone.
   */
  async function draftFromTemplate({ accountId, templateId, contact, company = null, channel = "email", expiresDays = 0, automation = null }) {
    const tpl = templateId ? await ctx.loadDoc("DocumentTemplate", String(templateId)) : null;
    if (!tpl || tpl.sub_account_id !== accountId || tpl.deleted_at || !Array.isArray(tpl.blocks)) throw pre("The document template no longer exists.", "template_missing");
    if (!contact || !contact.id) throw pre("There is no contact to send the document to.");
    const roles = M.cleanRoles(tpl.roles);
    const blocks = M.clone(tpl.blocks);
    const clientRole = roles.find((r) => r.id === "client") || roles[0];
    const companyRole = roles.find((r) => r.id === "company" && r.id !== clientRole.id)
      || roles.find((r) => r.id !== clientRole.id && M.fieldsForRole(blocks, r.id).length);
    const ch = M.CHANNELS.includes(channel) ? channel : "email";
    const recipients = [{
      id: M.newId("rcp"), role_id: clientRole.id, contact_id: contact.id, name: contactName(contact).slice(0, 120),
      email: String(contact.email || "").trim().toLowerCase(), phone: String(contact.phone || "").trim(), order: 1, status: "pending", channel: ch,
    }];
    if (company && companyRole) {
      recipients.push({
        id: M.newId("rcp"), role_id: companyRole.id, contact_id: null, user_id: company.uid || null, name: String(company.name || "").slice(0, 120),
        email: String(company.email || "").trim().toLowerCase(), phone: "", order: 2, status: "pending", channel: "email",
      });
    }
    const settings = M.isPlainObject(tpl.settings) ? tpl.settings : {};
    const sub = await ctx.loadSub(accountId);
    const at = ctx.iso();
    const days = Math.min(365, Math.max(0, Math.round(Number(expiresDays) || 0)));
    const payment = settings.payment?.enabled === true ? { ...M.cleanPayment(settings.payment), enabled: true } : { enabled: false, items: [], currency: "USD", collect: "after_signing" };
    return {
      template: tpl,
      doc: {
        sub_account_id: accountId,
        agency_id: sub?.agency_id || tpl.agency_id || null,
        name: M.str(tpl.name, M.LIMITS.name) || "Document",
        kind: M.DOCUMENT_KINDS.includes(tpl.kind) ? tpl.kind : "contract",
        template_id: String(templateId),
        contact_id: contact.id,
        opportunity_id: null,
        status: "draft",
        blocks: M.toStoredBlocks(blocks),
        roles,
        recipients,
        signing_order: settings.signing_order === "sequential" ? "sequential" : "parallel",
        expires_at: days > 0 ? ctx.iso(ctx.nowMs() + days * M.DAY_MS) : null,
        reminders: M.cleanReminders(settings.reminders),
        reminder_count: 0,
        message: M.str(settings.message, M.LIMITS.message),
        payment,
        created_by: automation?.ownerUid || null,
        created_at: at,
        updated_at: at,
        ...(automation ? { automation_id: automation.id || null, automation_key: automation.key || null, automation_run_id: automation.runId || null } : {}),
      },
    };
  }

  async function previewFromTemplate(args) {
    const { doc } = await draftFromTemplate(args);
    const issues = M.sendIssues({ ...doc, blocks: M.cleanBlocks(doc.blocks) });
    return { name: doc.name, issues, recipients: doc.recipients.map((r) => ({ name: r.name, role_id: r.role_id, channel: r.channel })), expires_at: doc.expires_at };
  }

  /** Workflow "Send document": one document per step execution (automation.key), created then sent. */
  async function sendFromTemplate({ accountId, templateId, contact, company = null, channel = "email", expiresDays = 0, automation = null, sender = {}, origin = null }) {
    const appOrigin = origin || ctx.dep("appUrl")();
    const who = { ...sender, automationId: automation?.id || null };
    if (automation?.key) {
      const existing = await ctx.db().collection("Document").where("automation_key", "==", automation.key).limit(1).get();
      const d = existing.docs[0];
      if (d) {
        const cur = d.data();
        if (cur.sub_account_id !== accountId) throw pre("A different account owns this document.");
        if (cur.status !== "draft") return { already: true, id: d.id, name: cur.name || "", status: cur.status };
        const res = await send({ accountId, documentId: d.id, origin: appOrigin, sender: who });
        return { id: d.id, name: cur.name || "", ...res };
      }
    }
    const { doc } = await draftFromTemplate({ accountId, templateId, contact, company, channel, expiresDays, automation });
    const issues = M.sendIssues({ ...doc, blocks: M.cleanBlocks(doc.blocks) });
    if (issues.length) throw pre(issues.join(" "), "send_issues");
    const ref = ctx.db().collection("Document").doc();
    await ref.set(doc);
    await ctx.addEvent(ctx.eventRow("created", { accountId, docId: ref.id, detail: { by: "workflow", ...(automation?.id ? { automation_id: automation.id } : {}) } }));
    const res = await send({ accountId, documentId: ref.id, origin: appOrigin, sender: who });
    const stored = await ctx.loadDoc("Document", ref.id); // the name with its merge tags filled in
    return { id: ref.id, name: stored?.name || doc.name, ...res };
  }

  return { prepare, send, voidDocument, remind, signingLink, draftFromTemplate, previewFromTemplate, sendFromTemplate };
}

module.exports = { createSending };
