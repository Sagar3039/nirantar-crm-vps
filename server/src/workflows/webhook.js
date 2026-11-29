/**
 * Inbound webhook trigger: POST /v1/hooks/workflows/:automationId/:secret (public; the secret is the password).
 * Port of functions/src/automation/triggers.js automationWebhookHandler: finds (by the mapped external id, then email,
 * then phone) or creates the contact in the workflow's sub-account from the posted fields, then enrolls it in that
 * workflow with the posted body kept for {{trigger.body.*}}. Same answers as the Firebase endpoint.
 * The secret lives in automation_secrets (getWorkflowWebhookUrl creates / rotates it); a legacy secret stored in the
 * trigger config still works until it is rotated.
 */
import { randomUUID, timingSafeEqual as tse } from "node:crypto";
import { withTx } from "../db/tx.js";
import { parseContactInput } from "../lib/contactModel.js";
import { insertContact, updateContact } from "../repo/contacts.js";
import { engine } from "./engine.js";
import { automationDoc } from "./model.js";
import { processEvents } from "./enroll.js";
import { loadContact } from "./context.js";

const RATE_PER_MINUTE = 120;
const buckets = new Map();

/** 120 requests per minute per sub-account (lib/rateLimit enforceRateLimit "webhook"), per API process. */
export function rateLimited(accountId, now = Date.now()) {
  const b = buckets.get(accountId);
  if (!b || now - b.start >= 60000) {
    buckets.set(accountId, { start: now, n: 1 });
    if (buckets.size > 10000) buckets.clear();
    return false;
  }
  b.n += 1;
  return b.n > RATE_PER_MINUTE;
}

const timingSafeEqual = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && tse(x, y);
};

function pick(body, ...keys) {
  for (const k of keys) {
    const v = body[k];
    if (v !== undefined && v !== null && String(v).trim() !== "") return String(v).trim();
  }
  return "";
}

/** triggers.contactFromPayload */
export function contactFromPayload(body) {
  let first = pick(body, "first_name", "firstName", "first name");
  let last = pick(body, "last_name", "lastName", "last name");
  const full = pick(body, "name", "full_name", "fullName");
  if (!first && full) {
    const parts = full.split(/\s+/);
    first = parts.shift() || "";
    last = last || parts.join(" ");
  }
  const tagsRaw = body.tags;
  const tags = Array.isArray(tagsRaw) ? tagsRaw : typeof tagsRaw === "string" ? tagsRaw.split(",") : [];
  return {
    first_name: first, last_name: last, email: pick(body, "email", "email_address").toLowerCase(), phone: pick(body, "phone", "phone_number", "mobile"),
    company: pick(body, "company", "company_name", "organization"), source: pick(body, "source", "lead_source"), tags: engine.normalizeTags(tags),
  };
}

/**
 * International format (+<country><number>), like guard.normalizePhoneNumber with the sub-account's default country
 * code (sub_accounts.settings.default_country_code, else WEBHOOK_DEFAULT_COUNTRY_CODE, else 91). "" when not a number.
 */
export function normalizePhone(raw, countryCode = "91") {
  const s = String(raw || "").trim();
  const digits = s.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return "";
  if (s.startsWith("+")) return `+${digits}`;
  if (s.startsWith("00")) return `+${digits.slice(2)}`;
  const local = digits.replace(/^0+/, "");
  if (local.length <= 10) return `+${countryCode}${local}`;
  return `+${local}`;
}

async function secretMatches(db, automation, secret) {
  const hooks = engine.getTriggers(automation).filter((t) => t.type === engine.TRIGGER_TYPES.INBOUND_WEBHOOK);
  if (!hooks.length) return false;
  const { rows } = await db.query("SELECT secret, sub_account_id FROM automation_secrets WHERE automation_id = $1", [automation.id]);
  if (rows[0]?.secret) return rows[0].sub_account_id === automation.sub_account_id && timingSafeEqual(rows[0].secret, secret);
  return hooks.some((t) => t.config?.webhook_secret && timingSafeEqual(t.config.webhook_secret, secret));
}

/** -> { status, body } (HTTP answer). */
export async function handleInboundWebhook(pool, { automationId, secret, body: rawBody, env = process.env }) {
  if (!automationId || !secret) return { status: 404, body: { error: "Unknown webhook URL." } };
  const { rows } = await pool.query("SELECT * FROM automations WHERE id = $1", [String(automationId)]);
  const automation = automationDoc(rows[0] || null);
  if (!automation || !(await secretMatches(pool, automation, String(secret)))) return { status: 404, body: { error: "Unknown webhook URL." } };
  if (automation.status !== "active" || automation.deleted_at) return { status: 409, body: { error: "This workflow is not published." } };
  const subId = automation.sub_account_id;
  if (rateLimited(subId)) return { status: 429, body: { error: "Too many requests." } };

  const body = rawBody && typeof rawBody === "object" && !Array.isArray(rawBody) ? rawBody : {};
  const hookCfg = engine.getTriggers(automation).find((t) => t.type === engine.TRIGGER_TYPES.INBOUND_WEBHOOK)?.config || {};
  const mapped = engine.mapWebhookFields(body, hookCfg.mapping, hookCfg.match_key ? { key: hookCfg.match_key, field: hookCfg.match_field } : null);
  const fields = contactFromPayload(body);
  for (const m of mapped.values) {
    if (m.field === "email") fields.email = String(m.value).toLowerCase();
    else if (m.field === "phone") fields.phone = String(m.value);
  }
  if (!fields.email && !fields.phone && !mapped.matchValue) {
    return { status: 400, body: { error: "Send at least an email or phone (or the mapped external id) so the contact can be found or created." } };
  }
  const { rows: subRows } = await pool.query("SELECT agency_id, settings FROM sub_accounts WHERE id = $1", [subId]);
  const countryCode = String(subRows[0]?.settings?.default_country_code || env.WEBHOOK_DEFAULT_COUNTRY_CODE || "91").replace(/\D/g, "") || "91";
  if (fields.phone) {
    const normalized = normalizePhone(fields.phone, countryCode);
    if (!normalized && !fields.email && !mapped.matchValue) return { status: 400, body: { error: `"${fields.phone}" is not a valid phone number.` } };
    fields.phone = normalized || "";
  }

  const actor = { type: "webhook", id: automation.id, name: "Inbound webhook", source: "webhook" };
  return withTx(pool, actor, async (tx) => {
    let existing = null;
    if (mapped.matchValue) {
      const f = mapped.matchField;
      const sql = f.startsWith("custom_fields.")
        ? ["SELECT id FROM contacts WHERE sub_account_id = $1 AND deleted_at IS NULL AND custom_fields ->> $2 = $3 LIMIT 1", [subId, f.slice(14), mapped.matchValue]]
        : f === "email" ? ["SELECT id FROM contacts WHERE sub_account_id = $1 AND deleted_at IS NULL AND email_key = lower($2) LIMIT 1", [subId, mapped.matchValue]]
          : null;
      if (sql) existing = (await tx.query(...sql)).rows[0] || null;
    }
    if (!existing && fields.email) existing = (await tx.query("SELECT id FROM contacts WHERE sub_account_id = $1 AND deleted_at IS NULL AND email_key = $2 ORDER BY created_at LIMIT 1", [subId, fields.email])).rows[0] || null;
    if (!existing && fields.phone) existing = (await tx.query("SELECT id FROM contacts WHERE sub_account_id = $1 AND deleted_at IS NULL AND phone_tail = right(crm_digits($2), 10) ORDER BY created_at LIMIT 1", [subId, fields.phone])).rows[0] || null;

    const mappedValues = mapped.values.filter((m) => m.field !== "email" && m.field !== "phone");
    if (mapped.matchValue && !mappedValues.some((m) => m.field === mapped.matchField)) mappedValues.push({ field: mapped.matchField, value: mapped.matchValue, mode: "if_empty" });
    const blank = (v) => v === undefined || v === null || String(v).trim() === "";
    const cur = (doc, f) => (f.startsWith("custom_fields.") ? (doc.custom_fields || {})[f.slice(14)] : doc[f]);
    let contactId;
    if (existing) {
      const current = await loadContact(tx, subId, existing.id);
      contactId = existing.id;
      const update = {};
      for (const k of ["first_name", "last_name", "email", "phone", "company", "source"]) if (fields[k] && !current[k]) update[k] = fields[k];
      let tags = [...(current.tags || []), ...fields.tags];
      for (const m of mappedValues) {
        if (m.field === "tags") { tags = [...tags, ...m.value]; continue; }
        if (m.mode === "if_empty" && !blank(cur(current, m.field))) continue;
        update[m.field] = m.value;
      }
      const merged = engine.normalizeTags(tags);
      if (merged.length !== engine.normalizeTags(current.tags).length) update.tags = merged;
      if (Object.keys(update).length) await updateContact(tx, { accountId: subId, id: contactId, actorUid: "webhook", source: "webhook", input: parseContactInput(update) });
    } else {
      const doc = { ...fields };
      for (const m of mappedValues) {
        if (m.field === "tags") doc.tags = engine.normalizeTags([...(doc.tags || []), ...m.value]);
        else doc[m.field] = m.value;
      }
      for (const k of Object.keys(doc)) if (doc[k] === "") delete doc[k];
      const row = await insertContact(tx, {
        accountId: subId, agencyId: subRows[0]?.agency_id || null, actorUid: "webhook", source: "webhook",
        input: parseContactInput({ ...doc, status: "lead", source: doc.source || "Inbound webhook", created_source: "webhook" }),
      });
      contactId = row.id;
    }
    const contact = await loadContact(tx, subId, contactId);
    const kept = engine.sanitizeWebhookBody(body);
    const results = await processEvents(tx, [{
      subAccountId: subId, contactId, collection: "Contact", type: engine.TRIGGER_TYPES.INBOUND_WEBHOOK,
      payload: { fields: Object.keys(body).slice(0, 50), ...(kept ? { body: kept } : {}) }, record: contact,
    }], `webhook_${randomUUID()}`, { onlyAutomationId: automation.id });
    return { status: 200, body: { success: true, contact_id: contactId, created: !existing, enrolled: results.length > 0 } };
  });
}
