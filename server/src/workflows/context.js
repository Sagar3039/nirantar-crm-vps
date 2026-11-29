/**
 * What workflow decisions read, from PostgreSQL: the contact (as its document), the sub-account, team members, the
 * contact's assignee, "is in workflow", the sub-account time zone, and the merge context for {{tags}}. Ports of
 * runner.js buildContext / withAssignee / withConditionData / teamMember / activeTeamMember / mergeContextFor.
 * `db` is a pool or a transaction client.
 */
import { loadAccountMergeData } from "../lib/mergeData.js";
import { contactDoc } from "../lib/contactModel.js";
import { getSubAccountDoc, getUserDoc } from "../repo/tenancy.js";
import { checkAccountAccess, isAdminOf } from "../auth/permissions.js";
import { engine, render } from "./engine.js";
import { memberName } from "./model.js";
import { sources } from "./sources.js";

export async function loadContact(db, accountId, contactId) {
  if (!contactId) return null;
  const { rows } = await db.query("SELECT * FROM contacts WHERE sub_account_id = $1 AND id = $2 AND deleted_at IS NULL", [accountId, contactId]);
  return contactDoc(rows[0] || null);
}

export async function loadSubAccount(db, accountId) {
  const doc = accountId ? await getSubAccountDoc(db, accountId) : null;
  return doc ? { id: accountId, ...doc } : null;
}

export async function loadUser(db, uid) {
  const doc = uid ? await getUserDoc(db, uid) : null;
  return doc ? { id: uid, uid, ...doc } : null;
}

/** runner.userCanAccessSubAccount: can this profile act in the sub-account (guard scope rules, and not a viewer there). */
export function userCanAccessSubAccount(profile, subAccount) {
  if (!profile || !subAccount || (profile.status || "active") !== "active") return false;
  if (!checkAccountAccess({ uid: profile.id, profile, accountId: subAccount.id, subAccount }).ok) return false;
  if (isAdminOf(profile, profile.id, subAccount.id, subAccount)) return true;
  return (profile.subaccount_access?.[subAccount.id]?.role || profile.role) !== "viewer";
}

/**
 * templateRender.resolveAssignedUser: Contact.assigned_to holds a uid, an email or (older Contacts page) the member's
 * name. Active users only.
 */
export async function resolveAssignedUser(db, value, accountId, cache = null) {
  const v = String(value || "").trim();
  if (!v || !accountId) return null;
  if (cache && cache.has(v)) return cache.get(v);
  let user = null;
  if (v.includes("@")) {
    const { rows } = await db.query("SELECT id FROM users WHERE email = $1 ORDER BY id LIMIT 1", [v.toLowerCase()]);
    if (rows[0]) user = await loadUser(db, rows[0].id);
  } else {
    user = await loadUser(db, v);
    if (!user) {
      const { rows } = await db.query(
        `SELECT id FROM users WHERE $1 = ANY (assigned_subaccounts)
            AND lower($2) IN (lower(coalesce(full_name, '')), lower(coalesce(display_name, '')), lower(coalesce(data ->> 'name', '')))
          ORDER BY id LIMIT 1`,
        [accountId, v],
      );
      if (rows[0]) user = await loadUser(db, rows[0].id);
    }
  }
  if (user && (user.status || "active") !== "active") user = null;
  if (cache) cache.set(v, user);
  return user;
}

/** runner.activeTeamMember: a member (uid, email or name) who can work in the run's sub-account, else null. */
export async function activeTeamMember(db, value, run) {
  if (!run.mergeUsers) run.mergeUsers = new Map();
  const user = await resolveAssignedUser(db, value, run.automation.sub_account_id, run.mergeUsers);
  return user && userCanAccessSubAccount(user, run.subAccount) ? user : null;
}

/** runner.resolveOwnerChoice: a uid, or "contact_owner". -> { uid, name } | { missing } | null */
export async function resolveOwnerChoice(db, choice, run) {
  const value = String(choice || "").trim();
  if (!value) return null;
  if (value === "contact_owner") {
    if (!run.contact?.assigned_to) return { missing: "the contact has no assigned team member" };
    const user = await activeTeamMember(db, run.contact.assigned_to, run);
    return user ? { uid: user.id, name: memberName(user), email: String(user.email || "").toLowerCase() } : { missing: "the contact's assigned team member no longer has access to this sub-account" };
  }
  const user = await activeTeamMember(db, value, run);
  return user ? { uid: user.id, name: memberName(user), email: String(user.email || "").toLowerCase() } : { missing: "the chosen team member is no longer on this sub-account's team" };
}

/** Every way the contact's assignee may be written (uid, email, name). runner.assigneeAliases */
export function assigneeAliases(raw, user) {
  const names = user ? [user.id, user.email, memberName(user), user.full_name, user.name, user.display_name] : [];
  return Array.from(new Set([raw, ...names].map((v) => String(v || "").trim()).filter(Boolean)));
}

/** runner.buildContext for one engine event. */
export async function buildContext(db, event) {
  let contact = event.contactId ? await loadContact(db, event.subAccountId, event.contactId) : null;
  if (contact && contact.sub_account_id !== event.subAccountId) contact = null;
  const opportunity = event.collection === "Deal" ? event.record || null : null;
  return {
    contact,
    opportunity,
    opportunitySource: opportunity ? "trigger" : null,
    appointment: event.collection === "Appointment" ? event.record || null : null,
    pipeline: event.collection === "Deal" ? await sources.loadPipeline(db, event.subAccountId, event.payload?.pipeline_id || event.record?.pipeline_id) : null,
    workflow: {},
  };
}

/** runner.withOpportunity: workflows that read opportunity.* get the contact's latest deal (when the deals module provides it). */
export async function withOpportunity(db, ctx, subAccountId, automations) {
  if (ctx.opportunity || !ctx.contact?.id || !automations.some(engine.usesOpportunity)) return ctx;
  const latest = await sources.latestDealOf(db, subAccountId, ctx.contact.id);
  return latest ? { ...ctx, opportunity: latest, opportunitySource: "latest" } : ctx;
}

const READS_ASSIGNEE = /contact\.assigned_to/;

/** runner.withAssignee */
export async function withAssignee(db, ctx, subAccountId, automations) {
  const raw = String(ctx.contact?.assigned_to || "").trim();
  if (!raw) return ctx;
  const reads = automations.some((a) => READS_ASSIGNEE.test(JSON.stringify([a?.conditions, engine.getSteps(a), ...engine.getTriggers(a).map((t) => t.conditions)])));
  if (!reads) return ctx;
  const user = await resolveAssignedUser(db, raw, subAccountId).catch(() => null);
  return { ...ctx, assignedAliases: assigneeAliases(raw, user) };
}

/** runner.withConditionData: time zone, "is in workflow", the contact's appointment (when the calendars module provides it). */
export async function withConditionData(db, ctx, subAccountId, automations, subAccount = null) {
  if (!ctx) return ctx;
  const list = (automations || []).filter(Boolean);
  if (!ctx.timeZone) {
    const tz = [subAccount?.timezone, ...list.map((a) => a?.settings?.time_window?.timezone)].find((z) => engine.validTimeZone(z));
    if (tz) ctx.timeZone = tz;
  }
  const contactId = ctx.contact?.id;
  if (contactId && !Array.isArray(ctx.activeWorkflowIds) && list.some(engine.usesWorkflowMembership)) {
    const { rows } = await db.query(
      `SELECT DISTINCT automation_id FROM automation_runs
        WHERE sub_account_id = $1 AND contact_id = $2 AND status IN ('running', 'waiting') AND NOT is_test`,
      [subAccountId, contactId],
    );
    ctx.activeWorkflowIds = rows.map((r) => r.automation_id);
  }
  if (contactId && !ctx.appointment && list.some(engine.usesAppointment)) {
    ctx.appointment = await sources.nextAppointmentOf(db, subAccountId, contactId).catch(() => null);
  }
  return ctx;
}

/** runner.accountTimeZone */
export function accountTimeZone(run) {
  return [run.subAccount?.timezone, run.automation?.settings?.time_window?.timezone].find((tz) => engine.validTimeZone(tz)) || null;
}

/**
 * runner.mergeContextFor: contact, assigned user, location (the sub-account), opportunity, appointment, trigger data,
 * AI output, custom values / custom field keys / trigger links (src/lib/mergeData.js).
 */
export async function mergeContextFor(db, run, texts) {
  const list = Array.isArray(texts) ? texts : [texts];
  const need = render.mergeNeeds(list);
  if (!run.mergeUsers) run.mergeUsers = new Map();
  let user = null;
  if (need.user && run.contact?.assigned_to) user = await resolveAssignedUser(db, run.contact.assigned_to, run.automation.sub_account_id, run.mergeUsers).catch(() => null);
  const wantsOpp = list.some((t) => /\{\{\s*opportunity\./i.test(String(t ?? "")));
  const wantsAppt = list.some((t) => /\{\{\s*appointment\./i.test(String(t ?? "")));
  if (!run.mergeData) run.mergeData = new Map();
  const acc = await loadAccountMergeData(db, run.automation.sub_account_id, list, run.mergeData).catch(() => ({ customValues: {}, customFieldKeys: null, triggerLinks: null }));
  return {
    contact: run.contact || {},
    user: user || {},
    location: run.subAccount ? { ...run.subAccount } : { id: run.automation.sub_account_id },
    customValues: acc.customValues,
    customFieldKeys: acc.customFieldKeys,
    triggerLinks: acc.triggerLinks,
    extra: {},
    opportunity: wantsOpp ? run.opportunity || run.contextOpportunity || {} : {},
    ...(wantsAppt && run.appointment ? { appointment: run.appointment } : {}),
    trigger: run.triggerPayload || {},
    ai: { output: run.aiOutput || "" },
  };
}

export async function renderFor(db, run, text) {
  const value = String(text ?? "");
  if (!value.includes("{{")) return value;
  return render.renderTemplate(value, await mergeContextFor(db, run, [value]));
}
