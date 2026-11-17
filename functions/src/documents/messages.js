/**
 * Documents & Contracts - the emails and texts recipients get (pure: no Firebase). Every value is escaped; links are
 * only ever the signing / app URLs the server built.
 *
 *   signRequest  "<company> sent you <doc> to sign" (first send, next signer's turn, reminders, observers)
 *   completed    "<doc> is complete" with the link to the signed copy (recipients) or the app (the sender)
 *   voided       "<doc> was cancelled" (optional, when the sender voids it)
 */
const { escapeHtml: e } = require("./model");

const clip = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);

function layout({ heading, lines = [], note = "", button = null, footer = "" }) {
  const paragraphs = lines.filter(Boolean).map((l) => `<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#374151;">${e(l)}</p>`).join("");
  const noteHtml = note
    ? `<div style="margin:0 0 16px;padding:12px 14px;border-left:3px solid #6366f1;background:#f5f7ff;color:#374151;font-size:14px;line-height:1.6;white-space:pre-line;">${e(note)}</div>`
    : "";
  const buttonHtml = button
    ? `<p style="margin:20px 0 24px;"><a href="${e(button.url)}" style="display:inline-block;padding:12px 22px;border-radius:8px;background:#4f46e5;color:#ffffff;font-weight:600;font-size:15px;text-decoration:none;">${e(button.label)}</a></p>
<p style="margin:0 0 12px;font-size:12px;line-height:1.5;color:#6b7280;">If the button doesn't work, copy this link into your browser:<br><span style="word-break:break-all;">${e(button.url)}</span></p>`
    : "";
  return `<!doctype html><html><body style="margin:0;padding:0;background:#f3f4f6;">
<div style="max-width:560px;margin:0 auto;padding:24px 16px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">
<div style="background:#ffffff;border-radius:12px;padding:28px 24px;border:1px solid #e5e7eb;">
<h1 style="margin:0 0 16px;font-size:20px;line-height:1.3;color:#111827;">${e(heading)}</h1>
${paragraphs}${noteHtml}${buttonHtml}
</div>
${footer ? `<p style="margin:16px 4px 0;font-size:12px;line-height:1.5;color:#9ca3af;">${e(footer)}</p>` : ""}
</div></body></html>`;
}

/**
 * A document to review / sign. kind: "request" | "reminder"; observer: the recipient has nothing to sign.
 * -> { subject, html, text, sms }
 */
function signRequest({ company, senderName = "", docName, recipientName = "", url, message = "", kind = "request", observer = false, expiresAt = null }) {
  const from = clip(company || senderName || "Someone", 80);
  const name = clip(docName || "a document", 120);
  const hi = recipientName ? `Hi ${clip(recipientName, 60)},` : "Hi,";
  const expires = expiresAt && Number.isFinite(Date.parse(expiresAt)) ? `Please sign by ${new Date(expiresAt).toUTCString().slice(0, 16)}.` : "";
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
  const note = clip(message, 2000);
  const html = layout({
    heading,
    lines: [hi, line, observer ? "" : expires],
    note,
    button: { url, label: button },
    footer: "This link is just for you - please don't forward this email. If you weren't expecting it, you can ignore it.",
  });
  const text = [hi, "", line, observer ? "" : expires, note ? `\n${note}\n` : "", `${button}: ${url}`].filter((l) => l !== "").join("\n");
  const sms = observer
    ? `${from} shared "${clip(name, 60)}" with you: ${url}`
    : kind === "reminder"
      ? `Reminder from ${from}: please sign "${clip(name, 60)}": ${url}`
      : `${from} sent you "${clip(name, 60)}" to sign: ${url}`;
  return { subject: subject.slice(0, 200), html, text, sms };
}

/** Everyone signed. forSender: the team member who sent it (link to the app instead of the signing page). */
function completed({ company, docName, recipientName = "", url, forSender = false }) {
  const from = clip(company || "", 80);
  const name = clip(docName || "The document", 120);
  const hi = recipientName ? `Hi ${clip(recipientName, 60)},` : "Hi,";
  const subject = forSender ? `Completed: ${name} was signed by everyone` : `${name} is complete`;
  const line = forSender
    ? `Everyone has signed "${name}". The signed copy and its audit trail are in Documents.`
    : `Everyone has signed "${name}"${from ? ` with ${from}` : ""}. You can view or download the signed copy at any time.`;
  const label = forSender ? "Open the document" : "View signed document";
  const html = layout({ heading: `${name} is complete`, lines: [hi, line], button: { url, label } });
  const text = `${hi}\n\n${line}\n\n${label}: ${url}`;
  const sms = forSender ? `"${clip(name, 60)}" was signed by everyone: ${url}` : `"${clip(name, 60)}" is signed by everyone. Your copy: ${url}`;
  return { subject: subject.slice(0, 200), html, text, sms };
}

/** The sender cancelled the document. */
function voided({ company, docName, recipientName = "", reason = "" }) {
  const from = clip(company || "The sender", 80);
  const name = clip(docName || "a document", 120);
  const hi = recipientName ? `Hi ${clip(recipientName, 60)},` : "Hi,";
  const line = `${from} cancelled "${name}". The signing link no longer works and nothing more is needed from you.`;
  const note = clip(reason, 500);
  const html = layout({ heading: `${name} was cancelled`, lines: [hi, line], note });
  const text = `${hi}\n\n${line}${note ? `\n\nReason: ${note}` : ""}`;
  const sms = `${from} cancelled "${clip(name, 60)}". No action is needed.`;
  return { subject: `${name} was cancelled`.slice(0, 200), html, text, sms };
}

module.exports = { signRequest, completed, voided, layout };
