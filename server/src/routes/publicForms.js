/**
 * Public form / survey / site-form endpoints (no sign-in), the VPS port of functions/src/sites/api.js submitForm and
 * the `GET /form` route of sitesPublic. Same paths behind Caddy's /api prefix as the Firebase Hosting rewrites:
 *
 *   GET  /submitForm?warmup=1                   204 (the form pre-warms the endpoint when it opens)
 *   POST /submitForm                            { accountId, formId, answers, utm, page, sessionId, userAgent, _hp, _t }
 *   GET  /sitesPublic/form?accountId&formId     { form: publicFormView }
 *
 * Spam protection exactly as Firebase: honeypot `_hp` and a < 800 ms fill time are accepted silently (200, nothing
 * stored), 6 submissions per minute per IP (hashed), 120 per minute per form, 64 KB bodies, answers validated against
 * the stored form. Responses and messages are the Firebase ones (src/components/sites/publicApi.js reads them).
 * The contact is written through repo/contacts.js, so contact.created / contact.updated reach the outbox; the
 * submission row emits form_submission.created (workflow triggers form_submitted / survey_submitted).
 */
import { withTx } from "../db/tx.js";
import { newId } from "../lib/ids.js";
import * as F from "../lib/formModel.js";
import { DAY, clientIp, hit, ipHash } from "../lib/rateLimit.js";
import { contactName, ownCustomFieldIds, saveIntakeContact } from "../repo/intake.js";
import attributionLib from "../lib/attribution.cjs";

const { buildAttribution } = attributionLib;
import { recordSiteEvent } from "../sites/repo.js";

// perIpPerDay: 6 a minute alone still let one address send ~8,600 a day into a sub-account's contacts.
export const FORM_LIMITS = { bodyBytes: 64 * 1024, perIpPerMinute: 6, perIpPerDay: 200, perFormPerMinute: 120 };

function parseBody(raw) {
  let body = raw;
  if (Buffer.isBuffer(body)) body = body.toString("utf8");
  if (typeof body === "string") {
    if (body.length > FORM_LIMITS.bodyBytes) return null;
    try { body = JSON.parse(body); } catch { return null; }
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  if (Buffer.byteLength(JSON.stringify(body)) > FORM_LIMITS.bodyBytes) return null;
  return body;
}

export async function loadForm(db, accountId, formId) {
  const { rows } = await db.query("SELECT * FROM forms WHERE id = $1", [formId]);
  const r = rows[0];
  if (!r || r.sub_account_id !== accountId) return null;
  return { ...(r.data || {}), id: r.id, sub_account_id: r.sub_account_id, agency_id: r.agency_id, name: r.name, kind: r.kind, status: r.status, archived: r.archived, steps: r.steps, settings: r.settings };
}

export function publicFormRoutes(app, { pool, limits = FORM_LIMITS, log = () => {} }) {
  app.get("/sitesPublic/form", async (req, reply) => {
    const q = req.query || {};
    if (!F.isFormId(q.accountId) || !F.isFormId(q.formId)) return reply.code(400).send({ error: "accountId and formId are required." });
    const form = await loadForm(pool, q.accountId, q.formId);
    if (!form) return reply.code(404).send({ error: "This form does not exist." });
    if (form.status === "draft" || form.archived) return reply.code(404).send({ error: "This form is not accepting submissions." });
    reply.header("cache-control", "public, max-age=30, s-maxage=60");
    return { form: F.publicFormView(form, q.formId) };
  });

  app.get("/submitForm", async (req, reply) => {
    if (req.query?.warmup === "1") return reply.code(204).send();
    return reply.code(405).send({ error: "Use POST." });
  });

  app.post("/submitForm", { bodyLimit: limits.bodyBytes * 2 }, async (req, reply) => {
    const body = parseBody(req.body);
    if (!body) return reply.code(400).send({ error: "Invalid request." });
    const { accountId, formId } = body;
    if (!F.isFormId(accountId) || !F.isFormId(formId)) return reply.code(400).send({ error: "accountId and formId are required." });
    const ipH = ipHash(clientIp(req));
    if (!(await hit(pool, "form_ip", ipH, limits.perIpPerMinute)).ok) return reply.code(429).send({ error: "Too many submissions from your network. Wait a minute and try again." });
    if (!(await hit(pool, "form_ip", ipH, limits.perIpPerDay ?? FORM_LIMITS.perIpPerDay, { windowMs: DAY })).ok) {
      return reply.code(429).send({ error: "Too many submissions from your network today. Try again tomorrow." });
    }
    try {
      const form = await loadForm(pool, accountId, formId);
      if (!form) return reply.code(404).send({ error: "This form does not exist." });
      if (form.status === "draft" || form.archived) return reply.code(403).send({ error: "This form is not accepting submissions." });
      const onSubmit = F.onSubmitAction(form);
      const t = Number(body._t);
      if ((body._hp !== undefined && String(body._hp).trim() !== "") || (Number.isFinite(t) && t >= 0 && t < 800)) return { ok: true, on_submit: onSubmit };
      if (!(await hit(pool, "form_submit", formId, limits.perFormPerMinute)).ok) return reply.code(429).send({ error: "This form is receiving a lot of submissions. Try again in a minute." });
      const v = F.validateSubmission(form, body.answers);
      if (!v.ok) return reply.code(400).send({ error: "Some answers need attention.", errors: v.errors });
      const { rows: subs } = await pool.query("SELECT id, agency_id FROM sub_accounts WHERE id = $1", [accountId]);
      if (!subs[0]) return reply.code(404).send({ error: "This form does not exist." });
      const agencyId = subs[0].agency_id || null;

      const formName = F.cleanStr(form.name, 200) || "Form";
      const kind = form.kind === "survey" || (Array.isArray(form.steps) && form.steps.length > 1) ? "survey" : "form";
      const cfIds = await ownCustomFieldIds(pool, accountId, F.mappedCustomFieldIds(form));
      const patch = F.contactPatch(form, v.answers, cfIds);
      const utm = form.settings?.capture_utm === false ? {} : F.sanitizeUtm(body.utm);
      const page = F.sanitizePage(body.page);
      const tags = F.formTags(form);
      const labelled = F.labelledAnswers(form, v.answers);
      const now = new Date().toISOString();
      const actor = { type: "form", id: formId, name: formName, source: "form" };
      const notify = F.notifyEmails(form);

      const out = await withTx(pool, actor, async (db) => {
        let contact = null;
        let created = false;
        if (patch.email || patch.phone) {
          const r = await saveIntakeContact(db, {
            accountId, agencyId, source: "form", email: patch.email, phone: patch.phone, fields: patch.fields, custom: patch.custom, tags,
            attribution: form.settings?.capture_utm === false ? null : buildAttribution({ utm, page, channel: kind, now: new Date(now), extra: { form_id: formId } }),
            createDefaults: { source: `Form: ${formName}`, created_source: "form" },
          });
          contact = r.row;
          created = r.created;
        }
        const id = newId();
        await db.query(
          `INSERT INTO form_submissions (id, sub_account_id, agency_id, form_id, form_name, form_kind, contact_id, contact_created, answers, answers_labelled, contact_fields,
                                         email, phone, tags_applied, utm, page, ip_hash, user_agent, notification)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)`,
          [id, accountId, agencyId, formId, formName, kind, contact?.id || null, created, JSON.stringify(v.answers), JSON.stringify(labelled.map(({ field_id, label, value }) => ({ field_id, label, value }))),
            JSON.stringify(patch.fields), patch.email || null, patch.phone || null, tags, JSON.stringify(utm), JSON.stringify(page), ipH, F.cleanStr(body.userAgent, 300) || null, notify.length ? "pending" : null],
        );
        await db.query("UPDATE forms SET submission_count = submission_count + 1, last_submission_at = now() WHERE id = $1", [formId]);
        // A submission on a site page is that page's conversion, once per page and browser session (Firebase submitForm ->
        // recordSiteEvent(..., body.sessionId, "conversion")); without a session id nothing is counted, as there.
        // Never fails the submission (savepoint).
        if (page?.site_id && page?.page_id && typeof body.sessionId === "string" && body.sessionId) {
          await db.query("SAVEPOINT site_conversion");
          try {
            await recordSiteEvent(db, { accountId, siteId: page.site_id, pageId: page.page_id, sessionId: body.sessionId.slice(0, 128), event: "conversion" });
            await db.query("RELEASE SAVEPOINT site_conversion");
          } catch (err) {
            await db.query("ROLLBACK TO SAVEPOINT site_conversion");
            log(`submitForm: conversion not counted: ${err?.message}`);
          }
        }
        if (contact) {
          const description = labelled.map((r) => `${r.label}: ${F.formatValue(r.value)}`).join("\n").slice(0, 4000);
          await db.query(
            "INSERT INTO contact_activities (id, sub_account_id, contact_id, type, body, data, created_by) VALUES ($1, $2, $3, 'form_submission', $4, $5, NULL)",
            [newId(), accountId, contact.id, description, JSON.stringify({ title: `Submitted ${formName}`, form_id: formId, submission_id: id, direction: "inbound", contact_name: contactName(contact) })],
          );
        }
        return { id };
      });
      return { ok: true, submission_id: out.id, on_submit: onSubmit };
    } catch (err) {
      log(`submitForm failed: ${err?.message}`);
      req.log?.error?.(err);
      return reply.code(500).send({ error: "We could not save your submission. Try again." });
    }
  });
}
