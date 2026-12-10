/** The AI campaign wizard's form (src/components/aiCampaigns). Pure; the server checks everything again (server/src/aiCampaigns/model.js). */
import { buildSchedulePayload, defaultScheduleForm } from "./bulkScheduleModel.js";

export const MAX_FOLLOWUPS = 5;
export const STATUS_TONES = { draft: "neutral", scheduled: "blue", running: "green", paused: "amber", completed: "neutral", cancelled: "red" };
export const STATE_TONES = { pending: "neutral", active: "blue", engaged: "green", goal: "green", handed_off: "amber", stopped: "red", failed: "red", no_reply: "neutral", finished: "neutral", skipped: "neutral", cancelled: "neutral" };
export const CONTACT_STATES = Object.keys(STATE_TONES);

/** A draft's stored schedule (buildSchedulePayload's shape) back as the form. */
function scheduleForm(s) {
  const f = defaultScheduleForm();
  if (!s || s.mode === "now" || !s.mode) return f;
  return {
    ...f, mode: s.mode, startLocal: s.start_local || f.startLocal,
    ...(s.mode === "drip" ? { batchSize: s.batch_size, repeatValue: s.interval?.value, repeatUnit: s.interval?.unit, days: s.days || f.days, windowStart: s.window?.start || "", windowEnd: s.window?.end || "" } : {}),
  };
}

/** selection: the ticked contacts of the Contacts list ({ contactIds, spec, total }). campaign: a draft being changed. */
export function newForm({ selection = null, campaign = null } = {}) {
  const p = campaign?.params || {};
  const a = p.audience || {};
  return {
    name: campaign?.name || "",
    agentId: campaign?.agent_id || "",
    source: selection ? "selected" : a.kind === "list" ? "list" : a.kind === "tags" ? "tags" : a.kind ? "saved" : "list",
    saved: a.kind === "ids" || a.kind === "spec" ? a : null,
    listId: a.list_id || "",
    tags: a.tags || [],
    opening: p.opening || { mode: "fixed", message: "" },
    instructions: p.instructions || "",
    followups: (p.followups || []).map((f) => ({ ...f, after_hours: String(f.after_hours) })),
    goal: p.goal || { type: "none" },
    maxMessages: String(p.max_messages ?? 10),
    idleHours: String(p.idle_hours ?? 72),
    aiCap: String(campaign?.ai_cap || 500),
    schedule: scheduleForm(p.schedule),
    windowStart: campaign ? p.send_window?.start || "" : "09:00",
    windowEnd: campaign ? p.send_window?.end || "" : "20:00",
    fromNumber: p.from_number || "",
    optOutFooter: p.opt_out_footer || "off",
  };
}

export function audienceOf(f, selection) {
  if (f.source === "selected" && selection) return selection.spec ? { spec: selection.spec } : { contact_ids: selection.contactIds };
  if (f.source === "saved" && f.saved) return f.saved.kind === "spec" ? { spec: f.saved.spec } : { contact_ids: f.saved.contact_ids };
  if (f.source === "list") return { list_id: f.listId };
  return { tags: f.tags };
}

/** The form -> the API's body. */
export function campaignBody(f, { selection, tz }) {
  return {
    name: f.name.trim(), agent_id: f.agentId, channel: "sms", audience: audienceOf(f, selection), opening: f.opening, instructions: f.instructions,
    followups: f.followups.map((x) => ({ mode: x.mode, message: x.message, after_hours: Number(x.after_hours) })),
    goal: f.goal.type === "tag" ? { type: "tag", tag: (f.goal.tag || "").trim() } : { type: f.goal.type },
    max_messages: Number(f.maxMessages), idle_hours: Number(f.idleHours), ai_cap: Number(f.aiCap),
    schedule: buildSchedulePayload(f.schedule, tz),
    send_window: f.windowStart || f.windowEnd ? { start: f.windowStart, end: f.windowEnd } : null,
    from_number: f.fromNumber || null, opt_out_footer: f.optOutFooter,
  };
}

const whole = (v, min, max) => String(v).trim() !== "" && Number.isInteger(Number(v)) && Number(v) >= min && Number(v) <= max;

/** What is missing on a step (a key of ai:campaigns.problems), null when it is complete. */
export function stepProblem(step, f) {
  if (step === 0) {
    if (!f.name.trim()) return "name";
    if (!f.agentId) return "agent";
    if ((f.source === "list" && !f.listId) || (f.source === "tags" && !f.tags.length)) return "audience";
  }
  if (step === 1) {
    if (!f.opening.message.trim() && (f.opening.mode === "fixed" || !f.instructions.trim())) return "opening";
    if (f.followups.some((x) => x.mode === "fixed" && !x.message.trim())) return "followup";
    if (f.followups.some((x) => !whole(x.after_hours, 1, 720))) return "followup_wait";
  }
  if (step === 2) {
    if (f.goal.type === "tag" && !(f.goal.tag || "").trim()) return "goal_tag";
    if (!whole(f.maxMessages, 1, 50)) return "max_messages";
    if (!whole(f.idleHours, 1, 720)) return "idle";
    if (!whole(f.aiCap, 1, 100000)) return "ai_cap";
    if (Boolean(f.windowStart) !== Boolean(f.windowEnd) || (f.windowStart && f.windowStart >= f.windowEnd)) return "window";
  }
  return null;
}
