/**
 * Prints a new VAPID key pair for browser push (src/push/webPush.js) as env lines:
 *   cd server && npm run vapid:keys
 * deploy/vps/init-secrets.sh adds a pair to /etc/nirantar/api.env itself on a server that has none. Keep the pair:
 * a new public key makes every browser switch push on again. Never commit the output.
 */
import { generateVapidKeys } from "./webPush.js";

const { publicKey, privateKey } = generateVapidKeys();
console.log(`VAPID_PUBLIC_KEY=${publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${privateKey}`);
console.log("VAPID_SUBJECT=mailto:support@example.com  # an address of the platform owner (push services contact it about problems)");
