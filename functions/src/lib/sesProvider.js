/**
 * AWS Simple Email Service (SES v2) Provider.
 * Lazy-loads @aws-sdk/client-sesv2 and nodemailer on first use to prevent Cloud Function cold-start overhead.
 */
let sesModule = null;
let nodemailerModule = null;

function getSesClient(options = {}) {
  if (!sesModule) {
    sesModule = require("@aws-sdk/client-sesv2");
  }
  const { SESv2Client } = sesModule;
  const config = {
    region: options.region || process.env.AWS_SES_REGION || process.env.AWS_REGION || "ap-southeast-2",
  };

  if (options.accessKeyId && options.secretAccessKey) {
    config.credentials = {
      accessKeyId: options.accessKeyId.trim(),
      secretAccessKey: options.secretAccessKey.trim(),
      ...(options.sessionToken ? { sessionToken: options.sessionToken.trim() } : {}),
    };
  }

  return new SESv2Client(config);
}

function getNodemailer() {
  if (!nodemailerModule) {
    nodemailerModule = require("nodemailer");
  }
  return nodemailerModule;
}

class SesV2EmailProvider {
  /**
   * @param {Object} [credentials] - Custom AWS credentials.
   * @param {string} [credentials.accessKeyId]
   * @param {string} [credentials.secretAccessKey]
   * @param {string} [credentials.region]
   * @param {string} [credentials.configurationSet]
   */
  constructor(credentials = {}) {
    this.credentials = credentials;
    this.region = credentials.region || process.env.AWS_SES_REGION || process.env.AWS_REGION || "ap-southeast-2";
    this.configurationSetName =
      credentials.configurationSet ||
      process.env.AWS_SES_CONFIGURATION_SET ||
      "nirantar-crm-events";
    this.client = getSesClient({
      region: this.region,
      accessKeyId: credentials.accessKeyId,
      secretAccessKey: credentials.secretAccessKey,
    });
  }

  /**
   * Send email via AWS SES v2.
   *
   * @param {Object} params
   * @param {string|string[]} params.to
   * @param {string|string[]} [params.cc]
   * @param {string|string[]} [params.bcc]
   * @param {Object} params.from - { email, name }
   * @param {string} [params.replyTo]
   * @param {string} params.subject
   * @param {string} params.html
   * @param {string} [params.text]
   * @param {Object} [params.headers] - extra RFC 822 headers
   * @param {Array} [params.attachments] - attachments with filename, data (Buffer or string), content_type
   * @param {Object|Array} [params.tags] - key-value pairs or array of { Name, Value }
   * @param {boolean} [params.disableTracking=false]
   */
  async send(params) {
    if (!sesModule) sesModule = require("@aws-sdk/client-sesv2");
    const { SendEmailCommand } = sesModule;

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
      tags = {},
    } = params;

    const toAddresses = Array.isArray(to) ? to : [to];
    const ccAddresses = Array.isArray(cc) ? cc : cc ? [cc] : [];
    const bccAddresses = Array.isArray(bcc) ? bcc : bcc ? [bcc] : [];
    const fromAddress = from.name ? `"${from.name.replace(/"/g, '\\"')}" <${from.email}>` : from.email;

    // Convert tags to SES EmailTags structure
    const emailTags = Array.isArray(tags)
      ? tags
      : Object.entries(tags)
          .filter(([_, v]) => v !== undefined && v !== null && v !== "")
          .map(([Name, Value]) => ({
            Name: Name.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 256),
            Value: String(Value).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 256),
          }));

    const hasAttachments = Array.isArray(attachments) && attachments.length > 0;
    const hasCustomHeaders = headers && Object.keys(headers).length > 0;

    // When attachments or custom headers exist, compile a standard RFC822 MIME message
    if (hasAttachments || hasCustomHeaders) {
      const rawMime = await this._buildRawMime({
        from: fromAddress,
        to: toAddresses,
        cc: ccAddresses,
        bcc: bccAddresses,
        replyTo,
        subject,
        html,
        text,
        headers,
        attachments,
      });

      const command = new SendEmailCommand({
        FromEmailAddress: fromAddress,
        Destination: {
          ToAddresses: toAddresses,
          CcAddresses: ccAddresses.length ? ccAddresses : undefined,
          BccAddresses: bccAddresses.length ? bccAddresses : undefined,
        },
        Content: {
          Raw: {
            Data: rawMime,
          },
        },
        ConfigurationSetName: this.configurationSetName || undefined,
        EmailTags: emailTags.length ? emailTags : undefined,
      });

      const response = await this.client.send(command);
      return {
        success: true,
        id: response.MessageId,
        provider: "ses",
        from: from.email,
        to: toAddresses,
      };
    }

    // Standard simple message without attachments
    const command = new SendEmailCommand({
      FromEmailAddress: fromAddress,
      Destination: {
        ToAddresses: toAddresses,
        CcAddresses: ccAddresses.length ? ccAddresses : undefined,
        BccAddresses: bccAddresses.length ? bccAddresses : undefined,
      },
      ReplyToAddresses: replyTo ? [replyTo] : undefined,
      Content: {
        Simple: {
          Subject: {
            Data: subject.trim(),
            Charset: "UTF-8",
          },
          Body: {
            Html: {
              Data: html,
              Charset: "UTF-8",
            },
            ...(text
              ? {
                  Text: {
                    Data: text,
                    Charset: "UTF-8",
                  },
                }
              : {}),
          },
        },
      },
      ConfigurationSetName: this.configurationSetName || undefined,
      EmailTags: emailTags.length ? emailTags : undefined,
    });

    const response = await this.client.send(command);
    return {
      success: true,
      id: response.MessageId,
      provider: "ses",
      from: from.email,
      to: toAddresses,
    };
  }

  /**
   * Helper to build RFC 822 MIME Buffer using nodemailer's stream transport.
   * @private
   */
  async _buildRawMime(mailOptions) {
    const nodemailer = getNodemailer();
    const transport = nodemailer.createTransport({
      streamTransport: true,
      buffer: true,
    });

    const formattedAttachments = (mailOptions.attachments || []).map((a) => {
      let content = a.data || a.content;
      if (typeof content === "string") {
        // If it's a base64 string or plain text
        content = Buffer.from(content, a.encoding || "utf-8");
      }
      return {
        filename: a.filename || "attachment",
        content,
        contentType: a.content_type || a.contentType || "application/octet-stream",
        disposition: a.disposition || "attachment",
      };
    });

    const info = await transport.sendMail({
      from: mailOptions.from,
      to: mailOptions.to,
      cc: mailOptions.cc,
      bcc: mailOptions.bcc,
      replyTo: mailOptions.replyTo,
      subject: mailOptions.subject,
      html: mailOptions.html,
      text: mailOptions.text,
      headers: mailOptions.headers,
      attachments: formattedAttachments,
    });

    return info.message;
  }

  /**
   * Verify AWS credentials and retrieve account sending quota / sandbox status.
   */
  async validateCredentials() {
    if (!sesModule) sesModule = require("@aws-sdk/client-sesv2");
    const { GetAccountCommand } = sesModule;

    try {
      const response = await this.client.send(new GetAccountCommand({}));
      return {
        valid: true,
        sendingEnabled: response.SendingEnabled,
        productionAccess: response.ProductionAccessEnabled,
        max24HourSend: response.SendQuota?.Max24HourSend || 0,
        maxSendRate: response.SendQuota?.MaxSendRate || 0,
        sentLast24Hours: response.SendQuota?.SentLast24Hours || 0,
      };
    } catch (err) {
      return {
        valid: false,
        error: err.message || "Failed to authenticate with AWS SES",
      };
    }
  }

  /**
   * Create an email or domain identity in AWS SES (starts Easy DKIM).
   */
  async createEmailIdentity(domainOrEmail) {
    if (!sesModule) sesModule = require("@aws-sdk/client-sesv2");
    const { CreateEmailIdentityCommand } = sesModule;

    const response = await this.client.send(
      new CreateEmailIdentityCommand({
        EmailIdentity: domainOrEmail.trim().toLowerCase(),
      })
    );

    return {
      identity: domainOrEmail,
      identityType: response.IdentityType,
      verifiedForSendingStatus: response.VerifiedForSendingStatus,
      dkimAttributes: response.DkimAttributes, // includes tokens for CNAME records
    };
  }

  /**
   * Check verification and DKIM status for an identity in AWS SES.
   */
  async getEmailIdentity(domainOrEmail) {
    if (!sesModule) sesModule = require("@aws-sdk/client-sesv2");
    const { GetEmailIdentityCommand } = sesModule;

    const response = await this.client.send(
      new GetEmailIdentityCommand({
        EmailIdentity: domainOrEmail.trim().toLowerCase(),
      })
    );

    return {
      identity: domainOrEmail,
      identityType: response.IdentityType,
      verifiedForSendingStatus: response.VerifiedForSendingStatus,
      dkimAttributes: response.DkimAttributes,
      mailFromAttributes: response.MailFromAttributes,
    };
  }

  /**
   * Remove identity from AWS SES.
   */
  async deleteEmailIdentity(domainOrEmail) {
    if (!sesModule) sesModule = require("@aws-sdk/client-sesv2");
    const { DeleteEmailIdentityCommand } = sesModule;

    await this.client.send(
      new DeleteEmailIdentityCommand({
        EmailIdentity: domainOrEmail.trim().toLowerCase(),
      })
    );
    return { success: true };
  }
}

module.exports = SesV2EmailProvider;
