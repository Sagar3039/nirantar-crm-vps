/**
 * Ticket events of the support desk and what the customer hears about them (Phase 3.7).
 *
 *   ticket.created    acknowledgement e-mail quoting the SLA (first response / resolution / hours)
 *   ticket.updated    an agent's answer to somebody who has no login (email / web-form cases), an escalation
 *   ticket.resolved   resolution summary + the 1-5 satisfaction survey (CSAT) + the 14-day reopen window
 *   ticket.closed     closed (merged into another case, or closed after the resolved period)
 *   ticket.reopened   reopened by the team
 *
 * Platform events (Phase 2, branch platform-events) will carry these to the System workflows. Until they land the e-mails
 * go straight through the existing support mailer (src/support/mail.js). Switching over is ONE line: in
 * createTicketEvents replace `return deliver(type, payload)` with `return emitPlatformEvent(db, type, payload)`.
 */
import { BRAND } from "../../lib/brand.js";

export const TICKET_EVENTS = Object.freeze(["ticket.created", "ticket.updated", "ticket.resolved", "ticket.closed", "ticket.reopened"]);

/** -> emitTicketEvent(db, type, payload). deliver(type, payload): the direct e-mails below. Never throws. */
export function createTicketEvents({ deliver = async () => null, log = () => {} } = {}) {
  return async function emitTicketEvent(db, type, payload) {
    if (!TICKET_EVENTS.includes(type)) throw new Error(`Unknown ticket event "${type}".`);
    try {
      return await deliver(type, payload); // Phase 2: return emitPlatformEvent(db, type, payload);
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
      const merged = p.into_number ? `It was merged into case #${p.into_number}, where we continue.` : "Thank you for contacting us.";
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
