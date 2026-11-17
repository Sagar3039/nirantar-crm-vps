/**
 * Send document   { template_id, channel: "email" | "sms" | "both", company_signer?: uid, expires_days?: 0-365 }
 *   Documents & Contracts (functions/src/documents): a Document is created from the template for the contact (role
 *   "client", or the template's first role) and, when set, a team member for the "company" role (they sign second when
 *   the template signs in order), then sent exactly like the Send button does (merge tags, links, email / SMS).
 *   One document per step execution (a retried step finds the document it already made). Dry run writes nothing.
 */
const deps = {
  service: () => require("../../documents/service").getService(),
};

const CHANNELS = ["email", "sms", "both"];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function documentSettings(cfg) {
  const templateId = String(cfg?.template_id || "").trim();
  if (!templateId) return { error: "Send document: choose a template." };
  const channel = CHANNELS.includes(cfg?.channel) ? cfg.channel : "email";
  const days = cfg?.expires_days === undefined || cfg?.expires_days === "" ? 0 : Number(cfg.expires_days);
  if (!Number.isFinite(days) || days < 0 || days > 365) return { error: "Send document: expiry must be 0 to 365 days." };
  return { templateId, channel, expiresDays: Math.round(days), companySigner: String(cfg?.company_signer || "").trim() };
}

/** The contact can be reached on the step's channel (otherwise the step fails before anything is created). */
function reachProblem(contact, channel) {
  const email = String(contact?.email || "").trim();
  const phone = String(contact?.phone || "").replace(/\D/g, "");
  if (channel !== "sms" && !EMAIL_RE.test(email)) return "the contact has no valid email address";
  if (channel !== "email" && phone.length < 7) return "the contact has no phone number for text messages";
  return null;
}

async function countersigner(s, run, H) {
  if (!s.companySigner) return null;
  const user = await H.activeTeamMember(s.companySigner, run);
  if (!user) H.failStep("Send document: the team member who signs for your company no longer has access to this sub-account.");
  return { uid: user.id, name: H.memberName(user), email: String(user.email || "").toLowerCase() };
}

async function runSendDocument(cfg, run, H, ctx, action) {
  const s = documentSettings(cfg);
  if (s.error) H.failStep(s.error);
  const { automation, contact, subAccount } = run;
  const problem = reachProblem(contact, s.channel);
  if (problem) H.failStep(`Send document: ${problem}.`);
  const company = await countersigner(s, run, H);
  const owner = automation.owner_uid ? await H.loadDoc("Users", automation.owner_uid) : null;
  const ownerOk = owner && H.userCanAccessSubAccount(owner, subAccount);
  const sender = ownerOk
    ? { uid: automation.owner_uid, name: H.displayName(owner), email: String(owner.email || "").toLowerCase(), profile: owner }
    : { uid: null, name: subAccount?.name || "", email: "" };
  const key = `wf_${run.runId}_${action?.id || "document"}_${Number(run.jumps) || 0}`;
  let out;
  try {
    out = await deps.service().sendFromTemplate({
      accountId: automation.sub_account_id, templateId: s.templateId, contact, company, channel: s.channel, expiresDays: s.expiresDays,
      automation: { id: automation.id, key, runId: run.runId || null, ownerUid: ownerOk ? automation.owner_uid : null }, sender,
    });
  } catch (err) {
    if (err?.isStepFailure) throw err;
    // Our own checks (template gone, recipients incomplete) are permanent; anything else may be a passing outage.
    const permanent = err?.name === "DocError";
    H.failStep(`Send document: ${err?.message || "the document could not be sent"}`, { retryable: !permanent });
  }
  if (out.already) return `Document "${out.name}" was already sent (${String(out.status || "").replace("_", " ")}).`;
  const failed = (out.failed || []).map((f) => `${f.name || "recipient"}: ${f.error}`);
  if (!out.sent) H.failStep(`Document "${out.name}" was created but could not be delivered (${failed.join("; ") || "no channel worked"}). Send it again from Documents.`);
  return `Document "${out.name}" sent for signature to ${H.contactName(contact)} by ${s.channel === "both" ? "email and SMS" : s.channel === "sms" ? "SMS" : "email"}${company ? `, countersigned by ${company.name}` : ""}.${failed.length ? ` Not delivered: ${failed.join("; ")}.` : ""}`;
}

async function previewSendDocument(cfg, run, H) {
  const s = documentSettings(cfg);
  if (s.error) return { outcome: "would_fail", detail: s.error };
  const { automation, contact } = run;
  const problem = reachProblem(contact, s.channel);
  if (problem) return { outcome: "would_fail", detail: `Send document: ${problem}.` };
  let company = null;
  if (s.companySigner) {
    const user = await H.activeTeamMember(s.companySigner, run);
    if (!user) return { outcome: "would_fail", detail: "Send document: the team member who signs for your company no longer has access to this sub-account." };
    company = { uid: user.id, name: H.memberName(user), email: String(user.email || "").toLowerCase() };
  }
  let preview;
  try {
    preview = await deps.service().previewFromTemplate({
      accountId: automation.sub_account_id, templateId: s.templateId, contact, company, channel: s.channel, expiresDays: s.expiresDays,
    });
  } catch (err) {
    return { outcome: "would_fail", detail: `Send document: ${err?.message || "the template could not be read"}` };
  }
  if (preview.issues.length) return { outcome: "would_fail", detail: `Send document: ${preview.issues.join(" ")}` };
  const how = s.channel === "both" ? "email and SMS" : s.channel === "sms" ? "SMS" : "email";
  const who = preview.recipients.map((r) => r.name).filter(Boolean).join(" and ") || H.contactName(contact);
  const expires = s.expiresDays ? `, expiring in ${s.expiresDays} day${s.expiresDays === 1 ? "" : "s"}` : "";
  return { outcome: "would_run", detail: `Would send "${preview.name}" for signature to ${who} by ${how}${expires}.` };
}

module.exports = { deps, documentSettings, runSendDocument, previewSendDocument };
