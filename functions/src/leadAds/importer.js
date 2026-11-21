/**
 * Import of past leads ("Import leads from the last N days", at most 90 - Meta keeps leads for 90 days) and the
 * leadAdsSweep job.
 *
 * An import is state on the form's LeadAdsForm doc (`import`, see store.js). Each run reads pages of
 * /{form_id}/leads (newest first) and processes every lead through process.js, so a lead that is already in the CRM
 * is skipped (counted as "already") and running an import twice changes nothing. A run stops after its time budget
 * and saves the cursor of the first page it hasn't finished; the next run (the browser asking again, or the sweep)
 * carries on from there. A lease on the doc keeps two runs from working on one import at once.
 *
 * The sweep (every 10 minutes) retries failed leads whose retry time has come, takes over leads a worker died on,
 * finishes leads the webhook only had time to record, and continues imports nobody is waiting for.
 */
const { db } = require("../lib/admin");
const config = require("../conversations/meta/config");
const metaStore = require("../conversations/meta/store");
const M = require("./meta");
const S = require("./store");
const { processLead } = require("./process");

const MAX_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;
const IMPORT_LEASE_GRACE_MS = 60 * 1000;
const SWEEP_LEADS = 50;
const SWEEP_IMPORTS = 3;

const iso = (ms) => new Date(ms).toISOString();

function countOutcome(state, outcome) {
  if (outcome === "lead_saved" || outcome === "lead_saved_new_contact") state.imported += 1;
  else if (outcome === "lead_duplicate" || outcome === "lead_in_progress") state.already += 1;
  else if (outcome === "lead_skipped") state.skipped += 1;
  else state.failed += 1;
}

/** Starts (or restarts) an import on the form doc. Returns the import state. */
async function startImport({ conn, formId, days, runWorkflows, uid, nowMs = Date.now() }) {
  const pageId = conn.page_id || conn.id;
  const d = Math.max(1, Math.min(MAX_DAYS, Math.floor(Number(days) || MAX_DAYS)));
  const ref = db.collection(S.FORMS).doc(S.formDocId(pageId, formId));
  const state = {
    status: "running",
    days: d,
    since_ms: nowMs - d * DAY_MS,
    after: null,
    imported: 0,
    already: 0,
    skipped: 0,
    failed: 0,
    run_workflows: Boolean(runWorkflows),
    started_at: iso(nowMs),
    started_by: uid || null,
    finished_at: null,
    error: null,
    lease_until_ms: 0,
  };
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const cur = snap.exists ? snap.data() : null;
    if (cur?.import?.status === "running" && Number(cur.import.lease_until_ms) > nowMs) {
      const e = new Error("An import of this form is already running.");
      e.code = "already-running";
      throw e;
    }
    tx.set(ref, {
      ...(cur && cur.sub_account_id === conn.sub_account_id ? {} : { sub_account_id: conn.sub_account_id, agency_id: conn.agency_id || null, page_id: pageId, page_name: conn.page_name || "", form_id: formId }),
      import: state,
      import_next_ms: nowMs,
      updated_at: iso(nowMs),
    }, { merge: true });
  });
  return state;
}

/** Takes the import's lease. Returns the import state, or null when there's nothing to do / someone else has it. */
async function leaseImport(ref, nowMs, leaseMs) {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const imp = snap.exists ? snap.data()?.import : null;
    if (!imp || imp.status !== "running") return null;
    if (Number(imp.lease_until_ms) > nowMs) return null;
    const next = { ...imp, lease_until_ms: nowMs + leaseMs };
    tx.set(ref, { import: next }, { merge: true });
    return next;
  });
}

/**
 * Works on a running import until `deadline`. Returns the import state (status "running" when there is more to do).
 */
async function continueImport({ conn, cfg, formId, deadline, process: run = processLead, nowMs = Date.now() }) {
  const pageId = conn.page_id || conn.id;
  const ref = db.collection(S.FORMS).doc(S.formDocId(pageId, formId));
  const state = await leaseImport(ref, nowMs, Math.max(0, deadline - nowMs) + IMPORT_LEASE_GRACE_MS);
  if (!state) {
    const snap = await ref.get();
    return snap.exists ? snap.data()?.import || null : null;
  }
  state.error = null; // a temporary problem of an earlier run is over once this one works
  // `final`: this run is over, so the lease is released (the browser may ask for the next run straight away).
  const save = async ({ final = false, ...extra } = {}) => {
    const now = Date.now();
    const done = state.status !== "running";
    await ref.set({
      import: { ...state, lease_until_ms: final ? 0 : state.lease_until_ms },
      import_next_ms: done ? null : now + 60 * 1000,
      updated_at: iso(now),
      ...extra,
    }, { merge: true });
  };

  try {
    let done = false;
    while (!done && Date.now() < deadline) {
      const page = await M.listFormLeads({ cfg, token: conn.page_token, formId, sinceSec: Math.floor(state.since_ms / 1000), after: state.after });
      for (const lead of page.leads) {
        const created = Date.parse(String(lead.created_time || "").replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
        if (Number.isFinite(created) && created < state.since_ms) {
          done = true; // newest first: everything after this is older than the import window
          break;
        }
        if (Date.now() >= deadline) break;
        countOutcome(state, await run({ conn, cfg, leadgenId: lead.id, lead, source: "import", runWorkflows: state.run_workflows }));
      }
      if (Date.now() >= deadline && !done) break; // this page is finished next time (its saved leads count as "already")
      if (!page.after) done = true;
      else state.after = page.after;
      await save();
    }
    if (done) {
      state.status = "done";
      state.finished_at = iso(Date.now());
    }
    await save({ final: true });
    return { ...state, lease_until_ms: 0 };
  } catch (err) {
    const retryable = M.isRetryable(err);
    state.error = M.leadErrorMessage(err);
    if (!retryable) {
      state.status = "error";
      state.finished_at = iso(Date.now());
    }
    await save(retryable ? { final: true, import_next_ms: Date.now() + 10 * 60 * 1000 } : { final: true }).catch(() => {});
    console.warn(`[leadAds] import of form ${formId} stopped (code ${err?.code ?? "?"}): ${String(err?.message || err).slice(0, 200)}`);
    return state;
  }
}

/**
 * One sweep: due leads first (retries, leases that ran out, leads only recorded by the webhook), then imports.
 * Returns counts. Never throws.
 */
async function sweep({ budgetMs = 240000, now = Date.now, process: run = processLead } = {}) {
  const deadline = now() + budgetMs;
  const out = { leads: {}, imports: 0 };
  let cfg;
  try {
    cfg = await config.loadAppConfig({ fresh: true });
  } catch {
    cfg = null;
  }
  if (!config.isConfigured(cfg) || !M.leadAdsEnabled(cfg)) return { ...out, skipped: "lead_ads_off" };
  const conns = new Map();
  const connFor = async (pageId) => {
    if (!conns.has(pageId)) conns.set(pageId, await metaStore.loadConnectionByPage(pageId).catch(() => null));
    return conns.get(pageId);
  };

  try {
    const snap = await db.collection(S.LEADS).where("next_retry_ms", "<=", now()).orderBy("next_retry_ms").limit(SWEEP_LEADS).get();
    for (const doc of snap.docs) {
      if (now() > deadline) break;
      const lead = doc.data();
      if (typeof lead.next_retry_ms !== "number") continue;
      const conn = await connFor(lead.page_id);
      let outcome;
      if (!conn || !conn.sub_account_id) {
        await doc.ref.set({ status: "error", error: "This Facebook Page is no longer connected.", next_retry_ms: null, updated_at: iso(now()) }, { merge: true });
        outcome = "lead_no_connection";
      } else {
        outcome = await run({ conn, cfg, leadgenId: doc.id, hint: { form_id: lead.form_id, ad_id: lead.ad_id, adgroup_id: lead.adset_id }, source: lead.source || "webhook" });
      }
      out.leads[outcome] = (out.leads[outcome] || 0) + 1;
    }
  } catch (err) {
    console.error("[leadAds] sweep (leads) failed:", err?.message || err);
  }

  try {
    const snap = await db.collection(S.FORMS).where("import_next_ms", "<=", now()).orderBy("import_next_ms").limit(SWEEP_IMPORTS).get();
    for (const doc of snap.docs) {
      if (now() > deadline - 30000) break;
      const f = doc.data();
      if (typeof f.import_next_ms !== "number") continue;
      const conn = await connFor(f.page_id);
      if (!conn || conn.sub_account_id !== f.sub_account_id) {
        await doc.ref.set({ import: { ...(f.import || {}), status: "error", error: "This Facebook Page is no longer connected.", finished_at: iso(now()), lease_until_ms: 0 }, import_next_ms: null }, { merge: true });
        continue;
      }
      await continueImport({ conn, cfg, formId: f.form_id, deadline: Math.min(deadline, now() + 120000), process: run, nowMs: now() });
      out.imports += 1;
    }
  } catch (err) {
    console.error("[leadAds] sweep (imports) failed:", err?.message || err);
  }
  return out;
}

module.exports = { MAX_DAYS, startImport, continueImport, sweep, countOutcome };
