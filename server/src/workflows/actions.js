/**
 * Workflow actions on PostgreSQL. Same configs, checks and run-log texts as the Firebase actions (runner.js and
 * functions/src/automation/actions/*); the pure rules are the vendored ones.
 *
 * Two kinds:
 *   db       run(tx, x) -> message. Runs INSIDE the transaction that also moves the run to its next step: the CRM write
 *            and the run position commit together (exactly once, even across crashes).
 *   external prepare(x) -> plan (checks + rendering, no side effects; a step failure here sends nothing)
 *            before?(tx, x, plan)  DB writes that must exist before the call (committed with the "sending" mark)
 *            send(x, plan) -> result (the provider call; x.key = idempotency key <run>:<node>:<seq>)
 *            record(tx, x, plan, result) -> message (conversation entry etc., committed with the next position)
 * x = { cfg, run, ctx, node, services, key, db (pool, reads only), isTest }.
 * Every contact write is made with the workflow as actor (outbox actor { type: "workflow", id, run_id, hops }), which
 * is what keeps a workflow from re-triggering itself and stops ping-pong chains (engine.recordWriteSource).
 */
import { contactDoc, parseContactInput } from "../lib/contactModel.js";
import { updateContact } from "../repo/contacts.js";
import { newId } from "../lib/ids.js";
import { engine, contactRules, taskRules, webhookRules, types, render, netGuard } from "./engine.js";
import { automationDoc, contactName, failStep, memberName, displayName } from "./model.js";
import { accountTimeZone, activeTeamMember, assigneeAliases, mergeContextFor, renderFor, resolveOwnerChoice, userCanAccessSubAccount, loadUser } from "./context.js";
import { enroll, stopRun } from "./enroll.js";
import { billingHooksFor } from "../billing/hooks.js";
import { CRM_ACTIONS, saveCustomValue } from "./crmActions.js";
import { attachedFiles, emailFiles, mediaLinks } from "./attachments.js";

const A = engine.ACTION_TYPES;
const X = types.EXTRA_ACTION_TYPES;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DND_CHANNELS = ["all", "sms", "email", "calls", "inbound", "whatsapp", "live_chat", "facebook", "instagram"];

const isDnd = (contact, channel) => {
  const dnd = contact?.dnd_settings || {};
  return Boolean(dnd.all || dnd[channel]);
};

/** Writes `patch` (document field names, dotted custom_fields.<id> / dnd_settings.<k>) on the run's contact. */
async function writeContact(tx, run, patch) {
  const row = await updateContact(tx, {
    accountId: run.automation.sub_account_id, id: run.contact.id, actorUid: `workflow:${run.automation.id}`, source: "workflow", input: parseContactInput(patch),
  });
  if (!row) failStep("The contact no longer exists.");
  run.contact = contactDoc(row);
  return run.contact;
}

/**
 * An Activity row (migration 102: `activities` is the one table for notes, tasks and messages). Fields that are
 * columns there (direction, status, title, numbers, provider sid, sender) are taken out of `data`.
 */
async function addActivity(tx, run, type, body, data) {
  const id = newId();
  const { direction = null, status = null, title = null, from_number: fromNumber = null, to_number: toNumber = null, provider_sid: providerSid = null, sender_id: senderId = null, description: _d, ...rest } = data || {}; // eslint-disable-line no-unused-vars
  await tx.query(
    `INSERT INTO activities (id, sub_account_id, contact_id, type, direction, status, title, body, from_number, to_number, provider_sid, sender_id, data)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
    [id, run.automation.sub_account_id, run.contact.id, type, direction || (type === "note" || type === "task" ? "internal" : null), status, title, body,
      fromNumber, toNumber, providerSid, senderId, {
        ...rest, created_by: `workflow:${run.automation.id}`, automation_id: run.automation.id, automation_name: run.automation.name || "", automation_run_id: run.runId, ...(run.isTest ? { test: true } : {}),
      }],
  );
  return id;
}

const label = (run) => `Automation: ${run.automation.name || "Workflow"}`;

/* ---- contact actions (db) --------------------------------------------------------------------------------------- */

async function runTag(tx, x, add) {
  const { cfg, run } = x;
  const tag = String(cfg.tag || "").trim();
  if (!tag) failStep("No tag configured.");
  const { changed, tags } = engine.applyTagChange(run.contact.tags, tag, add);
  if (!changed) return add ? `Contact already has tag "${tag}".` : `Contact did not have tag "${tag}".`;
  await writeContact(tx, run, { tags });
  return add ? `Tag "${tag}" added.` : `Tag "${tag}" removed.`;
}

const currentValue = (contact, field) => (field.startsWith("custom_fields.") ? contact.custom_fields?.[field.slice(14)] : contact[field]);

async function fieldUpdate(db, x) {
  const { cfg, run } = x;
  const field = String(cfg.field || "");
  if (!contactRules.writableField(field)) return { error: `Field "${field}" cannot be updated by a workflow.` };
  const raw = cfg.value === undefined || cfg.value === null ? "" : String(cfg.value);
  const rendered = raw.includes("{{") ? await renderFor(db, run, raw) : raw;
  const checked = contactRules.checkFieldValue(field, rendered);
  if (checked.error) return checked;
  return { field, value: checked.value };
}

async function runUpdateField(tx, x) {
  const out = await fieldUpdate(tx, x);
  if (out.error) failStep(out.error);
  const { field, value } = out;
  if (String(currentValue(x.run.contact, field) ?? "") === value) return `"${field}" already set to "${value}".`;
  await writeContact(tx, x.run, { [field]: value === "" ? null : value });
  return value ? `"${field}" set to "${value}".` : `"${field}" cleared.`;
}

/** Round-robin cursor of one step (AutomationState rr_next), taken under a row lock. contact.js chooseAssignee */
async function chooseAssignee(tx, x, { readOnly = false } = {}) {
  const { cfg, run, node } = x;
  if (cfg.mode !== "round_robin") {
    const value = String(cfg.user || "").trim();
    if (!value) return { error: "No team member selected." };
    const member = await activeTeamMember(tx, value, run);
    return member ? { member } : { error: `"${value}" is not an active member of this sub-account's team - choose another team member.` };
  }
  const ids = Array.from(new Set((Array.isArray(cfg.users) ? cfg.users : []).map((u) => String(u || "").trim()).filter(Boolean)));
  if (!ids.length) return { error: "Choose the team members to rotate between." };
  const members = [];
  for (const id of ids) members.push(await activeTeamMember(tx, id, run));
  if (!members.some(Boolean)) return { error: "None of the team members in the rotation are active on this sub-account's team any more." };
  const stepId = node?.id || "assign";
  if (!readOnly) await tx.query("INSERT INTO automation_state (automation_id, step_id, kind, data) VALUES ($1, $2, 'round_robin', '{}') ON CONFLICT DO NOTHING", [run.automation.id, stepId]);
  const { rows } = await tx.query(`SELECT data FROM automation_state WHERE automation_id = $1 AND step_id = $2${readOnly ? "" : " FOR UPDATE"}`, [run.automation.id, stepId]);
  const picked = contactRules.pickNext(members, rows[0]?.data?.rr_next);
  if (!readOnly) {
    await tx.query(
      `INSERT INTO automation_state (automation_id, step_id, kind, data) VALUES ($1, $2, 'round_robin', $3)
       ON CONFLICT (automation_id, step_id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
      [run.automation.id, stepId, { rr_next: picked.next, rr_size: members.length }],
    );
  }
  return { member: picked.member, rotation: true };
}

async function runAssignUser(tx, x) {
  const { cfg, run } = x;
  if (cfg.only_unassigned && String(run.contact.assigned_to || "").trim()) return "The contact already has an assigned user - left as is.";
  const pick = await chooseAssignee(tx, x);
  if (pick.error) failStep(pick.error);
  const { member } = pick;
  const name = memberName(member);
  if (String(run.contact.assigned_to || "") === member.id) return `Already assigned to ${name}.${pick.rotation ? " (round robin)" : ""}`;
  await writeContact(tx, run, { assigned_to: member.id });
  run.assignedAliases = assigneeAliases(member.id, member);
  return `Assigned to ${name}${pick.rotation ? " (round robin)" : ""}.`;
}

async function runRemoveAssignedUser(tx, x) {
  if (!String(x.run.contact.assigned_to || "")) return "Contact was not assigned.";
  await writeContact(tx, x.run, { assigned_to: null });
  x.run.assignedAliases = [];
  return "Assigned user removed.";
}

async function runSetDnd(tx, x) {
  const { cfg, run } = x;
  const channel = String(cfg.channel || "");
  if (!DND_CHANNELS.includes(channel)) failStep("Choose a DND channel.");
  const enabled = cfg.enabled !== false && cfg.enabled !== "off";
  const current = run.contact.dnd_settings || {};
  if (Boolean(current[channel]) === enabled) return `DND "${channel}" already ${enabled ? "on" : "off"}.`;
  await writeContact(tx, run, { [`dnd_settings.${channel}`]: enabled });
  return `DND "${channel}" turned ${enabled ? "on" : "off"}.`;
}

/* ---- appointments (calendars module tables, 401_calendars_core.sql) ------------------------------------------- */

const APPOINTMENT_STATUSES = ["scheduled", "confirmed", "completed", "cancelled", "no_show"];

/**
 * The appointment an "Update appointment status" step changes (runner.js stepAppointment): which "auto" (default) =
 * the triggering appointment, else the contact's appointment with the latest start; "next" = the contact's next
 * upcoming one that is not cancelled. Blocked time is never an appointment here.
 */
async function stepAppointment(db, x, { forUpdate = false } = {}) {
  const { cfg, run } = x;
  const accountId = run.automation.sub_account_id;
  const lock = forUpdate ? " FOR UPDATE" : "";
  if (cfg.which !== "next" && run.recordCollection === "Appointment" && run.recordId) {
    const { rows } = await db.query(`SELECT id, sub_account_id, title, status FROM appointments WHERE sub_account_id = $1 AND id = $2 AND type IS DISTINCT FROM 'blocked'${lock}`, [accountId, run.recordId]);
    if (rows[0]) return rows[0];
  }
  if (!run.contact?.id) return null;
  const sql = cfg.which === "next"
    ? `SELECT id, sub_account_id, title, status FROM appointments WHERE sub_account_id = $1 AND contact_id = $2 AND type IS DISTINCT FROM 'blocked'
         AND start_time >= now() AND lower(coalesce(status, '')) NOT IN ('cancelled', 'canceled') ORDER BY start_time, id LIMIT 1${lock}`
    : `SELECT id, sub_account_id, title, status FROM appointments WHERE sub_account_id = $1 AND contact_id = $2 AND type IS DISTINCT FROM 'blocked'
         ORDER BY start_time DESC NULLS LAST, id DESC LIMIT 1${lock}`;
  const { rows } = await db.query(sql, [accountId, run.contact.id]);
  return rows[0] || null;
}

async function runUpdateAppointmentStatus(tx, x) {
  const status = String(x.cfg.status || "");
  if (!APPOINTMENT_STATUSES.includes(status)) failStep("Choose an appointment status.");
  const appt = await stepAppointment(tx, x, { forUpdate: true });
  if (!appt) failStep(x.cfg.which === "next" ? "This contact has no upcoming appointment to update." : "This contact has no appointment to update.");
  if (appt.status === status) return `Appointment already "${status}".`;
  // The run's transaction carries the workflow as outbox actor: other workflows' "Appointment status changed"
  // triggers fire on appointment.updated, this workflow's do not (engine.recordWriteSource), like the Firebase stamp.
  await tx.query(
    `UPDATE appointments SET status = $3, updated_by = $4, updated_at = now(), version = version + 1,
            extra = extra || jsonb_build_object('status_changed_by', 'workflow', 'status_changed_at', now()::text)
      WHERE sub_account_id = $1 AND id = $2`,
    [x.run.automation.sub_account_id, appt.id, status, `workflow:${x.run.automation.id}`],
  );
  return `Appointment "${appt.title || appt.id}" set to "${status}".`;
}

async function runAddNote(tx, x) {
  const { cfg, run } = x;
  const body = (await renderFor(tx, run, cfg.body || "")).trim();
  if (!body) failStep("Note is empty.");
  await addActivity(tx, run, "note", body, {
    title: "Workflow note", description: body, contact_name: contactName(run.contact), owner_email: "", owner_name: label(run), visibility: "internal",
    direction: "internal", status: "completed", automated: true,
  });
  return "Note added to the contact.";
}

const TASK_TYPES = { call: "Call", sms: "SMS" };

async function taskFields(db, x) {
  const { cfg, run } = x;
  const kind = TASK_TYPES[cfg.task_type] ? cfg.task_type : "task";
  const fallbackTitle = kind === "task" ? "" : `${TASK_TYPES[kind]} {{full_name}}`;
  const title = (await renderFor(db, run, String(cfg.title || "").trim() || fallbackTitle)).trim().slice(0, 300);
  if (!title) return { error: "Task title is empty." };
  if (kind !== "task" && String(run.contact.phone || "").replace(/\D/g, "").length < 7) return { error: `This contact has no phone number for a manual ${TASK_TYPES[kind]} task.` };
  const description = (await renderFor(db, run, cfg.description || "")).trim().slice(0, 5000);
  let assignee = null;
  let note = "";
  if (cfg.assignee) {
    const pick = await resolveOwnerChoice(db, cfg.assignee, run);
    if (pick && !pick.missing) assignee = pick;
    else if (pick?.missing) note = ` Not assigned: ${pick.missing}.`;
  }
  return { kind, title, description, assignee, note, due: taskRules.taskDueDate(cfg, Date.now(), accountTimeZone(run)) };
}

async function runCreateTask(tx, x) {
  const f = await taskFields(tx, x);
  if (f.error) failStep(f.error);
  await addActivity(tx, x.run, "task", f.description || f.title, {
    ...(f.kind !== "task" ? { task_type: f.kind } : {}), title: f.title, description: f.description || f.title, contact_name: contactName(x.run.contact),
    due_date: f.due, status: "pending", direction: "internal",
    ...(f.assignee ? { assignee_id: f.assignee.uid, assigned_to: f.assignee.uid, assignee_name: f.assignee.name, owner_email: f.assignee.email } : {}),
  });
  const what = f.kind === "task" ? "Task" : `Manual ${TASK_TYPES[f.kind]} task`;
  return `${what} "${f.title}" created${f.due ? ` (due ${f.due})` : ""}${f.assignee ? ` for ${f.assignee.name}` : ""}.${f.note}`;
}

async function runAddToWorkflow(tx, x) {
  const { cfg, run } = x;
  const { rows } = await tx.query("SELECT * FROM automations WHERE id = $1", [String(cfg.workflow_id || "")]);
  const t = rows[0];
  if (!t || t.sub_account_id !== run.automation.sub_account_id) failStep("Target workflow not found in this sub-account.");
  const name = t.name || "Workflow";
  if (t.id === run.automation.id) failStep("A workflow cannot add a contact to itself.");
  if (t.status !== "active" || t.deleted_at) failStep(`"${name}" is not published.`);
  if (run.isTest) return `Test run: would add the contact to "${t.name || "workflow"}" (not enrolled during a test).`;
  const hops = (Number(run.hops) || 0) + 1;
  if (hops >= engine.MAX_AUTOMATION_HOPS) failStep(`Not added to "${t.name || "workflow"}": ${hops} workflows in a row added this contact (loop guard).`);
  const target = automationDoc(t);
  const event = {
    subAccountId: target.sub_account_id, contactId: run.contact.id, collection: "Contact", type: "added_from_workflow", hops, sourceAutomationId: run.automation.id,
    payload: { from_workflow_id: run.automation.id, from_workflow_name: run.automation.name || "" },
  };
  const status = await enroll(tx, target, event, { contact: { ...run.contact }, opportunity: null, appointment: null }, `${run.runId}_add_${target.id}`);
  return status ? `Added to "${t.name || "workflow"}".` : `Not added to "${t.name || "workflow"}" (already in it, or re-entry is off).`;
}

async function runRemoveFromWorkflow(tx, x) {
  const { cfg, run } = x;
  const scope = String(cfg.workflow_id || "");
  if (!scope) failStep("Choose a workflow.");
  const { rows } = await tx.query(
    "SELECT id, automation_id FROM automation_runs WHERE sub_account_id = $1 AND contact_id = $2 AND status = 'waiting' ORDER BY id",
    [run.automation.sub_account_id, run.contact.id],
  );
  let removed = 0;
  for (const r of rows) {
    if (r.automation_id === run.automation.id) continue;
    if (scope !== "all" && r.automation_id !== scope) continue;
    if (run.isTest) { removed++; continue; }
    if (await stopRun(tx, r.id, "Removed by another workflow's \"Remove from workflow\" step.")) removed++;
  }
  if (run.isTest) return removed ? `Test run: would remove the contact from ${removed} workflow${removed > 1 ? "s" : ""} (nothing changed during a test).` : "Contact was not waiting in the selected workflow(s).";
  return removed ? `Removed from ${removed} workflow${removed > 1 ? "s" : ""}.` : "Contact was not waiting in the selected workflow(s).";
}

async function runFormatter(tx, x) {
  const { cfg, run } = x;
  const input = await renderFor(tx, run, cfg.input);
  const operand = await renderFor(tx, run, cfg.operand);
  const out = engine.applyFormatter(cfg.operation, input, operand, { decimals: cfg.decimals, replacement: await renderFor(tx, run, cfg.replacement), timeZone: accountTimeZone(run) });
  if (!out.ok) failStep(`Formatter: ${out.error}`);
  const target = contactRules.writableField(String(cfg.output_field || "")) ? String(cfg.output_field) : null;
  if (!target) failStep("Formatter: choose where to save the result (a custom field or an updatable contact field).");
  const checked = contactRules.checkFieldValue(target, out.value);
  if (checked.error) failStep(`Formatter: ${checked.error}`);
  await writeContact(tx, run, { [target]: checked.value === "" ? null : checked.value });
  return `Saved "${checked.value}" to ${target.replace("custom_fields.", "custom field ")}.`;
}

function runGoal(tx, x) {
  const { cfg, run, ctx } = x;
  const met = (run.reachedGoalId && run.reachedGoalId === run.currentNodeId) || engine.goalMet({ config: cfg }, { ...ctx, contact: run.contact });
  if (met) {
    run.goalReached = true;
    return "Goal achieved.";
  }
  if (cfg.if_not_met === "end") {
    run.endWorkflow = true;
    return "Goal not met - workflow ended.";
  }
  return "Goal not met yet - continuing.";
}

/* ---- messages (external) ---------------------------------------------------------------------------------------- */

/** Is the message written in the step (not a saved template)? messaging.isInline */
function isInline(cfg = {}) {
  if (cfg.mode === "inline") return true;
  if (cfg.mode === "template") return false;
  return !cfg.template_id && typeof cfg.body === "string" && cfg.body.trim() !== "";
}

/** messaging.resolveTextMessage */
async function resolveTextMessage(db, x, { channel = "sms" } = {}) {
  const { cfg, run, services } = x;
  const what = channel === "whatsapp" ? "WhatsApp message" : "SMS";
  let raw;
  let templateId = null;
  const inline = isInline(cfg);
  if (inline) {
    raw = String(cfg.body || "");
  } else {
    const template = services.templates ? await services.templates.get("sms", String(cfg.template_id || ""), run.automation.sub_account_id) : null;
    if (!template || template.sub_account_id !== run.automation.sub_account_id) return { error: "Snippet or SMS template not found in this sub-account (it may have been deleted)." };
    raw = template.body;
    templateId = template.id;
  }
  const files = await attachedFiles(db, run, cfg);
  const message = (await renderFor(db, run, raw)).trim();
  if (!message && !files.length) return { error: inline ? `The ${what} is empty - write the message in the step.` : "SMS template renders to an empty message." };
  if (message.length > 1600) return { error: `The ${what} is ${message.length} characters long after filling in merge tags - the limit is 1600.` };
  return { message, templateId, attachments: mediaLinks(services, files) };
}

const smsAction = (channel) => ({
  external: true,
  async prepare(x) {
    const { run } = x;
    const content = await resolveTextMessage(x.db, x, { channel });
    if (channel === "whatsapp" && isDnd(run.contact, "whatsapp")) failStep("Contact has Do Not Disturb enabled for WhatsApp - not sent.");
    if (content.error) failStep(content.error);
    const phone = String(run.contact.phone || "").trim();
    if (channel === "sms" && isDnd(run.contact, "sms")) failStep("Contact has Do Not Disturb enabled for SMS - not sent.");
    if (phone.replace(/\D/g, "").length < 7) failStep("Contact has no valid phone number.");
    return { ...content, phone };
  },
  send(x, plan) {
    return x.services.sms.send({
      accountId: x.run.automation.sub_account_id, contactId: x.run.contact.id, to: plan.phone, from: x.cfg.from || undefined, message: plan.message,
      mediaUrls: plan.attachments.map((a) => a.url), attachments: plan.attachments, channel, idempotencyKey: x.key, workflow: { id: x.run.automation.id, run_id: x.run.runId, name: x.run.automation.name || "" },
    });
  },
  async record(tx, x, plan, sent) {
    const to = String(sent?.to || plan.phone).replace("whatsapp:", "");
    if (!sent?.recorded) {
      await addActivity(tx, x.run, channel, plan.message, {
        title: channel === "whatsapp" ? `WhatsApp Sent to ${to}` : `SMS Sent to ${to}`, description: plan.message, contact_name: contactName(x.run.contact),
        owner_email: "", owner_name: label(x.run), sender_id: x.run.automation.owner_uid || null, sender_name: label(x.run), sender_email: "",
        status: sent?.status === "queued" ? "queued" : "sent", provider_sid: sent?.id || null, direction: "outbound", to_number: sent?.to || plan.phone,
        ...(sent?.from ? { from_number: sent.from } : {}), automated: true, template_id: plan.templateId || null,
        ...(plan.attachments.length ? { attachments: plan.attachments } : {}),
      });
    }
    if (channel === "whatsapp") return `WhatsApp message sent to ${to}.`;
    return sent?.status === "queued" ? `SMS to ${to} queued: ${sent.notice || "it is sent later."}` : `SMS sent to ${to}.`;
  },
});

/** Workflow email: the inline composer or a template (templates service), sent through the email service (SES, or the owner's mailbox). */
const emailAction = {
  external: true,
  async prepare(x) {
    const { cfg, run, services } = x;
    const files = await attachedFiles(x.db, run, cfg);
    let subjectRaw;
    let bodyRaw;
    let format = cfg.body_format;
    let templateId = null;
    let template = {};
    if (!isInline(cfg)) {
      template = services.templates ? await services.templates.get("email", String(cfg.template_id || ""), run.automation.sub_account_id) : null;
      if (!template || template.sub_account_id !== run.automation.sub_account_id) failStep("Email template not found in this sub-account (it may have been deleted).");
      subjectRaw = template.subject;
      bodyRaw = template.body;
      format = template.body_format;
      templateId = template.id;
    } else {
      subjectRaw = String(cfg.subject || "");
      bodyRaw = String(cfg.body || "");
      if (!subjectRaw.trim()) failStep("Enter the email subject.");
      if (!bodyRaw.trim()) failStep("Write the email.");
    }
    const to = String(run.contact.email || "").trim();
    if (isDnd(run.contact, "email")) failStep("Contact has Do Not Disturb enabled for email - not sent.");
    if (!EMAIL_REGEX.test(to)) failStep("Contact has no valid email address.");
    const mctx = await mergeContextFor(x.db, run, [subjectRaw, bodyRaw]);
    const subject = render.renderTemplate(subjectRaw, mctx).replace(/[\r\n]+/g, " ").trim() || template.name || "(no subject)";
    let html = null;
    let text;
    if (format === "html") {
      const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
      html = render.renderTemplate(bodyRaw, mctx, { escape: esc });
      text = html.replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<br\s*\/?>/gi, "\n").replace(/<\/p>/gi, "\n\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").trim();
    } else {
      text = render.renderTemplate(bodyRaw, mctx);
    }
    const owner = run.automation.owner_uid ? await loadUser(x.db, run.automation.owner_uid) : null;
    const ownerOk = userCanAccessSubAccount(owner, run.subAccount);
    const fromName = String(cfg.from_name || template.from_name || "").trim() || (ownerOk ? displayName(owner) : "") || "Automation";
    return { to, subject, text, html, fromName, from: String(cfg.from_email || template.from_email || "").trim().toLowerCase() || undefined, templateId, ownerOk, owner, files };
  },
  async send(x, plan) {
    const attachments = await emailFiles(x.services, plan.files);
    return x.services.email.send({
      accountId: x.run.automation.sub_account_id, to: plan.to, from: plan.from, fromName: plan.fromName, subject: plan.subject, text: plan.text, html: plan.html,
      tags: { category: "workflow", automation_id: x.run.automation.id }, idempotencyKey: x.key, ...(attachments.length ? { attachments } : {}),
      // the workflow owner's Gmail / Outlook while they still have access (src/email/mailboxMail.js withMailboxSender)
      ...(plan.ownerOk && x.run.automation.owner_uid ? { mailboxOwner: x.run.automation.owner_uid, mailboxProvider: x.cfg.mailbox_provider || null, transport: x.cfg.transport || null } : {}),
    });
  },
  async record(tx, x, plan, result) {
    if (!result?.recorded) {
      await addActivity(tx, x.run, "email", plan.text, {
        title: plan.subject, description: plan.text, contact_name: contactName(x.run.contact), owner_name: plan.fromName, sender_name: plan.fromName,
        sender_id: plan.ownerOk ? x.run.automation.owner_uid : null, from_email: result?.from || null, email_provider: result?.provider || null,
        provider_message_id: result?.id || null, status: "sent", direction: "outbound", automated: true, template_id: plan.templateId || null,
        ...(plan.files.length ? { attachments: mediaLinks(x.services, plan.files, { forText: false }) } : {}),
      });
    }
    return `Email "${plan.subject}" sent to ${plan.to} from ${result?.from || plan.from || "the sub-account's sender"}.`;
  },
};

/* ---- webhooks (external) ---------------------------------------------------------------------------------------- */

function checkStatus(res, what, { okRedirect = false } = {}) {
  if (res.status >= 300 && res.status < 400 && !okRedirect) failStep(`${what} answered with a redirect (HTTP ${res.status}); redirects are not followed.`);
  if (res.status === 429 || res.status >= 500) failStep(`${what} responded with HTTP ${res.status}.`, { retryable: true });
  if (!(res.status >= 200 && res.status < 400)) failStep(`${what} responded with HTTP ${res.status}.`);
}

function parseJson(res) {
  const type = String(res.headers?.["content-type"] || "");
  const text = String(res.text || "").trim();
  if (!text || res.truncated) return undefined;
  if (!/json/i.test(type) && !/^[[{]/.test(text)) return undefined;
  try { return JSON.parse(text); } catch { return undefined; }
}

/** The helpers the vendored webhooks.buildRequest reads (H.renderFor, H.mergeContextFor, H.netGuard, H.engine). */
const helpersFor = (db) => ({
  engine,
  netGuard,
  renderFor: (run, text) => renderFor(db, run, text),
  mergeContextFor: (run, texts) => mergeContextFor(db, run, texts),
});

const webhookAction = {
  external: true,
  async prepare(x) {
    try {
      return await webhookRules.buildRequest(x.cfg, x.run, helpersFor(x.db));
    } catch (err) {
      if (err?.isStepFailure) throw err;
      return failStep(err?.message || "Webhook is not configured.");
    }
  },
  async send(x, spec) {
    // Premium workflow action (webhooks.js chargePremiumAction): metered before the request; the step key makes a
    // retried step free. Test runs are not charged. A billing refusal fails the step.
    const hooks = x.isTest ? null : x.services.billing !== undefined ? x.services.billing : billingHooksFor(x.db);
    if (hooks?.chargePremiumAction) {
      try {
        await hooks.chargePremiumAction(x.run.automation.sub_account_id, `wf:${x.key}`);
      } catch (err) {
        failStep(err.message);
      }
    }
    const res = await x.services.http.request({ url: spec.url.toString(), method: spec.method, headers: spec.headers, body: spec.body });
    checkStatus(res, "Webhook");
    return { status: res.status, data: parseJson(res), host: spec.url.host, method: spec.method };
  },
  async record(tx, x, spec, res) {
    const map = (Array.isArray(x.cfg.response_map) ? x.cfg.response_map : []).filter((m) => m && m.path && m.target).slice(0, 20);
    let mapped = "";
    if (map.length) {
      if (res.data === undefined) mapped = " The response was not JSON, so nothing was saved.";
      else {
        const saved = [];
        const missing = [];
        const patch = {};
        for (const m of map) {
          const value = webhookRules.valueAtPath(res.data, m.path);
          if (value === undefined) { missing.push(m.path); continue; }
          const text = (value === null ? "" : typeof value === "object" ? JSON.stringify(value) : String(value)).slice(0, 5000);
          const target = String(m.target);
          if (target.startsWith("custom_values.")) {
            const cv = await saveCustomValue(tx, x.run, target.slice(14), text);
            if (cv) saved.push(`${m.path} → ${cv.name}`); else missing.push(`${m.path} (that custom value no longer exists)`);
            continue;
          }
          if (!contactRules.writableField(target)) { missing.push(`${m.path} (field ${target} can't be written)`); continue; }
          const checked = contactRules.checkFieldValue(target, text);
          if (checked.error) { missing.push(`${m.path} (${checked.error})`); continue; }
          patch[target] = checked.value === "" ? null : checked.value;
          saved.push(`${m.path} → ${contactRules.fieldLabel(target)}`);
        }
        if (Object.keys(patch).length) await writeContact(tx, x.run, patch);
        mapped = `${saved.length ? ` Saved ${saved.join(", ")}.` : ""}${missing.length ? ` Not found in the response: ${missing.join(", ")}.` : ""}`;
      }
    }
    return `Webhook ${res.method} ${res.host} returned HTTP ${res.status}.${mapped}`;
  },
};

const slackAction = {
  external: true,
  async prepare(x) {
    const u = webhookRules.slackUrl(x.cfg.webhook_url);
    if (u.error) failStep(u.error);
    const text = (await renderFor(x.db, x.run, x.cfg.text || "")).trim().slice(0, 3500);
    if (!text) failStep("Slack: write the message.");
    return { url: u.url.toString(), text };
  },
  async send(x, p) {
    const res = await x.services.http.request({ url: p.url, method: "POST", headers: { "Content-Type": "application/json", "User-Agent": "Nirantar-Workflow/1.0" }, body: JSON.stringify({ text: p.text }) });
    checkStatus(res, "Slack");
    return {};
  },
  record: () => "Slack message posted.",
};

const sheetsAction = {
  external: true,
  async prepare(x) {
    const u = webhookRules.sheetsUrl(x.cfg.script_url);
    if (u.error) failStep(u.error);
    const row = {};
    for (const col of (Array.isArray(x.cfg.columns) ? x.cfg.columns : []).slice(0, 50)) {
      const key = String(col?.key || "").trim().slice(0, 100);
      if (key) row[key] = (await renderFor(x.db, x.run, col.value ?? "")).slice(0, 5000);
    }
    if (!Object.keys(row).length) failStep("Google Sheets: add at least one column.");
    return { url: u.url.toString(), row };
  },
  async send(x, p) {
    const res = await x.services.http.request({
      url: p.url, method: "POST", headers: { "Content-Type": "application/json", "User-Agent": "Nirantar-Workflow/1.0" },
      body: JSON.stringify({ row: p.row, contact_id: x.run.contact?.id || null, workflow: x.run.automation.name || "", sent_at: new Date().toISOString() }),
    });
    checkStatus(res, "Google Sheets", { okRedirect: true });
    return {};
  },
  record: (tx, x, p) => `Row added to Google Sheets (${Object.keys(p.row).length} column${Object.keys(p.row).length === 1 ? "" : "s"}).`,
};

/* ---- internal notification (external, in-app part committed first) ---------------------------------------------- */

const userPhone = (p) => String(p?.phone_number || p?.phone || "").trim();

const notifyAction = {
  external: true,
  async prepare(x) {
    const { cfg, run, db } = x;
    const channels = taskRules.channelsOf(cfg);
    if (!channels.email && !channels.sms && !channels.in_app) failStep("Choose at least one way to notify (email, SMS or in-app).");
    const emails = Array.from(new Set((Array.isArray(cfg.recipients) ? cfg.recipients : []).map((e) => String(e || "").trim().toLowerCase()).filter(Boolean)));
    if (!emails.length && !cfg.include_assigned_user) failStep("No recipients selected.");
    const people = [];
    const skipped = [];
    const seen = new Set();
    for (const to of emails) {
      const { rows } = await db.query("SELECT id FROM users WHERE email = $1 ORDER BY id LIMIT 1", [to]);
      const profile = rows[0] ? await loadUser(db, rows[0].id) : null;
      if (!userCanAccessSubAccount(profile, run.subAccount)) { skipped.push(to); continue; }
      if (seen.has(profile.id)) continue;
      seen.add(profile.id);
      people.push({ profile, label: to });
    }
    let assignedNote = "";
    if (cfg.include_assigned_user) {
      const pick = await resolveOwnerChoice(db, "contact_owner", run);
      if (pick && !pick.missing) {
        if (!seen.has(pick.uid)) {
          const profile = await loadUser(db, pick.uid);
          if (profile) { seen.add(profile.id); people.push({ profile, label: String(profile.email || pick.name).toLowerCase() }); }
        }
      } else assignedNote = ` (assigned user not notified: ${pick?.missing || "none"})`;
    }
    const subject = (await renderFor(db, run, cfg.subject || "")).replace(/[\r\n]+/g, " ").trim().slice(0, 300);
    const body = (await renderFor(db, run, cfg.body || "")).trim();
    if (!subject || !body) failStep("Notification needs a subject and a message.");
    if (!people.length) failStep(`None of the recipients belong to this sub-account (${skipped.join(", ") || "no assigned user"})${assignedNote}.`);
    return { channels, people, skipped, assignedNote, subject, body };
  },
  async before(tx, x, plan) {
    if (!plan.channels.in_app) return;
    const { run } = x;
    for (const { profile } of plan.people) {
      const id = `wf_${run.runId}_${run.currentNodeId || "step"}_${profile.id}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 300);
      await tx.query(
        `INSERT INTO staff_notifications (id, user_id, sub_account_id, sub_account_name, agency_id, type, title, body, link, contact_id, automation_id)
         VALUES ($1, $2, $3, $4, $5, 'workflow', $6, $7, $8, $9, $10) ON CONFLICT (id) DO NOTHING`,
        [id, profile.id, run.automation.sub_account_id, run.subAccount?.name || "", run.subAccount?.agency_id || null, plan.subject.slice(0, 200), plan.body.slice(0, 300),
          run.contact?.id ? `/account/${run.automation.sub_account_id}/contacts/${run.contact.id}` : `/account/${run.automation.sub_account_id}/automation`,
          run.contact?.id || null, run.automation.id],
      );
    }
  },
  async send(x, plan) {
    const done = { email: [], sms: [], in_app: plan.channels.in_app ? plan.people.map((p) => p.label) : [] };
    const missed = [];
    const delivered = () => done.email.length + done.sms.length;
    const fail = (to, channel, err) => {
      if (delivered()) failStep(`Notification sent to ${[...done.email, ...done.sms].join(", ")}, but not by ${channel} to ${to}: ${String(err?.message || "send failed").replace(/\.$/, "")}.`);
      throw err;
    };
    if (plan.channels.email) {
      for (const { profile, label: who } of plan.people) {
        const to = String(profile.email || "").toLowerCase();
        if (!to) continue;
        try {
          await x.services.email.send({ accountId: x.run.automation.sub_account_id, to, subject: plan.subject, text: plan.body, fromName: "Automation", tags: { category: "notification" }, idempotencyKey: `${x.key}:${profile.id}:email` });
        } catch (err) {
          if (err?.isStepFailure && !delivered() && (plan.channels.sms || plan.channels.in_app)) { missed.push(`email (${String(err.message).replace(/\.$/, "")})`); break; }
          fail(who, "email", err);
        }
        done.email.push(who);
      }
    }
    if (plan.channels.sms) {
      const text = `${plan.subject}: ${plan.body}`.replace(/\s+/g, " ").slice(0, 600);
      for (const { profile, label: who } of plan.people) {
        const phone = userPhone(profile);
        if (!/^\+?[1-9]\d{7,14}$/.test(phone.replace(/[\s()-]/g, ""))) { missed.push(`${who} (no mobile number in their profile)`); continue; }
        try {
          await x.services.sms.send({ accountId: x.run.automation.sub_account_id, to: phone, message: text, channel: "sms", idempotencyKey: `${x.key}:${profile.id}:sms`, internal: true });
        } catch (err) {
          fail(who, "SMS", err);
        }
        done.sms.push(who);
      }
    }
    if (!delivered() && !done.in_app.length) failStep(`Nobody could be notified: ${missed.join("; ") || "no channel worked"}.`);
    return { done, missed };
  },
  record(tx, x, plan, { done, missed }) {
    const skippedNote = plan.skipped.length ? `; skipped (no access): ${plan.skipped.join(", ")}` : "";
    if (plan.channels.legacy) return `Notification sent to ${done.email.join(", ")}${skippedNote}${plan.assignedNote}.`;
    const parts = [
      done.email.length ? `email to ${done.email.join(", ")}` : "",
      done.sms.length ? `SMS to ${done.sms.join(", ")}` : "",
      done.in_app.length ? `in-app to ${done.in_app.join(", ")}` : "",
    ].filter(Boolean);
    return `Notification sent: ${parts.join("; ")}${skippedNote}${missed.length ? `; not sent: ${missed.join(", ")}` : ""}${plan.assignedNote}.`;
  },
};

/* ---- the table ---------------------------------------------------------------------------------------------------- */

const db = (run) => ({ external: false, run });

export const ACTIONS = Object.freeze({
  [A.ADD_TAG]: db((tx, x) => runTag(tx, x, true)),
  [A.REMOVE_TAG]: db((tx, x) => runTag(tx, x, false)),
  [A.UPDATE_CONTACT_FIELD]: db(runUpdateField),
  [A.ASSIGN_USER]: db(runAssignUser),
  [A.REMOVE_ASSIGNED_USER]: db(runRemoveAssignedUser),
  [A.SET_DND]: db(runSetDnd),
  [A.UPDATE_APPOINTMENT_STATUS]: db(runUpdateAppointmentStatus),
  [A.ADD_NOTE]: db(runAddNote),
  [A.CREATE_TASK]: db(runCreateTask),
  [A.ADD_TO_WORKFLOW]: db(runAddToWorkflow),
  [A.REMOVE_FROM_WORKFLOW]: db(runRemoveFromWorkflow),
  [A.FORMATTER]: db(runFormatter),
  [A.GOAL_EVENT]: db(runGoal),
  [X.END_WORKFLOW]: db((tx, x) => { x.run.endWorkflow = true; return "Workflow ended for this contact."; }),
  [X.DRIP]: db(() => "Released from the drip."),
  [A.SEND_SMS]: smsAction("sms"),
  [X.SEND_WHATSAPP]: smsAction("whatsapp"),
  [A.SEND_EMAIL]: emailAction,
  [A.CUSTOM_WEBHOOK]: webhookAction,
  [X.SLACK_MESSAGE]: slackAction,
  [X.GOOGLE_SHEETS_ROW]: sheetsAction,
  [A.INTERNAL_NOTIFICATION]: notifyAction,
  ...CRM_ACTIONS,
});

/**
 * Steps an older workflow may hold that nothing here can run yet (type -> the name people see). The builder does not
 * offer them (src/components/automation/workflowModel.js UNAVAILABLE_STEPS: keep both lists the same), publishing
 * refuses them by name, and one that still runs fails with this message.
 */
export const UNAVAILABLE_STEPS = Object.freeze({
  [A.ADD_TO_CAMPAIGN]: "Add to campaign", [X.COPY_CONTACT]: "Copy contact to sub-account", [X.SEND_OTP]: "Send one-time code", [X.SEND_INVOICE]: "Send invoice / text-to-pay",
});
const notAvailable = (type) => `The step "${UNAVAILABLE_STEPS[type]}" isn't available yet, so it was skipped. Remove it from the workflow.`;

/**
 * Actions other modules add (documents, reputation, AI, WhatsApp templates: src/apps/*), registered at start-up:
 * registerWorkflowAction(type, def) with def like ACTIONS ({ external, prepare / send / record } or { run }), plus
 * optional preview(x) -> { outcome, detail } for dry runs and idempotent: true when a repeated send is harmless.
 */
const REGISTERED = new Map();
export function registerWorkflowAction(type, def) {
  REGISTERED.set(type, def);
}

/** The steps of a workflow that can't run yet, by name (publishing refuses them). */
export function unavailableSteps(program) {
  const found = Object.values(program?.nodes || {}).filter(({ node }) => node.kind === engine.STEP_KINDS.ACTION && UNAVAILABLE_STEPS[node.type] && !REGISTERED.has(node.type)).map(({ node }) => node.type);
  return [...new Set(found)].map((type) => UNAVAILABLE_STEPS[type]);
}

export function actionFor(type) {
  if (REGISTERED.has(type)) return REGISTERED.get(type);
  if (Object.prototype.hasOwnProperty.call(ACTIONS, type)) return ACTIONS[type];
  return {
    external: false,
    run() {
      if (UNAVAILABLE_STEPS[type]) failStep(notAvailable(type));
      return failStep(`Unsupported action "${type}".`);
    },
  };
}

/** Dry run of one action (testWorkflow dry_run): { outcome, detail, preview? }. Nothing is sent or written. */
export async function previewAction(node, run, ctx, services, pool) {
  const def = actionFor(node.type);
  const x = { cfg: node.config || {}, run, ctx, node, services, key: "preview", db: pool, isTest: true };
  try {
    if (def.preview) return await def.preview(x);
    if (def.external) {
      const plan = await def.prepare(x);
      if (node.type === A.SEND_SMS || node.type === X.SEND_WHATSAPP) return { outcome: "would_run", detail: `Would send ${node.type === A.SEND_SMS ? "an SMS" : "a WhatsApp message"} to ${plan.phone}: "${plan.message.length > 160 ? `${plan.message.slice(0, 157)}...` : plan.message}"`, preview: { to: plan.phone, message: plan.message } };
      if (node.type === A.SEND_EMAIL) return { outcome: "would_run", detail: `Would email ${plan.to}: "${plan.subject}"`, preview: { to: plan.to, subject: plan.subject, body: plan.text.slice(0, 5000) } };
      if (node.type === A.CUSTOM_WEBHOOK) return { outcome: "would_run", detail: `Would call ${plan.method} ${plan.url.host} (not called in a dry run).`, preview: { method: plan.method, url: plan.url.toString(), body: plan.body ? String(plan.body).slice(0, 5000) : "" } };
      if (node.type === A.INTERNAL_NOTIFICATION) return { outcome: "would_run", detail: `Would notify ${plan.people.map((p) => p.label).join(", ")}: "${plan.subject}"`, preview: { subject: plan.subject, body: plan.body.slice(0, 5000) } };
      return { outcome: "would_run", detail: `Would run "${node.type}".` };
    }
    if (node.type === A.ADD_TAG || node.type === A.REMOVE_TAG) {
      const tag = String(x.cfg.tag || "").trim();
      if (!tag) return { outcome: "would_fail", detail: "No tag configured." };
      const { changed, tags } = engine.applyTagChange(run.contact.tags, tag, node.type === A.ADD_TAG);
      if (!changed) return { outcome: "no_change", detail: node.type === A.ADD_TAG ? `Contact already has tag "${tag}".` : `Contact does not have tag "${tag}".` };
      run.contact = { ...run.contact, tags };
      return { outcome: "would_run", detail: node.type === A.ADD_TAG ? `Would add tag "${tag}".` : `Would remove tag "${tag}".` };
    }
    if (node.type === A.UPDATE_CONTACT_FIELD) {
      const out = await fieldUpdate(pool, x);
      if (out.error) return { outcome: "would_fail", detail: out.error };
      if (String(currentValue(run.contact, out.field) ?? "") === out.value) return { outcome: "no_change", detail: `"${out.field}" is already "${out.value}".` };
      run.contact = { ...run.contact };
      contactRules.setLocal(run.contact, out.field, out.value);
      return { outcome: "would_run", detail: out.value ? `Would set "${out.field}" to "${out.value}".` : `Would clear "${out.field}".` };
    }
    if (node.type === X.END_WORKFLOW) return { outcome: "would_end", detail: "The workflow would end here for this contact." };
    if (node.type === A.UPDATE_APPOINTMENT_STATUS) {
      const status = String(x.cfg.status || "");
      if (!APPOINTMENT_STATUSES.includes(status)) return { outcome: "would_fail", detail: "Choose an appointment status." };
      const appt = await stepAppointment(pool, x);
      if (!appt) return { outcome: "would_fail", detail: x.cfg.which === "next" ? "This contact has no upcoming appointment to update." : "This contact has no appointment to update." };
      if (appt.status === status) return { outcome: "no_change", detail: `The appointment is already "${status}".` };
      return { outcome: "would_run", detail: `Would set the appointment "${appt.title || appt.id}" to "${status}".` };
    }
    if (REGISTERED.has(node.type)) return { outcome: "would_run", detail: `Would run "${node.name || node.type}".` };
    if (UNAVAILABLE_STEPS[node.type]) return { outcome: "would_fail", detail: notAvailable(node.type) };
    if (!ACTIONS[node.type]) return { outcome: "would_fail", detail: `Unsupported action "${node.type}".` };
    return { outcome: "would_run", detail: `Would run "${node.name || node.type}".` };
  } catch (err) {
    return { outcome: "would_fail", detail: err?.message || "This step would fail." };
  }
}
