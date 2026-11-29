/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/automation/actions/tasks.js (taskDueDate / channelsOf are used; run* need Firestore and are not called) on 2026-11-29.
 * Pure logic shared with the Firebase engine, so both decide triggers / conditions / waits identically.
 * Update by copying the file again; do not edit the logic here. */
/**
 * Create task and Send internal notification.
 *
 * Create task  { title, description, task_type: "task" | "call" | "sms", assignee: "" | "contact_owner" | uid,
 *                due_amount, due_unit: "hours" | "days" }   (older steps: due_in_days)
 *   Manual call / manual SMS tasks (task_type) show in Conversations → Manual Actions; every task shows in Tasks.
 * Internal notification { recipients: [email], include_assigned_user, channels: { email, sms, in_app }, subject, body }
 *   Steps saved before channels existed send email only. Only people who can work in the sub-account are notified.
 *   In-app = the top-bar bell (a Notification doc, same shape as automation/staffNotify.js writes).
 */

const engine = require("./engine.cjs") /* VPS: was ../engine */;

const DUE_UNITS = { hours: 3600000, days: 86400000 };

/** The calendar date of instant `ms` in the sub-account's time zone (UTC when it has none). */
const localDate = (ms, timeZone) => engine.calendarDateOf(ms, engine.validTimeZone(timeZone) ? timeZone : "UTC");

/**
 * Due date of a new task: a date (YYYY-MM-DD) for whole days, an ISO time for hours, "" for none. Whole days are
 * counted on the sub-account's calendar (`timeZone`): "due in 1 day" at 02:00 in India is tomorrow there, not today
 * (which is what the UTC date said).
 */
function taskDueDate(cfg, now = Date.now(), timeZone = null) {
  if (cfg.due_unit && DUE_UNITS[cfg.due_unit] !== undefined) {
    const n = Number(cfg.due_amount);
    if (!Number.isFinite(n) || n <= 0) return "";
    const at = now + Math.min(n, 3650) * DUE_UNITS[cfg.due_unit];
    return cfg.due_unit === "hours" ? new Date(at).toISOString() : localDate(at, timeZone);
  }
  const days = Number(cfg.due_in_days);
  return Number.isFinite(days) && days > 0 ? localDate(now + days * 86400000, timeZone) : "";
}

const TASK_TYPES = { call: "Call", sms: "SMS" };

async function taskFields(cfg, run, H) {
  const kind = TASK_TYPES[cfg.task_type] ? cfg.task_type : "task";
  const fallbackTitle = kind === "task" ? "" : `${TASK_TYPES[kind]} {{full_name}}`;
  const title = (await H.renderFor(run, String(cfg.title || "").trim() || fallbackTitle)).trim().slice(0, 300);
  if (!title) return { error: "Task title is empty." };
  if (kind !== "task" && String(run.contact.phone || "").replace(/\D/g, "").length < 7) return { error: `This contact has no phone number for a manual ${TASK_TYPES[kind]} task.` };
  const description = (await H.renderFor(run, cfg.description || "")).trim().slice(0, 5000);
  let assignee = null;
  let note = "";
  if (cfg.assignee) {
    const pick = await H.resolveOwnerChoice(cfg.assignee, run);
    if (pick && !pick.missing) {
      const profile = await H.loadDoc("Users", pick.uid);
      assignee = { uid: pick.uid, name: pick.name, email: String(profile?.email || "").toLowerCase() };
    } else if (pick?.missing) {
      note = ` Not assigned: ${pick.missing}.`;
    }
  }
  return { kind, title, description, assignee, note, due: taskDueDate(cfg, Date.now(), H.accountTimeZone ? H.accountTimeZone(run) : null) };
}

async function runCreateTask(cfg, run, H) {
  const { automation, contact, runId } = run;
  const f = await taskFields(cfg, run, H);
  if (f.error) H.failStep(f.error);
  // Same shape as tasks created on the Tasks page / Manual Actions (Activity, type "task").
  await H.db.collection("Activity").add({
    type: "task",
    ...(f.kind !== "task" ? { task_type: f.kind } : {}),
    title: f.title,
    description: f.description || f.title,
    contact_id: contact.id,
    contact_name: H.contactName(contact),
    sub_account_id: automation.sub_account_id,
    due_date: f.due,
    status: "pending",
    direction: "internal",
    ...(f.assignee ? { assignee_id: f.assignee.uid, assigned_to: f.assignee.uid, assignee_name: f.assignee.name, owner_email: f.assignee.email } : {}),
    automation_id: automation.id,
    automation_name: automation.name || "",
    automation_run_id: runId,
    created_date: new Date().toISOString(),
  });
  const what = f.kind === "task" ? "Task" : `Manual ${TASK_TYPES[f.kind]} task`;
  return `${what} "${f.title}" created${f.due ? ` (due ${f.due})` : ""}${f.assignee ? ` for ${f.assignee.name}` : ""}.${f.note}`;
}

async function previewCreateTask(cfg, run, H) {
  const f = await taskFields(cfg, run, H);
  if (f.error) return { outcome: "would_fail", detail: f.error };
  return { outcome: "would_run", detail: `Would create the ${f.kind === "task" ? "task" : `manual ${TASK_TYPES[f.kind]} task`} "${f.title}"${f.assignee ? ` for ${f.assignee.name}` : ""}.${f.note}` };
}

// ---- Internal notification -----------------------------------------------------------------

/** Channels of the step: steps saved before channels existed send email only. */
function channelsOf(cfg) {
  const c = cfg.channels && typeof cfg.channels === "object" ? cfg.channels : null;
  if (!c) return { email: true, sms: false, in_app: false, legacy: true };
  return { email: c.email === true, sms: c.sms === true, in_app: c.in_app === true, legacy: false };
}

/** Who gets it: [{ profile, label }] of people with access, plus the emails skipped (no access). */
async function notificationRecipients(cfg, run, H) {
  const emails = Array.from(new Set((Array.isArray(cfg.recipients) ? cfg.recipients : []).map((e) => String(e || "").trim().toLowerCase()).filter(Boolean)));
  const people = [];
  const skipped = [];
  const seen = new Set();
  for (const to of emails) {
    const snap = await H.db.collection("Users").where("email", "==", to).limit(1).get();
    const profile = snap.empty ? null : { id: snap.docs[0].id, ...snap.docs[0].data() };
    if (!H.userCanAccessSubAccount(profile, run.subAccount)) { skipped.push(to); continue; }
    if (seen.has(profile.id)) continue;
    seen.add(profile.id);
    people.push({ profile, label: to });
  }
  let assignedNote = "";
  if (cfg.include_assigned_user) {
    const pick = await H.resolveOwnerChoice("contact_owner", run);
    if (pick && !pick.missing) {
      if (!seen.has(pick.uid)) {
        const profile = await H.loadDoc("Users", pick.uid);
        if (profile) { seen.add(profile.id); people.push({ profile, label: String(profile.email || pick.name).toLowerCase() }); }
      }
    } else {
      assignedNote = ` (assigned user not notified: ${pick?.missing || "none"})`;
    }
  }
  return { people, skipped, assignedNote, hadAny: emails.length > 0 || Boolean(cfg.include_assigned_user) };
}

async function notificationTexts(cfg, run, H) {
  const subject = (await H.renderFor(run, cfg.subject || "")).replace(/[\r\n]+/g, " ").trim().slice(0, 300);
  const body = (await H.renderFor(run, cfg.body || "")).trim();
  return { subject, body };
}

const userPhone = (p) => String(p?.phone_number || p?.phone || "").trim();

async function runInternalNotification(cfg, run, H) {
  const { automation, subAccount, contact, runId } = run;
  const channels = channelsOf(cfg);
  if (!channels.email && !channels.sms && !channels.in_app) H.failStep("Choose at least one way to notify (email, SMS or in-app).");
  const { people, skipped, assignedNote, hadAny } = await notificationRecipients(cfg, run, H);
  if (!hadAny) H.failStep("No recipients selected.");
  const { subject, body } = await notificationTexts(cfg, run, H);
  if (!subject || !body) H.failStep("Notification needs a subject and a message.");
  if (!people.length) H.failStep(`None of the recipients belong to this sub-account (${skipped.join(", ") || "no assigned user"})${assignedNote}.`);

  const done = { email: [], sms: [], in_app: [] };
  const missed = [];
  // In-app first: one doc per (run, step, person), so a retried step never doubles it.
  if (channels.in_app) {
    for (const { profile, label } of people) {
      const id = `wf_${runId}_${run.currentNodeId || "step"}_${profile.id}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 300);
      await H.db.collection("Notification").doc(id).set({
        user_id: profile.id, sub_account_id: automation.sub_account_id, sub_account_name: subAccount?.name || "", agency_id: subAccount?.agency_id || null,
        type: "workflow", title: subject.slice(0, 200), body: body.slice(0, 300),
        link: contact?.id ? `/account/${automation.sub_account_id}/contacts/${contact.id}` : `/account/${automation.sub_account_id}/automation`,
        record_id: null, contact_id: contact?.id || null, automation_id: automation.id, read: false, created_at: new Date().toISOString(),
      });
      done.in_app.push(label);
    }
  }
  const delivered = () => done.email.length + done.sms.length;
  const fail = (to, channel, err) => {
    const why = channel === "email" ? require("../../lib/deliveryReason").emailFailureReason(err) : err?.message || "send failed";
    // Some people already got it: retrying would message them twice, so this becomes a (permanent) step failure.
    if (delivered()) H.failStep(`Notification sent to ${[...done.email, ...done.sms].join(", ")}, but not by ${channel} to ${to}: ${why.replace(/\.$/, "")}.`);
    throw err;
  };
  if (channels.email) {
    const sender = await H.resolveWorkflowSender(run, { needDefaults: false });
    if (!sender.mailbox && !sender.service?.ready) {
      if (!channels.sms && !channels.in_app) H.failStep(H.noSenderMessage(sender));
      missed.push(`email (${String(sender.service?.problem || "no sender set up").replace(/\.$/, "")})`);
    } else {
      const fromName = sender.mailbox ? H.displayName(sender.owner) : sender.service.fromName || "Automation";
      for (const { profile, label } of people) {
        const to = String(profile.email || "").toLowerCase();
        if (!to) continue;
        try {
          await H.enforceRateLimit("email", automation.sub_account_id, H.EMAIL_RATE_LIMIT_PER_MINUTE);
          if (sender.mailbox) await H.sendFromMailbox(sender.mailbox, { to, subject, text: body, fromName });
          else await require("../../email").sendEmailInternal({ to, subject, text: body, subAccountId: automation.sub_account_id, senderName: fromName, category: "notification" });
        } catch (err) {
          fail(to, "email", err);
        }
        done.email.push(label);
      }
    }
  }
  if (channels.sms) {
    const text = `${subject}: ${body}`.replace(/\s+/g, " ").slice(0, 600);
    for (const { profile, label } of people) {
      const phone = userPhone(profile);
      if (!/^\+?[1-9]\d{7,14}$/.test(phone.replace(/[\s()-]/g, ""))) { missed.push(`${label} (no mobile number in their profile)`); continue; }
      try {
        await require("../../twilioMessaging").deliverSms(automation.sub_account_id, { to: phone, message: text });
      } catch (err) {
        fail(label, "SMS", H.providerError(err));
      }
      done.sms.push(label);
    }
  }
  if (!delivered() && !done.in_app.length) H.failStep(`Nobody could be notified: ${missed.join("; ") || "no channel worked"}.`);
  const skippedNote = skipped.length ? `; skipped (no access): ${skipped.join(", ")}` : "";
  if (channels.legacy) return `Notification sent to ${done.email.join(", ")}${skippedNote}${assignedNote}.`;
  const parts = [
    done.email.length ? `email to ${done.email.join(", ")}` : "",
    done.sms.length ? `SMS to ${done.sms.join(", ")}` : "",
    done.in_app.length ? `in-app to ${done.in_app.join(", ")}` : "",
  ].filter(Boolean);
  return `Notification sent: ${parts.join("; ")}${skippedNote}${missed.length ? `; not sent: ${missed.join(", ")}` : ""}${assignedNote}.`;
}

async function previewInternalNotification(cfg, run, H) {
  const channels = channelsOf(cfg);
  if (!channels.email && !channels.sms && !channels.in_app) return { outcome: "would_fail", detail: "Choose at least one way to notify (email, SMS or in-app)." };
  const recipients = (Array.isArray(cfg.recipients) ? cfg.recipients : []).filter(Boolean);
  if (!recipients.length && !cfg.include_assigned_user) return { outcome: "would_fail", detail: "No recipients selected." };
  const { subject, body } = await notificationTexts(cfg, run, H);
  if (!subject || !body) return { outcome: "would_fail", detail: "Notification needs a subject and a message." };
  const who = [...recipients, ...(cfg.include_assigned_user ? ["the contact's assigned user"] : [])].join(", ");
  const how = ["email", "sms", "in_app"].filter((k) => channels[k]).map((k) => (k === "in_app" ? "in-app" : k === "sms" ? "SMS" : "email")).join(" + ");
  return { outcome: "would_run", detail: `Would notify ${who} (${how}): "${subject}"`, preview: { subject, body: body.slice(0, 5000) } };
}

module.exports = { taskDueDate, channelsOf, runCreateTask, previewCreateTask, runInternalNotification, previewInternalNotification };
