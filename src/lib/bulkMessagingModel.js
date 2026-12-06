/**
 * Bulk SMS / WhatsApp / email dialogs (GoHighLevel "Bulk SMS"): pure logic - who will receive it, SMS length, the
 * avatars line, validation, the merge-tag preview for the first contact and the payload sent to startBulkMessage.
 * No Firebase imports: unit tested in tests/bulk-messaging.test.js. The rules mirror functions/src/bulkMessaging.js,
 * which re-checks every contact at send time and every field when the job is created.
 */
import { renderTemplate, slugKey } from "./templateRender.js";
import { buildSchedulePayload, validateScheduleForm } from "./bulkScheduleModel.js";
import { attachmentProblems } from "./emailAttachmentModel.js";

// ---- SMS length ----------------------------------------------------------------
// Texts made only of GSM-7 characters fit 160 per message (153 when split in several); anything else (emoji, most
// non-Latin scripts, curly quotes...) switches the whole message to UCS-2: 70 per message (67 when split). The old
// counter assumed 160 / 153 always, so an emoji message was billed as 2-3x the segments shown.
const GSM_BASIC = "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
const GSM_EXT = "^{}\\[~]|€"; // each takes two characters

export function smsSegments(text) {
  const s = String(text ?? "");
  if (!s) return { encoding: "GSM-7", characters: 0, units: 0, segments: 0, perSegment: 160 };
  let gsm = true;
  let units = 0;
  for (const ch of s) {
    if (GSM_BASIC.includes(ch)) units += 1;
    else if (GSM_EXT.includes(ch)) units += 2;
    else { gsm = false; break; }
  }
  if (gsm) {
    const segments = units <= 160 ? 1 : Math.ceil(units / 153);
    return { encoding: "GSM-7", characters: [...s].length, units, segments, perSegment: units <= 160 ? 160 : 153 };
  }
  const ucs = s.length; // UTF-16 code units: an emoji costs 2
  const segments = ucs <= 70 ? 1 : Math.ceil(ucs / 67);
  return { encoding: "Unicode", characters: [...s].length, units: ucs, segments, perSegment: ucs <= 70 ? 70 : 67 };
}

// ---- who can receive it ----------------------------------------------------------
/** The line bulk SMS adds for opting out (server/src/conversations/smsHygiene.js OPT_OUT_FOOTER: the server sends its own). */
export const OPT_OUT_FOOTER_TEXT = "Reply STOP to opt out.";

export const SKIP_LABELS = {
  no_phone: "No valid phone number",
  invalid_phone: "Invalid phone number",
  dnd_sms: "SMS Do Not Disturb",
  dnd_whatsapp: "WhatsApp Do Not Disturb",
  no_valid_email: "No valid email",
  unsubscribed_or_dnd_email: "Unsubscribed / email DND",
  duplicate_address: "Duplicate address",
  contact_not_found: "Contact no longer exists",
  opted_out_sms: "Replied STOP (SMS opt-out)",
  opted_out_whatsapp: "Replied STOP on WhatsApp (WhatsApp opt-out)",
  suppressed: "On the suppression list",
  landline: "Landline (can't receive texts)",
  invalid_number: "Not a working mobile number (carrier lookup)",
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const isDnd = (c, ch) => Boolean(c?.dnd_settings?.all || c?.dnd_settings?.[ch]);

export function classifyContact(channel, contact) {
  if (!contact) return { ok: false, reason: "contact_not_found" };
  if (channel === "sms" || channel === "whatsapp") {
    const digits = String(contact.phone || "").replace(/\D/g, "");
    if (digits.length < 7) return { ok: false, reason: "no_phone" };
    if (digits.length > 15) return { ok: false, reason: "invalid_phone" };
    if (isDnd(contact, channel)) return { ok: false, reason: channel === "whatsapp" ? "dnd_whatsapp" : "dnd_sms" };
    return { ok: true, address: digits, key: digits.slice(-10) }; // same number written with / without country code = one contact
  }
  const email = String(contact.email || "").trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return { ok: false, reason: "no_valid_email" };
  if (isDnd(contact, "email")) return { ok: false, reason: "unsubscribed_or_dnd_email" };
  return { ok: true, address: email, key: email };
}

/** Preview of who will / will not get the message: { eligible: Contact[], skipped: [{contact, reason}], counts: {reason: n} } */
export function summarizeRecipients(channel, contacts) {
  const seen = new Set();
  const eligible = [];
  const skipped = [];
  const counts = {};
  for (const contact of contacts || []) {
    let check = classifyContact(channel, contact);
    if (check.ok && seen.has(check.key)) check = { ok: false, reason: "duplicate_address" };
    if (check.ok) { seen.add(check.key); eligible.push(contact); } else { skipped.push({ contact, reason: check.reason }); counts[check.reason] = (counts[check.reason] || 0) + 1; }
  }
  return { eligible, skipped, counts };
}

/**
 * The dialog's "who gets it" line: from the contacts it holds, or - when the server knows better (a VPS selection the
 * browser does not hold, e.g. "Select all N") - from the server's preview { eligible, skippedBy }.
 *   local: summarizeRecipients(...); preview: previewBulkMessage's answer or null; selection: { contactIds, spec, total }
 */
export function recipientSummary(local, preview, selection) {
  const held = (local?.eligible.length || 0) + (local?.skipped.length || 0);
  const useServer = Boolean(preview && selection && (selection.spec || (selection.total || 0) > held));
  if (!useServer) return { eligible: local.eligible.length, skipped: local.skipped.length, counts: local.counts, server: false };
  return { eligible: Number(preview.eligible) || 0, skipped: Number(preview.skipped ?? (preview.total - preview.eligible)) || 0, counts: preview.skippedBy || {}, server: true };
}

/** "2 × SMS Do Not Disturb, 1 × Duplicate address" */
export function skipSummary(counts) {
  return Object.entries(counts || {}).map(([k, n]) => `${n} × ${SKIP_LABELS[k] || k}`).join(", ");
}

// ---- the dialog --------------------------------------------------------------------
export const MAX_RECIPIENTS = 5000;
/** A bulk action on the VPS: the server works the recipients out (the list spec or ids), so a whole filtered list can go. */
export const MAX_SERVER_RECIPIENTS = 250000;
export const MAX_ACTION_NAME = 256;
export const MAX_SMS_LENGTH = 1600;
export const MAX_ATTACHMENTS = 5;
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
export const CONSENT_TEXT = "I confirm all in this list have consented to hear from us. I've previously contacted them within the past year, and this list is not from a third party.";

const AVATAR_TONES = ["bg-sky-500/20 text-sky-200", "bg-amber-500/20 text-amber-200", "bg-rose-500/20 text-rose-200", "bg-violet-500/20 text-violet-200", "bg-emerald-500/20 text-emerald-200", "bg-indigo-500/20 text-indigo-200"];

export function initialsOf(c) {
  const name = `${c?.first_name || ""} ${c?.last_name || ""}`.trim() || c?.full_name || c?.name || (c?.email ? String(c.email).split("@")[0] : "") || c?.phone || "";
  const parts = String(name).replace(/[^\p{L}\p{N}\s]/gu, " ").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  return (parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : parts[0].slice(0, 2)).toUpperCase();
}

/** The first `max` selected contacts as avatars and how many more there are ("+10"). */
export function avatarsOf(contacts, max = 10) {
  const list = Array.isArray(contacts) ? contacts : [];
  return {
    shown: list.slice(0, max).map((c, i) => ({ id: c?.id || String(i), initials: initialsOf(c), tone: AVATAR_TONES[i % AVATAR_TONES.length], name: `${c?.first_name || ""} ${c?.last_name || ""}`.trim() || c?.email || c?.phone || "" })),
    more: Math.max(0, list.length - max),
  };
}

/** CustomValue documents -> [{ id, name, key, value }] (key: the {{custom_values.<key>}} tag, as the server reads it). */
export function toCustomValues(docs) {
  return (docs || []).map((v) => {
    const raw = String(v?.unique_key || v?.key || v?.name || "").trim().replace(/^\{\{\s*/, "").replace(/\s*\}\}$/, "").toLowerCase();
    return { id: v.id, name: v.name || v.key || v.id, key: slugKey(raw.startsWith("custom_values.") ? raw.slice("custom_values.".length) : raw), value: v.value ?? "" };
  }).filter((v) => v.key);
}

/** Custom values as the renderer wants them ({ key: value }). */
export function customValueMap(values) {
  const out = {};
  for (const v of values || []) if (v?.key) out[v.key] = v.value ?? "";
  return out;
}

/** The text as the first recipient will get it (merge tags and custom values filled in). */
export function previewText(text, contact, customValues = []) {
  return renderTemplate(String(text || ""), { contact: contact || {}, customValues: customValueMap(customValues) });
}

/**
 * Everything that stops the dialog from sending, first problem first ([] = ready). d:
 *   channel, actionName, consent, schedule (form), tz, now, selectedCount, eligibleCount,
 *   sms / whatsapp text: message, attachments; email: subject, body, attachments, mailboxProvider (Outlook: 3 MB);
 *   WhatsApp template: waReady, providerProblem (no number / DLT mismatch / no mailbox ...)
 */
export function validateBulkMessage(d) {
  const p = [];
  const name = String(d.actionName || "").trim();
  if (!name) p.push("Give the action a name.");
  else if (name.length > MAX_ACTION_NAME) p.push(`The action name is too long (max ${MAX_ACTION_NAME} characters).`);
  if (d.channel === "email") {
    if (!String(d.subject || "").trim()) p.push("Add a subject.");
    if (!String(d.body || "").trim()) p.push("Write the email.");
  } else if (d.channel === "whatsapp" && d.waTemplate) {
    if (!d.waReady) p.push("Pick an approved template and fill in its variables.");
  } else {
    if (!String(d.message || "").trim()) p.push("Write the message.");
    else if (String(d.message).length > MAX_SMS_LENGTH) p.push(`The message is over ${MAX_SMS_LENGTH} characters.`);
  }
  const files = d.attachments || [];
  if (d.channel === "email") {
    p.push(...attachmentProblems(files, d.mailboxProvider || null)); // the email services' rules (emailAttachmentModel.js)
  } else {
    if (files.length > MAX_ATTACHMENTS) p.push(`Attach at most ${MAX_ATTACHMENTS} files.`);
    if (files.some((f) => Number(f.size) > MAX_ATTACHMENT_BYTES)) p.push("Each attached file must be 5 MB or smaller.");
  }
  if (d.providerProblem) p.push(d.providerProblem);
  const max = d.maxRecipients || MAX_RECIPIENTS;
  if ((d.selectedCount || 0) > max) p.push(`Select at most ${max.toLocaleString("en-US")} contacts per bulk action.`);
  if ((d.eligibleCount ?? 1) === 0) p.push(`None of the selected contacts can receive this ${d.channel === "email" ? "email" : d.channel === "whatsapp" ? "WhatsApp message" : "SMS"}.`);
  p.push(...validateScheduleForm(d.schedule, { tz: d.tz, now: d.now ?? Date.now() }));
  if (d.consent !== true) p.push("Tick the consent confirmation to send.");
  return p;
}

/** Attachments as the server takes them: a Media Storage file by its id, an uploaded conversation file by its path. */
const attachmentsPayload = (list) => ((list || []).length
  ? { attachments: list.map((a) => (a.media_id ? { media_id: a.media_id } : { path: a.path, url: a.url, name: a.name, content_type: a.content_type, size: a.size })) }
  : {});

/** What startBulkMessage gets. */
export function buildBulkMessagePayload(d) {
  // "Select all N" on the VPS: the list's filter spec (POST /contacts/query shape) instead of the ids (the server works the recipients out)
  const who = d.spec && typeof d.spec === "object" ? { spec: d.spec } : { contactIds: (d.contactIds || []).map(String) };
  const base = {
    accountId: d.accountId, channel: d.channel, action_name: String(d.actionName || "").trim(),
    ...who, consent: d.consent === true,
    schedule: buildSchedulePayload(d.schedule, d.tz),
  };
  if (d.channel === "email") {
    return {
      ...base, subject: d.subject, body: d.body, format: d.format === "plain" ? "plain" : "html", preview_text: d.previewText || "", from_name: d.fromName || "",
      ...(d.mailboxProvider ? { mailbox_provider: d.mailboxProvider } : {}), ...(d.templateId ? { template_id: d.templateId } : {}),
      ...attachmentsPayload(d.attachments),
    };
  }
  if (d.channel === "whatsapp" && d.waTemplate) return { ...base, wa_template: d.waTemplate };
  return {
    ...base, message: String(d.message || "").trim(),
    ...(d.fromNumber ? { from_number: d.fromNumber } : {}),
    ...(d.senderHeader ? { sender_header: d.senderHeader } : {}),
    ...(d.optOutFooter ? { opt_out_footer: d.optOutFooter } : {}),
    ...(d.templateId ? { template_id: d.templateId } : {}),
    ...attachmentsPayload(d.attachments),
  };
}

/** The toast after a start: "Sending to 18 contacts (2 skipped)" / "Scheduled ..." / "Drip started ...". */
export function startedMessage(res, channelLabel = "message") {
  const n = Number(res?.eligible) || 0;
  const who = `${n.toLocaleString("en-US")} contact${n === 1 ? "" : "s"}`;
  const skipped = res?.skipped ? ` (${res.skipped} skipped)` : "";
  if (res?.batches > 1) return `${channelLabel} will go to ${who}${skipped} in ${res.batches} batches. Track it on the Bulk Actions page.`;
  if (res?.status === "scheduled") return `${channelLabel} scheduled for ${who}${skipped}. It sends on the server - no need to keep this page open.`;
  return `Sending ${channelLabel} to ${who}${skipped}. Track it on the Bulk Actions page.`;
}

// ---- Bulk Actions log (older records) ----------------------------------------------------
/** "Drip: 100 every 2 hours" for records written before `schedule` existed. */
export function describeDelivery(action) {
  if (!action) return "";
  if (action.mode === "scheduled") return `Scheduled for ${new Date(action.scheduled_at).toLocaleString()}`;
  if (action.mode === "drip") {
    const d = action.drip || action.drip_config || {};
    return `Drip: ${d.batchQuantity} every ${d.repeatAfter} ${d.repeatUnit}`;
  }
  return "Sent all at once";
}

export const ACTIVE_STATUSES = ["preparing", "scheduled", "in_progress", "paused"];
export const isPending = (a) => ACTIVE_STATUSES.includes(a?.status);

/** Pending = still working or waiting; Completed = finished (also cancelled / failed), like HighLevel's toggle. */
export function filterActions(actions, view) {
  return (actions || []).filter((a) => (view === "completed" ? !isPending(a) : isPending(a)));
}

export function progressOf(action) {
  const s = action?.stats || {};
  const eligible = Number(s.eligible ?? s.total ?? 0);
  const done = (s.sent || 0) + (s.failed || 0);
  return { eligible, done, percent: eligible > 0 ? Math.min(100, Math.round((done / eligible) * 100)) : 0 };
}

const scheduled = (a) => (a?.schedule?.mode || a?.mode) === "scheduled" || (a?.schedule?.mode || a?.mode) === "drip";
/** Messages: pause / resume any time; contacts jobs only when they run on a schedule. */
// bulk SMS / WhatsApp / email jobs (send_*) can be paused in every mode, like GoHighLevel; contacts jobs only on a schedule
const pausable = (a) => a?.runner !== "browser" && (a?.runner !== "server" || scheduled(a) || /^send_/.test(a?.type || ""));
export const canPause = (a) => ["scheduled", "in_progress", ...(a?.runner === "server" ? ["queued"] : [])].includes(a?.status) && pausable(a);
export const canResume = (a) => a?.status === "paused" && pausable(a);
export const canCancel = (a) => ["scheduled", "in_progress", "paused", "preparing"].includes(a?.status);
export const canRunNow = (a) => ["scheduled", "in_progress"].includes(a?.status) && scheduled(a) && a?.runner !== "browser";
/** The schedule of a paused job can be edited (messages: mode too; contacts jobs: timing only). */
export const canEditSchedule = (a) => a?.status === "paused" && a?.runner !== "browser" && Boolean(a?.schedule) && (a?.runner !== "server" || scheduled(a));
