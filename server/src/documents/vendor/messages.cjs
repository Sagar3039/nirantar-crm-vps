/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/documents/messages.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Documents & Contracts - the emails and texts recipients get (pure: no Firebase). Every value is escaped; links are
 * only ever the signing / app URLs the server built.
 *
 *   signRequest  "<company> sent you <doc> to sign" (first send, next signer's turn, reminders, observers)
 *   completed    "<doc> is complete" with the link to the signed copy (recipients) or the app (the sender)
 *   voided       "<doc> was cancelled" (optional, when the sender voids it)
 */
const { renderEmail, subjectLine } = require("../../calendars/vendor/emailLayout.cjs") /* VPS: was ../lib/emailLayout */;

const clip = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const note = (v, n, label = "") => ({ type: "note", label, text: String(v ?? "").trim().slice(0, n) });

/** "27 Nov 2026" in the workspace's time zone. */
function dayIn(iso, timeZone) {
  const at = Date.parse(iso || "");
  if (!Number.isFinite(at)) return "";
  const day = (zone) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: zone }).format(at);
  try {
    return day(timeZone || "Asia/Kolkata");
  } catch {
    return day("Asia/Kolkata");
  }
}

/**
 * A document to review / sign. kind: "request" | "reminder"; observer: the recipient has nothing to sign.
 * -> { subject, html, text, sms }
 */
function signRequest({ company, senderName = "", docName, recipientName = "", url, message = "", kind = "request", observer = false, expiresAt = null, brand = null, timeZone = null }) {
  const from = clip(company || senderName || "Someone", 80);
  const name = clip(docName || "a document", 120);
  const hi = recipientName ? `Hi ${clip(recipientName, 60)},` : "Hi,";
  const due = dayIn(expiresAt, timeZone);
  const expires = due ? `Please sign by ${due}.` : "";
  let subject;
  let heading;
  let line;
  let button;
  if (observer) {
    subject = `${from} shared ${name} with you`;
    heading = `${name}`;
    line = `${from} shared "${name}" with you. You don't need to sign it.`;
    button = "View document";
  } else if (kind === "reminder") {
    subject = `Reminder: ${from} is waiting for your signature on ${name}`;
    heading = `Reminder: please sign ${name}`;
    line = `${from} is still waiting for you to review and sign "${name}".`;
    button = "Review and sign";
  } else {
    subject = `${from} sent you ${name} to sign`;
    heading = `${name} is ready for your signature`;
    line = `${from}${senderName && company && senderName !== company ? ` (${clip(senderName, 60)})` : ""} sent you "${name}" to review and sign.`;
    button = "Review and sign";
  }
  const { html, text } = renderEmail({
    title: heading,
    preheader: line,
    intro: [hi, line, observer ? "" : expires],
    blocks: [note(message, 2000)],
    button: { url, label: button, showUrl: true },
    footer: "This link is just for you, so please don't forward this email. If you weren't expecting it, you can ignore it.",
    brand: brand || { name: from },
  });
  const sms = observer
    ? `${from} shared "${clip(name, 60)}" with you: ${url}`
    : kind === "reminder"
      ? `Reminder from ${from}: please sign "${clip(name, 60)}": ${url}`
      : `${from} sent you "${clip(name, 60)}" to sign: ${url}`;
  return { subject: subjectLine(subject), html, text, sms };
}

/** Everyone signed. forSender: the team member who sent it (link to the app instead of the signing page). */
function completed({ company, docName, recipientName = "", url, forSender = false, brand = null }) {
  const from = clip(company || "", 80);
  const name = clip(docName || "The document", 120);
  const hi = recipientName ? `Hi ${clip(recipientName, 60)},` : "Hi,";
  const subject = forSender ? `Completed: ${name} was signed by everyone` : `${name} is complete`;
  const line = forSender
    ? `Everyone has signed "${name}". The signed copy and its audit trail are in Documents.`
    : `Everyone has signed "${name}"${from ? ` with ${from}` : ""}. You can view or download the signed copy at any time.`;
  const label = forSender ? "Open the document" : "View signed document";
  const { html, text } = renderEmail({ title: `${name} is complete`, preheader: line, intro: [hi, line], button: { url, label, showUrl: !forSender }, brand: brand || { name: from } });
  const sms = forSender ? `"${clip(name, 60)}" was signed by everyone: ${url}` : `"${clip(name, 60)}" is signed by everyone. Your copy: ${url}`;
  return { subject: subjectLine(subject), html, text, sms };
}

/** The sender cancelled the document. */
function voided({ company, docName, recipientName = "", reason = "", brand = null }) {
  const from = clip(company || "The sender", 80);
  const name = clip(docName || "a document", 120);
  const hi = recipientName ? `Hi ${clip(recipientName, 60)},` : "Hi,";
  const line = `${from} cancelled "${name}". The signing link no longer works and nothing more is needed from you.`;
  const { html, text } = renderEmail({ title: `${name} was cancelled`, preheader: line, intro: [hi, line], blocks: [note(reason, 500, "Reason")], brand: brand || { name: from } });
  const sms = `${from} cancelled "${clip(name, 60)}". No action is needed.`;
  return { subject: subjectLine(`${name} was cancelled`), html, text, sms };
}

module.exports = { signRequest, completed, voided, dayIn };
