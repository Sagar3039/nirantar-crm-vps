/**
 * Workflow actions on opportunities, contacts, custom values and memberships (ports of functions/src/automation/
 * runner.js actionUpsertOpportunity ... and actions/contact.js, actions/commerce.js): same configs and run-log texts.
 *
 * All of them are "db" actions (actions.js): run(tx, x) -> message, inside the transaction that also moves the run.
 * Everything is read and written through the app's own modules (repo/deals, repo/contacts, repo/contactMatch,
 * memberships/repo), always within run.automation.sub_account_id. The transaction's outbox actor is the workflow
 * (runner.workflowActor), so "opportunity stage changed", "contact created" ... fire for OTHER workflows, never for the
 * one that made the change, and a chain of workflows stops after engine.MAX_AUTOMATION_HOPS.
 *
 * preview(x) -> { outcome, detail } is the dry run ("Preview" in the builder): reads only.
 */
import { contactDoc } from "../lib/contactModel.js";
import { DEAL_STATUSES, currencyFor, dealDoc, findStage, parseDealInput } from "../lib/dealModel.js";
import { deleteDeals, getDeal, getPipeline, insertDeal, updateDeal } from "../repo/deals.js";
import { createOrMatchContact, findMatchingContact } from "../repo/contactMatch.js";
import { softDeleteContacts } from "../repo/contacts.js";
import { getOffer, grantAccess, revokeAccess } from "../memberships/repo.js";
import { engine, types } from "./engine.js";
import { contactName, failStep, memberName } from "./model.js";
import { activeTeamMember, assigneeAliases, renderFor, resolveAssignedUser, resolveOwnerChoice } from "./context.js";

const A = engine.ACTION_TYPES;
const X = types.EXTRA_ACTION_TYPES;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Most opportunities of one contact a step touches (nobody has more; keeps a broken record from running away). */
const MAX_DEALS = 500;
const MAX_CUSTOM_VALUE = 5000;

const accountOf = (run) => run.automation.sub_account_id;
const actorOf = (run) => `workflow:${run.automation.id}`;
const opportunities = (n) => `${n} opportunit${n === 1 ? "y" : "ies"}`;
const textOf = async (db, run, value) => (await renderFor(db, run, value ?? "")).trim();

/** A refusal of the app's own modules (a 4xx, InputError) is a normal step failure: shown, never retried. */
const asStep = (fn, prefix = "") => async (...args) => {
  try {
    return await fn(...args);
  } catch (err) {
    if (err?.isStepFailure) throw err;
    if (Number(err?.statusCode) >= 400 && Number(err?.statusCode) < 500) return failStep(`${prefix}${err.message}`);
    throw err;
  }
};
const asPreview = (fn) => async (x) => {
  try {
    return await fn(x);
  } catch (err) {
    return { outcome: "would_fail", detail: err?.message || "This step would fail." };
  }
};
const action = (run, preview, prefix = "") => ({ external: false, run: asStep(run, prefix), preview: asPreview(preview) });

/* ---- opportunities ------------------------------------------------------------------------------------------------ */

const statusOf = (deal) => String(deal?.status || "open").toLowerCase();

async function stepPipeline(db, x) {
  const pipeline = await getPipeline(db, accountOf(x.run), String(x.cfg.pipeline_id || ""));
  if (!pipeline) failStep("Pipeline not found in this sub-account (it may have been deleted).");
  const stages = (Array.isArray(pipeline.stages) ? pipeline.stages : []).filter(Boolean).map((s) => (typeof s === "string" ? { id: s, name: s } : s));
  if (!stages.length) failStep(`Pipeline "${pipeline.name || ""}" has no stages.`);
  return { ...pipeline, stages };
}

/**
 * The opportunity an update changes: the contact's one in that pipeline. v2 steps: the one the run is about, else the
 * newest open one, else the newest; older steps: the newest open one only.
 */
async function existingDeal(db, run, pipelineId, modern, lock) {
  const { rows } = await db.query(
    `SELECT * FROM deals WHERE sub_account_id = $1 AND contact_id = $2 AND pipeline_id = $3 AND ($4 OR lower(coalesce(status, 'open')) = 'open')
      ORDER BY (id = $5) DESC, (lower(coalesce(status, 'open')) = 'open') DESC, updated_at DESC, id DESC LIMIT 1${lock ? " FOR UPDATE" : ""}`,
    [accountOf(run), run.contact.id, pipelineId, modern, (modern && run.opportunity?.id) || ""],
  );
  return rows[0] || null;
}

/** What a Create / update opportunity step does for this contact, without doing it. */
async function planUpsert(db, x, { lock = false } = {}) {
  const { cfg, run } = x;
  const modern = Number(cfg.v) >= 2;
  const pipeline = await stepPipeline(db, x);
  const { stages } = pipeline;
  const nameKey = (stage) => String(stage?.name || "").trim().toLowerCase();
  const stageAt = (stage) => (stage ? stages.findIndex((s) => nameKey(s) === nameKey(stage)) : -1);
  const stageWanted = Boolean(cfg.stage_id || cfg.stage);
  const wanted = stageWanted ? findStage({ stage_id: cfg.stage_id || null, stage: cfg.stage || "" }, stages) : null;
  if (stageWanted && !wanted) failStep(`Stage "${cfg.stage || cfg.stage_id}" does not exist in pipeline "${pipeline.name || ""}".`);
  const wantedStatus = String(cfg.status || "").toLowerCase();
  const status = DEAL_STATUSES.includes(wantedStatus) ? wantedStatus : modern ? null : "open";
  const hasValue = cfg.value !== "" && cfg.value !== undefined && cfg.value !== null && Number.isFinite(Number(cfg.value));
  const source = (await textOf(db, run, cfg.source)).slice(0, 200);
  const lostReason = String(cfg.lost_reason || "").trim().slice(0, 300);
  const pick = await resolveOwnerChoice(db, cfg.owner, run);
  const owner = pick && !pick.missing ? pick : null;
  const ownerNote = pick?.missing ? ` Owner not set: ${pick.missing}.` : "";
  const currency = currencyFor(run.subAccount);
  const titleText = String(cfg.title || "").trim();
  const existing = cfg.allow_duplicate ? null : await existingDeal(db, run, pipeline.id, modern, lock);

  if (existing) {
    const patch = {};
    let note = "";
    const target = wanted || (modern ? null : stages[0]);
    const current = findStage(existing, stages);
    if (target && stageAt(current) !== stageAt(target)) {
      if (cfg.allow_backward === false && current && stageAt(current) > stageAt(target)) note = ` Kept in "${current.name}" (moving back to "${target.name}" is turned off).`;
      else Object.assign(patch, { stage_id: target.id, stage: target.name });
    }
    if (status && status !== statusOf(existing)) patch.status = status;
    if ((patch.status || statusOf(existing)) === "lost" && lostReason && lostReason !== existing.lost_reason) patch.lost_reason = lostReason;
    if (hasValue && Number(cfg.value) !== Number(existing.value || 0)) patch.value = Number(cfg.value);
    if (source && source !== existing.source) patch.source = source;
    if (owner && owner.uid !== existing.owner_id) Object.assign(patch, { owner_id: owner.uid, owner_name: owner.name });
    if (modern && titleText) {
      const title = (await textOf(db, run, titleText)).slice(0, 300);
      if (title && title !== existing.title) patch.title = title;
    }
    return { pipeline, existing, patch, note, ownerNote, currency, name: patch.title || existing.title || existing.id };
  }

  const stage = wanted || stages[0];
  const { contact } = run;
  const title = ((await textOf(db, run, titleText || "{{full_name}}")) || contactName(contact)).slice(0, 300);
  const fields = {
    title, value: hasValue ? Number(cfg.value) : 0, pipeline_id: pipeline.id, stage_id: stage.id, stage: stage.name, status: status || "open",
    source: source || null, lost_reason: status === "lost" && lostReason ? lostReason : null, owner_id: owner?.uid || null, owner_name: owner?.name || null,
    contact_id: contact.id, contact_name: contactName(contact), contact_email: contact.email || null, contact_phone: contact.phone || null, contact_company: contact.company || null,
  };
  return { pipeline, existing: null, fields, stage, ownerNote, currency, name: title };
}

async function runUpsert(tx, x) {
  const { run } = x;
  const p = await planUpsert(tx, x, { lock: true });
  if (p.existing) {
    if (!Object.keys(p.patch).length) {
      run.opportunity = dealDoc(p.existing);
      return `Opportunity "${p.name}" already up to date.${p.note}${p.ownerNote}`;
    }
    const row = await updateDeal(tx, { accountId: accountOf(run), prev: p.existing, input: parseDealInput(p.patch), pipeline: p.pipeline, actorUid: actorOf(run), currency: p.currency });
    if (!row) failStep("The opportunity no longer exists.");
    run.opportunity = dealDoc(row);
    return `Opportunity "${p.name}"${p.patch.stage ? ` moved to "${p.patch.stage}"` : " updated"}${p.patch.status ? ` (${p.patch.status})` : ""}.${p.note}${p.ownerNote}`;
  }
  const input = parseDealInput(p.fields);
  input.extra = { ...input.extra, created_by_automation_id: run.automation.id }; // "Opportunity created" never starts this workflow again
  const row = await insertDeal(tx, {
    accountId: accountOf(run), agencyId: run.subAccount?.agency_id || null, actorUid: actorOf(run), pipeline: p.pipeline, input, currency: p.currency,
    meta: { createdBy: actorOf(run), createdVia: "workflow" },
  });
  run.opportunity = dealDoc(row);
  return `Opportunity "${p.name}" created in "${p.stage.name}"${p.fields.status !== "open" ? ` (${p.fields.status})` : ""}.${p.ownerNote}`;
}

async function previewUpsert(x) {
  const p = await planUpsert(x.db, x);
  if (!p.existing) return { outcome: "would_run", detail: `Would create the opportunity "${p.name}" in "${p.stage.name}".${p.ownerNote}` };
  if (!Object.keys(p.patch).length) return { outcome: "no_change", detail: `Opportunity "${p.name}" is already up to date.${p.note}${p.ownerNote}` };
  return { outcome: "would_run", detail: `Would ${p.patch.stage ? `move the opportunity "${p.name}" to "${p.patch.stage}"` : `update the opportunity "${p.name}"`}.${p.note}${p.ownerNote}` };
}

/** A pipeline choice of the panel: "" / "all" = any pipeline. */
const scopeOf = (cfg) => (cfg.pipeline_id && cfg.pipeline_id !== "all" ? String(cfg.pipeline_id) : null);

async function contactDeals(db, run, { scope = null, openOnly = false, lock = false } = {}) {
  if (!run.contact?.id) return [];
  const { rows } = await db.query(
    `SELECT * FROM deals WHERE sub_account_id = $1 AND contact_id = $2 AND ($3::text IS NULL OR pipeline_id = $3)
        AND (NOT $4::boolean OR lower(coalesce(status, 'open')) = 'open') ORDER BY updated_at DESC, id DESC LIMIT ${MAX_DEALS}${lock ? " FOR UPDATE" : ""}`,
    [accountOf(run), run.contact.id, scope, openOnly],
  );
  return rows;
}

/**
 * The opportunities an owner / follower step changes: the one the run is about (the triggering one, or the one a Create /
 * update opportunity step wrote) when it is in the chosen pipeline, else the contact's OPEN ones there.
 */
async function targetDeals(db, x, { lock = false } = {}) {
  const { cfg, run } = x;
  const scope = scopeOf(cfg);
  if (run.opportunity?.id) {
    const deal = await getDeal(db, accountOf(run), run.opportunity.id, { forUpdate: lock });
    if (deal && (!scope || deal.pipeline_id === scope)) return [deal];
  }
  return contactDeals(db, run, { scope, openOnly: true, lock });
}

async function writeDeal(tx, run, deal, patch) {
  const row = await updateDeal(tx, { accountId: accountOf(run), prev: deal, input: { patch }, pipeline: null, actorUid: actorOf(run) });
  if (row && run.opportunity?.id === deal.id) run.opportunity = dealDoc(row);
}

async function ownerFor(db, x) {
  if (!String(x.cfg.user || "").trim()) failStep("Choose a team member.");
  const owner = await resolveOwnerChoice(db, x.cfg.user, x.run);
  if (!owner || owner.missing) failStep(`Not assigned: ${owner?.missing || "no team member"}.`);
  return owner;
}

async function runAssignOwner(tx, x) {
  const owner = await ownerFor(tx, x);
  const deals = await targetDeals(tx, x, { lock: true });
  if (!deals.length) return "No open opportunity to assign.";
  let changed = 0;
  let kept = 0;
  for (const deal of deals) {
    if (x.cfg.only_unassigned && engine.dealOwner(dealDoc(deal))) { kept++; continue; }
    if (deal.owner_id === owner.uid) continue;
    await writeDeal(tx, x.run, deal, { owner_id: owner.uid, owner_name: owner.name });
    changed++;
  }
  const keptNote = kept ? ` ${kept} already had an owner and ${kept === 1 ? "was" : "were"} left as is.` : "";
  return changed ? `${opportunities(changed)} assigned to ${owner.name}.${keptNote}` : `Nothing to change - already assigned.${keptNote}`;
}

async function previewAssignOwner(x) {
  const owner = await ownerFor(x.db, x);
  const deals = await targetDeals(x.db, x);
  if (!deals.length) return { outcome: "no_change", detail: "No open opportunity to assign." };
  return { outcome: "would_run", detail: `Would assign ${opportunities(deals.length)} to ${owner.name}.` };
}

const followerIds = (cfg) => {
  const ids = [...new Set((Array.isArray(cfg.users) ? cfg.users : []).map((u) => String(u || "").trim()).filter(Boolean))];
  if (!ids.length) failStep("Choose at least one team member.");
  return ids;
};

async function runFollowers(tx, x, add) {
  const ids = followerIds(x.cfg);
  const members = [];
  if (add) {
    for (const id of ids) {
      const m = await activeTeamMember(tx, id, x.run);
      if (m && !members.some((o) => o.uid === m.id)) members.push({ uid: m.id, name: memberName(m) });
    }
    if (!members.length) failStep("None of the chosen team members belong to this sub-account any more.");
  }
  const deals = await targetDeals(tx, x, { lock: true });
  if (!deals.length) return "No open opportunity to update.";
  let changed = 0;
  for (const deal of deals) {
    const current = (deal.follower_ids || []).map(String);
    const names = Array.isArray(deal.follower_names) && deal.follower_names.length === current.length ? deal.follower_names : [];
    const nameOf = (id) => members.find((m) => m.uid === id)?.name || names[current.indexOf(id)] || null;
    const next = add ? [...current, ...members.map((m) => m.uid).filter((uid) => !current.includes(uid))] : current.filter((id) => !ids.includes(id));
    if (next.length === current.length) continue;
    await writeDeal(tx, x.run, deal, { follower_ids: next, follower_names: next.map(nameOf).filter(Boolean) });
    changed++;
  }
  if (!changed) return add ? "Already following." : "They were not following.";
  const who = add ? members.map((m) => m.name).join(", ") : `${ids.length} team member${ids.length === 1 ? "" : "s"}`;
  return `${add ? "Added" : "Removed"} ${who} ${add ? "to" : "from"} the followers of ${opportunities(changed)}.`;
}

async function previewFollowers(x, add) {
  const n = followerIds(x.cfg).length;
  const deals = await targetDeals(x.db, x);
  if (!deals.length) return { outcome: "no_change", detail: "No open opportunity to update." };
  return { outcome: "would_run", detail: `Would ${add ? "add" : "remove"} ${n} team member${n === 1 ? "" : "s"} ${add ? "to" : "from"} the followers of ${opportunities(deals.length)}.` };
}

const removeScope = (cfg) => {
  if (!String(cfg.pipeline_id || "")) failStep("Choose a pipeline (or all pipelines).");
  return scopeOf(cfg);
};

/** Deletes the contact's opportunities in the chosen pipeline ("all" = every one), any status, like the app's own Delete. */
async function runRemove(tx, x) {
  const { run } = x;
  const scope = removeScope(x.cfg);
  const deals = await contactDeals(tx, run, { scope, lock: true });
  if (!deals.length) return "The contact has no opportunity there - nothing removed.";
  if (run.isTest) return `Test run: would remove ${opportunities(deals.length)} (nothing is deleted during a test).`;
  const gone = await deleteDeals(tx, accountOf(run), deals.map((d) => d.id));
  if (gone.includes(run.opportunity?.id)) run.opportunity = null;
  if (gone.includes(run.contextOpportunity?.id)) run.contextOpportunity = null;
  return `Removed ${opportunities(gone.length)}.`;
}

async function previewRemove(x) {
  const deals = await contactDeals(x.db, x.run, { scope: removeScope(x.cfg) });
  if (!deals.length) return { outcome: "no_change", detail: "The contact has no opportunity there - nothing to remove." };
  return { outcome: "would_run", detail: `Would remove ${opportunities(deals.length)}.` };
}

/* ---- contacts ----------------------------------------------------------------------------------------------------- */

const stepTags = (tags) => engine.normalizeTags(Array.isArray(tags) ? tags : String(tags || "").split(",").map((t) => t.trim()).filter(Boolean));

async function emailAndPhone(db, x) {
  const email = (await textOf(db, x.run, x.cfg.email)).toLowerCase();
  const phone = await textOf(db, x.run, x.cfg.phone);
  if (email && !EMAIL_REGEX.test(email)) failStep(`"${email}" is not a valid email address.`);
  if (phone && phone.replace(/\D/g, "").length < 7) failStep(`"${phone}" is not a valid phone number.`);
  return { email, phone };
}

/**
 * "Run the next steps for this contact": the run goes on with another contact of the same sub-account. A contact who is
 * already in this workflow keeps that run; this one ends, so nobody gets every message twice. -> a note for the run log
 */
async function continueWith(tx, x, row) {
  const { run } = x;
  const accountId = accountOf(run);
  if (run.contact?.id === row.id) { run.contact = contactDoc(row); return ""; }
  if (!run.isTest) {
    await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`wf:${run.automation.id}:${row.id}`]); // the lock of enroll()
    const { rows } = await tx.query(
      `SELECT 1 FROM automation_runs WHERE sub_account_id = $1 AND automation_id = $2 AND contact_id = $3 AND id <> $4 AND status IN ('running', 'waiting') AND NOT is_test LIMIT 1`,
      [accountId, run.automation.id, row.id, run.runId],
    );
    if (rows.length) {
      run.endWorkflow = true;
      return " They are already in this workflow, so it stops here for this contact.";
    }
  }
  const doc = contactDoc(row);
  await tx.query("UPDATE automation_runs SET contact_id = $3, contact_name = $4 WHERE sub_account_id = $1 AND id = $2", [accountId, run.runId, row.id, contactName(doc)]);
  run.contact = doc;
  run.contactSwitched = true;
  const user = doc.assigned_to ? await resolveAssignedUser(tx, doc.assigned_to, accountId).catch(() => null) : null;
  run.assignedAliases = assigneeAliases(doc.assigned_to, user);
  return " The next steps run for this contact.";
}

async function newContact(db, x) {
  const { cfg, run } = x;
  const doc = { first_name: await textOf(db, run, cfg.first_name), last_name: await textOf(db, run, cfg.last_name), ...(await emailAndPhone(db, x)) };
  for (const k of Object.keys(doc)) if (!doc[k]) delete doc[k];
  if (!Object.keys(doc).length) failStep("Enter at least a name, an email or a phone number for the new contact.");
  const tags = stepTags(cfg.tags);
  return { ...doc, ...(tags.length ? { tags } : {}), status: String(cfg.status || "lead"), source: String(cfg.source || "").trim() || "Workflow", created_source: "workflow" };
}

/** Add Contact's own rule: the same email updates that contact, the same phone leaves it as it is, else a new one. */
async function runCreateContact(tx, x) {
  const { cfg, run } = x;
  const accountId = accountOf(run);
  const doc = await newContact(tx, x);
  const { row, matchedBy } = await createOrMatchContact(tx, {
    accountId, agencyId: run.subAccount?.agency_id || null, actorUid: actorOf(run), source: "workflow", doc,
    allowDuplicates: run.subAccount?.deduplication_settings?.allow_duplicates === true,
  });
  if (run.contact?.id === row.id) run.contact = contactDoc(row);
  const name = contactName(contactDoc(row));
  const note = cfg.use_contact ? await continueWith(tx, x, row) : "";
  if (matchedBy === "email") return `"${name}" is already a contact (same email) - their details were updated.${note}`;
  if (matchedBy === "phone") return `"${name}" is already a contact (same phone number) - left as is.${note}`;
  return `Contact "${name}" created.${note}`;
}

async function previewCreateContact(x) {
  const doc = await newContact(x.db, x);
  return { outcome: "would_run", detail: `Would create the contact "${contactName(doc)}" (or use the one with the same email or phone number).` };
}

async function lookup(db, x) {
  const keys = await emailAndPhone(db, x);
  if (!keys.email && !keys.phone) failStep("Find contact: there is no email or phone number to search for.");
  const { contact } = await findMatchingContact(db, accountOf(x.run), keys, { order: ["email", "phone"] });
  return { contact, what: [keys.email, keys.phone].filter(Boolean).join(" / ") };
}

async function runFindContact(tx, x) {
  const { cfg, run } = x;
  const { contact, what } = await lookup(tx, x);
  if (!contact) {
    if (cfg.if_not_found !== "end") return `No contact found for ${what} - continuing.`;
    run.endWorkflow = true;
    return `No contact found for ${what} - workflow ended.`;
  }
  return `Found "${contactName(contactDoc(contact))}".${cfg.use_contact ? await continueWith(tx, x, contact) : ""}`;
}

async function previewFindContact(x) {
  const { contact, what } = await lookup(x.db, x);
  if (contact) return { outcome: "would_run", detail: `Would find "${contactName(contactDoc(contact))}".` };
  return x.cfg.if_not_found === "end" ? { outcome: "would_end", detail: `No contact found for ${what} - the workflow would end here.` } : { outcome: "no_change", detail: `No contact found for ${what}.` };
}

/** To the Recycle Bin, like the app's own Delete (the bin shows the workflow's name under "Deleted by"). Ends the workflow. */
async function runDeleteContact(tx, x) {
  const { run } = x;
  run.endWorkflow = true;
  if (run.isTest) return "Test run: would move the contact to the Recycle Bin and end the workflow (nothing is deleted during a test).";
  const gone = await softDeleteContacts(tx, accountOf(run), [run.contact.id], { actorUid: run.automation.name || "Workflow", via: "workflow" });
  if (!gone.length) failStep("The contact no longer exists.");
  return "Contact moved to the Recycle Bin. Workflow ended.";
}

/* ---- custom values ------------------------------------------------------------------------------------------------- */

/** Saves one custom value of the sub-account and lets the run's later merge tags see it. -> { name, value, changed } | null */
export async function saveCustomValue(tx, run, id, raw) {
  const accountId = accountOf(run);
  const { rows } = await tx.query("SELECT id, name, key, value FROM custom_values WHERE sub_account_id = $1 AND id = $2 FOR UPDATE", [accountId, String(id || "")]);
  if (!rows[0]) return null;
  const value = String(raw ?? "").slice(0, MAX_CUSTOM_VALUE);
  const name = rows[0].name || rows[0].key || rows[0].id;
  if (String(rows[0].value ?? "") === value) return { name, value, changed: false };
  await tx.query("UPDATE custom_values SET value = $3, updated_at = now() WHERE sub_account_id = $1 AND id = $2", [accountId, rows[0].id, value]);
  run.mergeData?.delete(`${accountId}:cv`); // lib/mergeData.js keeps one read per run
  return { name, value, changed: true };
}

const NO_VALUE = "Custom value not found in this sub-account (it may have been deleted).";

async function runCustomValue(tx, x) {
  const out = await saveCustomValue(tx, x.run, x.cfg.custom_value_id, await renderFor(tx, x.run, x.cfg.value ?? ""));
  if (!out) failStep(NO_VALUE);
  return out.changed ? `Custom value "${out.name}" set to "${out.value}".` : `Custom value "${out.name}" already "${out.value}".`;
}

async function previewCustomValue(x) {
  const { rows } = await x.db.query("SELECT name, key, value FROM custom_values WHERE sub_account_id = $1 AND id = $2", [accountOf(x.run), String(x.cfg.custom_value_id || "")]);
  if (!rows[0]) return { outcome: "would_fail", detail: NO_VALUE };
  const value = (await renderFor(x.db, x.run, x.cfg.value ?? "")).slice(0, MAX_CUSTOM_VALUE);
  const name = rows[0].name || rows[0].key;
  return String(rows[0].value ?? "") === value ? { outcome: "no_change", detail: `Custom value "${name}" is already "${value}".` } : { outcome: "would_run", detail: `Would set custom value "${name}" to "${value}".` };
}

/* ---- memberships --------------------------------------------------------------------------------------------------- */

async function membershipTarget(db, x) {
  const { cfg, run } = x;
  const grant = cfg.action !== "revoke";
  const email = String(run.contact.email || "").trim().toLowerCase();
  if (!EMAIL_REGEX.test(email)) failStep("Membership: the contact has no valid email address (members sign in with their email).");
  const all = !grant && (!cfg.offer_id || cfg.offer_id === "all");
  const offer = all ? null : await getOffer(db, accountOf(run), cfg.offer_id);
  if (!all && !offer) failStep("Membership: the offer was not found in this sub-account (it may have been deleted).");
  return { grant, email, all, offer, name: offer?.name || "the offer" };
}

async function runMembership(tx, x) {
  const { cfg, run } = x;
  const accountId = accountOf(run);
  const t = await membershipTarget(tx, x);
  if (t.grant) {
    const res = await grantAccess(tx, {
      subAccount: { ...(run.subAccount || {}), id: accountId }, offer: t.offer, email: t.email, name: contactName(run.contact), source: "workflow",
      sendWelcome: cfg.send_welcome !== false, actorUid: actorOf(run),
    });
    if (res.skipped) failStep(`Membership: access to "${t.name}" not granted - ${String(res.reason || "Memberships are not available on this account's plan").replace(/\.$/, "")}.`);
    if (!res.newGrant) return `${t.email} already has access to "${t.name}".`;
    return `Access to "${t.name}" granted to ${t.email}.${res.welcome_email?.status === "pending" ? " The welcome email is on its way." : ""}`;
  }
  const { rows } = await tx.query("SELECT id FROM members WHERE sub_account_id = $1 AND email = $2 LIMIT 1", [accountId, t.email]);
  if (!rows[0]) return `${t.email} is not a member - nothing to revoke.`;
  const { revoked } = await revokeAccess(tx, { accountId, memberId: rows[0].id, offerId: t.all ? null : t.offer.id, reason: "workflow" });
  if (t.all) return `All membership access revoked for ${t.email}.`;
  return revoked ? `Access to "${t.name}" revoked for ${t.email}.` : `${t.email} did not have access to "${t.name}".`;
}

async function previewMembership(x) {
  const t = await membershipTarget(x.db, x);
  if (t.grant) return { outcome: "would_run", detail: `Would give ${t.email} access to "${t.name}"${x.cfg.send_welcome !== false ? " and send the welcome email" : ""}.` };
  return { outcome: "would_run", detail: t.all ? `Would revoke all membership access for ${t.email}.` : `Would revoke access to "${t.name}" for ${t.email}.` };
}

/* ---- the table ---------------------------------------------------------------------------------------------------- */

export const CRM_ACTIONS = Object.freeze({
  [A.UPSERT_OPPORTUNITY]: action(runUpsert, previewUpsert),
  [A.REMOVE_OPPORTUNITY]: action(runRemove, previewRemove),
  [A.ASSIGN_OPPORTUNITY_USER]: action(runAssignOwner, previewAssignOwner),
  [A.ADD_OPPORTUNITY_FOLLOWERS]: action((tx, x) => runFollowers(tx, x, true), (x) => previewFollowers(x, true)),
  [A.REMOVE_OPPORTUNITY_FOLLOWERS]: action((tx, x) => runFollowers(tx, x, false), (x) => previewFollowers(x, false)),
  [X.CREATE_CONTACT]: action(runCreateContact, previewCreateContact),
  [X.FIND_CONTACT]: action(runFindContact, previewFindContact),
  [X.DELETE_CONTACT]: action(runDeleteContact, async () => ({ outcome: "would_end", detail: "Would move this contact to the Recycle Bin and end the workflow." })),
  [X.UPDATE_CUSTOM_VALUE]: action(runCustomValue, previewCustomValue),
  [X.MEMBERSHIP_ACCESS]: action(runMembership, previewMembership, "Membership: "),
});
