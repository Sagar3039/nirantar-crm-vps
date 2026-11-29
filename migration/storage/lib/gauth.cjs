// Google API access for the migration scripts: reuses the owner's firebase-tools CLI login (same as C:/tmp/infra/lib.js).
// Read-only use only. Override the firebase-tools path with FIREBASE_TOOLS_AUTH if the npx cache moves.
const AUTH_JS = process.env.FIREBASE_TOOLS_AUTH
  || 'C:/Users/Sagar Karmakar/AppData/Local/npm-cache/_npx/20702ea04fec1372/node_modules/firebase-tools/lib/auth.js';
const PROJECT = process.env.FIREBASE_PROJECT || 'nirantarcrm';
let tok, tokAt = 0;
async function token() {
  // access tokens live ~60 min; refresh every 40
  if (!tok || Date.now() - tokAt > 40 * 60 * 1000) {
    const auth = require(AUTH_JS);
    tok = (await auth.getAccessToken(auth.getGlobalDefaultAccount().tokens.refresh_token,
      ['https://www.googleapis.com/auth/cloud-platform'])).access_token;
    tokAt = Date.now();
  }
  return tok;
}
async function headers() {
  return { Authorization: `Bearer ${await token()}`, 'x-goog-user-project': PROJECT };
}
async function getJson(url) {
  const r = await fetch(url, { headers: await headers() });
  const t = await r.text();
  if (!r.ok) throw new Error(`GET ${url.split('?')[0]} -> ${r.status} ${t.slice(0, 300)}`);
  return JSON.parse(t);
}
module.exports = { PROJECT, token, headers, getJson };
