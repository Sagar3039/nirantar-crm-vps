/**
 * Bell entries (lib/notify.js) for events that have no assigned person. Each builder is called from a Firestore
 * watcher that already exists, after its own work, inside its own try/catch - and never throws itself.
 *
 *   formSubmitted        FormSubmission created         -> form_submitted   (automation/growthTriggers.js)
 *                        to the sub-account's admins (agency owners when it has none) + the contact's assignee
 *   paymentWritten       PayTransaction succeeded       -> payment_received (automation/growthTriggers.js)
 *                        PayTransaction failed          -> payment_failed   (a customer's charge / renewal failed)
 *                        to the sub-account's admins (agency owners when it has none). Manual entries are skipped.
 *   subAccountCreated    SubAccount created             -> subaccount_created (wave/agency.js audit trigger)
 *                        to the agency's owners, except whoever created it
 *   billingAccountChanged BillingAccount -> past_due / unpaid -> payment_failed (wave/agency.js audit trigger)
 *                        a sub-account's (or the agency's own) subscription payment failed: to the agency's owners
 *                        (bell only: billing/notices.js sends the emails about it)
 *   estimateAnswered     a customer accepted / declined  -> estimate_answered (billing/payments.js)
 *                        to the sub-account's admins (agency owners when it has none) + the contact's assignee
 *
 * Every entry is deduped per (event, record, person), so a re-run never doubles it.
 */
const notify = require("./notify");

const db = () => require("./admin").db;

async function loadDoc(coll, id) {
  if (!id) return null;
  const snap = await db().collection(coll).doc(String(id)).get();
  return snap.exists ? { id: snap.id || id, ...snap.data() } : null;
}

const personName = (f) => [f?.first_name, f?.last_name].filter(Boolean).join(" ").trim() || f?.name || f?.email || f?.phone || "";

/** The contact's assigned team member, when they still have access to the sub-account. */
async function contactAssignee(contactId, subAccountId, sub) {
  if (!contactId) return null;
  const contact = await loadDoc("Contact", contactId);
  if (!contact || contact.sub_account_id !== subAccountId || !contact.assigned_to) return null;
  return require("../automation/staffNotify").assignee(contact.assigned_to, subAccountId, sub);
}

async function formSubmitted(docId, before, after) {
  try {
    if (before || !after) return [];
    const subId = after.sub_account_id;
    if (!subId) return [];
    const sub = await loadDoc("SubAccount", subId);
    const contactId = after.contact_id || after.contactId || null;
    const people = await notify.subAccountManagers(subId, sub);
    const owner = await contactAssignee(contactId, subId, sub).catch(() => null);
    if (owner) people.push({ ...owner, uid: owner.uid });
    const survey = after.form_kind === "survey";
    const formName = String(after.form_name || (survey ? "Survey" : "Form")).slice(0, 120);
    const who = personName(after.contact_fields) || after.email || after.phone || "An anonymous visitor";
    return notify.notifyMany(people, {
      type: "form_submitted",
      title: `${survey ? "Survey response" : "Form submitted"}: ${formName}`,
      body: `${who}${after.contact_created ? " · new contact" : ""}`,
      link: contactId ? `/account/${subId}/contacts/${contactId}` : `/account/${subId}/sites?tab=forms`,
      sub_account_id: subId, sub_account_name: sub?.name || "", agency_id: sub?.agency_id || after.agency_id || null,
      record_id: docId, contact_id: contactId,
    }, `form_submitted_${docId}`, { pref: "form_submitted" });
  } catch (err) {
    console.warn("[notifyEvents] form submission not announced:", err?.message);
    return [];
  }
}

async function paymentWritten(docId, before, after) {
  try {
    if (!after) return [];
    const subId = after.account_id || after.sub_account_id;
    if (!subId) return [];
    const received = after.status === "succeeded" && before?.status !== "succeeded";
    const failed = after.status === "failed" && before?.status !== "failed";
    if (!received && !failed) return [];
    // Typed in by someone on the team (manual payment, invoice marked paid by hand): they know already.
    if (after.source === "manual" || after.mode === "manual" || after.duplicate_payment) return [];
    const sub = await loadDoc("SubAccount", subId);
    const people = await notify.subAccountManagers(subId, sub);
    const amount = notify.formatMoney(after.amount_cents, after.currency || "usd");
    const payer = after.customer_name || after.customer_email || "A customer";
    const what = String(after.description || "").slice(0, 120);
    const type = received ? "payment_received" : "payment_failed";
    return notify.notifyMany(people, {
      type,
      title: received ? `Payment received: ${amount}` : `Payment failed: ${amount}`,
      body: [payer, failed ? after.failure_message || what : what].filter(Boolean).join(" · "),
      link: `/account/${subId}/payments?tab=transactions`,
      sub_account_id: subId, sub_account_name: sub?.name || "", agency_id: sub?.agency_id || null,
      record_id: docId, contact_id: after.contact_id || null,
    }, `${type}_${docId}`, { pref: type });
  } catch (err) {
    console.warn("[notifyEvents] payment not announced:", err?.message);
    return [];
  }
}

/** actorUid: whoever created it from the browser (auth context); server-side creates carry created_by. */
async function subAccountCreated(accountId, before, after, { actorUid = null } = {}) {
  try {
    if (before || !after || !after.agency_id) return [];
    // SaaS onboarding stamps who did it (billing/service.js createSaasClient); without that we can't leave them out.
    if (after.created_via === "saas" && !after.created_by && !actorUid) return [];
    const owners = await notify.agencyOwners(after.agency_id);
    const name = String(after.name || after.business_name || "Untitled").slice(0, 120);
    const via = { saas: "Signed up for one of your SaaS plans.", api: "Created through the API.", snapshot: "Created from a snapshot." }[after.created_via];
    return notify.notifyMany(owners, {
      type: "subaccount_created",
      title: `New sub-account: ${name}`,
      body: via || "A new sub-account was added to your agency.",
      link: `/account/${accountId}/dashboard`,
      sub_account_id: accountId, sub_account_name: name, agency_id: after.agency_id,
      record_id: accountId,
    }, `subaccount_created_${accountId}`, { exclude: [after.created_by, actorUid], pref: "subaccount_created", email: { platform: true } });
  } catch (err) {
    console.warn("[notifyEvents] new sub-account not announced:", err?.message);
    return [];
  }
}

/** BillingAccount/{agency_<id> | sub_<id>}: the subscription payment failed (first failure) or the account got locked. */
async function billingAccountChanged(id, before, after) {
  try {
    if (!after || !before) return [];
    const status = after.status;
    const firstFailure = status === "past_due" && before.status !== "past_due";
    const locked = status === "unpaid" && before.status !== "unpaid";
    if (!firstFailure && !locked) return [];
    const isSub = String(id).startsWith("sub_");
    const isAgency = String(id).startsWith("agency_");
    if (!isSub && !isAgency) return [];
    const subId = isSub ? after.owner_id || String(id).slice(4) : null;
    const sub = subId ? await loadDoc("SubAccount", subId) : null;
    const agencyId = after.agency_id || sub?.agency_id || (isAgency ? String(id).slice(7) : null);
    if (!agencyId) return [];
    const owners = await notify.agencyOwners(agencyId);
    const name = isSub ? sub?.name || after.billing_details?.name || "A sub-account" : "Your agency";
    const reason = String(after.last_failure?.message || "").slice(0, 120);
    const link = isAgency ? "/settings?tab=billing" : after.plan_kind === "saas" ? "/reselling" : `/account/${subId}/settings-account?tab=billing`;
    return notify.notifyMany(owners, {
      type: "payment_failed",
      title: locked ? `${name}: subscription locked for non-payment` : `${name}: subscription payment failed`,
      body: locked ? "Payment retries ran out, so the account is locked until it is paid." : `${reason || "The card was declined."} We'll retry automatically.`,
      link,
      sub_account_id: subId, sub_account_name: isSub ? name : "", agency_id: agencyId,
      record_id: id,
    }, `payment_failed_${id}_${locked ? "locked" : "failed"}_${after.past_due_since || ""}`, { pref: "payment_failed", email: false });
  } catch (err) {
    console.warn("[notifyEvents] billing failure not announced:", err?.message);
    return [];
  }
}

/** A customer accepted or declined an estimate on its public page. */
async function estimateAnswered(estimateId, est, { accepted, name = "", reason = "", at = "" } = {}) {
  try {
    const subId = est?.account_id;
    if (!subId) return [];
    const sub = await loadDoc("SubAccount", subId);
    const people = await notify.subAccountManagers(subId, sub);
    const owner = await contactAssignee(est.contact_id, subId, sub).catch(() => null);
    if (owner) people.push({ ...owner, uid: owner.uid });
    const who = String(name || est.customer_name || "The customer").slice(0, 80);
    return notify.notifyMany(people, {
      type: "estimate_answered",
      title: `Estimate ${est.number || ""} ${accepted ? "accepted" : "declined"}: ${notify.formatMoney(est.total_cents, est.currency || "usd")}`.replace(/\s+/g, " "),
      body: accepted ? `${who} accepted it.` : `${who} declined it${reason ? `: "${String(reason).slice(0, 200)}"` : "."}`,
      link: `/account/${subId}/payments?tab=estimates`,
      sub_account_id: subId, sub_account_name: sub?.name || "", agency_id: sub?.agency_id || null,
      record_id: estimateId, contact_id: est.contact_id || null,
    }, `estimate_${accepted ? "accepted" : "declined"}_${estimateId}_${at}`, {});
  } catch (err) {
    console.warn("[notifyEvents] estimate answer not announced:", err?.message);
    return [];
  }
}

module.exports = { formSubmitted, paymentWritten, subAccountCreated, billingAccountChanged, estimateAnswered };
