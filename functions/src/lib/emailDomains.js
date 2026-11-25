/**
 * Sending domains of workspaces on the PLATFORM's AWS account (EmailDomain/<domain>, server only).
 *
 * AWS saying "verified" is not enough there: the account is shared, so a domain one workspace (or the platform) verified
 * would look verified to everyone who types it in. A domain is usable by a workspace only when AWS has verified it AND the
 * domain carries that workspace's own TXT record (_nirantar.<domain>), read from DNS by us.
 */
const crypto = require("node:crypto");
const dns = require("node:dns").promises;
const { HttpsError } = require("firebase-functions/v2/https");
const { db } = require("./admin");

const COLLECTION = "EmailDomain";
const DOMAIN = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
/** Mailbox providers: nobody can verify these, and mail "from" them would be refused anyway. */
const SHARED = /^(gmail|googlemail|yahoo|ymail|rocketmail|outlook|hotmail|live|msn|icloud|me|mac|aol|protonmail|proton|zoho|zohomail|rediffmail|mail|gmx|yandex|fastmail|web)\.[a-z.]{2,12}$/;

const deps = { resolveTxt: (name) => dns.resolveTxt(name) };

function normalizeDomain(value) {
  return String(value || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[/?#].*$/, "").replace(/^.*@/, "").replace(/\.$/, "");
}

function requireDomain(value) {
  const domain = normalizeDomain(value);
  if (!DOMAIN.test(domain)) throw new HttpsError("invalid-argument", "Enter a domain like yourcompany.com.");
  if (SHARED.test(domain)) throw new HttpsError("invalid-argument", `${domain} belongs to a mailbox provider, so it can't be verified. Use your own domain.`);
  return domain;
}

async function getClaim(domain) {
  const snap = await db.collection(COLLECTION).doc(domain).get();
  return snap.exists ? { id: snap.id, ...snap.data() } : null;
}

const ownershipRecord = (claim) => ({ type: "TXT", name: `_nirantar.${claim.domain}`, value: `nirantar-verify=${claim.token}` });
const dmarcRecord = (domain) => ({ type: "TXT", name: `_dmarc.${domain}`, value: "v=DMARC1; p=none;", optional: true });

/** A workspace asks for a domain. A domain another workspace has verified stays theirs; an unverified claim can be taken. */
async function claimDomain(domain, { ownerKey, agencyId = null, uid = null }) {
  const ref = db.collection(COLLECTION).doc(domain);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const existing = snap.exists ? snap.data() : null;
    if (existing && existing.owner_key === ownerKey) return { id: domain, ...existing };
    if (existing?.verified) throw new HttpsError("already-exists", `${domain} is already verified by another workspace.`);
    const claim = { domain, owner_key: ownerKey, sub_account_id: ownerKey, agency_id: agencyId, token: crypto.randomBytes(16).toString("hex"), verified: false, claimed_at: new Date().toISOString(), claimed_by: uid };
    tx.set(ref, claim);
    return { id: domain, ...claim };
  });
}

async function hasOwnershipRecord(claim) {
  const want = `nirantar-verify=${claim.token}`;
  try {
    const rows = await deps.resolveTxt(`_nirantar.${claim.domain}`);
    return rows.some((parts) => parts.join("").trim() === want);
  } catch {
    return false;
  }
}

/** Reads AWS and DNS and stores the result: { name, verified, dkim_status, ownership, records }. */
async function checkDomain(claim, client) {
  const identity = await client.getEmailIdentity(claim.domain);
  const ownership = await hasOwnershipRecord(claim);
  const verified = Boolean(identity?.verified && ownership);
  if (verified !== Boolean(claim.verified) || claim.dkim_status !== (identity?.dkimStatus || null)) {
    await db.collection(COLLECTION).doc(claim.domain).set({ verified, dkim_status: identity?.dkimStatus || null, checked_at: new Date().toISOString() }, { merge: true });
  }
  return describe({ ...claim, verified }, identity, ownership);
}

function describe(claim, identity, ownership) {
  return {
    name: claim.domain,
    verified: Boolean(claim.verified),
    dkim_status: identity?.dkimStatus || null,
    ownership,
    records: [...(identity?.records || []), ownershipRecord(claim), dmarcRecord(claim.domain)],
  };
}

module.exports = { normalizeDomain, requireDomain, getClaim, claimDomain, checkDomain, dmarcRecord, deps, COLLECTION };
