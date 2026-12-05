/**
 * Sends one operations alert e-mail through SES (deploy/vps/health.sh runs it in a throw-away container of the API
 * image with the API's env file, so it works while the api / worker containers are down):
 *   node src/ops/alert.js "<subject>" < body.txt
 * To: ALERT_EMAIL (default the owner's address; one address only), From: the configured SES sender. Not metered
 * (no sub-account), no configuration set (an alert must not depend on the SNS event path).
 */
import { BRAND } from "../lib/brand.js";
import { createSesTransport } from "../email/transport.js";
import { alertRecipient } from "./alertRecipient.js";

const to = alertRecipient(process.env);
const subject = String(process.argv[2] || `${BRAND.name} VPS alert`).slice(0, 200);
let body = "";
for await (const chunk of process.stdin) body += chunk;

const transport = createSesTransport({ ...process.env, SES_CONFIGURATION_SET: "" });
if (!transport) {
  console.error("alert: SES is not configured (AWS credentials / EMAIL_FROM)");
  process.exit(2);
}
try {
  const r = await transport.send({ to, subject, text: body.slice(0, 20000) || subject, fromName: `${BRAND.name} VPS monitor`, tags: { category: "ops_alert" } });
  console.log(`alert sent ${r.id || ""}`);
} catch (err) {
  console.error(`alert not sent: ${err.message}`);
  process.exit(1);
}
