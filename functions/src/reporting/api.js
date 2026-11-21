/**
 * reportSummary (callable): the Reporting page of a sub-account and the agency Reports page ask the server for their
 * figures instead of downloading every contact and activity (functions/src/reporting/report.js).
 *
 *   { scope: "account", accountId, range: { from, to }, tz }
 *   { scope: "agency", accountIds: [...], range, tz, perAccount: true|false }
 *     range: epoch ms (the page's start of the first day and end of the last day, in its own time zone), null = open
 *     tz:    the browser's IANA time zone (month buckets)
 *
 * Access is the same as the pages' own reads: the sub-account (requireAccountAccess), or every requested sub-account
 * for the agency page (canReachSubAccount, i.e. platform admin, that agency's owner, assigned members). Staff limited to
 * "only assigned data" get their own / followed opportunities only; payment figures need the Payments "view" permission
 * (the same check as the payments function), and the agency page shows them only for one chosen sub-account.
 */
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const guard = require("../lib/guard");
const M = require("./math");
const R = require("./rollup");
const report = require("./report");

const MAX_ACCOUNTS = 300;
/** Roll-ups still missing after this long into a request are not built by it (the page says some data is missing). */
const REBUILD_BUDGET_MS = 150000;
const PARTIAL = "Some report data could not be loaded. Showing what is available.";

function cleanRange(raw) {
  const v = (x) => (x === null || x === undefined || x === "" ? null : Number(x));
  const from = v(raw?.from);
  const to = v(raw?.to);
  if ((from !== null && !Number.isFinite(from)) || (to !== null && !Number.isFinite(to)) || (from !== null && to !== null && from > to)) {
    throw new HttpsError("invalid-argument", "The date range is not valid. Pick the dates again.");
  }
  return { from, to };
}

/** Runs fn over items, at most `limit` at a time, keeping their order. */
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** Who may see what in one sub-account. */
function accessFor(caller, accountId, subAccount) {
  const profile = { ...caller.profile, uid: caller.uid };
  return {
    restrictedTo: caller.profile?.restrict_assigned_data === true && !guard.isAdminOf(profile, accountId, subAccount) ? caller.uid : null,
    payments: guard.staffCan(profile, accountId, "payments", "view_payments", subAccount),
  };
}

/** The sub-accounts this request covers: Map(id -> SubAccount doc), in the order asked for. */
async function scopeOf(request, caller, data, db) {
  if (data.scope === "agency") {
    const ids = [...new Set((Array.isArray(data.accountIds) ? data.accountIds : []).filter((x) => typeof x === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(x)))];
    if (ids.length > MAX_ACCOUNTS) throw new HttpsError("invalid-argument", `Reports cover up to ${MAX_ACCOUNTS} sub-accounts at once. Pick one sub-account.`);
    const subs = new Map();
    if (!ids.length) return subs;
    const snaps = await db.getAll(...ids.map((id) => db.collection("SubAccount").doc(id)));
    for (const s of snaps) {
      if (!s.exists) continue;
      const sub = { id: s.id, ...s.data() };
      if (sub.deleted_at) continue;
      if (!guard.canReachSubAccount(caller.profile, sub, caller.uid)) throw new HttpsError("permission-denied", "You do not have access to one of these sub-accounts.");
      subs.set(s.id, sub);
    }
    return subs;
  }
  const accId = await guard.requireAccountAccess(request, data.accountId);
  const sub = await guard.loadSubAccount(accId);
  if (!sub) throw new HttpsError("not-found", "Sub-account not found.");
  return new Map([[accId, sub]]);
}

async function buildSummary(request, { db, now = Date.now } = {}) {
  const data = request.data || {};
  const range = cleanRange(data.range);
  const tz = M.validTimeZone(data.tz) ? data.tz : "UTC";
  const caller = await guard.requireActiveUser(request);
  await require("../lib/rateLimit").enforceRateLimit("report_summary", caller.uid, 30);
  const agency = data.scope === "agency";
  const subs = await scopeOf(request, caller, data, db);
  const ids = [...subs.keys()];
  const single = ids.length === 1;
  // The agency page shows payments only for one chosen sub-account ("Choose one sub-account" otherwise).
  const wantPayments = !agency || single;
  const started = now();
  let partial = false;

  const parts = await mapLimit(ids, 6, async (id) => {
    const sub = subs.get(id);
    let rollupsOk = true;
    try {
      const state = await report.ensureRollups(db, id, { build: now() - started < REBUILD_BUDGET_MS });
      rollupsOk = state === "ready" || state === "rebuilt";
    } catch (err) {
      console.error(`[reporting] roll-ups of ${id} could not be built:`, err);
      rollupsOk = false;
    }
    const part = await report.loadAccount(db, id, { range, tz, access: accessFor(caller, id, sub), wantPayments });
    if (!rollupsOk) part.sums = R.emptySums();
    if (!rollupsOk || part.failed.some((f) => f !== "deals")) partial = true;
    return { id, sub, ...part };
  });

  const out = report.assembleReport({
    sums: R.mergeSums(parts.map((p) => p.sums)),
    deals: parts.flatMap((p) => p.deals),
    campaigns: parts.flatMap((p) => p.campaigns),
    pipelines: parts.flatMap((p) => p.pipelines),
    calendars: parts.flatMap((p) => p.calendars),
    transactions: wantPayments && single ? parts[0].transactions : null,
    range,
    tz,
  });
  const dealFailures = parts.filter((p) => p.failed.includes("deals")).length;
  const dealsError = !dealFailures ? ""
    : agency
      ? `Opportunities of ${dealFailures} of ${ids.length} sub-account${ids.length === 1 ? "" : "s"} could not be loaded, so the opportunity figures leave them out. Refresh to try again.`
      : "Opportunities could not be loaded. Refresh to try again.";
  return {
    ...out,
    currency: agency ? M.sharedCurrency([...subs.values()]) : M.currencyOf(subs.get(ids[0])),
    ...(agency ? { transactionsHint: single ? "No access to payments" : "Choose one sub-account" } : {}),
    dealsError,
    loadError: partial ? PARTIAL : "",
    perAccount: agency && data.perAccount === true ? parts.map((p) => report.accountRow({ id: p.id, subAccount: p.sub, sums: p.sums, deals: p.deals, campaigns: p.campaigns, range })) : [],
    timezone: tz,
  };
}

const reportSummary = onCall({ timeoutSeconds: 300, memory: "512MiB" }, async (request) => {
  try {
    return await buildSummary(request, { db: require("../lib/admin").db });
  } catch (err) {
    if (err instanceof HttpsError) throw err;
    console.error("[reporting] reportSummary failed:", err);
    throw new HttpsError("internal", "The report could not be loaded. Refresh to try again.");
  }
});

module.exports = { reportSummary, buildSummary, cleanRange, accessFor, mapLimit };
