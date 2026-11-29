#!/usr/bin/env node
// READ-ONLY export of Firebase Auth users + the project's password-hash parameters, into a protected folder OUTSIDE git.
//
//   node migration/auth/export.mjs                      # -> C:/nirantar-migration-data/auth/<timestamp>/
//   node migration/auth/export.mjs --out <dir>          # re-export into a given folder (e.g. at cutover)
//
// Writes:  users.json        firebase-tools auth:export --format=json (password hashes + salts: SENSITIVE)
//          hash-config.json  Identity Toolkit admin/v2 config signIn.hashConfig (signer key: SENSITIVE)
//          summary.json      counts only (no emails, uids or hashes) - safe to quote in reports
// Never prints emails, uids, hashes or keys.
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const g = require('../storage/lib/gauth.cjs');
const FT = process.env.FIREBASE_TOOLS_BIN
  || 'C:/Users/Sagar Karmakar/AppData/Local/npm-cache/_npx/20702ea04fec1372/node_modules/firebase-tools/lib/bin/firebase.js';

const i = process.argv.indexOf('--out');
const ts = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
const OUT = i > 0 ? process.argv[i + 1] : `C:/nirantar-migration-data/auth/${ts}`;
fs.mkdirSync(OUT, { recursive: true });

execFileSync(process.execPath, [FT, 'auth:export', path.join(OUT, 'users.json'), '--format=json', '--project', g.PROJECT], { stdio: ['ignore', 'ignore', 'inherit'] });

const cfg = await g.getJson(`https://identitytoolkit.googleapis.com/admin/v2/projects/${g.PROJECT}/config`);
fs.writeFileSync(path.join(OUT, 'hash-config.json'), JSON.stringify({ captured_at: new Date().toISOString(), ...(cfg.signIn?.hashConfig || {}) }, null, 2));
let idps = [];
try {
  idps = ((await g.getJson(`https://identitytoolkit.googleapis.com/admin/v2/projects/${g.PROJECT}/defaultSupportedIdpConfigs`)).defaultSupportedIdpConfigs || [])
    .map((x) => ({ provider: x.name.split('/').pop(), enabled: !!x.enabled }));
} catch { /* none configured */ }

const users = JSON.parse(fs.readFileSync(path.join(OUT, 'users.json'), 'utf8')).users || [];
const n = (f) => users.filter(f).length;
const providers = {}, claims = {}, methods = {};
for (const u of users) {
  for (const p of u.providerUserInfo || []) providers[p.providerId] = (providers[p.providerId] || 0) + 1;
  if (u.customAttributes) for (const k of Object.keys(JSON.parse(u.customAttributes))) claims[k] = (claims[k] || 0) + 1;
  const m = [u.passwordHash && 'password', ...(u.providerUserInfo || []).map((p) => p.providerId), u.phoneNumber && 'phone'].filter(Boolean).join('+') || 'none (admin/custom-token only)';
  methods[m] = (methods[m] || 0) + 1;
}
const summary = {
  exported_at: new Date().toISOString(), project: g.PROJECT, users: users.length,
  with_email: n((u) => u.email), email_verified: n((u) => u.email && u.emailVerified),
  with_password_hash: n((u) => u.passwordHash && u.salt), with_phone: n((u) => u.phoneNumber),
  with_mfa: n((u) => u.mfaInfo?.length), disabled: n((u) => u.disabled),
  providers_linked: providers, sign_in_methods: methods, custom_claim_keys: claims,
  project_sign_in: { email_password: !!cfg.signIn?.email?.enabled, email_password_required: cfg.signIn?.email?.passwordRequired ?? null,
    phone: !!cfg.signIn?.phoneNumber?.enabled, anonymous: !!cfg.signIn?.anonymous?.enabled, idps, mfa: cfg.mfa?.state || 'DISABLED' },
  hash_config_captured: ['signerKey', 'saltSeparator', 'rounds', 'memoryCost'].every((k) => cfg.signIn?.hashConfig?.[k] !== undefined),
  hash_algorithm: cfg.signIn?.hashConfig?.algorithm,
};
fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
console.log(`written to ${OUT}`);
