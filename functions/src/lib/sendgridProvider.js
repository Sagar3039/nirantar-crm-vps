/**
 * SendGrid Email Provider.
 * Wraps @sendgrid/mail conforming to the standard EmailProvider interface.
 */
let sgMailModule = null;

function getSgMail() {
  if (!sgMailModule) {
    sgMailModule = require("@sendgrid/mail");
  }
  return sgMailModule;
}

class SendGridEmailProvider {
  /**
   * @param {Object} credentials
   * @param {string} credentials.apiKey
   */
  constructor(credentials = {}) {
    this.apiKey = credentials.apiKey || process.env.SENDGRID_API_KEY || null;
    if (this.apiKey) {
      getSgMail().setApiKey(this.apiKey);
    }
  }

  /**
   * Send email via SendGrid.
   */
  async send(params) {
    const sgMail = getSgMail();
    if (!this.apiKey) {
      throw new Error("No SendGrid API key configured.");
    }
    sgMail.setApiKey(this.apiKey);

    const {
      to,
      cc,
      bcc,
      from,
      replyTo,
      subject,
      html,
      text,
      headers = {},
      attachments = [],
      disableTracking = false,
      tags = {},
    } = params;

    const toAddresses = Array.isArray(to) ? to : [to];
    const cleanCc = Array.isArray(cc) ? cc : cc ? [cc] : [];
    const cleanBcc = Array.isArray(bcc) ? bcc : bcc ? [bcc] : [];

    const msg = {
      to: toAddresses,
      ...(cleanCc.length ? { cc: cleanCc } : {}),
      ...(cleanBcc.length ? { bcc: cleanBcc } : {}),
      from: { email: from.email, name: from.name },
      subject: subject.trim(),
      html,
      text: text || undefined,
      ...(replyTo ? { replyTo } : {}),
      ...(headers && Object.keys(headers).length ? { headers } : {}),
      ...(disableTracking
        ? {
            trackingSettings: {
              clickTracking: { enable: false, enableText: false },
              openTracking: { enable: false },
              ganalytics: { enable: false },
            },
          }
        : {}),
      ...(Array.isArray(attachments) && attachments.length
        ? {
            attachments: attachments.map((a) => ({
              content: Buffer.isBuffer(a.data || a.content)
                ? (a.data || a.content).toString("base64")
                : Buffer.from(a.data || a.content || "").toString("base64"),
              filename: a.filename || "attachment",
              type: a.content_type || a.contentType || "application/octet-stream",
              disposition: a.disposition || "attachment",
            })),
          }
        : {}),
      ...(tags && Object.keys(tags).length ? { customArgs: tags } : {}),
    };

    const [response] = await sgMail.send(msg);
    return {
      success: true,
      id: response?.headers?.["x-message-id"] || null,
      provider: "sendgrid",
      from: from.email,
      to: toAddresses,
    };
  }

  /**
   * Validate SendGrid API key by pinging the SendGrid user account API.
   */
  async validateCredentials() {
    if (!this.apiKey) {
      return { valid: false, error: "Missing SendGrid API key" };
    }
    try {
      const res = await fetch("https://api.sendgrid.com/v3/user/account", {
        headers: { Authorization: `Bearer ${this.apiKey}` },
      });
      if (!res.ok) {
        return { valid: false, status: res.status, error: `SendGrid returned HTTP ${res.status}` };
      }
      return { valid: true };
    } catch (err) {
      return { valid: false, error: err.message };
    }
  }
}

module.exports = SendGridEmailProvider;
