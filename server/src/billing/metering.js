/**
 * Usage metering and wallet posting: the PostgreSQL port of functions/src/billing/metering.js + service.recordUsage /
 * authorizeUsage / voidUsage / payerFor / walletState / assertCanSend.
 *
 * One usage event = one row usage_events(u_<sha256(ref)>), created only if absent IN THE SAME TRANSACTION as the agency
 * wallet debit, the sub-account wallet debit (rebilling), the agency's earnings and the month's roll-up, so a retried
 * webhook or two simultaneous callbacks can never charge twice and a failure never leaves half a posting behind.
 * The same pricing logic as Firebase: core.usageCost / BillingConfig prices, whoPays (own Twilio / SES = recorded with
 * charge 0, reason own_provider), rebilling base x (1 + markup) when the agency plan allows it, outbound usage never
 * takes a blocking wallet below zero (the rest is `uncollected_micros`), inbound may.
 * Firebase's "queued" status (Firestore contention) is not needed: a PostgreSQL posting either commits or the caller
 * gets the error (withTx retries serialization failures / deadlocks).
 */
import { createHash, randomUUID } from "node:crypto";
import { withTx } from "../db/tx.js";
import { core, whoPaysRules, BillingError, MICROS_PER_MINOR } from "./core.js";
import { ensureAccount, getAccount, getConfig, usageBase, agencyKey, subKey, curOf } from "./accounts.js";

const { whoPays, directionOf, mergePolicy } = whoPaysRules;
export const STALE_AUTHORIZATION_MS = 30 * 60 * 1000;
const AGENCY_LOW = "Your agency wallet balance is too low, so sending is paused. Add funds in Settings → Billing → Wallet.";
const trialLow = (n) => `Your free trial sends up to ${n} emails a day, and today's are used up. Sending carries on tomorrow, or choose a plan in Settings → Billing.`;
const CLIENT_LOW = "Wallet balance is too low, so sending is paused. Add funds in Settings → Billing → Wallet.";
const ACTOR = { type: "system", id: "billing" };

export const usageEventId = (ref) => `u_${createHash("sha256").update(String(ref)).digest("hex").slice(0, 40)}`;

export async function usagePolicy(db) {
  return mergePolicy(await getConfig(db, "usage_policy"));
}

/**
 * Which wallet pays a sub-account's usage. Rebilling (and its markup) is re-checked against the agency's plan on every
 * event (a downgraded agency stops rebilling at once). SaaS-plan rebilling overrides are not on the VPS yet.
 */
export async function payerFor(db, accountId, now = Date.now()) {
  const { rows } = await db.query("SELECT id, agency_id, lifecycle_status FROM sub_accounts WHERE id = $1", [accountId]);
  const sub = rows[0] || null;
  const agencyId = sub?.agency_id || null;
  if (!agencyId) return null;
  const agency = await ensureAccount(db, agencyKey(agencyId), now);
  const features = core.accessFor(agency, now).features || {};
  let rebill = Boolean(agency.rebilling?.enabled);
  let markupPercent = Number(agency.rebilling?.markup_percent) || 0;
  if (!features.rebilling) rebill = false;
  if (!features.rebilling_markup) markupPercent = 0;
  if (!rebill) markupPercent = 0;
  return { agencyId, agency, sub, rebill, markupPercent, payKey: rebill ? subKey(accountId) : agencyKey(agencyId) };
}

/**
 * Emails a free trial may send on the platform's account in 24 hours without touching the wallet. A new agency's wallet
 * is empty, so without this nothing a trial customer tries would reach anybody (booking confirmations, invoices,
 * replies). TRIAL_EMAILS_PER_DAY changes the number; 0 switches it off.
 */
export function trialEmailsPerDay(env = process.env) {
  const n = Number(env.TRIAL_EMAILS_PER_DAY ?? 100);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** How many of those emails are left: null when there is no allowance (not an email, not on a running trial). */
async function trialEmailsLeft(db, payer, category, now) {
  const limit = trialEmailsPerDay();
  if (category !== "email" || !limit || payer.agency?.status !== "trialing") return null;
  if (payer.agency.trial_end && payer.agency.trial_end <= now) return null;
  const { rows } = await db.query(
    `SELECT count(*)::int AS n FROM usage_events WHERE agency_id = $1 AND period = ANY($2) AND category = 'email' AND reason = 'trial_allowance'
        AND status <> 'voided' AND created_at > to_timestamp($3 / 1000.0)`,
    [payer.agencyId, [...new Set([core.periodKey(now), core.periodKey(now - 86400000)])], now - 86400000],
  );
  return Math.max(limit - rows[0].n, 0);
}

/** Everything the posting needs, resolved before the transaction (configuration reads only, no money). */
async function resolve(db, { accountId, category, units = 1, ref = null, meta = {}, account = null, direction = null, providerRef = null }, now) {
  if (!core.RATE_CARD[category]) throw new BillingError("invalid-argument", `Unknown usage category "${category}".`);
  const n = Math.max(Number(units) || 0, 0);
  const payer = await payerFor(db, accountId, now);
  if (!payer) return null;
  const who = whoPays(category, { account, policy: await usagePolicy(db) });
  const currency = curOf(payer.agency);
  let billed = who.billed;
  let reason = billed ? null : who.reason;
  let base = 0;
  if (billed) {
    const b = await usageBase(db, currency, category, n);
    if (b === null) { billed = false; reason = "no_rate"; } else if (b <= 0) { billed = false; reason = "free"; } else base = b;
  }
  const trialLeft = billed ? await trialEmailsLeft(db, payer, category, now) : null;
  if (trialLeft >= Math.max(n, 1)) { billed = false; reason = "trial_allowance"; base = 0; }
  const rebill = billed && payer.rebill;
  const key = ref ? String(ref) : `gen:${randomUUID()}`;
  const rate = core.RATE_CARD[category];
  return {
    eventId: usageEventId(key), ref: key, accountId, agencyId: payer.agencyId, category, units: n, meta: meta || {},
    account: account || null, direction: direction || directionOf(category, key), providerRef: providerRef || null,
    payer: who.payer, billed, reason, currency, base,
    clientCharge: rebill ? core.withMarkup(base, payer.markupPercent) : null,
    markupPercent: rebill ? payer.markupPercent : null, rebill,
    agencyKey: agencyKey(payer.agencyId), subKey: subKey(accountId),
    description: `${rate.label}: ${n} ${rate.unit}${n === 1 ? "" : "s"}`,
    agencyLow: trialLeft === null ? AGENCY_LOW : trialLow(trialEmailsPerDay()),
  };
}

const ZERO = { units: 0, cost: 0, base: 0 };

/** Adds the event's difference to billing_usage (idempotent through `rolled`). Inside the posting transaction. */
async function rollup(tx, ev, target) {
  const prev = ev.rolled || ZERO;
  const d = { units: target.units - prev.units, cost: target.cost - prev.cost, base: target.base - prev.base };
  if (d.units || d.cost || d.base) {
    await tx.query(
      `INSERT INTO billing_usage (agency_id, period, sub_account_id, category, units, cost_micros, base_micros) VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (agency_id, period, sub_account_id, category) DO UPDATE SET units = billing_usage.units + EXCLUDED.units,
         cost_micros = billing_usage.cost_micros + EXCLUDED.cost_micros, base_micros = billing_usage.base_micros + EXCLUDED.base_micros, updated_at = now()`,
      [ev.agency_id, ev.period, ev.sub_account_id, ev.category, d.units, d.cost, d.base],
    );
  }
  return target;
}

async function lockWallet(tx, key) {
  const { rows } = await tx.query("SELECT id, agency_id, balance_micros, doc FROM billing_accounts WHERE id = $1 FOR UPDATE", [key]);
  return rows[0] ? { id: rows[0].id, agency_id: rows[0].agency_id, balance: Number(rows[0].balance_micros) || 0, wallet: rows[0].doc?.wallet || {} } : null;
}

async function moveMoney(tx, key, delta, earnings = 0) {
  const { rows } = await tx.query(
    "UPDATE billing_accounts SET balance_micros = balance_micros + $2, earnings_micros = GREATEST(earnings_micros + $3, 0), updated_at = now() WHERE id = $1 RETURNING balance_micros",
    [key, delta, earnings],
  );
  return Number(rows[0].balance_micros);
}

async function ledger(tx, id, row) {
  await tx.query(
    `INSERT INTO wallet_transactions (id, account_key, agency_id, sub_account_id, type, category, ref, description, amount_micros, balance_after_micros, event_id, doc, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, to_timestamp($13 / 1000.0)) ON CONFLICT (id) DO NOTHING`,
    [id, row.account_key, row.agency_id || null, row.sub_account_id || null, row.type, row.category || null, row.ref || null, row.description || "",
      row.amount_micros, row.balance_after_micros, row.event_id || null, row.extra || {}, row.at],
  );
}

/** The posting transaction: create-if-absent + both debits + earnings + roll-up, all or nothing. */
async function postTx(pool, spec, { mode, now }) {
  return withTx(pool, ACTOR, async (tx) => {
    let { rows } = await tx.query("SELECT * FROM usage_events WHERE id = $1 FOR UPDATE", [spec.eventId]);
    let existing = rows[0] || null;
    let attempt = 1;
    if (existing) {
      if (existing.status === "authorized" && mode === "record") {
        await tx.query("UPDATE usage_events SET status = 'posted', provider_ref = coalesce($2, provider_ref), doc = doc || $3 WHERE id = $1",
          [spec.eventId, spec.providerRef, { captured_at: new Date(now).toISOString() }]);
        return { captured: true, event: existing };
      }
      if (!(existing.status === "voided" && mode === "authorize")) return { duplicate: true, event: existing };
      attempt = (existing.attempt || 1) + 1;
    } else {
      const ins = await tx.query(
        `INSERT INTO usage_events (id, ref, agency_id, sub_account_id, category, units, direction, status, period, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'posting', $8, to_timestamp($9 / 1000.0)) ON CONFLICT (id) DO NOTHING RETURNING id`,
        [spec.eventId, spec.ref, spec.agencyId, spec.accountId, spec.category, spec.units, spec.direction, core.periodKey(now), now],
      );
      if (!ins.rows[0]) {
        ({ rows } = await tx.query("SELECT * FROM usage_events WHERE id = $1 FOR UPDATE", [spec.eventId]));
        return { duplicate: true, event: rows[0] };
      }
    }
    const charges = spec.billed && spec.base > 0;
    const keys = charges ? [spec.agencyKey, ...(spec.rebill ? [spec.subKey] : [])].sort() : [];
    const wallets = {};
    for (const k of keys) wallets[k] = await lockWallet(tx, k); // fixed order: no deadlock between two postings
    if (charges && !wallets[spec.agencyKey]) throw new BillingError("failed-precondition", "Billing account not found.");
    if (charges && spec.rebill && !wallets[spec.subKey]) throw new BillingError("failed-precondition", "Billing account not found.");

    const strict = mode === "authorize";
    const debitFrom = (w, amount, lowMessage) => {
      const blocks = w.wallet?.block_on_empty !== false;
      if (strict && blocks && w.balance < amount) throw new BillingError("resource-exhausted", lowMessage);
      const debit = !strict && blocks && spec.direction === "outbound" ? Math.min(amount, Math.max(w.balance, 0)) : amount;
      return { debit, uncollected: amount - debit };
    };
    const a = charges ? debitFrom(wallets[spec.agencyKey], spec.base, spec.agencyLow) : null;
    const s = charges && spec.rebill ? debitFrom(wallets[spec.subKey], spec.clientCharge, CLIENT_LOW) : null;
    const earnings = s ? Math.max(s.debit - spec.base, 0) : 0;
    const period = existing?.period || core.periodKey(now);
    if (a) {
      a.after = await moveMoney(tx, spec.agencyKey, -a.debit, earnings);
      if (a.debit > 0) {
        await ledger(tx, `${spec.eventId}_${attempt}_a`, {
          account_key: spec.agencyKey, agency_id: spec.agencyId, sub_account_id: spec.accountId, type: "usage", category: spec.category, ref: `usage:${spec.ref}`,
          description: spec.description, amount_micros: -a.debit, balance_after_micros: a.after, event_id: spec.eventId, at: now,
          extra: { units: spec.units, base_micros: spec.base, rebilled: spec.rebill, ...(a.uncollected ? { uncollected_micros: a.uncollected } : {}) },
        });
      }
    }
    if (s) {
      s.after = await moveMoney(tx, spec.subKey, -s.debit);
      if (s.debit > 0) {
        await ledger(tx, `${spec.eventId}_${attempt}_s`, {
          account_key: spec.subKey, agency_id: spec.agencyId, sub_account_id: spec.accountId, type: "usage", category: spec.category, ref: `usage:${spec.ref}:client`,
          description: spec.description, amount_micros: -s.debit, balance_after_micros: s.after, event_id: spec.eventId, at: now,
          extra: { units: spec.units, ...(s.uncollected ? { uncollected_micros: s.uncollected } : {}) },
        });
      }
    }
    const charged = spec.rebill ? spec.clientCharge : spec.base;
    const ev = { agency_id: spec.agencyId, sub_account_id: spec.accountId, category: spec.category, period, rolled: existing?.rolled || null };
    const rolled = await rollup(tx, ev, { units: spec.units, cost: charged || 0, base: spec.base || 0 });
    const doc = {
      unit: core.RATE_CARD[spec.category].unit, payer: spec.payer, provider_account: spec.account, currency: spec.currency, client_charge_micros: spec.clientCharge,
      markup_percent: spec.markupPercent, agency_key: spec.agencyKey, sub_key: spec.rebill ? spec.subKey : null, mode, meta: spec.meta,
      ...(strict ? { authorized_at: new Date(now).toISOString() } : {}),
    };
    await tx.query(
      `UPDATE usage_events SET status = $2, billed = $3, reason = $4, provider_ref = $5, charged_micros = $6, price_to_agency_micros = $7,
              agency_debit_micros = $8, sub_debit_micros = $9, earnings_micros = $10, uncollected_micros = $11, attempt = $12, rolled = $13,
              doc = $14, posted_at = to_timestamp($15 / 1000.0)
        WHERE id = $1`,
      [spec.eventId, strict ? "authorized" : "posted", spec.billed, spec.reason, spec.providerRef, charged || 0, spec.base || 0,
        a?.debit || 0, s?.debit || 0, earnings, (a?.uncollected || 0) + (s?.uncollected || 0), attempt, rolled, doc, now],
    );
    return { posted: true, agency: a, sub: s, status: strict ? "authorized" : "posted", charged: charged || 0, uncollected: (a?.uncollected || 0) + (s?.uncollected || 0) };
  });
}

/**
 * Posts one usage event. mode "record" (after the fact) or "authorize" (prepaid, before a platform-paid send).
 * -> { event_id, status, billed, reason, payer, charged_micros, base_micros, uncollected_micros, balance_micros, agency_balance_micros, pay_key }
 *  | { skipped: "duplicate" | "no_agency", event_id } | { captured: true, event_id }
 */
export async function postUsage(pool, input, { mode = "record", now = Date.now() } = {}) {
  const spec = await resolve(pool, input, now);
  if (!spec) return { skipped: "no_agency" };
  if (spec.rebill) await ensureAccount(pool, spec.subKey, now);
  const out = await postTx(pool, spec, { mode, now });
  if (out.duplicate) return { skipped: "duplicate", event_id: spec.eventId, status: out.event?.status };
  if (out.captured) return { captured: true, event_id: spec.eventId };
  return {
    event_id: spec.eventId, status: out.status, billed: spec.billed, reason: spec.reason, payer: spec.payer,
    charged_micros: out.charged, base_micros: spec.base, uncollected_micros: out.uncollected,
    balance_micros: out.sub ? out.sub.after : out.agency ? out.agency.after : null,
    agency_balance_micros: out.agency ? out.agency.after : null,
    pay_key: spec.rebill ? spec.subKey : spec.agencyKey,
  };
}

export const recordUsage = (pool, input, opts = {}) => postUsage(pool, input, { ...opts, mode: "record" });
/** Prepaid authorization before an outbound send the platform pays for (refused with resource-exhausted when short). */
export const authorizeUsage = (pool, { originKey, ...input }, opts = {}) => postUsage(pool, { ...input, ref: originKey }, { ...opts, mode: "authorize" });

/**
 * Gives an event's money back (the send failed, the provider reported failure, an operator voids it): both wallets
 * credited, earnings reduced, the event voided and rolled back out of the usage totals. Idempotent.
 */
export async function voidUsage(pool, eventIdOrRef, { reason = "voided", accountId = null, now = Date.now() } = {}) {
  const eventId = /^u_[0-9a-f]{40}$/.test(String(eventIdOrRef)) ? String(eventIdOrRef) : usageEventId(eventIdOrRef);
  return withTx(pool, ACTOR, async (tx) => {
    const { rows } = await tx.query("SELECT * FROM usage_events WHERE id = $1 FOR UPDATE", [eventId]);
    const e = rows[0];
    if (!e) return { ignored: "unknown_event" };
    if (accountId && e.sub_account_id !== accountId) return { ignored: "other_account" };
    if (e.status === "voided") return { already: true };
    const label = core.RATE_CARD[e.category]?.label || e.category;
    const agencyDebit = Number(e.agency_debit_micros) || 0;
    const subDebit = Number(e.sub_debit_micros) || 0;
    const earn = Number(e.earnings_micros) || 0;
    const aKey = e.doc?.agency_key || agencyKey(e.agency_id);
    const sKey = e.doc?.sub_key || null;
    const keys = [...(agencyDebit > 0 || earn > 0 ? [aKey] : []), ...(subDebit > 0 && sKey ? [sKey] : [])].sort();
    for (const k of keys) await lockWallet(tx, k);
    const row = (key, amount, after, side) => ledger(tx, `${eventId}_${e.attempt || 1}_r${side}`, {
      account_key: key, agency_id: e.agency_id, sub_account_id: e.sub_account_id, type: "usage_refund", category: e.category,
      ref: `usage_refund:${e.ref}${side === "s" ? ":client" : ""}`, description: `Refund: ${label} (${reason.replace(/_/g, " ")})`,
      amount_micros: amount, balance_after_micros: after, event_id: eventId, at: now, extra: { units: Number(e.units) },
    });
    if (keys.includes(aKey)) {
      const after = await moveMoney(tx, aKey, agencyDebit, -earn);
      if (agencyDebit > 0) await row(aKey, agencyDebit, after, "a");
    }
    if (sKey && keys.includes(sKey)) {
      const after = await moveMoney(tx, sKey, subDebit);
      await row(sKey, subDebit, after, "s");
    }
    await rollup(tx, e, ZERO);
    await tx.query("UPDATE usage_events SET status = 'voided', rolled = $2, doc = doc || $3 WHERE id = $1",
      [eventId, ZERO, { voided_at: new Date(now).toISOString(), void_reason: reason }]);
    return { voided: true, refunded_micros: agencyDebit + subDebit };
  });
}

/** A provider reported a message failed: refund its usage (Twilio status callback "failed" / "undelivered"). */
export async function refundFailedMessage(pool, accountId, providerRef, status = "failed") {
  const { rows } = await pool.query("SELECT id FROM usage_events WHERE id = $1 OR provider_ref = $2 LIMIT 1", [usageEventId(providerRef), String(providerRef)]);
  if (!rows[0]) return { ignored: "unknown_event" };
  return voidUsage(pool, rows[0].id, { reason: `message_${status}`, accountId });
}

/**
 * GoHighLevel wallet rules: sending stops at 0 and, with auto-recharge on, below half the recharge threshold. `need`:
 * the cost of what is about to be sent. -> { blocked, available }. (Auto-recharge needs a payment gateway: not tried.)
 */
export async function walletState(db, key, need = 0) {
  const acc = await getAccount(db, key);
  if (!acc || acc.wallet?.block_on_empty === false) return { blocked: false, available: Infinity };
  const ar = acc.wallet.auto_recharge;
  const floor = ar?.enabled ? Math.round((Number(ar.threshold_cents) || 0) * MICROS_PER_MINOR / 2) : 0;
  const bal = acc.wallet.balance_micros || 0;
  return { blocked: bal <= 0 || bal < floor || bal < need, available: Math.max(bal - floor, 0) };
}

/**
 * Throws when sending must be paused: agency locked / setup required, sub-account paused or pending deletion, or a
 * wallet that pays for `service` (only when the platform pays the provider, whoPays) is too low.
 */
export async function assertCanSend(pool, accountId, { wallet = true, service = null, account = null, units = 1, now = Date.now() } = {}) {
  const payer = await payerFor(pool, accountId, now);
  if (!payer) return { billed: false, wallet_checked: false };
  const life = payer.sub?.lifecycle_status;
  if (life === "paused") throw new BillingError("failed-precondition", "This sub-account is paused, so sending is off. Your agency can resume it.");
  if (life === "pending_deletion") throw new BillingError("failed-precondition", "This sub-account is scheduled for deletion, so sending is off.");
  const { rows } = await pool.query("SELECT status FROM agencies WHERE id = $1", [payer.agencyId]);
  const access = core.accessFor(payer.agency, now, { platformSuspended: rows[0]?.status === "suspended" });
  if (access.state === "restricted" || access.state === "setup_required") {
    throw new BillingError("failed-precondition", "Your agency subscription is inactive, so sending is paused. Reactivate it in Settings → Billing.");
  }
  let billed = true;
  let need = 0;
  if (service) {
    billed = whoPays(service, { account, policy: await usagePolicy(pool) }).billed;
    if (billed) need = (await usageBase(pool, curOf(payer.agency), service, units)) || 0;
    if (billed && (await trialEmailsLeft(pool, payer, service, now)) >= Math.max(units, 1)) billed = false;
  }
  if (!wallet || !billed) return { billed, wallet_checked: false };
  const ag = await walletState(pool, agencyKey(payer.agencyId), need);
  if (ag.blocked) throw new BillingError("resource-exhausted", AGENCY_LOW);
  if (payer.rebill) {
    await ensureAccount(pool, subKey(accountId), now);
    const st = await walletState(pool, subKey(accountId), core.withMarkup(need, payer.markupPercent));
    if (st.blocked) throw new BillingError("resource-exhausted", CLIENT_LOW);
  }
  return { billed, wallet_checked: true, available_micros: ag.available, unit_micros: units > 0 ? Math.round(need / units) : need };
}

/**
 * service.meterPremiumAction: one premium workflow action (custom webhook) of a sub-account. Needs the agency's
 * "Workflow Premium Actions" add-on (feature workflow_premium); prepaid (authorize) at the rate card's 0.01 USD per
 * execution, always a platform fee (whoPays PLATFORM_SERVICES). `ref` makes a retried step free.
 */
export async function meterPremiumAction(pool, accountId, ref, { now = Date.now() } = {}) {
  const payer = await payerFor(pool, accountId, now);
  if (!payer) return { skipped: "no_agency" };
  const { rows } = await pool.query("SELECT status FROM agencies WHERE id = $1", [payer.agencyId]);
  const access = core.accessFor(payer.agency, now, { platformSuspended: rows[0]?.status === "suspended" });
  if (access.state === "restricted" || access.state === "setup_required") throw new BillingError("failed-precondition", "Your agency subscription is inactive.");
  if (!access.features?.workflow_premium) throw new BillingError("permission-denied", "Premium workflow actions need the Workflow Premium Actions add-on (Agency → Add-Ons).");
  await assertCanSend(pool, accountId, { service: "workflow_premium", account: "platform", units: 1, now });
  return authorizeUsage(pool, { accountId, category: "workflow_premium", units: 1, originKey: ref, account: "platform", direction: "outbound" }, { now });
}

/** Monthly usage, newest first (Firebase getUsage shape). A sub-account sees what it was charged, never the base cost. */
export async function getUsage(db, agencyId, { periods = 6, accountId = null, now = Date.now() } = {}) {
  const keys = [];
  const d = new Date(now);
  for (let i = 0; i < Math.min(Math.max(Number(periods) || 6, 1), 36); i++) keys.push(core.periodKey(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1)));
  const { rows } = await db.query(
    `SELECT period, sub_account_id, category, units::float8 AS units, cost_micros, base_micros FROM billing_usage
      WHERE agency_id = $1 AND period = ANY($2::text[]) ${accountId ? "AND sub_account_id = $3" : ""}`,
    accountId ? [agencyId, keys, accountId] : [agencyId, keys],
  );
  const add = (o, r) => ({ units: (o?.units || 0) + Number(r.units), cost_micros: (o?.cost_micros || 0) + Number(r.cost_micros) });
  return keys.map((period) => {
    const u = { period, total_micros: 0, base_micros: 0, by_category: {}, by_account: {} };
    for (const r of rows.filter((x) => x.period === period)) {
      u.total_micros += Number(r.cost_micros);
      u.base_micros += accountId ? Number(r.cost_micros) : Number(r.base_micros);
      u.by_category[r.category] = add(u.by_category[r.category], r);
      if (!accountId && r.sub_account_id) {
        const acct = u.by_account[r.sub_account_id] || { units: 0, cost_micros: 0, by_category: {} };
        u.by_account[r.sub_account_id] = { ...add(acct, r), by_category: { ...acct.by_category, [r.category]: add(acct.by_category[r.category], r) } };
      }
    }
    return u;
  });
}

/** Authorizations never captured or released within 30 minutes are kept as posted (prepaid; the send most likely went out). */
export async function sweepStaleAuthorizations(pool, { now = Date.now() } = {}) {
  const { rowCount } = await pool.query(
    "UPDATE usage_events SET status = 'posted', doc = doc || '{\"capture\":\"assumed\"}'::jsonb WHERE status = 'authorized' AND posted_at < to_timestamp($1 / 1000.0)",
    [now - STALE_AUTHORIZATION_MS],
  );
  return { finalized: rowCount };
}

export { core };
