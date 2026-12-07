/**
 * Ticket events of the support desk and what the customer hears about them (Phase 3.7).
 *
 *   ticket.created    acknowledgement e-mail quoting the SLA (first response / resolution / hours)
 *   ticket.updated    an agent's answer to somebody who has no login (email / web-form cases), an escalation, the
 *                     "pending closure" reminder of a case waiting on the customer
 *   ticket.resolved   resolution summary + the 1-5 satisfaction survey (CSAT) + the 14-day reopen window
 *   ticket.closed     closed (merged into another case, or closed after the resolved period)
 *   ticket.reopened   reopened by the team
 *
 * Platform events: every event ALSO goes to platform_events (src/platformEvents/emit.js), so the System workflows run for it:
 *   ticket.updated + change "agent_reply"  -> ticket.replied   (built-in "Support replied: highlight it")
 *   ticket.updated + change "sla_breach"   -> sla.breached     (no built-in rule; for the platform's own workflows)
 *   ticket.resolved                        -> ticket.resolved  (built-in "Ticket resolved: pop-up")
 *   ticket.updated (status / escalated)    -> nothing: internal moves, the customer sees no event for them
 * A case with its request thread row (app_support_requests, same id: the widget, e-mail-to-case and the web form all write
 * one) is already carried by that table's triggers (999zz_platform_events.sql: created / replied / resolved / closed /
 * reopened / updated), so `legacy_thread` payloads are not emitted again; SLA breaches are, since that table has none. The built-in ticket rules are in-app only (highlight / pop-up), so the
 * direct e-mails below are never sent twice.
 */
import { BRAND } from "../../lib/brand.js";
import { emitPlatformEvent } from "../../platformEvents/emit.js";

export const TICKET_EVENTS = Object.freeze(["ticket.created", "ticket.updated", "ticket.resolved", "ticket.closed", "ticket.reopened"]);

/** The platform event of a ticket event: [type, payload, scope] or null (not one the System workflows see). */
export function platformEventOf(type, p = {}) {
  const c = p.case || {};
  if (!c.id) return null;
  let topic = type;
  if (type === "ticket.updated") {
    if (p.change === "agent_reply") topic = "ticket.replied";
    else if (p.change === "sla_breach") topic = "sla.breached";
    else if (p.change === "customer_reply") topic = "ticket.updated";
    else return null;
  }
  if (p.legacy_thread && topic !== "sla.breached") return null;
  const ticket = { id: c.id, number: c.number ?? null, subject: c.subject || "", status: c.status || null, severity: c.severity || null, link: openPath(c) };
  if (topic === "ticket.replied") ticket.reply = String(p.text || "").slice(0, 300);
  const payload = { ticket, requester: { name: c.requester_name || "", email: c.requester_email || "" } };
  if (topic === "ticket.replied") payload.replied_by = p.replied_by || BRAND.supportTeam;
  if (topic === "sla.breached") payload.sla = { milestone: p.milestone || null };
  if (type === "ticket.closed" && p.into_number) payload.merged_into = p.into_number;
  // Who it is about: the requester's login, if they have one. Without it (an e-mail case) "The person it's about" is the
  // requester's address, never the agency's admins (platformEvents/store.js recipientsFor).
  const scope = { userId: c.requester_uid || null, agencyId: c.agency_id || null, subAccountId: c.sub_account_id || null };
  const at = topic === "sla.breached" ? p.milestone : topic === "ticket.replied" ? (p.reply_id || c.agent_replies || c.updated_at) : (c.updated_at || c.resolved_at || c.closed_at || c.reopened_at || c.created_at);
  scope.dedupeKey = `desk:${topic}:${c.id}:${at ?? Date.now()}`;
  return [topic, payload, scope];
}

/**
 * -> emitTicketEvent(db, type, payload). deliver(type, payload): the direct e-mails below; emitPlatform: the platform event
 * (platformEventOf). Never throws for a known type.
 */
export function createTicketEvents({ deliver = async () => null, emitPlatform = emitPlatformEvent, log = () => {} } = {}) {
  return async function emitTicketEvent(db, type, payload) {
    if (!TICKET_EVENTS.includes(type)) throw new Error(`Unknown ticket event "${type}".`);
    const ev = platformEventOf(type, payload);
    if (ev && db && emitPlatform) {
      try {
        await emitPlatform(db, ...ev, { log });
      } catch (err) {
        log(`[support-desk] ${ev[0]} for case ${payload?.case?.number ?? "?"} not recorded: ${err?.message}`);
      }
    }
    try {
      return await deliver(type, payload);
    } catch (err) {
      log(`[support-desk] ${type} for case ${payload?.case?.number ?? "?"} not delivered: ${err?.message}`);
      return null;
    }
  };
}

const caseRef = (c) => `#${c.number}`;
const subjectOf = (c, text) => `[Case ${caseRef(c)}] ${text}`;
const openPath = (c) => `/support/${c.id}`;

/**
 * The e-mails of the events, through mailer(message) (support/mail.js supportMailer: { to, subject, title, intro, blocks,
 * button: { label, path }, replyTo }). Nothing is sent without a mailer or a customer address, or for `silent` payloads.
 */
export function directDelivery({ mailer }) {
  return async function deliver(type, p) {
    const c = p?.case;
    if (!mailer || !c?.requester_email || p.silent) return null;
    const replyTo = p.reply_to || null;
    const base = { to: c.requester_email, replyTo };
    const rows = [["Case", caseRef(c)], ["Subject", c.subject || "(no subject)"]];
    if (type === "ticket.created") {
      const sla = p.sla;
      const slaRows = sla
        ? [["Priority", c.severity], ["First response within", sla.first_response], ["Resolution within", sla.resolution], ["Support hours", sla.hours]]
        : [["Priority", c.severity], ["Response time", "Your plan has no response-time commitment"]];
      await mailer({
        ...base, subject: subjectOf(c, `We got your request: ${c.subject}`), title: "We got your request",
        intro: `Your case ${caseRef(c)} is with our team. We answer on the Customer Support page of ${BRAND.name}, in the bell and by e-mail.`,
        blocks: [{ type: "rows", rows: [...rows, ...slaRows] }], button: { label: "Open Case", path: openPath(c) },
      });
      return "ack";
    }
    if (type === "ticket.updated" && p.change === "agent_reply" && !c.requester_uid && p.text) {
      await mailer({
        ...base, subject: subjectOf(c, c.subject), title: `${BRAND.supportTeam} replied`, intro: `About your case ${caseRef(c)}:`,
        blocks: [{ type: "note", text: p.text }, "Reply to this e-mail to answer."], button: { label: "Open Case", path: openPath(c) },
      });
      return "reply";
    }
    if (type === "ticket.updated" && p.change === "waiting_nudge") {
      const by = p.close_on ? ` by ${p.close_on}` : "";
      await mailer({
        ...base, subject: subjectOf(c, `Pending closure: ${c.subject}`), title: "We are waiting for your reply",
        intro: `Your case ${caseRef(c)} is waiting for an answer from you. If we don't hear back${by}, it will close automatically.`,
        blocks: [{ type: "rows", rows }, "Reply to this e-mail or on the case to keep it open."], button: { label: "Open Case", path: openPath(c) },
      });
      return "waiting_nudge";
    }
    if (type === "ticket.updated" && p.change === "escalated") {
      await mailer({
        ...base, subject: subjectOf(c, `Escalated: ${c.subject}`), title: "Your case was escalated",
        intro: `Your case ${caseRef(c)} is now with our ${p.to_level === "manager" ? "support manager" : "technical specialists"}. We will update you here.`,
        blocks: [{ type: "rows", rows }], button: { label: "Open Case", path: openPath(c) },
      });
      return "escalated";
    }
    if (type === "ticket.resolved") {
      const blocks = [{ type: "rows", rows }];
      if (c.resolution_summary) blocks.push({ type: "note", text: c.resolution_summary });
      blocks.push(`Not fixed? Reply within ${p.reopen_days || 14} days and we reopen the case.`);
      await mailer({
        ...base, subject: subjectOf(c, `Resolved: ${c.subject}`), title: "We resolved your case",
        intro: `Your case ${caseRef(c)} is resolved. How did we do? Rate our support from 1 to 5.`,
        blocks, button: p.csat_path ? { label: "Rate Our Support", path: p.csat_path } : { label: "Open Case", path: openPath(c) },
      });
      return "resolved";
    }
    if (type === "ticket.closed") {
      const merged = p.into_number ? `It was merged into case #${p.into_number}, where we continue.`
        : c.close_reason === "no_response" ? `We closed it because we did not hear back from you. Reply within ${p.reopen_days || 14} days and we reopen it.`
          : "Thank you for contacting us.";
      await mailer({
        ...base, subject: subjectOf(c, `Closed: ${c.subject}`), title: "Your case is closed", intro: `Your case ${caseRef(c)} is closed. ${merged}`,
        blocks: [{ type: "rows", rows }], button: { label: "Open Case", path: openPath(c) },
      });
      return "closed";
    }
    if (type === "ticket.reopened" && p.actor_type !== "customer") {
      await mailer({
        ...base, subject: subjectOf(c, `Reopened: ${c.subject}`), title: "We reopened your case", intro: `Your case ${caseRef(c)} is open again; we are on it.`,
        blocks: [{ type: "rows", rows }], button: { label: "Open Case", path: openPath(c) },
      });
      return "reopened";
    }
    return null;
  };
}
