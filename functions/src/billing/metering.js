/**
 * Usage metering and wallet posting (backlog B4, B10, B11; docs/billing/TARGET_ARCHITECTURE.md 3.6, 3.7, 3.9, 4).
 *
 * One usage event = one document, UsageEvent/{u_<sha256(ref)>}, where `ref` is the event's natural key (Twilio
 * MessageSid / CallSid, "rec:<RecordingSid>", "in:<sid>", "ai:<activityId>", "wf:<run>:<step>:<jump>", or the
 * sender's own origin key for a prepaid send). The event is created ONLY IF ABSENT, in the SAME transaction as the
 * agency wallet debit, the sub-account wallet debit (rebilling) and the agency's earnings - so a retried webhook, two
 * simultaneous callbacks for the same thing (voicemail + recording status for one RecordingSid) or a retry after a
 * crash can never charge twice, and a failure can never leave half a posting behind.
 *
 * Who pays the provider decides whether anything is charged at all (whoPays.js, owner decision D3): usage on the
 * customer's own Twilio / SendGrid is recorded with charge 0, `billed: false, reason: "own_provider"`.
 *
 * Modes:
 *   record     after the fact (inbound, callbacks, a send that already happened). Inbound / unavoidable usage is
 *              always charged in full and may take a wallet below zero; OUTBOUND usage never takes a wallet that
 *              pauses sending (block_on_empty, the default) below zero: the part it cannot cover is recorded on the
 *              event as `uncollected_micros` (hard floor at zero, D7).
 *   authorize  BEFORE an outbound send the platform pays for (AI, premium actions, platform email, platform
 *              telephony): the charge is taken now or the send is refused (resource-exhausted) - a prepaid
 *              reservation, so a cached "OK" can never overspend. `record` with the same ref afterwards captures it
 *              (status "posted", provider ref attached); `voidEvent` gives the money back if the send failed.
 *
 * Statuses: posted | authorized | voided | queued.
 *
 * Off the hot path:
 *   - monthly roll-ups (BillingUsage) are written AFTER the posting, into one of ROLLUP_SHARDS shard documents
 *     (BillingUsage/agency_<id>_<YYYYMM>_s<n>), idempotently: the event remembers what it already added (`rolled`) and
 *     each roll-up adds only the difference, so a retry or the sweep can never count twice. A burst of sends no
 *     longer contends on one roll-up document, and usage on a customer's own provider never touches a wallet.
 *   - contention: a posting that still fails after POST_ATTEMPTS is QUEUED (the event is created with status
 *     "queued"); billingUsageSweep posts it later. Nothing is ever sent unbilled: if even the queue write fails, the
 *     error reaches the caller (a prepaid send is refused).
 */
const crypto = require("node:crypto");
const core = require("./core");
const { whoPays, directionOf } = require("./whoPays");

const ROLLUP_SHARDS = 8;
const POST_ATTEMPTS = 3;
const STALE_AUTHORIZATION_MS = 30 * 60 * 1000;
const ZERO = Object.freeze({ units: 0, cost: 0, base: 0 });

// Writes inside a transaction are whole documents built from what the transaction read (same isolation as a field
// update, and it works with every Firestore fake the tests use).
const withBalance = (acc, balance, extra = {}) => ({ ...acc, wallet: { ...(acc.wallet || {}), balance_micros: balance }, ...extra });

/** Deterministic event id for a natural key. */
const usageEventId = (ref) => `u_${crypto.createHash("sha256").update(String(ref)).digest("hex").slice(0, 40)}`;
const shardOf = (eventId) => parseInt(crypto.createHash("sha256").update(eventId).digest("hex").slice(0, 8), 16) % ROLLUP_SHARDS;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Firestore contention / availability errors worth retrying (ABORTED, DEADLINE_EXCEEDED, UNAVAILABLE, RESOURCE_EXHAUSTED). */
function isTransient(err) {
  const code = err?.code;
  if ([4, 8, 10, 14, "aborted", "deadline-exceeded", "unavailable", "resource-exhausted"].includes(code)) return err?.name !== "BillingError";
  return /ABORTED|contention|DEADLINE|UNAVAILABLE/i.test(String(err?.message || ""));
}

const AGENCY_LOW = "Your agency wallet balance is too low, so sending is paused. Add funds in Settings → Billing → Wallet.";
const CLIENT_LOW = "Wallet balance is too low, so sending is paused. Add funds in Settings → Billing → Wallet.";

/**
 * deps (from service.js): payerFor(accountId), ensureAccount(key), usageBase(currency, category, units),
 * maybeAutoRecharge(key), usagePolicy(), agencyKey(id), subKey(id), curOf(acc), BillingError, warnOnce(key, msg)
 */
function createMetering({ db, clock, deps }) {
  const { BillingError } = deps;
  const col = (n) => db.collection(n);
  const iso = (ms) => new Date(ms).toISOString();
  const bad = (msg) => new BillingError("invalid-argument", msg);

  /** Everything the posting transaction needs, resolved outside it (configuration reads only, no money). */
  async function resolve({ accountId, category, units = 1, ref = null, meta = {}, account = null, direction = null, providerRef = null }) {
    if (!core.RATE_CARD[category]) throw bad(`Unknown usage category "${category}".`);
    const n = Math.max(Number(units) || 0, 0);
    const payer = await deps.payerFor(accountId);
    if (!payer) return null;
    const who = whoPays(category, { account, policy: await deps.usagePolicy() });
    const currency = deps.curOf(payer.agency);
    let billed = who.billed;
    let reason = billed ? null : who.reason;
    let base = 0;
    if (billed) {
      const b = await deps.usageBase(currency, category, n);
      if (b === null) {
        deps.warnOnce(`rate:${currency}:${category}`, `[billing] no ${currency.toUpperCase()} usage rate for "${category}" in BillingConfig/prices: usage recorded but not billed.`);
        billed = false; reason = "no_rate";
      } else if (b <= 0) {
        billed = false; reason = "free";
      } else base = b;
    }
    const rebill = billed && payer.rebill;
    const key = ref ? String(ref) : `gen:${crypto.randomUUID()}`;
    const rate = core.RATE_CARD[category];
    return {
      eventId: usageEventId(key), ref: key, accountId, agencyId: payer.agencyId, category, units: n, meta: meta || {},
      account: account || null, direction: direction || directionOf(category, key), providerRef: providerRef || null,
      payer: who.payer, billed, reason, currency, base,
      clientCharge: rebill ? core.withMarkup(base, payer.markupPercent) : null,
      markupPercent: rebill ? payer.markupPercent : null, rebill,
      agencyKey: deps.agencyKey(payer.agencyId), subKey: deps.subKey(accountId),
      description: `${rate.label}: ${n} ${rate.unit}${n === 1 ? "" : "s"}`,
      input: { accountId, category, units: n, ref: key, meta: meta || {}, account: account || null, direction: direction || null, providerRef: providerRef || null },
    };
  }

  /** The posting transaction: create-if-absent + both debits + earnings, all or nothing. */
  async function postTx(spec, { mode, fromQueue = false }) {
    const eventRef = col("UsageEvent").doc(spec.eventId);
    const agencyRef = col("BillingAccount").doc(spec.agencyKey);
    const subRef = col("BillingAccount").doc(spec.subKey);
    return db.runTransaction(async (tx) => {
      const evSnap = await tx.get(eventRef);
      const existing = evSnap.exists ? evSnap.data() : null;
      let attempt = 1;
      if (existing) {
        if (existing.status === "authorized" && mode === "record") {
          // Capture of a prepaid send: the money moved at authorize time; attach what the provider said.
          const captured = { status: "posted", captured_at: iso(clock()), provider_ref: spec.providerRef || existing.provider_ref || null };
          tx.set(eventRef, { ...existing, ...captured });
          return { captured: true, event: { ...existing, ...captured } };
        }
        const repost = (existing.status === "voided" && mode === "authorize") || (existing.status === "queued" && fromQueue);
        if (!repost) return { duplicate: true, event: existing };
        attempt = (existing.attempt || 1) + (existing.status === "voided" ? 1 : 0);
      }
      const charges = spec.billed && spec.base > 0;
      const aSnap = charges ? await tx.get(agencyRef) : null;
      const sSnap = charges && spec.rebill ? await tx.get(subRef) : null;
      if (charges && !aSnap.exists) throw new BillingError("failed-precondition", "Billing account not found.");
      if (charges && spec.rebill && !sSnap.exists) throw new BillingError("failed-precondition", "Billing account not found.");

      const strict = mode === "authorize";
      const debitFrom = (acc, amount, lowMessage) => {
        const bal = acc.wallet?.balance_micros || 0;
        const blocks = acc.wallet?.block_on_empty !== false; // only the agency / platform can switch the spend block off
        if (strict && blocks && bal < amount) throw new BillingError("resource-exhausted", lowMessage);
        const debit = !strict && blocks && spec.direction === "outbound" ? Math.min(amount, Math.max(bal, 0)) : amount;
        return { debit, uncollected: amount - debit, after: bal - debit };
      };
      const a = charges ? debitFrom(aSnap.data(), spec.base, AGENCY_LOW) : null;
      const s = charges && spec.rebill ? debitFrom(sSnap.data(), spec.clientCharge, CLIENT_LOW) : null;
      // The agency keeps what its client paid above the base it owes the platform (never negative).
      const earnings = s ? Math.max(s.debit - spec.base, 0) : 0;
      const nowIso = iso(clock());
      const period = existing?.period || core.periodKey(clock());

      if (a) {
        tx.set(agencyRef, withBalance(aSnap.data(), a.after, { ...(earnings ? { earnings_micros: (aSnap.data().earnings_micros || 0) + earnings } : {}), updated_at: nowIso }));
        if (a.debit > 0) {
          tx.set(col("WalletTransaction").doc(`${spec.eventId}_${attempt}_a`), {
            account_key: spec.agencyKey, agency_id: spec.agencyId, type: "usage", category: spec.category, ref: `usage:${spec.ref}`,
            description: spec.description, amount_micros: -a.debit, balance_after_micros: a.after, created_at: nowIso,
            sub_account_id: spec.accountId, units: spec.units, base_micros: spec.base, rebilled: spec.rebill, event_id: spec.eventId,
            ...(a.uncollected ? { uncollected_micros: a.uncollected } : {}),
          });
        }
      }
      if (s) {
        tx.set(subRef, withBalance(sSnap.data(), s.after, { updated_at: nowIso }));
        if (s.debit > 0) {
          tx.set(col("WalletTransaction").doc(`${spec.eventId}_${attempt}_s`), {
            account_key: spec.subKey, agency_id: spec.agencyId, type: "usage", category: spec.category, ref: `usage:${spec.ref}:client`,
            description: spec.description, amount_micros: -s.debit, balance_after_micros: s.after, created_at: nowIso,
            sub_account_id: spec.accountId, units: spec.units, event_id: spec.eventId,
            ...(s.uncollected ? { uncollected_micros: s.uncollected } : {}),
          });
        }
      }
      const event = {
        agency_id: spec.agencyId, sub_account_id: spec.accountId, category: spec.category, units: spec.units,
        unit: core.RATE_CARD[spec.category].unit, direction: spec.direction, ref: spec.ref, provider_ref: spec.providerRef,
        payer: spec.payer, billed: spec.billed, reason: spec.reason, provider_account: spec.account, currency: spec.currency,
        price_to_agency_micros: spec.base, client_charge_micros: spec.clientCharge, markup_percent: spec.markupPercent,
        charged_micros: spec.rebill ? spec.clientCharge : spec.base, // nominal: what the paying wallet was charged for it
        agency_key: spec.agencyKey, sub_key: spec.rebill ? spec.subKey : null,
        agency_debit_micros: a ? a.debit : 0, sub_debit_micros: s ? s.debit : 0, earnings_micros: earnings,
        uncollected_micros: (a?.uncollected || 0) + (s?.uncollected || 0),
        status: strict ? "authorized" : "posted", mode, attempt, period,
        created_at: existing?.created_at || nowIso, posted_at: nowIso, ...(strict ? { authorized_at: nowIso } : {}),
        rollup_pending: true, rolled: existing?.rolled || null, meta: spec.meta, input: spec.input,
      };
      tx.set(eventRef, event);
      return { posted: true, event, agency: a, sub: s };
    });
  }

  /** Creates the event as "queued" (no money moved): billingUsageSweep posts it. Throws when even that fails. */
  async function queue(spec, mode, err) {
    const ref = col("UsageEvent").doc(spec.eventId);
    const nowIso = iso(clock());
    try {
      await ref.create({
        agency_id: spec.agencyId, sub_account_id: spec.accountId, category: spec.category, units: spec.units, ref: spec.ref,
        direction: spec.direction, payer: spec.payer, billed: spec.billed, status: "queued", queued_mode: mode, period: core.periodKey(clock()),
        created_at: nowIso, queued_at: nowIso, queue_error: String(err?.message || err).slice(0, 300), rollup_pending: false, rolled: null,
        input: spec.input,
      });
    } catch (e) {
      if (e?.code === 6 || /ALREADY_EXISTS|already exists/i.test(String(e?.message))) return { skipped: "duplicate", event_id: spec.eventId };
      console.error(`[billing] usage ${spec.eventId} (${spec.category} x${spec.units} for ${spec.accountId}) could not be posted or queued:`, err?.message, e?.message);
      throw new BillingError("unavailable", "Billing is busy right now, so this was not sent. Try again in a moment.");
    }
    console.warn(`[billing] usage ${spec.eventId} queued for the sweep after: ${err?.message}`);
    return { queued: true, event_id: spec.eventId };
  }

  /**
   * Posts one usage event (mode "record" or "authorize", see the header). Returns
   *   { event_id, billed, charged_micros, base_micros, balance_micros, agency_balance_micros, pay_key, recharge }
   *   | { skipped: "duplicate" | "no_agency", event_id } | { captured: true, event_id } | { queued: true, event_id }
   */
  async function post(input, { mode = "record", fromQueue = false } = {}) {
    const spec = await resolve(input);
    if (!spec) return { skipped: "no_agency" };
    if (spec.billed && mode === "record" && input.ref && !fromQueue) {
      // Ledger rows written before UsageEvent existed: a provider retrying an old callback must not charge again.
      const legacy = await col("WalletTransaction").where("ref", "==", `usage:${spec.ref}`).limit(1).get();
      if (!legacy.empty && !legacy.docs[0].data().event_id) return { skipped: "duplicate", event_id: spec.eventId };
    }
    if (spec.rebill) await deps.ensureAccount(spec.subKey);
    let out;
    for (let attempt = 1; ; attempt++) {
      try {
        out = await postTx(spec, { mode, fromQueue });
        break;
      } catch (err) {
        if (err?.name === "BillingError") throw err;
        if (attempt < POST_ATTEMPTS && isTransient(err)) {
          await sleep(25 * attempt + Math.floor(Math.random() * 50));
          continue;
        }
        if (fromQueue) throw err; // the sweep leaves it queued and tries again next run
        return queue(spec, mode, err);
      }
    }
    if (out.duplicate) return { skipped: "duplicate", event_id: spec.eventId, status: out.event.status };
    if (out.captured) return { captured: true, event_id: spec.eventId };
    await rollup(spec.eventId).catch((err) => console.warn(`[billing] roll-up of ${spec.eventId} left for the sweep:`, err?.message));
    let recharge = null;
    if (out.agency) recharge = await deps.maybeAutoRecharge(spec.agencyKey).catch(() => null);
    if (!recharge && out.sub) recharge = await deps.maybeAutoRecharge(spec.subKey).catch(() => null);
    const ev = out.event;
    return {
      event_id: spec.eventId, status: ev.status, billed: ev.billed, reason: ev.reason, payer: ev.payer,
      charged_micros: ev.charged_micros, base_micros: ev.price_to_agency_micros, uncollected_micros: ev.uncollected_micros,
      balance_micros: out.sub ? out.sub.after : out.agency ? out.agency.after : null,
      agency_balance_micros: out.agency ? out.agency.after : null,
      pay_key: spec.rebill ? spec.subKey : spec.agencyKey, recharge,
    };
  }

  /** Posts a queued event (billingUsageSweep). An "authorize" that was queued is posted as "record": the send went out. */
  async function postQueued(eventId) {
    const snap = await col("UsageEvent").doc(eventId).get();
    if (!snap.exists || snap.data().status !== "queued") return { skipped: "not_queued" };
    return post(snap.data().input || {}, { mode: "record", fromQueue: true });
  }

  /**
   * Adds the event's difference to its month's roll-up shard. Idempotent: the event stores what it already added
   * (`rolled`), so running this twice (inline + sweep) adds nothing the second time. Voided events roll back to zero.
   */
  async function rollup(eventId) {
    const eventRef = col("UsageEvent").doc(eventId);
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(eventRef);
      if (!snap.exists) return null;
      const e = snap.data();
      if (!e.rollup_pending || e.status === "queued") return { already: true };
      const shardRef = col("BillingUsage").doc(`agency_${e.agency_id}_${e.period}_s${shardOf(eventId)}`);
      const sh = await tx.get(shardRef);
      const target = e.status === "voided" ? ZERO : { units: e.units || 0, cost: e.charged_micros || 0, base: e.price_to_agency_micros || 0 };
      const prev = e.rolled || ZERO;
      const d = { units: target.units - prev.units, cost: target.cost - prev.cost, base: target.base - prev.base };
      if (d.units || d.cost || d.base) {
        const u = sh.exists ? sh.data() : { agency_id: e.agency_id, period: e.period, shard: shardOf(eventId), total_micros: 0, base_micros: 0, by_category: {}, by_account: {} };
        const add = (o) => ({ units: (o?.units || 0) + d.units, cost_micros: (o?.cost_micros || 0) + d.cost });
        u.by_category = { ...(u.by_category || {}), [e.category]: add(u.by_category?.[e.category]) };
        const acct = u.by_account?.[e.sub_account_id] || { units: 0, cost_micros: 0, by_category: {} };
        u.by_account = { ...(u.by_account || {}), [e.sub_account_id]: { ...add(acct), by_category: { ...(acct.by_category || {}), [e.category]: add(acct.by_category?.[e.category]) } } };
        u.total_micros = (u.total_micros || 0) + d.cost;
        u.base_micros = (u.base_micros || 0) + d.base;
        u.updated_at = iso(clock());
        tx.set(shardRef, u);
      }
      tx.set(eventRef, { ...e, rollup_pending: false, rolled: target });
      return { rolled: target };
    });
  }

  /**
   * Gives an event's money back (the send failed, the provider reported the message failed, or an operator voids it):
   * both wallets credited, the agency's earnings reduced, the event marked voided and rolled back out of the usage
   * totals. Idempotent. `accountId`: refuse events of another sub-account.
   */
  async function voidEvent(eventId, { reason = "voided", accountId = null } = {}) {
    const eventRef = col("UsageEvent").doc(eventId);
    const out = await db.runTransaction(async (tx) => {
      const snap = await tx.get(eventRef);
      if (!snap.exists) return { ignored: "unknown_event" };
      const e = snap.data();
      if (accountId && e.sub_account_id !== accountId) return { ignored: "other_account" };
      if (e.status === "voided") return { already: true };
      const nowIso = iso(clock());
      if (e.status === "queued") {
        tx.set(eventRef, { ...e, status: "voided", voided_at: nowIso, void_reason: reason });
        return { voided: true, refunded_micros: 0 };
      }
      const aRef = e.agency_debit_micros > 0 || e.earnings_micros > 0 ? col("BillingAccount").doc(e.agency_key) : null;
      const sRef = e.sub_debit_micros > 0 && e.sub_key ? col("BillingAccount").doc(e.sub_key) : null;
      const aSnap = aRef ? await tx.get(aRef) : null;
      const sSnap = sRef ? await tx.get(sRef) : null;
      const label = core.RATE_CARD[e.category]?.label || e.category;
      const row = (key, amount, after, side) => tx.set(col("WalletTransaction").doc(`${eventId}_${e.attempt || 1}_r${side}`), {
        account_key: key, agency_id: e.agency_id, type: "usage_refund", category: e.category, ref: `usage_refund:${e.ref}${side === "s" ? ":client" : ""}`,
        description: `Refund: ${label} (${reason.replace(/_/g, " ")})`, amount_micros: amount, balance_after_micros: after, created_at: nowIso,
        sub_account_id: e.sub_account_id, units: e.units, event_id: eventId,
      });
      if (aSnap?.exists) {
        const acc = aSnap.data();
        const after = (acc.wallet?.balance_micros || 0) + (e.agency_debit_micros || 0);
        tx.set(aRef, withBalance(acc, after, { earnings_micros: Math.max((acc.earnings_micros || 0) - (e.earnings_micros || 0), 0), updated_at: nowIso }));
        if (e.agency_debit_micros > 0) row(e.agency_key, e.agency_debit_micros, after, "a");
      }
      if (sSnap?.exists) {
        const after = (sSnap.data().wallet?.balance_micros || 0) + e.sub_debit_micros;
        tx.set(sRef, withBalance(sSnap.data(), after, { updated_at: nowIso }));
        row(e.sub_key, e.sub_debit_micros, after, "s");
      }
      tx.set(eventRef, { ...e, status: "voided", voided_at: nowIso, void_reason: reason, rollup_pending: true });
      return { voided: true, refunded_micros: (e.agency_debit_micros || 0) + (e.sub_debit_micros || 0) };
    });
    if (out.voided) await rollup(eventId).catch((err) => console.warn(`[billing] roll-up of voided ${eventId} left for the sweep:`, err?.message));
    return out;
  }

  /** The event for a provider id: the record ref itself (BYO sends) or the provider_ref of a prepaid send. */
  async function findByProviderRef(providerRef) {
    if (!providerRef) return null;
    const direct = await col("UsageEvent").doc(usageEventId(providerRef)).get();
    if (direct.exists) return { id: direct.id, ...direct.data() };
    const q = await col("UsageEvent").where("provider_ref", "==", String(providerRef)).limit(1).get();
    return q.empty ? null : { id: q.docs[0].id, ...q.docs[0].data() };
  }

  /**
   * Backstop work, run every few minutes by billingUsageSweep (bounded per run):
   *   queued events -> posted; pending roll-ups -> rolled up; authorizations never captured or released within
   *   STALE_AUTHORIZATION_MS -> kept as posted (the send most likely went out; prepaid, so nothing is owed either way).
   */
  async function sweep({ deadline = Infinity, limit = 200 } = {}) {
    const out = { posted: 0, rolled: 0, finalized: 0, errors: 0 };
    const queued = await col("UsageEvent").where("status", "==", "queued").limit(limit).get();
    for (const d of queued.docs) {
      if (Date.now() > deadline) return out;
      try { const r = await postQueued(d.id); if (r.event_id && !r.skipped) out.posted++; } catch (err) { out.errors++; console.warn(`[billing] queued usage ${d.id}:`, err?.message); }
    }
    const pending = await col("UsageEvent").where("rollup_pending", "==", true).limit(limit * 2).get();
    for (const d of pending.docs) {
      if (Date.now() > deadline) return out;
      try { const r = await rollup(d.id); if (r?.rolled) out.rolled++; } catch (err) { out.errors++; console.warn(`[billing] roll-up ${d.id}:`, err?.message); }
    }
    const authorized = await col("UsageEvent").where("status", "==", "authorized").limit(limit).get();
    const cutoff = iso(clock() - STALE_AUTHORIZATION_MS);
    for (const d of authorized.docs) {
      if (Date.now() > deadline) return out;
      if (!(String(d.data().authorized_at || "") < cutoff)) continue;
      const ref = d.ref;
      await db.runTransaction(async (tx) => {
        const s = await tx.get(ref);
        if (s.exists && s.data().status === "authorized") tx.set(ref, { ...s.data(), status: "posted", captured_at: iso(clock()), capture: "assumed" });
      }).then(() => { out.finalized++; }).catch((err) => { out.errors++; console.warn(`[billing] stale authorization ${d.id}:`, err?.message); });
    }
    return out;
  }

  return { post, postQueued, rollup, voidEvent, findByProviderRef, sweep, usageEventId };
}

/** Sums a month's legacy roll-up document and its shards into one { total_micros, base_micros, by_category, by_account }. */
function mergeUsageDocs(period, docs) {
  const out = { period, total_micros: 0, base_micros: 0, by_category: {}, by_account: {} };
  const addTo = (o, v) => ({ units: (o?.units || 0) + (v?.units || 0), cost_micros: (o?.cost_micros || 0) + (v?.cost_micros || 0) });
  for (const u of docs) {
    if (!u) continue;
    out.total_micros += u.total_micros || 0;
    out.base_micros += u.base_micros || 0;
    for (const [c, v] of Object.entries(u.by_category || {})) out.by_category[c] = addTo(out.by_category[c], v);
    for (const [id, v] of Object.entries(u.by_account || {})) {
      const cur = out.by_account[id] || { units: 0, cost_micros: 0, by_category: {} };
      const next = { ...addTo(cur, v), by_category: { ...cur.by_category } };
      for (const [c, cv] of Object.entries(v.by_category || {})) next.by_category[c] = addTo(next.by_category[c], cv);
      out.by_account[id] = next;
    }
  }
  return out;
}

module.exports = { createMetering, usageEventId, mergeUsageDocs, shardOf, isTransient, ROLLUP_SHARDS, STALE_AUTHORIZATION_MS };
