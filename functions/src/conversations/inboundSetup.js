/**
 * Platform Settings > Email > "Set up replies": everything AWS needs to hand received mail to sesInbound. Run by the
 * platform admin (platformEmail "setup_inbound"); safe to run again, every step reuses what exists.
 *
 *   domain identity (DKIM) · SNS topic · private S3 bucket, mail deleted after 14 days · receipt rule · subscription
 *
 * The domain's MX record is the owner's to add: receiving starts when it points at inbound-smtp.<region>.amazonaws.com.
 */
const crypto = require("node:crypto");
const { HttpsError } = require("firebase-functions/v2/https");
const { awsFetch, awsQuery, xmlText } = require("../lib/awsRequest");
const { getPlatformEmailRecord, savePlatformEmailRecord } = require("../lib/credentialsStore");
const { clearSenderCache } = require("../lib/emailSender");
const { requireDomain } = require("../lib/emailDomains");
const { appUrl } = require("../lib/appUrls");
const { clearInboundDomainCache } = require("./inboundDomain");

const TOPIC_NAME = "nirantar-ses-inbound";
const RULE = "nirantar-inbound";
const KEEP_DAYS = 14;
const S3_XML = "http://s3.amazonaws.com/doc/2006-03-01/";
const RETRIES = JSON.stringify({
  healthyRetryPolicy: { minDelayTarget: 20, maxDelayTarget: 120, numRetries: 30, numNoDelayRetries: 0, numMinDelayRetries: 3, numMaxDelayRetries: 22, backoffFunction: "exponential" },
  throttlePolicy: { maxReceivesPerSecond: 5 },
});

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const failure = (status, xml, what) => Object.assign(new Error(xmlText(xml, "Message") || `${what} answered HTTP ${status}`), { name: xmlText(xml, "Code") || "AwsError", $metadata: { httpStatusCode: status } });

/** The AWS calls of the setup, for one account and region. */
function awsCalls({ region, credentials }) {
  const query = async (service, endpoint, version, params) => {
    const r = await awsQuery({ service, region, endpoint, credentials, params: { Version: version, ...params } });
    if (!r.ok) throw failure(r.status, r.text, service.toUpperCase());
    return r.text;
  };
  return {
    sts: (params) => query("sts", `https://sts.${region}.amazonaws.com/`, "2011-06-15", params),
    sns: (params) => query("sns", `https://sns.${region}.amazonaws.com/`, "2010-03-31", params),
    // Receipt rules allow one call per second.
    ses: async (params) => { await pause(1100); return query("ses", `https://email.${region}.amazonaws.com/`, "2010-12-01", params); },
    s3: async (bucket, suffix, body, headers = {}) => {
      const res = await awsFetch({ service: "s3", region, method: "PUT", url: `https://${bucket}.s3.${region}.amazonaws.com/${suffix}`, body, headers, credentials });
      if (!res.ok) throw failure(res.status, await res.text(), "S3");
    },
  };
}

async function setupInbound(data, caller) {
  const { clientOf, runSteps, audit } = require("../platformEmail");
  const domain = requireDomain(data.domain);
  const record = await getPlatformEmailRecord();
  const client = clientOf(record);
  const region = client.region;
  if (domain === String(record.from_email || "").split("@")[1]) {
    throw new HttpsError("invalid-argument", `Use a subdomain such as reply.${domain}: pointing ${domain} itself at AWS would take over its normal mailboxes.`);
  }
  const aws = awsCalls({ region, credentials: client.credentials });
  const ses = { ...(record.ses || {}) };
  let account = "";
  let topicArn = "";
  let bucket = "";
  let ruleSet = "";
  let createdSet = false;
  let identity = null;

  const result = await runSteps([
    { key: "account", label: "Signed in to AWS", run: async () => { account = xmlText(await aws.sts({ Action: "GetCallerIdentity" }), "Account"); } },
    { key: "domain", label: `Domain ${domain} added in AWS`, run: async () => { identity = (await client.getEmailIdentity(domain)) || (await client.createEmailIdentity(domain)); } },
    {
      key: "topic",
      label: "AWS topic for received mail",
      run: async () => {
        topicArn = xmlText(await aws.sns({ Action: "CreateTopic", Name: TOPIC_NAME }), "TopicArn");
        await aws.sns({ Action: "SetTopicAttributes", TopicArn: topicArn, AttributeName: "SignatureVersion", AttributeValue: "2" });
      },
    },
    {
      key: "rule_set",
      label: "Receiving rules",
      run: async () => {
        ruleSet = xmlText(await aws.ses({ Action: "DescribeActiveReceiptRuleSet" }), "Name");
        if (!ruleSet) {
          ruleSet = RULE;
          createdSet = true;
          await aws.ses({ Action: "CreateReceiptRuleSet", RuleSetName: ruleSet }).catch((err) => { if (err.name !== "AlreadyExists") throw err; });
        }
      },
    },
    {
      key: "bucket",
      label: `Private storage for received mail (deleted after ${KEEP_DAYS} days)`,
      run: async () => {
        bucket = `nirantar-ses-inbound-${account}-${region}`;
        await aws.s3(bucket, "", `<CreateBucketConfiguration xmlns="${S3_XML}"><LocationConstraint>${region}</LocationConstraint></CreateBucketConfiguration>`)
          .catch((err) => { if (err.name !== "BucketAlreadyOwnedByYou") throw err; });
        await aws.s3(bucket, "?policy", JSON.stringify({
          Version: "2012-10-17",
          Statement: [{
            Sid: "AllowSESPuts", Effect: "Allow", Principal: { Service: "ses.amazonaws.com" }, Action: "s3:PutObject", Resource: `arn:aws:s3:::${bucket}/*`,
            Condition: { StringEquals: { "AWS:SourceAccount": account, "AWS:SourceArn": `arn:aws:ses:${region}:${account}:receipt-rule-set/${ruleSet}:receipt-rule/${RULE}` } },
          }],
        }), { "content-type": "application/json" });
        const lifecycle = `<LifecycleConfiguration xmlns="${S3_XML}"><Rule><ID>expire-received-mail</ID><Filter><Prefix></Prefix></Filter><Status>Enabled</Status><Expiration><Days>${KEEP_DAYS}</Days></Expiration></Rule></LifecycleConfiguration>`;
        await aws.s3(bucket, "?lifecycle", lifecycle, { "content-md5": crypto.createHash("md5").update(lifecycle).digest("base64"), "content-type": "application/xml" });
      },
    },
    // Saved before the subscription: the endpoint refuses (for good) any topic it does not know.
    { key: "save", label: "Saved", run: async () => { Object.assign(ses, { inbound_domain: domain, inbound_topic_arn: topicArn, inbound_bucket: bucket }); await savePlatformEmailRecord({ ses }); clearSenderCache(); clearInboundDomainCache(); } },
    {
      key: "rule",
      label: `Mail to ${domain} handed to this app`,
      run: async () => {
        const rule = {
          RuleSetName: ruleSet, "Rule.Name": RULE, "Rule.Enabled": "true", "Rule.ScanEnabled": "true", "Rule.TlsPolicy": "Optional", "Rule.Recipients.member.1": domain,
          "Rule.Actions.member.1.S3Action.BucketName": bucket, "Rule.Actions.member.1.S3Action.TopicArn": topicArn,
        };
        await aws.ses({ Action: "CreateReceiptRule", ...rule }).catch((err) => {
          if (err.name !== "AlreadyExists") throw err;
          return aws.ses({ Action: "UpdateReceiptRule", ...rule });
        });
        if (createdSet) await aws.ses({ Action: "SetActiveReceiptRuleSet", RuleSetName: ruleSet });
      },
    },
    {
      key: "subscribe",
      label: "AWS reports to this app",
      run: () => aws.sns({
        Action: "Subscribe", TopicArn: topicArn, Protocol: "https", Endpoint: appUrl("/webhooks/ses-inbound"), ReturnSubscriptionArn: "true",
        "Attributes.entry.1.key": "DeliveryPolicy", "Attributes.entry.1.value": RETRIES,
      }),
    },
  ]);
  await audit(caller, "Email replies (AWS SES receiving) set up", { domain, ok: result.ok });
  return {
    ...result,
    records: [
      { type: "MX", name: domain, value: `10 inbound-smtp.${region}.amazonaws.com` },
      ...(identity?.records || []),
    ],
  };
}

module.exports = { setupInbound, awsCalls };
