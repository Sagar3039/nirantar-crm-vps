/**
 * Who gets a campaign / bulk email, and what each recipient receives (ports of marketing.js buildAudience /
 * eligibleContacts / sendEmailToContact and bulkMessaging.js classify / createBulkAction's rows).
 *
 * A "parent" is what the recipient rows belong to, read once per batch:
 *   Campaign    campaigns row: subject (variant B: ab_test.subject_b), content (HTML or plain text), preview_text, from_*
 *   BulkAction  jobs row (type send_email): params.content { subject, body, format, preview_text, from_name, attachments }
 */
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { newId } from "../lib/ids.js";
import { emailKey, isValidEmail } from "./service.js";
import { instrumentEmail, newToken, unsubscribeHeaders } from "./tracking.js";
import * as R from "./render.js";
import * as F from "../files/store.js";

const require = createRequire(import.meta.url);
export const ab = require("./vendor/abTest.cjs");
export const schedule = require("./vendor/bulkSchedule.cjs");

export const CAMPAIGN_MAX_RECIPIENTS = 2000;
export const BULK_MAX_RECIPIENTS = 5000;

export const SKIP_LABELS = {
  no_valid_email: "No valid email address",
  unsubscribed_or_dnd_email: "Unsubscribed / Do Not Disturb (email)",
  duplicate_address: "Same email address as another contact in the list",
  contact_not_found: "Contact no longer exists",
  contact_deleted: "Contact no longer exists",
  suppressed: "On the suppression list (bounced, spam report or unsubscribed)",
  no_longer_in_audience: "No longer in the campaign's audience",
};

/** The one recipient row of this contact in this campaign (marketing.recipientIdFor). */
export const recipientIdFor = (campaignId, contactId) => `c${createHash("sha256").update(`${campaignId}|${contactId}`).digest("hex").slice(0, 40)}`;

const isDnd = (c) => Boolean(c?.dnd || c?.dnd_settings?.all || c?.dnd_settings?.email);

/** Can this contact get the email now? -> { ok, key } | { ok: false, reason } */
export function classify(contact, { seen = null, suppressed = null } = {}) {
  if (!contact) return { ok: false, reason: "contact_not_found" };
  const key = emailKey(contact.email);
  if (!isValidEmail(key)) return { ok: false, reason: "no_valid_email" };
  if (isDnd(contact)) return { ok: false, reason: "unsubscribed_or_dnd_email" };
  if (suppressed?.has(key)) return { ok: false, reason: "suppressed" };
  if (seen?.has(key)) return { ok: false, reason: "duplicate_address" };
  seen?.add(key);
  return { ok: true, key };
}

export async function suppressedSet(db, accountId, keys) {
  if (!keys.length) return new Set();
  const { rows } = await db.query("SELECT email_key FROM email_suppressions WHERE sub_account_id = $1 AND email_key = ANY ($2::text[])", [accountId, keys]);
  return new Set(rows.map((r) => r.email_key));
}

const contactName = (c) => (c ? `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.email || c.phone || "" : "");

/** Contacts a campaign targets: target { mode: all | tagged (tag) | ids (contactIds) }. */
async function campaignContacts(db, accountId, target, max) {
  const mode = target?.mode || "all";
  const cols = "id, email, email_key, dnd, dnd_settings, first_name, last_name, phone";
  if (mode === "ids") {
    const ids = [...new Set((Array.isArray(target.contactIds) ? target.contactIds : []).map(String).filter(Boolean))].slice(0, 50000);
    return (await db.query(`SELECT ${cols} FROM contacts WHERE sub_account_id = $1 AND id = ANY ($2::text[]) AND deleted_at IS NULL ORDER BY created_at, id`, [accountId, ids])).rows;
  }
  if (mode === "tagged") {
    const tag = String(target.tag || "").trim();
    if (!tag) return [];
    return (await db.query(`SELECT ${cols} FROM contacts WHERE sub_account_id = $1 AND deleted_at IS NULL AND tag_keys @> ARRAY[crm_tag_key($2)] ORDER BY created_at, id LIMIT $3`, [accountId, tag, max * 5 + 1000])).rows;
  }
  return (await db.query(`SELECT ${cols} FROM contacts WHERE sub_account_id = $1 AND deleted_at IS NULL ORDER BY created_at, id LIMIT $2`, [accountId, max * 5 + 1000])).rows;
}

export class AudienceError extends Error {}

/**
 * How many people a campaign goes to now, for the "Send now" box: counted in the database, so an account with tens of
 * thousands of contacts is not read. The send itself decides person by person (buildCampaignAudience). -> { total, eligible }
 */
export async function countCampaignAudience(db, campaign) {
  const target = campaign.target || {};
  const mode = target.mode || "all";
  const args = [campaign.sub_account_id];
  let where = "";
  if (mode === "ids") {
    args.push([...new Set((Array.isArray(target.contactIds) ? target.contactIds : []).map(String).filter(Boolean))].slice(0, 50000));
    where = "AND c.id = ANY ($2::text[])";
  } else if (mode === "tagged") {
    if (!String(target.tag || "").trim()) return { total: 0, eligible: 0 };
    args.push(String(target.tag).trim());
    where = "AND c.tag_keys @> ARRAY[crm_tag_key($2)]";
  }
  const { rows } = await db.query(
    `SELECT count(*)::int AS total,
            count(DISTINCT c.email_key) FILTER (WHERE c.email_key ~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$' AND c.dnd IS NOT TRUE
              AND coalesce(c.dnd_settings->>'all', 'false') IN ('false', '') AND coalesce(c.dnd_settings->>'email', 'false') IN ('false', '')
              AND NOT EXISTS (SELECT 1 FROM email_suppressions s WHERE s.sub_account_id = c.sub_account_id AND s.email_key = c.email_key))::int AS eligible
       FROM contacts c WHERE c.sub_account_id = $1 AND c.deleted_at IS NULL ${where}`,
    args,
  );
  return rows[0];
}

/**
 * Writes the campaign's recipient rows (marketing.buildAudience): one per contact, deterministic id, so a second
 * Send after a pause never sends anyone twice; whoever got it keeps their row, failed / skipped ones go in line again.
 * A/B: the test groups get variant A / B, the rest waits ("held_for_winner"). -> { total, eligible, skipped, abActive }
 */
export async function buildCampaignAudience(db, campaign, { max = CAMPAIGN_MAX_RECIPIENTS, rand = Math.random } = {}) {
  const accountId = campaign.sub_account_id;
  const contacts = await campaignContacts(db, accountId, campaign.target, max);
  if (!contacts.length) throw new AudienceError("No contacts to send to.");
  const suppressed = await suppressedSet(db, accountId, contacts.map((c) => emailKey(c.email)).filter(Boolean));
  const seen = new Set();
  const eligible = [];
  const skipped = [];
  for (const c of contacts) {
    const r = classify(c, { seen, suppressed });
    if (r.ok) eligible.push(c);
    else skipped.push({ c, reason: r.reason });
  }
  if (!eligible.length) throw new AudienceError(`None of the ${contacts.length} contacts can be emailed (no address, Do Not Disturb, suppressed or duplicates).`);
  if (eligible.length > max) throw new AudienceError(`Campaign exceeds the ${max} recipient dispatch limit.`);

  const { rows: old } = await db.query("SELECT id, contact_id, status, variant, interrupted FROM campaign_recipients WHERE campaign_id = $1", [campaign.id]);
  const byContact = new Map(old.map((r) => [r.contact_id, r]));
  const spent = (r) => r && (r.status === "sent" || r.status === "sending" || (r.status === "failed" && r.interrupted));
  const todo = eligible.filter((c) => !spent(byContact.get(c.id)));
  const test = ab.normalizeAbTest(campaign.ab_test);
  const planned = Boolean(test && campaign.ab_test?.started_at) && old.some((r) => r.variant || r.status === "held_for_winner");
  const groups = test && !planned ? ab.assignVariants(todo, test.split_percent, rand) : { A: todo, B: [], hold: [] };
  const abActive = planned || groups.B.length > 0;
  const place = new Map();
  for (const c of groups.A) place.set(c.id, { status: "pending", variant: abActive ? "A" : null });
  for (const c of groups.B) place.set(c.id, { status: "pending", variant: "B" });
  for (const c of groups.hold) place.set(c.id, { status: "held_for_winner", variant: null });
  if (planned) for (const c of todo) { const o = byContact.get(c.id); place.set(c.id, o?.status === "held_for_winner" ? { status: "held_for_winner", variant: null } : { status: "pending", variant: o?.variant || "A" }); }

  const rows = todo.map((c) => ({
    id: recipientIdFor(campaign.id, c.id), contact_id: c.id, email: emailKey(c.email), contact_name: contactName(c), ...place.get(c.id), unsub_token: newToken(), error: null,
  }));
  const skipRows = skipped.filter((s) => !byContact.has(s.c.id) || !spent(byContact.get(s.c.id))).slice(0, max).map((s) => ({
    id: recipientIdFor(campaign.id, s.c.id), contact_id: s.c.id, email: emailKey(s.c.email) || null, contact_name: contactName(s.c), status: "skipped", variant: null, unsub_token: null, error: s.reason,
  }));
  const all = [...rows, ...skipRows];
  for (let i = 0; i < all.length; i += 1000) {
    await db.query(
      `INSERT INTO campaign_recipients (id, campaign_id, parent_collection, sub_account_id, contact_id, channel, email, contact_name, status, variant, unsub_token, error)
       SELECT x.id, $1, 'Campaign', $2, x.contact_id, 'email', x.email, x.contact_name, x.status, x.variant, x.unsub_token, x.error
         FROM jsonb_to_recordset($3::jsonb) AS x(id text, contact_id text, email text, contact_name text, status text, variant text, unsub_token text, error text)
       ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, variant = coalesce(campaign_recipients.variant, EXCLUDED.variant), email = EXCLUDED.email,
              unsub_token = coalesce(campaign_recipients.unsub_token, EXCLUDED.unsub_token), error = EXCLUDED.error, send_after = now(), attempts = 0, updated_at = now()
        WHERE NOT (campaign_recipients.status IN ('sent', 'sending') OR (campaign_recipients.status = 'failed' AND campaign_recipients.interrupted))`,
      [campaign.id, accountId, JSON.stringify(all.slice(i, i + 1000))],
    );
  }
  // people who left the audience since an earlier Send are not sent to any more
  const target = new Set(eligible.map((c) => c.id));
  const gone = old.filter((r) => !target.has(r.contact_id) && ["pending", "held_for_winner"].includes(r.status)).map((r) => r.id);
  if (gone.length) await db.query("UPDATE campaign_recipients SET status = 'skipped', error = 'no_longer_in_audience', updated_at = now() WHERE id = ANY ($1::text[])", [gone]);
  const retried = old.filter((r) => r.status === "failed" && !r.interrupted && target.has(r.contact_id)).length;
  const abPatch = abActive && !planned ? { ...test, status: "sending", started_at: new Date().toISOString(), held_count: groups.hold.length, sent_a: groups.A.length, sent_b: groups.B.length, winner: null } : null;
  await db.query(
    `UPDATE campaigns SET audience_at = now(), total_recipients = $2, skipped_count = $3, failed_count = greatest(0, failed_count - $4),
            ab_test = coalesce($5::jsonb, ab_test), ab_status = CASE WHEN $5::jsonb IS NULL THEN ab_status ELSE 'sending' END, updated_at = now()
      WHERE id = $1`,
    [campaign.id, contacts.length, skipped.length, retried, abPatch ? JSON.stringify(abPatch) : null],
  );
  return { total: contacts.length, eligible: eligible.length, queued: rows.filter((r) => r.status === "pending").length, held: groups.hold.length, skipped: skipped.length, abActive };
}

/** The parent of a row, in the shape compose() reads. */
export async function loadParent(db, kind, id) {
  if (kind === "Campaign") {
    const c = (await db.query("SELECT * FROM campaigns WHERE id = $1", [id])).rows[0];
    if (!c) return null;
    // Settings > Email Services: the sender name of the account, else of its agency.
    const own = c.from_name ? null : (await db.query(
      `SELECT sender_name FROM email_sender_settings WHERE sender_name <> '' AND sub_account_id IN ($1, 'agency_default:' || $2::text) ORDER BY (sub_account_id = $1) DESC LIMIT 1`,
      [c.sub_account_id, c.agency_id],
    )).rows[0];
    return {
      kind, id, row: c, accountId: c.sub_account_id, subject: c.subject || c.name || "", subjectB: c.ab_test?.subject_b || null, body: c.content || "", format: "auto",
      preview: c.preview_text || "", fromName: c.from_name || own?.sender_name || "", fromEmail: c.from_email || "", attachments: [], sender: c.sender || {}, category: "campaign",
    };
  }
  if (kind === "BulkAction") {
    const j = (await db.query("SELECT * FROM jobs WHERE id = $1", [id])).rows[0];
    if (!j) return null;
    const ct = j.params?.content || {};
    return {
      kind, id, row: j, accountId: j.sub_account_id, subject: ct.subject || "", subjectB: null, body: ct.body || "", format: ct.format === "plain" ? "plain" : "auto",
      preview: ct.preview_text || "", fromName: ct.from_name || "", fromEmail: "", attachments: Array.isArray(ct.attachments) ? ct.attachments : [],
      sender: j.created_by ? { uid: j.created_by_uid, name: j.created_by.name || "", email: j.created_by.email || "" } : {}, category: "bulk",
    };
  }
  return null;
}

/** One recipient's email (subject, HTML with tracking, text, headers). */
export async function compose(db, parent, row, contact, { apiUrl, cache = {}, subjectOverride = null } = {}) {
  const subjectRaw = subjectOverride || (row.variant === "B" && parent.subjectB ? parent.subjectB : parent.subject);
  const texts = [parent.body, subjectRaw, parent.preview];
  const ctx = await R.mergeContext(db, parent.accountId, contact, { texts, fallbackUser: parent.sender?.name || parent.sender?.email ? { name: parent.sender.name || "", email: parent.sender.email || "" } : null, cache });
  let html = R.renderHtml(parent.format === "plain" ? R.plainTextEmailHtml(parent.body) : R.toEmailHtml(parent.body), ctx);
  if (parent.preview) html = `${R.previewHtml(parent.preview, ctx)}${html}`;
  const baseText = R.renderPlain(parent.format === "plain" ? parent.body : R.htmlToText(parent.body), ctx).trim();
  const subject = R.renderSubject(subjectRaw, ctx) || "(no subject)";
  if (!apiUrl) return { subject, html, text: baseText, links: [], headers: {}, tracked: false };
  const inst = instrumentEmail({ html, text: baseText, recipientId: row.id, unsubToken: row.unsub_token, apiUrl, track: true });
  return { subject, html: inst.html, text: inst.text, links: inst.links, headers: unsubscribeHeaders(apiUrl, row.unsub_token), tracked: true };
}

/** Media Storage files for an email (bulk email "Attach files"): at most 5, 5 MB each, of this sub-account. */
export const MAX_ATTACHMENTS = 5;
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;

export async function resolveAttachments(db, accountId, raw) {
  const list = Array.isArray(raw) ? raw.slice(0, MAX_ATTACHMENTS + 1) : [];
  if (!list.length) return [];
  if (list.length > MAX_ATTACHMENTS) throw new AudienceError(`Attach at most ${MAX_ATTACHMENTS} files.`);
  const ids = list.map((a) => String(a?.media_id || a?.id || "")).filter(Boolean);
  const { rows } = await db.query("SELECT id, name, storage_path, content_type, size FROM media_files WHERE sub_account_id = $1 AND id = ANY ($2::text[])", [accountId, ids]);
  if (rows.length !== ids.length) throw new AudienceError("An attached file is not in this sub-account's Media Storage (it may have been deleted).");
  for (const r of rows) if (Number(r.size) > MAX_ATTACHMENT_BYTES) throw new AudienceError(`${r.name} is larger than 5 MB.`);
  return rows.map((r) => ({ media_id: r.id, name: r.name, path: r.storage_path, content_type: r.content_type, size: Number(r.size) }));
}

/** The attachments' bytes, read once per batch (`cache.files`). A file deleted since: an error with .missing. */
export async function loadAttachments(filesCfg, list, cache = {}) {
  if (!list?.length) return [];
  cache.files ||= new Map();
  const out = [];
  for (const a of list) {
    if (!cache.files.has(a.path)) {
      const buf = filesCfg ? await F.readBuffer(filesCfg, a.path, { maxBytes: MAX_ATTACHMENT_BYTES }) : null;
      if (!buf) throw Object.assign(new Error(`The attached file "${a.name}" is no longer in Media Storage.`), { missing: true });
      cache.files.set(a.path, buf);
    }
    out.push({ filename: a.name, contentType: a.content_type, content: cache.files.get(a.path) });
  }
  return out;
}

/** Bulk email rows (createBulkAction): one per selected contact, eligible ones pending (+ batch / send time). */
export function bulkRows(jobId, accountId, picked, plan) {
  let k = 0;
  return picked.map(({ contactId, contact, check }) => {
    const base = { id: `r${newId(24)}`, campaign_id: jobId, contact_id: contactId, email: contact ? emailKey(contact.email) || null : null, contact_name: contactName(contact) };
    if (!check.ok) return { ...base, status: "skipped", error: check.reason, batch: 0, send_after: null, unsub_token: null };
    const b = plan.batchSize ? Math.floor(k / plan.batchSize) : 0;
    k += 1;
    return { ...base, status: "pending", error: null, batch: b + 1, send_after: new Date(plan.runs[Math.min(b, plan.runs.length - 1)] || Date.now()).toISOString(), unsub_token: newToken() };
  });
}

export async function insertBulkRows(db, accountId, rows) {
  for (let i = 0; i < rows.length; i += 1000) {
    await db.query(
      `INSERT INTO campaign_recipients (id, campaign_id, parent_collection, sub_account_id, contact_id, channel, email, contact_name, status, error, batch, send_after, unsub_token)
       SELECT x.id, x.campaign_id, 'BulkAction', $1, x.contact_id, 'email', x.email, x.contact_name, x.status, x.error, x.batch, coalesce(x.send_after, now()), x.unsub_token
         FROM jsonb_to_recordset($2::jsonb) AS x(id text, campaign_id text, contact_id text, email text, contact_name text, status text, error text, batch int, send_after timestamptz, unsub_token text)`,
      [accountId, JSON.stringify(rows.slice(i, i + 1000))],
    );
  }
}
