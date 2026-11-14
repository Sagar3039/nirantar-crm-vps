/**
 * Agency referral program (agency page /affiliate).
 * Each agency gets an 8-character Agency.referral_code. Sign-ups through /signup?ref=<code> get
 * Agency.referred_by_agency_id / referred_by_code (see auth.js ensureUserProfile + agency/platform.js).
 */
const crypto = require("node:crypto");

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O/1/I

function generateReferralCode(randomBytes = crypto.randomBytes) {
  const bytes = randomBytes(8);
  let out = "";
  for (let i = 0; i < 8; i++) out += ALPHABET[bytes[i] % ALPHABET.length];
  return out;
}

function createAffiliateService({ db, randomBytes = crypto.randomBytes }) {
  async function ensureCode(agencyId) {
    const ref = db.collection("Agency").doc(agencyId);
    const snap = await ref.get();
    if (!snap.exists) throw new Error("Agency not found.");
    if (snap.data().referral_code) return snap.data().referral_code;
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = generateReferralCode(randomBytes);
      const clash = await db.collection("Agency").where("referral_code", "==", code).limit(1).get();
      if (!clash.empty) continue;
      await ref.set({ referral_code: code }, { merge: true });
      return code;
    }
    throw new Error("Could not generate a unique referral code. Try again.");
  }

  async function get(agencyId) {
    const code = await ensureCode(agencyId);
    const snap = await db.collection("Agency").where("referred_by_agency_id", "==", agencyId).limit(500).get();
    const signups = snap.docs
      .map((d) => {
        const a = d.data();
        return { agency_name: a.name || "Agency", created_at: a.created_at || null, status: a.status || "active" };
      })
      .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
    return { code, link: `/signup?ref=${code}`, signups, total: signups.length, active: signups.filter((s) => s.status === "active").length };
  }

  return { get, ensureCode };
}

module.exports = { createAffiliateService, generateReferralCode, ALPHABET };
