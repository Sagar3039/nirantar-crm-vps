/**
 * Audit entries for things that are not a record write the triggers can see (or that the server knows more about than
 * a trigger would): messages a person sent, workflow enrolments made by hand, sign-ins, merges, deletes made by the
 * server for someone. One call each from the place that does the work. Never throw (writeAudit swallows errors).
 */
const { writeAudit } = require("../lib/audit");
const { contactName } = require("./records");
const auditContext = require("./context");

const CHANNEL_LABEL = { sms: "SMS", mms: "MMS", whatsapp: "WhatsApp", email: "Email" };

/** A person sent a message from Conversations / a contact (sendSms / sendEmail callables). */
function messageSent({ accountId, agencyId = null, caller, channel, to, contact = null, activityId = null, request = null }) {
  const label = CHANNEL_LABEL[channel] || "Message";
  return writeAudit({
    agencyId, subAccountId: accountId, actor: caller, action: "message.sent", module: "conversations",
    targetType: contact ? "Contact" : "Activity", documentId: contact?.id || activityId, documentName: contact ? contactName(contact) : String(to || ""),
    summary: `${label} sent${to ? ` to ${String(to).replace(/^whatsapp:/, "")}` : ""}`,
    links: { contact_id: contact?.id || null, activity_id: activityId }, request,
    metadata: { channel },
  });
}

/** Contacts added to / removed from a workflow by a person (or a bulk action they started). */
function workflowEnrollment({ accountId, agencyId = null, actor, automation, contact, removed = false, bulkActionId = null, request = null }) {
  const wf = automation?.name || "a workflow";
  return writeAudit({
    agencyId, subAccountId: accountId, actor, action: removed ? "workflow.contact_removed" : "workflow.contact_enrolled", module: "workflows",
    targetType: "Contact", documentId: contact?.id || null, documentName: contact ? contactName(contact) : null,
    summary: `${removed ? "Removed from" : "Added to"} workflow "${wf}"`,
    links: { workflow_id: automation?.id || null, contact_id: contact?.id || null, bulk_action_id: bulkActionId }, request,
  });
}

/**
 * A sign-in: one entry per sign-in session (the ID token's auth_time), however often the app re-checks the profile.
 * Agency-level (the agency's log), since signing in is not tied to one sub-account.
 */
function signedIn({ uid, profile, authTime, request = null, provider = null }) {
  const agencyId = profile?.agency_id || (["platform_admin", "platformAdmin"].includes(profile?.role) ? "platform" : null);
  if (!uid || !agencyId || !authTime) return Promise.resolve(null);
  return writeAudit({
    agencyId, actor: { uid, profile }, action: "auth.signed_in", module: "security",
    targetType: "user", documentId: uid, documentName: profile?.email || null,
    summary: `Signed in${provider ? ` with ${provider}` : ""}`, request, metadata: { auth_time: authTime, provider },
  }, { id: `signin_${uid}_${authTime}`, ifAbsent: true });
}

/** Contacts merged (mergeContacts): one entry for the contact kept, one per duplicate removed. */
async function contactsMerged({ accountId, agencyId = null, caller, primary, duplicates, request = null }) {
  const keep = contactName(primary || {});
  await writeAudit({
    agencyId, subAccountId: accountId, actor: caller, action: "contact.merged", module: "contacts",
    targetType: "Contact", documentId: primary?.id, documentName: keep,
    summary: `Merged ${duplicates.length} duplicate${duplicates.length === 1 ? "" : "s"} into this contact: ${duplicates.map((d) => contactName(d)).join(", ").slice(0, 200)}`,
    links: { contact_id: primary?.id }, request, metadata: { merged_ids: duplicates.map((d) => d.id) },
  });
  for (const d of duplicates) {
    await writeAudit({
      agencyId, subAccountId: accountId, actor: caller, action: "contact.merged", module: "contacts",
      targetType: "Contact", documentId: d.id, documentName: contactName(d),
      summary: `Merged into ${keep} and removed`, links: { contact_id: primary?.id }, request,
    });
  }
}

/**
 * An integration connected / changed / disconnected (Twilio, calendars ...). `accountId` may be a sub-account or a
 * credentials key: "agency_default:<agencyId>" (the agency's own) or "agency_default" (the platform's).
 */
function integrationTarget(accountId) {
  const key = String(accountId || "");
  if (!key || key === "validate") return null; // "test these credentials" calls change nothing
  if (key.startsWith("agency_default:")) return { agencyId: key.slice("agency_default:".length), subAccountId: null };
  if (key === "agency_default") return { agencyId: "platform", subAccountId: null };
  return { agencyId: null, subAccountId: key };
}

function integrationChanged({ accountId, actor, action, name, summary, request = null }) {
  const target = integrationTarget(accountId);
  if (!target) return Promise.resolve(null);
  return writeAudit({
    ...target, actor, action, module: "integrations", targetType: "integration", documentId: name, documentName: name, summary, request,
  });
}

/** A record the server deleted for someone (the trigger cannot name who: the deleted document carries no stamp). */
function recordDeleted({ accountId, agencyId = null, actor = null, action, module, collection, id, name, summary, links = null, request = null }) {
  return writeAudit({
    agencyId, subAccountId: accountId, actor: actor || auditContext.currentActor(), action, module,
    targetType: collection, documentId: id, documentName: name, summary, links, request,
  });
}

module.exports = { messageSent, workflowEnrollment, signedIn, contactsMerged, integrationChanged, integrationTarget, recordDeleted };
