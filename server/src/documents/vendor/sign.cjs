/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/documents/sign.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Documents & Contracts - the signer's side (the public documentsPublic endpoint calls these; see ./public.js).
 * A token is the only credential: sha256(token) must be one of the recipient's current link hashes.
 *
 *   publicDoc({ token, ip, userAgent })            GET /doc   the signer's view; the first open marks them "viewed"
 *   publicSign({ token, body, ip, userAgent })     POST /sign values + signature / initials + consent
 *                                                  -> { status, completed, payUrl? }
 *   publicDecline({ token, reason, ip, userAgent }) POST /decline -> { status: "declined" }
 *   publicFinal({ token })                         GET /final the completed document + audit trail (images inlined)
 *
 * Signing runs in a transaction: field values, the recipient (signed, signed_at, signed_ip), the document status
 * (statusFromRecipients), the next sequential signer's link, and on completion completed_at + final_hash. Emails,
 * workflow events, the invoice and notifications follow the commit and never fail the signature.
 */
const M = require("./model.cjs") /* VPS: was ./model */;
const { wantsEmail, canSeeWorkspace } = require("../../apps/fb/notifyEmail.cjs") /* VPS: was ../lib/notifyEmail */;

const BLOCKED = {
  completed: [409, "This document is already complete."],
  declined: [409, "This document was declined, so it can't be signed."],
  expired: [410, "This document has expired. Ask the sender for a new one."],
  voided: [410, "This document was cancelled by the sender."],
  signed: [409, "You've already signed this document."],
  nothing_to_sign: [409, "There's nothing for you to sign in this document."],
  waiting_for_turn: [409, "It's not your turn to sign yet - you'll get a message when it is."],
  unavailable: [409, "This document can't be signed right now."],
};
const blocked = (reason) => {
  const [status, message] = BLOCKED[reason] || BLOCKED.unavailable;
  return new M.DocError("failed-precondition", message, { status, reason });
};

function createSigning(ctx) {
  const now = () => ctx.nowMs();

  /** Lazily expires an open document past its date; returns the doc to show. */
  async function freshen(found) {
    if (M.OPEN_STATUSES.includes(found.doc.status) && M.isExpired(found.doc, now())) {
      const r = await ctx.expireIfDue(found.ref, found.id);
      if (r.doc) found.doc = r.doc;
    }
    return found;
  }

  /** `gate`: the caller's rate-limit check, run alongside the (read-only) token lookup; nothing is written unless it passes. */
  async function publicDoc({ token, ip = null, userAgent = null, gate = null }) {
    const [hit] = await Promise.all([ctx.findByToken(token), gate]);
    const found = await freshen(hit);
    // The sender's name / logo are read while the view is recorded (not after it).
    const subPending = ctx.loadSub(found.doc.sub_account_id).catch(() => null);
    let { doc, recipient } = found;
    let viewed = false;
    if (M.OPEN_STATUSES.includes(doc.status) && recipient.status === "sent") {
      const res = await ctx.db().runTransaction(async (tx) => {
        const snap = await tx.get(found.ref);
        const cur = snap.exists ? snap.data() : null;
        const me = cur ? M.recipientForHash(cur, found.hash) : null;
        if (!cur || !me || !M.OPEN_STATUSES.includes(cur.status) || me.status !== "sent") return { cur, me, changed: false };
        const at = ctx.iso();
        const recipients = (cur.recipients || []).map((r) => (r.id === me.id ? { ...r, status: "viewed", viewed_at: at } : r));
        const status = M.statusFromRecipients({ ...cur, recipients });
        tx.update(found.ref, { recipients, status, ...(cur.viewed_at ? {} : { viewed_at: at }), updated_at: at });
        ctx.addEvent(ctx.eventRow("viewed", { accountId: cur.sub_account_id, docId: found.id, recipient: me, ip, userAgent, at }), tx);
        return { cur: { ...cur, recipients, status, viewed_at: cur.viewed_at || at }, me: recipients.find((r) => r.id === me.id), changed: true };
      });
      if (res.cur && res.me) {
        doc = res.cur;
        recipient = res.me;
      }
      viewed = res.changed;
    }
    const [sub] = await Promise.all([subPending, viewed ? ctx.emitDocEvent("document_viewed", found.id, doc, recipient) : null]);
    const payUrl = doc.status === "completed" ? M.payUrlFor(doc.signing_origin, doc.payment?.invoice_token) : null;
    return M.publicView(doc, found.id, recipient, { nowMs: now(), company: ctx.companyOf(sub), payUrl });
  }

  async function publicSign({ token, body = {}, ip = null, userAgent = null }) {
    const found = await freshen(await ctx.findByToken(token));
    const { ref, id, hash } = found;
    const reason = M.blockedReason(found.doc, found.recipient, now());
    if (reason) throw blocked(reason);
    const accountId = found.doc.sub_account_id;
    const submission = M.validateSubmission(found.doc, found.recipient, body, { todayIso: ctx.iso().slice(0, 10) });

    // Drawn signatures go to Cloud Storage (Admin SDK) first; the field value is the download URL.
    for (const img of submission.images) {
      const path = `accounts/${accountId}/documents/${id}/${found.recipient.id}_${img.fieldId}.png`;
      submission.values[img.fieldId] = await ctx.dep("saveImage")({ path, buffer: img.buffer });
    }

    const outbox = [];
    const finals = [];
    const res = await ctx.db().runTransaction(async (tx) => {
      outbox.length = 0;
      finals.length = 0;
      const snap = await tx.get(ref);
      const cur = snap.exists ? snap.data() : null;
      const me = cur ? M.recipientForHash(cur, hash) : null;
      if (!cur || !me || me.id !== found.recipient.id || ["draft", "voided"].includes(cur.status)) throw M.invalidLink();
      const why = M.blockedReason(cur, me, now());
      if (why) throw blocked(why);
      const at = ctx.iso();
      const fieldValues = { ...(cur.field_values || {}) };
      for (const [fid, value] of Object.entries(submission.values)) fieldValues[fid] = { value, recipient_id: me.id, at };
      // Optional pricing items: the first signer to choose decides.
      for (const [key, value] of Object.entries(submission.pricing)) if (!fieldValues[key]) fieldValues[key] = { value, recipient_id: me.id, at };
      let recipients = (cur.recipients || []).map((r) => (r.id === me.id ? { ...r, status: "signed", signed_at: at, ...(ip ? { signed_ip: String(ip).slice(0, 64) } : {}) } : r));
      const status = M.statusFromRecipients({ ...cur, recipients, field_values: fieldValues });
      const completed = status === "completed";
      if (!completed) {
        // Sequential: whoever's turn it is now gets their link.
        const next = { ...cur, recipients, status };
        recipients = recipients.map((r) => {
          if (r.status !== "pending" || !M.isSigner(next, r) || !M.turnOf(next, r.id)) return r;
          const t = M.withNewToken({ ...r, status: "sent", sent_at: at }, { keep: true });
          outbox.push({ id: r.id, token: t.token });
          return t.recipient;
        });
      } else {
        // Everyone gets a link to the signed copy.
        recipients = recipients.map((r) => {
          const t = M.withNewToken(r, { keep: true });
          finals.push({ id: r.id, token: t.token });
          return t.recipient;
        });
      }
      const patch = { recipients, field_values: fieldValues, status, token_hashes: M.allTokenHashes(recipients), updated_at: at };
      const after = { ...cur, ...patch };
      if (completed) {
        patch.completed_at = at;
        after.completed_at = at;
        patch.final_hash = M.finalHashOf(after, id);
        patch.payment_pending = Boolean(after.payment?.enabled === true && M.invoiceDraftFor(after));
        Object.assign(after, { final_hash: patch.final_hash, payment_pending: patch.payment_pending });
      }
      tx.update(ref, patch);
      ctx.addEvent(ctx.eventRow("signed", { accountId, docId: id, recipient: me, ip, userAgent, at }), tx);
      if (completed) ctx.addEvent(ctx.eventRow("completed", { accountId, docId: id, at, detail: { final_hash: patch.final_hash } }), tx);
      return { doc: after, me: recipients.find((r) => r.id === me.id), completed, status };
    });

    const doc = res.doc;
    await ctx.emitDocEvent("document_signed", id, doc, res.me);
    if (res.completed) await ctx.emitDocEvent("document_completed", id, doc);

    const sub = await ctx.loadSub(accountId);
    const nextUp = [];
    for (const o of outbox) {
      const recipient = doc.recipients.find((r) => r.id === o.id);
      nextUp.push(await ctx.deliver({ accountId, doc, recipient, url: M.signingUrl(doc.signing_origin, o.token), kind: "request", sub, senderName: doc.sent_by_name || "" }));
    }
    if (nextUp.length) await ctx.recordDelivery(ref, nextUp, "request"); // the next signer's row: sent, or not delivered and why
    let payUrl = null;
    if (res.completed) {
      if (doc.payment_pending) payUrl = await ctx.settlePayment(id).catch((err) => { console.error("[documents] payment step failed:", err?.message); return null; });
      for (const f of finals) {
        const recipient = doc.recipients.find((r) => r.id === f.id);
        await ctx.deliver({ accountId, doc, recipient, url: M.signingUrl(doc.signing_origin, f.token), kind: "completed", sub });
      }
      // The team member who sent it, while they are on the team and want emails like this.
      const sender = doc.sent_by ? await ctx.loadDoc("Users", doc.sent_by) : null;
      let emailed = null;
      if (sender && wantsEmail({ ...sender, uid: doc.sent_by }, "document") && canSeeWorkspace({ ...sender, uid: doc.sent_by }, accountId, sub || {})) {
        const own = await ctx.deliver({
          accountId, doc, kind: "completed", sub, forSender: true,
          recipient: { id: "sender", name: sender.display_name || sender.full_name || sender.name || "", email: sender.email, channel: "email" },
          url: `${String(doc.signing_origin || ctx.dep("appUrl")()).replace(/\/+$/, "")}/account/${accountId}/documents/${id}`,
        });
        if (own.ok) emailed = doc.sent_by;
      }
      await ctx.notifyTeam({ accountId, docId: id, doc, kind: "completed", sub, emailed, title: `Signed: ${doc.name || "Document"}`, body: "Everyone has signed. The signed copy is ready." });
    }
    return { status: res.status, completed: res.completed, ...(payUrl ? { payUrl } : {}) };
  }

  async function publicDecline({ token, reason = "", ip = null, userAgent = null }) {
    if (reason !== undefined && reason !== null && typeof reason !== "string") throw new M.DocError("invalid-argument", "The reason must be text.", { status: 400 });
    if (String(reason ?? "").trim().length > M.LIMITS.reason) throw new M.DocError("invalid-argument", `Keep the reason under ${M.LIMITS.reason} characters.`, { status: 400 });
    const why = M.str(reason, M.LIMITS.reason);
    const found = await freshen(await ctx.findByToken(token));
    const { ref, id, hash } = found;
    const check = (doc, me) => {
      const r = M.blockedReason(doc, me, now());
      if (r && r !== "waiting_for_turn") throw blocked(r); // a later signer may decline before their turn
    };
    check(found.doc, found.recipient);
    const accountId = found.doc.sub_account_id;
    const res = await ctx.db().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const cur = snap.exists ? snap.data() : null;
      const me = cur ? M.recipientForHash(cur, hash) : null;
      if (!cur || !me || ["draft", "voided"].includes(cur.status)) throw M.invalidLink();
      check(cur, me);
      const at = ctx.iso();
      const recipients = (cur.recipients || []).map((r) => (r.id === me.id ? { ...r, status: "declined", declined_at: at } : r));
      const status = M.statusFromRecipients({ ...cur, recipients });
      tx.update(ref, { recipients, status, declined_at: at, decline_reason: why, payment_pending: false, updated_at: at });
      ctx.addEvent(ctx.eventRow("declined", { accountId, docId: id, recipient: me, ip, userAgent, at, ...(why ? { detail: { reason: why } } : {}) }), tx);
      return { doc: { ...cur, recipients, status, declined_at: at, decline_reason: why }, me: recipients.find((r) => r.id === me.id) };
    });
    await ctx.emitDocEvent("document_declined", id, res.doc, res.me, why ? { decline_reason: why } : {});
    await ctx.notifyTeam({
      accountId, docId: id, doc: res.doc, kind: "declined",
      title: `Declined: ${res.doc.name || "Document"}`, body: `${res.me.name || "A recipient"} declined to sign${why ? `: "${why}"` : "."}`,
    });
    return { status: res.doc.status };
  }

  /** Signature images as data URLs (the PDF is captured in the browser; Storage URLs would hit CORS). */
  async function inlineImages(doc, docId) {
    const values = M.flatValues(doc.field_values);
    const kinds = new Map(M.fieldsOf(doc.blocks).map((f) => [f.id, f.kind]));
    for (const [fid, entry] of Object.entries(doc.field_values || {})) {
      const value = entry?.value;
      if (!["signature", "initials"].includes(kinds.get(fid)) || typeof value !== "string" || !/^https:\/\//i.test(value)) continue;
      const rid = String(entry.recipient_id || "");
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(rid)) continue;
      try {
        const buf = await ctx.dep("loadImage")(`accounts/${doc.sub_account_id}/documents/${docId}/${rid}_${fid}.png`);
        if (buf && buf.length && buf.length <= M.LIMITS.signatureBytes) values[fid] = `data:image/png;base64,${Buffer.from(buf).toString("base64")}`;
      } catch (err) {
        console.warn("[documents] signature image not inlined:", err?.message);
      }
    }
    return values;
  }

  async function publicFinal({ token }) {
    const found = await freshen(await ctx.findByToken(token));
    const { doc, id, recipient } = found;
    if (doc.status !== "completed") {
      const reason = ["expired", "declined"].includes(doc.status) ? doc.status : "not_completed";
      throw new M.DocError("failed-precondition", "This document isn't complete yet.", { status: reason === "expired" ? 410 : 409, reason });
    }
    const snap = await ctx.db().collection("DocumentEvent").where("document_id", "==", id).get();
    const events = snap.docs.map((d) => d.data()).filter((e) => e.sub_account_id === doc.sub_account_id);
    const sub = await ctx.loadSub(doc.sub_account_id);
    const values = await inlineImages(doc, id);
    return M.finalView(doc, id, recipient, events, { company: ctx.companyOf(sub), payUrl: M.payUrlFor(doc.signing_origin, doc.payment?.invoice_token), values });
  }

  return { publicDoc, publicSign, publicDecline, publicFinal };
}

module.exports = { createSigning, BLOCKED };
