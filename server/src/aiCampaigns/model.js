/** AI campaigns: what a campaign is made of, checked and cleaned. Pure. */
export const LIVE_STATES = ["pending", "active", "engaged"];
export const CONTACT_STATES = [...LIVE_STATES, "goal", "handed_off", "stopped", "no_reply", "finished", "skipped", "failed", "cancelled"];
export const GOALS = ["none", "appointment", "tag"];
export const MAX_FOLLOWUPS = 5;
export const MAX_AUDIENCE_IDS = 50000;
/** This many failed sends / AI calls in a row pause the campaign. */
export const SEND_FAILURE_LIMIT = 5;
export const AI_FAILURE_LIMIT = 5;
/** Tries to write one contact's text before that contact is skipped. */
export const GEN_ATTEMPTS = 3;
export const MAX_AI_CAP = 100000;

export class CampaignError extends Error {}
const fail = (m) => { throw new CampaignError(m); };
const str = (v, max) => String(v ?? "").trim().slice(0, max);
const int = (v, min, max, what) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) fail(`${what} must be a whole number from ${min} to ${max.toLocaleString("en-US")}.`);
  return n;
};
const HM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** "fixed" | "ai": how the text of a step is made (0 = opening, 1.. = follow-ups). */
export const stepMode = (params, step) => (step === 0 ? params?.opening?.mode : params?.followups?.[step - 1]?.mode) || "fixed";
export const stepMessage = (params, step) => (step === 0 ? params?.opening?.message : params?.followups?.[step - 1]?.message) || "";
export const stepCount = (params) => 1 + (params?.followups?.length || 0);
export const jobIdOf = (campaignId, step) => `job_${campaignId}_s${step}`;
export const jobIdsOf = (c) => Array.from({ length: stepCount(c.params) }, (_, k) => jobIdOf(c.id, k));

/** Who: the ticked contacts, the Contacts list's filter spec ("Select all N"), a smart list or tags (any of them). */
export function cleanAudience(raw) {
  const a = raw && typeof raw === "object" ? raw : {};
  if (a.spec && typeof a.spec === "object" && !Array.isArray(a.spec)) return { kind: "spec", spec: a.spec };
  if (a.list_id) return { kind: "list", list_id: str(a.list_id, 128) };
  const tags = [...new Set((Array.isArray(a.tags) ? a.tags : []).map((t) => str(t, 100)).filter(Boolean))].slice(0, 50);
  if (tags.length) return { kind: "tags", tags };
  const ids = [...new Set((Array.isArray(a.contact_ids) ? a.contact_ids : []).filter((x) => typeof x === "string" && x && x.length <= 200))];
  if (!ids.length) fail("Choose the contacts, a smart list or tags.");
  if (ids.length > MAX_AUDIENCE_IDS) fail(`Pick at most ${MAX_AUDIENCE_IDS.toLocaleString("en-US")} contacts by hand. Use a smart list or tags for more.`);
  return { kind: "ids", contact_ids: ids };
}

function cleanStep(raw, what) {
  const s = raw && typeof raw === "object" ? raw : {};
  const mode = s.mode === "ai" ? "ai" : "fixed";
  const message = String(s.message ?? "").trim();
  if (message.length > 1600) fail(`${what} is too long (max 1600 characters).`);
  if (mode === "fixed" && !message) fail(`Write ${what.toLowerCase()}.`);
  return { mode, message };
}

/** The wizard's body -> what is stored. Throws CampaignError with a sentence for people. */
export function cleanCampaign(body) {
  const d = body && typeof body === "object" ? body : {};
  const name = str(d.name, 120).replace(/\s+/g, " ");
  if (!name) fail("Give the campaign a name.");
  const agentId = str(d.agent_id, 128);
  if (!agentId) fail("Choose the AI agent.");
  if (d.channel && d.channel !== "sms") fail("AI campaigns send SMS.");
  const followups = (Array.isArray(d.followups) ? d.followups : []);
  if (followups.length > MAX_FOLLOWUPS) fail(`Add at most ${MAX_FOLLOWUPS} follow-ups.`);
  const goal = GOALS.includes(d.goal?.type) ? d.goal.type : "none";
  const tag = str(d.goal?.tag, 100);
  if (goal === "tag" && !tag) fail("Choose the tag that marks the goal as reached.");
  const quiet = d.send_window && typeof d.send_window === "object" && (d.send_window.start || d.send_window.end) ? { start: str(d.send_window.start, 5), end: str(d.send_window.end, 5) } : null;
  if (quiet && (!HM.test(quiet.start) || !HM.test(quiet.end) || quiet.start >= quiet.end)) fail("The sending hours must look like 09:00 and end after they start.");
  return {
    name, agent_id: agentId, channel: "sms",
    params: {
      audience: cleanAudience(d.audience),
      opening: { ...cleanStep(d.opening, "The opening message") },
      instructions: str(d.instructions, 2000),
      followups: followups.map((f, i) => ({ ...cleanStep(f, `Follow-up ${i + 1}`), after_hours: int(f?.after_hours, 1, 720, "The wait before a follow-up (hours)") })),
      goal: { type: goal, ...(goal === "tag" ? { tag } : {}) },
      max_messages: int(d.max_messages ?? 10, 1, 50, "Most messages per contact"),
      idle_hours: int(d.idle_hours ?? 72, 1, 720, "The wait before a silent contact ends (hours)"),
      schedule: d.schedule && typeof d.schedule === "object" ? d.schedule : { mode: "now" },
      send_window: quiet,
      from_number: str(d.from_number, 30) || null,
      opt_out_footer: ["first", "always", "off"].includes(d.opt_out_footer) ? d.opt_out_footer : "off",
    },
    ai_cap: int(d.ai_cap, 1, MAX_AI_CAP, "Most AI messages"),
  };
}

/** A row for the browser. */
const iso = (v) => (v instanceof Date ? v.toISOString() : v ?? null);
export function campaignDoc(r, { detail = false } = {}) {
  return {
    id: r.id, name: r.name, agent_id: r.agent_id, channel: r.channel, status: r.status, pause_reason: r.pause_reason, audience_size: r.audience_size, stats: r.stats || {},
    ai_messages: r.ai_messages, ai_cap: r.ai_cap, created_by: r.created_by, created_at: iso(r.created_at), updated_at: iso(r.updated_at), started_at: iso(r.started_at), completed_at: iso(r.completed_at),
    ...(detail ? { params: r.params } : {}),
  };
}
export const contactStateDoc = (r) => ({
  contact_id: r.contact_id, contact_name: r.contact_name, state: r.state, reason: r.reason, step: r.step, messages: r.messages, sent_at: iso(r.sent_at), replied_at: iso(r.replied_at), next_at: iso(r.next_at), last_at: iso(r.last_at),
});
