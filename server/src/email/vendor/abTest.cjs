/* Vendored unchanged from the Firebase version functions/src/growth/abTest.js on 2026-11-29. Do not edit the logic here. */
/**
 * A/B subject test helpers (pure - no Firestore). Used by marketing.runCampaign (split the audience)
 * and by the winner scheduler in growth/emailEvents.js (pick the winning subject by unique opens).
 *
 * Campaign.ab_test = { enabled, subject_b, split_percent, winner_after_hours, metric: "opens", status, winner }
 *   split_percent: share of the audience EACH variant gets in the test phase (10-50). With 50 the whole
 *   audience is in the test and nothing is held back; with 20, 20% get A, 20% get B and 60% wait for the winner.
 */

const MIN_SPLIT = 10;
const MAX_SPLIT = 50;
const MIN_HOURS = 1;
const MAX_HOURS = 168;

function normalizeAbTest(ab) {
  if (!ab || !ab.enabled) return null;
  const subjectB = String(ab.subject_b || "").trim();
  if (!subjectB) return null;
  const split = Math.min(MAX_SPLIT, Math.max(MIN_SPLIT, Math.round(Number(ab.split_percent) || 20)));
  const hours = Math.min(MAX_HOURS, Math.max(MIN_HOURS, Number(ab.winner_after_hours) || 4));
  return { enabled: true, subject_b: subjectB.slice(0, 300), split_percent: split, winner_after_hours: hours, metric: "opens" };
}

/** Fisher-Yates with an injectable random source (tests pass a seeded one). */
function shuffle(items, rand = Math.random) {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Split recipients into { A, B, hold }. Each variant gets round(n * split / 100) recipients (at least 1 when
 * there are 2+ recipients); everyone else is held for the winner. Fewer than 2 recipients: no test, all get A.
 */
function assignVariants(items, splitPercent, rand = Math.random) {
  const list = shuffle(items, rand);
  const n = list.length;
  if (n < 2) return { A: list, B: [], hold: [] };
  const split = Math.min(MAX_SPLIT, Math.max(MIN_SPLIT, Number(splitPercent) || 20));
  let each = Math.max(1, Math.round((n * split) / 100));
  if (each * 2 > n) each = Math.floor(n / 2);
  const A = list.slice(0, each);
  const B = list.slice(each, each * 2);
  // with a 50% split an odd audience leaves one person over: they get A rather than waiting hours for nothing
  const rest = list.slice(each * 2);
  if (split >= MAX_SPLIT) return { A: [...A, ...rest], B, hold: [] };
  return { A, B, hold: rest };
}

/** stats = { A: { sent, opened }, B: { sent, opened } }. Higher unique open rate wins; a tie goes to A. */
function pickWinner(stats) {
  const rate = (s) => (s && s.sent > 0 ? (Number(s.opened) || 0) / s.sent : 0);
  return rate(stats?.B) > rate(stats?.A) ? "B" : "A";
}

module.exports = { normalizeAbTest, assignVariants, pickWinner, shuffle, MIN_SPLIT, MAX_SPLIT };
